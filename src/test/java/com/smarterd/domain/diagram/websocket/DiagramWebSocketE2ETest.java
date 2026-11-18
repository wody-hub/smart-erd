package com.smarterd.domain.diagram.websocket;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smarterd.TestcontainersConfiguration;
import com.smarterd.api.team.dto.UpdateMemberRoleRequest;
import com.smarterd.domain.common.exception.DomainAccessDeniedException;
import com.smarterd.domain.common.exception.EntityNotFoundException;
import com.smarterd.domain.diagram.entity.Diagram;
import com.smarterd.domain.diagram.repository.DiagramRepository;
import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateFormat;
import com.smarterd.domain.diagram.websocket.relay.DiagramMessageTypes;
import com.smarterd.domain.diagram.websocket.session.DiagramWriteAccessResolver;
import com.smarterd.domain.diagram.websocket.session.WriteAccessVerdict;
import com.smarterd.domain.diagram.websocket.ticket.WsTicketService;
import com.smarterd.domain.project.entity.Project;
import com.smarterd.domain.project.repository.ProjectRepository;
import com.smarterd.domain.team.entity.Team;
import com.smarterd.domain.team.entity.TeamMember;
import com.smarterd.domain.team.entity.TeamMemberRole;
import com.smarterd.domain.team.event.TeamMembershipChangedEvent;
import com.smarterd.domain.team.repository.TeamMemberRepository;
import com.smarterd.domain.team.repository.TeamRepository;
import com.smarterd.domain.team.service.TeamService;
import com.smarterd.domain.user.entity.User;
import com.smarterd.domain.user.repository.UserRepository;
import java.net.URI;
import java.time.Duration;
import java.util.HexFormat;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Import;
import org.springframework.lang.NonNull;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.web.socket.BinaryMessage;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.WebSocketHandler;
import org.springframework.web.socket.WebSocketHttpHeaders;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.client.standard.StandardWebSocketClient;
import org.springframework.web.socket.handler.BinaryWebSocketHandler;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * 실제 WebSocket 엔드포인트 + ticket 핸드셰이크를 포함한 E2E 테스트.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Import(TestcontainersConfiguration.class)
@Testcontainers(disabledWithoutDocker = true)
@RecordApplicationEvents
class DiagramWebSocketE2ETest {

    @LocalServerPort
    private int port;

    @Autowired
    private WsTicketService wsTicketService;

    @Autowired
    private TeamService teamService;

    @Autowired
    private DiagramWriteAccessResolver writeAccessResolver;

    @Autowired
    private ApplicationEvents applicationEvents;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private TeamRepository teamRepository;

    @Autowired
    private TeamMemberRepository teamMemberRepository;

    @Autowired
    private ProjectRepository projectRepository;

    @Autowired
    private DiagramRepository diagramRepository;

    /** 실제 Yjs(Y.Map set) update. 철회 전에 허용되어 영속화되어야 하는 변경 (clientID=1, "allowed"="ok"). */
    private static final byte[] UPDATE_ALLOWED = HexFormat.of().parseHex(
        "010101002801016d07616c6c6f7765640177026f6b00"
    );

    /** 실제 Yjs(Y.Map set) update. 권한 없는 사용자가 보내 relay/영속화되면 안 되는 변경 (clientID=2, "denied"="no"). */
    private static final byte[] UPDATE_DENIED = HexFormat.of().parseHex("010102002801016d0664656e6965640177026e6f00");

    private final StandardWebSocketClient webSocketClient = new StandardWebSocketClient();

    private final BlockingQueue<WebSocketSession> openedSessions = new LinkedBlockingQueue<>();

    @AfterEach
    void tearDown() {
        while (!openedSessions.isEmpty()) {
            final var session = openedSessions.poll();
            if (session == null) {
                continue;
            }
            try {
                if (session.isOpen()) {
                    session.close(Objects.requireNonNull(CloseStatus.NORMAL));
                }
            } catch (Exception ignored) {
                // 테스트 정리 중 예외는 무시
            }
        }
    }

