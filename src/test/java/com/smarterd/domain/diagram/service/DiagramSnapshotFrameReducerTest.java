package com.smarterd.domain.diagram.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateFixtures;
import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateFixtures.Scenario;
import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateFormat;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

/**
 * {@link DiagramSnapshotFrameReducer}가 실제 Yjs 시나리오에서 기대한 프레임만 제거하는지 검증한다.
 *
 * <p>기대 보존 인덱스는 픽스처 생성기가 Yjs 디코더로 계산했고, 그 보존 집합이 재오픈 시 살아 있는 문서와 같다는
 * 사실은 클라이언트 테스트 {@code snapshot-supersede-policy.test.ts}가 검증한다.</p>
 */
class DiagramSnapshotFrameReducerTest {

    static List<Scenario> scenarios() {
        return YjsUpdateFixtures.scenarios();
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("scenarios")
    @DisplayName("전체 상태가 덮지 못하는 프레임만 원래 순서로 보존하고 전체 상태를 마지막에 둔다")
    void keepsExactlyUncoveredFrames(Scenario scenario) {
        final var result = DiagramSnapshotFrameReducer.reduce(scenario.frames(), scenario.fullState());

        assertThat(result.frames()).containsExactlyElementsOf(scenario.expectedFrames());
        assertThat(result.unparsed()).isZero();
        assertThat(result.retained()).isEqualTo(scenario.expectedKept().size());
        // 전체 상태와 바이트가 같은 프레임(단일 편집 직후의 전체 상태 등)은 duplicates로 집계된다
        assertThat(result.superseded() + result.duplicates()).isEqualTo(
            scenario.frames().size() - scenario.expectedKept().size()
        );
    }

    @Test
    @DisplayName("반복 저장: 라운드마다 이전 전체 상태와 그 사이 update가 모두 덮여 프레임 1개로 수렴한다")
    void repeatedSavesConvergeToSingleFrame() {
        List<byte[]> persisted = List.of();
        for (final var round : YjsUpdateFixtures.convergenceRounds()) {
            final var frames = new ArrayList<>(persisted);
            // 픽스처 라운드의 frames = 이전 결과 + 그 사이 flush된 update. 이전 결과가 같은지 먼저 확인한다.
            assertThat(round.frames().subList(0, frames.size())).containsExactlyElementsOf(frames);
            frames.addAll(round.frames().subList(frames.size(), round.frames().size()));

            final var result = DiagramSnapshotFrameReducer.reduce(frames, round.fullState());

            assertThat(result.frames()).containsExactlyElementsOf(round.expectedFrames());
            assertThat(result.frames()).hasSize(1);
            persisted = result.frames();
        }
        final var encoded = YjsUpdateFormat.encode(persisted);
        assertThat(encoded.length).isEqualTo(4 + 4 + persisted.getFirst().length);
    }

    @Test
    @DisplayName(
        "해석할 수 없는 프레임은 보존하고, 전체 상태가 해석 불가이면 기존 프레임 전부를 보존한다 (추가 동작으로 폴백)"
    )
    void unparsableFramesAreKept() {
        final var scenario = scenarios().getFirst();
        final byte[] opaque = { 1, 1, 1 };
        final var frames = new ArrayList<byte[]>(scenario.frames());
        frames.add(opaque);

        final var result = DiagramSnapshotFrameReducer.reduce(frames, scenario.fullState());
        final var expected = new ArrayList<byte[]>();
        for (final var index : scenario.expectedKept()) {
            expected.add(scenario.frames().get(index));
        }
        expected.add(opaque);
        expected.add(scenario.fullState());
        assertThat(result.frames()).containsExactlyElementsOf(expected);
        assertThat(result.unparsed()).isEqualTo(1);

        final byte[] opaqueState = { 9, 9 };
        final var fallback = DiagramSnapshotFrameReducer.reduce(scenario.frames(), opaqueState);
        final var appended = new ArrayList<byte[]>(scenario.frames());
        appended.add(opaqueState);
        assertThat(fallback.frames()).containsExactlyElementsOf(appended);
        assertThat(fallback.superseded()).isZero();
        assertThat(fallback.retained() + fallback.unparsed()).isEqualTo(scenario.frames().size());
    }

    @Test
    @DisplayName(
        "바이트가 같은 프레임은 해석 불가라도 하나만 남는다 (리뷰 21: 같은 상태 16회 저장이 16배로 쌓이지 않음)"
    )
    void identicalFramesAreDeduplicated() {
        final byte[] opaque = { 9, 9, 9 };
        final var sixteen = new ArrayList<byte[]>();
        for (var i = 0; i < 16; i++) {
            sixteen.add(opaque.clone());
        }

        final var result = DiagramSnapshotFrameReducer.reduce(sixteen, opaque.clone());

        assertThat(result.frames()).containsExactly(opaque);
        assertThat(result.duplicates()).isEqualTo(15);
        assertThat(YjsUpdateFormat.encode(result.frames()).length).isEqualTo(4 + 4 + opaque.length);
    }

    @Test
    @DisplayName(
        "리뷰 22: 중복 제거는 첫 등장을 유지한다 — 해석 불가 원본이 앞에 있으면 전체 상태를 뒤에 다시 붙이지 않는다"
    )
    void deduplicationKeepsFirstOccurrenceOrder() {
        final byte[] original = { 1, 1, 1 };
        final byte[] later = { 2, 2 };

        final var result = DiagramSnapshotFrameReducer.reduce(List.of(original, later), original.clone());

        assertThat(result.frames()).containsExactly(original, later);
        assertThat(result.duplicates()).isZero();
    }

    @Test
    @DisplayName("coveredBy: 전체 상태가 덮는 프레임과 같은 바이트는 true, 덮지 못하는 프레임·해석 불가 프레임은 false")
    void coveredByPredicate() {
        final var scenario = YjsUpdateFixtures.scenario("r23-update-arrives-after-encode");
        final var covered = DiagramSnapshotFrameReducer.coveredBy(scenario.fullState());

        assertThat(covered.test(scenario.frames().get(0))).isTrue();
        assertThat(covered.test(scenario.frames().get(2))).isFalse();
        assertThat(covered.test(scenario.fullState().clone())).isTrue();
        assertThat(covered.test(new byte[] { 1, 1, 1 })).isFalse();
        assertThat(
            DiagramSnapshotFrameReducer.coveredBy(new byte[] { 1, 1, 1 }).test(scenario.frames().get(0))
        ).isFalse();
    }

    @Test
    @DisplayName(
        "리뷰 23: 서로게이트 분할 상태는 원본을 덮지 못하고, 원본 재저장은 첫 자리를 지켜 [원본, 분할본] 순서를 유지한다"
    )
    void splitSurrogateStateKeepsOriginalAndOrder() {
        final var split = YjsUpdateFixtures.scenario("split-surrogate-state-keeps-original");
        assertThat(DiagramSnapshotFrameReducer.reduce(split.frames(), split.fullState()).frames()).containsExactly(
            split.frames().getFirst(),
            split.fullState()
        );

        final var resave = YjsUpdateFixtures.scenario("resave-original-keeps-first-position");
        final var result = DiagramSnapshotFrameReducer.reduce(resave.frames(), resave.fullState());
        assertThat(result.frames()).containsExactlyElementsOf(resave.frames());
        assertThat(resave.appendsFullState()).isFalse();
    }
}
