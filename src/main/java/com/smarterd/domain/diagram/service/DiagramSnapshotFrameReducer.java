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
 * 클라이언트 전체 Y.Doc 상태로 persisted snapshot 프레임을 무손실로 줄인다 (코드 모드 REST 전체 저장 전용).
 *
 * <p>전체 상태가 struct 구간과 삭제 구간을 모두 담는 프레임만 제거하고 전체 상태를 마지막에 붙인다.
 * 전체 상태가 덮지 못하는 프레임(클라이언트가 인코딩한 뒤 서버에 도착·flush된 다른 클라이언트의 update,
 * 뒤처진 클라이언트가 못 받은 update, 전체 상태에 없는 삭제)과 해석할 수 없는 프레임은 그대로 둔다.
 * 바이트가 같은 프레임은 첫 등장만 남긴다(뒤쪽 중복만 제거, 적용 순서 불변). 따라서 결과 크기는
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
     * @param frames 저장할 프레임 (보존 프레임 원래 순서, 전체 상태는 이미 같은 바이트가 없을 때만 마지막에)
     * @param superseded 전체 상태가 덮어 제거한 프레임 수
     * @param retained 전체 상태가 덮지 못해(또는 전체 상태와 같은 바이트라 제자리에) 보존한 프레임 수
     * @param unparsed 해석할 수 없어 보존한 프레임 수
     * @param duplicates 앞에 같은 바이트가 있어 제거한 프레임 수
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
        final var keptBytes = new HashSet<ByteBuffer>();
        var superseded = 0;
        var retained = 0;
        var unparsed = 0;
        var duplicates = 0;
        for (final var frame : existingFrames) {
            if (!seen.add(ByteBuffer.wrap(frame))) {
                duplicates++;
                continue;
            }
            if (Arrays.equals(frame, fullStateUpdate)) {
                // 전체 상태와 같은 바이트는 첫 등장 자리를 지킨다(뒤에 다시 붙이지 않는다). 덮음 판정으로 빼고 뒤에 붙이면
                // 그 사이의 보존 프레임(예: 서로게이트 분할본)이 앞으로 가 재오픈 결과가 달라진다(리뷰 23).
                retained++;
                kept.add(frame);
                keptBytes.add(ByteBuffer.wrap(frame));
                continue;
            }
            final var coverage = YjsUpdateV1Reader.read(frame);
            if (coverage.isEmpty()) {
                unparsed++;
                kept.add(frame);
                keptBytes.add(ByteBuffer.wrap(frame));
            } else if (fullState.isPresent() && fullState.get().covers(coverage.get())) {
                superseded++;
            } else {
                retained++;
                kept.add(frame);
                keptBytes.add(ByteBuffer.wrap(frame));
            }
        }
        // 전체 상태와 같은 바이트가 보존 프레임으로 이미 앞에 남아 있으면(해석 불가 등) 그 자리를 유지하고 뒤에 다시 붙이지 않는다.
        if (!keptBytes.contains(ByteBuffer.wrap(fullStateUpdate))) {
            kept.add(fullStateUpdate);
        }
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
        return (update) ->
            Arrays.equals(update, fullStateUpdate) ||
            (fullState.isPresent() && YjsUpdateV1Reader.read(update).map(fullState.get()::covers).orElse(false));
    }

    /**
     * 영속된 전체 상태로 room 버퍼를 정렬한다 (커밋 후, flush 락 아래에서 호출): 덮는 update만 제거하고 전체 상태를
     * 맨 앞에 넣는다.
     *
     * <p>버퍼를 통째로 교체하면 덮지 못하는 update가 사라지고(QA r23), 그대로 두면 덮인 update가 버퍼 상한을
     * 채운다(리뷰 21). 전체 상태를 방에도 두므로 커밋과 콜백 사이에 다른 저장이 DB를 비워도 방은 그 정보를 잃지
     * 않는다(리뷰 23). 판정은 저장에 쓴 전체 상태만 기준으로 하며 DB를 다시 읽지 않는다.</p>
     *
     * @param roomManager 방 관리자
     * @param diagramId 다이어그램 ID
     * @param fullStateUpdate 영속된 클라이언트 전체 상태
     * @return 제거한 update 수
     */
    static int supersedeRoomBuffer(DiagramRoomManager roomManager, Long diagramId, byte[] fullStateUpdate) {
        if (fullStateUpdate == null || fullStateUpdate.length == 0) {
            return 0;
        }
        return roomManager.supersedeUpdates(diagramId, fullStateUpdate, coveredBy(fullStateUpdate));
    }
}
