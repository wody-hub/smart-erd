package com.smarterd.domain.diagram.websocket.protocol;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.NavigableMap;
import java.util.TreeMap;

/**
 * Yjs update 하나가 담는 정보의 범위: 클라이언트별 struct clock 구간, 삭제 집합(DeleteSet) 구간, ContentString 내용.
 *
 * <p>Yjs에서 (clientID, clock)은 struct의 전역 식별자이고 내용은 불변이므로, 어떤 update A가 다른 update B의
 * 모든 struct 구간과 모든 삭제 구간을 포함하면 A는 B의 정보를 전부 담는다(B를 빼고 A만 적용해도 결과가 같다).
 * Skip struct는 내용이 없으므로 구간에 넣지 않는다. 예외 하나: Yjs가 서로게이트 쌍 사이에서 문자열 Item을 쪼개면
 * 짝 잃은 서로게이트가 U+FFFD로 인코딩되어 clock·길이는 같아도 내용이 달라진다. 그래서 B의 문자열에 있는
 * 서로게이트 쌍은 A의 같은 (client, clock) 위치에서도 온전해야 덮은 것으로 본다(리뷰 23).</p>
 *
 * @param structs 클라이언트 ID → 병합·정렬된 struct 구간 (끝 clock 제외)
 * @param deletes 클라이언트 ID → 병합·정렬된 삭제 구간 (끝 clock 제외)
 * @param strings 클라이언트 ID → (시작 clock → ContentString 내용)
 */
public record YjsUpdateCoverage(
    Map<Long, List<ClockRange>> structs,
    Map<Long, List<ClockRange>> deletes,
    Map<Long, NavigableMap<Long, String>> strings
) {
    /**
     * 문자열 내용 없이 구간만으로 만든다 (테스트·구간 전용 판정).
     *
     * @param structs 클라이언트 ID → struct 구간
     * @param deletes 클라이언트 ID → 삭제 구간
     */
    public YjsUpdateCoverage(Map<Long, List<ClockRange>> structs, Map<Long, List<ClockRange>> deletes) {
        this(structs, deletes, Map.of());
    }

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
        return (
            containsAll(structs, other.structs()) &&
            containsAll(deletes, other.deletes()) &&
            keepsSurrogatePairs(other.strings())
        );
    }

    /**
     * 다른 update의 문자열에 있는 서로게이트 쌍이 이 update의 같은 (client, clock) 위치에서도 온전한지 확인한다.
     * 이 update에 그 위치의 문자열 Item이 없으면(삭제·GC 등) 내용 비교 대상이 아니다.
     *
     * @param theirs 다른 update의 문자열
     * @return 모든 쌍이 온전하면 true
     */
    private boolean keepsSurrogatePairs(Map<Long, NavigableMap<Long, String>> theirs) {
        for (final var entry : theirs.entrySet()) {
            final var mine = strings.get(entry.getKey());
            if (mine == null) {
                continue;
            }
            for (final var item : entry.getValue().entrySet()) {
                if (!pairsIntactIn(mine, item.getKey(), item.getValue())) {
                    return false;
                }
            }
        }
        return true;
    }

    /**
     * 문자열 하나의 서로게이트 쌍들이 내 문자열 Item들에서 온전한지 확인한다.
     *
     * @param mine 내 (시작 clock → 문자열)
     * @param start 상대 문자열의 시작 clock
     * @param text 상대 문자열
     * @return 온전하면 true
     */
    private static boolean pairsIntactIn(NavigableMap<Long, String> mine, long start, String text) {
        for (var i = 0; i + 1 < text.length(); i++) {
            if (!Character.isHighSurrogate(text.charAt(i)) || !Character.isLowSurrogate(text.charAt(i + 1))) {
                continue;
            }
            final var clock = start + i;
            final var item = mine.floorEntry(clock);
            if (item == null || clock >= item.getKey() + item.getValue().length()) {
                continue;
            }
            final var offset = (int) (clock - item.getKey());
            if (
                offset + 1 >= item.getValue().length() ||
                item.getValue().charAt(offset) != text.charAt(i) ||
                item.getValue().charAt(offset + 1) != text.charAt(i + 1)
            ) {
                return false;
            }
        }
        return true;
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
