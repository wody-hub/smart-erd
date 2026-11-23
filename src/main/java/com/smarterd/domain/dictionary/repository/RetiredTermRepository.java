package com.smarterd.domain.dictionary.repository;

import com.smarterd.domain.dictionary.entity.RetiredTerm;
import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;

/**
 * 삭제된 용어 묘비 레포지토리.
 */
public interface RetiredTermRepository extends JpaRepository<RetiredTerm, Long>, RetiredTermRepositoryCustom {
    /**
     * 세트의 묘비를 논리명 순으로 조회한다.
     *
     * @param dictionarySetId 사전 세트 ID
     * @return 묘비 목록
     */
    List<RetiredTerm> findByDictionarySetIdOrderByLogicalNameAscIdAsc(Long dictionarySetId);

    /**
     * 세트의 묘비 수를 센다.
     *
     * @param dictionarySetId 사전 세트 ID
     * @return 묘비 수
     */
    long countByDictionarySetId(Long dictionarySetId);

    /**
     * 세트의 묘비를 삭제한다 (세트 삭제 시).
     *
     * @param dictionarySetId 사전 세트 ID
     */
    void deleteByDictionarySetId(Long dictionarySetId);

    /**
     * 팀의 묘비를 삭제한다 (팀 삭제 시).
     *
     * @param teamId 팀 ID
     */
    void deleteByTeamId(Long teamId);
}
