package com.smarterd.domain.diagram.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.smarterd.config.websocket.WebSocketProperties;
import com.smarterd.domain.diagram.repository.DiagramRepository;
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

    @BeforeEach
    void setUp() {
        final var repository = mock(DiagramRepository.class);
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
    void clientStateSave_keepsRecentlyFlushedUpdateNotInClientState() {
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
    @DisplayName("authoritative 저장 정렬: 버퍼 update와 최근 flush update를 잃지 않는다")
    void authoritativeReconcile_keepsBufferedAndRecentlyFlushedUpdates() {
        final byte[] flushedLate = { 51 };
        roomManager.appendUpdate(DIAGRAM_ID, flushedLate);
        service.flushDiagramSnapshotNow(DIAGRAM_ID);
        final byte[] bufferedLate = { 52 };
        roomManager.appendUpdate(DIAGRAM_ID, bufferedLate);

        // authoritative 저장은 DB snapshot을 클라이언트 상태로 바꾼 뒤(유스케이스) 정렬을 부른다
        stored.set(YjsUpdateFormat.encode(List.of(CLIENT_STATE)));
        service.reconcileRealtimeStateWithPersistedContentAfterCommit(DIAGRAM_ID, CLIENT_STATE);
        service.flushDiagramSnapshotNow(DIAGRAM_ID);

        assertThat(storedFrames()).anySatisfy((frame) -> assertThat(frame).isEqualTo(CLIENT_STATE));
        assertThat(storedFrames()).anySatisfy((frame) -> assertThat(frame).isEqualTo(flushedLate));
        assertThat(storedFrames()).anySatisfy((frame) -> assertThat(frame).isEqualTo(bufferedLate));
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
}
