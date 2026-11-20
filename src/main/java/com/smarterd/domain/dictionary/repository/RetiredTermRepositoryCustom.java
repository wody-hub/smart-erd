package com.smarterd.domain.dictionary.repository;

import com.smarterd.domain.dictionary.entity.RetiredTerm;
import java.time.Instant;
import org.springframework.lang.Nullable;

/**
 * 묘비에서 용어를 같은 ID로 되돌리는 연산.
 */
public interface RetiredTermRepositoryCustom {
    /**
     * 묘비의 동결값으로 {@code terms}에 같은 ID의 행을 다시 넣는다.
     *
     * @param retired      묘비
     * @param version      되돌린 행의 버전 (삭제 전 버전보다 커야 낡은 expectedVersion을 거부한다)
     * @param restoredAt   복원 시각
     * @param restoredBy   복원자 loginId (nullable)
     */
    void reinstate(RetiredTerm retired, long version, Instant restoredAt, @Nullable String restoredBy);
}
