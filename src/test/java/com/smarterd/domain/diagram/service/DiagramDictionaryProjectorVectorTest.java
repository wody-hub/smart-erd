package com.smarterd.domain.diagram.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.smarterd.domain.dictionary.service.WordCompositionAnalyzer;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

/**
 * 클라이언트 {@code projectTableData}와 같은 공유 투영 벡터로 서버 투영기를 검증한다 (P4).
 *
 * <p>벡터 파일은 {@code client/test/unit/dictionary-projection-shared-vectors.test.ts}도 읽는다.</p>
 */
class DiagramDictionaryProjectorVectorTest {

    private static final String VECTOR_RESOURCE = "/dictionary/projection-vectors.json";
    private static final ObjectMapper MAPPER = new ObjectMapper();

    @Test
    void vectorFileIsSchemaOneAndCoversAllLinkKinds() throws IOException {
        final var root = readVectors();
        assertThat(root.path("schema").asInt()).isEqualTo(1);
        assertThat(root.path("cases").size()).isGreaterThanOrEqualTo(20);
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("vectorCases")
    void projectorMatchesSharedVector(String name, JsonNode vector) {
        final var dictionary = dictionaryOf(vector.path("snapshot"));
        final var storedTables = vector.path("stored").path("tables");
        final var expectedTables = vector.path("expected").path("tables");
        assertThat(storedTables.size()).isEqualTo(expectedTables.size());
        for (var i = 0; i < storedTables.size(); i++) {
            final var stored = (ObjectNode) storedTables.get(i).deepCopy();
            final var before = stored.toString();
            final var id = stored.remove("id");
            final var projected = DiagramDictionaryProjector.projectTable(stored, dictionary);
            assertThat(stored.toString()).as("input unchanged").isEqualTo(withoutId(before));
            final var actual = projected.data().deepCopy();
            actual.set("id", id);
            actual.put("link", projected.link());
            actual.put("retired", projected.retired());
            final var columns = actual.withArray("columns");
            for (var c = 0; c < columns.size(); c++) {
                final var column = (ObjectNode) columns.get(c);
                column.put("link", projected.columns().get(c).link());
                column.put("retired", projected.columns().get(c).retired());
            }
            assertPartial(actual, expectedTables.get(i), "tables[" + i + "]");
        }
    }

    /**
     * 기대값에 적힌 필드만 비교한다. null은 "값 없음"을 뜻한다. 숫자는 값으로 비교한다.
     *
     * @param actual   실제 노드
     * @param expected 기대 노드
     * @param path     오류 메시지 경로
     */
    private static void assertPartial(JsonNode actual, JsonNode expected, String path) {
        expected
            .properties()
            .forEach((entry) -> {
                final var key = entry.getKey();
                final var want = entry.getValue();
                final var got = actual.get(key);
                final var at = path + "." + key;
                if ("columns".equals(key)) {
                    assertThat(got.size()).as(at + " length").isEqualTo(want.size());
                    for (var c = 0; c < want.size(); c++) {
                        assertPartial(got.get(c), want.get(c), at + "[" + c + "]");
                    }
                } else if (want.isNull()) {
                    assertThat(got == null || got.isNull()).as(at + " absent (was " + got + ")").isTrue();
                } else if (want.isNumber()) {
                    assertThat(got).as(at).isNotNull();
                    assertThat(got.asLong()).as(at).isEqualTo(want.asLong());
                } else {
                    assertThat(got).as(at).isEqualTo(want);
                }
            });
    }

    /**
     * 벡터 스냅샷으로 투영 사전을 만든다.
     *
     * @param snapshot 벡터 스냅샷
     * @return 투영 사전
     */
    private static DiagramDictionaryProjector.Dictionary dictionaryOf(JsonNode snapshot) {
        final List<DiagramDictionaryProjector.TermEntry> terms = new ArrayList<>();
        for (final var term : snapshot.path("terms")) {
            terms.add(
                new DiagramDictionaryProjector.TermEntry(
                    term.path("id").asLong(),
                    term.path("logicalName").asText(),
                    term.path("physicalName").asText(),
                    term.path("domainId").isNull() ? null : term.path("domainId").asLong(),
                    null
                )
            );
        }
        final List<DiagramDictionaryProjector.TermEntry> retired = new ArrayList<>();
        for (final var term : snapshot.path("retiredTerms")) {
            retired.add(
                new DiagramDictionaryProjector.TermEntry(
                    term.path("id").asLong(),
                    term.path("logicalName").asText(),
                    term.path("physicalName").asText(),
                    term.path("domainId").isNull() ? null : term.path("domainId").asLong(),
                    term.path("physicalType").isNull() ? null : term.path("physicalType").asText()
                )
            );
        }
        final List<DiagramDictionaryProjector.DomainEntry> domains = new ArrayList<>();
        for (final var domain : snapshot.path("domains")) {
            domains.add(
                new DiagramDictionaryProjector.DomainEntry(
                    domain.path("id").asLong(),
                    domain.path("physicalType").asText()
                )
            );
        }
        final List<WordCompositionAnalyzer.WordName> words = new ArrayList<>();
        for (final var word : snapshot.path("words")) {
            words.add(
                new WordCompositionAnalyzer.WordName(
                    word.path("logicalName").asText(),
                    word.path("physicalName").asText()
                )
            );
        }
        return DiagramDictionaryProjector.Dictionary.of(terms, domains, words, retired);
    }

    /**
     * 비교용으로 JSON 문자열에서 id 필드를 뺀다.
     *
     * @param json 원본 JSON
     * @return id를 뺀 JSON
     */
    private static String withoutId(String json) {
        try {
            final var node = (ObjectNode) MAPPER.readTree(json);
            node.remove("id");
            return node.toString();
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    /**
     * 벡터 사례를 파라미터로 변환한다.
     *
     * @return 사례 이름과 사례 노드
     * @throws IOException 리소스 읽기 실패
     */
    static Stream<Arguments> vectorCases() throws IOException {
        final var cases = new ArrayList<Arguments>();
        for (final var vector : readVectors().path("cases")) {
            cases.add(Arguments.of(vector.path("name").asText(), vector));
        }
        return cases.stream();
    }

    /**
     * 공유 벡터 파일을 읽는다.
     *
     * @return JSON 루트
     * @throws IOException 리소스 읽기 실패
     */
    private static JsonNode readVectors() throws IOException {
        try (var stream = DiagramDictionaryProjectorVectorTest.class.getResourceAsStream(VECTOR_RESOURCE)) {
            return MAPPER.readTree(stream);
        }
    }
}
