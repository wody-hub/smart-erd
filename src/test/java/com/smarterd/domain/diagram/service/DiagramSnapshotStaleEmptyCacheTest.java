package com.smarterd.domain.diagram.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smarterd.domain.diagram.collaboration.DiagramCollaborationHandoffPolicy;
import com.smarterd.domain.diagram.collaboration.DiagramCollaborationResourceKeyFactory;
import com.smarterd.domain.diagram.collaboration.DiagramCollaborationResourceKeys;
import com.smarterd.domain.diagram.collaboration.DiagramCollaborationSnapshotStore;
import com.smarterd.domain.diagram.repository.DiagramRepository;
import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateFormat;
import com.smarterd.domain.diagram.websocket.room.DiagramRoomManager;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * stale-empty snapshot 캐시 결함의 경계별 재현 테스트.
 *
 * <p>"DB에 snapshot이 없다"는 관측(0바이트)이 캐시에 남아, 이후 다른 경로로 DB가 채워진 뒤에도
 * handoff가 빈 snapshot을 돌려주는지 확인한다. flush/replace/REST reconcile 경계는 캐시를 직접 갱신하므로
 * 결함이 없어야 하고, 이 프로세스가 모르는 외부 갱신(다른 인스턴스·직접 SQL)만이 유일한 stale 경로다.</p>
 */
@ExtendWith(MockitoExtension.class)
class DiagramSnapshotStaleEmptyCacheTest {

    private static final long DIAGRAM_ID = 7L;

    @Mock
    private DiagramRepository diagramRepository;

    @Mock
    private DiagramRoomManager roomManager;

    @Mock
    private TransactionTemplate transactionTemplate;

    @InjectMocks
    private DiagramSnapshotService snapshotService;

    private static byte[] persistedSnapshot() {
        return YjsUpdateFormat.encode(List.of(new byte[] { 1, 2, 3, 4, 5 }));
    }

    @Test
    @DisplayName(
        "외부 갱신 경계 - DB가 비어 있어 0바이트를 관측한 뒤 외부에서 DB가 채워지면 다음 로드는 DB 값을 반환한다"
    )
    void loadSnapshot_afterEmptyObservation_externalUpdate_returnsFreshSnapshot() {
        // given - 최초 관측은 DB 스냅샷 없음, 이후 외부 경로(다른 인스턴스 등)가 DB를 채움
        final var filled = persistedSnapshot();
        when(diagramRepository.findYdocSnapshotById(DIAGRAM_ID))
            .thenReturn(Optional.empty())
            .thenReturn(Optional.of(filled));

        // when
        final var first = snapshotService.loadSnapshot(DIAGRAM_ID);
        final var second = snapshotService.loadSnapshot(DIAGRAM_ID);

        // then
        assertThat(first).isEmpty();
        assertThat(second).isEqualTo(filled);
    }

    @Test
    @DisplayName("외부 갱신 경계 - 빈 로드 결과는 getCachedSnapshot에 노출되지 않는다")
    void getCachedSnapshot_afterEmptyLoad_isAbsent() {
        // given
        when(diagramRepository.findYdocSnapshotById(DIAGRAM_ID)).thenReturn(Optional.empty());

        // when
        snapshotService.loadSnapshot(DIAGRAM_ID);

        // then - 빈 값이 "cached" handoff 소스로 노출되면 DB 재조회 없이 snapshotBytes=0을 응답하게 된다
        assertThat(snapshotService.getCachedSnapshot(DIAGRAM_ID)).isEmpty();
    }

    @Test
    @DisplayName("handoff - 빈 로드 후 외부에서 DB가 채워지면 handoff는 빈 snapshot이 아닌 DB snapshot을 준다")
    void handoff_afterEmptyLoadThenExternalFill_returnsDbSnapshot() {
        // given
        final var resourceKeyFactory = new DiagramCollaborationResourceKeyFactory();
        final var policy = new DiagramCollaborationHandoffPolicy(roomManager, snapshotService, resourceKeyFactory);
        final var store = new DiagramCollaborationSnapshotStore(snapshotService, resourceKeyFactory);
        final var resourceKey = DiagramCollaborationResourceKeys.forDiagramId(DIAGRAM_ID);
        final var filled = persistedSnapshot();
        when(roomManager.peekMergedUpdates(DIAGRAM_ID)).thenReturn(new byte[0]);
        when(diagramRepository.findYdocSnapshotById(DIAGRAM_ID))
            .thenReturn(Optional.empty())
            .thenReturn(Optional.of(filled));

        // when
        final var first = policy.buildHandoffSnapshot(resourceKey, store);
        final var second = policy.buildHandoffSnapshot(resourceKey, store);

        // then
        assertThat(first.snapshot()).isEmpty();
        assertThat(second.snapshot()).isEqualTo(filled);
    }