    @Test
    @DisplayName("E2E - MEMBER와 ADMIN이 연결하면 YJS_UPDATE가 상대 세션으로 relay된다")
    void relayBetweenTwoClients() throws Exception {
        // given - 실제 DB의 팀 구성원(MEMBER, ADMIN)과 실제 티켓 발급 경로
        final var seed = seedDiagram();
        final var diagramId = seed.diagramId();

        final var c1 = new CollectingBinaryHandler();
        final var c2 = new CollectingBinaryHandler();
        final var s1 = connect(diagramId, issueRealTicket(seed.memberLogin(), diagramId), c1);
        final var s2 = connect(diagramId, issueRealTicket(seed.adminLogin(), diagramId), c2);
        openedSessions.offer(s1);
        openedSessions.offer(s2);
        c1.clear();
        c2.clear();

        final var update = withType(DiagramMessageTypes.MSG_YJS_UPDATE, UPDATE_ALLOWED);

        // when
        s1.sendMessage(new BinaryMessage(update));

        // then
        final var relayed = c2.awaitMessageOfType(DiagramMessageTypes.MSG_YJS_UPDATE, Duration.ofSeconds(3));
        assertThat(relayed).isNotNull();
        assertThat(relayed).isEqualTo(update);
    }

    @Test
    @DisplayName("E2E - VIEWER의 YJS_UPDATE/SYNC_STEP2는 relay되지 않고 연결은 유지되며 읽기 메시지는 통과한다")
    void viewerWritesAreDroppedButConnectionAndReadsSurvive() throws Exception {
        // given
        final var seed = seedDiagram();
        final var diagramId = seed.diagramId();
        final var viewerHandler = new CollectingBinaryHandler();
        final var memberHandler = new CollectingBinaryHandler();
        final var viewer = connect(diagramId, issueRealTicket(seed.viewerLogin(), diagramId), viewerHandler);
        final var member = connect(diagramId, issueRealTicket(seed.memberLogin(), diagramId), memberHandler);
        openedSessions.offer(viewer);
        openedSessions.offer(member);
        viewerHandler.clear();
        memberHandler.clear();

        // when - VIEWER가 쓰기 타입 2개 뒤에 읽기 타입(SYNC_STEP1)을 보낸다 (순서가 보장되는 한 연결)
        viewer.sendMessage(new BinaryMessage(withType(DiagramMessageTypes.MSG_YJS_UPDATE, UPDATE_DENIED)));
        viewer.sendMessage(new BinaryMessage(withType(DiagramMessageTypes.MSG_SYNC_STEP2, UPDATE_DENIED)));
        viewer.sendMessage(new BinaryMessage(new byte[] { DiagramMessageTypes.MSG_SYNC_STEP1, 0x03 }));

        // then - 뒤의 읽기 메시지는 도착하므로, 앞의 쓰기 메시지가 relay되었다면 이미 수신되어 있어야 한다
        assertThat(
            memberHandler.awaitMessageOfType(DiagramMessageTypes.MSG_SYNC_STEP1, Duration.ofSeconds(3))
        ).isNotNull();
        assertThat(memberHandler.count(DiagramMessageTypes.MSG_YJS_UPDATE)).isZero();
        assertThat(memberHandler.count(DiagramMessageTypes.MSG_SYNC_STEP2)).isZero();
        assertThat(viewer.isOpen()).isTrue();

        // and - MEMBER의 변경은 VIEWER에게 정상 전달된다
        final var update = withType(DiagramMessageTypes.MSG_YJS_UPDATE, UPDATE_ALLOWED);
        member.sendMessage(new BinaryMessage(update));
        assertThat(
            viewerHandler.awaitMessageOfType(DiagramMessageTypes.MSG_YJS_UPDATE, Duration.ofSeconds(3))
        ).isEqualTo(update);
    }

    @Test
    @DisplayName("E2E - 연결된 MEMBER가 VIEWER로 강등되면 이후 쓰기는 relay되지 않고 DB snapshot에도 반영되지 않는다")
    void memberDemotedWhileConnected_writesDroppedAndSnapshotUnchanged() throws Exception {
        final var seed = seedDiagram();

        assertRevokedMemberCannotWrite(seed, () ->
            teamService.updateMemberRole(
                seed.adminLogin(),
                seed.teamId(),
                Long.valueOf(seed.memberId()),
                new UpdateMemberRoleRequest(TeamMemberRole.VIEWER)
            )
        );
    }

    @Test
    @DisplayName("E2E - 연결된 MEMBER가 팀에서 제거되면 이후 쓰기는 relay되지 않고 DB snapshot에도 반영되지 않는다")
    void memberRemovedWhileConnected_writesDroppedAndSnapshotUnchanged() throws Exception {
        final var seed = seedDiagram();

        assertRevokedMemberCannotWrite(seed, () ->
            teamService.removeMember(seed.adminLogin(), seed.teamId(), Long.valueOf(seed.memberId()))
        );
    }

