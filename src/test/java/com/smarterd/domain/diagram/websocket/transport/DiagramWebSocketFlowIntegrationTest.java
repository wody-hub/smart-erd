package com.smarterd.domain.diagram.websocket.transport;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.smarterd.application.collaboration.query.LoadCollaborationHandoffUseCase;
import com.smarterd.application.diagram.command.ApplyDiagramCompactedSnapshotUseCase;
import com.smarterd.application.diagram.command.CompleteDiagramSessionJoinUseCase;
import com.smarterd.application.diagram.command.CompleteDiagramSessionLeaveUseCase;
import com.smarterd.application.diagram.command.DiagramRealtimeSessionUseCase;
import com.smarterd.application.diagram.command.FlushDiagramDrainedUpdatesUseCase;
import com.smarterd.collaboration.channel.DefaultCollaborationRuntimeSupportRegistry;
import com.smarterd.config.websocket.WebSocketProperties;
import com.smarterd.domain.diagram.collaboration.DiagramCollaborationHandoffPolicy;
import com.smarterd.domain.diagram.collaboration.DiagramCollaborationResourceKeyFactory;
import com.smarterd.domain.diagram.collaboration.DiagramCollaborationRuntimeSupport;
import com.smarterd.domain.diagram.collaboration.DiagramCollaborationSessionMetadataPolicy;
import com.smarterd.domain.diagram.collaboration.DiagramCollaborationSnapshotStore;
import com.smarterd.domain.diagram.service.DiagramSnapshotService;
import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateFormat;
import com.smarterd.domain.diagram.websocket.relay.DiagramHandoffSnapshotResponder;
import com.smarterd.domain.diagram.websocket.relay.DiagramMessageHandler;
import com.smarterd.domain.diagram.websocket.relay.DiagramMessageSender;
import com.smarterd.domain.diagram.websocket.relay.DiagramMessageTypes;
import com.smarterd.domain.diagram.websocket.relay.DiagramPresenceNotifier;
import com.smarterd.domain.diagram.websocket.relay.handler.AwarenessMessageHandler;
import com.smarterd.domain.diagram.websocket.relay.handler.CompactedSnapshotMessageHandler;
import com.smarterd.domain.diagram.websocket.relay.handler.PresenceSnapshotRequestMessageHandler;
import com.smarterd.domain.diagram.websocket.relay.handler.SnapshotRequestMessageHandler;
import com.smarterd.domain.diagram.websocket.relay.handler.SyncRelayMessageHandler;
import com.smarterd.domain.diagram.websocket.relay.handler.YjsUpdateMessageHandler;
import com.smarterd.domain.diagram.websocket.room.DiagramRealtimeSessionPortAdapter;
import com.smarterd.domain.diagram.websocket.room.DiagramRoomManager;
import com.smarterd.domain.diagram.websocket.session.AuthenticatedSession;
import com.smarterd.domain.diagram.websocket.session.CachedDiagramWriteAccessPolicy;
import com.smarterd.domain.diagram.websocket.session.DiagramWebSocketSessionResolver;
import com.smarterd.domain.diagram.websocket.session.DiagramWriteAccessPolicy;
import com.smarterd.domain.diagram.websocket.session.DiagramWriteAccessResolver;
import com.smarterd.domain.diagram.websocket.session.WriteAccessVerdict;
import com.smarterd.domain.team.event.TeamMembershipChangedEvent;
import java.nio.ByteBuffer;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.web.socket.BinaryMessage;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.WebSocketMessage;
import org.springframework.web.socket.WebSocketSession;

/**
 * 다중 세션 협업 흐름을 검증하는 WebSocket 컴포넌트 통합 테스트.
 *
 * <p>실제 소켓 서버를 띄우지 않고, {@link DiagramWebSocketHandler}와 메시지 핸들러 체인을
 * 실제 구성으로 묶어 세션 간 상호작용을 검증한다.</p>
 */
@SuppressWarnings("null")
class DiagramWebSocketFlowIntegrationTest {

