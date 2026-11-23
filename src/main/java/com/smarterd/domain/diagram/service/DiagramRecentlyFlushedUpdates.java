package com.smarterd.domain.diagram.service;

import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateFormat;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 최근 DB에 flush한 room update를 잠시 기억한다.
 *
 * <p>클라이언트가 보낸 전체 상태로 DB snapshot을 바꾸는 경로는, 클라이언트가 상태를 인코딩한 뒤 서버가 받아
 * 이미 flush한 다른 클라이언트의 update를 모를 수 있다. 그 update를 버리면 이후 update가 미해결 참조가 되어
 * 문서가 비어 보인다(QA r23). 교체 직후 이 기록을 room 버퍼에 되돌려 다음 flush가 다시 이어 붙이게 한다
 * (Yjs update는 중복 적용해도 안전하다).</p>
 */
final class DiagramRecentlyFlushedUpdates {

    /** 기억 기간 (클라이언트 인코딩~서버 반영 사이 지연을 넉넉히 덮는다) */
    static final Duration RETENTION = Duration.ofSeconds(60);

    /** flush 기록 */
    private record Entry(Instant flushedAt, List<byte[]> updates) {}

    private final Map<Long, Deque<Entry>> entries = new ConcurrentHashMap<>();
    private final Clock clock;

    DiagramRecentlyFlushedUpdates() {
        this(Clock.systemUTC());
    }

    /**
     * @param clock 시각 출처
     */
    DiagramRecentlyFlushedUpdates(Clock clock) {
        this.clock = clock;
    }

    /**
     * DB에 flush한 update를 기록한다.
     *
     * @param diagramId 다이어그램 ID
     * @param mergedUpdates flush한 update (YLPF 또는 단일 raw update)
     */
    void record(Long diagramId, byte[] mergedUpdates) {
        if (mergedUpdates == null || mergedUpdates.length == 0) {
            return;
        }
        final var now = clock.instant();
        final var queue = entries.computeIfAbsent(diagramId, (id) -> new ArrayDeque<>());
        synchronized (queue) {
            prune(queue, now);
            queue.addLast(new Entry(now, YjsUpdateFormat.decode(mergedUpdates)));
        }
        // 다시 꺼내지 않는 다이어그램의 기록이 남지 않도록 기간이 지난 기록을 함께 정리한다.
        entries.forEach((id, other) -> {
            synchronized (other) {
                prune(other, now);
                if (other.isEmpty()) {
                    entries.remove(id, other);
                }
            }
        });
    }

    /**
     * 기억 기간 안에 flush한 update를 꺼낸다 (꺼낸 기록은 지운다 — 되돌린 update는 다음 flush가 다시 기록한다).
     *
     * @param diagramId 다이어그램 ID
     * @return YLPF로 묶은 update. 없으면 빈 배열
     */
    byte[] takeRecent(Long diagramId) {
        final var queue = entries.remove(diagramId);
        if (queue == null) {
            return new byte[0];
        }
        final List<byte[]> updates = new ArrayList<>();
        synchronized (queue) {
            prune(queue, clock.instant());
            for (final var entry : queue) {
                updates.addAll(entry.updates());
            }
        }
        return updates.isEmpty() ? new byte[0] : YjsUpdateFormat.encode(updates);
    }

    /**
     * 다이어그램 기록을 지운다 (room 폐기 등).
     *
     * @param diagramId 다이어그램 ID
     */
    void clear(Long diagramId) {
        entries.remove(diagramId);
    }

    /**
     * 기억 기간이 지난 기록을 지운다.
     *
     * @param queue 기록
     * @param now 현재 시각
     */
    private static void prune(Deque<Entry> queue, Instant now) {
        final var threshold = now.minus(RETENTION);
        while (!queue.isEmpty() && queue.peekFirst().flushedAt().isBefore(threshold)) {
            queue.removeFirst();
        }
    }
}
