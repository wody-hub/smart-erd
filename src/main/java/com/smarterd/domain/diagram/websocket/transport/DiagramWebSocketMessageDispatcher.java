package com.smarterd.domain.diagram.websocket.transport;

import com.smarterd.domain.diagram.websocket.relay.DiagramMessageClassification;
import com.smarterd.domain.diagram.websocket.relay.DiagramMessageContext;
import com.smarterd.domain.diagram.websocket.relay.DiagramMessageHandler;
import com.smarterd.domain.diagram.websocket.relay.DiagramMessageTypes;
import com.smarterd.domain.diagram.websocket.session.DiagramWriteAccessPolicy;
import jakarta.annotation.PostConstruct;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

/**
 * 다이어그램 WebSocket inbound 메시지 타입을 핸들러로 디스패치한다.
 *
 * <p><b>쓰기 권한 검사.</b> 핸들러를 호출하기 전에 {@link DiagramMessageClassification}으로 메시지의
 * 문서 변경 효과를 판단하고, 쓰기 효과가 있는 메시지는 {@link DiagramWriteAccessPolicy}가 허용한 사용자의 것만
 * 핸들러(relay/누적/스냅샷 교체)로 전달한다. 검사가 relay보다 앞서므로 거부된 메시지는 다른 세션에도,
 * 서버 누적 버퍼에도 도달하지 않는다.</p>
 *
 * <p><b>거부 시 연결을 끊지 않고 메시지만 무시한다.</b> 읽기 전용 클라이언트도 Yjs 프로토콜상 peer의
 * {@code SYNC_STEP1}에 {@code SYNC_STEP2}로 응답하는 것이 정상 동작이므로, 이를 위반으로 보고 끊으면
 * VIEWER가 접속만 해도 재연결 루프가 생길 수 있다. 대신 rate-limit된 경고 로그만 남긴다.</p>
 */
@Component
@RequiredArgsConstructor
@Slf4j
public class DiagramWebSocketMessageDispatcher {

    /** 같은 (diagramId, userId)의 거부 경고 로그 최소 간격(나노초, 단조 시계 기준). */
    private static final long DENIAL_LOG_INTERVAL_NANOS = Duration.ofSeconds(30).toNanos();

    /** 거부 경고 로그 throttle 맵이 이 크기를 넘으면 만료 항목을 정리한다. */
    private static final int DENIAL_LOG_PURGE_THRESHOLD = 1024;

    private final List<DiagramMessageHandler> messageHandlers;

    private final DiagramWriteAccessPolicy writeAccessPolicy;

    private final Map<String, Long> lastDenialLogNanos = new ConcurrentHashMap<>();

    private Map<Byte, DiagramMessageHandler> messageHandlerMap = Map.of();

    private static final Set<Byte> REQUIRED_INBOUND_MESSAGE_TYPES = Set.of(
        DiagramMessageTypes.MSG_SYNC_STEP1,
        DiagramMessageTypes.MSG_SYNC_STEP2,
        DiagramMessageTypes.MSG_YJS_UPDATE,
        DiagramMessageTypes.MSG_AWARENESS,
        DiagramMessageTypes.MSG_SNAPSHOT_REQUEST,
        DiagramMessageTypes.MSG_SNAPSHOT_REQUEST_V2,
        DiagramMessageTypes.MSG_COMPACTED_SNAPSHOT,
        DiagramMessageTypes.MSG_PRESENCE_SNAPSHOT_REQUEST
    );

