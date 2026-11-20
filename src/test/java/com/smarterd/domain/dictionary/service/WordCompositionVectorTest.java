package com.smarterd.domain.dictionary.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.util.ArrayList;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

/**
 * 클라이언트 {@code analyzeWordComposition}과 같은 공유 벡터로 서버 단어 조합 분석기를 검증한다.
 *
 * <p>벡터 파일은 {@code client/test/unit/word-composition-shared-vectors.test.ts}도 읽는다.</p>
 */
class WordCompositionVectorTest {

    private static final String VECTOR_RESOURCE = "/dictionary/word-composition-vectors.json";

    @Test
    void vectorFileIsSchemaOneAndNotEmpty() throws IOException {
        final var root = readVectors();
        assertThat(root.path("schema").asInt()).isEqualTo(1);
        assertThat(root.path("cases").size()).isPositive();
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("vectorCases")
    void analyzerMatchesSharedVector(String name, JsonNode vector) {
        final var words = new ArrayList<WordCompositionAnalyzer.WordName>();
        for (final var word : vector.path("words")) {
            words.add(
                new WordCompositionAnalyzer.WordName(
                    word.path("logicalName").asText(),
                    word.path("physicalName").asText()
                )
            );
        }
        final var index = WordCompositionAnalyzer.index(words);

        final var analysis = WordCompositionAnalyzer.analyze(vector.path("input").asText(), index);

        final var expected = vector.path("expected");
        final var expectedMissing = new ArrayList<String>();
        expected.path("missingSegments").forEach((segment) -> expectedMissing.add(segment.asText()));
        assertThat(analysis.isEmpty()).as("isEmpty").isEqualTo(expected.path("isEmpty").asBoolean());
        assertThat(analysis.isCompleteMatch())
            .as("isCompleteMatch")
            .isEqualTo(expected.path("isCompleteMatch").asBoolean());
        assertThat(analysis.isAmbiguous()).as("isAmbiguous").isEqualTo(expected.path("isAmbiguous").asBoolean());
        assertThat(analysis.derivedPhysicalName())
            .as("derivedPhysicalName")
            .isEqualTo(expected.path("derivedPhysicalName").asText());
        assertThat(analysis.missingSegments()).as("missingSegments").containsExactlyElementsOf(expectedMissing);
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
        try (var stream = WordCompositionVectorTest.class.getResourceAsStream(VECTOR_RESOURCE)) {
            assertThat(stream).as(VECTOR_RESOURCE).isNotNull();
            return new ObjectMapper().readTree(stream);
        }
    }
}
