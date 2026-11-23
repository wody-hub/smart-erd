package com.smarterd.domain.diagram.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.smarterd.TestcontainersConfiguration;
import com.smarterd.application.diagram.command.SaveDiagramAuthoritativeContentUseCase;
import com.smarterd.domain.diagram.entity.Diagram;
import com.smarterd.domain.diagram.repository.DiagramRepository;
import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateFixtures;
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
 * 실제 Yjs로 만든 update 바이트로, 클라이언트 전체 상태 저장이 (1) 서버가 이미 flush한 다른 클라이언트의 update를 잃지 않고
 * (2) 반복 저장 시 snapshot 크기가 "전체 상태 + 상수"로 수렴하는지 실제 PostgreSQL 경로(행 잠금·flush·REST 저장·authoritative
 * 저장·압축)로 검증한다 (QA r23 데이터 손실, 리뷰 20).
 *
 * <p>기대 보존 프레임이 실제 Yjs에서 재오픈 시 살아 있는 문서와 같다는 사실은 클라이언트 테스트
 * {@code snapshot-supersede-policy.test.ts}가 같은 픽스처로 검증한다.</p>
 */
@SpringBootTest
@Import(TestcontainersConfiguration.class)
@Testcontainers(disabledWithoutDocker = true)
class DiagramClientStateSnapshotSupersedeIntegrationTest {

