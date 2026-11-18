package com.smarterd.domain.diagram.websocket.session;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.smarterd.domain.team.event.TeamMembershipChangedEvent;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;

/**
 * {@link CachedDiagramWriteAccessPolicy} 단위 테스트 (가짜 시계로 TTL 검증).
 */
class CachedDiagramWriteAccessPolicyTest {

    private static final Duration TTL = Duration.ofSeconds(10);

    private final AtomicLong nanos = new AtomicLong(1_000_000_000L);
    private DiagramWriteAccessResolver resolver;
    private CachedDiagramWriteAccessPolicy policy;
    private ListAppender<ILoggingEvent> logAppender;
    private Logger policyLogger;

    @BeforeEach
    void setUp() {
        resolver = mock(DiagramWriteAccessResolver.class);
        policy = new CachedDiagramWriteAccessPolicy(resolver, TTL, 4096, nanos::get);
        policyLogger = (Logger) LoggerFactory.getLogger(CachedDiagramWriteAccessPolicy.class);
        logAppender = new ListAppender<>();
        logAppender.start();
        policyLogger.addAppender(logAppender);
    }

    @AfterEach
    void tearDown() {
        policyLogger.detachAppender(logAppender);
    }

    private void advanceSeconds(long seconds) {
        nanos.addAndGet(Duration.ofSeconds(seconds).toNanos());
    }

