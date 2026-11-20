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
import lombok.AccessLevel;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import org.hibernate.annotations.ColumnDefault;

/**
 * 팀 내 사전 세트(용어/도메인 묶음) 엔티티.
 */
@Entity
@Table(name = "dictionary_sets", uniqueConstraints = @UniqueConstraint(columnNames = { "team_id", "name" }))
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class DictionarySet extends BaseAuditEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false, length = 100)
    private String name;

    @Column(length = 500)
    private String description;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "team_id", nullable = false)
    private Team team;

    @Column(nullable = false)
    private boolean isDefault;

    /**
     * 세트 내용 버전 (사전 스냅샷 revision).
     *
     * <p>용어·도메인·단어가 바뀔 때마다 원자 UPDATE({@code content_version + 1})로만 올린다. 엔티티 flush가
     * 낡은 값을 덮어쓰지 않도록 insert/update 대상에서 제외한다. 기존 행은 DB 기본값 0으로 채워진다.</p>
     */
    @ColumnDefault("0")
    @Column(nullable = false, insertable = false, updatable = false)
    private long contentVersion;

    @Builder
    public DictionarySet(String name, String description, Team team, boolean isDefault) {
        this.name = name;
        this.description = description;
        this.team = team;
        this.isDefault = isDefault;
    }

    public void update(String name, String description) {
        this.name = name;
        this.description = description;
    }

    public void setDefault(boolean isDefault) {
        this.isDefault = isDefault;
    }
}
