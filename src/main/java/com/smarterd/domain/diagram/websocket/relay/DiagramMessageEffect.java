package com.smarterd.domain.diagram.websocket.relay;

/**
 * WebSocket 메시지가 공유 문서(Y.Doc/영속 snapshot)에 미치는 효과 분류.
 *
 * <p>권한은 메시지 이름이 아니라 <b>문서 변경 효과</b>를 기준으로 판단한다.
 * 예를 들어 {@code SYNC_STEP2}는 "동기화 응답"이라는 이름이지만 수신한 peer가 {@code Y.applyUpdate}로
 * 문서에 적용하므로 {@code YJS_UPDATE}와 같은 쓰기 효과를 가진다.</p>
 */
public enum DiagramMessageEffect {
    /**
     * 수신 측 문서 또는 서버 영속 상태를 바꿀 수 있는 메시지. 쓰기 권한(ADMIN/MEMBER)이 필요하다.
     */
    DOCUMENT_MUTATION,

    /**
     * 문서를 바꾸지 않는 메시지(상태 벡터 요청, snapshot/presence 요청, 휘발성 awareness).
     * 팀 구성원이면 VIEWER도 허용한다.
     */
    READ_ONLY,

    /**
     * 서버가 클라이언트로만 보내는 메시지. 클라이언트가 보내도 처리 핸들러가 없어 무시된다.
     */
    SERVER_TO_CLIENT,
}
