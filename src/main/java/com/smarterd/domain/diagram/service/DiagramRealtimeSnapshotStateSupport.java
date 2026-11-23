package com.smarterd.domain.diagram.service;

import com.smarterd.domain.diagram.websocket.room.DiagramRoomManager;
import lombok.extern.slf4j.Slf4j;

/**
 * persisted snapshot 변경 이후 realtime room/cache 상태 정렬을 담당한다.
 */
@Slf4j
final class DiagramRealtimeSnapshotStateSupport {

    private final DiagramRoomManager roomManager;
    private final DiagramSnapshotCacheSupport cacheSupport;
    private final DiagramSnapshotCompactionSupport compactionSupport;

    /**
     * @param roomManager 방 관리자
     * @param cacheSupport snapshot 캐시 지원 객체
     * @param compactionSupport 컴팩션 지원 객체
     */
    DiagramRealtimeSnapshotStateSupport(
        DiagramRoomManager roomManager,
        DiagramSnapshotCacheSupport cacheSupport,
        DiagramSnapshotCompactionSupport compactionSupport
    ) {
        this.roomManager = roomManager;
        this.cacheSupport = cacheSupport;
        this.compactionSupport = compactionSupport;
    }

    /**
     * 커밋 이후 persisted 기준으로 realtime 상태를 정렬한다.
     *
     * @param diagramId 다이어그램 ID
     * @param fullStateUpdate 전체 Y.Doc 상태 update
     */
    void reconcileAfterCommit(Long diagramId, byte[] fullStateUpdate) {
        final var snapshotCopy = fullStateUpdate == null ? null : fullStateUpdate.clone();
        DiagramAfterCommit.run(() -> reconcile(diagramId, snapshotCopy, true));
    }

    /**
     * 커밋 이후 persisted 기준으로 realtime 상태를 폐기한다.
     *
     * @param diagramId 다이어그램 ID
     */
    void discardAfterCommit(Long diagramId) {
        DiagramAfterCommit.run(() -> reconcile(diagramId, null, false));
    }

    /**
     * persisted 기준으로 realtime 상태를 정렬한다.
     *
     * @param diagramId 다이어그램 ID
     * @param fullStateUpdate 전체 Y.Doc 상태 update
     */
    void reconcile(Long diagramId, byte[] fullStateUpdate) {
        reconcile(diagramId, fullStateUpdate, false);
    }

    /**
     * persisted 기준으로 realtime 상태를 실제로 정렬한다.
     *
     * @param diagramId 다이어그램 ID
     * @param fullStateUpdate 전체 Y.Doc 상태 update
     * @param preserveActiveRoomWhenSnapshotMissing snapshot 부재 시 active room 보존 여부
     */
    private void reconcile(Long diagramId, byte[] fullStateUpdate, boolean preserveActiveRoomWhenSnapshotMissing) {
        if (fullStateUpdate == null || fullStateUpdate.length == 0) {
            cacheSupport.removeSnapshot(diagramId);
            compactionSupport.clearCompactionCoolDown(diagramId);
            if (preserveActiveRoomWhenSnapshotMissing && roomManager.getSessionCount(diagramId) > 0) {
                log.info(
                    "authoritative content 저장 후 realtime room 보존: diagramId={}, activeSessions={}",
                    diagramId,
                    roomManager.getSessionCount(diagramId)
                );
                return;
            }
            roomManager.discardRoom(diagramId);
            return;
        }

        // persisted snapshot에는 클라이언트 상태가 기존 프레임과 무손실로 병합됐다. room 버퍼를 그 상태로 교체하면
        // 클라이언트가 인코딩한 뒤 서버가 받은 다른 클라이언트의 update가 사라진다(QA r23). 버퍼는 그대로 두고
        // 다음 flush가 이어 붙이게 한다(중복 적용 안전). 캐시는 비워 다음 조회가 커밋된 DB를 읽게 한다.
        // 영속된 전체 상태가 덮는 버퍼 update는 지워 버퍼 상한이 다음 편집을 거부하지 않게 한다(리뷰 21).
        synchronized (roomManager.getFlushLock(diagramId)) {
            cacheSupport.removeSnapshot(diagramId);
            final var pruned = DiagramSnapshotFrameReducer.pruneRoomBuffer(roomManager, diagramId, fullStateUpdate);
            log.debug("authoritative 저장 후 버퍼 정리: diagramId={}, pruned={}", diagramId, pruned);
        }
    }
}
