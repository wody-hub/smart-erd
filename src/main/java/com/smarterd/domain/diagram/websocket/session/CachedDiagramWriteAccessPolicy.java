package com.smarterd.domain.diagram.websocket.session;

import java.time.Duration;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.LongSupplier;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

/**
 * 짧은 TTL 캐시를 둔 {@link DiagramWriteAccessPolicy} 구현.
 *
 * <p><b>재검증 방식.</b> 역할은 첫 쓰기 시도 시점에 DB에서 조회하고 (diagramId, userId) 단위로
 * {@value #TTL_SECONDS}초 동안 캐시한다. TTL이 지나면 다음 쓰기 시도에서 다시 조회하므로
 * 역할 강등(MEMBER → VIEWER)이나 팀 탈퇴 후 기존 연결의 쓰기 권한은 최대 TTL 뒤에 사라진다.
 * 세션 attributes에는 역할을 저장하지 않는다. 세션 메타데이터 타입이 공통 협업 코어
 * ({@code collaboration/**})에 있고, 저장된 역할은 연결이 살아 있는 동안 영구히 낡기 때문이다.</p>
 *
 * <p><b>DB 보호.</b> 같은 (diagramId, userId)는 TTL당 최대 1회 조회한다. 편집 메시지 폭주와 무관하다.</p>
 *
 * <p><b>조회 실패.</b> 실패는 캐시하지 않는다. 직전에 쓰기 가능으로 확인된 항목이
 * {@value #MAX_STALE_SECONDS}초 이내이면 그 값을 임시로 허용해 일시적 DB 장애가 정상 편집자의 편집을 끊지 않게 하고,
 * 그렇지 않으면 fail-closed로 거부한다.</p>
 *
 * <p><b>한계.</b> 쓰기 권한만 재검증한다. 팀에서 제거된 사용자의 읽기 전용 메시지(상태 벡터 요청,
 * snapshot 요청, awareness 등)와 서버 → 클라이언트 broadcast 수신은 세션 만료
 * (webSocketProperties.sessionMaxDuration)까지 계속된다.</p>
 */
@Component
@Slf4j
public class CachedDiagramWriteAccessPolicy implements DiagramWriteAccessPolicy {

    /** 역할 캐시 TTL(초). */
    static final long TTL_SECONDS = 10;

    /** 조회 실패 시 직전 쓰기 허용 값을 임시로 신뢰하는 최대 시간(초). */
    static final long MAX_STALE_SECONDS = 60;

    /** 만료 항목 정리를 시작하는 캐시 크기. */
    private static final int PURGE_THRESHOLD = 4096;

    private final DiagramWriteAccessResolver resolver;
    private final long ttlNanos;
    private final long maxStaleNanos;
    private final LongSupplier nanoClock;
    private final Map<CacheKey, CacheEntry> cache = new ConcurrentHashMap<>();

    /**
     * 운영용 생성자.
     *
     * @param resolver DB 역할 조회기
     */
    @Autowired
    public CachedDiagramWriteAccessPolicy(DiagramWriteAccessResolver resolver) {
        this(resolver, Duration.ofSeconds(TTL_SECONDS), System::nanoTime);
    }

    /**
     * 테스트에서 TTL과 시계를 주입하기 위한 생성자.
     *
     * @param resolver DB 역할 조회기
     * @param ttl 캐시 TTL
     * @param nanoClock 단조 증가 나노초 시계
     */
    CachedDiagramWriteAccessPolicy(DiagramWriteAccessResolver resolver, Duration ttl, LongSupplier nanoClock) {
        this.resolver = resolver;
        this.ttlNanos = ttl.toNanos();
        this.maxStaleNanos = Math.max(ttl.toNanos(), Duration.ofSeconds(MAX_STALE_SECONDS).toNanos());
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
        final var now = nanoClock.getAsLong();
        final var cached = cache.get(key);
        if (cached != null && now - cached.loadedAtNanos() < ttlNanos) {
            return cached.writable();
        }
        try {
            final var writable = resolver.canEdit(diagramId, userId);
            cache.put(key, new CacheEntry(writable, now));
            purgeIfNeeded(now);
            return writable;
        } catch (RuntimeException e) {
            final var tolerated = cached != null && cached.writable() && now - cached.loadedAtNanos() < maxStaleNanos;
            log.warn(
                "다이어그램 쓰기 권한 조회 실패 (diagramId={}, userId={}), 직전 허용값 임시 사용={}",
                diagramId,
                userId,
                tolerated,
                e
            );
            return tolerated;
        }
    }

    private void purgeIfNeeded(long now) {
        if (cache.size() > PURGE_THRESHOLD) {
            cache.values().removeIf((entry) -> now - entry.loadedAtNanos() >= maxStaleNanos);
        }
    }

    private record CacheKey(Long diagramId, String userId) {}

    private record CacheEntry(boolean writable, long loadedAtNanos) {}
}