    private long warnCount() {
        return logAppender.list
            .stream()
            .filter((event) -> event.getLevel() == Level.WARN)
            .count();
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
    @DisplayName("멤버십 변경 이벤트 - 커밋 직후 캐시가 무효화되어 TTL을 기다리지 않고 강등이 반영된다")
    void membershipEvent_invalidatesImmediately() {
        when(resolver.canEdit(1L, "10")).thenReturn(true).thenReturn(false);

        assertThat(policy.canWrite(1L, "10")).isTrue();
        advanceSeconds(1);
        assertThat(policy.canWrite(1L, "10")).isTrue();

        policy.onTeamMembershipChanged(new TeamMembershipChangedEvent(5L));

        assertThat(policy.canWrite(1L, "10")).isFalse();
    }

    @Test
    @DisplayName("조회 실패 - 유예 없이 거부한다 (직전에 허용이던 사용자도 예외 시 거부)")
    void lookupFailure_deniesEvenAfterPriorAllow() {
        when(resolver.canEdit(1L, "10")).thenReturn(true).thenThrow(new IllegalStateException("db down"));

        assertThat(policy.canWrite(1L, "10")).isTrue();
        advanceSeconds(11);
        assertThat(policy.canWrite(1L, "10")).isFalse();
        advanceSeconds(1);
        assertThat(policy.canWrite(1L, "10")).isFalse();
    }

    @Test
    @DisplayName("조회 실패 - 거부로 2초간 캐시되어 재조회가 억제되고, 간격이 지나면 다시 조회한다")
    void lookupFailure_isNegativelyCachedThenRetried() {
        when(resolver.canEdit(1L, "10")).thenThrow(new IllegalStateException("db down")).thenReturn(true);

        for (var i = 0; i < 50; i++) {
            assertThat(policy.canWrite(1L, "10")).isFalse();
        }
        verify(resolver, times(1)).canEdit(1L, "10");

        advanceSeconds(3);
        assertThat(policy.canWrite(1L, "10")).isTrue();
        verify(resolver, times(2)).canEdit(1L, "10");
    }

    @Test
    @DisplayName("조회 실패 - 오류 로그는 30초에 1회로 제한된다")
    void lookupFailure_logsAreRateLimited() {
        when(resolver.canEdit(1L, "10")).thenThrow(new IllegalStateException("db down"));

        // 2초 간격마다 재조회가 일어나도 30초 안에서는 경고 1건
        for (var i = 0; i < 10; i++) {
            policy.canWrite(1L, "10");
            advanceSeconds(3);
        }
        assertThat(warnCount()).isEqualTo(1);

        advanceSeconds(30);
        policy.canWrite(1L, "10");
        assertThat(warnCount()).isEqualTo(2);
    }

    @Test
    @DisplayName("같은 키의 동시 요청은 DB를 한 번만 조회한다")
    void concurrentSameKey_singleLookup() throws Exception {
        final var calls = new AtomicInteger();
        when(resolver.canEdit(1L, "10")).thenAnswer((invocation) -> {
            calls.incrementAndGet();
            Thread.sleep(200);
            return true;
        });
        final var threads = 8;
        final var executor = Executors.newFixedThreadPool(threads);
        try {
            final var start = new CountDownLatch(1);
            final var futures = new ArrayList<java.util.concurrent.Future<Boolean>>();
            for (var i = 0; i < threads; i++) {
                futures.add(
                    executor.submit(() -> {
                        start.await();
                        return policy.canWrite(1L, "10");
                    })
                );
            }
            start.countDown();
            for (final var future : futures) {
                assertThat(future.get(5, TimeUnit.SECONDS)).isTrue();
            }
        } finally {
            executor.shutdownNow();
        }

        assertThat(calls.get()).isEqualTo(1);
    }

    @Test
    @DisplayName("순서 역전 - 느리게 끝난 오래된 허용 조회가 이후의 거부를 덮어쓰지 못한다")
    void staleAllowLookup_cannotOverwriteNewerDeny() throws Exception {
        final var firstEntered = new CountDownLatch(1);
        final var releaseFirst = new CountDownLatch(1);
        final var calls = new AtomicInteger();
        when(resolver.canEdit(1L, "10")).thenAnswer((invocation) -> {
            if (calls.getAndIncrement() == 0) {
                firstEntered.countDown();
                releaseFirst.await(5, TimeUnit.SECONDS);
                return true; // 강등 커밋 전에 읽은 오래된 값
            }
            return false; // 강등 이후의 최신 값
        });
        final var executor = Executors.newFixedThreadPool(2);
        try {
            final var slow = executor.submit(() -> policy.canWrite(1L, "10"));
            assertThat(firstEntered.await(5, TimeUnit.SECONDS)).isTrue();

            // 강등이 커밋되고 무효화 이벤트가 도착한 뒤, 같은 키의 새 요청이 들어온다
            policy.onTeamMembershipChanged(new TeamMembershipChangedEvent(5L));
            final var fresh = executor.submit(() -> policy.canWrite(1L, "10"));
            releaseFirst.countDown();

            assertThat(fresh.get(5, TimeUnit.SECONDS)).isFalse();
            assertThat(slow.get(5, TimeUnit.SECONDS)).isFalse();
        } finally {
            executor.shutdownNow();
        }

        // 캐시에 남은 값도 거부다
        assertThat(policy.canWrite(1L, "10")).isFalse();
    }

    @Test
    @DisplayName("조회가 두 번 연속 멤버십 변경과 겹치면 확신할 수 없으므로 거부하고 캐시하지 않는다")
    void lookupRacingTwiceWithInvalidation_denies() {
        when(resolver.canEdit(1L, "10")).thenAnswer((invocation) -> {
            policy.invalidateAll();
            return true;
        });

        assertThat(policy.canWrite(1L, "10")).isFalse();
        assertThat(policy.cacheSize()).isLessThanOrEqualTo(1);
    }

    @Test
    @DisplayName("캐시 상한 - 서로 다른 키가 많아도 항목 수가 상한을 넘지 않는다")
    void cacheSize_isBounded() {
        final var bounded = new CachedDiagramWriteAccessPolicy(resolver, TTL, 50, nanos::get);
        when(
            resolver.canEdit(org.mockito.ArgumentMatchers.anyLong(), org.mockito.ArgumentMatchers.anyString())
        ).thenReturn(true);

        for (var userId = 0; userId < 500; userId++) {
            assertThat(bounded.canWrite(1L, String.valueOf(userId))).isTrue();
            assertThat(bounded.cacheSize()).isLessThanOrEqualTo(50);
        }
    }

    @Test
    @DisplayName("유휴 정리 - purgeExpiredEntries가 만료된 항목을 비운다")
    void purgeExpiredEntries_removesExpired() {
        when(
            resolver.canEdit(org.mockito.ArgumentMatchers.anyLong(), org.mockito.ArgumentMatchers.anyString())
        ).thenReturn(true);
        for (var userId = 0; userId < 10; userId++) {
            policy.canWrite(1L, String.valueOf(userId));
        }
        assertThat(policy.cacheSize()).isEqualTo(10);

        advanceSeconds(5);
        policy.purgeExpiredEntries();
        assertThat(policy.cacheSize()).isEqualTo(10);

        advanceSeconds(6);
        policy.purgeExpiredEntries();
        assertThat(policy.cacheSize()).isZero();
    }

    @Test
    @DisplayName("정책은 어떤 실패에서도 허용을 반환하지 않는다 (RuntimeException/Error 계열 중 런타임 예외 전수)")
    void anyRuntimeFailure_neverAllows() {
        final List<RuntimeException> failures = List.of(
            new IllegalStateException("x"),
            new NullPointerException("x"),
            new org.springframework.dao.DataAccessResourceFailureException("x")
        );
        var userId = 100;
        for (final var failure : failures) {
            final var id = String.valueOf(userId++);
            when(resolver.canEdit(1L, id)).thenThrow(failure);
            assertThat(policy.canWrite(1L, id)).isFalse();
        }
    }
}
