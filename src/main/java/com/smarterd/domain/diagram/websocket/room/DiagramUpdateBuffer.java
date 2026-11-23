package com.smarterd.domain.diagram.websocket.room;

import com.smarterd.domain.diagram.websocket.model.BufferedUpdate;
import com.smarterd.domain.diagram.websocket.model.DrainedUpdates;
import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Predicate;
import lombok.extern.slf4j.Slf4j;

/**
 * Yjs update 누적 버퍼와 dirty 상태를 관리하는 내부 저장소.
 *
 * <p>항목은 {@link BufferedUpdate}로 "이미 DB에 영속됨" 표시를 가진다. 크기 카운터는 {@code persisted=false}
 * (아직 flush되지 않은 편집) 바이트만 합산하므로, REST 전체 저장이 넣는 영속 완료 전체 상태는 몇 개가 쌓여도 상한에
 * 들지 않는다. drain·restore는 항목을 표시째 옮기고, 성공한 drain 뒤에는 아무 참조도 남지 않는다(리뷰 25).</p>
 */
@Slf4j
final class DiagramUpdateBuffer {

    /** 다이어그램 ID → 누적된 항목 리스트 */
    private final Map<Long, List<BufferedUpdate>> accumulatedUpdates = new ConcurrentHashMap<>();

    /** 다이어그램 ID → 아직 flush되지 않은(persisted=false) 항목 총 크기 (바이트) */
    private final Map<Long, AtomicLong> accumulatedSizes = new ConcurrentHashMap<>();

    /** 스냅샷이 변경되었지만 아직 DB에 저장되지 않은 다이어그램 ID 집합 */
    private final Set<Long> dirtyDiagramIds = ConcurrentHashMap.newKeySet();

    /** dirty 집합 복합 연산 동기화 전용 락 */
    private final Object dirtyLock = new Object();

    /**
     * Yjs update를 누적 리스트에 추가한다.
     *
     * @param diagramId      다이어그램 ID
     * @param update         순수 Yjs update 바이트 배열 (타입 바이트 제외)
     * @param maxBufferBytes 허용 최대 미flush 누적 바이트 크기
     * @return 추가 성공 여부 (false면 누적 크기 초과)
     */
    boolean appendUpdate(Long diagramId, byte[] update, long maxBufferBytes) {
        final var updates = listOf(diagramId);
        final var sizeCounter = counterOf(diagramId);

        // sizeCounter와 updates 리스트 상태를 원자적으로 관리하기 위해 updates 락 사용
        // drainAndMergeUpdates()와 동시 실행 시 카운터 불일치 방지
        synchronized (updates) {
            final var newSize = sizeCounter.addAndGet(update.length);
            if (newSize > maxBufferBytes) {
                sizeCounter.addAndGet(-update.length);
                return false;
            }
            updates.add(BufferedUpdate.unflushed(update));
        }

        markDirty(diagramId);
        return true;
    }

    /**
     * 누적된 항목을 원자적으로 drain(추출 + 비움)한다. drain 이후 새로 추가되는 update는 새 리스트에 누적된다.
     *
     * @param diagramId 다이어그램 ID
     * @return drain한 항목 묶음 (영속 표시 포함), 누적 데이터가 없으면 빈 묶음
     */
    DrainedUpdates drainAndMergeUpdates(Long diagramId) {
        final var updates = accumulatedUpdates.get(diagramId);
        if (updates == null || updates.isEmpty()) {
            return DrainedUpdates.EMPTY;
        }

        final List<BufferedUpdate> drained;
        synchronized (updates) {
            drained = new ArrayList<>(updates);
            updates.clear();
            // 크기 카운터 리셋: drain~set(0) 사이에 appendUpdate가 끼어드는 것을 방지
            final var sizeCounter = accumulatedSizes.get(diagramId);
            if (sizeCounter != null) {
                sizeCounter.set(0);
            }
        }

        return drained.isEmpty() ? DrainedUpdates.EMPTY : new DrainedUpdates(drained);
    }

