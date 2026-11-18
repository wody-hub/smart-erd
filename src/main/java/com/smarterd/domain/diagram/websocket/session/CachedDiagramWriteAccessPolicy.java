package com.smarterd.domain.diagram.websocket.session;

import com.smarterd.domain.team.event.TeamMembershipChangedEvent;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.LongSupplier;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

/**
 * 짧은 TTL 캐시와 팀 단위 무효화를 갖춘 {@link DiagramWriteAccessPolicy} 구현.
 *
 * <p><b>불변식: VIEWER(및 비구성원)에게는 "쓰기 허용"을 새로 내주지 않는다.</b> "허용"은 DB 조회가 성공해
 * 편집 가능 역할임을 확인했고, 그 결과가 반환 시점에도 신선할 때만 반환한다. 조회 실패, 시간 초과,
 * 재시도 소진 같은 불확실한 경우는 모두 거부(fail-closed)이며 예외를 삼키고 허용하는 경로는 없다.</p>
 *
 * <p><b>철회 시점의 정확한 의미 (엄격한 상한이 아니다).</b></p>
 * <ul>
 *   <li>{@value #TTL_SECONDS}초는 <b>캐시 TTL</b>이다. 이벤트가 닿지 않는 변경(다른 인스턴스, DB 직접 수정)은
 *       최대 이 시간(과 진행 중이던 조회가 끝나는 시간) 뒤에 반영된다. 허용 결과의 나이는 조회 <b>시작</b> 시점부터
 *       계산하며, 반환 직전에도 TTL을 넘었는지 확인해 넘었으면 재조회한다(최대 2회, 그래도 넘으면 거부).</li>
 *   <li>같은 JVM에서는 {@code TeamService}가 멤버 추가·제거·실제 역할 변경·팀 삭제를 커밋하면
 *       {@link TeamMembershipChangedEvent}로 해당 <b>팀</b>의 캐시만 폐기한다. 폐기 이후 시작한 검사는 새 값을
 *       본다.</li>
 *   <li><b>그럼에도 진행 중이던 메시지는 여러 건 허용될 수 있다.</b> 반환 직전 검사를 통과한 뒤 도착한 폐기는
 *       그 메시지를 되돌리지 못하고, 다중 세션·다중 스레드에서는 같은 순간에 여러 건이 이미 통과해 있을 수 있다.
 *       "철회 순간 쓰기 0건"은 보장하지 않으며, 보장하는 것은 "폐기 이후 시작한 검사는 거부"까지다.</li>
 *   <li>조회 자체의 소요 시간은 DB 연결 풀·쿼리 시간 제한에 의존한다(이 클래스는 조회를 중단시키지 못한다).
 *       같은 키를 기다리는 다른 요청은 최대 TTL까지만 기다리고 거부한다.</li>
 * </ul>
 *
 * <p><b>비용.</b> 조회는 다이어그램·프로젝트·팀·멤버십을 조인한 <b>단일 SELECT</b>다.
 * 같은 키는 TTL당 1회만 조회하며(진행 중 조회에 합류), 조회는 맵 잠금 밖에서 수행한다.</p>
 *
 * <p><b>실패 처리.</b> 실패는 <b>실패가 끝난 시점부터</b> {@value #FAILURE_RETRY_SECONDS}초 동안 "거부"로 캐시한다.
 * 팀 폐기로 지워지지 않는다(거부는 안전하다). 실패 로그는 {@value #FAILURE_LOG_INTERVAL_SECONDS}초에 1회로 제한한다.</p>
 *
 * <p><b>메모리 상한.</b> 항목 수는 {@value #MAX_ENTRIES}개를 넘지 않는다. 삽입은 하나의 잠금 안에서 크기를 확인하고,
 * 가득 차면 만료 항목을 먼저 제거하며 그래도 가득 차면 가장 오래전에 조회한 항목을 제거한다(방금 갱신된 항목은
 * 마지막까지 남는다). 유휴 시에는 {@link #purgeExpiredEntries()}가 주기적으로 비운다.</p>
 *
 * <p><b>한계.</b> 쓰기 권한만 재검증한다. 팀에서 제거되었거나 세션이 만료된 사용자도 소켓이 열려 있는 동안은
 * 문서 변경 broadcast를 계속 받는다(읽기 철회는 별도 제품 결정 대기 중인 기존 결함이다).</p>
 */
@Component
@Slf4j
public class CachedDiagramWriteAccessPolicy implements DiagramWriteAccessPolicy {

    /** 역할 캐시 TTL(초). 엄격한 철회 완료 상한이 아니다. */
    static final long TTL_SECONDS = 10;

