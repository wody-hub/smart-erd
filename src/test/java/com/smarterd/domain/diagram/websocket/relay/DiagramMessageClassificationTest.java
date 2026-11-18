package com.smarterd.domain.diagram.websocket.relay;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.smarterd.application.diagram.command.ApplyDiagramCompactedSnapshotUseCase;
import com.smarterd.application.diagram.command.DiagramRealtimeSessionUseCase;
import com.smarterd.domain.diagram.websocket.relay.handler.AwarenessMessageHandler;
import com.smarterd.domain.diagram.websocket.relay.handler.CompactedSnapshotMessageHandler;
import com.smarterd.domain.diagram.websocket.relay.handler.PresenceSnapshotRequestMessageHandler;
import com.smarterd.domain.diagram.websocket.relay.handler.SnapshotRequestMessageHandler;
import com.smarterd.domain.diagram.websocket.relay.handler.SyncRelayMessageHandler;
import com.smarterd.domain.diagram.websocket.relay.handler.YjsUpdateMessageHandler;
import java.lang.reflect.Modifier;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * 메시지 타입 권한 분류표 안전망 테스트.
 *
 * <p>새 타입이 {@link DiagramMessageTypes}에 추가되면 분류 누락을 즉시 잡는다.</p>
 */
class DiagramMessageClassificationTest {

    private static Set<Byte> declaredMessageTypes() {
        return Arrays.stream(DiagramMessageTypes.class.getDeclaredFields())
            .filter((field) -> Modifier.isStatic(field.getModifiers()) && field.getType() == byte.class)
            .map((field) -> {
                try {
                    return (Byte) field.get(null);
                } catch (IllegalAccessException e) {
                    throw new IllegalStateException(e);
                }
            })
            .collect(Collectors.toSet());
    }

    @Test
    @DisplayName("분류표는 DiagramMessageTypes의 모든 타입을 빠짐없이, 남는 항목 없이 다룬다")
    void classification_coversEveryDeclaredMessageType() {
        final var declared = declaredMessageTypes();

        assertThat(declared).hasSizeGreaterThanOrEqualTo(16);
        assertThat(DiagramMessageClassification.classifiedTypes()).containsExactlyInAnyOrderElementsOf(declared);
    }

    @Test
    @DisplayName("문서 변경 효과 타입은 YJS_UPDATE, SYNC_STEP2, COMPACTED_SNAPSHOT만이다")
    void mutationTypes_areExactlyUpdateStep2AndCompacted() {
        final var mutating = declaredMessageTypes()
            .stream()
            .filter(DiagramMessageClassification::requiresWriteAccess)
            .collect(Collectors.toSet());

        assertThat(mutating).containsExactlyInAnyOrder(
            DiagramMessageTypes.MSG_YJS_UPDATE,
            DiagramMessageTypes.MSG_SYNC_STEP2,
            DiagramMessageTypes.MSG_COMPACTED_SNAPSHOT
        );
    }

    @Test
    @DisplayName("읽기 전용 타입은 VIEWER에게 허용된다")
    void readOnlyTypes_doNotRequireWriteAccess() {
        for (final var type : List.of(
            DiagramMessageTypes.MSG_SYNC_STEP1,
            DiagramMessageTypes.MSG_AWARENESS,
            DiagramMessageTypes.MSG_SNAPSHOT_REQUEST,
            DiagramMessageTypes.MSG_SNAPSHOT_REQUEST_V2,
            DiagramMessageTypes.MSG_PRESENCE_SNAPSHOT_REQUEST
        )) {
            assertThat(DiagramMessageClassification.effectOf(type)).isEqualTo(DiagramMessageEffect.READ_ONLY);
            assertThat(DiagramMessageClassification.requiresWriteAccess(type)).isFalse();
        }
    }

    @Test
    @DisplayName("분류되지 않은 타입은 fail-closed로 쓰기 권한을 요구한다")
    void unclassifiedType_requiresWriteAccess() {
        assertThat(DiagramMessageClassification.requiresWriteAccess((byte) 0x7F)).isTrue();
    }

    @Test
    @DisplayName("등록된 모든 inbound 핸들러 타입은 분류되어 있고 SERVER_TO_CLIENT가 아니다")
    void handlerTypes_areClassifiedAsClientOriginated() {
        final var sender = mock(DiagramMessageSender.class);
        final var realtime = mock(DiagramRealtimeSessionUseCase.class);
        final List<DiagramMessageHandler> handlers = List.of(
            new SyncRelayMessageHandler(sender),
            new YjsUpdateMessageHandler(realtime, sender),
            new AwarenessMessageHandler(new ObjectMapper(), sender),
            new SnapshotRequestMessageHandler(mock(DiagramHandoffSnapshotResponder.class)),
            new CompactedSnapshotMessageHandler(mock(ApplyDiagramCompactedSnapshotUseCase.class)),
            new PresenceSnapshotRequestMessageHandler(realtime)
        );

        for (final var handler : handlers) {
            for (final var type : handler.supportedTypes()) {
                assertThat(DiagramMessageClassification.classifiedTypes()).contains(type);
                assertThat(DiagramMessageClassification.effectOf(type)).isNotEqualTo(
                    DiagramMessageEffect.SERVER_TO_CLIENT
                );
            }
        }
    }
}
