package com.smarterd.domain.diagram.websocket.session;

import com.smarterd.domain.team.event.TeamMembershipChangedEvent;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.LongSupplier;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

/**
 * 짧은 TTL 캐시와 멤버십 변경 시 즉시 무효화를 갖춘 {@link DiagramWriteAccessPolicy} 구현.
 *
 * <p><b>불변식: VIEWER(및 비구성원)는 절대 쓰기 허용을 받지 않는다.</b> 이 클래스는 "허용"을 DB 조회가
 * 성공해 편집 가능 역할임을 확인했을 때만 반환한다. 조회 실패, 재시도 소진 같은 모든 불확실한 경우는
 * 거부(fail-closed)이며, 예외를 삼키고 허용을 반환하는 경로(과거의 "직전 허용값 유지" 유예 포함)는 없다.</p>
 *
 * <p><b>재검증과 철회 시점.</b></p>
 * <ul>
 *   <li>역할은 (diagramId, userId) 단위로 첫 쓰기 시도 시 조회해 {@value #TTL_SECONDS}초 캐시한다.
 *       세션 attributes에는 저장하지 않는다(세션 메타데이터 타입이 {@code collaboration/**} 코어 소유).</li>
 *   <li>{@code TeamService}가 멤버 추가·제거·역할 변경·팀 삭제를 커밋하면 {@link TeamMembershipChangedEvent}가
 *       발행되고, 이 클래스가 커밋 직후 캐시 전체를 무효화한다. 같은 JVM 안에서는 강등·탈퇴 직후의 다음 쓰기
 *       시도부터 거부된다.</li>
 *   <li><b>잔여 창:</b> 이벤트가 닿지 않는 변경(다른 인스턴스에서의 변경, DB 직접 수정)은 최대
 *       {@value #TTL_SECONDS}초 뒤에야 반영된다. 무효화 시점에 이미 진행 중이던 메시지 1건은 변경과 동시에
 *       처리된 것으로 간주되어 허용될 수 있다.</li>
 * </ul>
 *
 * <p><b>동시성.</b> 같은 키의 조회는 {@link ConcurrentHashMap#compute}로 직렬화되어 TTL당 1회만 DB를 조회한다.
 * 조회는 시작 시점의 무효화 세대(epoch)를 기록하고, 세대가 바뀐 결과는 캐시에서 유효하지 않으므로
 * 늦게 끝난 오래된 "허용"이 최신 "거부"를 덮을 수 없다. 조회 중 세대가 바뀌면 1회 재조회하고, 그래도
 * 바뀌면 거부한다. 단, {@code compute} 동안 같은 해시 버킷의 다른 키가 잠시 대기할 수 있다(조회는 단건 SELECT).</p>
 *
 * <p><b>실패 처리.</b> 조회 실패는 {@value #FAILURE_RETRY_SECONDS}초 동안 "거부"로 캐시해 매 메시지마다 DB 재조회와
 * 스택 로그가 반복되지 않게 한다. 실패 로그는 {@value #FAILURE_LOG_INTERVAL_SECONDS}초에 1회로 제한한다.</p>
 *
 * <p><b>메모리 상한.</b> 항목 수는 {@value #MAX_ENTRIES}개를 넘지 않도록 접근 시 만료 항목을 정리하고, 그래도 넘으면
 * 임의 항목을 제거한다(제거된 항목은 다음 시도에서 다시 조회). 유휴 시에도 {@link #purgeExpiredEntries()}가
 * 주기적으로 만료 항목을 비운다.</p>
 *
 * <p><b>한계.</b> 쓰기 권한만 재검증한다. 팀에서 제거된 사용자의 읽기 메시지와 broadcast 수신은 별도 결함으로
 * 세션 만료까지 이어진다.</p>
 */
@Component
@Slf4j
public class CachedDiagramWriteAccessPolicy implements DiagramWriteAccessPolicy {

    /** 역할 캐시 TTL(초). */
    static final long TTL_SECONDS = 10;

    /** 조회 실패("거부")를 캐시하는 시간(초). 이 간격마다 한 번만 재조회한다. */
    static final long FAILURE_RETRY_SECONDS = 2;

    /** 조회 실패 로그 최소 간격(초). */
    static final long FAILURE_LOG_INTERVAL_SECONDS = 30;

    /** 캐시 항목 수 상한. */
    static final int MAX_ENTRIES = 4096;

    /** 실패 로그를 아직 남긴 적 없음을 나타내는 표식. */
    private static final long NEVER_LOGGED = Long.MIN_VALUE;

    private final DiagramWriteAccessResolver resolver;
    private final long ttlNanos;
    private final long failureRetryNanos;
    private final long failureLogIntervalNanos;
    private final int maxEntries;
    private final LongSupplier nanoClock;
    private final Map<CacheKey, CacheEntry> cache = new ConcurrentHashMap<>();
    private final AtomicLong epoch = new AtomicLong();
    private final AtomicLong lastFailureLogNanos = new AtomicLong(NEVER_LOGGED);
    private final AtomicLong suppressedFailureLogs = new AtomicLong();

    /**
     * 운영용 생성자.
     *
     * @param resolver DB 역할 조회기
     */
    @Autowired
    public CachedDiagramWriteAccessPolicy(DiagramWriteAccessResolver resolver) {
        this(resolver, Duration.ofSeconds(TTL_SECONDS), MAX_ENTRIES, System::nanoTime);
    }