    @Test
    @DisplayName("YJS_UPDATE - 같은 room의 다른 세션으로 relay되고 update 버퍼에 누적된다")
    void yjsUpdate_relayAndAppendUpdate() throws Exception {
        // given
        final var fixture = createFixture(100);
        final var diagramId = 1L;
        final var s1 = newSession("s1", "u1", "login1", "User 1", diagramId);
        final var s2 = newSession("s2", "u2", "login2", "User 2", diagramId);

        fixture.handler().afterConnectionEstablished(s1.session());
        fixture.handler().afterConnectionEstablished(s2.session());
        s1.clearInbox();
        s2.clearInbox();

        final var updatePayload = new byte[] { DiagramMessageTypes.MSG_YJS_UPDATE, 0x11, 0x22 };

        // when
        fixture.handler().handleBinaryMessage(s1.session(), new BinaryMessage(updatePayload));

        // then - relay
        assertThat(s2.inbox()).hasSize(1);
        assertThat(messageType(s2.inbox().get(0))).isEqualTo(DiagramMessageTypes.MSG_YJS_UPDATE);
        assertThat(messagePayload(s2.inbox().get(0))).isEqualTo(updatePayload);
        assertThat(s1.inbox()).isEmpty();

        // then - append
        final var drained = fixture.roomManager().drainAndMergeUpdates(diagramId);
        final var decoded = YjsUpdateFormat.decode(drained);
        assertThat(decoded).hasSize(1);
        assertThat(decoded.get(0)).isEqualTo(new byte[] { 0x11, 0x22 });
    }

    @Test
    @DisplayName("Presence - join/leave 시 snapshot, peer joined/left 메시지가 전파된다")
    void presence_joinAndLeave_flowWorks() throws Exception {
        // given
        final var fixture = createFixture(100);
        final var diagramId = 10L;
        final var s1 = newSession("s1", "u1", "login1", "User 1", diagramId);
        final var s2 = newSession("s2", "u2", "login2", "User 2", diagramId);

        // when - first join
        fixture.handler().afterConnectionEstablished(s1.session());

        // then
        assertThat(messageTypes(s1.inbox())).contains(DiagramMessageTypes.MSG_PRESENCE_SNAPSHOT);
        s1.clearInbox();

        // when - second join
        fixture.handler().afterConnectionEstablished(s2.session());

        // then
        assertThat(messageTypes(s2.inbox())).contains(DiagramMessageTypes.MSG_PRESENCE_SNAPSHOT);
        assertThat(messageTypes(s1.inbox())).contains(DiagramMessageTypes.MSG_PEER_JOINED);
        s1.clearInbox();
        s2.clearInbox();

        // when - second leave
        fixture.handler().afterConnectionClosed(s2.session(), CloseStatus.NORMAL);

        // then
        final var types = messageTypes(s1.inbox());
        assertThat(types).contains(DiagramMessageTypes.MSG_PEER_LEFT);
        assertThat(types).contains(DiagramMessageTypes.MSG_PEER_LEFT_LEGACY);
    }

    @Test
    @DisplayName("Rate limit - 초당 제한을 넘는 burst는 일부 드롭된다")
    void rateLimit_dropsBurstMessages() throws Exception {
        // given
        final var fixture = createFixture(1);
        final var diagramId = 30L;
        final var s1 = newSession("s1", "u1", "login1", "User 1", diagramId);
        final var s2 = newSession("s2", "u2", "login2", "User 2", diagramId);
        fixture.handler().afterConnectionEstablished(s1.session());
        fixture.handler().afterConnectionEstablished(s2.session());
        s2.clearInbox();

        final var payload = new byte[] { DiagramMessageTypes.MSG_SYNC_STEP1, 0x01 };

        // when - burst
        for (int i = 0; i < 5; i++) {
            fixture.handler().handleBinaryMessage(s1.session(), new BinaryMessage(payload));
        }

        // then
        final var relayedCount = s2
            .inbox()
            .stream()
            .map(this::messageType)
            .filter((t) -> t == DiagramMessageTypes.MSG_SYNC_STEP1)
            .count();
        assertThat(relayedCount).isLessThan(5);
        assertThat(relayedCount).isGreaterThan(0);
    }

    @Test
    @DisplayName("Reconnect - 세션 재연결 후에도 room relay가 정상 동작한다")
    void reconnect_relayStillWorks() throws Exception {
        // given
        final var fixture = createFixture(100);
        final var diagramId = 50L;
        final var s1 = newSession("s1", "u1", "login1", "User 1", diagramId);
        final var s2 = newSession("s2", "u2", "login2", "User 2", diagramId);
        fixture.handler().afterConnectionEstablished(s1.session());
        fixture.handler().afterConnectionEstablished(s2.session());
        s1.clearInbox();
        s2.clearInbox();

        // when - disconnect + reconnect
        fixture.handler().afterConnectionClosed(s1.session(), CloseStatus.NORMAL);
        final var s1Reconnect = newSession("s1-re", "u1", "login1", "User 1", diagramId);
        fixture.handler().afterConnectionEstablished(s1Reconnect.session());
        s1Reconnect.clearInbox();

        fixture
            .handler()
            .handleBinaryMessage(
                s2.session(),
                new BinaryMessage(new byte[] { DiagramMessageTypes.MSG_SYNC_STEP1, 0x55 })
            );

        // then
        assertThat(fixture.roomManager().getSessionCount(diagramId)).isEqualTo(2);
        assertThat(messageTypes(s1Reconnect.inbox())).contains(DiagramMessageTypes.MSG_SYNC_STEP1);
    }

