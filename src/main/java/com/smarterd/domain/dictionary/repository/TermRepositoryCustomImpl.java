package com.smarterd.domain.dictionary.repository;

import static com.smarterd.domain.dictionary.entity.QTerm.term;

import com.querydsl.jpa.impl.JPAQueryFactory;
import com.smarterd.domain.dictionary.entity.DictionarySet;
import com.smarterd.domain.dictionary.entity.Term;
import com.smarterd.domain.team.entity.Team;
import jakarta.persistence.EntityManager;
import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import lombok.RequiredArgsConstructor;

/**
 * {@link TermRepositoryCustom} QueryDSL 구현체.
 */
@RequiredArgsConstructor
public class TermRepositoryCustomImpl implements TermRepositoryCustom {

    /** 활성·묘비 용어 ID를 한 문장으로 읽는 SQL (UNION은 QueryDSL JPA로 표현할 수 없다) */
    private static final String REFERENCEABLE_TERM_IDS_SQL =
        "SELECT id FROM terms WHERE dictionary_set_id = :setId " +
        "UNION SELECT id FROM retired_terms WHERE dictionary_set_id = :setId";

    private final JPAQueryFactory queryFactory;

    private final EntityManager entityManager;

    @Override
    public List<Term> findByDictionarySetWithDomain(DictionarySet dictionarySet) {
        return queryFactory
            .selectFrom(term)
            .leftJoin(term.domain)
            .fetchJoin()
            .where(term.dictionarySet.eq(dictionarySet))
            .fetch();
    }

    @Override
    public List<Term> findByTeamWithDomain(Team team) {
        return queryFactory.selectFrom(term).leftJoin(term.domain).fetchJoin().where(term.team.eq(team)).fetch();
    }

    @Override
    public Set<Long> findReferenceableTermIds(Long dictionarySetId) {
        Objects.requireNonNull(dictionarySetId, "dictionarySetId must not be null");
        final var ids = new HashSet<Long>();
        for (final var row : entityManager
            .createNativeQuery(REFERENCEABLE_TERM_IDS_SQL)
            .setParameter("setId", dictionarySetId)
            .getResultList()) {
            ids.add(((Number) row).longValue());
        }
        return ids;
    }
}
