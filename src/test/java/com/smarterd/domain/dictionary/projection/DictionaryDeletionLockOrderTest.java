package com.smarterd.domain.dictionary.projection;

import static org.assertj.core.api.Assertions.assertThat;

import com.smarterd.domain.dictionary.service.DictionaryChangeRecorder;
import com.smarterd.domain.dictionary.service.DictionarySetService;
import com.smarterd.domain.dictionary.service.TermService;
import com.smarterd.domain.team.service.TeamService;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 리뷰 항목 2: 세트·팀 삭제는 일반 사전 쓰기와 같은 순서(세트 행 먼저)로 잠가야 교착하지 않고, 묘비까지 정리해야 한다.
 * 팀 삭제는 단어도 지워야 단어 FK로 롤백되지 않는다.
 */
class DictionaryDeletionLockOrderTest extends DictionaryIntegrationTestSupport {

    @Autowired
    private DictionarySetService dictionarySetService;

    @Autowired
    private TeamService teamService;

    @Autowired
    private TermService termService;

    @Autowired
    private DictionaryChangeRecorder changeRecorder;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Test
    @DisplayName("팀 삭제: 단어·용어·묘비·도메인이 있는 팀도 삭제되고 묘비가 남지 않는다 (dev 단어 FK 결함 재현)")
    void deleteTeamWithWordsAndTombstones() {
        final var seed = seed();
        saveWord(seed, "등록", "reg");
        final var domain = saveDomain(seed, "일시_TS", "TIMESTAMP");
        final var retired = saveTerm(seed, "수정 일시", "upd_dt", domain);
        saveTerm(seed, "등록 일시", "reg_dt", domain);
        termService.deleteTerm(seed.memberLogin(), seed.teamId(), seed.setId(), retired.getId(), null);

        teamService.deleteTeam(seed.adminLogin(), seed.teamId());

        assertThat(teamRepository.findById(seed.teamId())).isEmpty();
        assertThat(count("SELECT count(*) FROM words WHERE team_id = ?", seed.teamId())).isZero();
        assertThat(count("SELECT count(*) FROM retired_terms WHERE team_id = ?", seed.teamId())).isZero();
        assertThat(
            count(
                "SELECT count(*) FROM dictionary_change_logs WHERE set_id = ? AND operation = 'DELETE' " +
                    "AND entity_type = 'SET'",
                seed.setId()
            )
        ).isEqualTo(1);
    }

    @Test
    @DisplayName("세트 삭제: 세트를 잠근 일반 쓰기가 자식 행을 고치는 중이어도 교착 없이 순서대로 끝난다")
    void setDeletionWaitsOnSetRowBeforeTouchingChildren() throws Exception {
        final var seed = seed();
        final var term = saveTerm(seed, "등록 일시", "reg_dt", null);

        runAgainstConcurrentWriter(seed, term.getId(), () ->
            dictionarySetService.deleteDictionarySet(seed.adminLogin(), seed.teamId(), seed.setId())
        );

        assertThat(dictionarySetRepository.findById(seed.setId())).isEmpty();
        assertThat(count("SELECT count(*) FROM terms WHERE dictionary_set_id = ?", seed.setId())).isZero();
        assertThat(
            count(
                "SELECT count(*) FROM dictionary_change_logs WHERE set_id = ? AND operation = 'DELETE' " +
                    "AND entity_type = 'SET'",
                seed.setId()
            )
        ).isEqualTo(1);
    }

    @Test
    @DisplayName("팀 삭제: 세트를 잠근 일반 쓰기가 자식 행을 고치는 중이어도 교착 없이 순서대로 끝난다")
    void teamDeletionWaitsOnSetRowBeforeTouchingChildren() throws Exception {
        final var seed = seed();
        final var term = saveTerm(seed, "등록 일시", "reg_dt", null);

        runAgainstConcurrentWriter(seed, term.getId(), () -> teamService.deleteTeam(seed.adminLogin(), seed.teamId()));

        assertThat(teamRepository.findById(seed.teamId())).isEmpty();
    }

    /**
     * 일반 쓰기(세트 잠금 → 용어 수정)가 세트를 잡은 상태에서 삭제를 시작하고, 삭제가 잠금 대기에 들어간 뒤 쓰기가 용어를
     * 수정·커밋하게 한다. 삭제가 자식부터 잠그면 이때 교착이 나 한쪽이 실패한다.
     *
     * @param seed     시드
     * @param termId   쓰기가 수정할 용어
     * @param deletion 삭제 작업
     * @throws Exception 대기 실패
     */
    private void runAgainstConcurrentWriter(Seed seed, Long termId, Runnable deletion) throws Exception {
        final var tx = new TransactionTemplate(transactionManager);
        final var setLocked = new CountDownLatch(1);
        final var deletionWaiting = new CountDownLatch(1);
        final var executor = Executors.newFixedThreadPool(2);
        try {
            final Future<?> writer = executor.submit(() ->
                tx.executeWithoutResult((status) -> {
                    final var set = dictionarySetRepository.findById(seed.setId()).orElseThrow();
                    changeRecorder.begin(set, "writer");
                    setLocked.countDown();
                    await(deletionWaiting);
                    final var term = termRepository.findById(termId).orElseThrow();
                    term.update(term.getLogicalName(), term.getPhysicalName(), null, "writer");
                    termRepository.flush();
                })
            );
            await(setLocked);
            final Future<?> deleter = executor.submit(deletion);
            waitUntilSomeoneWaitsOnLock();
            deletionWaiting.countDown();
            writer.get(30, TimeUnit.SECONDS);
            deleter.get(30, TimeUnit.SECONDS);
        } finally {
            executor.shutdownNow();
        }
    }

    /**
     * 다른 세션이 행 잠금을 기다릴 때까지 기다린다.
     */
    private void waitUntilSomeoneWaitsOnLock() throws InterruptedException {
        for (var i = 0; i < 100; i++) {
            final var waiting = count(
                "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = ?",
                "Lock"
            );
            if (waiting > 0) {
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
    private static void await(CountDownLatch latch) {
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
     * 단일 count 쿼리.
     *
     * @param sql  SQL
     * @param arg  인자
     * @return 개수
     */
    private long count(String sql, Object arg) {
        final var value = jdbcTemplate.queryForObject(sql, Long.class, arg);
        return value == null ? 0 : value;
    }
}
