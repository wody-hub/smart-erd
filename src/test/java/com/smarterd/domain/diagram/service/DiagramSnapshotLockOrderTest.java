package com.smarterd.domain.diagram.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smarterd.domain.diagram.repository.DiagramRepository;
import com.smarterd.domain.diagram.websocket.room.DiagramRoomManager;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.locks.ReentrantLock;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.AbstractPlatformTransactionManager;
import org.springframework.transaction.support.DefaultTransactionStatus;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 스냅샷 저장 경로의 락 순서 회귀 테스트.
 *
 * <p>flush 경로는 room flush 락 → DB 행 락 순서로 잠근다. 클라이언트 상태 교체 경로가
 * DB 행 락을 쥔 채 room flush 락을 요청하면 두 경로가 교착해 서버의 모든 WebSocket 입장이 멈춘다
 * (2026-11-19 장애). 따라서 room 상태를 바꾸는 호출은 DB 행 락이 풀린 커밋 이후에만 일어나야 한다.</p>
 */
class DiagramSnapshotLockOrderTest {

    private static final long DIAGRAM_ID = 724L;

    /** DB 행 락(PESSIMISTIC_WRITE) 보유 여부. 락 획득 쿼리에서 켜지고 커밋/롤백에서 꺼진다. */
    private final AtomicBoolean rowLockHeld = new AtomicBoolean(false);

    private final List<String> events = new ArrayList<>();
    private DiagramRepository repository;
    private DiagramRoomManager roomManager;
    private DiagramSnapshotCacheSupport cacheSupport;
    private DiagramSnapshotPersistenceSupport support;
    private TransactionTemplate transactionTemplate;

    @BeforeEach
    void setUp() {
        repository = mock(DiagramRepository.class);
        roomManager = mock(DiagramRoomManager.class);
        cacheSupport = mock(DiagramSnapshotCacheSupport.class);
        support = new DiagramSnapshotPersistenceSupport(
            repository,
            roomManager,
            cacheSupport,
            new DiagramSnapshotEncodingSupport()
        );
        transactionTemplate = new TransactionTemplate(new RowLockReleasingTransactionManager());

        when(repository.findContentRevisionForUpdate(DIAGRAM_ID)).thenAnswer((invocation) -> {
            rowLockHeld.set(true);
            events.add("row-lock-acquired");
            return 5L;
        });
        when(repository.updateYdocSnapshotAndRevisionById(eq(DIAGRAM_ID), any(), anyLong())).thenReturn(1L);
        when(roomManager.getFlushLock(DIAGRAM_ID)).thenReturn(new Object());
    }

    @Test
    @DisplayName("클라이언트 상태 교체: room 락 아래 정렬(캐시 비우기)은 DB 행 락이 풀린 커밋 이후에 일어난다")
    void replaceSnapshotWithClientState_touchesRoomOnlyAfterRowLockReleased() {
        final var lockHeldDuringRoomCall = new AtomicBoolean(true);
        org.mockito.Mockito.doAnswer((invocation) -> {
            lockHeldDuringRoomCall.set(rowLockHeld.get());
            events.add("room-replace");
            return null;
        })
            .when(cacheSupport)
            .removeSnapshot(DIAGRAM_ID);

        final var saved = transactionTemplate.execute((status) ->
            support.replaceSnapshotWithClientState(DIAGRAM_ID, "5", new byte[] { 1, 2, 3 }, false)
        );

        assertThat(saved).isTrue();
        assertThat(lockHeldDuringRoomCall.get())
            .as("room 락 아래 정렬은 DB 행 락을 쥔 채 호출되면 flush 경로와 교착한다")
            .isFalse();
        assertThat(events).containsExactly("row-lock-acquired", "commit", "room-replace");
        verify(cacheSupport, never()).cacheSnapshot(anyLong(), any());
        verify(roomManager, never()).replaceUpdates(anyLong(), any());
    }

    @Test
    @DisplayName("클라이언트 상태 교체: 롤백되면 room 버퍼와 캐시는 바뀌지 않는다")
    void replaceSnapshotWithClientState_rollbackLeavesRoomAndCacheUntouched() {
        transactionTemplate.execute((status) -> {
            support.replaceSnapshotWithClientState(DIAGRAM_ID, "5", new byte[] { 1, 2, 3 }, false);
            status.setRollbackOnly();
            return null;
        });

        verify(roomManager, never()).replaceUpdates(anyLong(), any());
        verify(cacheSupport, never()).removeSnapshot(anyLong());
        assertThat(rowLockHeld.get()).isFalse();
    }

    @Test
    @DisplayName("트랜잭션 밖에서 호출하면 즉시 반영된다")
    void replaceSnapshotWithClientState_withoutTransaction_appliesImmediately() {
        final var saved = support.replaceSnapshotWithClientState(DIAGRAM_ID, "5", new byte[] { 1, 2, 3 }, false);

        assertThat(saved).isTrue();
        verify(cacheSupport).removeSnapshot(DIAGRAM_ID);
        verify(roomManager, never()).replaceUpdates(anyLong(), any());
    }

