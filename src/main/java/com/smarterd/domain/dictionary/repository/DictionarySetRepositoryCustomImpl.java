package com.smarterd.domain.dictionary.repository;

import com.smarterd.domain.common.exception.EntityNotFoundException;
import com.smarterd.domain.common.message.MessageCode;
import jakarta.persistence.EntityManager;
import java.util.Objects;
import lombok.RequiredArgsConstructor;
import org.springframework.lang.Nullable;

/**
 * {@link DictionarySetRepositoryCustom} 구현체.
 *
 * <p>{@code UPDATE … RETURNING}은 JPQL·QueryDSL로 표현할 수 없어 네이티브 SQL을 쓴다. {@code content_version}은
 * 엔티티에서 insert/update 대상이 아니므로 영속성 컨텍스트와 충돌하지 않는다.</p>
 */
@RequiredArgsConstructor
public class DictionarySetRepositoryCustomImpl implements DictionarySetRepositoryCustom {

    private static final String INCREMENT_SQL =
        "UPDATE dictionary_sets SET content_version = content_version + 1 WHERE id = :setId RETURNING content_version";

    private static final String SELECT_SQL = "SELECT content_version FROM dictionary_sets WHERE id = :setId";

    private final EntityManager entityManager;

    @Override
    public long incrementContentVersion(Long setId) {
        Objects.requireNonNull(setId, "setId must not be null");
        final var rows = entityManager.createNativeQuery(INCREMENT_SQL).setParameter("setId", setId).getResultList();
        if (rows.isEmpty()) {
            throw new EntityNotFoundException(MessageCode.ERROR_NOT_FOUND_DICTIONARY_SET.code(), setId);
        }
        return ((Number) rows.getFirst()).longValue();
    }

    @Override
    @Nullable
    public Long findContentVersionById(Long setId) {
        Objects.requireNonNull(setId, "setId must not be null");
        final var rows = entityManager.createNativeQuery(SELECT_SQL).setParameter("setId", setId).getResultList();
        return rows.isEmpty() ? null : ((Number) rows.getFirst()).longValue();
    }
}
