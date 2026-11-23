package com.smarterd.api.dictionary.dto;

import com.smarterd.domain.dictionary.service.DictionarySnapshot;
import io.swagger.v3.oas.annotations.media.Schema;
import java.util.List;

/**
 * 사전 세트 복합 스냅샷 응답 DTO.
 *
 * @param setId            사전 세트 ID
 * @param version          세트 내용 버전 (사전 revision)
 * @param projectionSchema 투영 스키마 버전
 * @param terms            활성 용어 전체
 * @param domains          도메인 전체
 * @param words            단어 전체
 * @param retiredTerms     삭제(폐기)된 용어의 동결값 전체
 */
@Schema(description = "사전 세트 복합 스냅샷 (한 DB 시점, 페이지 없음)")
public record DictionarySnapshotResponse(
    @Schema(description = "사전 세트 ID", example = "748") Long setId,
    @Schema(description = "세트 내용 버전 (사전 revision)", example = "12") long version,
    @Schema(description = "투영 스키마 버전", example = "1") int projectionSchema,
    @Schema(description = "활성 용어 전체 (논리명·ID 순)") List<TermResponse> terms,
    @Schema(description = "도메인 전체 (논리명·ID 순)") List<DomainResponse> domains,
    @Schema(description = "단어 전체 (논리명·ID 순)") List<WordResponse> words,
    @Schema(description = "삭제(폐기)된 용어의 동결값 (논리명·ID 순)") List<RetiredTermResponse> retiredTerms
) {
    /**
     * 서비스 계층 스냅샷으로부터 응답 DTO를 생성한다.
     *
     * @param snapshot 스냅샷
     * @return 응답 DTO
     */
    public static DictionarySnapshotResponse from(DictionarySnapshot snapshot) {
        return new DictionarySnapshotResponse(
            snapshot.setId(),
            snapshot.version(),
            snapshot.projectionSchema(),
            snapshot
                .terms()
                .stream()
                .map((term) -> TermResponse.from(term))
                .toList(),
            snapshot
                .domains()
                .stream()
                .map((domain) -> DomainResponse.from(domain))
                .toList(),
            snapshot
                .words()
                .stream()
                .map((word) -> WordResponse.from(word))
                .toList(),
            snapshot.retiredTerms().stream().map(RetiredTermResponse::from).toList()
        );
    }
}
