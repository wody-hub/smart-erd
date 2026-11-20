package com.smarterd.domain.dictionary.entity;

import com.smarterd.domain.common.entity.BaseAuditEntity;
import com.smarterd.domain.team.entity.Team;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.FetchType;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;
import jakarta.persistence.Version;
import lombok.AccessLevel;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import org.hibernate.annotations.ColumnDefault;

/**
 * 용어(이름 사전) 엔티티.
 *
 * <p>논리명({@code logicalName})과 물리명({@code physicalName})의 매핑을 정의한다.
 * 선택적으로 {@link Domain}을 참조하여 해당 용어의 데이터 타입까지 함께 표준화할 수 있다.
 * 팀({@link com.smarterd.domain.team.entity.Team}) 단위로 관리된다.</p>
 *
 * @see Domain
 */
@Entity
@Table(name = "terms", uniqueConstraints = @UniqueConstraint(columnNames = { "dictionary_set_id", "logical_name" }))
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class Term extends BaseAuditEntity {

    /** 용어 고유 식별자 (자동 증가) */
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    /** 논리명 (예: "사용자명") — 최대 100자 */
    @Column(nullable = false, length = 100)
    private String logicalName;

    /** 물리명 (예: "user_name") — 최대 100자 */
    @Column(nullable = false, length = 100)
    private String physicalName;

    /** 소속 팀 */
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "team_id", nullable = false)
    private Team team;

    /** 소속 사전 세트 */
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "dictionary_set_id")
    private DictionarySet dictionarySet;

    /** 연결된 도메인 (nullable — 타입 매핑 없이 이름만 관리 가능) */
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "domain_id")
    private Domain domain;

    /** 설명 (선택) — 최대 500자 */
    @Column(length = 500)
    private String description;

    /** 행 버전 (낙관적 잠금·편집 사전조건). 기존 행은 DB 기본값 0으로 채워진다. */
    @Version
    @ColumnDefault("0")
    @Column(nullable = false)
    private long version;

    /**
     * 용어 엔티티를 생성한다.
     *
     * @param logicalName  논리명
     * @param physicalName 물리명
     * @param team         소속 팀
     * @param domain       연결된 도메인 (nullable)
     * @param description   설명 (nullable)
     * @param dictionarySet 소속 사전 세트
     */
    @Builder
    public Term(
        String logicalName,
        String physicalName,
        Team team,
        Domain domain,
        String description,
        DictionarySet dictionarySet
    ) {
        this.logicalName = logicalName;
        this.physicalName = physicalName;
        this.team = team;
        this.domain = domain;
        this.description = description;
        this.dictionarySet = dictionarySet;
    }

    /**
     * 용어 정보를 수정한다.
     *
     * @param logicalName  논리명
     * @param physicalName 물리명
     * @param domain       연결된 도메인 (nullable)
     * @param description  설명 (nullable)
     */
    public void update(String logicalName, String physicalName, Domain domain, String description) {
        this.logicalName = logicalName;
        this.physicalName = physicalName;
        this.domain = domain;
        this.description = description;
    }
}
