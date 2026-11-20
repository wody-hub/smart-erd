package com.smarterd.domain.dictionary.service;

import org.springframework.lang.Nullable;

/**
 * 진행 중인 사전 세트 변경 (버전 증가 후 받은 핸들).
 *
 * @param setId        사전 세트 ID
 * @param setVersion   이 변경으로 올라간 세트 버전
 * @param actorLoginId 작업자 loginId (시스템 작업이면 null)
 */
public record DictionaryChange(Long setId, long setVersion, @Nullable String actorLoginId) {}
