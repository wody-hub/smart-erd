package com.smarterd.domain.diagram.service;

import com.smarterd.domain.common.exception.ConflictException;
import com.smarterd.domain.common.message.MessageCode;
import com.smarterd.domain.diagram.repository.DiagramRepository;
import com.smarterd.domain.diagram.websocket.room.DiagramRoomManager;
import lombok.extern.slf4j.Slf4j;

/**
 * Y.Doc snapshot의 직접 저장 경로를 담당한다.
 */
@Slf4j
final class DiagramSnapshotPersistenceSupport {

    private final DiagramRepository diagramRepository;
    private final DiagramRoomManager roomManager;
    private final DiagramSnapshotCacheSupport cacheSupport;
    private final DiagramSnapshotEncodingSupport encodingSupport;

    /**
     * @param diagramRepository 다이어그램 레포지토리
     * @param roomManager 방 관리자
     * @param cacheSupport snapshot 캐시 지원 객체
     * @param encodingSupport snapshot 인코딩 지원 객체
     */
    DiagramSnapshotPersistenceSupport(
        DiagramRepository diagramRepository,
        DiagramRoomManager roomManager,
        DiagramSnapshotCacheSupport cacheSupport,
        DiagramSnapshotEncodingSupport encodingSupport
    ) {
        this.diagramRepository = diagramRepository;
        this.roomManager = roomManager;
        this.cacheSupport = cacheSupport;
        this.encodingSupport = encodingSupport;
    }

    /**
     * 누적 update를 기존 DB snapshot에 연결하여 저장한다.
     *
     * @param diagramId 다이어그램 ID
     * @param mergedUpdates 병합된 Yjs update
     */
    void saveSnapshotWithUpdates(Long diagramId, byte[] mergedUpdates) {
        final var contentRevision = diagramRepository.findContentRevisionForUpdate(diagramId);
        if (contentRevision == null) {
            log.warn("스냅샷 저장 실패: 다이어그램 미존재 (id={})", diagramId);
            return;
        }
        final var existingSnapshot = diagramRepository.findYdocSnapshotById(diagramId).orElse(new byte[0]);
        final var combined = cacheSupport.combineSnapshotAndUpdates(diagramId, existingSnapshot, mergedUpdates);
        final var updated = diagramRepository.updateYdocSnapshotAndRevisionById(diagramId, combined, contentRevision);
        if (updated == 0) {
            log.warn("스냅샷 저장 실패: 다이어그램 미존재 (id={})", diagramId);
            return;
        }
        cacheSupport.cacheSnapshot(diagramId, combined);
        final var savedUpdates = mergedUpdates.clone();
        DiagramAfterCommit.run(() -> cacheSupport.recordFlushedUpdates(diagramId, savedUpdates));
        log.info(
            "Y.Doc 스냅샷 저장 완료: diagramId={}, size={}bytes, snapshotRevision={}",
            diagramId,
            combined.length,
            contentRevision
        );
    }

    /**
     * 클라이언트가 보낸 전체 상태로 persisted snapshot을 즉시 교체한다.
     *
     * @param diagramId 다이어그램 ID
     * @param expectedContentRevision 기대 contentRevision
     * @param fullStateUpdate 전체 Y.Doc 상태 update
     * @param persistOnlyIfMissing 기존 snapshot이 없을 때만 저장할지 여부
     * @return 저장 성공 여부
     */
    boolean replaceSnapshotWithClientState(
        Long diagramId,
        String expectedContentRevision,
        byte[] fullStateUpdate,
        boolean persistOnlyIfMissing
    ) {
        if (fullStateUpdate == null || fullStateUpdate.length == 0) {
            return false;
        }

        final var contentRevision = diagramRepository.findContentRevisionForUpdate(diagramId);
        if (contentRevision == null) {
            log.warn("클라이언트 snapshot 저장 실패: 다이어그램 미존재 (id={})", diagramId);
            return false;
        }
        if (!String.valueOf(contentRevision).equals(expectedContentRevision)) {
            throw new ConflictException(MessageCode.ERROR_BUSINESS_DIAGRAM_SNAPSHOT_STALE.code());
        }
        if (persistOnlyIfMissing && diagramRepository.findYdocSnapshotById(diagramId).orElse(new byte[0]).length > 0) {
            return false;
        }

        final var snapshot = encodingSupport.encodeSingleUpdate(fullStateUpdate);
        final var updated = diagramRepository.updateYdocSnapshotAndRevisionById(diagramId, snapshot, contentRevision);
        if (updated == 0) {
            log.warn("클라이언트 snapshot 저장 실패: UPDATE 실패 (id={})", diagramId);
            return false;
        }

        // DB 행 락을 쥔 채 room flush 락을 잡으면 flush 경로(flush 락 → DB 행 락)와 교착한다.
        // 메모리 상태(캐시·room 버퍼) 반영은 커밋 이후(DB 락 해제 후)로 미룬다.
        // 캐시는 덮어쓰지 않고 비운다. 커밋과 이 콜백 사이에 flush가 (클라이언트 상태 + 기존 버퍼 update)를
        // DB·캐시에 기록했다면, 클라이언트 상태만으로 캐시를 덮어쓰면 캐시가 DB보다 과거로 돌아간다.
        // 비우면 다음 조회가 커밋된 DB를 읽는다.
        // room 버퍼는 교체하지 않는다: 클라이언트가 상태를 인코딩한 뒤 서버가 받은 다른 클라이언트의 update가
        // 버퍼에 있을 수 있다(교체하면 사라져 이후 update가 미해결 참조가 된다 — QA r23). 클라이언트 상태는 DB에
        // 들어갔으므로 버퍼는 그대로 두고, 같은 이유로 최근 flush한 update도 버퍼에 되돌려 다음 flush가 다시
        // 이어 붙이게 한다(중복 적용 안전). 모두 flush와 같은 락 아래에서 수행한다.
        DiagramAfterCommit.run(() -> {
            synchronized (roomManager.getFlushLock(diagramId)) {
                cacheSupport.removeSnapshot(diagramId);
                restoreRecentlyFlushed(diagramId);
            }
        });
        log.info(
            "클라이언트 Y.Doc 스냅샷 저장 완료: diagramId={}, size={}bytes, snapshotRevision={}",
            diagramId,
            snapshot.length,
            contentRevision
        );
        return true;
    }

    /**
     * 최근 flush한 update를 room 버퍼에 되돌린다 (클라이언트 상태에 없을 수 있는 update를 다음 flush가 다시 기록한다).
     *
     * @param diagramId 다이어그램 ID
     */
    private void restoreRecentlyFlushed(Long diagramId) {
        final var recent = cacheSupport.takeRecentlyFlushedUpdates(diagramId);
        if (recent != null && recent.length > 0 && !roomManager.restoreUpdates(diagramId, recent)) {
            log.error("최근 flush update 복원 실패 (diagramId={})", diagramId);
        }
    }
}
