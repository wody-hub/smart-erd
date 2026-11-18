package com.smarterd.domain.team.event;

/**
 * 팀 구성원 또는 역할이 바뀌었음을 알리는 도메인 이벤트.
 *
 * <p>멤버 추가·제거, 역할 변경, 팀 삭제 후에 트랜잭션 안에서 발행된다. 구독자는 권한 캐시처럼
 * 멤버십에 의존하는 상태를 무효화한다. 이벤트는 같은 JVM 안에서만 전달되며 구독 측이 커밋 이후
 * ({@code AFTER_COMMIT})에 처리해야 롤백된 변경으로 무효화되지 않는다.</p>
 *
 * @param teamId 변경이 일어난 팀 ID
 */
public record TeamMembershipChangedEvent(Long teamId) {}
