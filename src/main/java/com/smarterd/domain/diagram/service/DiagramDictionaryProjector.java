package com.smarterd.domain.diagram.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.smarterd.domain.dictionary.service.DictionarySnapshot;
import com.smarterd.domain.dictionary.service.WordCompositionAnalyzer;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.springframework.lang.Nullable;

/**
 * 읽기 시점 사전 투영 (클라이언트 {@code lib/dictionary-projection.ts}의 서버 이식, P4).
 *
 * <p>규칙: 해제 표식이 있으면 연결 없음(표식이 ID보다 우선) → 명시 참조(활성 용어 → 폐기 동결값) →
 * 논리명 자동 연결(엄격 단어 조합 + 등록 용어). 활성·폐기 어디에도 없는 명시 ID는 참조가 없는 것과 같다.
 * 연결 컬럼의 도메인·타입은 용어가 소유하고(도메인이 없으면 저장 타입), 비연결 컬럼은 명시 도메인이 있으면
 * 타입만 도메인 타입이다. 단어 조합만 맞는 경우 물리명을 덮어쓰지 않는다.
 * 클라이언트와의 일치는 공유 벡터({@code src/test/resources/dictionary/projection-vectors.json})로 검증한다.</p>
 */
public final class DiagramDictionaryProjector {

    /** 연결 종류: 명시 */
    public static final String LINK_EXPLICIT = "explicit";
    /** 연결 종류: 읽기 시 자동 */
    public static final String LINK_INFERRED = "inferred";
    /** 연결 종류: 폐기 동결값 */
    public static final String LINK_RETIRED = "retired";
    /** 연결 종류: 없음 */
    public static final String LINK_NONE = "none";

    private DiagramDictionaryProjector() {}

    /**
     * 투영 입력 용어 (활성은 physicalType 없음, 폐기는 동결 타입).
     *
     * @param id           용어 ID
     * @param logicalName  논리명
     * @param physicalName 물리명
     * @param domainId     도메인 ID (nullable)
     * @param physicalType 폐기 동결 도메인 타입 (활성은 null)
     */
    public record TermEntry(
        long id,
        String logicalName,
        String physicalName,
        @Nullable Long domainId,
        @Nullable String physicalType
    ) {}

    /**
     * 투영 입력 도메인.
     *
     * @param id           도메인 ID
     * @param physicalType 물리 타입
     */
    public record DomainEntry(long id, String physicalType) {}

    /**
     * 투영 사전 (색인 포함).
     *
     * @param terms     활성 용어 ID → 용어
     * @param retired   폐기 용어 ID → 동결값
     * @param domains   도메인 ID → 물리 타입
     * @param termByName 활성 용어 논리명 → 용어 (같은 이름이면 ID가 가장 작은 항목)
     * @param words     단어 조합 색인
     */
    public record Dictionary(
        Map<Long, TermEntry> terms,
        Map<Long, TermEntry> retired,
        Map<Long, String> domains,
        Map<String, TermEntry> termByName,
        WordCompositionAnalyzer.Index words
    ) {
        /**
         * 목록으로 투영 사전을 만든다.
         *
         * @param terms   활성 용어
         * @param domains 도메인
         * @param words   단어
         * @param retired 폐기 용어 동결값
         * @return 투영 사전
         */
        public static Dictionary of(
            Collection<TermEntry> terms,
            Collection<DomainEntry> domains,
            Collection<WordCompositionAnalyzer.WordName> words,
            Collection<TermEntry> retired
        ) {
            final var termById = new HashMap<Long, TermEntry>();
            final var byName = new HashMap<String, TermEntry>();
            for (final var term : terms) {
                termById.put(term.id(), term);
                byName.merge(term.logicalName(), term, (left, right) -> left.id() <= right.id() ? left : right);
            }
            final var retiredById = new HashMap<Long, TermEntry>();
            retired.forEach((term) -> retiredById.put(term.id(), term));
            final var domainTypes = new HashMap<Long, String>();
            domains.forEach((domain) -> domainTypes.put(domain.id(), domain.physicalType()));
            return new Dictionary(termById, retiredById, domainTypes, byName, WordCompositionAnalyzer.index(words));
        }

        /**
         * 사전 세트 스냅샷으로 투영 사전을 만든다.
         *
         * @param snapshot 사전 세트 스냅샷
         * @return 투영 사전
         */
        public static Dictionary of(DictionarySnapshot snapshot) {
            return of(
                snapshot
                    .terms()
                    .stream()
                    .map((term) ->
                        new TermEntry(term.id(), term.logicalName(), term.physicalName(), term.domainId(), null)
                    )
                    .toList(),
                snapshot
                    .domains()
                    .stream()
                    .map((domain) -> new DomainEntry(domain.id(), domain.physicalType()))
                    .toList(),
                snapshot
                    .words()
                    .stream()
                    .map((word) -> new WordCompositionAnalyzer.WordName(word.logicalName(), word.physicalName()))
                    .toList(),
                snapshot
                    .retiredTerms()
                    .stream()
                    .map((term) ->
                        new TermEntry(
                            term.id(),
                            term.logicalName(),
                            term.physicalName(),
                            term.domainId(),
                            term.physicalType()
                        )
                    )
                    .toList()
            );
        }
    }

