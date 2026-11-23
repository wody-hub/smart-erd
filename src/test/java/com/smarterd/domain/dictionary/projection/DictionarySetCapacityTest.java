package com.smarterd.domain.dictionary.projection;

import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.smarterd.domain.common.exception.BusinessException;
import com.smarterd.domain.common.message.MessageCode;
import com.smarterd.domain.dictionary.service.DomainService;
import com.smarterd.domain.dictionary.service.TermService;
import com.smarterd.domain.dictionary.service.WordBulkService;
import com.smarterd.domain.dictionary.service.WordService;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Locale;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MockMvc;

/**
 * 리뷰 항목 5: 세트 크기 상한(목록당 20,000, 스냅샷 상한과 같은 상수)을 쓰기 시점에 강제해 스냅샷이 항상 가능하게 한다.
 * 용어는 활성 + 삭제(폐기) 수로 센다.
 */
class DictionarySetCapacityTest extends DictionaryIntegrationTestSupport {

    private static final int LIMIT = 20_000;

    @Autowired
    private WordService wordService;

    @Autowired
    private WordBulkService wordBulkService;

    @Autowired
    private DomainService domainService;

    @Autowired
    private TermService termService;

    @Autowired
    private MockMvc mockMvc;

    @Test
    @DisplayName("단어: 상한에 닿은 세트에 단건·대량 추가는 400, 스냅샷은 여전히 200")
    void wordsAtLimitRejectFurtherAdditions() throws Exception {
        final var seed = seed();
        jdbcTemplate.update(
            "INSERT INTO words (logical_name, physical_name, team_id, dictionary_set_id, version) " +
                "SELECT 'w' || g, 'p' || g, ?, ?, 0 FROM generate_series(1, ?) g",
            seed.teamId(),
            seed.setId(),
            LIMIT
        );

        assertCapacityExceeded(() ->
            wordService.createWord(seed.memberLogin(), seed.teamId(), seed.setId(), "새단어", "nw", null)
        );
        final var validation = wordBulkService.validateUpload(
            seed.memberLogin(),
            seed.teamId(),
            seed.setId(),
            new MockMultipartFile(
                "file",
                "words.csv",
                "text/csv",
                "logicalName,physicalName,description\n새단어,nw,\n".getBytes(StandardCharsets.UTF_8)
            ),
            Locale.KOREAN
        );
        assertCapacityExceeded(() ->
            wordBulkService.bulkSave(
                seed.memberLogin(),
                seed.teamId(),
                seed.setId(),
                validation.validationToken(),
                List.of()
            )
        );
        mockMvc
            .perform(
                get("/api/teams/" + seed.teamId() + "/dictionary-sets/" + seed.setId() + "/snapshot").with(
                    jwt().jwt((token) -> token.subject(seed.memberLogin()))
                )
            )
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.words.length()").value(LIMIT));
    }

    @Test
    @DisplayName("용어: 활성 + 삭제 묘비가 상한이면 새 용어는 400")
    void termsCountActiveAndRetired() {
        final var seed = seed();
        jdbcTemplate.update(
            "INSERT INTO terms (logical_name, physical_name, team_id, dictionary_set_id, version) " +
                "SELECT 't' || g, 'p' || g, ?, ?, 0 FROM generate_series(1, ?) g",
            seed.teamId(),
            seed.setId(),
            LIMIT - 1
        );
        jdbcTemplate.update(
            "INSERT INTO retired_terms (id, team_id, dictionary_set_id, logical_name, physical_name, term_version, " +
                "retired_set_version, retired_at) VALUES (nextval(pg_get_serial_sequence('terms', 'id')), ?, ?, 'old', 'old', 0, 0, now())",
            seed.teamId(),
            seed.setId()
        );

        assertCapacityExceeded(() ->
            termService.createTerm(seed.memberLogin(), seed.teamId(), seed.setId(), "등록 일시", "reg_dt", null, null)
        );
    }

    @Test
    @DisplayName("도메인: 상한에 닿은 세트에 추가는 400")
    void domainsAtLimitRejectFurtherAdditions() {
        final var seed = seed();
        jdbcTemplate.update(
            "INSERT INTO domains (logical_name, physical_type, team_id, dictionary_set_id, version) " +
                "SELECT 'd' || g, 'VARCHAR(10)', ?, ?, 0 FROM generate_series(1, ?) g",
            seed.teamId(),
            seed.setId(),
            LIMIT
        );

        assertCapacityExceeded(() ->
            domainService.createDomain(
                seed.memberLogin(),
                seed.teamId(),
                seed.setId(),
                null,
                "새도메인",
                null,
                "TEXT",
                null,
                null,
                null,
                null
            )
        );
    }

    /**
     * 상한 초과 400(메시지 코드)을 단언한다.
     *
     * @param action 실행할 쓰기
     */
    private static void assertCapacityExceeded(org.assertj.core.api.ThrowableAssert.ThrowingCallable action) {
        assertThatThrownBy(action)
            .isInstanceOf(BusinessException.class)
            .extracting("messageCode")
            .isEqualTo(MessageCode.ERROR_BUSINESS_DICTIONARY_SET_CAPACITY_EXCEEDED.code());
    }
}
