package com.smarterd.domain.diagram.service;

import com.smarterd.domain.common.exception.ConflictException;
import com.smarterd.domain.common.message.MessageCode;
import com.smarterd.domain.diagram.repository.DiagramRepository;
import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateFormat;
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

    /**
     * @param diagramRepository 다이어그램 레포지토리
     * @param roomManager 방 관리자
     * @param cacheSupport snapshot 캐시 지원 객체
     */
    DiagramSnapshotPersistenceSupport(
        DiagramRepository diagramRepository,
        DiagramRoomManager roomManager,
        DiagramSnapshotCacheSupport cacheSupport
    ) {
        this.diagramRepository = diagramRepository;
        this.roomManager = roomManager;
        this.cacheSupport = cacheSupport;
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
        log.info(
            "Y.Doc 스냅샷 저장 완료: diagramId={}, size={}bytes, snapshotRevision={}",
            diagramId,
            combined.length,
            contentRevision
        );
    }

    /**
     * 클라이언트가 보낸 전체 상태를 persisted snapshot에 즉시 병합한다 (덮이는 프레임만 제거, 나머지는 보존).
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
        final var existingSnapshot = diagramRepository.findYdocSnapshotById(diagramId).orElse(new byte[0]);
        if (persistOnlyIfMissing && existingSnapshot.length > 0) {
            return false;
        }

        // 클라이언트 전체 상태는 기존 영속 데이터를 통째로 대체하지 않는다. 클라이언트가 상태를 인코딩한 뒤 서버가 받아
        // 영속한 다른 클라이언트의 update가 있을 수 있다(대체하면 사라져 이후 update가 미해결 참조가 된다 — QA r23).
        // 전체 상태가 struct·삭제를 모두 덮는 프레임만 제거해 크기를 "전체 상태 + 잔여분"으로 묶는다.
        // 행 잠금(findContentRevisionForUpdate) 아래 같은 트랜잭션에서 읽고 쓴다.
        final var reduced = DiagramSnapshotFrameReducer.reduce(
            YjsUpdateFormat.decode(existingSnapshot),
            fullStateUpdate
        );
        final var snapshot = YjsUpdateFormat.encode(reduced.frames());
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
        // room 버퍼는 통째로 교체하지 않는다: 클라이언트가 상태를 인코딩한 뒤 서버가 받은 다른 클라이언트의 update가
        // 버퍼에 있을 수 있다. 영속된 전체 상태가 덮는 버퍼 update만 지우고(버퍼 상한 보호, 리뷰 21) 전체 상태를 맨 앞에 둔다.
        // 버퍼 = [전체 상태] + 전체 상태가 덮지 못한 update (dev의 버퍼 교체의 무손실 상위집합). 전체 상태를 방에도 두므로
        // 커밋과 콜백 사이에 락 밖의 다른 저장이 DB를 비워도 방은 그 정보를 잃지 않고 다음 flush가 되살린다(리뷰 23).
        DiagramAfterCommit.run(() -> {
            synchronized (roomManager.getFlushLock(diagramId)) {
                cacheSupport.removeSnapshot(diagramId);
                final var pruned = DiagramSnapshotFrameReducer.supersedeRoomBuffer(
                    roomManager,
                    diagramId,
                    fullStateUpdate
                );
                log.debug("클라이언트 snapshot 저장 후 버퍼 정렬: diagramId={}, pruned={}", diagramId, pruned);
            }
        });
        log.info(
            "클라이언트 Y.Doc 스냅샷 저장 완료: diagramId={}, size={}bytes, snapshotRevision={}, superseded={}, retained={}, unparsed={}",
            diagramId,
            snapshot.length,
            contentRevision,
            reduced.superseded(),
            reduced.retained(),
            reduced.unparsed()
        );
        return true;
    }
}
