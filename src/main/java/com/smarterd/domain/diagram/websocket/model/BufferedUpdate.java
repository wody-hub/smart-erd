package com.smarterd.domain.diagram.websocket.model;

import java.util.Arrays;
import java.util.Objects;

/**
 * room 버퍼 항목: Yjs update 바이트와 "이미 DB에 영속됨" 표시.
 *
 * <p>REST 전체 저장 콜백이 넣는 전체 상태는 이미 DB에 있으므로 {@code persisted=true}로 표시한다. 버퍼 상한은
 * {@code persisted=false}(아직 flush되지 않은 편집) 바이트만 합산하므로, 영속 완료 전체 상태가 여러 개 쌓여도
 * 다음 정상 편집이 거부되지 않는다. drain·restore는 항목을 표시째 옮긴다(리뷰 25).</p>
 *
 * @param bytes Yjs update 바이트
 * @param persisted 이미 DB에 영속된 항목이면 true
 */
public record BufferedUpdate(byte[] bytes, boolean persisted) {
    /**
     * 아직 flush되지 않은 편집 항목을 만든다.
     *
     * @param bytes Yjs update 바이트
     * @return 항목
     */
    public static BufferedUpdate unflushed(byte[] bytes) {
        return new BufferedUpdate(bytes, false);
    }

    /**
     * 이미 영속된 항목을 만든다.
     *
     * @param bytes Yjs update 바이트
     * @return 항목
     */
    public static BufferedUpdate persisted(byte[] bytes) {
        return new BufferedUpdate(bytes, true);
    }

    @Override
    public boolean equals(Object o) {
        return o instanceof BufferedUpdate other && persisted == other.persisted && Arrays.equals(bytes, other.bytes);
    }

    @Override
    public int hashCode() {
        return Objects.hash(persisted, Arrays.hashCode(bytes));
    }

    @Override
    public String toString() {
        return "BufferedUpdate[bytes=" + bytes.length + "B, persisted=" + persisted + "]";
    }
}