    @Test
    @DisplayName("정상 snapshot은 계속 캐시된다 - 반복 로드가 DB를 다시 조회하지 않는다")
    void loadSnapshot_nonEmpty_isCached() {
        // given
        final var filled = persistedSnapshot();
        when(diagramRepository.findYdocSnapshotById(DIAGRAM_ID)).thenReturn(Optional.of(filled));

        // when
        final var first = snapshotService.loadSnapshot(DIAGRAM_ID);
        final var second = snapshotService.loadSnapshot(DIAGRAM_ID);

        // then
        assertThat(first).isEqualTo(filled);
        assertThat(second).isEqualTo(filled);
        assertThat(snapshotService.getCachedSnapshot(DIAGRAM_ID)).contains(filled);
        verify(diagramRepository, times(1)).findYdocSnapshotById(DIAGRAM_ID);
    }

    @Test
    @DisplayName("flush 경계 - 빈 로드 뒤 saveSnapshotWithUpdates가 캐시를 갱신해 DB 재조회 없이 새 값을 준다")
    void flushBoundary_afterEmptyLoad_cacheIsRefreshed() {
        // given
        final var merged = YjsUpdateFormat.encode(List.of(new byte[] { 9, 9, 9 }));
        when(diagramRepository.findYdocSnapshotById(DIAGRAM_ID)).thenReturn(Optional.empty());
        when(diagramRepository.findContentRevisionForUpdate(DIAGRAM_ID)).thenReturn(3L);
        when(diagramRepository.updateYdocSnapshotAndRevisionById(eq(DIAGRAM_ID), any(byte[].class), eq(3L))).thenReturn(
            1L
        );
        assertThat(snapshotService.loadSnapshot(DIAGRAM_ID)).isEmpty();

        // when
        snapshotService.saveSnapshotWithUpdates(DIAGRAM_ID, merged);

        // then
        assertThat(snapshotService.getCachedSnapshot(DIAGRAM_ID)).contains(merged);
        assertThat(snapshotService.loadSnapshot(DIAGRAM_ID)).isEqualTo(merged);
    }

    @Test
    @DisplayName("replace 경계 - 빈 로드 뒤 클라이언트 전체 상태 교체가 캐시를 갱신한다")
    void replaceBoundary_afterEmptyLoad_cacheIsRefreshed() {
        // given
        final var fullState = new byte[] { 4, 5, 6 };
        when(roomManager.getFlushLock(DIAGRAM_ID)).thenReturn(new Object());
        // 클라이언트 교체는 캐시를 덮어쓰지 않고 비운다(flush와의 경합으로 캐시가 DB보다 과거로 가지 않도록).
        // 따라서 DB 목이 쓰기를 반영해야 다음 조회가 새 snapshot을 본다.
        final var dbSnapshot = new java.util.concurrent.atomic.AtomicReference<byte[]>(new byte[0]);
        when(diagramRepository.findYdocSnapshotById(DIAGRAM_ID)).thenAnswer((invocation) ->
            dbSnapshot.get().length == 0 ? Optional.empty() : Optional.of(dbSnapshot.get())
        );
        when(diagramRepository.findContentRevisionForUpdate(DIAGRAM_ID)).thenReturn(5L);
        when(diagramRepository.updateYdocSnapshotAndRevisionById(eq(DIAGRAM_ID), any(byte[].class), eq(5L))).thenAnswer(
            (invocation) -> {
                dbSnapshot.set(invocation.getArgument(1));
                return 1L;
            }
        );
        assertThat(snapshotService.loadSnapshot(DIAGRAM_ID)).isEmpty();

        // when
        final var replaced = snapshotService.replaceSnapshotWithClientState(DIAGRAM_ID, "5", fullState, false);

        // then
        assertThat(replaced).isTrue();
        assertThat(snapshotService.loadSnapshot(DIAGRAM_ID)).isEqualTo(YjsUpdateFormat.encode(List.of(fullState)));
    }

