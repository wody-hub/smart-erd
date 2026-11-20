package com.smarterd.domain.dictionary.service;

import com.smarterd.domain.dictionary.entity.Word;
import java.time.Instant;

/**
 * 단어 응답용 서비스 결과.
 *
 * @param id 단어 ID
 * @param logicalName 논리명
 * @param physicalName 물리명
 * @param description 설명
 * @param teamId 소속 팀 ID
 * @param dictionarySetId 소속 사전 세트 ID
 * @param createdAt 생성 시각
 * @param updatedAt 수정 시각
 * @param version 행 버전
 */
public record WordResult(
    Long id,
    String logicalName,
    String physicalName,
    String description,
    Long teamId,
    Long dictionarySetId,
    Instant createdAt,
    Instant updatedAt,
    long version
) {
    /**
     * 단어 엔티티를 서비스 결과로 변환한다.
     *
     * @param word 단어 엔티티
     * @return 서비스 계층 단어 결과
     */
    public static WordResult from(Word word) {
        return new WordResult(
            word.getId(),
            word.getLogicalName(),
            word.getPhysicalName(),
            word.getDescription(),
            word.getTeam().getId(),
            word.getDictionarySet() != null ? word.getDictionarySet().getId() : null,
            word.getCreatedAt(),
            word.getUpdatedAt(),
            word.getVersion()
        );
    }
}
