package com.smarterd.domain.dictionary.projection;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.smarterd.domain.dictionary.service.DictionaryChangeRecorder;
import com.smarterd.domain.dictionary.service.DictionarySnapshotService;
import com.smarterd.domain.dictionary.service.TermService;
import com.smarterd.domain.dictionary.service.WordService;
import java.util.ArrayList;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * S4: 복합 스냅샷 API. 버전·용어·도메인·단어·폐기 용어를 한 DB 스냅샷으로, 페이지 없이 내려 주고 ETag로 304를 지원한다.
 */
class DictionarySnapshotTest extends DictionaryIntegrationTestSupport {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private DictionarySnapshotService snapshotService;

    @Autowired
    private DictionaryChangeRecorder changeRecorder;

    @Autowired
    private TermService termService;

    @Autowired
    private WordService wordService;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Test
    @DisplayName("200: 버전·세 목록·폐기 용어(동결값)와 ETag를 한 번에 내려 준다")
    void snapshotReturnsAllListsWithETag() throws Exception {
        final var seed = seed();
        final var domain = saveDomain(seed, "일시_TS", "TIMESTAMP");
        saveWord(seed, "등록", "reg");
        saveTerm(seed, "등록 일시", "reg_dt", domain);
        final var retired = saveTerm(seed, "수정 일시", "upd_dt", domain);
        termService.deleteTerm(seed.memberLogin(), seed.teamId(), seed.setId(), retired.getId(), null);
        final var version = contentVersion(seed.setId());

        mockMvc
            .perform(as(seed.viewerLogin(), get(snapshotPath(seed))))
            .andExpect(status().isOk())
            .andExpect(header().string(HttpHeaders.ETAG, etag(seed.setId(), version)))
            .andExpect(jsonPath("$.setId").value(seed.setId()))
            .andExpect(jsonPath("$.version").value(version))
            .andExpect(jsonPath("$.projectionSchema").value(1))
            .andExpect(jsonPath("$.terms.length()").value(1))
            .andExpect(jsonPath("$.terms[0].physicalName").value("reg_dt"))
            .andExpect(jsonPath("$.terms[0].domainId").value(domain.getId()))
            .andExpect(jsonPath("$.terms[0].version").value(0))
            .andExpect(jsonPath("$.domains[0].physicalType").value("TIMESTAMP"))
            .andExpect(jsonPath("$.words[0].physicalName").value("reg"))
            .andExpect(jsonPath("$.retiredTerms.length()").value(1))
            .andExpect(jsonPath("$.retiredTerms[0].id").value(retired.getId()))
            .andExpect(jsonPath("$.retiredTerms[0].physicalName").value("upd_dt"))
            .andExpect(jsonPath("$.retiredTerms[0].domainId").value(domain.getId()))
            .andExpect(jsonPath("$.retiredTerms[0].physicalType").value("TIMESTAMP"))
            .andExpect(jsonPath("$.retiredTerms[0].retiredSetVersion").value(version));
    }

    @Test
    @DisplayName("If-None-Match가 현재 ETag면 304(본문 없음), 쓰기 후에는 새 ETag로 200")
    void conditionalRequestReturns304UntilVersionChanges() throws Exception {
        final var seed = seed();
        final var word = saveWord(seed, "등록", "reg");
        final var current = etag(seed.setId(), contentVersion(seed.setId()));

        mockMvc
            .perform(as(seed.memberLogin(), get(snapshotPath(seed))).header(HttpHeaders.IF_NONE_MATCH, current))
            .andExpect(status().isNotModified())
            .andExpect(header().string(HttpHeaders.ETAG, current))
            .andExpect(content().string(""));
        mockMvc
            .perform(
                as(seed.memberLogin(), get(snapshotPath(seed))).header(HttpHeaders.IF_NONE_MATCH, current.substring(2))
            )
            .andExpect(status().isNotModified());

        wordService.updateWord(
            seed.memberLogin(),
            seed.teamId(),
            seed.setId(),
            word.getId(),
            "등록",
            "regist",
            null,
            null
        );

        mockMvc
            .perform(as(seed.memberLogin(), get(snapshotPath(seed))).header(HttpHeaders.IF_NONE_MATCH, current))
            .andExpect(status().isOk())
            .andExpect(header().string(HttpHeaders.ETAG, etag(seed.setId(), contentVersion(seed.setId()))))
            .andExpect(jsonPath("$.words[0].physicalName").value("regist"));
    }

