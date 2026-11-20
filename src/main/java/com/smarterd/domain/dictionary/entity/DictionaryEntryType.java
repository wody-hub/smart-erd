package com.smarterd.domain.dictionary.entity;

/**
 * 사전 변경 로그 대상 종류.
 */
public enum DictionaryEntryType {
    /** 용어 */
    TERM,
    /** 도메인 */
    DOMAIN,
    /** 단어 */
    WORD,
    /** 세트 단위 작업 (레거시 백필 등) */
    SET,
}
