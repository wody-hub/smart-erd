package com.smarterd.domain.dictionary.service;

import com.smarterd.domain.common.exception.DuplicateException;
import com.smarterd.domain.common.message.MessageCode;
import com.smarterd.domain.dictionary.entity.DictionaryChangeOperation;
import com.smarterd.domain.dictionary.entity.DictionaryEntryType;
import com.smarterd.domain.dictionary.entity.DictionarySet;
import com.smarterd.domain.dictionary.entity.Domain;
import com.smarterd.domain.dictionary.entity.Term;
import com.smarterd.domain.dictionary.repository.DomainRepository;
import com.smarterd.domain.dictionary.repository.TermRepository;
import com.smarterd.domain.dictionary.service.BulkModels.BulkSaveResult;
import com.smarterd.domain.team.entity.Team;
import com.smarterd.utils.AppStringUtils;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.springframework.dao.DataIntegrityViolationException;

/**
 * 검증을 통과한 용어 벌크 행을 엔티티로 변환하고 저장한다.
 */
final class TermBulkSaveSupport {

    private static final int LOGICAL_NAME_QUERY_BATCH_SIZE = 5_000;

    private final TermRepository termRepository;
    private final DomainRepository domainRepository;
    /** 용어 물리명 조합 정책 (저장 직전 재검사) */
    private final TermCompositionPolicy termCompositionPolicy;
    /** 세트 버전 증가·변경 로그 */
    private final DictionaryChangeRecorder dictionaryChangeRecorder;
    /** 세트 크기 상한 */
    private final DictionarySetCapacityPolicy dictionarySetCapacityPolicy;

    /**
     * @param termRepository 용어 레포지토리
     * @param domainRepository 도메인 레포지토리
     * @param termCompositionPolicy 용어 물리명 조합 정책
     * @param dictionaryChangeRecorder 세트 버전 증가·변경 로그
     * @param dictionarySetCapacityPolicy 세트 크기 상한
     */
    TermBulkSaveSupport(
        TermRepository termRepository,
        DomainRepository domainRepository,
        TermCompositionPolicy termCompositionPolicy,
        DictionaryChangeRecorder dictionaryChangeRecorder,
        DictionarySetCapacityPolicy dictionarySetCapacityPolicy
    ) {
        this.termRepository = termRepository;
        this.domainRepository = domainRepository;
        this.termCompositionPolicy = termCompositionPolicy;
        this.dictionaryChangeRecorder = dictionaryChangeRecorder;
        this.dictionarySetCapacityPolicy = dictionarySetCapacityPolicy;
    }

    /**
     * 검증 통과 후보 행을 저장한다.
     *
     * @param team 팀
     * @param dictionarySet 사전 세트
     * @param candidateRows 저장 후보 행
     * @param actorLoginId 작업자 loginId
     * @return 저장 결과
     */
    BulkSaveResult saveAll(
        Team team,
        DictionarySet dictionarySet,
        List<TermBulkRow> candidateRows,
        String actorLoginId
    ) {
        if (candidateRows.isEmpty()) {
            return new BulkSaveResult(0, 0);
        }
        // 세트 버전을 먼저 올려 같은 세트의 단어·용어 쓰기를 직렬화한 뒤 조합을 다시 검사한다.
        final var change = dictionaryChangeRecorder.begin(dictionarySet, actorLoginId);
        termCompositionPolicy.verifyBulkRowsBeforeSave(dictionarySet, candidateRows);
        final var domainMap = findDomainsByLogicalName(dictionarySet);
        final var existingTermsByLogicalName = findExistingTermsByLogicalName(
            dictionarySet,
            candidateRows.stream().map(TermBulkRow::logicalName).toList()
        );
        dictionarySetCapacityPolicy.verifyCanAdd(
            DictionaryEntryType.TERM,
            dictionarySet,
            candidateRows
                .stream()
                .filter((row) -> !existingTermsByLogicalName.containsKey(row.logicalName()))
                .count()
        );
        final var termsToSave = new ArrayList<Term>();
        final var beforeById = new HashMap<Long, DictionaryEntryStates.TermState>();

        for (final var row : candidateRows) {
            final var existing = existingTermsByLogicalName.get(row.logicalName());
            if (existing != null) {
                beforeById.put(existing.getId(), DictionaryEntryStates.term(existing));
            }
            termsToSave.add(toTerm(team, dictionarySet, row, domainMap, existingTermsByLogicalName));
        }

        try {
            termRepository.saveAll(termsToSave);
        } catch (DataIntegrityViolationException e) {
            throw new DuplicateException(MessageCode.ERROR_BULK_CONCURRENT_DUPLICATE.code());
        }
        for (final var term : termsToSave) {
            final var before = beforeById.get(term.getId());
            dictionaryChangeRecorder.record(
                change,
                DictionaryEntryType.TERM,
                term.getId(),
                before == null ? DictionaryChangeOperation.CREATE : DictionaryChangeOperation.UPDATE,
                before,
                DictionaryEntryStates.term(term)
            );
        }
        return new BulkSaveResult(termsToSave.size(), 0);
    }

