package com.smarterd.domain.diagram.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.smarterd.config.websocket.WebSocketProperties;
import com.smarterd.domain.diagram.repository.DiagramRepository;
import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateFixtures;
import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateFormat;
import com.smarterd.domain.diagram.websocket.room.DiagramRoomManager;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.TransactionCallback;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionSynchronizationUtils;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 클라이언트 전체 상태 저장(REST 스냅샷·authoritative 저장)이 서버가 이미 받은 update를 잃지 않는지 검증한다.
 *
 * <p>QA r23: 클라이언트가 상태를 인코딩한 뒤 서버 반영 전에 다른 클라이언트의 update가 도착하면, 버퍼를
 * 클라이언트 상태로 교체하는 순간 그 update가 사라지고 이후 update가 미해결 참조가 되어 문서가 비어 보였다.
 * dev에도 같은 서버 코드가 있다(잠재 결함).</p>
 */
class DiagramSnapshotClientStateRaceTest {

    private static final long DIAGRAM_ID = 388L;
    private static final byte[] SEED = { 10, 11, 12 };
    private static final byte[] CLIENT_STATE = { 20, 21, 22, 23 };

    /** DB에 저장된 ydoc snapshot (YLPF) */
    private final AtomicReference<byte[]> stored = new AtomicReference<>();
    private DiagramRoomManager roomManager;
    private DiagramSnapshotService service;
    private DiagramRepository repositoryMock;

    @BeforeEach
    void setUp() {
        final var repository = mock(DiagramRepository.class);
        repositoryMock = repository;
        when(repository.findContentRevisionForUpdate(DIAGRAM_ID)).thenReturn(5L);
        when(repository.findYdocSnapshotById(DIAGRAM_ID)).thenAnswer((invocation) -> Optional.ofNullable(stored.get()));
        when(repository.updateYdocSnapshotAndRevisionById(eq(DIAGRAM_ID), any(), anyLong())).thenAnswer(
            (invocation) -> {
                stored.set(invocation.getArgument(1));
                return 1L;
            }
        );
        final var transactionTemplate = mock(TransactionTemplate.class);
        when(transactionTemplate.execute(any())).thenAnswer((invocation) ->
            invocation.<TransactionCallback<?>>getArgument(0).doInTransaction(mock(TransactionStatus.class))
        );
        roomManager = new DiagramRoomManager(new WebSocketProperties());
        service = new DiagramSnapshotService(repository, new WebSocketProperties(), roomManager, transactionTemplate);
        stored.set(YjsUpdateFormat.encode(List.of(SEED)));
    }

    /**
     * DB snapshot 프레임 목록.
     *
     * @return 저장된 update 목록
     */
    private List<byte[]> storedFrames() {
        return YjsUpdateFormat.decode(stored.get());
    }

    @Test
    @DisplayName("REST 클라이언트 상태 저장: 버퍼에 있던(아직 flush 전) update는 남고 다음 flush가 DB에 기록한다")
    void clientStateSave_keepsBufferedUpdateNotInClientState() {
        final byte[] late = { 31, 32 };
        roomManager.appendUpdate(DIAGRAM_ID, late);

        assertThat(service.replaceSnapshotWithClientState(DIAGRAM_ID, "5", CLIENT_STATE, false)).isTrue();

        assertThat(YjsUpdateFormat.decode(roomManager.peekMergedUpdates(DIAGRAM_ID))).anySatisfy((frame) ->
            assertThat(frame).isEqualTo(late)
        );
        service.flushDiagramSnapshotNow(DIAGRAM_ID);
        assertThat(storedFrames()).anySatisfy((frame) -> assertThat(frame).isEqualTo(CLIENT_STATE));
        assertThat(storedFrames()).anySatisfy((frame) -> assertThat(frame).isEqualTo(late));
    }

    @Test
    @DisplayName("REST 클라이언트 상태 저장: 클라이언트 인코딩 뒤 이미 flush된 update도 잃지 않는다")
    void clientStateSave_keepsAlreadyFlushedUpdateNotInClientState() {
        final byte[] flushedLate = { 41, 42 };
        roomManager.appendUpdate(DIAGRAM_ID, flushedLate);
        service.flushDiagramSnapshotNow(DIAGRAM_ID);
        assertThat(storedFrames()).anySatisfy((frame) -> assertThat(frame).isEqualTo(flushedLate));

        assertThat(service.replaceSnapshotWithClientState(DIAGRAM_ID, "5", CLIENT_STATE, false)).isTrue();
        service.flushDiagramSnapshotNow(DIAGRAM_ID);

        assertThat(storedFrames()).anySatisfy((frame) -> assertThat(frame).isEqualTo(CLIENT_STATE));
        assertThat(storedFrames()).anySatisfy((frame) -> assertThat(frame).isEqualTo(flushedLate));
    }

