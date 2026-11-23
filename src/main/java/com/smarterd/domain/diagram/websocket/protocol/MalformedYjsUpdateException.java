package com.smarterd.domain.diagram.websocket.protocol;

/**
 * Yjs update v1 바이트를 끝까지 해석할 수 없을 때 던진다.
 *
 * <p>잘린 입력, 알 수 없는 content 타입, 남는 바이트 등 어떤 사유든 호출자는 해당 update를
 * "해석 불가"로만 다루고 내용을 추측하지 않는다.</p>
 */
public class MalformedYjsUpdateException extends RuntimeException {

    /**
     * @param message 사유
     */
    public MalformedYjsUpdateException(String message) {
        super(message);
    }
}
