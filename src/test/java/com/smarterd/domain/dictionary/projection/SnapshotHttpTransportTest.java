package com.smarterd.domain.dictionary.projection;

import static org.assertj.core.api.Assertions.assertThat;

import com.smarterd.TestcontainersConfiguration;
import com.smarterd.domain.dictionary.entity.DictionarySet;
import com.smarterd.domain.dictionary.entity.Word;
import com.smarterd.domain.dictionary.repository.DictionarySetRepository;
import com.smarterd.domain.dictionary.repository.WordRepository;
import com.smarterd.domain.team.entity.Team;
import com.smarterd.domain.team.entity.TeamMember;
import com.smarterd.domain.team.entity.TeamMemberRole;
import com.smarterd.domain.team.repository.TeamMemberRepository;
import com.smarterd.domain.team.repository.TeamRepository;
import com.smarterd.domain.user.entity.User;
import com.smarterd.domain.user.repository.UserRepository;
import com.smarterd.domain.user.service.JwtTokenService;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.zip.GZIPInputStream;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Import;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * 재리뷰 항목 3: 실제 HTTP(Tomcat)에서 스냅샷이 gzip으로 압축되고, 약한 ETag로 304가 동작하는지 검증한다.
 *
 * <p>Tomcat은 강한 ETag가 있는 응답의 일반 gzip 압축을 건너뛰므로 설정값 검사만으로는 부족하다.</p>
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Import(TestcontainersConfiguration.class)
@Testcontainers(disabledWithoutDocker = true)
class SnapshotHttpTransportTest {

    @LocalServerPort
    private int port;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private TeamRepository teamRepository;

    @Autowired
    private TeamMemberRepository teamMemberRepository;

    @Autowired
    private DictionarySetRepository dictionarySetRepository;

    @Autowired
    private WordRepository wordRepository;

    @Autowired
    private JwtTokenService jwtTokenService;

    private final HttpClient client = HttpClient.newHttpClient();

    @Test
    @DisplayName("gzip 응답 + 약한 ETag, 그 ETag로 If-None-Match 하면 304")
    void snapshotIsGzippedAndRevalidatesWithWeakETag() throws Exception {
        final var suffix = UUID.randomUUID().toString().substring(0, 8);
        final var user = userRepository.save(new User("dp-http-" + suffix, "pw", "Http"));
        final var team = teamRepository.save(new Team("dp-http-team-" + suffix, user));
        teamMemberRepository.save(new TeamMember(team, user, TeamMemberRole.ADMIN));
        final var set = dictionarySetRepository.save(new DictionarySet("dp-http-set-" + suffix, null, team, false));
        for (var i = 0; i < 80; i++) {
            saveWord(team, set, "단어" + i, "word_" + i);
        }
        final var token = jwtTokenService.generateAccessToken(user.getLoginId());
        final var uri = URI.create(
            "http://localhost:" + port + "/api/teams/" + team.getId() + "/dictionary-sets/" + set.getId() + "/snapshot"
        );

        final var first = client.send(
            HttpRequest.newBuilder(uri)
                .header("Authorization", "Bearer " + token)
                .header("Accept-Encoding", "gzip")
                .GET()
                .build(),
            HttpResponse.BodyHandlers.ofByteArray()
        );

        assertThat(first.statusCode()).isEqualTo(200);
        assertThat(first.headers().firstValue("Content-Encoding")).contains("gzip");
        final var etag = first.headers().firstValue("ETag").orElseThrow();
        assertThat(etag).isEqualTo("W/\"" + set.getId() + ":0:1\"");
        assertThat(gunzip(first.body())).contains("\"word_79\"");

        final var second = client.send(
            HttpRequest.newBuilder(uri)
                .header("Authorization", "Bearer " + token)
                .header("Accept-Encoding", "gzip")
                .header("If-None-Match", etag)
                .GET()
                .build(),
            HttpResponse.BodyHandlers.ofByteArray()
        );

        assertThat(second.statusCode()).isEqualTo(304);
        assertThat(second.headers().firstValue("ETag")).contains(etag);
        assertThat(second.body()).isEmpty();
    }

    /**
     * 단어를 저장한다.
     *
     * @param team         팀
     * @param set          세트
     * @param logicalName  논리명
     * @param physicalName 물리명
     */
    private void saveWord(Team team, DictionarySet set, String logicalName, String physicalName) {
        wordRepository.save(
            Word.builder().logicalName(logicalName).physicalName(physicalName).team(team).dictionarySet(set).build()
        );
    }

    /**
     * gzip 본문을 푼다.
     *
     * @param body 압축 본문
     * @return 문자열
     * @throws IOException 해제 실패
     */
    private static String gunzip(byte[] body) throws IOException {
        try (var in = new GZIPInputStream(new ByteArrayInputStream(body))) {
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
    }
}
