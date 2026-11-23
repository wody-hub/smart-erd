package com.smarterd.domain.diagram.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.smarterd.TestcontainersConfiguration;
import com.smarterd.application.diagram.command.SaveDiagramAuthoritativeContentUseCase;
import com.smarterd.domain.diagram.entity.Diagram;
import com.smarterd.domain.diagram.repository.DiagramRepository;
import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateFormat;
import com.smarterd.domain.diagram.websocket.room.DiagramRoomManager;
import com.smarterd.domain.project.entity.Project;
import com.smarterd.domain.project.repository.ProjectRepository;
import com.smarterd.domain.team.entity.Team;
import com.smarterd.domain.team.repository.TeamRepository;
import com.smarterd.domain.user.entity.User;
import com.smarterd.domain.user.repository.UserRepository;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * 클라이언트 전체 상태 저장이 기존 영속 데이터를 대체하지 않고 추가만 하는지 실제 PostgreSQL로 검증한다 (QA r23 데이터 손실).
 *
 * <p>서버에는 Yjs 엔진이 없으므로 재오픈 문서는 저장 프레임의 존재·순서로 검증한다. 같은 프레임 열을 실제 Yjs로 재적용하는
 * 교차 검증은 클라이언트 테스트(snapshot-append-policy)가 맡는다.</p>
 */
@SpringBootTest
@Import(TestcontainersConfiguration.class)
@Testcontainers(disabledWithoutDocker = true)
class DiagramClientStateSnapshotAppendIntegrationTest {

    private static final byte[] SEED = { 1, 1, 1 };

    @Autowired
    private DiagramSnapshotService snapshotService;

    @Autowired
    private DiagramRoomManager roomManager;

    @Autowired
    private DiagramRepository diagramRepository;

    @Autowired
    private SaveDiagramAuthoritativeContentUseCase authoritativeContentUseCase;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private TeamRepository teamRepository;

    @Autowired
    private ProjectRepository projectRepository;

    @Autowired
    private TransactionTemplate transactionTemplate;

    private Long diagramId;

    @BeforeEach
    void seed() {
        final var suffix = UUID.randomUUID().toString().substring(0, 8);
        final var owner = userRepository.save(new User("append-" + suffix, "pw", "Owner"));
        final var team = teamRepository.save(new Team("append-team-" + suffix, owner));
        final var project = projectRepository.save(new Project("append-project", null, team));
        final var diagram = diagramRepository.save(new Diagram("append-diagram", null, project, "{}", null));
        diagramId = diagram.getId();
        transactionTemplate.executeWithoutResult((status) ->
            diagramRepository.updateYdocSnapshotAndRevisionById(
                diagramId,
                YjsUpdateFormat.encode(List.of(SEED)),
                diagramRepository.findContentRevisionForUpdate(diagramId)
            )
        );
        snapshotService.evictCachedSnapshot(diagramId);
    }

    /**
     * 저장된 snapshot 프레임.
     *
     * @return DB의 YLPF 프레임 목록
     */
    private List<byte[]> storedFrames() {
        return YjsUpdateFormat.decode(diagramRepository.findYdocSnapshotById(diagramId).orElse(new byte[0]));
    }

    /**
     * 현재 content revision (REST 저장의 기대 revision).
     *
     * @return revision 문자열
     */
    private String revision() {
        return String.valueOf(diagramRepository.findById(diagramId).orElseThrow().getContentRevision());
    }

    /**
     * 서버가 받아 flush한 다른 클라이언트의 update를 만든다.
     *
     * @param update update 바이트
     */
    private void receiveAndFlush(byte[] update) {
        roomManager.appendUpdate(diagramId, update);
        assertThat(snapshotService.flushDiagramSnapshotNow(diagramId)).isTrue();
    }

    @Test
    @DisplayName("(1) 저장 전 flush된 다른 클라이언트 update는 REST 전체 상태 저장 후에도 DB에 남는다")
    void flushedUpdateSurvivesClientStateSave() {
        final byte[] flushed = { 2, 2 };
        final byte[] client = { 3, 3, 3 };
        receiveAndFlush(flushed);

        assertThat(snapshotService.replaceSnapshotWithClientState(diagramId, revision(), client, false)).isTrue();

        assertThat(storedFrames()).containsExactly(SEED, flushed, client);
    }

    @Test
    @DisplayName("(2) 경과 시간과 무관: 오래전에 flush된 update도 여러 번의 전체 저장 뒤에 남는다 (시간 창 없음)")
    void oldFlushedUpdateSurvivesRegardlessOfElapsedTime() {
        final byte[] longAgo = { 4 };
        receiveAndFlush(longAgo);
        final byte[] first = { 5 };
        final byte[] second = { 6 };

        snapshotService.replaceSnapshotWithClientState(diagramId, revision(), first, false);
        snapshotService.replaceSnapshotWithClientState(diagramId, revision(), second, false);

        assertThat(storedFrames()).containsExactly(SEED, longAgo, first, second);
    }

    @Test
    @DisplayName("(3) 같은 revision 전체 저장 2건 사이에 flush된 update도 남는다")
    void twoSameRevisionSavesKeepInterleavedUpdate() {
        final byte[] clientA = { 7 };
        final byte[] between = { 8 };
        final byte[] clientB = { 9 };
        final var sameRevision = revision();

        snapshotService.replaceSnapshotWithClientState(diagramId, sameRevision, clientA, false);
        receiveAndFlush(between);
        snapshotService.replaceSnapshotWithClientState(diagramId, sameRevision, clientB, false);

        assertThat(storedFrames()).containsExactly(SEED, clientA, between, clientB);
    }

    @Test
    @DisplayName("(4) 재오픈: 캐시를 비운 뒤 로드한 snapshot과 warm handoff가 모든 프레임을 순서대로 담는다")
    void reopenSeesAllFramesInOrder() {
        final byte[] flushed = { 10 };
        final byte[] client = { 11 };
        final byte[] buffered = { 12 };
        receiveAndFlush(flushed);
        snapshotService.replaceSnapshotWithClientState(diagramId, revision(), client, false);
        roomManager.appendUpdate(diagramId, buffered);

        assertThat(YjsUpdateFormat.decode(snapshotService.loadSnapshot(diagramId))).containsExactly(
            SEED,
            flushed,
            client
        );
        final var warm = snapshotService.buildWarmHandoffSnapshot(diagramId, roomManager.peekMergedUpdates(diagramId));
        assertThat(YjsUpdateFormat.decode(warm)).containsExactly(SEED, flushed, client, buffered);
    }

    @Test
    @DisplayName("(5) authoritative 저장도 기존 프레임 뒤에 클라이언트 상태를 추가하고 room 버퍼를 지우지 않는다")
    void authoritativeSaveAppends() {
        final byte[] flushed = { 13 };
        final byte[] buffered = { 14 };
        final byte[] client = { 15 };
        receiveAndFlush(flushed);
        roomManager.appendUpdate(diagramId, buffered);

        transactionTemplate.executeWithoutResult((status) -> {
            final var diagram = diagramRepository.findById(diagramId).orElseThrow();
            authoritativeContentUseCase.execute(diagram, "{\"nodes\":[]}", client);
        });

        assertThat(storedFrames()).containsExactly(SEED, flushed, client);
        assertThat(YjsUpdateFormat.decode(roomManager.peekMergedUpdates(diagramId))).containsExactly(buffered);
    }
}