    @Test
    @DisplayName("persistOnlyIfMissing: 기존 snapshot이 있으면 저장하지 않고 버퍼도 그대로다")
    void persistOnlyIfMissing_keepsExistingSnapshotAndBuffer() {
        final byte[] late = { 61 };
        roomManager.appendUpdate(DIAGRAM_ID, late);

        assertThat(service.replaceSnapshotWithClientState(DIAGRAM_ID, "5", CLIENT_STATE, true)).isFalse();

        assertThat(storedFrames()).singleElement().isEqualTo(SEED);
        assertThat(YjsUpdateFormat.decode(roomManager.peekMergedUpdates(DIAGRAM_ID))).singleElement().isEqualTo(late);
    }

    @Test
    @DisplayName("리뷰 21: 전체 상태가 덮는 버퍼 프레임은 커밋 후 제거되고, 덮지 못하는 프레임은 남는다 (REST 저장)")
    void clientStateSave_prunesBufferedFramesCoveredByFullState() {
        final var scenario = YjsUpdateFixtures.scenario("r23-update-arrives-after-encode");
        for (final var frame : scenario.frames()) {
            roomManager.appendUpdate(DIAGRAM_ID, frame);
        }

        assertThat(service.replaceSnapshotWithClientState(DIAGRAM_ID, "5", scenario.fullState(), false)).isTrue();

        // 버퍼 = [전체 상태] + 덮지 못한 프레임 (dev 교체의 무손실 상위집합)
        assertThat(YjsUpdateFormat.decode(roomManager.peekMergedUpdates(DIAGRAM_ID))).containsExactly(
            scenario.fullState(),
            scenario.frames().get(2)
        );
    }

    @Test
    @DisplayName("리뷰 21: 버퍼가 상한에 닿아도 그 내용을 덮는 전체 저장 뒤에는 다음 편집이 수락된다")
    void clientStateSave_atBufferCap_nextEditIsAcceptedAfterCoveringSave() {
        final var fullState = YjsUpdateFixtures.coverageCase("erd-200-tables").update();
        var appended = 0;
        while (roomManager.appendUpdate(DIAGRAM_ID, fullState.clone())) {
            appended++;
        }
        assertThat(appended).isPositive();
        // flush 실패 복원 경로는 상한을 넘겨도 복원한다 → 리뷰 21처럼 상한을 넘긴 버퍼(전부 전체 상태가 덮는 프레임)
        assertThat(roomManager.restoreUpdates(DIAGRAM_ID, YjsUpdateFormat.encode(List.of(fullState.clone())))).isTrue();
        final byte[] nextEdit = { 1 };
        assertThat(roomManager.appendUpdate(DIAGRAM_ID, nextEdit)).isFalse();

        assertThat(service.replaceSnapshotWithClientState(DIAGRAM_ID, "5", fullState, false)).isTrue();

        assertThat(YjsUpdateFormat.decode(roomManager.peekMergedUpdates(DIAGRAM_ID))).containsExactly(fullState);
        assertThat(roomManager.appendUpdate(DIAGRAM_ID, nextEdit)).isTrue();
        assertThat(YjsUpdateFormat.decode(roomManager.peekMergedUpdates(DIAGRAM_ID))).containsExactly(
            fullState,
            nextEdit
        );
    }

