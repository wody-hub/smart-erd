package com.smarterd.domain.dictionary.service;

import com.smarterd.domain.dictionary.entity.Domain;
import com.smarterd.domain.dictionary.entity.Term;
import com.smarterd.domain.dictionary.entity.Word;
import org.springframework.lang.Nullable;

/**
 * 변경 로그에 남기는 사전 항목 값 (전/후 JSON).
 */
public final class DictionaryEntryStates {

    private DictionaryEntryStates() {}

    /**
     * 용어 값을 만든다.
     *
     * @param term 용어
     * @return 용어 값
     */
    public static TermState term(Term term) {
        final var domain = term.getDomain();
        return new TermState(
            term.getLogicalName(),
            term.getPhysicalName(),
            domain != null ? domain.getId() : null,
            term.getDescription()
        );
    }

    /**
     * 도메인 값을 만든다.
     *
     * @param domain 도메인
     * @return 도메인 값
     */
    public static DomainState domain(Domain domain) {
        return new DomainState(
            domain.getLogicalName(),
            domain.getPhysicalType(),
            domain.getDataType(),
            domain.getDataLength(),
            domain.getDataScale(),
            domain.getDomainGroup(),
            domain.getDomainClassification(),
            domain.getDescription()
        );
    }

    /**
     * 단어 값을 만든다.
     *
     * @param word 단어
     * @return 단어 값
     */
    public static WordState word(Word word) {
        return new WordState(word.getLogicalName(), word.getPhysicalName(), word.getDescription());
    }

    /**
     * 용어 값.
     *
     * @param logicalName  논리명
     * @param physicalName 물리명
     * @param domainId     도메인 ID
     * @param description  설명
     */
    public record TermState(
        String logicalName,
        String physicalName,
        @Nullable Long domainId,
        @Nullable String description
    ) {}

    /**
     * 도메인 값.
     *
     * @param logicalName          표준 도메인명
     * @param physicalType         물리 타입
     * @param dataType             데이터 타입
     * @param dataLength           길이
     * @param dataScale            소수점 길이
     * @param domainGroup          도메인 그룹
     * @param domainClassification 도메인명
     * @param description          설명
     */
    public record DomainState(
        String logicalName,
        String physicalType,
        @Nullable String dataType,
        @Nullable Integer dataLength,
        @Nullable Integer dataScale,
        @Nullable String domainGroup,
        @Nullable String domainClassification,
        @Nullable String description
    ) {}

    /**
     * 단어 값.
     *
     * @param logicalName  논리명
     * @param physicalName 물리명
     * @param description  설명
     */
    public record WordState(String logicalName, String physicalName, @Nullable String description) {}
}