    @Test
    @DisplayName("REST reconcile 경계 - 빈 로드 뒤 authoritative snapshot 저장이 캐시를 갱신한다")
    void restReconcileBoundary_afterEmptyLoad_cacheIsRefreshed() {
        // given
        final var fullState = new byte[] { 7, 8 };
        // 첫 로드는 빈 DB, authoritative 저장(유스케이스)이 DB에 snapshot을 쓴 뒤 정렬을 부른다
        when(diagramRepository.findYdocSnapshotById(DIAGRAM_ID)).thenReturn(
            Optional.empty(),
            Optional.of(YjsUpdateFormat.encode(List.of(fullState)))
        );
        when(roomManager.getFlushLock(DIAGRAM_ID)).thenReturn(new Object());
        assertThat(snapshotService.loadSnapshot(DIAGRAM_ID)).isEmpty();

        // when - 정렬은 빈 캐시를 비워 다음 조회가 커밋된 DB를 읽게 한다(room 버퍼는 교체하지 않는다)
        snapshotService.reconcileRealtimeStateWithPersistedContent(DIAGRAM_ID, fullState);

        // then
        assertThat(snapshotService.loadSnapshot(DIAGRAM_ID)).isEqualTo(YjsUpdateFormat.encode(List.of(fullState)));
    }

    @Test
    @DisplayName(
        "동시성 - 로더가 빈 DB를 읽는 중에 REST 교체가 DB UPDATE를 끝낸 뒤 로더가 끝나도 최종 값은 새 snapshot이다"
    )
    void concurrentLoadAndRestReplace_neverLeavesStaleEmpty() throws Exception {
        // given - 순서를 latch로 고정한다: ① 로더가 빈 DB를 읽는 중 정지 → ② 교체 경로가 DB UPDATE 완료 → ③ 로더 해제
        final var fullState = new byte[] { 4, 5, 6 };
        final var expected = YjsUpdateFormat.encode(List.of(fullState));
        when(roomManager.getFlushLock(DIAGRAM_ID)).thenReturn(new Object());
        final var loaderInsideRead = new CountDownLatch(1);
        final var replacerUpdatedDb = new CountDownLatch(1);
        final var releaseLoader = new CountDownLatch(1);
        final var reads = new AtomicInteger();
        final var dbSnapshot = new java.util.concurrent.atomic.AtomicReference<byte[]>(new byte[0]);
        when(diagramRepository.findYdocSnapshotById(DIAGRAM_ID)).thenAnswer((invocation) -> {
            // 첫 읽기(로더)는 교체 이전의 빈 DB를 관측한 채로 정지한다.
            final var observed = dbSnapshot.get();
            if (reads.getAndIncrement() == 0) {
                loaderInsideRead.countDown();
                releaseLoader.await(60, TimeUnit.SECONDS);
            }
            return observed.length == 0 ? Optional.empty() : Optional.of(observed);
        });
        when(diagramRepository.findContentRevisionForUpdate(DIAGRAM_ID)).thenReturn(5L);
        when(diagramRepository.updateYdocSnapshotAndRevisionById(eq(DIAGRAM_ID), any(byte[].class), eq(5L))).thenAnswer(
            (invocation) -> {
                dbSnapshot.set(invocation.getArgument(1));
                replacerUpdatedDb.countDown();
                return 1L;
            }
        );
        final var executor = Executors.newFixedThreadPool(2);
        try {
            final var loader = executor.submit(() -> snapshotService.loadSnapshot(DIAGRAM_ID));
            assertThat(loaderInsideRead.await(60, TimeUnit.SECONDS)).isTrue();
            final var replacer = executor.submit(() ->
                snapshotService.replaceSnapshotWithClientState(DIAGRAM_ID, "5", fullState, false)
            );
            assertThat(replacerUpdatedDb.await(60, TimeUnit.SECONDS)).isTrue();
            releaseLoader.countDown();
            loader.get(60, TimeUnit.SECONDS);
            assertThat(replacer.get(60, TimeUnit.SECONDS)).isTrue();
        } finally {
            executor.shutdownNow();
        }

        // then - 어떤 순서로 끝나도 캐시에는 빈 값이 남지 않고(비어 있거나 새 값), 조회하면 교체된 snapshot이 보인다
        assertThat(snapshotService.getCachedSnapshot(DIAGRAM_ID).orElse(expected)).isEqualTo(expected);
        assertThat(snapshotService.loadSnapshot(DIAGRAM_ID)).isEqualTo(expected);
    }
}