    @Test
    @DisplayName("E2E - 한번 사용된 ticket은 재사용할 수 없다")
    void consumedTicketCannotBeReused() throws Exception {
        // given
        final var seed = seedDiagram();
        final var diagramId = seed.diagramId();
        final var ticket = issueRealTicket(seed.memberLogin(), diagramId);
        final var c1 = new CollectingBinaryHandler();
        final var s1 = connect(diagramId, ticket, c1);
        openedSessions.offer(s1);

        // when & then
        assertThatThrownBy(() -> connect(diagramId, ticket, new CollectingBinaryHandler())).isInstanceOfAny(
            ExecutionException.class,
            RuntimeException.class
        );
    }

    @Test
    @DisplayName("E2E - ticket의 diagramId와 접속 경로 diagramId가 다르면 핸드셰이크가 거부된다")
    void diagramIdMismatchHandshakeRejected() {
        // given
        final var seed = seedDiagram();
        final var connectDiagramId = seed.diagramId() + 1_000L;
        final var ticket = issueRealTicket(seed.memberLogin(), seed.diagramId());

        // when & then
        assertThatThrownBy(() -> connect(connectDiagramId, ticket, new CollectingBinaryHandler())).isInstanceOfAny(
            ExecutionException.class,
            RuntimeException.class
        );
    }

    @Test
    @DisplayName("E2E - 다른 팀 사용자와 존재하지 않는 대상에게는 실제 발급 경로에서 ticket을 발급하지 않는다")
    void ticketIssuance_rejectsOutsiderAndUnknownTargets() {
        final var seed = seedDiagram();

        assertThatThrownBy(() ->
            wsTicketService.issueVerifiedTicket(seed.outsiderLogin(), seed.diagramId(), 1)
        ).isInstanceOf(DomainAccessDeniedException.class);
        assertThatThrownBy(() ->
            wsTicketService.issueVerifiedTicket("no-such-user-" + seed.diagramId(), seed.diagramId(), 1)
        ).isInstanceOf(EntityNotFoundException.class);
        assertThatThrownBy(() ->
            wsTicketService.issueVerifiedTicket(seed.memberLogin(), Long.MAX_VALUE - 1, 1)
        ).isInstanceOf(EntityNotFoundException.class);
        // VIEWER는 읽기 연결을 위해 발급은 받는다 (쓰기는 메시지 단계에서 거부)
        assertThat(wsTicketService.issueVerifiedTicket(seed.viewerLogin(), seed.diagramId(), 1).ticket()).isNotBlank();
    }

    @Test
    @DisplayName("E2E - 단일 SELECT 조회기는 역할별 결과가 REST의 verifyEditable과 일치하고 팀 ID를 돌려준다")
    void writeAccessResolver_matchesRestEditableRule() {
        final var seed = seedDiagram();
        final var team = teamRepository.findById(seed.teamId()).orElseThrow();

        for (final var login : List.of(seed.adminLogin(), seed.memberLogin(), seed.viewerLogin())) {
            final var user = userRepository.findByLoginId(login).orElseThrow();
            final var restEditable = isRestEditable(team, user);
            final var verdict = writeAccessResolver.resolve(seed.diagramId(), String.valueOf(user.getId()));
            assertThat(verdict.writable()).as(login).isEqualTo(restEditable);
            assertThat(verdict.teamId()).as(login).isEqualTo(seed.teamId());
        }
        final var outsider = userRepository.findByLoginId(seed.outsiderLogin()).orElseThrow();
        final var outsiderVerdict = writeAccessResolver.resolve(seed.diagramId(), String.valueOf(outsider.getId()));
        assertThat(outsiderVerdict.writable()).isFalse();
        assertThat(outsiderVerdict.teamId()).isEqualTo(seed.teamId());
        assertThat(writeAccessResolver.resolve(Long.MAX_VALUE - 1, seed.memberId())).isEqualTo(
            WriteAccessVerdict.DENIED_UNKNOWN_DIAGRAM
        );
        assertThat(writeAccessResolver.resolve(seed.diagramId(), "not-a-number").writable()).isFalse();
    }

    @Test
    @DisplayName("E2E - 역할이 실제로 바뀔 때만 멤버십 변경 이벤트가 발행된다 (무변경 요청은 발행하지 않는다)")
    void roleChangeEvent_publishedOnlyWhenRoleActuallyChanges() {
        final var seed = seedDiagram();
        final var memberId = Long.valueOf(seed.memberId());

        teamService.updateMemberRole(
            seed.adminLogin(),
            seed.teamId(),
            memberId,
            new UpdateMemberRoleRequest(TeamMemberRole.MEMBER)
        );
        assertThat(applicationEvents.stream(TeamMembershipChangedEvent.class)).isEmpty();

        teamService.updateMemberRole(
            seed.adminLogin(),
            seed.teamId(),
            memberId,
            new UpdateMemberRoleRequest(TeamMemberRole.VIEWER)
        );
        assertThat(applicationEvents.stream(TeamMembershipChangedEvent.class).toList()).containsExactly(
            new TeamMembershipChangedEvent(seed.teamId())
        );
    }

