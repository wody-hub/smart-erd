package com.smarterd.domain.dictionary.projection;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smarterd.domain.common.exception.DuplicateException;
import com.smarterd.domain.dictionary.entity.DictionarySet;
import com.smarterd.domain.dictionary.entity.Term;
import com.smarterd.domain.dictionary.service.DictionarySetMigrationService;
import com.smarterd.domain.dictionary.service.DictionarySetService;
import com.smarterd.domain.dictionary.service.DomainBulkService;
import com.smarterd.domain.dictionary.service.DomainService;
import com.smarterd.domain.dictionary.service.TermBulkService;
import com.smarterd.domain.dictionary.service.TermService;
import com.smarterd.domain.dictionary.service.WordBulkService;
import com.smarterd.domain.dictionary.service.WordService;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;

/**
 * S2: 세트 안 사전 변경은 세트 내용 버전을 정확히 1 올리고, 같은 트랜잭션에 변경 로그를 남긴다.
 */
class DictionarySetVersionTest extends DictionaryIntegrationTestSupport {

    @Autowired
    private TermService termService;

    @Autowired
    private DomainService domainService;

    @Autowired
    private WordService wordService;

    @Autowired
    private TermBulkService termBulkService;

    @Autowired
    private WordBulkService wordBulkService;

    @Autowired
    private DomainBulkService domainBulkService;

    @Autowired
    private DictionarySetService dictionarySetService;

    @Autowired
    private DictionarySetMigrationService dictionarySetMigrationService;

    @Test
    @DisplayName("용어 생성·수정·삭제는 각각 +1, 로그 1건(작업·대상·버전)")
    void termWritesBumpVersionAndLog() {
        final var seed = seed();
        saveWord(seed, "등록", "reg");
        saveWord(seed, "일시", "dt");
        final var start = version(seed.setId());

        final var created = termService.createTerm(
            seed.memberLogin(),
            seed.teamId(),
            seed.setId(),
            "등록 일시",
            "reg_dt",
            null,
            null
        );
        termService.updateTerm(
            seed.memberLogin(),
            seed.teamId(),
            seed.setId(),
            created.id(),
            "등록 일시",
            "reg_dt",
            null,
            "설명",
            null
        );
        termService.deleteTerm(seed.memberLogin(), seed.teamId(), seed.setId(), created.id(), null);

        assertThat(version(seed.setId())).isEqualTo(start + 3);
        assertThat(logs(seed.setId())).containsExactly(
            "TERM:" + created.id() + ":CREATE:" + (start + 1) + ":" + seed.memberLogin(),
            "TERM:" + created.id() + ":UPDATE:" + (start + 2) + ":" + seed.memberLogin(),
            "TERM:" + created.id() + ":DELETE:" + (start + 3) + ":" + seed.memberLogin()
        );
        assertThat(
            jdbcTemplate.queryForObject(
                "SELECT before_json FROM dictionary_change_logs WHERE set_id = ? AND operation = 'UPDATE'",
                String.class,
                seed.setId()
            )
        ).contains("\"physicalName\":\"reg_dt\"");
    }

    @Test
    @DisplayName("도메인·단어 생성·수정·삭제도 각각 +1")
    void domainAndWordWritesBumpVersion() {
        final var seed = seed();
        final var start = version(seed.setId());

        final var domain = domainService.createDomain(
            seed.memberLogin(),
            seed.teamId(),
            seed.setId(),
            null,
            "일시",
            null,
            "TIMESTAMP",
            null,
            null,
            null,
            null
        );
        domainService.updateDomain(
            seed.memberLogin(),
            seed.teamId(),
            seed.setId(),
            domain.id(),
            null,
            "일시",
            null,
            "TIMESTAMPTZ",
            null,
            null,
            null,
            "설명",
            null
        );
        domainService.deleteDomain(seed.memberLogin(), seed.teamId(), seed.setId(), domain.id(), null);
        final var word = wordService.createWord(seed.memberLogin(), seed.teamId(), seed.setId(), "등록", "reg", null);
        wordService.updateWord(
            seed.memberLogin(),
            seed.teamId(),
            seed.setId(),
            word.id(),
            "등록",
            "regist",
            null,
            null
        );
        wordService.deleteWord(seed.memberLogin(), seed.teamId(), seed.setId(), word.id(), null);

        assertThat(version(seed.setId())).isEqualTo(start + 6);
        assertThat(logs(seed.setId()))
            .extracting((line) -> line.substring(0, line.indexOf(':')))
            .containsExactly("DOMAIN", "DOMAIN", "DOMAIN", "WORD", "WORD", "WORD");
    }

