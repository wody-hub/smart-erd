package com.smarterd.domain.diagram.websocket.model;

import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateFormat;
import java.util.List;

/**
 * room 버퍼에서 drain한 항목 묶음. 영속 표시를 그대로 가지고 있어 flush·압축 실패 시 표시째 복원할 수 있다.
 *
 * @param items drain 순서의 항목 (불변)
 */
public record DrainedUpdates(List<BufferedUpdate> items) {
    /** 빈 묶음 */
    public static final DrainedUpdates EMPTY = new DrainedUpdates(List.of());

    /**
     * 항목 목록을 불변으로 복사한다.
     *
     * @param items 항목
     */
    public DrainedUpdates {
        items = List.copyOf(items);
    }

    /**
     * 영속 표시 없는 병합 바이트(YLPF)에서 묶음을 만든다 (모두 미flush 편집으로 취급).
     *
     * @param mergedUpdates YLPF 바이트 (null·빈 배열이면 빈 묶음)
     * @return 묶음
     */
    public static DrainedUpdates ofMerged(byte[] mergedUpdates) {
        if (mergedUpdates == null || mergedUpdates.length == 0) {
            return EMPTY;
        }
        return new DrainedUpdates(
            YjsUpdateFormat.decode(mergedUpdates).stream().map(BufferedUpdate::unflushed).toList()
        );
    }

    /**
     * 항목이 없는지 확인한다.
     *
     * @return 없으면 true
     */
    public boolean isEmpty() {
        return items.isEmpty();
    }

    /**
     * 모든 항목을 YLPF 바이트로 병합한다 (영속 항목 포함 — 재적용은 멱등).
     *
     * @return YLPF 바이트. 항목이 없으면 빈 배열
     */
    public byte[] merged() {
        if (items.isEmpty()) {
            return new byte[0];
        }
        return YjsUpdateFormat.encode(items.stream().map(BufferedUpdate::bytes).toList());
    }
}
