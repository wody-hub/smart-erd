package com.smarterd.domain.diagram.service;

import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateV1Reader;
import com.smarterd.domain.diagram.websocket.room.DiagramRoomManager;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.function.Predicate;

/**
 * 클라이언트 전체 Y.Doc 상태로 persisted snapshot 프레임을 무손실로 줄인다.
 *
 * <p>전체 상태가 struct 구간과 삭제 구간을 모두 담는 프레임만 제거하고 전체 상태를 마지막에 붙인다.
 * 전체 상태가 덮지 못하는 프레임(클라이언트가 인코딩한 뒤 서버에 도착·flush된 다른 클라이언트의 update,
 * 뒤처진 클라이언트가 못 받은 update, 전체 상태에 없는 삭제)과 해석할 수 없는 프레임은 그대로 둔다.
 * 바이트가 같은 프레임은 하나만 남긴다(같은 update의 중복 적용은 멱등이므로 무손실). 따라서 결과 크기는
 * "전체 상태 + 아직 덮이지 않은 잔여분"으로 수렴하고, 어떤 경우에도 기존 정보가 사라지지 않는다.</p>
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
     * @param unparsed 해석할 수 없어 보존한 프레임 수
     * @param duplicates 바이트가 같아 제거한 프레임 수
     */
    record Result(List<byte[]> frames, int superseded, int retained, int unparsed, int duplicates) {}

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
        final var seen = new HashSet<ByteBuffer>();
        seen.add(ByteBuffer.wrap(fullStateUpdate));
        var superseded = 0;
        var retained = 0;
        var unparsed = 0;
        var duplicates = 0;
        for (final var frame : existingFrames) {
            if (!seen.add(ByteBuffer.wrap(frame))) {
                duplicates++;
                continue;
            }
            final var coverage = YjsUpdateV1Reader.read(frame);
            if (coverage.isEmpty()) {
                unparsed++;
                kept.add(frame);
            } else if (fullState.isPresent() && fullState.get().covers(coverage.get())) {
                superseded++;
            } else {
                retained++;
                kept.add(frame);
            }
        }
        kept.add(fullStateUpdate);
        return new Result(List.copyOf(kept), superseded, retained, unparsed, duplicates);
    }

    /**
     * 전체 상태가 덮는(또는 바이트가 같은) update를 판정하는 조건을 만든다.
     *
     * @param fullStateUpdate 클라이언트 전체 상태 update
     * @return 덮이면 true인 조건. 전체 상태를 해석할 수 없으면 같은 바이트만 true
     */
    static Predicate<byte[]> coveredBy(byte[] fullStateUpdate) {
        final var fullState = YjsUpdateV1Reader.read(fullStateUpdate);
        return (frame) ->
            Arrays.equals(frame, fullStateUpdate) ||
            (fullState.isPresent() && YjsUpdateV1Reader.read(frame).map(fullState.get()::covers).orElse(false));
    }

    /**
     * 영속된 전체 상태가 덮는 room 버퍼 update를 제거한다 (커밋 후, flush 락 아래에서 호출).
     *
     * <p>버퍼를 통째로 교체하면 전체 상태가 덮지 못하는 update가 사라지고(QA r23), 그대로 두면 덮인 update가
     * 버퍼 상한을 채워 다음 편집이 거부된다(리뷰 21). 덮는 것만 지운다.</p>
     *
     * @param roomManager 방 관리자
     * @param diagramId 다이어그램 ID
     * @param fullStateUpdate 영속된 클라이언트 전체 상태
     * @return 제거한 update 수
     */
    static int pruneRoomBuffer(DiagramRoomManager roomManager, Long diagramId, byte[] fullStateUpdate) {
        if (fullStateUpdate == null || fullStateUpdate.length == 0) {
            return 0;
        }
        return roomManager.removeUpdates(diagramId, coveredBy(fullStateUpdate));
    }
}
