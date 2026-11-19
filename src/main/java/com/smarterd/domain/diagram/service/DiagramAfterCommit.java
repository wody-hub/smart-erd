package com.smarterd.domain.diagram.service;

import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * 트랜잭션 커밋 이후에 메모리 상태(room 버퍼, 캐시) 변경을 실행하는 헬퍼.
 *
 * <p>DB 행 락(PESSIMISTIC_WRITE)을 쥔 트랜잭션 안에서 room flush 락을 잡으면
 * flush 경로(flush 락 → DB 행 락)와 락 순서가 뒤집혀 교착이 발생한다.
 * 따라서 room 상태를 바꾸는 작업은 DB 락이 풀린 커밋 이후에 실행해야 한다.</p>
 */
final class DiagramAfterCommit {

    private DiagramAfterCommit() {}

    /**
     * 현재 트랜잭션이 있으면 커밋 이후에, 없으면 즉시 작업을 실행한다.
     *
     * @param task 실행할 작업
     */
    static void run(Runnable task) {
        if (
            TransactionSynchronizationManager.isSynchronizationActive() &&
            TransactionSynchronizationManager.isActualTransactionActive()
        ) {
            TransactionSynchronizationManager.registerSynchronization(
                new TransactionSynchronization() {
                    /**
                     * 트랜잭션 커밋 후 등록된 작업을 실행한다.
                     */
                    @Override
                    public void afterCommit() {
                        task.run();
                    }
                }
            );
            return;
        }
        task.run();
    }
}
