package com.smarterd.domain.diagram.websocket.relay;

import java.util.Map;
import java.util.Set;

/**
 * {@link DiagramMessageTypes}의 모든 타입을 문서 변경 효과({@link DiagramMessageEffect})로 분류한 표.
 *
 * <p>분류표(타입 → 효과 → 필요 권한):</p>
 * <table>
 *   <caption>메시지 타입별 효과와 권한</caption>
 *   <tr><th>타입</th><th>효과</th><th>권한</th><th>근거</th></tr>
 *   <tr><td>0x01 SYNC_STEP1</td><td>READ_ONLY</td><td>VIEWER 허용</td>
 *       <td>state vector만 담는 요청. 문서를 바꾸지 않는다.</td></tr>
 *   <tr><td>0x02 SYNC_STEP2</td><td>DOCUMENT_MUTATION</td><td>ADMIN/MEMBER</td>
 *       <td>diff update이며 수신 peer가 {@code Y.applyUpdate}로 문서에 적용한다.</td></tr>
 *   <tr><td>0x03 YJS_UPDATE</td><td>DOCUMENT_MUTATION</td><td>ADMIN/MEMBER</td>
 *       <td>relay + 서버 누적 버퍼(영속 snapshot) append.</td></tr>
 *   <tr><td>0x04 AWARENESS</td><td>READ_ONLY</td><td>VIEWER 허용</td>
 *       <td>커서/선택 같은 휘발성 상태. 문서에 적용되지 않고 loginId/userId 일치 검증을 거친다.</td></tr>
 *   <tr><td>0x05 SNAPSHOT_REQUEST</td><td>READ_ONLY</td><td>VIEWER 허용</td><td>요청 세션에만 응답.</td></tr>
 *   <tr><td>0x08 COMPACTED_SNAPSHOT</td><td>DOCUMENT_MUTATION</td><td>ADMIN/MEMBER</td>
 *       <td>서버 영속 snapshot 교체 요청.</td></tr>
 *   <tr><td>0x0C PRESENCE_SNAPSHOT_REQUEST</td><td>READ_ONLY</td><td>VIEWER 허용</td>
 *       <td>요청 세션에만 응답.</td></tr>
 *   <tr><td>0x0D SNAPSHOT_REQUEST_V2</td><td>READ_ONLY</td><td>VIEWER 허용</td><td>요청 세션에만 응답.</td></tr>
 *   <tr><td>0x06, 0x07, 0x09, 0x0A, 0x0B, 0x0E, 0x0F, 0x10</td><td>SERVER_TO_CLIENT</td><td>해당 없음</td>
 *       <td>서버 → 클라이언트 전용. 클라이언트가 보내면 핸들러가 없어 무시된다.</td></tr>
 * </table>
 *
 * <p><b>fail-closed:</b> 표에 없는 타입은 {@link #requiresWriteAccess(byte)}가 {@code true}를 반환한다.
 * 새 타입을 {@link DiagramMessageTypes}에 추가하면 분류 누락을 잡는 테스트가 실패하므로
 * 반드시 이 표에 효과를 먼저 결정해야 한다.</p>
 */
public final class DiagramMessageClassification {

    private static final Map<Byte, DiagramMessageEffect> EFFECTS = Map.ofEntries(
        Map.entry(DiagramMessageTypes.MSG_SYNC_STEP1, DiagramMessageEffect.READ_ONLY),
        Map.entry(DiagramMessageTypes.MSG_SYNC_STEP2, DiagramMessageEffect.DOCUMENT_MUTATION),
        Map.entry(DiagramMessageTypes.MSG_YJS_UPDATE, DiagramMessageEffect.DOCUMENT_MUTATION),
        Map.entry(DiagramMessageTypes.MSG_AWARENESS, DiagramMessageEffect.READ_ONLY),
        Map.entry(DiagramMessageTypes.MSG_SNAPSHOT_REQUEST, DiagramMessageEffect.READ_ONLY),
        Map.entry(DiagramMessageTypes.MSG_SNAPSHOT_RESPONSE, DiagramMessageEffect.SERVER_TO_CLIENT),
        Map.entry(DiagramMessageTypes.MSG_PEER_LEFT_LEGACY, DiagramMessageEffect.SERVER_TO_CLIENT),
        Map.entry(DiagramMessageTypes.MSG_COMPACTED_SNAPSHOT, DiagramMessageEffect.DOCUMENT_MUTATION),
        Map.entry(DiagramMessageTypes.MSG_PRESENCE_SNAPSHOT, DiagramMessageEffect.SERVER_TO_CLIENT),
        Map.entry(DiagramMessageTypes.MSG_PEER_JOINED, DiagramMessageEffect.SERVER_TO_CLIENT),
        Map.entry(DiagramMessageTypes.MSG_PEER_LEFT, DiagramMessageEffect.SERVER_TO_CLIENT),
        Map.entry(DiagramMessageTypes.MSG_PRESENCE_SNAPSHOT_REQUEST, DiagramMessageEffect.READ_ONLY),
        Map.entry(DiagramMessageTypes.MSG_SNAPSHOT_REQUEST_V2, DiagramMessageEffect.READ_ONLY),
        Map.entry(DiagramMessageTypes.MSG_SNAPSHOT_RESPONSE_V2, DiagramMessageEffect.SERVER_TO_CLIENT),
        Map.entry(DiagramMessageTypes.MSG_EMPTY_DOCUMENT_INITIALIZED, DiagramMessageEffect.SERVER_TO_CLIENT),
        Map.entry(DiagramMessageTypes.MSG_PROTOCOL_CAPABILITY, DiagramMessageEffect.SERVER_TO_CLIENT)
    );

    /**
     * 유틸리티 클래스 인스턴스화를 방지한다.
     */
    private DiagramMessageClassification() {}

    /**
     * 분류표에 등록된 모든 메시지 타입을 반환한다.
     *
     * @return 분류된 타입 집합
     */
    public static Set<Byte> classifiedTypes() {
        return EFFECTS.keySet();
    }

    /**
     * 메시지 타입의 문서 변경 효과를 반환한다.
     *
     * @param messageType 메시지 타입 바이트
     * @return 분류된 효과. 분류되지 않은 타입이면 fail-closed로 {@link DiagramMessageEffect#DOCUMENT_MUTATION}
     */
    public static DiagramMessageEffect effectOf(byte messageType) {
        return EFFECTS.getOrDefault(messageType, DiagramMessageEffect.DOCUMENT_MUTATION);
    }

    /**
     * 클라이언트가 보낸 이 타입의 메시지에 쓰기 권한(ADMIN/MEMBER)이 필요한지 판단한다.
     *
     * @param messageType 메시지 타입 바이트
     * @return 쓰기 권한이 필요하면 {@code true}. 분류되지 않은 타입도 {@code true}(fail-closed)
     */
    public static boolean requiresWriteAccess(byte messageType) {
        return effectOf(messageType) == DiagramMessageEffect.DOCUMENT_MUTATION;
    }
}