    private boolean isRestEditable(Team team, User user) {
        try {
            teamService.verifyEditable(team, user);
            return true;
        } catch (DomainAccessDeniedException e) {
            return false;
        }
    }

    /**
     * 연결된 MEMBER의 권한을 철회한 뒤 쓰기가 relay와 DB 영속화 모두에서 차단되는지 확인한다.
     *
     * <p>철회 전 유효한 update 1건은 정상 반영되어야 하고(대조군), 철회 후 유효한 Yjs update는
     * YJS_UPDATE와 SYNC_STEP2 두 경로 모두 peer에 relay되지 않으며, 마지막 세션 퇴장 flush 후
     * DB의 ydoc_snapshot에는 대조군 update 1건만 있어야 한다.</p>
     *
     * @param seed 시드 데이터
     * @param revoke 권한 철회 동작(실제 TeamService 호출)
     */
    private void assertRevokedMemberCannotWrite(SeededDiagram seed, Runnable revoke) throws Exception {
        final var diagramId = seed.diagramId();
        final var memberHandler = new CollectingBinaryHandler();
        final var peerHandler = new CollectingBinaryHandler();
        final var member = connect(diagramId, issueRealTicket(seed.memberLogin(), diagramId), memberHandler);
        final var peer = connect(diagramId, issueRealTicket(seed.adminLogin(), diagramId), peerHandler);
        openedSessions.offer(member);
        openedSessions.offer(peer);
        memberHandler.clear();
        peerHandler.clear();

        // 대조군: 철회 전에는 쓰기가 relay된다
        member.sendMessage(new BinaryMessage(withType(DiagramMessageTypes.MSG_YJS_UPDATE, UPDATE_ALLOWED)));
        assertThat(
            peerHandler.awaitMessageOfType(DiagramMessageTypes.MSG_YJS_UPDATE, Duration.ofSeconds(3))
        ).isNotNull();

        // when - 연결을 유지한 채 권한 철회, 이어서 쓰기 2종 + 순서 표식(읽기 타입)
        revoke.run();
        member.sendMessage(new BinaryMessage(withType(DiagramMessageTypes.MSG_YJS_UPDATE, UPDATE_DENIED)));
        member.sendMessage(new BinaryMessage(withType(DiagramMessageTypes.MSG_SYNC_STEP2, UPDATE_DENIED)));
        member.sendMessage(new BinaryMessage(new byte[] { DiagramMessageTypes.MSG_SYNC_STEP1, 0x07 }));

        // then - relay 차단 (표식이 도착했으므로 앞선 메시지가 relay되었다면 이미 수신되어 있다)
        assertThat(
            peerHandler.awaitMessageOfType(DiagramMessageTypes.MSG_SYNC_STEP1, Duration.ofSeconds(3))
        ).isNotNull();
        assertThat(peerHandler.count(DiagramMessageTypes.MSG_YJS_UPDATE)).isEqualTo(1);
        assertThat(peerHandler.count(DiagramMessageTypes.MSG_SYNC_STEP2)).isZero();

        // then - DB 영속화 차단: 마지막 세션이 나가면 누적 update가 flush된다
        member.close(Objects.requireNonNull(CloseStatus.NORMAL));
        peer.close(Objects.requireNonNull(CloseStatus.NORMAL));
        final var persisted = awaitPersistedSnapshot(diagramId);
        assertThat(YjsUpdateFormat.decode(persisted)).hasSize(1).first().isEqualTo(UPDATE_ALLOWED);
    }

    private byte[] awaitPersistedSnapshot(Long diagramId) throws InterruptedException {
        final var deadlineNanos = System.nanoTime() + Duration.ofSeconds(8).toNanos();
        while (System.nanoTime() < deadlineNanos) {
            final var snapshot = diagramRepository.findYdocSnapshotById(diagramId).orElse(new byte[0]);
            if (snapshot.length > 0) {
                return snapshot;
            }
            Thread.sleep(50);
        }
        throw new AssertionError("마지막 세션 퇴장 후 snapshot flush가 확인되지 않았다 (diagramId=" + diagramId + ")");
    }

    private static byte[] withType(byte messageType, byte[] update) {
        final var message = new byte[update.length + 1];
        message[0] = messageType;
        System.arraycopy(update, 0, message, 1, update.length);
        return message;
    }

