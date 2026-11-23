package com.smarterd.domain.dictionary.projection;

import com.smarterd.TestcontainersConfiguration;
import com.smarterd.domain.dictionary.entity.DictionarySet;
import com.smarterd.domain.dictionary.entity.Domain;
import com.smarterd.domain.dictionary.entity.Term;
import com.smarterd.domain.dictionary.entity.Word;
import com.smarterd.domain.dictionary.repository.DictionarySetRepository;
import com.smarterd.domain.dictionary.repository.DomainRepository;
import com.smarterd.domain.dictionary.repository.TermRepository;
import com.smarterd.domain.dictionary.repository.WordRepository;
import com.smarterd.domain.team.entity.Team;
import com.smarterd.domain.team.entity.TeamMember;
import com.smarterd.domain.team.entity.TeamMemberRole;
import com.smarterd.domain.team.repository.TeamMemberRepository;
import com.smarterd.domain.team.repository.TeamRepository;
import com.smarterd.domain.user.entity.User;
import com.smarterd.domain.user.repository.UserRepository;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * 사전 투영 전환(Phase A) 통합 테스트 공통 기반.
 *
 * <p>모든 하위 테스트가 같은 Spring 컨텍스트(같은 Testcontainers PostgreSQL)를 재사용하도록 설정을 한곳에 둔다.
 * 테스트끼리 데이터가 섞이지 않게 시드마다 고유 접미사를 쓴다. 동시성 테스트가 실제 커밋을 봐야 하므로
 * 테스트 트랜잭션 롤백은 쓰지 않는다.</p>
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
@Testcontainers(disabledWithoutDocker = true)
public abstract class DictionaryIntegrationTestSupport {

    @Autowired
    protected UserRepository userRepository;

    @Autowired
    protected TeamRepository teamRepository;

    @Autowired
    protected TeamMemberRepository teamMemberRepository;

    @Autowired
    protected DictionarySetRepository dictionarySetRepository;

    @Autowired
    protected TermRepository termRepository;

    @Autowired
    protected DomainRepository domainRepository;

    @Autowired
    protected WordRepository wordRepository;

    @Autowired
    protected JdbcTemplate jdbcTemplate;

    /**
     * 팀(ADMIN/MEMBER/VIEWER), 다른 팀 사용자, 사전 세트를 만든다.
     *
     * @return 시드
     */
    protected Seed seed() {
        final var suffix = UUID.randomUUID().toString().substring(0, 8);
        final var admin = userRepository.save(new User("dp-admin-" + suffix, "pw", "Admin"));
        final var member = userRepository.save(new User("dp-member-" + suffix, "pw", "Member"));
        final var viewer = userRepository.save(new User("dp-viewer-" + suffix, "pw", "Viewer"));
        final var outsider = userRepository.save(new User("dp-outsider-" + suffix, "pw", "Outsider"));
        final var team = teamRepository.save(new Team("dp-team-" + suffix, admin));
        teamMemberRepository.save(new TeamMember(team, admin, TeamMemberRole.ADMIN));
        teamMemberRepository.save(new TeamMember(team, member, TeamMemberRole.MEMBER));
        teamMemberRepository.save(new TeamMember(team, viewer, TeamMemberRole.VIEWER));
        final var otherTeam = teamRepository.save(new Team("dp-other-" + suffix, outsider));
        teamMemberRepository.save(new TeamMember(otherTeam, outsider, TeamMemberRole.ADMIN));
        final var set = dictionarySetRepository.save(new DictionarySet("dp-set-" + suffix, null, team, false));
        return new Seed(
            admin.getLoginId(),
            member.getLoginId(),
            viewer.getLoginId(),
            outsider.getLoginId(),
            team,
            set,
            Objects.requireNonNull(team.getId()),
            Objects.requireNonNull(set.getId())
        );
    }

    /**
     * 서비스 검증을 거치지 않고 단어를 직접 저장한다.
     *
     * @param seed         시드
     * @param logicalName  논리명
     * @param physicalName 물리명
     * @return 저장된 단어
     */
    protected Word saveWord(Seed seed, String logicalName, String physicalName) {
        return wordRepository.save(
            Word.builder()
                .logicalName(logicalName)
                .physicalName(physicalName)
                .team(seed.team())
                .dictionarySet(seed.set())
                .build()
        );
    }

    /**
     * 서비스 검증을 거치지 않고 도메인을 직접 저장한다.
     *
     * @param seed         시드
     * @param logicalName  논리명
     * @param physicalType 물리 타입
     * @return 저장된 도메인
     */
    protected Domain saveDomain(Seed seed, String logicalName, String physicalType) {
        return domainRepository.save(
            Domain.builder()
                .logicalName(logicalName)
                .physicalType(physicalType)
                .team(seed.team())
                .dictionarySet(seed.set())
                .build()
        );
    }

    /**
     * 서비스 검증을 거치지 않고 용어를 직접 저장한다 (기존 불일치 데이터 재현용).
     *
     * @param seed         시드
     * @param logicalName  논리명
     * @param physicalName 물리명
     * @param domain       도메인 (nullable)
     * @return 저장된 용어
     */
    protected Term saveTerm(Seed seed, String logicalName, String physicalName, Domain domain) {
        return termRepository.save(
            Term.builder()
                .logicalName(logicalName)
                .physicalName(physicalName)
                .team(seed.team())
                .dictionarySet(seed.set())
                .domain(domain)
                .build()
        );
    }

    /**
     * 다른 세션이 행 잠금을 기다릴 때까지 기다린다.
     */
    protected void waitUntilSomeoneWaitsOnLock() throws InterruptedException {
        for (var i = 0; i < 100; i++) {
            final var waiting = jdbcTemplate.queryForObject(
                "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
                Long.class
            );
            if (waiting != null && waiting > 0) {
                return;
            }
            Thread.sleep(50);
        }
        throw new IllegalStateException("deletion never waited on a lock");
    }

    /**
     * 래치를 기다린다.
     *
     * @param latch 래치
     */
    protected static void await(CountDownLatch latch) {
        try {
            if (!latch.await(20, TimeUnit.SECONDS)) {
                throw new IllegalStateException("latch timeout");
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(e);
        }
    }

    /**
     * 통합 테스트 시드.
     *
     * @param adminLogin    ADMIN loginId
     * @param memberLogin   MEMBER loginId
     * @param viewerLogin   VIEWER loginId
     * @param outsiderLogin 다른 팀 ADMIN loginId
     * @param team          팀
     * @param set           사전 세트
     * @param teamId        팀 ID
     * @param setId         사전 세트 ID
     */
    protected record Seed(
        String adminLogin,
        String memberLogin,
        String viewerLogin,
        String outsiderLogin,
        Team team,
        DictionarySet set,
        Long teamId,
        Long setId
    ) {}
}