    @ParameterizedTest
    @ValueSource(ints = { 1, 2, 3 })
    @DisplayName("실제 handler는 수락된 버전을 먼저 보고하고 빈 문서 확인은 v3에만 보낸다")
    void emptyHandoff_reportsCapabilityAndConfirmsOnlyV3(int version) throws Exception {
        final var fixture = createFixture(100);
        final var requester = newSession("requester", "u1", "login1", "User", 1L, version);
        fixture.handler().afterConnectionEstablished(requester.session());
        assertThat(messagePayload(requester.inbox().getFirst())).containsExactly(
            DiagramMessageTypes.MSG_PROTOCOL_CAPABILITY,
            (byte) version
        );
        requester.clearInbox();
        requestSnapshot(fixture, requester);
        assertThat(
            messageTypes(requester.inbox()).contains(DiagramMessageTypes.MSG_EMPTY_DOCUMENT_INITIALIZED)
        ).isEqualTo(version == 3);
    }

    @Test
    @DisplayName(
        "서버 기준으로 비어 있으면 peer STEP2와 별개로 EMPTY를 보내고, 이후 데이터가 쌓이면 snapshot으로 전달한다"
    )
    void peerStep2_serverEmptyStillConfirms() throws Exception {
        final var fixture = createFixture(100);
        final var peer = newSession("peer", "u1", "login1", "User", 1L, 3);
        final var requester = newSession("requester", "u2", "login2", "User", 1L, 3);
        fixture.handler().afterConnectionEstablished(peer.session());
        fixture.handler().afterConnectionEstablished(requester.session());
        requester.clearInbox();
        requestSnapshot(fixture, requester);
        fixture
            .handler()
            .handleBinaryMessage(
                requester.session(),
                new BinaryMessage(new byte[] { DiagramMessageTypes.MSG_SYNC_STEP1, 0 })
            );
        fixture
            .handler()
            .handleBinaryMessage(
                peer.session(),
                new BinaryMessage(new byte[] { DiagramMessageTypes.MSG_SYNC_STEP2, 0, 0 })
            );
        assertThat(messageTypes(requester.inbox()))
            .contains(DiagramMessageTypes.MSG_SYNC_STEP2)
            .contains(DiagramMessageTypes.MSG_EMPTY_DOCUMENT_INITIALIZED);
        requester.clearInbox();
        fixture
            .handler()
            .handleBinaryMessage(
                peer.session(),
                new BinaryMessage(new byte[] { DiagramMessageTypes.MSG_YJS_UPDATE, 0x11 })
            );
        requestSnapshot(fixture, requester);
        assertThat(messageTypes(requester.inbox()))
            .contains(DiagramMessageTypes.MSG_SNAPSHOT_RESPONSE_V2)
            .doesNotContain(DiagramMessageTypes.MSG_EMPTY_DOCUMENT_INITIALIZED);
    }

    @Test
    @DisplayName("peer가 있어도 서버 기준으로 비어 있으면 확인을 보내고, peer 퇴장 후 재요청에도 같다")
    void peerPresentOrLeft_emptyConfirmedBothTimes() throws Exception {
        final var fixture = createFixture(100);
        final var peer = newSession("peer", "u1", "login1", "User", 1L, 3);
        final var requester = newSession("requester", "u2", "login2", "User", 1L, 3);
        fixture.handler().afterConnectionEstablished(peer.session());
        fixture.handler().afterConnectionEstablished(requester.session());
        requester.clearInbox();
        requestSnapshot(fixture, requester);
        assertThat(messageTypes(requester.inbox())).contains(DiagramMessageTypes.MSG_EMPTY_DOCUMENT_INITIALIZED);
        requester.clearInbox();
        fixture.handler().afterConnectionClosed(peer.session(), CloseStatus.NORMAL);
        requestSnapshot(fixture, requester);
        assertThat(messageTypes(requester.inbox())).contains(DiagramMessageTypes.MSG_EMPTY_DOCUMENT_INITIALIZED);
    }

