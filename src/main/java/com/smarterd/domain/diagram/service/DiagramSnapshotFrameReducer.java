package com.smarterd.domain.diagram.service;

import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateCoverage;
import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateV1Reader;
import com.smarterd.domain.diagram.websocket.room.DiagramRoomManager;
import java.nio.ByteBuffer;
import java.util.ArrayList;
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
     * @param retained 전체 상태가 덮지 못해 보존한 프레임 수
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
     * 현재 영속된 프레임 집합이 덮는(또는 바이트가 같은) update를 판정하는 조건을 만든다.
     *
     * @param persistedFrames 현재 DB에 영속된 프레임
     * @return 어느 한 영속 프레임이 덮거나 바이트가 같으면 true인 조건
     */
    static Predicate<byte[]> coveredByAny(List<byte[]> persistedFrames) {
        final var persistedBytes = new HashSet<ByteBuffer>();
        final var coverages = new ArrayList<YjsUpdateCoverage>();
        for (final var frame : persistedFrames) {
            persistedBytes.add(ByteBuffer.wrap(frame));
            YjsUpdateV1Reader.read(frame).ifPresent(coverages::add);
        }
        return (update) -> {
            if (persistedBytes.contains(ByteBuffer.wrap(update))) {
                return true;
            }
            final var coverage = YjsUpdateV1Reader.read(update);
            return coverage.isPresent() && coverages.stream().anyMatch((c) -> c.covers(coverage.get()));
        };
    }

    /**
     * 현재 영속된 프레임이 덮는 room 버퍼 update를 제거한다 (커밋 후, flush 락 아래에서 호출).
     *
     * <p>판정 기준은 저장에 쓴 전체 상태가 아니라 호출 시점에 DB에 실제로 있는 프레임이다. 커밋과 콜백 사이에
     * 다른 저장이 DB를 비우거나 바꿨으면 그 뒤의 DB에 없는 정보는 버퍼에서도 지우지 않는다(리뷰 22).
     * 통째로 교체하면 덮지 못하는 update가 사라지고(QA r23), 그대로 두면 덮인 update가 버퍼 상한을 채운다(리뷰 21).</p>
     *
     * @param roomManager 방 관리자
     * @param diagramId 다이어그램 ID
     * @param persistedFrames 현재 DB에 영속된 프레임
     * @return 제거한 update 수
     */
    static int pruneRoomBuffer(DiagramRoomManager roomManager, Long diagramId, List<byte[]> persistedFrames) {
        if (persistedFrames.isEmpty()) {
            return 0;
        }
        return roomManager.removeUpdates(diagramId, coveredByAny(persistedFrames));
    }
}