    /**
     * 현재 누적된 update를 비우지 않고 병합 snapshot 형태로 반환한다.
     *
     * @param diagramId 다이어그램 ID
     * @return 병합된 바이트 배열, 누적 데이터가 없으면 빈 배열
     */
    byte[] peekMergedUpdates(Long diagramId) {
        final var updates = accumulatedUpdates.get(diagramId);
        if (updates == null || updates.isEmpty()) {
            return new byte[0];
        }

        synchronized (updates) {
            if (updates.isEmpty()) {
                return new byte[0];
            }
            return YjsUpdateFormat.encode(updates.stream().map(BufferedUpdate::bytes).toList());
        }
    }

    /**
     * drain한 항목을 영속 표시째 인메모리 버퍼에 복원한다 (dev와 같이 뒤에 추가).
     * flush 또는 컴팩션 실패 시 데이터 유실을 방지하기 위해 호출한다.
     *
     * @param diagramId      다이어그램 ID
     * @param drained        drain한 묶음 (null 또는 빈 묶음이면 무시)
     * @param maxBufferBytes 허용 최대 미flush 누적 바이트 크기 (초과해도 복원한다; 영속 보유 상한으로도 쓴다)
     * @return 복원 성공 여부
     */
    boolean restoreUpdates(Long diagramId, DrainedUpdates drained, long maxBufferBytes) {
        if (drained == null || drained.isEmpty()) {
            return true;
        }

        try {
            final var updates = listOf(diagramId);
            final var sizeCounter = counterOf(diagramId);
            var restoreSize = 0L;
            for (final var item : drained.items()) {
                if (!item.persisted()) {
                    restoreSize += item.bytes().length;
                }
            }

            synchronized (updates) {
                final var currentSize = sizeCounter.get();
                final var newSize = currentSize + restoreSize;
                updates.addAll(drained.items());
                sizeCounter.set(newSize);
                // drain과 복원 사이에 REST 콜백이 새 영속 상태를 넣었을 수 있다 → 복원 경로에도 같은 영속 보유 상한(리뷰 27)
                evictOldestPersisted(updates, maxBufferBytes);

                if (newSize > maxBufferBytes) {
                    // 복구 경로에서는 데이터 유실 방지를 우선한다.
                    log.warn(
                        "drain된 update 복원으로 버퍼 상한 초과 (diagramId={}, current={}B, restore={}B, max={}B)",
                        diagramId,
                        currentSize,
                        restoreSize,
                        maxBufferBytes
                    );
                }
            }

            markDirty(diagramId);
            log.info("drain된 update {}개 복원 완료 (diagramId={})", drained.items().size(), diagramId);
            return true;
        } catch (RuntimeException e) {
            log.error("drain된 update 복원 중 예외 발생 (diagramId={})", diagramId, e);
            return false;
        }
    }

    /**
     * 영속 표시 없는 병합 바이트(YLPF)를 미flush 편집으로 복원한다 (퇴장 flush 등 바이트만 가진 경로).
     *
     * @param diagramId      다이어그램 ID
     * @param mergedUpdates  YLPF 바이트 (null 또는 빈 배열이면 무시)
     * @param maxBufferBytes 허용 최대 미flush 누적 바이트 크기
     * @return 복원 성공 여부
     */
    boolean restoreUpdates(Long diagramId, byte[] mergedUpdates, long maxBufferBytes) {
        try {
            return restoreUpdates(diagramId, DrainedUpdates.ofMerged(mergedUpdates), maxBufferBytes);
        } catch (RuntimeException e) {
            log.error("drain된 update 복원 중 예외 발생 (diagramId={})", diagramId, e);
            return false;
        }
    }