    /**
     * 실제 DB에 팀(ADMIN/MEMBER/VIEWER 구성원), 프로젝트, 다이어그램과 다른 팀의 외부인을 시드한다.
     *
     * @return 시드된 식별자 묶음
     */
    private SeededDiagram seedDiagram() {
        final var suffix = UUID.randomUUID().toString().substring(0, 8);
        final var admin = userRepository.save(new User("e2e-admin-" + suffix, "pw", "Admin"));
        final var member = userRepository.save(new User("e2e-member-" + suffix, "pw", "Member"));
        final var viewer = userRepository.save(new User("e2e-viewer-" + suffix, "pw", "Viewer"));
        final var outsider = userRepository.save(new User("e2e-outsider-" + suffix, "pw", "Outsider"));
        final var team = teamRepository.save(new Team("e2e-team-" + suffix, admin));
        teamMemberRepository.save(new TeamMember(team, admin, TeamMemberRole.ADMIN));
        teamMemberRepository.save(new TeamMember(team, member, TeamMemberRole.MEMBER));
        teamMemberRepository.save(new TeamMember(team, viewer, TeamMemberRole.VIEWER));
        final var otherTeam = teamRepository.save(new Team("e2e-other-team-" + suffix, outsider));
        teamMemberRepository.save(new TeamMember(otherTeam, outsider, TeamMemberRole.ADMIN));
        final var project = projectRepository.save(new Project("e2e-project", null, team));
        final var diagram = diagramRepository.save(new Diagram("e2e-diagram", null, project, "{}", null));
        return new SeededDiagram(
            team.getId(),
            diagram.getId(),
            admin.getLoginId(),
            member.getLoginId(),
            viewer.getLoginId(),
            outsider.getLoginId(),
            String.valueOf(member.getId())
        );
    }

    private record SeededDiagram(
        Long teamId,
        Long diagramId,
        String adminLogin,
        String memberLogin,
        String viewerLogin,
        String outsiderLogin,
        String memberId
    ) {}

    /**
     * 운영과 같은 발급 경로({@link WsTicketService})로 ticket을 발급한다. 저장소 직접 주입을 쓰지 않는다.
     *
     * @param loginId 발급 대상 로그인 ID
     * @param diagramId 접속 대상 다이어그램 ID
     * @return 일회용 ticket
     */
    private String issueRealTicket(String loginId, Long diagramId) {
        return wsTicketService.issueVerifiedTicket(loginId, diagramId, 1).ticket();
    }

    private WebSocketSession connect(Long diagramId, String ticket, @NonNull WebSocketHandler handler)
        throws Exception {
        final var headers = new WebSocketHttpHeaders();
        headers.setOrigin("http://localhost:4503");
        final var uri = Objects.requireNonNull(
            URI.create("ws://localhost:" + port + "/ws/diagram/" + diagramId + "?ticket=" + ticket)
        );
        return webSocketClient.execute(handler, headers, uri).get(5, TimeUnit.SECONDS);
    }

    private static final class CollectingBinaryHandler extends BinaryWebSocketHandler {

        private final BlockingQueue<byte[]> inbox = new LinkedBlockingQueue<>();

        /** 수신한 모든 메시지 타입(소비 여부와 무관). */
        private final List<Byte> seenTypes = new CopyOnWriteArrayList<>();

        @Override
        protected void handleBinaryMessage(@NonNull WebSocketSession session, @NonNull BinaryMessage message) {
            final var bytes = extract(message);
            if (bytes.length > 0) {
                seenTypes.add(bytes[0]);
            }
            inbox.offer(bytes);
        }

        byte[] awaitMessageOfType(byte messageType, Duration timeout) throws InterruptedException {
            final var deadlineNanos = System.nanoTime() + timeout.toNanos();
            while (System.nanoTime() < deadlineNanos) {
                final var remaining = deadlineNanos - System.nanoTime();
                final var next = inbox.poll(Math.max(1, remaining), TimeUnit.NANOSECONDS);
                if (next == null) {
                    continue;
                }
                if (next.length > 0 && next[0] == messageType) {
                    return next;
                }
            }
            return null;
        }

        void clear() {
            inbox.clear();
            seenTypes.clear();
        }

        /** clear 이후 수신한 해당 타입 메시지 수(소비 여부와 무관). */
        long count(byte messageType) {
            return seenTypes
                .stream()
                .filter((type) -> type == messageType)
                .count();
        }

        private byte[] extract(BinaryMessage message) {
            final var buffer = message.getPayload().asReadOnlyBuffer();
            final var out = new byte[buffer.remaining()];
            buffer.get(out);
            return out;
        }
    }
}