    /**
     * 컬럼 투영 결과.
     *
     * @param data    투영된 컬럼 JSON
     * @param link    연결 종류
     * @param retired 폐기 동결값 사용 여부
     */
    public record ProjectedColumn(ObjectNode data, String link, boolean retired) {}

    /**
     * 테이블 투영 결과.
     *
     * @param data    투영된 테이블 데이터 JSON (columns 포함)
     * @param link    테이블 연결 종류
     * @param retired 폐기 동결값 사용 여부
     * @param columns 컬럼별 결과 (순서 유지)
     */
    public record ProjectedTable(ObjectNode data, String link, boolean retired, List<ProjectedColumn> columns) {}

    /** 사전에서 정해진 값 */
    private record Derived(
        String logicalName,
        String name,
        long termId,
        @Nullable Long domainId,
        @Nullable String type
    ) {}

    /** 연결 해석 결과 */
    private record Link(String kind, @Nullable Derived derived) {}

    /**
     * 다이어그램 JSON({@code {nodes:[{data}]}})의 모든 테이블을 투영한 사본을 만든다 (입력 불변).
     *
     * @param root       다이어그램 JSON
     * @param dictionary 투영 사전
     * @return 투영된 사본
     */
    public static JsonNode projectContent(JsonNode root, Dictionary dictionary) {
        final var copy = root.deepCopy();
        if (copy instanceof ObjectNode object && object.get("nodes") instanceof ArrayNode nodes) {
            for (final var node : nodes) {
                if (node instanceof ObjectNode nodeObject && node.get("data") instanceof ObjectNode data) {
                    nodeObject.set("data", projectTable(data, dictionary).data());
                }
            }
        }
        return copy;
    }

    /**
     * 테이블 데이터 하나를 투영한다 (입력 불변, 컬럼 순서 유지).
     *
     * @param data       저장 테이블 데이터 JSON
     * @param dictionary 투영 사전
     * @return 투영 결과
     */
    public static ProjectedTable projectTable(ObjectNode data, Dictionary dictionary) {
        final var out = data.deepCopy();
        final var link = resolveLink(
            longOrNull(data.get("tableTermId")),
            textOrNull(data.get("logicalTableName")),
            data.path("tableTermUnlinked").asBoolean(false),
            dictionary
        );
        if (link.derived() != null) {
            out.put("label", link.derived().name());
            out.put("logicalTableName", link.derived().logicalName());
            out.put("tableTermId", link.derived().termId());
        } else {
            out.remove("tableTermId");
        }
        final List<ProjectedColumn> columns = new ArrayList<>();
        if (data.get("columns") instanceof ArrayNode storedColumns) {
            final var projectedColumns = out.putArray("columns");
            for (final var column : storedColumns) {
                if (column instanceof ObjectNode columnObject) {
                    final var projected = projectColumn(columnObject, dictionary);
                    columns.add(projected);
                    projectedColumns.add(projected.data());
                } else {
                    projectedColumns.add(column.deepCopy());
                }
            }
        }
        return new ProjectedTable(out, link.kind(), LINK_RETIRED.equals(link.kind()), columns);
    }

