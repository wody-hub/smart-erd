package com.smarterd.domain.diagram.websocket.session;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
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
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;

/**
 * {@link CachedDiagramWriteAccessPolicy} 단위 테스트.
 *
 * <p>시간은 가짜 시계로 제어하고, 스레드 순서는 latch로 고정한다. 대기 시간은 교착 방지용 상한일 뿐
 * 테스트의 판정 기준이 아니다.</p>
 */
class CachedDiagramWriteAccessPolicyTest {

    private static final Duration TTL = Duration.ofSeconds(10);
    private static final long HANG_GUARD_SECONDS = 60;
    private static final WriteAccessVerdict ALLOW_TEAM_5 = new WriteAccessVerdict(true, 5L);
    private static final WriteAccessVerdict DENY_TEAM_5 = new WriteAccessVerdict(false, 5L);
    private static final WriteAccessVerdict ALLOW_TEAM_6 = new WriteAccessVerdict(true, 6L);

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
    @DisplayName("TTL 안에서는 DB를 한 번만 조회한다")
    void withinTtl_resolverCalledOnce() {
        when(resolver.resolve(1L, "10")).thenReturn(ALLOW_TEAM_5);

        for (var i = 0; i < 100; i++) {
            assertThat(policy.canWrite(1L, "10")).isTrue();
        }
        advanceSeconds(9);
        assertThat(policy.canWrite(1L, "10")).isTrue();

        verify(resolver, times(1)).resolve(1L, "10");
    }

    @Test
    @DisplayName("역할 강등 - TTL 경과 후 재검증에서 쓰기가 거부된다")
    void afterTtl_demotionIsPickedUp() {
        when(resolver.resolve(1L, "10")).thenReturn(ALLOW_TEAM_5).thenReturn(DENY_TEAM_5);

        assertThat(policy.canWrite(1L, "10")).isTrue();
        advanceSeconds(5);
        assertThat(policy.canWrite(1L, "10")).isTrue();
        advanceSeconds(6);
        assertThat(policy.canWrite(1L, "10")).isFalse();
        verify(resolver, times(2)).resolve(1L, "10");
    }

    @Test
    @DisplayName("VIEWER 승격 - TTL 경과 후 재검증에서 쓰기가 허용된다")
    void afterTtl_promotionIsPickedUp() {
        when(resolver.resolve(1L, "10")).thenReturn(DENY_TEAM_5).thenReturn(ALLOW_TEAM_5);

        assertThat(policy.canWrite(1L, "10")).isFalse();
        advanceSeconds(11);
        assertThat(policy.canWrite(1L, "10")).isTrue();
    }

    @Test
    @DisplayName("키는 (diagramId, userId) 단위다")
    void cacheIsKeyedByDiagramAndUser() {
        when(resolver.resolve(1L, "10")).thenReturn(ALLOW_TEAM_5);
        when(resolver.resolve(1L, "11")).thenReturn(DENY_TEAM_5);
        when(resolver.resolve(2L, "10")).thenReturn(DENY_TEAM_5);

        assertThat(policy.canWrite(1L, "10")).isTrue();
        assertThat(policy.canWrite(1L, "11")).isFalse();
        assertThat(policy.canWrite(2L, "10")).isFalse();
    }

    @Test
    @DisplayName("팀 단위 무효화 - 해당 팀 항목만 즉시 재조회하고 다른 팀 항목은 유지한다")
    void teamInvalidation_affectsOnlyThatTeam() {
        when(resolver.resolve(1L, "10")).thenReturn(ALLOW_TEAM_5).thenReturn(DENY_TEAM_5);
        when(resolver.resolve(2L, "20")).thenReturn(ALLOW_TEAM_6);
        assertThat(policy.canWrite(1L, "10")).isTrue();
        assertThat(policy.canWrite(2L, "20")).isTrue();
        advanceSeconds(1);

        policy.onTeamMembershipChanged(new TeamMembershipChangedEvent(5L));

        assertThat(policy.canWrite(1L, "10")).isFalse();
        assertThat(policy.canWrite(2L, "20")).isTrue();
        verify(resolver, times(2)).resolve(1L, "10");
        verify(resolver, times(1)).resolve(2L, "20");
    }