    @Test
    @DisplayName(
        "리뷰 23: 콜백 지연 중 락 밖 저장이 DB를 비워도 방은 전체 상태를 가져 X를 잃지 않고, 다음 flush가 DB를 되살린다"
    )
    void delayedCallback_withDbEmptiedOutsideLock_roomKeepsFullStateAndFlushRestoresDb() {
        final var scenario = YjsUpdateFixtures.scenario("r23-update-arrives-after-encode");
        final var covered = scenario.frames().get(0);
        TransactionSynchronizationManager.initSynchronization();
        TransactionSynchronizationManager.setActualTransactionActive(true);
        try {
            assertThat(service.replaceSnapshotWithClientState(DIAGRAM_ID, "5", scenario.fullState(), false)).isTrue();
            // 콜백이 지연된 사이: 전체 상태가 덮는 X가 방에 도착하고, 락 밖의 다른 저장(snapshot 없는 authoritative 저장)이 DB를 비운다
            roomManager.appendUpdate(DIAGRAM_ID, covered);
            roomManager.appendUpdate(DIAGRAM_ID, scenario.frames().get(2));
            stored.set(new byte[0]);
            TransactionSynchronizationUtils.triggerAfterCommit();
        } finally {
            TransactionSynchronizationManager.setActualTransactionActive(false);
            TransactionSynchronizationManager.clearSynchronization();
        }

        // 방: X는 전체 상태 안에 있고(덮임), 덮지 못한 프레임은 그대로. DB가 0B여도 방이 정보를 보유한다.
        assertThat(YjsUpdateFormat.decode(roomManager.peekMergedUpdates(DIAGRAM_ID))).containsExactly(
            scenario.fullState(),
            scenario.frames().get(2)
        );
        assertThat(service.flushDiagramSnapshotNow(DIAGRAM_ID)).isTrue();
        assertThat(storedFrames()).containsExactly(scenario.fullState(), scenario.frames().get(2));
    }

    @Test
    @DisplayName(
        "리뷰 24: 전체 상태(10,465,779B)+미포함 프레임(32,786B)이 상한을 넘어도 다음 21B 편집은 수락된다 (dev 동일)"
    )
    void hugeFullStateAtBufferHead_doesNotCountTowardCap() {
        final var fullState = new byte[10_465_779];
        fullState[0] = 7;
        final var uncovered = new byte[32_786];
        uncovered[0] = 8;
        roomManager.appendUpdate(DIAGRAM_ID, uncovered);

        assertThat(service.replaceSnapshotWithClientState(DIAGRAM_ID, "5", fullState, false)).isTrue();
        assertThat(YjsUpdateFormat.decode(roomManager.peekMergedUpdates(DIAGRAM_ID))).containsExactly(
            fullState,
            uncovered
        );

        final var nextEdit = new byte[21];
        nextEdit[0] = 9;
        assertThat(roomManager.appendUpdate(DIAGRAM_ID, nextEdit))
            .as("영속 완료 전체 상태는 상한에 세지 않는다")
            .isTrue();
        // 영속 완료 전체 상태를 제외한 미flush 편집은 여전히 상한을 지킨다
        assertThat(roomManager.appendUpdate(DIAGRAM_ID, new byte[10_485_760])).isFalse();
        // drain되어 맨 앞에서 사라지면 더는 제외하지 않는다
        roomManager.drainAndMergeUpdates(DIAGRAM_ID);
        assertThat(roomManager.appendUpdate(DIAGRAM_ID, new byte[10_485_760])).isTrue();
        assertThat(roomManager.appendUpdate(DIAGRAM_ID, nextEdit)).isFalse();
    }

    @Test
    @DisplayName(
        "리뷰 25(1): flush 전 서로 덮지 못하는 REST 전체 저장 3건(각 5,300,043B) 뒤에도 다음 26B 편집은 수락된다"
    )
    void threeConsecutiveRestSavesBeforeFlush_doNotCountTowardCap() {
        for (var i = 1; i <= 3; i++) {
            final var state = new byte[5_300_043];
            state[0] = (byte) i;
            assertThat(service.replaceSnapshotWithClientState(DIAGRAM_ID, "5", state, false)).isTrue();
        }
        // 리뷰 26: 영속 항목 보유 총량 상한(10MiB) — 5.3MB 두 개는 넘으므로 가장 새 상태 1개만 남는다(dev와 동일)
        final var buffered = YjsUpdateFormat.decode(roomManager.peekMergedUpdates(DIAGRAM_ID));
        assertThat(buffered).hasSize(1);
        assertThat(buffered.getFirst()[0]).isEqualTo((byte) 3);

        final var nextEdit = new byte[26];
        nextEdit[0] = 9;
        assertThat(roomManager.appendUpdate(DIAGRAM_ID, nextEdit))
            .as("영속 완료 전체 상태들은 상한에 세지 않는다")
            .isTrue();
        assertThat(YjsUpdateFormat.decode(roomManager.peekMergedUpdates(DIAGRAM_ID)))
            .hasSize(2)
            .last()
            .isEqualTo(nextEdit);
    }

