package com.smarterd.domain.dictionary.projection;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.smarterd.domain.dictionary.service.DomainStartupBackfillService;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.DefaultApplicationArguments;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;

/**
 * 리뷰 항목 3: 기동 시 도메인 보정도 사전 변경이다. 실제로 저장되고, 세트 버전·변경 로그가 갱신되어 이전 ETag가 무효가 돼야 한다.
 */
class DomainStartupBackfillVersionTest extends DictionaryIntegrationTestSupport {

    @Autowired
    private DomainStartupBackfillService backfillService;

    @Autowired
    private MockMvc mockMvc;

    @Test
    @DisplayName("기동 보정(run)이 구조화 타입을 저장하고 세트 버전 +1·로그를 남겨 이전 ETag로 200·새 버전을 받는다")
    void startupBackfillBumpsSetVersion() throws Exception {
        final var seed = seed();
        final var domain = saveDomain(seed, "명_V50", "VARCHAR(50)");
        assertThat(
            jdbcTemplate.queryForObject("SELECT data_type FROM domains WHERE id = ?", String.class, domain.getId())
        ).isNull();
        final var before = version(seed.setId());
        final var oldEtag = "\"" + seed.setId() + ":" + before + ":1\"";

        backfillService.run(new DefaultApplicationArguments());

        assertThat(
            jdbcTemplate.queryForObject("SELECT data_type FROM domains WHERE id = ?", String.class, domain.getId())
        ).isEqualTo("VARCHAR");
        assertThat(version(seed.setId())).isEqualTo(before + 1);
        assertThat(
            jdbcTemplate.queryForObject(
                "SELECT count(*) FROM dictionary_change_logs WHERE set_id = ? AND entity_type = 'DOMAIN' " +
                    "AND operation = 'UPDATE' AND entity_id = ?",
                Long.class,
                seed.setId(),
                domain.getId()
            )
        ).isEqualTo(1);
        mockMvc
            .perform(
                get("/api/teams/" + seed.teamId() + "/dictionary-sets/" + seed.setId() + "/snapshot")
                    .with(jwt().jwt((token) -> token.subject(seed.memberLogin())))
                    .header(HttpHeaders.IF_NONE_MATCH, oldEtag)
            )
            .andExpect(status().isOk())
            .andExpect(header().string(HttpHeaders.ETAG, "W/\"" + seed.setId() + ":" + (before + 1) + ":1\""))
            .andExpect(jsonPath("$.domains[0].dataType").value("VARCHAR"));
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
}
