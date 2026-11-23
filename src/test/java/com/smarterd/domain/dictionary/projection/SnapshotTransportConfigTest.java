package com.smarterd.domain.dictionary.projection;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.web.ServerProperties;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;

/**
 * 리뷰 항목 6: 스냅샷 전송 설정. 교차 출처(Electron·다른 포트)에서도 JS가 ETag를 읽어 If-None-Match에 쓸 수 있어야 하고,
 * 큰 JSON은 압축돼야 한다. 기존 노출 헤더(Content-Disposition)는 유지한다.
 */
class SnapshotTransportConfigTest extends DictionaryIntegrationTestSupport {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ServerProperties serverProperties;

    @Test
    @DisplayName("CORS: 허용 출처 응답에 ETag와 Content-Disposition이 노출 헤더로 실린다")
    void corsExposesETag() throws Exception {
        final var seed = seed();

        mockMvc
            .perform(
                get("/api/teams/" + seed.teamId() + "/dictionary-sets/" + seed.setId() + "/snapshot")
                    .with(jwt().jwt((token) -> token.subject(seed.memberLogin())))
                    .header(HttpHeaders.ORIGIN, "http://localhost:4503")
            )
            .andExpect(status().isOk())
            .andExpect(header().string(HttpHeaders.ACCESS_CONTROL_EXPOSE_HEADERS, containsString("ETag")))
            .andExpect(
                header().string(HttpHeaders.ACCESS_CONTROL_EXPOSE_HEADERS, containsString("Content-Disposition"))
            );
    }

    @Test
    @DisplayName("압축: JSON 응답 압축이 켜져 있고 작은 응답은 제외한다")
    void jsonCompressionEnabled() {
        final var compression = serverProperties.getCompression();
        assertThat(compression.getEnabled()).isTrue();
        assertThat(compression.getMimeTypes()).contains("application/json");
        assertThat(compression.getMinResponseSize().toBytes()).isEqualTo(2048);
    }
}