    /**
     * 테스트에서 TTL, 상한, 시계를 주입하기 위한 생성자.
     *
     * @param resolver DB 역할 조회기
     * @param ttl 캐시 TTL
     * @param maxEntries 캐시 항목 수 상한
     * @param nanoClock 단조 증가 나노초 시계
     */
    CachedDiagramWriteAccessPolicy(
        DiagramWriteAccessResolver resolver,
        Duration ttl,
        int maxEntries,
        LongSupplier nanoClock
    ) {
        this.resolver = resolver;
        this.ttlNanos = ttl.toNanos();
        this.failureRetryNanos = Math.min(Duration.ofSeconds(FAILURE_RETRY_SECONDS).toNanos(), ttl.toNanos());
        this.failureLogIntervalNanos = Duration.ofSeconds(FAILURE_LOG_INTERVAL_SECONDS).toNanos();
        this.maxEntries = maxEntries;
        this.nanoClock = nanoClock;
    }

    /**
     * {@inheritDoc}
     *
     * @param diagramId 다이어그램 ID
     * @param userId 세션에 바인딩된 인증 userId
     */
    @Override
    public boolean canWrite(Long diagramId, String userId) {
        final var key = new CacheKey(diagramId, userId);
        for (var attempt = 0; attempt < 2; attempt++) {
            final var entry = lookup(key);
            if (entry.epoch() == epoch.get()) {
                evictIfOversized();
                return entry.writable();
            }
        }
        // 조회가 두 번 연속 멤버십 변경과 겹쳤다. 확신할 수 없으므로 거부한다.
        return false;
    }

    /**
     * 캐시된 모든 권한 판단을 폐기한다. 다음 쓰기 시도에서 DB를 다시 조회한다.
     *
     * <p>세대(epoch)만 올리므로 진행 중인 조회를 기다리며 막히지 않는다. 이전 세대의 항목(진행 중이던 조회의
     * 결과 포함)은 유효하지 않은 것으로 취급되고, 이후 정리에서 제거된다.</p>
     */
    public void invalidateAll() {
        epoch.incrementAndGet();
    }

    /**
     * 팀 멤버십 변경이 커밋된 직후 권한 캐시를 무효화한다.
     *
     * <p>캐시 키에 팀이 없으므로 범위를 좁히지 않고 전체를 폐기한다. 멤버십 변경은 드물고, 비용은
     * 활성 사용자당 단건 SELECT 1회다. 트랜잭션 밖에서 발행된 이벤트도 처리한다.</p>
     *
     * @param event 멤버십 변경 이벤트
     */
    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void onTeamMembershipChanged(TeamMembershipChangedEvent event) {
        invalidateAll();
        log.debug("팀 멤버십 변경으로 WebSocket 쓰기 권한 캐시 무효화 (teamId={})", event.teamId());
    }

    /**
     * 만료되었거나 무효화 세대가 지난 항목을 정리한다. 유휴 시에도 메모리를 비우기 위해 주기 실행된다.
     */
    @Scheduled(fixedDelay = 60_000L)
    public void purgeExpiredEntries() {
        final var now = nanoClock.getAsLong();
        final var currentEpoch = epoch.get();
        cache.values().removeIf((entry) -> !entry.isFresh(now, currentEpoch, ttlNanos, failureRetryNanos));
    }

    /**
     * 현재 캐시 항목 수를 반환한다.
     *
     * @return 항목 수
     */
    int cacheSize() {
        return cache.size();
    }

    private CacheEntry lookup(CacheKey key) {
        final var cached = cache.get(key);
        if (cached != null && cached.isFresh(nanoClock.getAsLong(), epoch.get(), ttlNanos, failureRetryNanos)) {
            return cached;
        }
        return cache.compute(key, (cacheKey, current) -> {
            final var now = nanoClock.getAsLong();
            final var startEpoch = epoch.get();
            if (current != null && current.isFresh(now, startEpoch, ttlNanos, failureRetryNanos)) {
                return current;
            }
            return load(cacheKey, now, startEpoch);
        });
    }

    /**
     * DB에서 역할을 조회한다. 어떤 예외도 밖으로 내보내지 않고 거부 항목으로 바꾼다.
     */
    private CacheEntry load(CacheKey key, long now, long startEpoch) {
        try {
            return new CacheEntry(resolver.canEdit(key.diagramId(), key.userId()), false, startEpoch, now);
        } catch (RuntimeException e) {
            logLookupFailure(key, now, e);
            return new CacheEntry(false, true, startEpoch, now);
        }
    }

    private void logLookupFailure(CacheKey key, long now, RuntimeException e) {
        final var last = lastFailureLogNanos.get();
        if (
            (last == NEVER_LOGGED || now - last >= failureLogIntervalNanos) &&
            lastFailureLogNanos.compareAndSet(last, now)
        ) {
            log.warn(
                "다이어그램 쓰기 권한 조회 실패, 쓰기를 거부한다 (diagramId={}, userId={}, 그 사이 억제된 로그 {}건)",
                key.diagramId(),
                key.userId(),
                suppressedFailureLogs.getAndSet(0),
                e
            );
            return;
        }
        suppressedFailureLogs.incrementAndGet();
    }

    private void evictIfOversized() {
        if (cache.size() <= maxEntries) {
            return;
        }
        purgeExpiredEntries();
        for (final var key : cache.keySet()) {
            if (cache.size() <= maxEntries) {
                return;
            }
            cache.remove(key);
        }
    }

    private record CacheKey(Long diagramId, String userId) {}

    private record CacheEntry(boolean writable, boolean lookupFailed, long epoch, long loadedAtNanos) {
        boolean isFresh(long now, long currentEpoch, long ttlNanos, long failureRetryNanos) {
            final var lifetime = lookupFailed ? failureRetryNanos : ttlNanos;
            return epoch == currentEpoch && now - loadedAtNanos < lifetime;
        }
    }
}