    /** 조회 실패("거부")를 캐시하는 시간(초). */
    static final long FAILURE_RETRY_SECONDS = 2;

    /** 조회 실패 로그 최소 간격(초). */
    static final long FAILURE_LOG_INTERVAL_SECONDS = 30;

    /** 캐시 항목 수 상한. */
    static final int MAX_ENTRIES = 4096;

    /** 한 번의 쓰기 검사에서 신선한 결과를 얻기 위한 최대 조회 시도 횟수. */
    private static final int MAX_ATTEMPTS = 2;

    /** 실패 로그를 아직 남긴 적 없음을 나타내는 표식. */
    private static final long NEVER_LOGGED = Long.MIN_VALUE;

    private final DiagramWriteAccessResolver resolver;
    private final long ttlNanos;
    private final long failureRetryNanos;
    private final long failureLogIntervalNanos;
    private final int maxEntries;
    private final LongSupplier nanoClock;
    private final Map<CacheKey, CacheEntry> cache = new ConcurrentHashMap<>();
    private final Map<CacheKey, CompletableFuture<CacheEntry>> inFlight = new ConcurrentHashMap<>();
    private final Object cacheWriteLock = new Object();
    private final AtomicLong invalidationSeq = new AtomicLong();
    private final AtomicLong allInvalidatedSeq = new AtomicLong();
    private final Map<Long, Invalidation> teamInvalidations = new ConcurrentHashMap<>();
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
        for (var attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
            final var entry = lookup(key);
            if (entry.lookupFailed()) {
                return false;
            }
            // 반환 직전 재확인: 조회가 오래 걸렸거나 그 사이 팀 폐기가 있었다면 결과를 신뢰하지 않는다.
            if (isFresh(entry, nanoClock.getAsLong())) {
                return entry.writable();
            }
        }
        // 조회가 연속으로 낡았다(느린 조회 또는 멤버십 변경과 겹침). 확신할 수 없으므로 거부한다.
        return false;
    }

    /**
     * 한 팀과 관련된 캐시 판단을 폐기한다. 다음 쓰기 시도에서 DB를 다시 조회한다.
     *
     * <p>폐기 시각(순번)만 기록하므로 진행 중인 조회를 기다리며 막히지 않는다. 폐기 전에 시작한 조회의 결과는
     * 같은 팀의 항목으로 저장되더라도 유효하지 않게 취급된다. 다른 팀의 항목에는 영향이 없다.</p>
     *
     * @param teamId 멤버십이 바뀐 팀 ID
     */
    public void invalidateTeam(Long teamId) {
        final var seq = invalidationSeq.incrementAndGet();
        final var invalidation = new Invalidation(seq, nanoClock.getAsLong());
        teamInvalidations.merge(teamId, invalidation, (old, fresh) -> fresh.seq() > old.seq() ? fresh : old);
    }

    /**
     * 모든 팀의 캐시 판단을 폐기한다. 팀을 특정할 수 없는 경우의 안전망이다.
     */
    public void invalidateAll() {
        allInvalidatedSeq.accumulateAndGet(invalidationSeq.incrementAndGet(), Math::max);
    }

    /**
     * 팀 멤버십 변경이 커밋된 직후 해당 팀의 권한 캐시를 무효화한다.
     *
     * <p>트랜잭션 밖에서 발행된 이벤트도 처리한다. 롤백된 트랜잭션의 이벤트는 처리되지 않는다.</p>
     *
     * @param event 멤버십 변경 이벤트
     */
    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void onTeamMembershipChanged(TeamMembershipChangedEvent event) {
        if (event.teamId() == null) {
            invalidateAll();
        } else {
            invalidateTeam(event.teamId());
        }
        log.debug("팀 멤버십 변경으로 WebSocket 쓰기 권한 캐시 무효화 (teamId={})", event.teamId());
    }

    /**
     * 만료된 항목과 더 이상 영향이 없는 폐기 기록을 정리한다. 유휴 시에도 메모리를 비우기 위해 주기 실행된다.
     */
    @Scheduled(fixedDelay = 60_000L)
    public void purgeExpiredEntries() {
        final var now = nanoClock.getAsLong();
        cache.values().removeIf((entry) -> !isFresh(entry, now));
        // TTL보다 오래된 폐기 기록은 그 이전에 시작한 모든 조회가 이미 나이로 만료되어 더는 필요 없다.
        teamInvalidations.values().removeIf((invalidation) -> now - invalidation.atNanos() >= ttlNanos);
    }

    /**
     * 현재 캐시 항목 수를 반환한다.
     *
     * @return 항목 수
     */
    int cacheSize() {
        return cache.size();
    }

    private boolean isFresh(CacheEntry entry, long now) {
        if (entry.lookupFailed()) {
            return now - entry.baseNanos() < failureRetryNanos;
        }
        if (now - entry.baseNanos() >= ttlNanos) {
            return false;
        }
        if (allInvalidatedSeq.get() > entry.startSeq()) {
            return false;
        }
        if (entry.teamId() != null) {
            final var invalidation = teamInvalidations.get(entry.teamId());
            return invalidation == null || invalidation.seq() <= entry.startSeq();
        }
        return true;
    }

    private CacheEntry lookup(CacheKey key) {
        final var cached = cache.get(key);
        if (cached != null && isFresh(cached, nanoClock.getAsLong())) {
            return cached;
        }
        final var mine = new CompletableFuture<CacheEntry>();
        final var existing = inFlight.putIfAbsent(key, mine);
        if (existing != null) {
            return awaitLeader(existing);
        }
        try {
            final var recheck = cache.get(key);
            final var reusable = recheck != null && isFresh(recheck, nanoClock.getAsLong());
            final var entry = reusable ? recheck : load(key);
            if (!reusable) {
                store(key, entry);
            }
            // 새 합류자가 이미 끝난 결과에 붙지 않도록 먼저 제거한 뒤 완료한다.
            inFlight.remove(key, mine);
            mine.complete(entry);
            return entry;
        } catch (RuntimeException | Error e) {
            inFlight.remove(key, mine);
            mine.completeExceptionally(e);
            throw e;
        }
    }

    private CacheEntry awaitLeader(CompletableFuture<CacheEntry> leader) {
        try {
            return leader.get(ttlNanos, TimeUnit.NANOSECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return CacheEntry.unavailable();
        } catch (ExecutionException | TimeoutException e) {
            return CacheEntry.unavailable();
        }
    }

    /**
     * DB에서 역할을 조회한다. 어떤 RuntimeException도 밖으로 내보내지 않고 거부 항목으로 바꾼다.
     *
     * <p>시계를 먼저, 폐기 순번을 나중에 읽는다. 이 순서 덕분에 순번이 더 큰 폐기는 항상 조회 시작 시각 이후에
     * 일어난 것이며 {@link #purgeExpiredEntries()}의 폐기 기록 정리가 안전하다.</p>
     */
    private CacheEntry load(CacheKey key) {
        final var startNanos = nanoClock.getAsLong();
        final var startSeq = invalidationSeq.get();
        try {
            final var verdict = resolver.resolve(key.diagramId(), key.userId());
            return new CacheEntry(verdict.writable(), false, verdict.teamId(), startSeq, startNanos);
        } catch (RuntimeException e) {
            final var completedNanos = nanoClock.getAsLong();
            logLookupFailure(key, completedNanos, e);
            // 실패 캐시의 만료 기준은 조회 시작이 아니라 실패 완료 시점이다.
            return new CacheEntry(false, true, null, startSeq, completedNanos);
        }
    }

    /**
     * 상한을 지키며 항목을 저장한다. 크기 확인과 삽입이 같은 잠금 안에서 일어나므로 상한을 넘지 않는다.
     */
    private void store(CacheKey key, CacheEntry entry) {
        synchronized (cacheWriteLock) {
            if (!cache.containsKey(key) && cache.size() >= maxEntries) {
                makeRoom(nanoClock.getAsLong());
            }
            cache.put(key, entry);
        }
    }

    private void makeRoom(long now) {
        cache.values().removeIf((existing) -> !isFresh(existing, now));
        while (cache.size() >= maxEntries) {
            cache
                .entrySet()
                .stream()
                .min((a, b) -> Long.compare(a.getValue().baseNanos(), b.getValue().baseNanos()))
                .ifPresentOrElse((oldest) -> cache.remove(oldest.getKey()), cache::clear);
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

    private record CacheKey(Long diagramId, String userId) {}

    /**
     * 캐시 항목.
     *
     * @param writable 조회 결과(실패 항목은 항상 {@code false})
     * @param lookupFailed 조회 실패로 만든 거부 항목 여부
     * @param teamId 다이어그램이 속한 팀 ID (실패/미존재 시 {@code null})
     * @param startSeq 조회 시작 시점의 폐기 순번
     * @param baseNanos 만료 기준 시각: 성공은 조회 시작, 실패는 실패 완료 시점
     */
    private record CacheEntry(boolean writable, boolean lookupFailed, Long teamId, long startSeq, long baseNanos) {
        static CacheEntry unavailable() {
            return new CacheEntry(false, true, null, 0L, 0L);
        }
    }

    private record Invalidation(long seq, long atNanos) {}
}