    @Test
    @DisplayName("검증 실패(중복)는 롤백되어 버전·로그가 그대로다. 세트 이름 수정은 버전을 올리지 않는다")
    void failedWriteAndSetRenameKeepVersion() {
        final var seed = seed();
        wordService.createWord(seed.memberLogin(), seed.teamId(), seed.setId(), "등록", "reg", null);
        final var start = version(seed.setId());
        final var logCount = logs(seed.setId()).size();

        assertThatThrownBy(() ->
            wordService.createWord(seed.memberLogin(), seed.teamId(), seed.setId(), "등록", "reg2", null)
        ).isInstanceOf(DuplicateException.class);
        dictionarySetService.updateDictionarySet(
            seed.adminLogin(),
            seed.teamId(),
            seed.setId(),
            "renamed-" + seed.setId(),
            "d"
        );

        assertThat(version(seed.setId())).isEqualTo(start);
        assertThat(logs(seed.setId())).hasSize(logCount);
    }

    @Test
    @DisplayName("대량 업로드 커밋은 행 수와 무관하게 +1, 로그는 행별(용어 upsert는 CREATE/UPDATE 구분)")
    void bulkCommitBumpsOnceAndLogsPerRow() {
        final var seed = seed();
        saveWord(seed, "등록", "reg");
        saveWord(seed, "수정", "upd");
        saveWord(seed, "일시", "dt");
        final var existing = saveTerm(seed, "수정 일시", "upd_dt", null);
        final var start = version(seed.setId());
        final var termCsv = """
            logicalName,physicalName,domainLogicalName,description
            등록 일시,reg_dt,,
            수정 일시,upd_dt,,설명 갱신
            """;
        final var termValidation = termBulkService.validateUpload(
            seed.memberLogin(),
            seed.teamId(),
            seed.setId(),
            csv(termCsv),
            Locale.KOREAN
        );
        termBulkService.bulkSave(
            seed.memberLogin(),
            seed.teamId(),
            seed.setId(),
            termValidation.validationToken(),
            List.of()
        );

        assertThat(version(seed.setId())).isEqualTo(start + 1);
        assertThat(logs(seed.setId())).containsExactlyInAnyOrder(
            "TERM:" + termId(seed.set(), "등록 일시") + ":CREATE:" + (start + 1) + ":" + seed.memberLogin(),
            "TERM:" + existing.getId() + ":UPDATE:" + (start + 1) + ":" + seed.memberLogin()
        );

        final var wordCsv = """
            logicalName,physicalName,description
            코드,cd,
            명,nm,
            번호,no,
            """;
        final var wordValidation = wordBulkService.validateUpload(
            seed.memberLogin(),
            seed.teamId(),
            seed.setId(),
            csv(wordCsv),
            Locale.KOREAN
        );
        wordBulkService.bulkSave(
            seed.memberLogin(),
            seed.teamId(),
            seed.setId(),
            wordValidation.validationToken(),
            List.of()
        );
        assertThat(version(seed.setId())).isEqualTo(start + 2);
        assertThat(logs(seed.setId()))
            .filteredOn((line) -> line.startsWith("WORD:"))
            .hasSize(3);

        final var domainCsv = """
            domainGroup,domainClassification,logicalName,dataType,dataLength,dataScale,description
            ,코드,,VARCHAR,10,,
            ,금액,,NUMERIC,15,2,
            """;
        final var domainValidation = domainBulkService.validateUpload(
            seed.memberLogin(),
            seed.teamId(),
            seed.setId(),
            csv(domainCsv),
            Locale.KOREAN
        );
        assertThat(domainValidation.validCount()).isEqualTo(2);
        domainBulkService.bulkSave(
            seed.memberLogin(),
            seed.teamId(),
            seed.setId(),
            domainValidation.validationToken(),
            List.of()
        );
        assertThat(version(seed.setId())).isEqualTo(start + 3);
        assertThat(logs(seed.setId()))
            .filteredOn((line) -> line.startsWith("DOMAIN:"))
            .hasSize(2);
    }

