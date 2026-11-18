package com.smarterd.domain.diagram.websocket;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smarterd.TestcontainersConfiguration;
import com.smarterd.domain.diagram.entity.Diagram;
import com.smarterd.domain.diagram.repository.DiagramRepository;
import com.smarterd.domain.diagram.websocket.relay.DiagramMessageTypes;
import com.smarterd.domain.diagram.websocket.ticket.TicketData;
import com.smarterd.domain.diagram.websocket.ticket.WsTicketStore;
import com.smarterd.domain.project.entity.Project;
import com.smarterd.domain.project.repository.ProjectRepository;
import com.smarterd.domain.team.entity.Team;
import com.smarterd.domain.team.entity.TeamMember;
import com.smarterd.domain.team.entity.TeamMemberRole;
import com.smarterd.domain.team.repository.TeamMemberRepository;
import com.smarterd.domain.team.repository.TeamRepository;
import com.smarterd.domain.user.entity.User;
import com.smarterd.domain.user.repository.UserRepository;
import java.net.URI;
import java.time.Duration;
import java.time.Instant;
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
class DiagramWebSocketE2ETest {

    @LocalServerPort
    private int port;

    @Autowired
    private WsTicketStore wsTicketStore;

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
        // given - 실제 DB의 팀 구성원(MEMBER, ADMIN)
        final var seed = seedDiagram();
        final var diagramId = seed.diagramId();
        final var ticket1 = issueTicket(seed.memberId(), "member", "Member", diagramId);
        final var ticket2 = issueTicket(seed.adminId(), "admin", "Admin", diagramId);

        final var c1 = new CollectingBinaryHandler();
        final var c2 = new CollectingBinaryHandler();

        final var s1 = connect(diagramId, ticket1, c1);
        final var s2 = connect(diagramId, ticket2, c2);
        openedSessions.offer(s1);
        openedSessions.offer(s2);

        c1.clear();
        c2.clear();

        final var update = new byte[] { DiagramMessageTypes.MSG_YJS_UPDATE, 0x21, 0x22, 0x23 };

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
        final var viewer = connect(
            diagramId,
            issueTicket(seed.viewerId(), "viewer", "Viewer", diagramId),
            viewerHandler
        );
        final var member = connect(
            diagramId,
            issueTicket(seed.memberId(), "member", "Member", diagramId),
            memberHandler
        );
        openedSessions.offer(viewer);
        openedSessions.offer(member);
        viewerHandler.clear();
        memberHandler.clear();

        // when - VIEWER가 쓰기 타입 2개 뒤에 읽기 타입(SYNC_STEP1)을 보낸다 (순서가 보장되는 한 연결)
        viewer.sendMessage(new BinaryMessage(new byte[] { DiagramMessageTypes.MSG_YJS_UPDATE, 0x01 }));
        viewer.sendMessage(new BinaryMessage(new byte[] { DiagramMessageTypes.MSG_SYNC_STEP2, 0x02 }));
        viewer.sendMessage(new BinaryMessage(new byte[] { DiagramMessageTypes.MSG_SYNC_STEP1, 0x03 }));

        // then - 뒤의 읽기 메시지는 도착하므로, 앞의 쓰기 메시지가 relay되었다면 이미 큐에 들어 있어야 한다
        assertThat(
            memberHandler.awaitMessageOfType(DiagramMessageTypes.MSG_SYNC_STEP1, Duration.ofSeconds(3))
        ).isNotNull();
        assertThat(memberHandler.received()).doesNotContain(DiagramMessageTypes.MSG_YJS_UPDATE);
        assertThat(memberHandler.received()).doesNotContain(DiagramMessageTypes.MSG_SYNC_STEP2);
        assertThat(viewer.isOpen()).isTrue();

        // and - MEMBER의 변경은 VIEWER에게 정상 전달된다
        final var update = new byte[] { DiagramMessageTypes.MSG_YJS_UPDATE, 0x31 };
        member.sendMessage(new BinaryMessage(update));
        assertThat(
            viewerHandler.awaitMessageOfType(DiagramMessageTypes.MSG_YJS_UPDATE, Duration.ofSeconds(3))
        ).isEqualTo(update);
    }

    @Test
    @DisplayName("E2E - 한번 사용된 ticket은 재사용할 수 없다")
    void consumedTicketCannotBeReused() throws Exception {
        // given
        final var diagramId = 200L;
        final var ticket = issueTicket("u1", "login1", "User 1", diagramId);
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
        final var ticketDiagramId = 300L;
        final var connectDiagramId = 301L;
        final var ticket = issueTicket("u1", "login1", "User 1", ticketDiagramId);

        // when & then
        assertThatThrownBy(() -> connect(connectDiagramId, ticket, new CollectingBinaryHandler())).isInstanceOfAny(
            ExecutionException.class,
            RuntimeException.class
        );
    }

    /**
     * 실제 DB에 팀(ADMIN/MEMBER/VIEWER 구성원), 프로젝트, 다이어그램을 시드한다.
     *
     * @return 시드된 식별자 묶음
     */
    private SeededDiagram seedDiagram() {
        final var suffix = UUID.randomUUID().toString().substring(0, 8);
        final var admin = userRepository.save(new User("e2e-admin-" + suffix, "pw", "Admin"));
        final var member = userRepository.save(new User("e2e-member-" + suffix, "pw", "Member"));
        final var viewer = userRepository.save(new User("e2e-viewer-" + suffix, "pw", "Viewer"));
        final var team = teamRepository.save(new Team("e2e-team-" + suffix, admin));
        teamMemberRepository.save(new TeamMember(team, admin, TeamMemberRole.ADMIN));
        teamMemberRepository.save(new TeamMember(team, member, TeamMemberRole.MEMBER));
        teamMemberRepository.save(new TeamMember(team, viewer, TeamMemberRole.VIEWER));
        final var project = projectRepository.save(new Project("e2e-project", null, team));
        final var diagram = diagramRepository.save(new Diagram("e2e-diagram", null, project, "{}", null));
        return new SeededDiagram(
            diagram.getId(),
            String.valueOf(admin.getId()),
            String.valueOf(member.getId()),
            String.valueOf(viewer.getId())
        );
    }

    private record SeededDiagram(Long diagramId, String adminId, String memberId, String viewerId) {}

    private String issueTicket(String userId, String loginId, String userName, Long diagramId) {
        final var ticket = UUID.randomUUID().toString();
        final var ttl = Duration.ofMinutes(2);
        final var data = new TicketData(userId, loginId, userName, diagramId, Instant.now().plus(ttl), 1);
        wsTicketStore.issueTicketAtomically(ticket, data, ttl, 10);
        return ticket;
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
        }

        /** 지금까지 수신한 메시지 타입 목록. */
        List<Byte> received() {
            return List.copyOf(seenTypes);
        }

        private byte[] extract(BinaryMessage message) {
            final var buffer = message.getPayload().asReadOnlyBuffer();
            final var out = new byte[buffer.remaining()];
            buffer.get(out);
            return out;
        }
    }
}
