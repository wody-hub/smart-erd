package com.smarterd.domain.dictionary.repository;

import com.smarterd.domain.dictionary.entity.RetiredTerm;
import jakarta.persistence.EntityManager;
import java.time.Instant;
import lombok.RequiredArgsConstructor;
import org.springframework.lang.Nullable;

/**
 * {@link RetiredTermRepositoryCustom} 구현체.
 *
 * <p>IDENTITY 키 엔티티는 JPA로 지정 ID를 저장할 수 없어 네이티브 INSERT를 쓴다. IDENTITY 시퀀스는 이미 이 ID를 지나갔으므로
 * 새 용어와 충돌하지 않는다. 생성 시각·생성자는 원래 값을 되살린다.</p>
 */
@RequiredArgsConstructor
public class RetiredTermRepositoryCustomImpl implements RetiredTermRepositoryCustom {

    private static final String REINSTATE_SQL =
        "INSERT INTO terms (id, logical_name, physical_name, team_id, dictionary_set_id, domain_id, description, " +
        "version, created_at, created_by, updated_at, updated_by) " +
        "VALUES (:id, :logicalName, :physicalName, :teamId, :setId, :domainId, :description, " +
        ":version, :createdAt, :createdBy, :updatedAt, :updatedBy)";

    private final EntityManager entityManager;

    @Override
    public void reinstate(RetiredTerm retired, long version, Instant restoredAt, @Nullable String restoredBy) {
        entityManager
            .createNativeQuery(REINSTATE_SQL)
            .setParameter("id", retired.getId())
            .setParameter("logicalName", retired.getLogicalName())
            .setParameter("physicalName", retired.getPhysicalName())
            .setParameter("teamId", retired.getTeamId())
            .setParameter("setId", retired.getDictionarySetId())
            .setParameter("domainId", retired.getDomainId())
            .setParameter("description", retired.getDescription())
            .setParameter("version", version)
            .setParameter("createdAt", retired.getTermCreatedAt() != null ? retired.getTermCreatedAt() : restoredAt)
            .setParameter("createdBy", retired.getTermCreatedBy())
            .setParameter("updatedAt", restoredAt)
            .setParameter("updatedBy", restoredBy)
            .executeUpdate();
    }
}
