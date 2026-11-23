package com.smarterd.api.dictionary.dto;

import com.smarterd.domain.dictionary.service.DictionarySnapshot.RetiredTermResult;
import io.swagger.v3.oas.annotations.media.Schema;
import java.time.Instant;

/**
 * 삭제(폐기)된 용어의 동결값 응답 DTO.
 *
 * @param id                원래 용어 ID (문서의 termId)
 * @param logicalName       동결 논리명
 * @param physicalName      동결 물리명
 * @param domainId          동결 도메인 ID (nullable)
 * @param domainLogicalName 동결 도메인 논리명 (nullable)
 * @param physicalType      동결 도메인 물리 타입 (nullable)
 * @param description       동결 설명 (nullable)
 * @param retiredAt         삭제 시각
 * @param retiredSetVersion 삭제로 올라간 세트 버전
 */
@Schema(description = "삭제(폐기)된 용어의 삭제 직전 동결값")
public record RetiredTermResponse(
    @Schema(description = "원래 용어 ID (문서의 termId)", example = "20") Long id,
    @Schema(description = "동결 논리명", example = "등록 일시") String logicalName,
    @Schema(description = "동결 물리명", example = "reg_dt") String physicalName,
    @Schema(description = "동결 도메인 ID") Long domainId,
    @Schema(description = "동결 도메인 논리명") String domainLogicalName,
    @Schema(description = "동결 도메인 물리 타입", example = "TIMESTAMP") String physicalType,
    @Schema(description = "동결 설명") String description,
    @Schema(description = "삭제 시각 (UTC, ISO-8601)") Instant retiredAt,
    @Schema(description = "삭제로 올라간 세트 버전", example = "7") long retiredSetVersion
) {
    /**
     * 서비스 계층 결과로부터 응답 DTO를 생성한다.
     *
     * @param result 서비스 계층 결과
     * @return 응답 DTO
     */
    public static RetiredTermResponse from(RetiredTermResult result) {
        return new RetiredTermResponse(
            result.id(),
            result.logicalName(),
            result.physicalName(),
            result.domainId(),
            result.domainLogicalName(),
            result.physicalType(),
            result.description(),
            result.retiredAt(),
            result.retiredSetVersion()
        );
    }
}
