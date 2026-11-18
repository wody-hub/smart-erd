package com.smarterd.domain.diagram.websocket.session;

import org.springframework.lang.Nullable;

/**
 * 다이어그램 쓰기 권한 조회 결과.
 *
 * @param writable 편집 가능 역할(ADMIN/MEMBER)이면 {@code true}
 * @param teamId 다이어그램이 속한 팀 ID. 다이어그램이 없으면 {@code null} (팀 단위 캐시 무효화에 사용)
 */
public record WriteAccessVerdict(boolean writable, @Nullable Long teamId) {
    /** 다이어그램이 없거나 삭제되어 판단 대상이 없는 경우의 거부 결과. */
    public static final WriteAccessVerdict DENIED_UNKNOWN_DIAGRAM = new WriteAccessVerdict(false, null);
}