    /**
     * 컬럼 하나를 투영한다 (입력 불변).
     *
     * @param column     저장 컬럼 JSON
     * @param dictionary 투영 사전
     * @return 투영 결과
     */
    public static ProjectedColumn projectColumn(ObjectNode column, Dictionary dictionary) {
        final var out = column.deepCopy();
        final var link = resolveLink(
            longOrNull(column.get("termId")),
            textOrNull(column.get("logicalName")),
            column.path("termUnlinked").asBoolean(false),
            dictionary
        );
        final var derived = link.derived();
        if (derived != null) {
            out.put("logicalName", derived.logicalName());
            out.put("name", derived.name());
            out.put("termId", derived.termId());
            putOrRemove(out, "domainId", derived.domainId());
            if (derived.type() != null) {
                out.put("type", derived.type());
            }
            return new ProjectedColumn(out, link.kind(), LINK_RETIRED.equals(link.kind()));
        }
        out.remove("termId");
        final var domainId = longOrNull(column.get("domainId"));
        final var domainType = domainId == null ? null : dictionary.domains().get(domainId);
        putOrRemove(out, "domainId", domainType == null ? null : domainId);
        if (domainType != null) {
            out.put("type", domainType);
        }
        return new ProjectedColumn(out, LINK_NONE, false);
    }

    /**
     * 저장된 참조와 논리명으로 연결을 해석한다.
     *
     * @param termId      저장된 용어 ID
     * @param logicalName 저장된 논리명
     * @param unlinked    해제 표식
     * @param dictionary  투영 사전
     * @return 연결 해석 결과
     */
    private static Link resolveLink(
        @Nullable Long termId,
        @Nullable String logicalName,
        boolean unlinked,
        Dictionary dictionary
    ) {
        if (unlinked) {
            return new Link(LINK_NONE, null);
        }
        if (termId != null) {
            final var term = dictionary.terms().get(termId);
            if (term != null) {
                return new Link(LINK_EXPLICIT, deriveFromTerm(term, dictionary));
            }
            final var retired = dictionary.retired().get(termId);
            if (retired != null) {
                return new Link(
                    LINK_RETIRED,
                    new Derived(
                        retired.logicalName(),
                        retired.physicalName(),
                        retired.id(),
                        retired.domainId(),
                        retired.physicalType()
                    )
                );
            }
        }
        if (logicalName == null) {
            return new Link(LINK_NONE, null);
        }
        final var query = WordCompositionAnalyzer.trim(logicalName);
        if (query.isEmpty()) {
            return new Link(LINK_NONE, null);
        }
        final var term = dictionary.termByName().get(query);
        if (term == null || !WordCompositionAnalyzer.analyze(query, dictionary.words()).isCompleteMatch()) {
            return new Link(LINK_NONE, null);
        }
        return new Link(LINK_INFERRED, deriveFromTerm(term, dictionary));
    }

    /**
     * 활성 용어의 파생값 (도메인은 용어 소유, 사전에 없는 도메인은 없는 것으로 본다).
     *
     * @param term       활성 용어
     * @param dictionary 투영 사전
     * @return 파생값
     */
    private static Derived deriveFromTerm(TermEntry term, Dictionary dictionary) {
        final var domainType = term.domainId() == null ? null : dictionary.domains().get(term.domainId());
        return new Derived(
            term.logicalName(),
            term.physicalName(),
            term.id(),
            domainType == null ? null : term.domainId(),
            domainType
        );
    }

    /**
     * 값이 있으면 넣고 없으면 필드를 지운다.
     *
     * @param node  대상
     * @param field 필드
     * @param value 값 (nullable)
     */
    private static void putOrRemove(ObjectNode node, String field, @Nullable Long value) {
        if (value == null) {
            node.remove(field);
        } else {
            node.put(field, value);
        }
    }

    /**
     * 숫자 노드를 long으로 읽는다.
     *
     * @param node 노드 (nullable)
     * @return 값 또는 null
     */
    @Nullable
    private static Long longOrNull(@Nullable JsonNode node) {
        return node != null && node.isNumber() ? node.asLong() : null;
    }

    /**
     * 문자열 노드를 읽는다.
     *
     * @param node 노드 (nullable)
     * @return 값 또는 null
     */
    @Nullable
    private static String textOrNull(@Nullable JsonNode node) {
        return node != null && node.isTextual() ? node.asText() : null;
    }
}
