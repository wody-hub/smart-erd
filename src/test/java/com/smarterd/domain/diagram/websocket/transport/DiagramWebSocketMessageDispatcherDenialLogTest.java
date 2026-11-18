package com.smarterd.domain.diagram.websocket.transport;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.smarterd.domain.diagram.websocket.relay.DiagramMessageContext;
import com.smarterd.domain.diagram.websocket.relay.DiagramMessageHandler;
import com.smarterd.domain.diagram.websocket.relay.DiagramMessageTypes;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.web.socket.BinaryMessage;
import org.springframework.web.socket.WebSocketSession;

/**
 * 디스패처의 거부 경고 로그 제한(원자적 갱신) 테스트.
 */
class DiagramWebSocketMessageDispatcherDenialLogTest {

    @Test
    @DisplayName("같은 사용자의 동시 세션이 거부되어도 경고 로그는 30초 안에 정확히 1건이고 핸들러는 호출되지 않는다")
    void concurrentDenials_logOnce_andNeverReachHandler() throws Exception {
        final var handled = new AtomicInteger();
        final DiagramMessageHandler handler = new DiagramMessageHandler() {
            @Override
            public Set<Byte> supportedTypes() {
                return Set.of(
                    DiagramMessageTypes.MSG_SYNC_STEP1,
                    DiagramMessageTypes.MSG_SYNC_STEP2,
                    DiagramMessageTypes.MSG_YJS_UPDATE,
                    DiagramMessageTypes.MSG_AWARENESS,
                    DiagramMessageTypes.MSG_SNAPSHOT_REQUEST,
                    DiagramMessageTypes.MSG_SNAPSHOT_REQUEST_V2,
                    DiagramMessageTypes.MSG_COMPACTED_SNAPSHOT,
                    DiagramMessageTypes.MSG_PRESENCE_SNAPSHOT_REQUEST
                );
            }

            @Override
            public void handle(DiagramMessageContext context) {
                handled.incrementAndGet();
            }
        };
        final var dispatcher = new DiagramWebSocketMessageDispatcher(List.of(handler), (diagramId, userId) -> false);
        dispatcher.initHandlerMap();
        final var logger = (Logger) LoggerFactory.getLogger(DiagramWebSocketMessageDispatcher.class);
        final var appender = new ListAppender<ILoggingEvent>();
        appender.start();
        logger.addAppender(appender);

        final var threads = 8;
        final var start = new CountDownLatch(1);
        final var executor = Executors.newFixedThreadPool(threads);
        try {
            final var futures = new ArrayList<Future<?>>();
            for (var i = 0; i < threads; i++) {
                final var session = mock(WebSocketSession.class);
                when(session.getId()).thenReturn("session-" + i);
                final var context = new DiagramMessageContext(
                    session,
                    null,
                    7L,
                    "login",
                    "42",
                    new BinaryMessage(new byte[] { DiagramMessageTypes.MSG_YJS_UPDATE }),
                    new byte[] { DiagramMessageTypes.MSG_YJS_UPDATE, 1 }
                );
                futures.add(
                    executor.submit(() -> {
                        start.await();
                        for (var n = 0; n < 50; n++) {
                            dispatcher.dispatch(context);
                        }
                        return null;
                    })
                );
            }
            start.countDown();
            for (final var future : futures) {
                future.get(60, TimeUnit.SECONDS);
            }
        } finally {
            executor.shutdownNow();
            logger.detachAppender(appender);
        }

        assertThat(handled.get()).isZero();
        assertThat(
            appender.list
                .stream()
                .filter((event) -> event.getLevel() == Level.WARN)
                .count()
        ).isEqualTo(1);
    }
}