    /**
     * 사전 세트에 속한 도메인을 논리명 기준으로 반환한다.
     *
     * @param dictionarySet 사전 세트
     * @return 도메인 논리명 맵
     */
    Map<String, Domain> findDomainsByLogicalName(DictionarySet dictionarySet) {
        return domainRepository
            .findByDictionarySet(dictionarySet)
            .stream()
            .collect(Collectors.toMap(Domain::getLogicalName, Function.identity()));
    }

    /**
     * 저장 후보 행을 용어 엔티티로 변환한다.
     *
     * @param team 팀
     * @param dictionarySet 사전 세트
     * @param row 저장 후보 행
     * @param domainMap 도메인 논리명 맵
     * @param existingTermsByLogicalName 기존 용어 맵
     * @return 저장할 용어 엔티티
     */
    private Term toTerm(
        Team team,
        DictionarySet dictionarySet,
        TermBulkRow row,
        Map<String, Domain> domainMap,
        Map<String, Term> existingTermsByLogicalName
    ) {
        final var domain = resolveDomain(row.domainLogicalName(), domainMap);
        final var existing = existingTermsByLogicalName.get(row.logicalName());
        if (existing != null) {
            existing.update(row.logicalName(), row.physicalName(), domain, row.description());
            return existing;
        }
        return Term.builder()
            .logicalName(row.logicalName())
            .physicalName(row.physicalName())
            .description(row.description())
            .team(team)
            .dictionarySet(dictionarySet)
            .domain(domain)
            .build();
    }

    /**
     * 선택 도메인 논리명에 해당하는 도메인을 반환한다.
     *
     * @param domainLogicalName 도메인 논리명
     * @param domainMap 도메인 논리명 맵
     * @return 도메인 엔티티 또는 null
     */
    private Domain resolveDomain(String domainLogicalName, Map<String, Domain> domainMap) {
        if (AppStringUtils.isBlank(domainLogicalName)) {
            return null;
        }
        return domainMap.get(domainLogicalName);
    }

    /**
     * 사전 세트 내 기존 용어를 논리명 기준으로 분할 조회한다.
     *
     * @param dictionarySet 사전 세트
     * @param logicalNames 조회 대상 논리명 목록
     * @return 논리명 기준 기존 용어 맵
     */
    private Map<String, Term> findExistingTermsByLogicalName(DictionarySet dictionarySet, List<String> logicalNames) {
        return BulkLogicalNameLookupSupport.findExistingByLogicalNames(
            logicalNames,
            LOGICAL_NAME_QUERY_BATCH_SIZE,
            (names) -> termRepository.findByDictionarySetAndLogicalNameIn(dictionarySet, names),
            Term::getLogicalName
        );
    }
}