    /**
     * 다이어그램의 누적 update 버퍼를 단일 update 기준으로 교체한다 (authoritative 저장 경로, dev 동작).
     *
     * 서버가 최신 전체 상태 스냅샷을 이미 확보한 경우, room 버퍼도 같은 상태 기준으로
     * 정렬해 이후 warm handoff/flush가 더 오래된 누적 update로 되돌아가지 않게 한다.
     *
     * @param diagramId 다이어그램 ID
     * @param update 최신 전체 상태를 나타내는 raw Yjs update
     */
    void replaceWithSingleUpdate(Long diagramId, byte[] update) {
        final var updates = listOf(diagramId);
        final var sizeCounter = counterOf(diagramId);

        synchronized (updates) {
            updates.clear();
            if (update != null && update.length > 0) {
                updates.add(BufferedUpdate.unflushed(update));
                sizeCounter.set(update.length);
            } else {
                sizeCounter.set(0);
            }
        }

        synchronized (dirtyLock) {
            if (update != null && update.length > 0) {
                dirtyDiagramIds.add(diagramId);
            } else {
                dirtyDiagramIds.remove(diagramId);
            }
        }
    }

    /**
     * 전체 상태가 덮는 누적 update를 제거하고 그 전체 상태를 영속 완료 항목으로 버퍼 맨 앞에 넣는다.
     *
     * <p>{@link #replaceWithSingleUpdate}의 무손실 상위집합: 버퍼 = [전체 상태] + 전체 상태가 덮지 못한 update.
     * 영속된 전체 상태를 방에도 두므로, 커밋과 이 호출 사이에 다른 저장이 DB를 비워도 방은 그 정보를 잃지 않고
     * 다음 flush가 되살린다. 전체 상태는 persisted=true라 상한에 들지 않는다(리뷰 21·23·25).</p>
     *
     * <p>영속 항목 보유 총량에는 상한이 있다: 넘으면 가장 오래된 영속 항목부터 버퍼에서 뺀다(이미 DB에 있으므로 일반
     * 경로 무손실). 가장 새 전체 상태는 크기와 무관하게 남기고, 미flush 항목은 절대 빼지 않는다. dev는 항상 마지막 전체
     * 상태 1개만 보유하므로 이 버퍼의 영속 보유량은 언제나 dev 이상이다(리뷰 26).</p>
     *
     * @param diagramId 다이어그램 ID
     * @param fullStateUpdate 영속된 전체 상태 update
     * @param covered 전체 상태가 덮는 update 판정
     * @param maxPersistedBytes 영속 항목 보유 총량 상한 (바이트)
     * @return 제거한 update 수 (덮인 항목 + 상한 초과로 뺀 오래된 영속 항목)
     */
    int supersedeUpdates(Long diagramId, byte[] fullStateUpdate, Predicate<byte[]> covered, long maxPersistedBytes) {
        final var updates = listOf(diagramId);
        var removedCount = removeMatching(diagramId, updates, (item) -> covered.test(item.bytes()));
        synchronized (updates) {
            updates.add(0, BufferedUpdate.persisted(fullStateUpdate));
            removedCount += evictOldestPersisted(updates, maxPersistedBytes);
        }
        markDirty(diagramId);
        return removedCount;
    }

    /**
     * 영속 항목 총량이 상한을 넘는 동안 가장 오래된(리스트 뒤쪽) 영속 항목을 뺀다. 가장 앞의(가장 새) 영속 항목과 미flush 항목은
     * 남긴다. REST 삽입과 실패 복원이 같은 락 안에서 함께 쓴다.
     *
     * @param updates 항목 리스트 (호출자가 락을 쥔 상태)
     * @param maxPersistedBytes 영속 항목 보유 총량 상한
     * @return 뺀 항목 수
     */
    private static int evictOldestPersisted(List<BufferedUpdate> updates, long maxPersistedBytes) {
        var persistedBytes = 0L;
        var newestPersistedIndex = -1;
        for (var index = 0; index < updates.size(); index++) {
            final var item = updates.get(index);
            if (item.persisted()) {
                persistedBytes += item.bytes().length;
                if (newestPersistedIndex < 0) {
                    newestPersistedIndex = index;
                }
            }
        }
        var evicted = 0;
        for (
            var index = updates.size() - 1;
            index > newestPersistedIndex && persistedBytes > maxPersistedBytes;
            index--
        ) {
            final var item = updates.get(index);
            if (item.persisted()) {
                updates.remove(index);
                persistedBytes -= item.bytes().length;
                evicted++;
            }
        }
        return evicted;
    }

