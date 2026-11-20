package com.smarterd.domain.dictionary.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;
import java.time.Instant;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import org.springframework.lang.Nullable;

/**
 * 삭제된 용어의 묘비 (결정 ③: 삭제 직전 값을 동결한 소프트 삭제).
 *
 * <p>용어를 지우면 삭제 직전 값을 이 테이블에 동결하고 {@code terms} 행은 지운다. ID는 원래 용어 ID를 그대로 쓴다
 * (IDENTITY는 재사용되지 않으므로 충돌하지 않는다). 문서의 {@code termId}는 계속 이 묘비로 해석되어 "폐기" 표시와
 * 동결값을 보여 줄 수 있고, 복원하면 같은 ID로 {@code terms}에 되돌린다. {@code terms}의 세트+논리명 유니크 제약과
 * 기존 조회 쿼리를 바꾸지 않으려고 별도 테이블로 둔다. 세트가 삭제될 때는 함께 지운다.</p>
 */
@Entity
@Table(
    name = "retired_terms",
    indexes = @Index(name = "idx_retired_terms_dictionary_set_id", columnList = "dictionary_set_id")
)
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class RetiredTerm {

    /** 원래 용어 ID */
    @Id
    private Long id;

    /** 소속 팀 ID */
    @Column(name = "team_id", nullable = false)
    private Long teamId;

    /** 소속 사전 세트 ID */
    @Column(name = "dictionary_set_id", nullable = false)
    private Long dictionarySetId;

    /** 동결 논리명 */
    @Column(name = "logical_name", nullable = false, length = 100)
    private String logicalName;

    /** 동결 물리명 */
    @Column(name = "physical_name", nullable = false, length = 100)
    private String physicalName;

    /** 동결 도메인 ID (도메인 없으면 null) */
    @Nullable
    @Column(name = "domain_id")
    private Long domainId;

    /** 동결 도메인 논리명 */
    @Nullable
    @Column(name = "domain_logical_name", length = 100)
    private String domainLogicalName;

    /** 동결 도메인 물리 타입 (투영 시 컬럼 타입) */
    @Nullable
    @Column(name = "domain_physical_type", length = 50)
    private String domainPhysicalType;

    /** 동결 설명 */
    @Nullable
    @Column(name = "description", length = 500)
    private String description;

    /** 삭제 직전 용어 행 버전 */
    @Column(name = "term_version", nullable = false)
    private long termVersion;

    /** 원래 용어 생성 시각 */
    @Nullable
    @Column(name = "term_created_at", columnDefinition = "TIMESTAMP WITH TIME ZONE")
    private Instant termCreatedAt;

    /** 원래 용어 생성자 */
    @Nullable
    @Column(name = "term_created_by", length = 50)
    private String termCreatedBy;

    /** 삭제(폐기)로 올라간 세트 버전 */
    @Column(name = "retired_set_version", nullable = false)
    private long retiredSetVersion;

    /** 삭제 시각 */
    @Column(name = "retired_at", nullable = false, columnDefinition = "TIMESTAMP WITH TIME ZONE")
    private Instant retiredAt;

    /** 삭제자 loginId */
    @Nullable
    @Column(name = "retired_by", length = 50)
    private String retiredBy;

    /**
     * 용어의 삭제 직전 값을 동결한 묘비를 만든다.
     *
     * @param term              삭제할 용어
     * @param retiredSetVersion 삭제로 올라간 세트 버전
     * @param retiredAt         삭제 시각
     * @param retiredBy         삭제자 loginId (nullable)
     * @return 묘비
     */
    public static RetiredTerm freeze(Term term, long retiredSetVersion, Instant retiredAt, @Nullable String retiredBy) {
        final var retired = new RetiredTerm();
        final var domain = term.getDomain();
        retired.id = term.getId();
        retired.teamId = term.getTeam().getId();
        retired.dictionarySetId = term.getDictionarySet().getId();
        retired.logicalName = term.getLogicalName();
        retired.physicalName = term.getPhysicalName();
        retired.domainId = domain != null ? domain.getId() : null;
        retired.domainLogicalName = domain != null ? domain.getLogicalName() : null;
        retired.domainPhysicalType = domain != null ? domain.getPhysicalType() : null;
        retired.description = term.getDescription();
        retired.termVersion = term.getVersion();
        retired.termCreatedAt = term.getCreatedAt();
        retired.termCreatedBy = term.getCreatedBy();
        retired.retiredSetVersion = retiredSetVersion;
        retired.retiredAt = retiredAt;
        retired.retiredBy = retiredBy;
        return retired;
    }
}