    /** YLPF 매직 4바이트 + 프레임 길이 접두 4바이트 */
    private static final int FRAME_OVERHEAD = 8;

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
        final var owner = userRepository.save(new User("supersede-" + suffix, "pw", "Owner"));
        final var team = teamRepository.save(new Team("supersede-team-" + suffix, owner));
        final var project = projectRepository.save(new Project("supersede-project", null, team));
        diagramId = diagramRepository.save(new Diagram("supersede-diagram", null, project, "{}", null)).getId();
    }

    private List<byte[]> storedFrames() {
        return YjsUpdateFormat.decode(storedSnapshot());
    }

    private byte[] storedSnapshot() {
        return diagramRepository.findYdocSnapshotById(diagramId).orElse(new byte[0]);
    }

    private String revision() {
        return String.valueOf(diagramRepository.findById(diagramId).orElseThrow().getContentRevision());
    }

    /**
     * 서버가 받은 update를 실제 flush 경로로 DB에 기록한다.
     *
     * @param updates 도착 순 update
     */
    private void receiveAndFlush(List<byte[]> updates) {
        for (final var update : updates) {
            roomManager.appendUpdate(diagramId, update);
        }
        assertThat(snapshotService.flushDiagramSnapshotNow(diagramId)).isTrue();
    }

    private void saveClientState(byte[] fullState) {
        assertThat(snapshotService.replaceSnapshotWithClientState(diagramId, revision(), fullState, false)).isTrue();
    }

    @Test
    @DisplayName("(1) QA r23: 인코딩 뒤 flush된 다른 클라이언트 update는 보존되고 그 전 프레임은 전체 상태로 대체된다")
    void updateFlushedAfterEncodeSurvivesAndCoveredFramesAreReplaced() {
        final var scenario = YjsUpdateFixtures.scenario("r23-update-arrives-after-encode");
        receiveAndFlush(scenario.frames());

        saveClientState(scenario.fullState());

        assertThat(storedFrames()).containsExactlyElementsOf(scenario.expectedFrames());
        assertThat(scenario.expectedKept()).isNotEmpty();
    }

    @Test
    @DisplayName("(2) 삭제 전용 update: 전체 상태의 삭제 집합에 없는 삭제만 보존된다 (state vector로는 구분 불가)")
    void deleteOnlyFramesAreKeptOnlyWhenNotInFullStateDeleteSet() {
        final var scenario = YjsUpdateFixtures.scenario("delete-only-frames");
        receiveAndFlush(scenario.frames());

        saveClientState(scenario.fullState());

        assertThat(storedFrames()).containsExactlyElementsOf(scenario.expectedFrames());
    }

    @Test
    @DisplayName("(3) 뒤처진 클라이언트의 전체 상태는 못 받은 프레임을 하나도 지우지 못한다")
    void staleClientStateKeepsEveryUnseenFrame() {
        final var scenario = YjsUpdateFixtures.scenario("stale-client-full-state");
        receiveAndFlush(scenario.frames());

        saveClientState(scenario.fullState());

        assertThat(storedFrames()).containsExactlyElementsOf(scenario.expectedFrames());
        assertThat(storedFrames()).hasSize(scenario.expectedKept().size() + 1);
    }

    @Test
    @DisplayName("(4) 반복 저장 수렴: 같은 revision으로 N회 저장해도 DB snapshot은 항상 '현재 전체 상태 + 8바이트'이다")
    void repeatedSavesKeepSnapshotBoundedToCurrentState() {
        final var rounds = YjsUpdateFixtures.convergenceRounds();
        final var sameRevision = revision();
        var persistedCount = 0;
        for (final var round : rounds) {
            // 라운드 프레임 = 이전 저장 결과 + 그 사이 서버에 도착해 flush된 update
            receiveAndFlush(round.frames().subList(persistedCount, round.frames().size()));
            assertThat(storedFrames()).containsExactlyElementsOf(round.frames());

            assertThat(
                snapshotService.replaceSnapshotWithClientState(diagramId, sameRevision, round.fullState(), false)
            ).isTrue();

            assertThat(storedFrames()).containsExactly(round.fullState());
            assertThat(storedSnapshot().length).isEqualTo(round.fullState().length + FRAME_OVERHEAD);
            persistedCount = 1;
        }
        assertThat(rounds).hasSizeGreaterThanOrEqualTo(10);
    }

    @Test
    @DisplayName("(5) authoritative 저장도 같은 규칙으로 병합하고 room 버퍼는 건드리지 않는다")
    void authoritativeSaveSupersedesWithSameRule() {
        final var scenario = YjsUpdateFixtures.scenario("r23-update-arrives-after-encode");
        receiveAndFlush(scenario.frames());
        final var buffered = scenario.later().getFirst();
        roomManager.appendUpdate(diagramId, buffered);

        transactionTemplate.executeWithoutResult((status) -> {
            final var diagram = diagramRepository.findById(diagramId).orElseThrow();
            authoritativeContentUseCase.execute(diagram, "{\"nodes\":[]}", scenario.fullState());
        });

        assertThat(storedFrames()).containsExactlyElementsOf(scenario.expectedFrames());
        assertThat(YjsUpdateFormat.decode(roomManager.peekMergedUpdates(diagramId))).containsExactly(buffered);
        assertThat(snapshotService.flushDiagramSnapshotNow(diagramId)).isTrue();
        final var afterFlush = storedFrames();
        assertThat(afterFlush.getLast()).isEqualTo(buffered);
    }

    @Test
    @DisplayName("(6) 압축 경합: 압축본 인코딩 뒤 버퍼에 도착한 update와 세션 뒤 추가된 프레임은 압축 후에도 남는다")
    void compactionKeepsLateBufferedUpdateAndUncoveredFrames() {
        final var scenario = YjsUpdateFixtures.scenario("compaction-with-late-buffer-update");
        receiveAndFlush(scenario.frames().subList(0, 2));
        roomManager.appendUpdate(diagramId, scenario.frames().get(2));
        final var drained = roomManager.drainAndMergeUpdates(diagramId);

        assertThat(snapshotService.replaceSnapshot(diagramId, scenario.fullState(), drained)).isTrue();

        assertThat(storedFrames()).containsExactlyElementsOf(scenario.expectedFrames());
        assertThat(storedFrames()).contains(scenario.frames().get(2));
    }

    @Test
    @DisplayName("(7) 해석할 수 없는 프레임(레거시·임의 바이트)은 절대 지우지 않는다")
    void unparsableFramesAreNeverDropped() {
        final var scenario = YjsUpdateFixtures.scenario("all-covered-including-previous-full-states");
        final byte[] opaque = { 1, 1, 1 };
        receiveAndFlush(List.of(opaque));
        receiveAndFlush(scenario.frames());

        saveClientState(scenario.fullState());

        assertThat(storedFrames()).containsExactly(opaque, scenario.fullState());
    }
}
