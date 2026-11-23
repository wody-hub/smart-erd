package com.smarterd.domain.diagram.service;

import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateV1Reader;
import java.util.ArrayList;
import java.util.List;

/**
 * 클라이언트 전체 Y.Doc 상태로 persisted snapshot 프레임을 무손실로 줄인다.
 *
 * <p>전체 상태가 struct 구간과 삭제 구간을 모두 담는 프레임만 제거하고 전체 상태를 마지막에 붙인다.
 * 전체 상태가 덮지 못하는 프레임(클라이언트가 인코딩한 뒤 서버에 도착·flush된 다른 클라이언트의 update,
 * 뒤처진 클라이언트가 못 받은 update, 전체 상태에 없는 삭제)과 해석할 수 없는 프레임은 그대로 둔다.
 * 따라서 결과 크기는 "전체 상태 + 아직 덮이지 않은 잔여분"으로 수렴하고, 어떤 경우에도 기존 정보가 사라지지 않는다.</p>
 */
final class DiagramSnapshotFrameReducer {

    /**
     * 유틸리티 클래스 인스턴스화를 방지한다.
     */
    private DiagramSnapshotFrameReducer() {}

    /**
     * 축약 결과.
     *
     * @param frames 저장할 프레임 (보존 프레임 원래 순서 + 전체 상태)
     * @param superseded 전체 상태가 덮어 제거한 프레임 수
     * @param retained 전체 상태가 덮지 못해 보존한 프레임 수
     * @param unparsed 해석할 수 없어 보존한 프레임 수 (전체 상태 자체가 해석 불가면 기존 프레임 전부)
     */
    record Result(List<byte[]> frames, int superseded, int retained, int unparsed) {}

    /**
     * 기존 프레임을 전체 상태로 줄인다.
     *
     * @param existingFrames 기존 persisted 프레임 (도착 순)
     * @param fullStateUpdate 클라이언트 전체 상태 update
     * @return 축약 결과
     */
    static Result reduce(List<byte[]> existingFrames, byte[] fullStateUpdate) {
        final var fullState = YjsUpdateV1Reader.read(fullStateUpdate);
        final var kept = new ArrayList<byte[]>(existingFrames.size() + 1);
        if (fullState.isEmpty()) {
            kept.addAll(existingFrames);
            kept.add(fullStateUpdate);
            return new Result(List.copyOf(kept), 0, 0, existingFrames.size());
        }
        var superseded = 0;
        var retained = 0;
        var unparsed = 0;
        for (final var frame : existingFrames) {
            final var coverage = YjsUpdateV1Reader.read(frame);
            if (coverage.isEmpty()) {
                unparsed++;
                kept.add(frame);
            } else if (fullState.get().covers(coverage.get())) {
                superseded++;
            } else {
                retained++;
                kept.add(frame);
            }
        }
        kept.add(fullStateUpdate);
        return new Result(List.copyOf(kept), superseded, retained, unparsed);
    }
}