    /**
     * 조건에 맞는 누적 update를 제거하고 미flush 크기 카운터를 줄인다.
     *
     * @param diagramId 다이어그램 ID
     * @param shouldRemove 제거할 update 판정
     * @return 제거한 update 수
     */
    int removeUpdates(Long diagramId, Predicate<byte[]> shouldRemove) {
        final var updates = accumulatedUpdates.get(diagramId);
        if (updates == null) {
            return 0;
        }
        return removeMatching(diagramId, updates, (item) -> shouldRemove.test(item.bytes()));
    }

    /**
     * 해당 다이어그램에 누적된 update가 있는지 확인한다.
     *
     * @param diagramId 다이어그램 ID
     * @return 누적 update 존재 여부
     */
    boolean hasUpdates(Long diagramId) {
        final var updates = accumulatedUpdates.get(diagramId);
        return updates != null && !updates.isEmpty();
    }

    /**
     * 다이어그램을 다시 dirty 상태로 표시한다.
     *
     * @param diagramId 다이어그램 ID
     */
    void reDirty(Long diagramId) {
        markDirty(diagramId);
    }

    /**
     * 변경되었지만 아직 DB에 저장되지 않은 다이어그램 ID를 원자적으로 반환하고 dirty 상태를 초기화한다.
     *
     * @return dirty 다이어그램 ID 집합
     */
    Set<Long> getDirtyIdsAndClear() {
        synchronized (dirtyLock) {
            final var ids = Set.copyOf(dirtyDiagramIds);
            dirtyDiagramIds.clear();
            return ids;
        }
    }

    /**
     * 누적 update가 존재하는 모든 다이어그램 ID를 반환한다.
     *
     * @return 누적 update가 있는 다이어그램 ID 집합
     */
    Set<Long> getAllDiagramIdsWithUpdates() {
        final var ids = ConcurrentHashMap.<Long>newKeySet();
        accumulatedUpdates.forEach((diagramId, updates) -> {
            if (updates != null && !updates.isEmpty()) {
                ids.add(diagramId);
            }
        });
        return ids;
    }

    /**
     * 다이어그램의 누적 버퍼와 dirty 상태를 제거한다.
     *
     * @param diagramId 다이어그램 ID
     */
    void removeDiagram(Long diagramId) {
        accumulatedUpdates.remove(diagramId);
        accumulatedSizes.remove(diagramId);
        synchronized (dirtyLock) {
            dirtyDiagramIds.remove(diagramId);
        }
    }

    /**
     * 조건에 맞는 항목을 제거하고 미flush 바이트만큼 카운터를 줄인다.
     *
     * @param diagramId 다이어그램 ID
     * @param updates 항목 리스트
     * @param shouldRemove 제거 판정
     * @return 제거한 항목 수
     */
    private int removeMatching(Long diagramId, List<BufferedUpdate> updates, Predicate<BufferedUpdate> shouldRemove) {
        synchronized (updates) {
            var removedUnflushedBytes = 0L;
            var removedCount = 0;
            final var iterator = updates.iterator();
            while (iterator.hasNext()) {
                final var item = iterator.next();
                if (shouldRemove.test(item)) {
                    iterator.remove();
                    if (!item.persisted()) {
                        removedUnflushedBytes += item.bytes().length;
                    }
                    removedCount++;
                }
            }
            final var sizeCounter = accumulatedSizes.get(diagramId);
            if (sizeCounter != null && removedUnflushedBytes > 0) {
                sizeCounter.addAndGet(-removedUnflushedBytes);
            }
            return removedCount;
        }
    }

    private List<BufferedUpdate> listOf(Long diagramId) {
        return accumulatedUpdates.computeIfAbsent(diagramId, (k) -> Collections.synchronizedList(new ArrayList<>()));
    }

    private AtomicLong counterOf(Long diagramId) {
        return accumulatedSizes.computeIfAbsent(diagramId, (k) -> new AtomicLong(0));
    }

    private void markDirty(Long diagramId) {
        synchronized (dirtyLock) {
            dirtyDiagramIds.add(diagramId);
        }
    }
}
