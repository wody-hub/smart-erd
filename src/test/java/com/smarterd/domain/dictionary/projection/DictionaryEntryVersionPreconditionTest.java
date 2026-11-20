package com.smarterd.domain.dictionary.projection;

import static org.hamcrest.Matchers.containsString;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

/**
 * S3: 수정·삭제의 {@code expectedVersion} 사전조건. 값이 있으면 현재 행 버전과 같아야 하고(다르면 409),
 * 없으면 기존 v3 클라이언트처럼 허용한다. 응답에는 현재 {@code version}이 실린다.
 */
class DictionaryEntryVersionPreconditionTest extends DictionaryIntegrationTestSupport {

    @Autowired
    private MockMvc mockMvc;

    @Test
    @DisplayName("용어 수정: 일치하면 200 + 버전 +1, 낡으면 409, 생략하면 200(v3 호환)")
    void termUpdateHonorsExpectedVersion() throws Exception {
        final var seed = seed();
        saveWord(seed, "등록", "reg");
        saveWord(seed, "일시", "dt");
        final var term = saveTerm(seed, "등록 일시", "reg_dt", null);
        final var path = termPath(seed) + "/" + term.getId();

        mockMvc
            .perform(as(seed.memberLogin(), get(path)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.version").value(0));
        mockMvc
            .perform(as(seed.memberLogin(), put(path)).content(termBody("설명1", 0L)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.version").value(1));
        mockMvc
            .perform(as(seed.memberLogin(), put(path)).content(termBody("설명2", 0L)))
            .andExpect(status().isConflict())
            .andExpect(jsonPath("$.error", containsString("expected version 0, current version 1")));
        mockMvc
            .perform(as(seed.memberLogin(), put(path)).content(termBody("설명3", null)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.description").value("설명3"))
            .andExpect(jsonPath("$.version").value(2));
    }

    @Test
    @DisplayName("용어 삭제: 낡은 expectedVersion이면 409, 일치하면 204")
    void termDeleteHonorsExpectedVersion() throws Exception {
        final var seed = seed();
        final var term = saveTerm(seed, "레거시", "legacy", null);
        final var path = termPath(seed) + "/" + term.getId();

        mockMvc.perform(as(seed.memberLogin(), delete(path + "?expectedVersion=7"))).andExpect(status().isConflict());
        mockMvc.perform(as(seed.memberLogin(), delete(path + "?expectedVersion=0"))).andExpect(status().isNoContent());
    }

    @Test
    @DisplayName("도메인·단어 수정도 같은 규칙 (낡으면 409, 생략하면 200)")
    void domainAndWordUpdateHonorExpectedVersion() throws Exception {
        final var seed = seed();
        final var domain = saveDomain(seed, "일시_TS", "TIMESTAMP");
        final var word = saveWord(seed, "등록", "reg");
        final var domainPath = "/api/teams/" + seed.teamId() + "/dictionary-sets/" + seed.setId() + "/domains/";
        final var wordPath = "/api/teams/" + seed.teamId() + "/dictionary-sets/" + seed.setId() + "/words/";
        final var domainBody =
            "{\"logicalName\":\"일시_TS\",\"domainClassification\":\"일시\",\"physicalType\":\"TIMESTAMP\",\"description\":\"d\",\"expectedVersion\":%s}";
        final var wordBody =
            "{\"logicalName\":\"등록\",\"physicalName\":\"reg\",\"description\":\"d\",\"expectedVersion\":%s}";

        mockMvc
            .perform(as(seed.memberLogin(), put(domainPath + domain.getId())).content(domainBody.formatted("3")))
            .andExpect(status().isConflict());
        mockMvc
            .perform(as(seed.memberLogin(), put(domainPath + domain.getId())).content(domainBody.formatted("null")))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.version").value(1));
        mockMvc
            .perform(as(seed.memberLogin(), put(wordPath + word.getId())).content(wordBody.formatted("5")))
            .andExpect(status().isConflict());
        mockMvc
            .perform(as(seed.memberLogin(), put(wordPath + word.getId())).content(wordBody.formatted("0")))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.version").value(1));
        mockMvc
            .perform(as(seed.memberLogin(), delete(wordPath + word.getId() + "?expectedVersion=0")))
            .andExpect(status().isConflict());
    }

    /**
     * 사용자 JWT·JSON·영어 메시지 헤더를 붙인다.
     *
     * @param loginId 사용자 loginId
     * @param builder 요청 빌더
     * @return 요청 빌더
     */
    private MockHttpServletRequestBuilder as(String loginId, MockHttpServletRequestBuilder builder) {
        return builder
            .with(jwt().jwt((token) -> token.subject(loginId)))
            .contentType(MediaType.APPLICATION_JSON)
            .header(HttpHeaders.ACCEPT_LANGUAGE, "en");
    }

    /**
     * 용어 API 경로.
     *
     * @param seed 시드
     * @return 경로
     */
    private String termPath(Seed seed) {
        return "/api/teams/" + seed.teamId() + "/dictionary-sets/" + seed.setId() + "/terms";
    }

    /**
     * 용어 수정 본문 (논리명·물리명은 그대로, 설명만 바꿈).
     *
     * @param description     설명
     * @param expectedVersion 기대 버전 (null이면 필드 생략)
     * @return JSON
     */
    private String termBody(String description, Long expectedVersion) {
        final var base =
            "{\"logicalName\":\"등록 일시\",\"physicalName\":\"reg_dt\",\"description\":\"" + description + "\"";
        return expectedVersion == null ? base + "}" : base + ",\"expectedVersion\":" + expectedVersion + "}";
    }
}