    @Test
    @DisplayName("같은 세트 동시 수정 두 건: 버전이 정확히 2 오르고 로그 버전이 겹치지 않는다")
    void concurrentWritesInSameSetGetDistinctVersions() throws Exception {
        final var seed = seed();
        saveWord(seed, "등록", "reg");
        saveWord(seed, "수정", "upd");
        saveWord(seed, "일시", "dt");
        final var first = saveTerm(seed, "등록 일시", "reg_dt", null);
        final var second = saveTerm(seed, "수정 일시", "upd_dt", null);
        final var start = version(seed.setId());
        final var ready = new CountDownLatch(2);
        final var go = new CountDownLatch(1);
        final var executor = Executors.newFixedThreadPool(2);
        try {
            final var futures = new ArrayList<Future<Object>>();
            for (final var term : List.of(first, second)) {
                final Callable<Object> task = () -> {
                    ready.countDown();
                    go.await(5, TimeUnit.SECONDS);
                    return termService.updateTerm(
                        seed.memberLogin(),
                        seed.teamId(),
                        seed.setId(),
                        term.getId(),
                        term.getLogicalName(),
                        term.getPhysicalName(),
                        null,
                        "동시 " + term.getId(),
                        null
                    );
                };
                futures.add(executor.submit(task));
            }
            ready.await(5, TimeUnit.SECONDS);
            go.countDown();
            for (final var future : futures) {
                future.get(20, TimeUnit.SECONDS);
            }
        } finally {
            executor.shutdownNow();
        }

        assertThat(version(seed.setId())).isEqualTo(start + 2);
        assertThat(
            jdbcTemplate.queryForList(
                "SELECT set_version FROM dictionary_change_logs WHERE set_id = ? ORDER BY set_version",
                Long.class,
                seed.setId()
            )
        ).containsExactly(start + 1, start + 2);
    }

    @Test
    @DisplayName("레거시 팀 단위 사전을 기본 세트로 옮기면 대상 세트 +1, BACKFILL 로그")
    void legacyBackfillBumpsDefaultSet() {
        final var seed = seed();
        final var defaultSet = dictionarySetService.findOrCreateDefaultSet(seed.team());
        termRepository.save(
            Term.builder().logicalName("레거시 용어").physicalName("legacy_term").team(seed.team()).build()
        );
        final var start = version(defaultSet.getId());

        dictionarySetMigrationService.migrateLegacyDictionaryScope();

        assertThat(version(defaultSet.getId())).isEqualTo(start + 1);
        assertThat(logs(defaultSet.getId()))
            .singleElement()
            .satisfies((line) -> assertThat(line).startsWith("SET:null:BACKFILL:" + (start + 1)));
    }

    /**
     * 세트 내용 버전.
     *
     * @param setId 세트 ID
     * @return 버전
     */
    private long version(Long setId) {
        final var value = jdbcTemplate.queryForObject(
            "SELECT content_version FROM dictionary_sets WHERE id = ?",
            Long.class,
            setId
        );
        return value == null ? -1 : value;
    }

    /**
     * 변경 로그 요약 ("종류:ID:작업:세트버전:작업자").
     *
     * @param setId 세트 ID
     * @return 로그 요약 목록 (기록 순)
     */
    private List<String> logs(Long setId) {
        return jdbcTemplate.query(
            "SELECT entity_type, entity_id, operation, set_version, actor_login_id FROM dictionary_change_logs " +
                "WHERE set_id = ? ORDER BY id",
            (rs, rowNum) ->
                rs.getString(1) +
                ":" +
                rs.getObject(2) +
                ":" +
                rs.getString(3) +
                ":" +
                rs.getLong(4) +
                ":" +
                rs.getString(5),
            setId
        );
    }

    /**
     * 세트에서 논리명으로 용어 ID를 찾는다.
     *
     * @param set         세트
     * @param logicalName 논리명
     * @return 용어 ID
     */
    private Long termId(DictionarySet set, String logicalName) {
        return termRepository.findByDictionarySetAndLogicalName(set, logicalName).orElseThrow().getId();
    }

    /**
     * CSV 업로드 파일.
     *
     * @param body CSV 본문
     * @return 업로드 파일
     */
    private MockMultipartFile csv(String body) {
        return new MockMultipartFile("file", "upload.csv", "text/csv", body.getBytes(StandardCharsets.UTF_8));
    }
}
