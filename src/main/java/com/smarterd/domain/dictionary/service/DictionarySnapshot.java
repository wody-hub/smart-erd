package com.smarterd.domain.dictionary.service;

import com.smarterd.domain.dictionary.entity.RetiredTerm;
import com.smarterd.domain.dictionary.service.DomainService.DomainResult;
import com.smarterd.domain.dictionary.service.TermService.TermResult;
import java.time.Instant;
import java.util.List;
import org.springframework.lang.Nullable;

/**
 * 한 DB 스냅샷에서 읽은 사전 세트 전체 (설계 D2 복합 스냅샷).
 *
 * @param setId            사전 세트 ID
 * @param version          세트 내용 버전
 * @param projectionSchema 투영 스키마 버전
 * @param terms            활성 용어 (논리명·ID 순)
 * @param domains          도메인 (논리명·ID 순)
 * @param words            단어 (논리명·ID 순)
 * @param retiredTerms     삭제(폐기)된 용어의 동결값 (논리명·ID 순)
 */
public record DictionarySnapshot(
    Long setId,
    long version,
    int projectionSchema,
    List<TermResult> terms,
    List<DomainResult> domains,
    List<WordResult> words,
    List<RetiredTermResult> retiredTerms
) {
    /**
     * 조건부 조회용 약한 ETag 값을 만든다 ({@code W/"setId:version:schema"}).
     *
     * <p>약한 ETag를 쓰는 이유: Tomcat은 강한 ETag가 있는 응답의 gzip 압축을 건너뛴다(압축하면 바이트가 달라지므로).
     * 같은 버전이면 의미상 같은 스냅샷이라 약한 비교로 충분하다.</p>
     *
     * @param setId            사전 세트 ID
     * @param version          세트 내용 버전
     * @param projectionSchema 투영 스키마 버전
     * @return 약한 ETag
     */
    public static String etag(Long setId, long version, int projectionSchema) {
        return "W/\"" + setId + ":" + version + ":" + projectionSchema + "\"";
    }

    /**
     * 삭제(폐기)된 용어의 동결값.
     *
     * @param id                원래 용어 ID
     * @param logicalName       동결 논리명
     * @param physicalName      동결 물리명
     * @param domainId          동결 도메인 ID
     * @param domainLogicalName 동결 도메인 논리명
     * @param physicalType      동결 도메인 물리 타입
     * @param description       동결 설명
     * @param retiredAt         삭제 시각
     * @param retiredSetVersion 삭제로 올라간 세트 버전
     */
    public record RetiredTermResult(
        Long id,
        String logicalName,
        String physicalName,
        @Nullable Long domainId,
        @Nullable String domainLogicalName,
        @Nullable String physicalType,
        @Nullable String description,
        Instant retiredAt,
        long retiredSetVersion
    ) {
        /**
         * 묘비 엔티티를 결과로 바꾼다.
         *
         * @param retired 묘비
         * @return 결과
         */
        public static RetiredTermResult from(RetiredTerm retired) {
            return new RetiredTermResult(
                retired.getId(),
                retired.getLogicalName(),
                retired.getPhysicalName(),
                retired.getDomainId(),
                retired.getDomainLogicalName(),
                retired.getDomainPhysicalType(),
                retired.getDescription(),
                retired.getRetiredAt(),
                retired.getRetiredSetVersion()
            );
        }
    }
}
