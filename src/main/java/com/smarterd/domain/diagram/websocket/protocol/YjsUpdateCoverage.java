package com.smarterd.domain.diagram.websocket.protocol;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * Yjs update 하나가 담는 정보의 범위: 클라이언트별 struct clock 구간과 삭제 집합(DeleteSet) 구간.
 *
 * <p>Yjs에서 (clientID, clock)은 struct의 전역 식별자이고 내용은 불변이므로, 어떤 update A가 다른 update B의
 * 모든 struct 구간과 모든 삭제 구간을 포함하면 A는 B의 정보를 전부 담는다(B를 빼고 A만 적용해도 결과가 같다).
 * Skip struct는 내용이 없으므로 구간에 넣지 않는다.</p>
 *
 * @param structs 클라이언트 ID → 병합·정렬된 struct 구간 (끝 clock 제외)
 * @param deletes 클라이언트 ID → 병합·정렬된 삭제 구간 (끝 clock 제외)
 */
public record YjsUpdateCoverage(Map<Long, List<ClockRange>> structs, Map<Long, List<ClockRange>> deletes) {
    /**
     * 반열림 clock 구간 {@code [start, end)}.
     *
     * @param start 시작 clock (포함)
     * @param end 끝 clock (제외)
     */
    public record ClockRange(long start, long end) {}

    /**
     * 이 update가 다른 update의 struct·삭제 정보를 모두 담는지 판정한다.
     *
     * @param other 비교 대상
     * @return 모두 담으면 true
     */
    public boolean covers(YjsUpdateCoverage other) {
        return containsAll(structs, other.structs()) && containsAll(deletes, other.deletes());
    }

    /**
     * 클라이언트별 구간 목록이 다른 구간 목록을 모두 포함하는지 확인한다.
     *
     * @param mine 포함하는 쪽
     * @param theirs 포함되는 쪽
     * @return 모두 포함하면 true
     */
    private static boolean containsAll(Map<Long, List<ClockRange>> mine, Map<Long, List<ClockRange>> theirs) {
        for (final var entry : theirs.entrySet()) {
            final var ranges = mine.getOrDefault(entry.getKey(), List.of());
            for (final var range : entry.getValue()) {
                if (!containsRange(ranges, range)) {
                    return false;
                }
            }
        }
        return true;
    }

    /**
     * 병합된 구간 목록 안에 구간 하나가 통째로 드는지 확인한다.
     *
     * @param ranges 병합·정렬된 구간 목록
     * @param range 확인할 구간
     * @return 통째로 들면 true
     */
    private static boolean containsRange(List<ClockRange> ranges, ClockRange range) {
        for (final var candidate : ranges) {
            if (candidate.start() <= range.start() && range.end() <= candidate.end()) {
                return true;
            }
        }
        return false;
    }

    /**
     * 클라이언트별 구간 목록을 정렬하고 겹치거나 맞닿은 구간을 병합한다.
     *
     * @param raw 클라이언트 ID → 임의 순서 구간
     * @return 클라이언트 ID 오름차순, 구간 병합된 불변 맵
     */
    static Map<Long, List<ClockRange>> merge(Map<Long, List<ClockRange>> raw) {
        final var merged = new TreeMap<Long, List<ClockRange>>();
        for (final var entry : raw.entrySet()) {
            final var sorted = new ArrayList<>(entry.getValue());
            sorted.sort((a, b) ->
                a.start() != b.start() ? Long.compare(a.start(), b.start()) : Long.compare(a.end(), b.end())
            );
            final var out = new ArrayList<ClockRange>();
            for (final var range : sorted) {
                final var last = out.isEmpty() ? null : out.getLast();
                if (last != null && range.start() <= last.end()) {
                    out.set(out.size() - 1, new ClockRange(last.start(), Math.max(last.end(), range.end())));
                } else {
                    out.add(range);
                }
            }
            if (!out.isEmpty()) {
                merged.put(entry.getKey(), List.copyOf(out));
            }
        }
        return Collections.unmodifiableMap(merged);
    }
}
