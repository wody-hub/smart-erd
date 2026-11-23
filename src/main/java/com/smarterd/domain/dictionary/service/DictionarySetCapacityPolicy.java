package com.smarterd.domain.dictionary.service;

import com.smarterd.domain.common.exception.BusinessException;
import com.smarterd.domain.common.message.MessageCode;
import com.smarterd.domain.dictionary.entity.DictionaryEntryType;
import com.smarterd.domain.dictionary.entity.DictionarySet;
import com.smarterd.domain.dictionary.repository.DomainRepository;
import com.smarterd.domain.dictionary.repository.RetiredTermRepository;
import com.smarterd.domain.dictionary.repository.TermRepository;
import com.smarterd.domain.dictionary.repository.WordRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.lang.NonNull;
import org.springframework.stereotype.Component;

/**
 * 사전 세트 크기 상한을 쓰기 시점에 강제한다.
 *
 * <p>스냅샷은 페이지·부분 결과가 없으므로 상한을 넘는 세트는 투영할 수 없다. 그래서 같은 상수
 * {@link #MAX_ENTRIES_PER_LIST}를 쓰기(생성·대량 커밋)에서 먼저 지킨다. 용어는 활성 + 삭제 묘비 수로 센다(삭제는 활성을
 * 묘비로 옮길 뿐이라 합이 변하지 않고, 두 목록 모두 상한 이내가 된다). 세트 버전 증가(세트 행 잠금) 후에 호출해야 센 값이
 * 커밋 때까지 유효하다.</p>
 */
@Component
@RequiredArgsConstructor
public class DictionarySetCapacityPolicy {

    /** 목록당 최대 항목 수 (스냅샷 상한과 같다) */
    public static final int MAX_ENTRIES_PER_LIST = 20_000;

    private final TermRepository termRepository;
    private final RetiredTermRepository retiredTermRepository;
    private final DomainRepository domainRepository;
    private final WordRepository wordRepository;

    /**
     * 항목을 더해도 상한 이내인지 확인한다.
     *
     * @param entryType     항목 종류 (TERM, DOMAIN, WORD)
     * @param dictionarySet 대상 세트
     * @param additional    새로 더할 항목 수
     * @throws BusinessException 상한 초과 (400)
     */
    public void verifyCanAdd(DictionaryEntryType entryType, @NonNull DictionarySet dictionarySet, long additional) {
        if (additional <= 0) {
            return;
        }
        final long current = switch (entryType) {
            case TERM -> termRepository.countByDictionarySet(dictionarySet) +
            retiredTermRepository.countByDictionarySetId(dictionarySet.getId());
            case DOMAIN -> domainRepository.countByDictionarySet(dictionarySet);
            case WORD -> wordRepository.countByDictionarySet(dictionarySet);
            case SET -> 0L;
        };
        if (current + additional > MAX_ENTRIES_PER_LIST) {
            throw new BusinessException(
                MessageCode.ERROR_BUSINESS_DICTIONARY_SET_CAPACITY_EXCEEDED.code(),
                MAX_ENTRIES_PER_LIST
            );
        }
    }
}