    @PostConstruct
    void initHandlerMap() {
        final var map = new HashMap<Byte, DiagramMessageHandler>();
        for (final var handler : messageHandlers) {
            for (final var type : handler.supportedTypes()) {
                if (!REQUIRED_INBOUND_MESSAGE_TYPES.contains(type)) {
                    throw new IllegalStateException(
                        "등록 불가 메시지 타입 감지: " +
                            formatMessageTypes(Set.of(type)) +
                            ", handler=" +
                            handler.getClass().getSimpleName()
                    );
                }
                final var previous = map.putIfAbsent(type, handler);
                if (previous != null) {
                    throw new IllegalStateException(
                        "중복 메시지 핸들러 등록: type=0x" +
                            String.format("%02x", Byte.toUnsignedInt(type)) +
                            ", first=" +
                            previous.getClass().getSimpleName() +
                            ", second=" +
                            handler.getClass().getSimpleName()
                    );
                }
            }
        }

        if (!map.keySet().containsAll(REQUIRED_INBOUND_MESSAGE_TYPES)) {
            final var missingTypes = REQUIRED_INBOUND_MESSAGE_TYPES.stream()
                .filter((type) -> !map.containsKey(type))
                .collect(Collectors.toSet());
            throw new IllegalStateException("필수 메시지 핸들러 누락: " + formatMessageTypes(missingTypes));
        }

        final var unclassified = REQUIRED_INBOUND_MESSAGE_TYPES.stream()
            .filter((type) -> !DiagramMessageClassification.classifiedTypes().contains(type))
            .collect(Collectors.toSet());
        if (!unclassified.isEmpty()) {
            throw new IllegalStateException(
                "권한 분류표에 없는 inbound 메시지 타입: " + formatMessageTypes(unclassified)
            );
        }

        messageHandlerMap = Map.copyOf(map);
    }

    /**
     * 컨텍스트의 메시지 타입에 맞는 핸들러로 디스패치한다.
     *
     * @param context inbound 메시지 컨텍스트
     */
    public void dispatch(DiagramMessageContext context) {
        final var messageType = context.messageType();
        final var messageHandler = messageHandlerMap.get(messageType);
        if (messageHandler == null) {
            if (log.isDebugEnabled()) {
                log.debug("알 수 없는 메시지 타입: 0x{}", String.format("%02x", Byte.toUnsignedInt(messageType)));
            }
            return;
        }

        if (!isAuthorized(context, messageType)) {
            return;
        }

        try {
            messageHandler.handle(context);
        } catch (Exception e) {
            log.error(
                "메시지 처리 실패 (type=0x{}, diagramId={}, session={})",
                String.format("%02x", Byte.toUnsignedInt(messageType)),
                context.diagramId(),
                context.session().getId(),
                e
            );
        }
    }

    /**
     * 메시지의 문서 변경 효과에 필요한 권한을 사용자가 가졌는지 확인한다.
     *
     * @param context inbound 메시지 컨텍스트
     * @param messageType 메시지 타입
     * @return 처리해도 되면 {@code true}. 쓰기 권한이 없거나 판단 중 오류가 나면 {@code false}
     */
    private boolean isAuthorized(DiagramMessageContext context, byte messageType) {
        if (!DiagramMessageClassification.requiresWriteAccess(messageType)) {
            return true;
        }
        boolean writable;
        try {
            writable = writeAccessPolicy.canWrite(context.diagramId(), context.userId());
        } catch (RuntimeException e) {
            log.error("쓰기 권한 판단 실패, 메시지를 거부한다 (diagramId={})", context.diagramId(), e);
            writable = false;
        }
        if (!writable) {
            logDenial(context, messageType);
        }
        return writable;
    }

    private void logDenial(DiagramMessageContext context, byte messageType) {
        final var now = System.nanoTime();
        final var key = context.diagramId() + ":" + context.userId();
        if (lastDenialLogNanos.size() > DENIAL_LOG_PURGE_THRESHOLD) {
            lastDenialLogNanos.values().removeIf((loggedAt) -> now - loggedAt >= DENIAL_LOG_INTERVAL_NANOS);
        }
        // 원자적 갱신: 같은 키의 동시 세션 중 정확히 하나만 로그를 남긴다.
        final var shouldLog = new AtomicBoolean();
        lastDenialLogNanos.compute(key, (ignored, previous) -> {
            if (previous == null || now - previous >= DENIAL_LOG_INTERVAL_NANOS) {
                shouldLog.set(true);
                return now;
            }
            return previous;
        });
        if (!shouldLog.get()) {
            return;
        }
        log.warn(
            "쓰기 권한 없는 사용자의 문서 변경 메시지를 무시 (type=0x{}, diagramId={}, userId={}, session={})",
            String.format("%02x", Byte.toUnsignedInt(messageType)),
            context.diagramId(),
            context.userId(),
            context.sessionId()
        );
    }

    private String formatMessageTypes(Set<Byte> types) {
        return types
            .stream()
            .map((type) -> String.format("0x%02x", Byte.toUnsignedInt(type)))
            .sorted()
            .collect(Collectors.joining(", "));
    }
}
