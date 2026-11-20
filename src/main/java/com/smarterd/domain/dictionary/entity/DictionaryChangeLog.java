package com.smarterd.domain.dictionary.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;
import java.time.Instant;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import org.springframework.lang.Nullable;

/**
 * 사전 세트 변경 로그 (추가 전용 감사 기록).
 *
 * <p>용어·도메인·단어의 생성·수정·삭제·복원마다 한 행을 남긴다. 세트 버전 증가와 같은 트랜잭션에서 기록하므로
 * {@code setVersion}으로 어느 스냅샷에서 무엇이 바뀌었는지 추적할 수 있다. 세트가 삭제돼도 감사 기록이 남도록
 * 세트·엔티티를 외래키로 참조하지 않는다. 종류·작업은 enum 검사 제약이 스키마에 굳지 않도록 문자열로 저장한다.</p>
 */
@Entity
@Table(
    name = "dictionary_change_logs",
    indexes = @Index(name = "idx_dictionary_change_logs_set_version", columnList = "set_id, set_version")
)
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class DictionaryChangeLog {

    /** 로그 ID */
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    /** 사전 세트 ID */
    @Column(name = "set_id", nullable = false)
    private Long setId;

    /** 이 변경으로 올라간 세트 버전 */
    @Column(name = "set_version", nullable = false)
    private long setVersion;

    /** 대상 종류 ({@link DictionaryEntryType} 이름) */
    @Column(name = "entity_type", nullable = false, length = 20)
    private String entityType;

    /** 대상 ID (세트 단위 작업이면 null) */
    @Nullable
    @Column(name = "entity_id")
    private Long entityId;

    /** 작업 ({@link DictionaryChangeOperation} 이름) */
    @Column(name = "operation", nullable = false, length = 20)
    private String operation;

    /** 변경 전 값 JSON (생성이면 null) */
    @Nullable
    @Column(name = "before_json", columnDefinition = "TEXT")
    private String beforeJson;

    /** 변경 후 값 JSON (삭제면 null) */
    @Nullable
    @Column(name = "after_json", columnDefinition = "TEXT")
    private String afterJson;

    /** 작업자 loginId (시스템 작업이면 null) */
    @Nullable
    @Column(name = "actor_login_id", length = 50)
    private String actorLoginId;

    /** 기록 시각 */
    @Column(name = "occurred_at", nullable = false, columnDefinition = "TIMESTAMP WITH TIME ZONE")
    private Instant occurredAt;

    /**
     * 변경 로그를 만든다.
     *
     * @param setId        사전 세트 ID
     * @param setVersion   올라간 세트 버전
     * @param entityType   대상 종류
     * @param entityId     대상 ID (nullable)
     * @param operation    작업
     * @param beforeJson   변경 전 JSON (nullable)
     * @param afterJson    변경 후 JSON (nullable)
     * @param actorLoginId 작업자 loginId (nullable)
     * @param occurredAt   기록 시각
     */
    public DictionaryChangeLog(
        Long setId,
        long setVersion,
        DictionaryEntryType entityType,
        @Nullable Long entityId,
        DictionaryChangeOperation operation,
        @Nullable String beforeJson,
        @Nullable String afterJson,
        @Nullable String actorLoginId,
        Instant occurredAt
    ) {
        this.setId = setId;
        this.setVersion = setVersion;
        this.entityType = entityType.name();
        this.entityId = entityId;
        this.operation = operation.name();
        this.beforeJson = beforeJson;
        this.afterJson = afterJson;
        this.actorLoginId = actorLoginId;
        this.occurredAt = occurredAt;
    }
}
