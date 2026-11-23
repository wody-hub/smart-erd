package com.smarterd.domain.dictionary.projection;

import static org.assertj.core.api.Assertions.assertThat;

import com.smarterd.domain.dictionary.entity.DictionarySet;
import com.smarterd.domain.dictionary.entity.Domain;
import com.smarterd.domain.dictionary.entity.Term;
import com.smarterd.domain.dictionary.service.DictionaryChangeRecorder;
import com.smarterd.domain.dictionary.service.DictionarySetMigrationService;
import com.smarterd.domain.dictionary.service.DictionarySetService;
import com.smarterd.domain.dictionary.service.DomainStartupBackfillService;
import com.smarterd.domain.team.service.TeamService;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.DefaultApplicationArguments;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 재리뷰 항목 1·2: 남은 잠금 순서. 전체 순서는 팀 행 → 세트 행(ID 오름차순) → 자식 행이다.
 * 기동 보정·레거시 이관은 세트를 먼저 잠가야 하고, 세트 생성은 팀 삭제와 팀 행에서 직렬화돼야 한다.
 */
class ResidualLockOrderTest extends DictionaryIntegrationTestSupport {

    @Autowired
    private DomainStartupBackfillService backfillService;

    @Autowired
    private DictionarySetMigrationService migrationService;

    @Autowired
    private DictionarySetService dictionarySetService;

    @Autowired
    private DictionaryChangeRecorder changeRecorder;

    @Autowired
    private TeamService teamService;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Test
    @DisplayName("기동 보정: 세트 A(낮은 ID)를 잡은 팀 삭제형 작업이 이어서 B를 잠가도 교착하지 않는다")
    void startupBackfillDoesNotLockSetsOutOfOrder() throws Exception {
        final var seed = seed();
        final var setA = dictionarySetRepository.save(new DictionarySet("GH 도급", null, seed.team(), false));
        final var setB = dictionarySetRepository.save(
            new DictionarySet("dp-b-" + seed.setId(), null, seed.team(), false)
        );
        assertThat(setA.getId()).isLessThan(setB.getId());
        // A: 구조화 타입은 맞고 GH 메타데이터만 필요. B: 구조화 타입 보정 필요.
        final var ghOnly = domainRepository.save(
            Domain.builder()
                .logicalName("적용 범위")
                .dataType("VARCHAR")
                .dataLength(50)
                .physicalType("VARCHAR(50)")
                .team(seed.team())
                .dictionarySet(setA)
                .build()
        );
        final var structured = domainRepository.save(
            Domain.builder()
                .logicalName("명_V50")
                .physicalType("VARCHAR(50)")
                .team(seed.team())
                .dictionarySet(setB)
                .build()
        );

        runHolderThenConcurrently(
            () -> changeRecorder.begin(dictionarySetRepository.findById(setA.getId()).orElseThrow(), "holder"),
            () -> changeRecorder.begin(dictionarySetRepository.findById(setB.getId()).orElseThrow(), "holder"),
            () -> backfillService.run(new DefaultApplicationArguments())
        );

        assertThat(domainRepository.findById(ghOnly.getId()).orElseThrow().getDomainGroup()).isEqualTo("명칭");
        assertThat(domainRepository.findById(structured.getId()).orElseThrow().getDataType()).isEqualTo("VARCHAR");
    }

    @Test
    @DisplayName("레거시 이관: 기본 세트를 잡은 쓰기가 이어서 레거시 용어를 고쳐도 교착하지 않는다")
    void legacyMigrationLocksSetBeforeChildren() throws Exception {
        final var seed = seed();
        final var defaultSet = dictionarySetService.findOrCreateDefaultSet(seed.team());
        final var legacy = termRepository.save(
            Term.builder().logicalName("레거시 이관").physicalName("legacy_move").team(seed.team()).build()
        );

        runHolderThenConcurrently(
            () -> changeRecorder.begin(dictionarySetRepository.findById(defaultSet.getId()).orElseThrow(), "holder"),
            () -> {
                final var term = termRepository.findById(legacy.getId()).orElseThrow();
                term.update(term.getLogicalName(), term.getPhysicalName(), null, "holder");
                termRepository.flush();
            },
            () -> migrationService.migrateLegacyDictionaryScope()
        );

        assertThat(
            jdbcTemplate.queryForObject("SELECT dictionary_set_id FROM terms WHERE id = ?", Long.class, legacy.getId())
        ).isEqualTo(defaultSet.getId());
    }

    @Test
    @DisplayName("팀 삭제는 팀 행을 먼저 잠근다: 진행 중인 세트 생성이 커밋한 새 세트까지 함께 지운다")
    void teamDeletionLocksTeamRowBeforeEnumeratingSets() throws Exception {
        final var seed = seed();

        runHolderThenConcurrently(
            () -> teamService.findTeamByIdForUpdate(seed.teamId()),
            () -> dictionarySetRepository.save(new DictionarySet("dp-late-" + seed.setId(), null, seed.team(), false)),
            () -> teamService.deleteTeam(seed.adminLogin(), seed.teamId())
        );

        assertThat(teamRepository.findById(seed.teamId())).isEmpty();
        assertThat(
            jdbcTemplate.queryForObject(
                "SELECT count(*) FROM dictionary_sets WHERE team_id = ?",
                Long.class,
                seed.teamId()
            )
        ).isZero();
    }

    /**
     * 보유자 트랜잭션이 첫 잠금을 잡은 상태에서 경쟁 작업을 시작하고, 경쟁 작업이 잠금 대기에 들어간 뒤 보유자가 두 번째
     * 잠금을 잡고 커밋하게 한다. 경쟁 작업이 잠금 순서를 어기면 교착이 나 한쪽이 실패하고, 대기하지 않으면 대기 확인이 실패한다.
     *
     * @param firstLock  보유자의 첫 잠금
     * @param secondLock 보유자의 두 번째 잠금
     * @param contender  경쟁 작업
     * @throws Exception 실패
     */
    private void runHolderThenConcurrently(Runnable firstLock, Runnable secondLock, Runnable contender)
        throws Exception {
        final var tx = new TransactionTemplate(transactionManager);
        final var locked = new CountDownLatch(1);
        final var contenderWaiting = new CountDownLatch(1);
        final var executor = Executors.newFixedThreadPool(2);
        try {
            final Future<?> holder = executor.submit(() ->
                tx.executeWithoutResult((status) -> {
                    firstLock.run();
                    locked.countDown();
                    await(contenderWaiting);
                    secondLock.run();
                })
            );
            await(locked);
            final Future<?> other = executor.submit(contender);
            waitUntilSomeoneWaitsOnLock();
            assertThat(other.isDone()).as("contender must wait for the holder").isFalse();
            contenderWaiting.countDown();
            holder.get(30, TimeUnit.SECONDS);
            other.get(30, TimeUnit.SECONDS);
        } finally {
            executor.shutdownNow();
        }
    }
}