    @Test
    @DisplayName("기대 revision이 다르면 충돌 예외이고 room·캐시는 바뀌지 않는다")
    void replaceSnapshotWithClientState_staleRevision_touchesNothing() {
        org.assertj.core.api.Assertions.assertThatThrownBy(() ->
            transactionTemplate.execute((status) ->
                support.replaceSnapshotWithClientState(DIAGRAM_ID, "4", new byte[] { 1 }, false)
            )
        ).isInstanceOf(com.smarterd.domain.common.exception.ConflictException.class);

        verify(roomManager, never()).replaceUpdates(anyLong(), any());
        verify(cacheSupport, never()).removeSnapshot(anyLong());
        assertThat(rowLockHeld.get()).isFalse();
    }

    @Test
    @DisplayName("두 스레드: flush가 room 락을 쥔 채 행 락을 기다려도 클라이언트 교체와 교착하지 않는다")
    void replaceSnapshotWithClientState_doesNotDeadlockWithFlushHoldingRoomLock() throws Exception {
        final var roomLock = new Object();
        final var rowLock = new ReentrantLock();
        final var rowLockTaken = new CountDownLatch(1);
        final var flushHoldsRoomLock = new CountDownLatch(1);

        // 교체 경로: findContentRevisionForUpdate가 행 락을 잡고(커밋에서 해제), room 락은 실제 monitor로 모사한다.
        when(roomManager.getFlushLock(DIAGRAM_ID)).thenReturn(roomLock);
        when(repository.findContentRevisionForUpdate(DIAGRAM_ID)).thenAnswer((invocation) -> {
            rowLock.lock();
            rowLockTaken.countDown();
            // flush가 room 락을 잡고 행 락을 기다리기 시작한 뒤에 진행해 교착 조건을 만든다.
            flushHoldsRoomLock.await(5, TimeUnit.SECONDS);
            Thread.sleep(200);
            return 5L;
        });
        org.mockito.Mockito.doAnswer((invocation) -> {
            synchronized (roomLock) {
                return null;
            }
        })
            .when(cacheSupport)
            .removeSnapshot(DIAGRAM_ID);
        final var releasingManager = new AbstractPlatformTransactionManager() {
            @Override
            protected Object doGetTransaction() {
                return new Object();
            }

            @Override
            protected void doBegin(Object transaction, TransactionDefinition definition) {}

            @Override
            protected void doCommit(DefaultTransactionStatus status) {
                if (rowLock.isHeldByCurrentThread()) {
                    rowLock.unlock();
                }
            }

            @Override
            protected void doRollback(DefaultTransactionStatus status) {
                if (rowLock.isHeldByCurrentThread()) {
                    rowLock.unlock();
                }
            }
        };

        final var executor = Executors.newFixedThreadPool(2);
        try {
            final var replace = executor.submit(() ->
                new TransactionTemplate(releasingManager).execute((status) ->
                    support.replaceSnapshotWithClientState(DIAGRAM_ID, "5", new byte[] { 1 }, false)
                )
            );
            assertThat(rowLockTaken.await(5, TimeUnit.SECONDS)).isTrue();

            // flush 경로: room 락 → 행 락(모니터를 쥔 채 대기)
            final var flush = executor.submit(() -> {
                synchronized (roomLock) {
                    flushHoldsRoomLock.countDown();
                    final var acquired = rowLock.tryLock(5, TimeUnit.SECONDS);
                    if (acquired) {
                        rowLock.unlock();
                    }
                    return acquired;
                }
            });

            assertThat(flush.get(10, TimeUnit.SECONDS))
                .as("flush가 행 락을 얻지 못하면 교체 경로가 행 락을 쥔 채 room 락을 기다리는 교착이다")
                .isTrue();
            assertThat(replace.get(10, TimeUnit.SECONDS)).isTrue();
        } finally {
            executor.shutdownNow();
        }
    }

    /** 커밋/롤백 시점에 DB 행 락을 해제하는 최소 트랜잭션 매니저. */
    private final class RowLockReleasingTransactionManager extends AbstractPlatformTransactionManager {

        @Override
        protected Object doGetTransaction() {
            return new Object();
        }

        @Override
        protected void doBegin(Object transaction, TransactionDefinition definition) {
            rowLockHeld.set(false);
        }

        @Override
        protected void doCommit(DefaultTransactionStatus status) {
            rowLockHeld.set(false);
            events.add("commit");
        }

        @Override
        protected void doRollback(DefaultTransactionStatus status) {
            rowLockHeld.set(false);
            events.add("rollback");
        }
    }
}
