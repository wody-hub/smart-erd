package com.smarterd.domain.diagram.websocket.session;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.Duration;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * {@link CachedDiagramWriteAccessPolicy} 단위 테스트 (가짜 시계로 TTL 검증).
 */
class CachedDiagramWriteAccessPolicyTest {

    private static final Duration TTL = Duration.ofSeconds(10);

    private final AtomicLong nanos = new AtomicLong(1_000_000_000L);
    private DiagramWriteAccessResolver resolver;
    private CachedDiagramWriteAccessPolicy policy;

    @BeforeEach
    void setUp() {
        resolver = mock(DiagramWriteAccessResolver.class);
        policy = new CachedDiagramWriteAccessPolicy(resolver, TTL, nanos::get);
    }

    private void advanceSeconds(long seconds) {
        nanos.addAndGet(Duration.ofSeconds(seconds).toNanos());
    }

    @Test
    @DisplayName("TTL 안에서는 DB를 한 번만 조회한다 (메시지 폭주가 DB 폭주로 이어지지 않는다)")
    void withinTtl_resolverCalledOnce() {
        when(resolver.canEdit(1L, "10")).thenReturn(true);

        for (var i = 0; i < 100; i++) {
            assertThat(policy.canWrite(1L, "10")).isTrue();
        }
        advanceSeconds(9);
        assertThat(policy.canWrite(1L, "10")).isTrue();

        verify(resolver, times(1)).canEdit(1L, "10");
    }

    @Test
    @DisplayName("역할 강등 - TTL 경과 후 재검증에서 쓰기가 거부된다")
    void afterTtl_demotionIsPickedUp() {
        when(resolver.canEdit(1L, "10")).thenReturn(true).thenReturn(false);

        assertThat(policy.canWrite(1L, "10")).isTrue();
        advanceSeconds(5);
        assertThat(policy.canWrite(1L, "10")).isTrue();
        advanceSeconds(6);
        assertThat(policy.canWrite(1L, "10")).isFalse();
        verify(resolver, times(2)).canEdit(1L, "10");
    }

    @Test
    @DisplayName("VIEWER 승격 - TTL 경과 후 재검증에서 쓰기가 허용된다")
    void afterTtl_promotionIsPickedUp() {
        when(resolver.canEdit(1L, "10")).thenReturn(false).thenReturn(true);

        assertThat(policy.canWrite(1L, "10")).isFalse();
        advanceSeconds(11);
        assertThat(policy.canWrite(1L, "10")).isTrue();
    }

    @Test
    @DisplayName("키는 (diagramId, userId) 단위다")
    void cacheIsKeyedByDiagramAndUser() {
        when(resolver.canEdit(1L, "10")).thenReturn(true);
        when(resolver.canEdit(1L, "11")).thenReturn(false);
        when(resolver.canEdit(2L, "10")).thenReturn(false);

        assertThat(policy.canWrite(1L, "10")).isTrue();
        assertThat(policy.canWrite(1L, "11")).isFalse();
        assertThat(policy.canWrite(2L, "10")).isFalse();
    }

    @Test
    @DisplayName("조회 실패 - 확인된 값이 없으면 fail-closed이고 실패는 캐시하지 않는다")
    void lookupFailure_withoutPriorValue_deniesAndRetries() {
        when(resolver.canEdit(1L, "10")).thenThrow(new IllegalStateException("db down")).thenReturn(true);

        assertThat(policy.canWrite(1L, "10")).isFalse();
        assertThat(policy.canWrite(1L, "10")).isTrue();
        verify(resolver, times(2)).canEdit(1L, "10");
    }

    @Test
    @DisplayName("조회 실패 - 직전에 쓰기 허용이던 편집자는 60초까지만 임시로 유지된다")
    void lookupFailure_afterWritable_toleratedOnlyBriefly() {
        when(resolver.canEdit(1L, "10")).thenReturn(true).thenThrow(new IllegalStateException("db down"));

        assertThat(policy.canWrite(1L, "10")).isTrue();
        advanceSeconds(11);
        assertThat(policy.canWrite(1L, "10")).isTrue();
        advanceSeconds(60);
        assertThat(policy.canWrite(1L, "10")).isFalse();
    }

    @Test
    @DisplayName("조회 실패 - 직전에 VIEWER였다면 장애 중에도 쓰기를 허용하지 않는다")
    void lookupFailure_afterDenied_staysDenied() {
        when(resolver.canEdit(1L, "10")).thenReturn(false).thenThrow(new IllegalStateException("db down"));

        assertThat(policy.canWrite(1L, "10")).isFalse();
        advanceSeconds(11);
        assertThat(policy.canWrite(1L, "10")).isFalse();
    }
}