    @Test
    @DisplayName("반복 무효화 - 다른 팀의 변경이 계속되어도 이 팀 편집자는 재조회·거부되지 않는다")
    void repeatedInvalidationOfOtherTeam_doesNotAffectEditors() {
        when(resolver.resolve(2L, "20")).thenReturn(ALLOW_TEAM_6);

        for (var i = 0; i < 100; i++) {
            policy.invalidateTeam(5L);
            assertThat(policy.canWrite(2L, "20")).isTrue();
        }

        verify(resolver, times(1)).resolve(2L, "20");
    }

    @Test
    @DisplayName("조회 실패 - 유예 없이 거부한다 (직전에 허용이던 사용자도 예외 시 거부)")
    void lookupFailure_deniesEvenAfterPriorAllow() {
        when(resolver.resolve(1L, "10")).thenReturn(ALLOW_TEAM_5).thenThrow(new IllegalStateException("db down"));

        assertThat(policy.canWrite(1L, "10")).isTrue();
        advanceSeconds(11);
        assertThat(policy.canWrite(1L, "10")).isFalse();
        advanceSeconds(1);
        assertThat(policy.canWrite(1L, "10")).isFalse();
    }

    @Test
    @DisplayName("조회 실패 - 거부로 2초간 캐시되어 재조회가 억제되고, 간격이 지나면 다시 조회한다")
    void lookupFailure_isNegativelyCachedThenRetried() {
        when(resolver.resolve(1L, "10")).thenThrow(new IllegalStateException("db down")).thenReturn(ALLOW_TEAM_5);

        for (var i = 0; i < 50; i++) {
            assertThat(policy.canWrite(1L, "10")).isFalse();
        }
        verify(resolver, times(1)).resolve(1L, "10");

        advanceSeconds(3);
        assertThat(policy.canWrite(1L, "10")).isTrue();
        verify(resolver, times(2)).resolve(1L, "10");
    }

    @Test
    @DisplayName("느린 실패 - 5초 걸려 실패해도 실패 완료 시점부터 2초간 캐시된다")
    void slowFailure_negativeCacheStartsAtCompletion() {
        when(resolver.resolve(1L, "10")).thenAnswer((invocation) -> {
            advanceSeconds(5);
            throw new IllegalStateException("slow db failure");
        });

        assertThat(policy.canWrite(1L, "10")).isFalse();
        assertThat(policy.canWrite(1L, "10")).isFalse();
        advanceSeconds(1);
        assertThat(policy.canWrite(1L, "10")).isFalse();

        verify(resolver, times(1)).resolve(1L, "10");

        advanceSeconds(2);
        assertThat(policy.canWrite(1L, "10")).isFalse();
        verify(resolver, times(2)).resolve(1L, "10");
    }

    @Test
    @DisplayName("실패 캐시는 팀/전체 무효화로 지워지지 않는다 (거부는 안전하므로 재조회 간격이 유지된다)")
    void failureCache_survivesInvalidation() {
        when(resolver.resolve(1L, "10")).thenThrow(new IllegalStateException("db down"));

        assertThat(policy.canWrite(1L, "10")).isFalse();
        policy.invalidateAll();
        policy.invalidateTeam(5L);
        assertThat(policy.canWrite(1L, "10")).isFalse();

        verify(resolver, times(1)).resolve(1L, "10");
    }

    @Test
    @DisplayName("느린 성공 - 조회가 TTL보다 오래 걸린 허용은 신뢰하지 않고 재조회한다")
    void slowSuccess_olderThanTtl_isRequeried() {
        final var calls = new AtomicInteger();
        when(resolver.resolve(1L, "10")).thenAnswer((invocation) -> {
            if (calls.getAndIncrement() == 0) {
                advanceSeconds(11);
                return ALLOW_TEAM_5; // 조회 도중 다른 인스턴스에서 강등되었을 수 있는 오래된 값
            }
            return DENY_TEAM_5;
        });

        assertThat(policy.canWrite(1L, "10")).isFalse();
        assertThat(calls.get()).isEqualTo(2);
    }

