package com.smarterd.domain.dictionary.repository;

import com.smarterd.domain.dictionary.entity.DictionarySet;
import com.smarterd.domain.dictionary.entity.Term;
import com.smarterd.domain.team.entity.Team;
import java.util.List;
import java.util.Set;

/**
 * {@link Term} QueryDSL 커스텀 쿼리 인터페이스.
 */
public interface TermRepositoryCustom {
    List<Term> findByDictionarySetWithDomain(DictionarySet dictionarySet);

    /**
     * 팀에 속한 모든 용어를 도메인과 함께 페치 조인하여 조회한다.
     *
     * <p>용어 목록 API에서 {@code term.getDomain()} 접근 시 N+1 쿼리를 방지하기 위해 사용한다.</p>
     *
     * @param team 팀 엔티티
     * @return 용어 목록 (도메인 페치 조인 완료)
     */
    List<Term> findByTeamWithDomain(Team team);

    /**
     * 세트에서 문서가 참조할 수 있는 용어 ID(활성 + 삭제 묘비)를 한 SQL 문장으로 읽는다.
     *
     * <p>두 테이블을 따로 읽으면 그 사이에 삭제·복원이 커밋될 때 같은 ID가 어느 쪽에도 보이지 않을 수 있다.
     * 한 문장은 한 스냅샷을 쓰므로 삭제·복원 트랜잭션의 앞이나 뒤 한쪽만 본다.</p>
     *
     * @param dictionarySetId 사전 세트 ID
     * @return 참조 가능한 용어 ID
     */
    Set<Long> findReferenceableTermIds(Long dictionarySetId);
}