    @Test
    @DisplayName("마지막 퇴장 drain과 commit 사이에는 handoff를 대기시키고 commit된 update를 전달한다")
    void lastLeave_drainBeforeCommitNeverConfirmsEmpty() throws Exception {
        final var fixture = createFixture(100);
        final var peer = newSession("peer", "u1", "login1", "User", 1L, 3);
        final var requester = newSession("requester", "u2", "login2", "User", 1L, 3);
        fixture.handler().afterConnectionEstablished(peer.session());
        fixture
            .handler()
            .handleBinaryMessage(
                peer.session(),
                new BinaryMessage(new byte[] { DiagramMessageTypes.MSG_YJS_UPDATE, 0x11, 0x22 })
            );
        final var drained = new CountDownLatch(1);
        final var commit = new CountDownLatch(1);
        final var handoffStarted = new CountDownLatch(1);
        doAnswer((invocation) -> {
            drained.countDown();
            assertThat(commit.await(5, TimeUnit.SECONDS)).isTrue();
            fixture.persisted().set(invocation.getArgument(1));
            return null;
        })
            .when(fixture.snapshotService())
            .saveSnapshotWithUpdates(any(), any());
        try (final var executor = Executors.newFixedThreadPool(2)) {
            final var leaving = executor.submit(() ->
                fixture.handler().afterConnectionClosed(peer.session(), CloseStatus.NORMAL)
            );
            try {
                assertThat(drained.await(5, TimeUnit.SECONDS)).isTrue();
                assertThat(fixture.roomManager().hasUpdates(1L)).isFalse();
                final var entering = executor.submit(() -> {
                    handoffStarted.countDown();
                    fixture.handler().afterConnectionEstablished(requester.session());
                    requestSnapshot(fixture, requester);
                    return null;
                });
                assertThat(handoffStarted.await(5, TimeUnit.SECONDS)).isTrue();
                assertThatThrownBy(() -> entering.get(100, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                assertThat(messageTypes(requester.inbox())).doesNotContain(
                    DiagramMessageTypes.MSG_EMPTY_DOCUMENT_INITIALIZED
                );
                commit.countDown();
                leaving.get(5, TimeUnit.SECONDS);
                entering.get(5, TimeUnit.SECONDS);
                assertThat(messageTypes(requester.inbox()))
                    .contains(DiagramMessageTypes.MSG_SNAPSHOT_RESPONSE_V2)
                    .doesNotContain(DiagramMessageTypes.MSG_EMPTY_DOCUMENT_INITIALIZED);
                final var snapshot = requester
                    .inbox()
                    .stream()
                    .filter((message) -> messageType(message) == DiagramMessageTypes.MSG_SNAPSHOT_RESPONSE_V2)
                    .findFirst()
                    .orElseThrow();
                final var body = java.util.Arrays.copyOfRange(
                    messagePayload(snapshot),
                    1,
                    messagePayload(snapshot).length
                );
                assertThat(YjsUpdateFormat.decode(body).getFirst()).containsExactly(0x11, 0x22);
            } finally {
                commit.countDown();
            }
        }
    }

    /** userId가 "viewer"인 세션만 쓰기 권한이 없는 정책. */
    private static final DiagramWriteAccessPolicy VIEWER_IS_READ_ONLY = (diagramId, userId) -> !"viewer".equals(userId);

    private void send(Fixture fixture, SessionProbe from, int... payloadValues) throws Exception {
        final var payload = new byte[payloadValues.length];
        for (var i = 0; i < payloadValues.length; i++) {
            payload[i] = (byte) payloadValues[i];
        }
        fixture.handler().handleBinaryMessage(from.session(), new BinaryMessage(payload));
    }

    private void send(Fixture fixture, SessionProbe from, byte[] payload) throws Exception {
        fixture.handler().handleBinaryMessage(from.session(), new BinaryMessage(payload));
    }

    @Test
    @DisplayName("VIEWER의 YJS_UPDATE - 다른 세션으로 relay되지 않고 누적 버퍼에도 쌓이지 않는다")
    void viewerYjsUpdate_isNeitherRelayedNorAppended() throws Exception {
        final var fixture = createFixture(100, VIEWER_IS_READ_ONLY);
        final var diagramId = 101L;
        final var viewer = newSession("sv", "viewer", "viewerLogin", "Viewer", diagramId);
        final var editor = newSession("se", "editor", "editorLogin", "Editor", diagramId);
        fixture.handler().afterConnectionEstablished(viewer.session());
        fixture.handler().afterConnectionEstablished(editor.session());
        viewer.clearInbox();
        editor.clearInbox();

        send(fixture, viewer, DiagramMessageTypes.MSG_YJS_UPDATE, 0x11, 0x22);

        assertThat(editor.inbox()).isEmpty();
        assertThat(fixture.roomManager().hasUpdates(diagramId)).isFalse();
    }

    @Test
    @DisplayName("VIEWER의 SYNC_STEP2 - peer에게 relay되지 않는다 (peer가 Y.applyUpdate로 적용하는 경로 차단)")
    void viewerSyncStep2_isNotRelayed() throws Exception {
        final var fixture = createFixture(100, VIEWER_IS_READ_ONLY);
        final var diagramId = 102L;
        final var viewer = newSession("sv", "viewer", "viewerLogin", "Viewer", diagramId);
        final var editor = newSession("se", "editor", "editorLogin", "Editor", diagramId);
        fixture.handler().afterConnectionEstablished(viewer.session());
        fixture.handler().afterConnectionEstablished(editor.session());
        editor.clearInbox();

        send(fixture, viewer, DiagramMessageTypes.MSG_SYNC_STEP2, 0x01, 0x02);

        assertThat(editor.inbox()).isEmpty();
    }

    @Test
    @DisplayName("VIEWER의 COMPACTED_SNAPSHOT - 스냅샷 교체 유스케이스에 도달하지 않는다")
    void viewerCompactedSnapshot_doesNotReachReplaceUseCase() throws Exception {
        final var fixture = createFixture(100, VIEWER_IS_READ_ONLY);
        final var diagramId = 103L;
        final var viewer = newSession("sv", "viewer", "viewerLogin", "Viewer", diagramId);
        fixture.handler().afterConnectionEstablished(viewer.session());

        send(fixture, viewer, DiagramMessageTypes.MSG_COMPACTED_SNAPSHOT, 0x01, 0x02, 0x03);

        verify(fixture.snapshotService(), never()).isCompactionInCoolDown(any());
        verify(fixture.snapshotService(), never()).replaceSnapshot(any(), any(), any());
    }

    @Test
    @DisplayName("VIEWER의 읽기 전용 타입 - SYNC_STEP1/awareness relay, snapshot/presence 요청 응답이 허용된다")
    void viewerReadOnlyTypes_areAllowed() throws Exception {
        final var fixture = createFixture(100, VIEWER_IS_READ_ONLY);
        final var diagramId = 104L;
        fixture.persisted().set(YjsUpdateFormat.encode(List.of(new byte[] { 0x0A, 0x0B })));
        final var viewer = newSession("sv", "viewer", "viewerLogin", "Viewer", diagramId, 3);
        final var editor = newSession("se", "editor", "editorLogin", "Editor", diagramId, 3);
        fixture.handler().afterConnectionEstablished(viewer.session());
        fixture.handler().afterConnectionEstablished(editor.session());
        viewer.clearInbox();
        editor.clearInbox();

        send(fixture, viewer, DiagramMessageTypes.MSG_SYNC_STEP1, 0x00);
        final var awarenessJson = "{\"state\":{\"user\":{\"loginId\":\"viewerLogin\"}}}".getBytes();
        final var awareness = new byte[awarenessJson.length + 1];
        awareness[0] = DiagramMessageTypes.MSG_AWARENESS;
        System.arraycopy(awarenessJson, 0, awareness, 1, awarenessJson.length);
        send(fixture, viewer, awareness);
        send(fixture, viewer, DiagramMessageTypes.MSG_SNAPSHOT_REQUEST_V2);
        send(fixture, viewer, DiagramMessageTypes.MSG_PRESENCE_SNAPSHOT_REQUEST);

        assertThat(messageTypes(editor.inbox()))
            .contains(DiagramMessageTypes.MSG_SYNC_STEP1)
            .contains(DiagramMessageTypes.MSG_AWARENESS);
        assertThat(messageTypes(viewer.inbox()))
            .contains(DiagramMessageTypes.MSG_SNAPSHOT_RESPONSE_V2)
            .contains(DiagramMessageTypes.MSG_PRESENCE_SNAPSHOT);
    }

    @Test
    @DisplayName("MEMBER/ADMIN - YJS_UPDATE relay+append, SYNC_STEP2 relay, COMPACTED_SNAPSHOT 처리가 모두 통과한다")
    void editorWriteTypes_areAllowed() throws Exception {
        final var fixture = createFixture(100, VIEWER_IS_READ_ONLY);
        final var diagramId = 105L;
        final var editor = newSession("se", "editor", "editorLogin", "Editor", diagramId);
        final var peer = newSession("sp", "admin", "adminLogin", "Admin", diagramId);
        fixture.handler().afterConnectionEstablished(editor.session());
        fixture.handler().afterConnectionEstablished(peer.session());
        peer.clearInbox();

        send(fixture, editor, DiagramMessageTypes.MSG_YJS_UPDATE, 0x11);
        send(fixture, editor, DiagramMessageTypes.MSG_SYNC_STEP2, 0x22);
        send(fixture, editor, DiagramMessageTypes.MSG_COMPACTED_SNAPSHOT, 0x33);

        assertThat(messageTypes(peer.inbox()))
            .contains(DiagramMessageTypes.MSG_YJS_UPDATE)
            .contains(DiagramMessageTypes.MSG_SYNC_STEP2);
        assertThat(fixture.roomManager().hasUpdates(diagramId)).isTrue();
        verify(fixture.snapshotService()).isCompactionInCoolDown(diagramId);
    }

    @Test
    @DisplayName("역할 강등 - 정책이 쓰기 불가로 바뀐 뒤의 같은 연결 메시지는 거부되고, 정책 예외도 fail-closed다")
    void demotion_andPolicyFailure_failClosed() throws Exception {
        final var writable = new AtomicBoolean(true);
        final var failing = new AtomicBoolean(false);
        final DiagramWriteAccessPolicy policy = (diagramId, userId) -> {
            if (failing.get()) {
                throw new IllegalStateException("policy down");
            }
            return writable.get();
        };
        final var fixture = createFixture(100, policy);
        final var diagramId = 106L;
        final var editor = newSession("se", "editor", "editorLogin", "Editor", diagramId);
        final var peer = newSession("sp", "peer", "peerLogin", "Peer", diagramId);
        fixture.handler().afterConnectionEstablished(editor.session());
        fixture.handler().afterConnectionEstablished(peer.session());
        peer.clearInbox();

        send(fixture, editor, DiagramMessageTypes.MSG_YJS_UPDATE, 0x01);
        assertThat(peer.inbox()).hasSize(1);
        peer.clearInbox();

        writable.set(false);
        send(fixture, editor, DiagramMessageTypes.MSG_YJS_UPDATE, 0x02);
        assertThat(peer.inbox()).isEmpty();

        writable.set(true);
        failing.set(true);
        send(fixture, editor, DiagramMessageTypes.MSG_YJS_UPDATE, 0x03);
        assertThat(peer.inbox()).isEmpty();

        failing.set(false);
        send(fixture, editor, DiagramMessageTypes.MSG_YJS_UPDATE, 0x04);
        assertThat(peer.inbox()).hasSize(1);
    }

    @Test
    @DisplayName("같은 사용자의 다중 세션 - 조회는 1회를 공유하고, 멤버십 변경 직후 모든 세션이 함께 거부된다")
    void sameUserMultipleSessions_shareOneLookupAndAreRevokedTogether() throws Exception {
        final var resolver = mock(DiagramWriteAccessResolver.class);
        when(resolver.resolve(any(), any()))
            .thenReturn(new WriteAccessVerdict(true, 1L))
            .thenReturn(new WriteAccessVerdict(false, 1L));
        final var policy = new CachedDiagramWriteAccessPolicy(resolver);
        final var fixture = createFixture(100, policy);
        final var diagramId = 107L;
        final var tabA = newSession("tabA", "editor", "editorLogin", "Editor", diagramId);
        final var tabB = newSession("tabB", "editor", "editorLogin", "Editor", diagramId);
        final var peer = newSession("peer", "peer", "peerLogin", "Peer", diagramId);
        fixture.handler().afterConnectionEstablished(tabA.session());
        fixture.handler().afterConnectionEstablished(tabB.session());
        fixture.handler().afterConnectionEstablished(peer.session());
        peer.clearInbox();

        send(fixture, tabA, DiagramMessageTypes.MSG_YJS_UPDATE, 0x01);
        send(fixture, tabB, DiagramMessageTypes.MSG_YJS_UPDATE, 0x02);
        assertThat(messageTypes(peer.inbox())).contains(DiagramMessageTypes.MSG_YJS_UPDATE);
        assertThat(peer.inbox()).hasSize(2);
        verify(resolver, times(1)).resolve(any(), any());
        peer.clearInbox();

        policy.onTeamMembershipChanged(new TeamMembershipChangedEvent(1L));
        send(fixture, tabA, DiagramMessageTypes.MSG_YJS_UPDATE, 0x03);
        send(fixture, tabB, DiagramMessageTypes.MSG_SYNC_STEP2, 0x04);

        assertThat(peer.inbox()).isEmpty();
        verify(resolver, times(2)).resolve(any(), any());
    }

    @Test
    @DisplayName(
        "철회 후 COMPACTED_SNAPSHOT - 편집 중에는 처리되지만 권한이 사라지면 스냅샷 교체 유스케이스에 도달하지 않는다"
    )
    void compactedSnapshot_afterRevocation_isRejected() throws Exception {
        final var writable = new AtomicBoolean(true);
        final var fixture = createFixture(100, (diagramId, userId) -> writable.get());
        final var diagramId = 108L;
        final var editor = newSession("se", "editor", "editorLogin", "Editor", diagramId);
        fixture.handler().afterConnectionEstablished(editor.session());

        send(fixture, editor, DiagramMessageTypes.MSG_COMPACTED_SNAPSHOT, 0x01);
        verify(fixture.snapshotService(), times(1)).isCompactionInCoolDown(diagramId);

        writable.set(false);
        send(fixture, editor, DiagramMessageTypes.MSG_COMPACTED_SNAPSHOT, 0x02);
        send(fixture, editor, DiagramMessageTypes.MSG_COMPACTED_SNAPSHOT, 0x03);

        verify(fixture.snapshotService(), times(1)).isCompactionInCoolDown(diagramId);
        verify(fixture.snapshotService(), times(1)).replaceSnapshot(eq(diagramId), any(), any());
    }

    private void requestSnapshot(Fixture fixture, SessionProbe requester) throws Exception {
        fixture
            .handler()
            .handleBinaryMessage(
                requester.session(),
                new BinaryMessage(new byte[] { DiagramMessageTypes.MSG_SNAPSHOT_REQUEST_V2 })
            );
    }

    private Fixture createFixture(int maxMessagesPerSecond) {
        return createFixture(maxMessagesPerSecond, (diagramId, userId) -> true);
    }

    private Fixture createFixture(int maxMessagesPerSecond, DiagramWriteAccessPolicy writeAccessPolicy) {
        final var properties = new WebSocketProperties();
        properties.setMaxMessagesPerSecond(maxMessagesPerSecond);
        properties.setMaxSessionsPerRoom(10);
        properties.setMaxConnectionsPerUser(5);
        properties.setBinaryMessageSizeLimit(1024 * 1024);
        properties.setMaxAccumulatedUpdatesSize(10 * 1024 * 1024);
        properties.setSessionMaxDuration(1800000);

        final var snapshotService = mock(DiagramSnapshotService.class);
        final var persisted = new AtomicReference<>(new byte[0]);
        when(snapshotService.getCachedSnapshot(any())).thenReturn(Optional.empty());
        when(snapshotService.loadSnapshot(any())).thenAnswer((invocation) -> persisted.get());
        when(snapshotService.buildWarmHandoffSnapshot(any(), any())).thenAnswer((invocation) ->
            invocation.getArgument(1)
        );
        final var roomManager = new DiagramRoomManager(properties);
        final var objectMapper = new ObjectMapper();
        final var messageSender = new DiagramMessageSender(roomManager, objectMapper);
        final var presenceNotifier = new DiagramPresenceNotifier(roomManager, messageSender);
        final var diagramRealtimeSessionUseCase = new DiagramRealtimeSessionUseCase(
            new DiagramRealtimeSessionPortAdapter(roomManager),
            presenceNotifier
        );
        final var diagramSessionTransportUseCase = new DiagramSessionTransportUseCase(roomManager);
        final var sessionLifecycle = new DiagramWebSocketSessionLifecycle(
            diagramSessionTransportUseCase,
            new CompleteDiagramSessionJoinUseCase(presenceNotifier),
            new CompleteDiagramSessionLeaveUseCase(
                presenceNotifier,
                new FlushDiagramDrainedUpdatesUseCase(roomManager, snapshotService)
            ),
            presenceNotifier
        );
        final var resourceKeyFactory = new DiagramCollaborationResourceKeyFactory();
        final var diagramRuntimeSupport = new DiagramCollaborationRuntimeSupport(
            new DiagramCollaborationSessionMetadataPolicy(resourceKeyFactory),
            new DiagramCollaborationSnapshotStore(snapshotService, resourceKeyFactory),
            new DiagramCollaborationHandoffPolicy(roomManager, snapshotService, resourceKeyFactory)
        );
        final var runtimeSupportRegistry = new DefaultCollaborationRuntimeSupportRegistry(
            List.of(diagramRuntimeSupport)
        );
        final var loadCollaborationHandoffUseCase = new LoadCollaborationHandoffUseCase(runtimeSupportRegistry);
        final var sessionResolver = new DiagramWebSocketSessionResolver(
            resourceKeyFactory,
            new DiagramCollaborationSessionMetadataPolicy(resourceKeyFactory)
        );

        final var handlers = List.<DiagramMessageHandler>of(
            new SyncRelayMessageHandler(messageSender),
            new YjsUpdateMessageHandler(diagramRealtimeSessionUseCase, messageSender),
            new AwarenessMessageHandler(objectMapper, messageSender),
            new SnapshotRequestMessageHandler(
                new DiagramHandoffSnapshotResponder(loadCollaborationHandoffUseCase, messageSender, roomManager)
            ),
            new CompactedSnapshotMessageHandler(new ApplyDiagramCompactedSnapshotUseCase(roomManager, snapshotService)),
            new PresenceSnapshotRequestMessageHandler(diagramRealtimeSessionUseCase)
        );
        final var messageDispatcher = new DiagramWebSocketMessageDispatcher(handlers, writeAccessPolicy);
        final var inboundMessageContextFactory = new DiagramInboundMessageContextFactory(
            diagramSessionTransportUseCase,
            messageSender,
            sessionResolver
        );

        final var handler = new DiagramWebSocketHandler(
            properties,
            inboundMessageContextFactory,
            sessionLifecycle,
            messageDispatcher
        );
        messageDispatcher.initHandlerMap();
        return new Fixture(handler, roomManager, snapshotService, persisted);
    }

    private SessionProbe newSession(String sessionId, String userId, String loginId, String userName, Long diagramId)
        throws Exception {
        return newSession(sessionId, userId, loginId, userName, diagramId, 1);
    }

    private SessionProbe newSession(
        String sessionId,
        String userId,
        String loginId,
        String userName,
        Long diagramId,
        int version
    ) throws Exception {
        final var session = mock(WebSocketSession.class);
        final Map<String, Object> attributes = new ConcurrentHashMap<>();
        final var legacySession = new AuthenticatedSession(
            userId,
            loginId,
            userName,
            diagramId,
            Instant.now().plusSeconds(60),
            version
        );
        attributes.put(
            com.smarterd.collaboration.session.CollaborationAuthenticatedSession.SESSION_ATTR_KEY,
            legacySession.toCollaborationSession()
        );

        final var inbox = new CopyOnWriteArrayList<BinaryMessage>();
        final var open = new AtomicBoolean(true);

        when(session.getId()).thenReturn(sessionId);
        when(session.getAttributes()).thenReturn(attributes);
        when(session.isOpen()).thenAnswer((invocation) -> open.get());
        doAnswer((invocation) -> {
            open.set(false);
            return null;
        })
            .when(session)
            .close(any(CloseStatus.class));
        doAnswer((invocation) -> {
            open.set(false);
            return null;
        })
            .when(session)
            .close();

        doAnswer((invocation) -> {
            final var raw = (WebSocketMessage<?>) invocation.getArgument(0);
            if (raw instanceof BinaryMessage binaryMessage) {
                inbox.add(new BinaryMessage(messagePayload(binaryMessage)));
            }
            return null;
        })
            .when(session)
            .sendMessage(any());

        return new SessionProbe(session, inbox);
    }

    private byte messageType(BinaryMessage message) {
        return messagePayload(message)[0];
    }

    private byte[] messagePayload(BinaryMessage message) {
        final ByteBuffer payload = message.getPayload().asReadOnlyBuffer();
        final var bytes = new byte[payload.remaining()];
        payload.get(bytes);
        return bytes;
    }

    private Set<Byte> messageTypes(List<BinaryMessage> messages) {
        return messages.stream().map(this::messageType).collect(java.util.stream.Collectors.toSet());
    }

    private record Fixture(
        DiagramWebSocketHandler handler,
        DiagramRoomManager roomManager,
        DiagramSnapshotService snapshotService,
        AtomicReference<byte[]> persisted
    ) {}

    private record SessionProbe(WebSocketSession session, List<BinaryMessage> inbox) {
        void clearInbox() {
            inbox.clear();
        }
    }
}
