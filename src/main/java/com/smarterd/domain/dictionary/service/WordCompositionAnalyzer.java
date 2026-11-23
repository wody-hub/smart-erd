package com.smarterd.domain.dictionary.service;

import com.smarterd.domain.dictionary.entity.Word;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * 논리명을 단어 사전 기준으로 조합 분석한다 (클라이언트 {@code lib/word-composition.ts}의 서버 이식).
 *
 * <p>규칙: 논리명을 공백으로 토큰 분리하고, 각 토큰(공백 제거 정규화)이 단어 논리명(공백 제거 정규화)과 정확히
 * 일치해야 한다. 같은 정규화 이름에 물리명이 둘 이상이면 모호하다. 모든 토큰이 하나의 물리명으로 정해지면
 * 물리명을 {@code _}로 결합한다. 공백 집합은 JavaScript {@code \s}/{@code String.prototype.trim}과 같다.
 * 클라이언트와의 일치는 공유 벡터({@code src/test/resources/dictionary/word-composition-vectors.json})로 검증한다.</p>
 */
public final class WordCompositionAnalyzer {

    /** JavaScript {@code \s}와 같은 공백 문자 집합 (Java {@code \s}·{@code strip()}과 다르다). */
    private static final String JS_WHITESPACE_CLASS =
        "[\\t\\n\\u000B\\f\\r \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]";

    /** 연속 공백 */
    private static final Pattern WHITESPACE_RUN = Pattern.compile(JS_WHITESPACE_CLASS + "+");

    /** 앞뒤 공백. 끝은 {@code \z}: Java {@code $}는 마지막 줄 구분자(U+0085 등) 앞에서도 일치해 JS와 달라진다. */
    private static final Pattern EDGE_WHITESPACE = Pattern.compile(
        "^" + JS_WHITESPACE_CLASS + "+|" + JS_WHITESPACE_CLASS + "+\\z"
    );

    /** 물리명 결합 구분자 */
    private static final String PHYSICAL_NAME_SEPARATOR = "_";

    private WordCompositionAnalyzer() {}

    /**
     * 단어 엔티티 목록으로 조합 인덱스를 만든다.
     *
     * @param words 단어 엔티티 목록
     * @return 조합 인덱스
     */
    public static Index indexWords(Collection<Word> words) {
        return index(
            words
                .stream()
                .map((word) -> new WordName(word.getLogicalName(), word.getPhysicalName()))
                .toList()
        );
    }

    /**
     * 단어 이름 목록으로 조합 인덱스를 만든다. 정규화 논리명이 빈 단어는 제외한다.
     *
     * @param words 단어 이름 목록
     * @return 조합 인덱스
     */
    public static Index index(Collection<WordName> words) {
        final var physicalNamesByNormalized = new HashMap<String, Set<String>>();
        for (final var word : words) {
            final var normalized = normalize(word.logicalName());
            if (normalized.isEmpty()) {
                continue;
            }
            physicalNamesByNormalized
                .computeIfAbsent(normalized, (key) -> new LinkedHashSet<>())
                .add(Objects.requireNonNullElse(word.physicalName(), ""));
        }
        return new Index(physicalNamesByNormalized);
    }

    /**
     * 논리명을 조합 분석한다.
     *
     * @param input 논리명
     * @param index 조합 인덱스
     * @return 분석 결과
     */
    public static Analysis analyze(String input, Index index) {
        final var trimmed = trim(Objects.requireNonNullElse(input, ""));
        if (normalize(trimmed).isEmpty()) {
            return new Analysis(true, false, false, "", List.of());
        }

        final var physicalNames = new ArrayList<String>();
        final var missingSegments = new LinkedHashSet<String>();
        var ambiguous = false;
        var allMatched = true;
        for (final var token : WHITESPACE_RUN.split(trimmed)) {
            if (token.isEmpty()) {
                continue;
            }
            final var candidates = index.physicalNamesByNormalized().getOrDefault(normalize(token), Set.of());
            if (candidates.size() == 1) {
                physicalNames.add(candidates.iterator().next());
                continue;
            }
            allMatched = false;
            ambiguous = ambiguous || candidates.size() > 1;
            missingSegments.add(token);
        }

        final var complete = !ambiguous && allMatched && !physicalNames.isEmpty();
        return new Analysis(
            false,
            complete,
            ambiguous,
            complete ? String.join(PHYSICAL_NAME_SEPARATOR, physicalNames) : "",
            List.copyOf(missingSegments)
        );
    }

    /**
     * JavaScript {@code trim()}과 같은 공백 집합으로 앞뒤를 자른다 (사전 투영의 논리명 해석도 이 규칙을 쓴다).
     *
     * @param value 원본 문자열
     * @return 잘린 문자열
     */
    public static String trim(String value) {
        return EDGE_WHITESPACE.matcher(value).replaceAll("");
    }

    /**
     * 모든 공백을 제거해 정규화한다.
     *
     * @param value 원본 문자열 (nullable)
     * @return 정규화 문자열
     */
    private static String normalize(String value) {
        return value == null ? "" : WHITESPACE_RUN.matcher(value).replaceAll("");
    }

    /**
     * 조합 분석 입력 단어.
     *
     * @param logicalName  단어 논리명
     * @param physicalName 단어 물리명
     */
    public record WordName(String logicalName, String physicalName) {}

    /**
     * 정규화 논리명 → 물리명 후보(입력 순서 유지) 인덱스.
     *
     * @param physicalNamesByNormalized 정규화 논리명별 물리명 후보
     */
    public record Index(Map<String, Set<String>> physicalNamesByNormalized) {}

    /**
     * 조합 분석 결과.
     *
     * @param isEmpty             입력이 비었는지
     * @param isCompleteMatch     모든 토큰이 단어 하나로 정해졌는지
     * @param isAmbiguous         같은 정규화 이름에 물리명이 둘 이상인 토큰이 있는지
     * @param derivedPhysicalName 완전 조합일 때 결합 물리명, 아니면 빈 문자열
     * @param missingSegments     정해지지 않은 토큰 (중복 제거, 입력 순서)
     */
    public record Analysis(
        boolean isEmpty,
        boolean isCompleteMatch,
        boolean isAmbiguous,
        String derivedPhysicalName,
        List<String> missingSegments
    ) {}
}
