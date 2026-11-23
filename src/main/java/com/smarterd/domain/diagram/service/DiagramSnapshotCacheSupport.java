package com.smarterd.domain.diagram.service;

import com.smarterd.domain.diagram.repository.DiagramRepository;
import com.smarterd.domain.diagram.repository.SnapshotWithRevision;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 최근 persisted Y.Doc snapshot 캐시를 관리한다.
 *
 * <p><b>빈 값은 캐시하지 않는다.</b> 0바이트는 "DB에 snapshot이 아직 없다"는 일시적 관측일 뿐이며,
 * 이 프로세스가 모르는 경로(다른 인스턴스, 직접 SQL 등)가 이후 DB를 채워도 무효화 신호가 없다.
 * 빈 값을 캐시하면 handoff가 DB를 다시 보지 않고 {@code snapshotBytes=0}과 빈 문서 확인
 * (EMPTY_DOCUMENT_INITIALIZED)을 내보내 클라이언트가 문서를 새로 초기화할 수 있다.
 * 삭제 이력이 있는 정상 빈 문서도 길이 접두 포맷으로 인코딩되어 0바이트가 아니므로 정상 캐시 대상이다.
 * 빈 문서가 반복 조회되는 비용(문서당 요청마다 가벼운 단건 SELECT)은 정확성을 위해 감수한다.</p>
 */
final class DiagramSnapshotCacheSupport {

    private final DiagramRepository diagramRepository;
    private final DiagramSnapshotEncodingSupport encodingSupport;
    private final Map<Long, byte[]> snapshotCache = new ConcurrentHashMap<>();
    /** 최근 DB에 flush한 room update (클라이언트 전체 상태 저장이 이미 받은 update를 잃지 않게 한다 — QA r23) */
    private final DiagramRecentlyFlushedUpdates recentlyFlushed = new DiagramRecentlyFlushedUpdates();

    /**
     * @param diagramRepository 다이어그램 레포지토리
     * @param encodingSupport snapshot 인코딩 지원 객체
     */
    DiagramSnapshotCacheSupport(DiagramRepository diagramRepository, DiagramSnapshotEncodingSupport encodingSupport) {
        this.diagramRepository = diagramRepository;
        this.encodingSupport = encodingSupport;
    }

    /**
     * DB 또는 캐시에서 Y.Doc snapshot을 로드한다.
     *
     * <p>DB 결과가 없거나 0바이트이면 캐시에 남기지 않고 빈 배열만 반환한다.
     * ({@code computeIfAbsent}에서 {@code null}을 반환하면 매핑이 생성되지 않는다.)</p>
     *
     * @param diagramId 다이어그램 ID
     * @return Y.Doc snapshot 바이트. 저장된 snapshot이 없으면 빈 배열
     */
    byte[] loadSnapshot(Long diagramId) {
        final var loaded = snapshotCache.computeIfAbsent(diagramId, (id) ->
            diagramRepository
                .findYdocSnapshotById(id)
                .filter((snapshot) -> snapshot.length > 0)
                .orElse(null)
        );
        return loaded == null ? new byte[0] : loaded;
    }

    /**
     * 캐시된 snapshot을 조회한다.
     *
     * @param diagramId 다이어그램 ID
     * @return 캐시된 snapshot Optional. 빈 값은 캐시 대상이 아니므로 항상 비어 있지 않은 값만 담긴다.
     */
    Optional<byte[]> getCachedSnapshot(Long diagramId) {
        return Optional.ofNullable(snapshotCache.get(diagramId)).filter((snapshot) -> snapshot.length > 0);
    }

    /**
     * Y.Doc snapshot과 revision을 DB에서 조회한다.
     *
     * @param diagramId 다이어그램 ID
     * @return snapshot/revision Optional
     */
    Optional<SnapshotWithRevision> loadSnapshotWithRevision(Long diagramId) {
        return diagramRepository.findYdocSnapshotWithRevisionById(diagramId);
    }

    /**
     * 캐시된 snapshot을 제거한다.
     *
     * @param diagramId 다이어그램 ID
     */
    void evictCachedSnapshot(Long diagramId) {
        snapshotCache.remove(diagramId);
    }

    /**
     * 캐시에 snapshot을 저장한다. 빈 snapshot이면 기존 항목만 제거한다.
     *
     * @param diagramId 다이어그램 ID
     * @param snapshot snapshot 바이트
     */
    void cacheSnapshot(Long diagramId, byte[] snapshot) {
        if (snapshot.length == 0) {
            snapshotCache.remove(diagramId);
            return;
        }
        snapshotCache.put(diagramId, snapshot);
    }

    /**
     * 캐시에서 snapshot을 제거한다.
     *
     * @param diagramId 다이어그램 ID
     */
    void removeSnapshot(Long diagramId) {
        snapshotCache.remove(diagramId);
    }

    /**
     * 전체 상태 update를 snapshot 포맷으로 인코딩해 캐시에 저장한다.
     *
     * @param diagramId 다이어그램 ID
     * @param fullStateUpdate 전체 Y.Doc 상태 update
     */
    void cacheFullStateUpdate(Long diagramId, byte[] fullStateUpdate) {
        snapshotCache.put(diagramId, encodingSupport.encodeSingleUpdate(fullStateUpdate));
    }

    /**
     * 기존 snapshot과 update를 연결한다.
     *
     * @param diagramId 다이어그램 ID
     * @param existingSnapshot 기존 snapshot
     * @param mergedUpdates 병합 update
     * @return 연결된 snapshot
     */
    byte[] combineSnapshotAndUpdates(Long diagramId, byte[] existingSnapshot, byte[] mergedUpdates) {
        return encodingSupport.combineSnapshotAndUpdates(diagramId, existingSnapshot, mergedUpdates);
    }

    /**
     * DB에 flush한 room update를 잠시 기록한다.
     *
     * @param diagramId 다이어그램 ID
     * @param mergedUpdates flush한 update
     */
    void recordFlushedUpdates(Long diagramId, byte[] mergedUpdates) {
        recentlyFlushed.record(diagramId, mergedUpdates);
    }

    /**
     * 최근 flush한 update를 꺼낸다 (클라이언트 상태 저장 뒤 room 버퍼에 되돌려 다음 flush가 다시 기록하게 한다).
     *
     * @param diagramId 다이어그램 ID
     * @return YLPF로 묶은 update. 없으면 빈 배열
     */
    byte[] takeRecentlyFlushedUpdates(Long diagramId) {
        return recentlyFlushed.takeRecent(diagramId);
    }

    /**
     * 최근 flush 기록을 지운다 (room 폐기).
     *
     * @param diagramId 다이어그램 ID
     */
    void clearRecentlyFlushedUpdates(Long diagramId) {
        recentlyFlushed.clear(diagramId);
    }
}