    @Test
    @DisplayName("권한: 다른 팀 사용자는 403(If-None-Match가 있어도), 팀에 없는 세트는 404")
    void snapshotEnforcesTeamBoundary() throws Exception {
        final var seed = seed();
        final var current = etag(seed.setId(), contentVersion(seed.setId()));

        mockMvc.perform(as(seed.outsiderLogin(), get(snapshotPath(seed)))).andExpect(status().isForbidden());
        mockMvc
            .perform(as(seed.outsiderLogin(), get(snapshotPath(seed))).header(HttpHeaders.IF_NONE_MATCH, current))
            .andExpect(status().isForbidden());
        mockMvc
            .perform(
                as(
                    seed.memberLogin(),
                    get("/api/teams/" + seed.teamId() + "/dictionary-sets/" + 987_654_321L + "/snapshot")
                )
            )
            .andExpect(status().isNotFound());
    }

    @Test
    @DisplayName("동시 쓰기 중에도 스냅샷의 버전·용어·단어는 항상 같은 커밋 시점이다")
    void snapshotIsConsistentUnderConcurrentWrites() throws Exception {
        final var seed = seed();
        final var word = saveWord(seed, "등록", "w_0");
        final var term = saveTerm(seed, "등록 일시", "t_0", null);
        assertThat(contentVersion(seed.setId())).isZero();
        final var tx = new TransactionTemplate(transactionManager);
        final var stop = new AtomicBoolean(false);
        final var executor = Executors.newSingleThreadExecutor();
        final var writes = executor.submit(() -> {
            var count = 0;
            while (!stop.get() && count < 400) {
                tx.executeWithoutResult((status) -> {
                    // 한 트랜잭션: 버전 +1, 용어·단어 물리명에 그 버전을 새긴다.
                    final var set = dictionarySetRepository.findById(seed.setId()).orElseThrow();
                    final var change = changeRecorder.begin(set, "writer");
                    final var writableTerm = termRepository.findById(term.getId()).orElseThrow();
                    writableTerm.update(writableTerm.getLogicalName(), "t_" + change.setVersion(), null, null);
                    final var writableWord = wordRepository.findById(word.getId()).orElseThrow();
                    writableWord.update(writableWord.getLogicalName(), "w_" + change.setVersion(), null);
                });
                count++;
            }
            return count;
        });

        final var mismatches = new ArrayList<String>();
        final var versions = new ArrayList<Long>();
        try {
            for (var i = 0; i < 150; i++) {
                final var snapshot = snapshotService.getSnapshot(seed.memberLogin(), seed.teamId(), seed.setId());
                final var termName = snapshot.terms().getFirst().physicalName();
                final var wordName = snapshot.words().getFirst().physicalName();
                versions.add(snapshot.version());
                if (!termName.equals("t_" + snapshot.version()) || !wordName.equals("w_" + snapshot.version())) {
                    mismatches.add("v" + snapshot.version() + " term=" + termName + " word=" + wordName);
                }
            }
        } finally {
            stop.set(true);
            writes.get(60, TimeUnit.SECONDS);
            executor.shutdownNow();
        }

        assertThat(mismatches).isEmpty();
        assertThat(versions.stream().distinct().count()).as("reader must observe several versions").isGreaterThan(5);
    }

    /**
     * 사용자 JWT를 붙인다.
     *
     * @param loginId 사용자 loginId
     * @param builder 요청 빌더
     * @return 요청 빌더
     */
    private MockHttpServletRequestBuilder as(String loginId, MockHttpServletRequestBuilder builder) {
        return builder.with(jwt().jwt((token) -> token.subject(loginId))).header(HttpHeaders.ACCEPT_LANGUAGE, "en");
    }

    /**
     * 스냅샷 경로.
     *
     * @param seed 시드
     * @return 경로
     */
    private String snapshotPath(Seed seed) {
        return "/api/teams/" + seed.teamId() + "/dictionary-sets/" + seed.setId() + "/snapshot";
    }

    /**
     * 기대 약한 ETag.
     *
     * @param setId   세트 ID
     * @param version 세트 버전
     * @return ETag (따옴표 포함)
     */
    private String etag(Long setId, Long version) {
        return "W/\"" + setId + ":" + version + ":1\"";
    }

    /**
     * 세트 내용 버전.
     *
     * @param setId 세트 ID
     * @return 버전
     */
    private Long contentVersion(Long setId) {
        return jdbcTemplate.queryForObject(
            "SELECT content_version FROM dictionary_sets WHERE id = ?",
            Long.class,
            setId
        );
    }
}
