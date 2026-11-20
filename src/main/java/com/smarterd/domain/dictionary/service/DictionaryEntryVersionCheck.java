package com.smarterd.domain.dictionary.service;

import com.smarterd.domain.common.exception.ConflictException;
import com.smarterd.domain.common.message.MessageCode;
import com.smarterd.domain.dictionary.entity.DictionaryEntryType;
import lombok.extern.slf4j.Slf4j;
import org.springframework.lang.Nullable;

/**
 * 사전 항목 수정·삭제의 행 버전 사전조건 (설계 D2, 1차 배포: 선택 입력).
 *
 * <p>요청에 {@code expectedVersion}이 있으면 현재 행 버전과 같아야 한다. 없으면 기존(v3) 클라이언트로 보고 허용하되,
 * 강제 단계(E2) 전환 시점을 판단할 수 있도록 로그를 남긴다.</p>
 */
@Slf4j
public final class DictionaryEntryVersionCheck {

    private DictionaryEntryVersionCheck() {}

    /**
     * 기대 버전을 검사한다.
     *
     * @param expectedVersion 요청 기대 버전 (nullable)
     * @param currentVersion  현재 행 버전
     * @param entryType       항목 종류
     * @param entryId         항목 ID
     * @throws ConflictException 기대 버전이 현재 버전과 다를 때 (409)
     */
    public static void verify(
        @Nullable Long expectedVersion,
        long currentVersion,
        DictionaryEntryType entryType,
        Long entryId
    ) {
        if (expectedVersion == null) {
            log.info("Dictionary write without expectedVersion (legacy client): type={}, id={}", entryType, entryId);
            return;
        }
        if (expectedVersion != currentVersion) {
            throw new ConflictException(
                MessageCode.ERROR_BUSINESS_DICTIONARY_ENTRY_VERSION_CONFLICT.code(),
                expectedVersion,
                currentVersion
            );
        }
    }
}
