package com.smarterd.domain.diagram.websocket.protocol;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateCoverage.ClockRange;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * 실제 Yjs(클라이언트 {@code scripts/generate-yjs-update-fixtures.mjs})로 생성한 update 픽스처 로더.
 *
 * <p>{@code update-v1-coverage-cases.json}: update 바이트와 {@code Y.decodeUpdate}가 본 struct/삭제 구간.
 * {@code snapshot-reduce-scenarios.json}: 영속 프레임·클라이언트 전체 상태·기대 보존 인덱스. 기대 보존 인덱스가
 * 실제 Yjs에서 무손실임은 클라이언트 테스트 {@code snapshot-supersede-policy.test.ts}가 재오픈으로 검증한다.</p>
 */
public final class YjsUpdateFixtures {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private YjsUpdateFixtures() {}

    /**
     * 커버리지 케이스.
     *
     * @param name 케이스 이름
     * @param update update 바이트
     * @param structs 기대 struct 구간 (Skip 제외)
     * @param deletes 기대 삭제 구간
     * @param expectUnparsable 서버가 보수적으로 해석 불가로 봐야 하는 입력이면 true
     */
    public record CoverageCase(
        String name,
        byte[] update,
        Map<Long, List<ClockRange>> structs,
        Map<Long, List<ClockRange>> deletes,
        boolean expectUnparsable
    ) {
        @Override
        public String toString() {
            return name;
        }
    }

    /**
     * 축약 시나리오.
     *
     * @param name 시나리오 이름
     * @param frames 영속 프레임 (도착 순)
     * @param fullState 클라이언트 전체 상태
     * @param expectedKept 보존해야 하는 프레임 인덱스
     * @param appendsFullState 전체 상태를 뒤에 붙이는지 (보존 프레임에 같은 바이트가 있으면 false)
     * @param later 저장 뒤 도착하는 update
     */
    public record Scenario(
        String name,
        List<byte[]> frames,
        byte[] fullState,
        List<Integer> expectedKept,
        boolean appendsFullState,
        List<byte[]> later
    ) {
        @Override
        public String toString() {
            return name;
        }

        /**
         * 축약 뒤 기대 프레임 열 (보존 프레임 + 전체 상태).
         *
         * @return 기대 프레임
         */
        public List<byte[]> expectedFrames() {
            final var out = new ArrayList<byte[]>();
            for (final var index : expectedKept) {
                out.add(frames.get(index));
            }
            if (appendsFullState) {
                out.add(fullState);
            }
            return out;
        }
    }

    /**
     * 커버리지 케이스 목록.
     *
     * @return 케이스
     */
    public static List<CoverageCase> coverageCases() {
        final var out = new ArrayList<CoverageCase>();
        for (final var node : read("/yjs/update-v1-coverage-cases.json")) {
            out.add(
                new CoverageCase(
                    node.get("name").asText(),
                    bytes(node.get("update")),
                    ranges(node.get("structs")),
                    ranges(node.get("deletes")),
                    node.path("expectUnparsable").asBoolean(false)
                )
            );
        }
        return out;
    }

    /**
     * 이름으로 커버리지 케이스를 찾는다.
     *
     * @param name 케이스 이름
     * @return 케이스
     */
    public static CoverageCase coverageCase(String name) {
        return coverageCases()
            .stream()
            .filter((c) -> c.name().equals(name))
            .findFirst()
            .orElseThrow();
    }

    /**
     * 축약 시나리오 목록.
     *
     * @return 시나리오
     */
    public static List<Scenario> scenarios() {
        final var out = new ArrayList<Scenario>();
        for (final var node : read("/yjs/snapshot-reduce-scenarios.json").get("scenarios")) {
            out.add(scenario(node.get("name").asText(), node));
        }
        return out;
    }

    /**
     * 이름으로 시나리오를 찾는다.
     *
     * @param name 시나리오 이름
     * @return 시나리오
     */
    public static Scenario scenario(String name) {
        return scenarios()
            .stream()
            .filter((s) -> s.name().equals(name))
            .findFirst()
            .orElseThrow();
    }

    /**
     * 반복 저장 수렴 라운드 (라운드 i의 frames = 라운드 i-1 결과 + 그 사이 flush된 update).
     *
     * @return 라운드
     */
    public static List<Scenario> convergenceRounds() {
        return convergenceRounds("convergence");
    }

    /**
     * 이름으로 반복 저장 수렴 라운드를 찾는다 ({@code convergence}, {@code convergenceReplacementChar}).
     *
     * @param key 픽스처 키
     * @return 라운드
     */
    public static List<Scenario> convergenceRounds(String key) {
        final var out = new ArrayList<Scenario>();
        var index = 0;
        for (final var node : read("/yjs/snapshot-reduce-scenarios.json").get(key).get("rounds")) {
            out.add(scenario("round-" + index++, node));
        }
        return out;
    }

    private static Scenario scenario(String name, JsonNode node) {
        final var kept = new ArrayList<Integer>();
        node.get("expectedKept").forEach((k) -> kept.add(k.asInt()));
        return new Scenario(
            name,
            byteList(node.get("frames")),
            bytes(node.get("fullState")),
            kept,
            node.path("appendsFullState").asBoolean(true),
            byteList(node.get("later"))
        );
    }

    private static JsonNode read(String resource) {
        try (var stream = YjsUpdateFixtures.class.getResourceAsStream(resource)) {
            return MAPPER.readTree(stream);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private static byte[] bytes(JsonNode node) {
        return Base64.getDecoder().decode(node.asText());
    }

    private static List<byte[]> byteList(JsonNode node) {
        final var out = new ArrayList<byte[]>();
        if (node != null) {
            node.forEach((n) -> out.add(bytes(n)));
        }
        return out;
    }

    private static Map<Long, List<ClockRange>> ranges(JsonNode node) {
        final var out = new TreeMap<Long, List<ClockRange>>();
        node
            .properties()
            .forEach((entry) -> {
                final var list = new ArrayList<ClockRange>();
                entry.getValue().forEach((r) -> list.add(new ClockRange(r.get(0).asLong(), r.get(1).asLong())));
                out.put(Long.parseLong(entry.getKey()), List.copyOf(list));
            });
        return out;
    }
}