    @Test
    @DisplayName("리뷰 25(2): flush 실패 후 복원해도 영속 표시가 유지되어 리뷰 24의 21B 편집이 다시 거부되지 않는다")
    void restoreAfterFlushFailure_keepsPersistedMarks() {
        final var fullState = new byte[10_465_779];
        fullState[0] = 7;
        final var uncovered = new byte[32_786];
        uncovered[0] = 8;
        roomManager.appendUpdate(DIAGRAM_ID, uncovered);
        assertThat(service.replaceSnapshotWithClientState(DIAGRAM_ID, "5", fullState, false)).isTrue();

        // flush 1회 실패(행 잠금 조회 예외) → drain한 묶음이 표시째 복원된다
        when(repositoryMock.findContentRevisionForUpdate(DIAGRAM_ID))
            .thenThrow(new IllegalStateException("db down"))
            .thenReturn(5L);
        assertThat(service.flushDiagramSnapshotNow(DIAGRAM_ID)).isFalse();
        assertThat(YjsUpdateFormat.decode(roomManager.peekMergedUpdates(DIAGRAM_ID))).containsExactly(
            fullState,
            uncovered
        );

        final var nextEdit = new byte[21];
        nextEdit[0] = 9;
        assertThat(roomManager.appendUpdate(DIAGRAM_ID, nextEdit)).as("복원된 전체 상태도 상한에 세지 않는다").isTrue();

        // 압축 경로와 같은 drain/restore API로도 표시가 유지된다
        final var drained = roomManager.drainAndMergeUpdates(DIAGRAM_ID);
        assertThat(drained.items().getFirst().persisted()).isTrue();
        assertThat(roomManager.restoreUpdates(DIAGRAM_ID, drained)).isTrue();
        assertThat(roomManager.appendUpdate(DIAGRAM_ID, new byte[10_485_760 - 32_786 - 21])).isTrue();
        assertThat(roomManager.appendUpdate(DIAGRAM_ID, new byte[1])).isFalse();
    }

    @Test
    @DisplayName("리뷰 25(3): flush가 성공하면 영속 전체 상태는 DB에 다시 쓰이고 방에는 아무 참조도 남지 않는다")
    void successfulFlush_leavesNoBufferedFullState() {
        final var fullState = new byte[1_000];
        fullState[0] = 7;
        assertThat(service.replaceSnapshotWithClientState(DIAGRAM_ID, "5", fullState, false)).isTrue();

        assertThat(service.flushDiagramSnapshotNow(DIAGRAM_ID)).isTrue();

        assertThat(roomManager.hasUpdates(DIAGRAM_ID)).isFalse();
        assertThat(roomManager.getAllDiagramIdsWithUpdates()).doesNotContain(DIAGRAM_ID);
        assertThat(roomManager.peekMergedUpdates(DIAGRAM_ID)).isEmpty();
        // DB: 저장분 + flush가 다시 쓴 복사본(멱등). 다음 REST 저장의 중복 제거로 1개가 된다.
        assertThat(storedFrames()).containsExactly(SEED, fullState, fullState);
        assertThat(service.replaceSnapshotWithClientState(DIAGRAM_ID, "5", fullState, false)).isTrue();
        assertThat(storedFrames()).containsExactly(SEED, fullState);
    }

    @Test
    @DisplayName(
        "리뷰 26(2): 영속 항목 총량이 상한 안이면 모두 남고, 넘으면 가장 오래된 것부터 빠지되 미flush 항목과 최신 상태는 남는다"
    )
    void persistedRetentionCap_evictsOldestPersistedOnly() {
        final var uncovered = new byte[100];
        uncovered[0] = 8;
        roomManager.appendUpdate(DIAGRAM_ID, uncovered);
        final var states = new byte[4][];
        for (var i = 1; i <= 3; i++) {
            states[i] = new byte[4_000_000];
            states[i][0] = (byte) i;
            assertThat(service.replaceSnapshotWithClientState(DIAGRAM_ID, "5", states[i], false)).isTrue();
        }

        // 4MB×2 = 8MB ≤ 10MiB → [S3, S2] 유지, S1(12MB 초과분)만 제거. 미flush uncovered는 그대로.
        assertThat(YjsUpdateFormat.decode(roomManager.peekMergedUpdates(DIAGRAM_ID))).containsExactly(
            states[3],
            states[2],
            uncovered
        );

        // 상한보다 큰 단일 전체 상태도 최신이면 남는다(dev와 같이 마지막 1개는 항상 보유)
        final var huge = new byte[12_000_000];
        huge[0] = 4;
        assertThat(service.replaceSnapshotWithClientState(DIAGRAM_ID, "5", huge, false)).isTrue();
        assertThat(YjsUpdateFormat.decode(roomManager.peekMergedUpdates(DIAGRAM_ID))).containsExactly(huge, uncovered);
        assertThat(roomManager.appendUpdate(DIAGRAM_ID, new byte[21])).isTrue();
    }

