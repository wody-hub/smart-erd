package com.smarterd.domain.diagram.websocket.session;

/**
 * 다이어그램 WebSocket 세션 사용자가 문서를 변경할 수 있는지 판단하는 정책.
 *
 * <p>REST 변경 API와 같은 기준(ADMIN/MEMBER 허용, VIEWER 및 비구성원 거부)을 따른다.</p>
 */
public interface DiagramWriteAccessPolicy {
    /**
     * 사용자가 다이어그램 문서를 변경할 수 있는지 확인한다.
     *
     * @param diagramId 다이어그램 ID
     * @param userId 세션에 바인딩된 인증 userId
     * @return 쓰기 가능하면 {@code true}. 판단할 수 없으면 fail-closed로 {@code false}
     */
    boolean canWrite(Long diagramId, String userId);
}