    @Test
    @DisplayName("느린 성공 - 재조회도 연속으로 느리면 허용하지 않고 거부한다")
    void slowSuccess_twiceInARow_isDenied() {
        when(resolver.resolve(1L, "10")).thenAnswer((invocation) -> {
            advanceSeconds(11);
            return ALLOW_TEAM_5;
        });

        assertThat(policy.canWrite(1L, "10")).isFalse();
        verify(resolver, times(2)).resolve(1L, "10");
    }

    @Test
    @DisplayName("조회 실패 - 오류 로그는 30초에 1회로 제한된다")
    void lookupFailure_logsAreRateLimited() {
        when(resolver.resolve(1L, "10")).thenThrow(new IllegalStateException("db down"));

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
        final var threads = 8;
        final var calls = new AtomicInteger();
        final var ready = new CountDownLatch(threads);
        final var release = new CountDownLatch(1);
        when(resolver.resolve(1L, "10")).thenAnswer((invocation) -> {
            calls.incrementAndGet();
            release.await(HANG_GUARD_SECONDS, TimeUnit.SECONDS);
            return ALLOW_TEAM_5;
        });
        final var executor = Executors.newFixedThreadPool(threads);
        try {
            final var futures = new ArrayList<Future<Boolean>>();
            for (var i = 0; i < threads; i++) {
                futures.add(
                    executor.submit(() -> {
                        ready.countDown();
                        return policy.canWrite(1L, "10");
                    })
                );
            }
            assertThat(ready.await(HANG_GUARD_SECONDS, TimeUnit.SECONDS)).isTrue();
            release.countDown();
            for (final var future : futures) {
                assertThat(future.get(HANG_GUARD_SECONDS, TimeUnit.SECONDS)).isTrue();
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
        when(resolver.resolve(1L, "10")).thenAnswer((invocation) -> {
            if (calls.getAndIncrement() == 0) {
                firstEntered.countDown();
                releaseFirst.await(HANG_GUARD_SECONDS, TimeUnit.SECONDS);
                return ALLOW_TEAM_5; // 강등 커밋 전에 읽은 오래된 값
            }
            return DENY_TEAM_5; // 강등 이후의 최신 값
        });
        final var executor = Executors.newFixedThreadPool(2);
        try {
            final var slow = executor.submit(() -> policy.canWrite(1L, "10"));
            assertThat(firstEntered.await(HANG_GUARD_SECONDS, TimeUnit.SECONDS)).isTrue();

            policy.onTeamMembershipChanged(new TeamMembershipChangedEvent(5L));
            final var fresh = executor.submit(() -> policy.canWrite(1L, "10"));
            releaseFirst.countDown();

            assertThat(fresh.get(HANG_GUARD_SECONDS, TimeUnit.SECONDS)).isFalse();
            assertThat(slow.get(HANG_GUARD_SECONDS, TimeUnit.SECONDS)).isFalse();
        } finally {
            executor.shutdownNow();
        }

        assertThat(policy.canWrite(1L, "10")).isFalse();
    }

    @Test
    @DisplayName("조회가 두 번 연속 팀 무효화와 겹치면 확신할 수 없으므로 거부한다")
    void lookupRacingTwiceWithInvalidation_denies() {
        when(resolver.resolve(1L, "10")).thenAnswer((invocation) -> {
            policy.invalidateTeam(5L);
            return ALLOW_TEAM_5;
        });

        assertThat(policy.canWrite(1L, "10")).isFalse();
        verify(resolver, times(2)).resolve(1L, "10");
    }

    @Test
    @DisplayName("캐시 상한 - 서로 다른 키가 많아도 항목 수가 상한을 넘지 않는다")
    void cacheSize_isBounded() {
        final var bounded = new CachedDiagramWriteAccessPolicy(resolver, TTL, 50, nanos::get);
        when(resolver.resolve(anyLong(), anyString())).thenReturn(ALLOW_TEAM_5);

        for (var userId = 0; userId < 500; userId++) {
            assertThat(bounded.canWrite(1L, String.valueOf(userId))).isTrue();
            assertThat(bounded.cacheSize()).isLessThanOrEqualTo(50);
        }
    }

    @Test
    @DisplayName("동시 상한 - 여러 스레드가 서로 다른 키를 넣어도 항목 수는 한 순간도 상한을 넘지 않는다")
    void cacheSize_isBoundedUnderConcurrency() throws Exception {
        final var bounded = new CachedDiagramWriteAccessPolicy(resolver, TTL, 50, nanos::get);
        when(resolver.resolve(anyLong(), anyString())).thenReturn(ALLOW_TEAM_5);
        final var threads = 8;
        final var violations = new CopyOnWriteArrayList<Integer>();
        final var start = new CountDownLatch(1);
        final var executor = Executors.newFixedThreadPool(threads);
        try {
            final var futures = new ArrayList<Future<?>>();
            for (var t = 0; t < threads; t++) {
                final var offset = t * 1000;
                futures.add(
                    executor.submit(() -> {
                        start.await();
                        for (var i = 0; i < 300; i++) {
                            bounded.canWrite(1L, String.valueOf(offset + i));
                            final var size = bounded.cacheSize();
                            if (size > 50) {
                                violations.add(size);
                            }
                        }
                        return null;
                    })
                );
            }
            start.countDown();
            for (final var future : futures) {
                future.get(HANG_GUARD_SECONDS, TimeUnit.SECONDS);
            }
        } finally {
            executor.shutdownNow();
        }

        assertThat(violations).isEmpty();
        assertThat(bounded.cacheSize()).isLessThanOrEqualTo(50);
    }

    @Test
    @DisplayName("상한 도달 시 가장 오래전에 조회한 항목부터 제거하고 최근 항목은 유지한다")
    void eviction_removesOldestFirst() {
        final var bounded = new CachedDiagramWriteAccessPolicy(resolver, TTL, 3, nanos::get);
        when(resolver.resolve(anyLong(), anyString())).thenReturn(ALLOW_TEAM_5);
        for (final var userId : new String[] { "a", "b", "c" }) {
            bounded.canWrite(1L, userId);
            advanceSeconds(1);
        }

        bounded.canWrite(1L, "d");
        for (final var userId : new String[] { "b", "c", "d" }) {
            bounded.canWrite(1L, userId);
        }
        bounded.canWrite(1L, "a");

        verify(resolver, times(1)).resolve(1L, "b");
        verify(resolver, times(1)).resolve(1L, "c");
        verify(resolver, times(1)).resolve(1L, "d");
        verify(resolver, times(2)).resolve(1L, "a");
    }

    @Test
    @DisplayName("유휴 정리 - purgeExpiredEntries가 만료된 항목을 비운다")
    void purgeExpiredEntries_removesExpired() {
        when(resolver.resolve(anyLong(), anyString())).thenReturn(ALLOW_TEAM_5);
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
    @DisplayName("정책은 어떤 런타임 실패에서도 허용을 반환하지 않는다")
    void anyRuntimeFailure_neverAllows() {
        final var failures = new RuntimeException[] {
            new IllegalStateException("x"),
            new NullPointerException("x"),
            new org.springframework.dao.DataAccessResourceFailureException("x"),
        };
        var userId = 100;
        for (final var failure : failures) {
            final var id = String.valueOf(userId++);
            when(resolver.resolve(1L, id)).thenThrow(failure);
            assertThat(policy.canWrite(1L, id)).isFalse();
        }
    }

    @Test
    @DisplayName("조회기가 null을 돌려줘도 허용하지 않는다")
    void nullVerdict_isDenied() {
        when(resolver.resolve(1L, "10")).thenReturn(null);

        assertThat(policy.canWrite(1L, "10")).isFalse();
    }
}
