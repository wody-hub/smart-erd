package com.smarterd.domain.dictionary.service;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.smarterd.domain.dictionary.entity.DictionaryChangeLog;
import com.smarterd.domain.dictionary.entity.DictionaryChangeOperation;
import com.smarterd.domain.dictionary.entity.DictionaryEntryType;
import com.smarterd.domain.dictionary.entity.DictionarySet;
import com.smarterd.domain.dictionary.repository.DictionaryChangeLogRepository;
import com.smarterd.domain.dictionary.repository.DictionarySetRepository;
import java.time.Instant;
import java.util.Objects;
import lombok.RequiredArgsConstructor;
import org.springframework.lang.NonNull;
import org.springframework.lang.Nullable;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 사전 세트 버전 증가와 변경 로그 기록 (설계 D2).
 *
 * <p>규칙: 세트 안 용어·도메인·단어가 바뀌는 쓰기 트랜잭션은 접근 검증 직후, 대상 행을 읽기 전에 {@link #begin}으로
 * 세트 버전을 원자적으로 1 올린다. 세트 행 잠금이 같은 세트의 쓰기를 직렬화하므로 버전 순서와 커밋 순서가 같고,
 * 버전 증가·데이터 변경·로그가 한 트랜잭션에서 함께 커밋되거나 함께 롤백된다. 호출자 트랜잭션이 없으면 거부한다.</p>
 */
@Component
@RequiredArgsConstructor
public class DictionaryChangeRecorder {

    /** 사전 세트 레포지토리 (원자 버전 증가) */
    private final DictionarySetRepository dictionarySetRepository;

    /** 변경 로그 레포지토리 */
    private final DictionaryChangeLogRepository changeLogRepository;

    /** 전/후 값 직렬화 */
    private final ObjectMapper objectMapper;

    /**
     * 세트 버전을 1 올리고 변경 핸들을 반환한다.
     *
     * @param dictionarySet 대상 세트
     * @param actorLoginId  작업자 loginId (시스템 작업이면 null)
     * @return 변경 핸들
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public DictionaryChange begin(@NonNull DictionarySet dictionarySet, @Nullable String actorLoginId) {
        final var setId = Objects.requireNonNull(dictionarySet.getId(), "dictionarySet.id must not be null");
        final var version = dictionarySetRepository.incrementContentVersion(setId);
        return new DictionaryChange(setId, version, actorLoginId);
    }

    /**
     * 변경 로그 한 건을 남긴다.
     *
     * @param change     변경 핸들
     * @param entityType 대상 종류
     * @param entityId   대상 ID (nullable)
     * @param operation  작업
     * @param before     변경 전 값 (nullable)
     * @param after      변경 후 값 (nullable)
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public void record(
        @NonNull DictionaryChange change,
        @NonNull DictionaryEntryType entityType,
        @Nullable Long entityId,
        @NonNull DictionaryChangeOperation operation,
        @Nullable Object before,
        @Nullable Object after
    ) {
        changeLogRepository.save(
            new DictionaryChangeLog(
                change.setId(),
                change.setVersion(),
                entityType,
                entityId,
                operation,
                toJson(before),
                toJson(after),
                change.actorLoginId(),
                Instant.now()
            )
        );
    }

    /**
     * 값을 JSON으로 바꾼다.
     *
     * @param value 값 (nullable)
     * @return JSON (값이 null이면 null)
     */
    @Nullable
    private String toJson(@Nullable Object value) {
        if (value == null) {
            return null;
        }
        try {
            return objectMapper.writeValueAsString(value);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Failed to serialize dictionary change state", e);
        }
    }
}
