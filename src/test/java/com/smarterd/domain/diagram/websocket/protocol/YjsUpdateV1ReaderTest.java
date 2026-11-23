package com.smarterd.domain.diagram.websocket.protocol;

import static org.assertj.core.api.Assertions.assertThat;

import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateCoverage.ClockRange;
import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateFixtures.CoverageCase;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

/**
 * {@link YjsUpdateV1Reader}가 실제 Yjs({@code Y.decodeUpdate})와 같은 struct·삭제 구간을 읽는지 검증한다.
 *
 * <p>픽스처는 모든 content 타입(Any 전 종류·String UTF-16 길이·JSON·Binary·Embed·Format·Type 7종·Doc·Deleted·GC),
 * Skip(병합 간격·pending 포함 전체 상태), 삭제 전용, 다중 클라이언트, 200테이블 ERD를 포함한다.</p>
 */
class YjsUpdateV1ReaderTest {

    static List<CoverageCase> cases() {
        return YjsUpdateFixtures.coverageCases();
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("cases")
    @DisplayName("실제 Yjs update의 struct 구간(Skip 제외)과 삭제 구간을 Y.decodeUpdate와 동일하게 읽는다")
    void readsSameCoverageAsYjs(CoverageCase fixture) {
        final var coverage = YjsUpdateV1Reader.read(fixture.update()).orElseThrow();

        assertThat(coverage.structs()).containsExactlyInAnyOrderEntriesOf(fixture.structs());
        assertThat(coverage.deletes()).containsExactlyInAnyOrderEntriesOf(fixture.deletes());
    }

    @Test
    @DisplayName("픽스처는 모든 content 종류를 실제로 포함한다 (케이스 이름으로 확인)")
    void fixtureCoversAllContentKinds() {
        assertThat(cases().stream().map(CoverageCase::name)).contains(
            "map-any-primitives",
            "nested-types-text-format-embed-binary",
            "xml-element-text-hook",
            "subdoc",
            "deleted-content-and-gc",
            "delete-only",
            "skip-merged-gap",
            "full-state-with-pending-skip",
            "multi-client-merge",
            "content-json-legacy",
            "erd-200-tables"
        );
    }

    @Test
    @DisplayName("잘린 update·남는 바이트·임의 바이트·빈 입력은 해석 불가(빈 Optional)로 돌려준다")
    void rejectsMalformedInput() {
        final var valid = cases().getFirst().update();
        final var truncated = Arrays.copyOf(valid, valid.length - 3);
        final var trailing = Arrays.copyOf(valid, valid.length + 1);

        assertThat(YjsUpdateV1Reader.read(truncated)).isEmpty();
        assertThat(YjsUpdateV1Reader.read(trailing)).isEmpty();
        assertThat(YjsUpdateV1Reader.read(new byte[] { 1, 1, 1 })).isEmpty();
        assertThat(YjsUpdateV1Reader.read(new byte[200])).isEmpty();
        assertThat(YjsUpdateV1Reader.read(new byte[0])).isEmpty();
        assertThat(YjsUpdateV1Reader.read(null)).isEmpty();
    }

    @Test
    @DisplayName("빈 update(struct 0·삭제 0)는 해석되며 아무 것도 덮지 않고 무엇에나 덮인다")
    void emptyUpdateIsCoveredByAnything() {
        final var empty = YjsUpdateV1Reader.read(new byte[] { 0, 0 }).orElseThrow();
        final var some = YjsUpdateV1Reader.read(cases().getFirst().update()).orElseThrow();

        assertThat(empty.structs()).isEmpty();
        assertThat(some.covers(empty)).isTrue();
        assertThat(empty.covers(some)).isFalse();
    }

    @Test
    @DisplayName("covers: struct 구간과 삭제 구간을 모두 포함해야 덮는다 (삭제만 빠져도 덮지 않음)")
    void coversRequiresStructsAndDeletes() {
        final var full = new YjsUpdateCoverage(
            Map.of(1L, List.of(new ClockRange(0, 10))),
            Map.of(1L, List.of(new ClockRange(2, 4)))
        );
        final var structsOnly = new YjsUpdateCoverage(Map.of(1L, List.of(new ClockRange(3, 7))), Map.of());
        final var deleteInside = new YjsUpdateCoverage(Map.of(), Map.of(1L, List.of(new ClockRange(2, 3))));
        final var deleteOutside = new YjsUpdateCoverage(Map.of(), Map.of(1L, List.of(new ClockRange(3, 5))));
        final var otherClient = new YjsUpdateCoverage(Map.of(2L, List.of(new ClockRange(0, 1))), Map.of());
        final var beyond = new YjsUpdateCoverage(Map.of(1L, List.of(new ClockRange(8, 11))), Map.of());

        assertThat(full.covers(structsOnly)).isTrue();
        assertThat(full.covers(deleteInside)).isTrue();
        assertThat(full.covers(deleteOutside)).isFalse();
        assertThat(full.covers(otherClient)).isFalse();
        assertThat(full.covers(beyond)).isFalse();
    }

    @Test
    @DisplayName("Skip 구간은 덮는 쪽의 구간으로 세지 않는다 (간격 있는 병합 update는 간격을 덮지 못한다)")
    void skipRangesDoNotCover() {
        final var gap = cases()
            .stream()
            .filter((c) -> c.name().equals("skip-merged-gap"))
            .findFirst()
            .orElseThrow();
        final var coverage = YjsUpdateV1Reader.read(gap.update()).orElseThrow();
        final var insideGap = new YjsUpdateCoverage(Map.of(7L, List.of(new ClockRange(1, 2))), Map.of());

        assertThat(coverage.structs()).containsEntry(7L, List.of(new ClockRange(0, 1), new ClockRange(2, 3)));
        assertThat(coverage.covers(insideGap)).isFalse();
    }
}