    @Test
    @DisplayName("리뷰 26(1): 마지막 퇴장 flush가 실패해 복원돼도 영속 표시가 유지되어 재접속 후 21B 편집이 수락된다")
    void leaveFlushFailure_restoresPersistedMarks() {
        final var fullState = new byte[10_465_779];
        fullState[0] = 7;
        final var uncovered = new byte[32_786];
        uncovered[0] = 8;
        roomManager.appendUpdate(DIAGRAM_ID, uncovered);
        assertThat(service.replaceSnapshotWithClientState(DIAGRAM_ID, "5", fullState, false)).isTrue();

        // 퇴장 경로: drain한 묶음(표시 포함)을 그대로 넘기고, 저장 실패 시 그 묶음으로 복원한다
        final var drained = roomManager.drainAndMergeUpdates(DIAGRAM_ID);
        final var useCase = new com.smarterd.application.diagram.command.FlushDiagramDrainedUpdatesUseCase(
            roomManager,
            service
        );
        when(repositoryMock.findContentRevisionForUpdate(DIAGRAM_ID))
            .thenThrow(new IllegalStateException("db down"))
            .thenReturn(5L);
        useCase.flush(DIAGRAM_ID, drained);

        assertThat(YjsUpdateFormat.decode(roomManager.peekMergedUpdates(DIAGRAM_ID))).containsExactly(
            fullState,
            uncovered
        );
        final var nextEdit = new byte[21];
        nextEdit[0] = 9;
        assertThat(roomManager.appendUpdate(DIAGRAM_ID, nextEdit)).isTrue();
    }

    @Test
    @DisplayName(
        "리뷰 27: 퇴장 drain 뒤 REST 상태 C가 들어오고 퇴장 flush가 실패해 복원돼도 영속 보유 상한을 지킨다 (4MiB A·B·C → 8MiB)"
    )
    void restoreAfterLeaveDrain_appliesPersistedRetentionCap() {
        final var mib = 4 * 1024 * 1024;
        final var a = new byte[mib];
        a[0] = 1;
        final var b = new byte[mib];
        b[0] = 2;
        final var c = new byte[mib];
        c[0] = 3;
        final var unflushed = new byte[50];
        unflushed[0] = 9;
        assertThat(service.replaceSnapshotWithClientState(DIAGRAM_ID, "5", a, false)).isTrue();
        assertThat(service.replaceSnapshotWithClientState(DIAGRAM_ID, "5", b, false)).isTrue();
        roomManager.appendUpdate(DIAGRAM_ID, unflushed);

        // 퇴장 drain → (락 밖) REST 콜백이 C 삽입 → 퇴장 flush 실패 → drain 묶음 복원
        final var drained = roomManager.drainAndMergeUpdates(DIAGRAM_ID);
        assertThat(service.replaceSnapshotWithClientState(DIAGRAM_ID, "5", c, false)).isTrue();
        when(repositoryMock.findContentRevisionForUpdate(DIAGRAM_ID))
            .thenThrow(new IllegalStateException("db down"))
            .thenReturn(5L);
        new com.smarterd.application.diagram.command.FlushDiagramDrainedUpdatesUseCase(roomManager, service).flush(
            DIAGRAM_ID,
            drained
        );

        // 영속 보유 ≤ 10MiB: 최신 C와 그다음 B만 남고 A는 빠진다(DB에 있음). 미flush는 보존.
        assertThat(YjsUpdateFormat.decode(roomManager.peekMergedUpdates(DIAGRAM_ID))).containsExactly(c, b, unflushed);
        assertThat(roomManager.appendUpdate(DIAGRAM_ID, new byte[21])).isTrue();
    }
}
