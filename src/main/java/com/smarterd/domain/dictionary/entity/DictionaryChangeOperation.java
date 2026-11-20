package com.smarterd.domain.dictionary.entity;

/**
 * 사전 변경 로그 작업 종류.
 */
public enum DictionaryChangeOperation {
    /** 생성 */
    CREATE,
    /** 수정 */
    UPDATE,
    /** 삭제 (용어는 묘비로 동결) */
    DELETE,
    /** 묘비에서 복원 */
    RESTORE,
    /** 레거시 팀 단위 사전을 세트로 이동 */
    BACKFILL,
}
