package com.smarterd.domain.dictionary.projection;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.smarterd.domain.common.exception.BusinessException;
import com.smarterd.domain.common.exception.DuplicateException;
import com.smarterd.domain.common.exception.EntityNotFoundException;
import com.smarterd.domain.common.message.MessageCode;
import com.smarterd.domain.diagram.entity.Diagram;
import com.smarterd.domain.diagram.repository.DiagramRepository;
import com.smarterd.domain.diagram.service.DiagramService;
import com.smarterd.domain.dictionary.entity.DictionarySet;
import com.smarterd.domain.dictionary.service.DictionarySetService;
import com.smarterd.domain.dictionary.service.DomainService;
import com.smarterd.domain.dictionary.service.TermService;
import com.smarterd.domain.project.entity.Project;
import com.smarterd.domain.project.repository.ProjectRepository;
import java.util.Map;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;

/**
 * S5: 용어 삭제 = 삭제 직전 값을 동결한 묘비(결정 ③). 목록·상세에서는 사라지고, 같은 논리명 재생성이 가능하며,
 * 같은 ID로 복원할 수 있다. 세트 재바인딩이 같은 세트의 폐기 참조를 지우지 않는다(설계 D4-4).
 */
class TermRetirementTest extends DictionaryIntegrationTestSupport {

    @Autowired
    private TermService termService;

    @Autowired
    private DomainService domainService;

    @Autowired
    private DictionarySetService dictionarySetService;

    @Autowired
    private DiagramService diagramService;

    @Autowired
    private DiagramRepository diagramRepository;

    @Autowired
    private ProjectRepository projectRepository;

    @Autowired
    private MockMvc mockMvc;

    @Test
    @DisplayName("삭제: 목록·상세에서 사라지고 묘비에 삭제 직전 값(도메인 타입 포함)이 동결된다")
    void deleteFreezesValuesIntoTombstone() throws Exception {
        final var seed = seed();
        final var domain = saveDomain(seed, "일시_TS", "TIMESTAMP");
        final var term = saveTerm(seed, "등록 일시", "reg_dt", domain);

        termService.deleteTerm(seed.memberLogin(), seed.teamId(), seed.setId(), term.getId(), null);

        mockMvc
            .perform(
                get(termsPath(seed) + "/" + term.getId()).with(jwt().jwt((token) -> token.subject(seed.memberLogin())))
            )
            .andExpect(status().isNotFound());
        assertThat(termRepository.findByDictionarySet(seed.set())).isEmpty();
        final Map<String, Object> frozen = jdbcTemplate.queryForMap(
            "SELECT * FROM retired_terms WHERE id = ?",
            term.getId()
        );
        assertThat(frozen)
            .containsEntry("logical_name", "등록 일시")
            .containsEntry("physical_name", "reg_dt")
            .containsEntry("domain_id", domain.getId())
            .containsEntry("domain_logical_name", "일시_TS")
            .containsEntry("domain_physical_type", "TIMESTAMP")
            .containsEntry("dictionary_set_id", seed.setId())
            .containsEntry("retired_by", seed.memberLogin())
            .containsEntry("retired_set_version", contentVersion(seed.setId()));
    }

    @Test
    @DisplayName("같은 논리명 재생성은 새 ID로 허용되고, 그동안 복원은 409")
    void recreateSameLogicalNameThenRestoreConflicts() {
        final var seed = seed();
        saveWord(seed, "등록", "reg");
        saveWord(seed, "일시", "dt");
        final var original = saveTerm(seed, "등록 일시", "reg_dt", null);
        termService.deleteTerm(seed.memberLogin(), seed.teamId(), seed.setId(), original.getId(), null);

        final var recreated = termService.createTerm(
            seed.memberLogin(),
            seed.teamId(),
            seed.setId(),
            "등록 일시",
            "reg_dt",
            null,
            null
        );

        assertThat(recreated.id()).isNotEqualTo(original.getId());
        assertThatThrownBy(() ->
            termService.restoreTerm(seed.memberLogin(), seed.teamId(), seed.setId(), original.getId())
        ).isInstanceOf(DuplicateException.class);
    }

    @Test
    @DisplayName("복원 API: 같은 ID·값으로 되돌리고 묘비를 지우며 세트 버전 +1, 행 버전은 삭제 전보다 크다")
    void restoreReinstatesSameIdAndValues() throws Exception {
        final var seed = seed();
        final var domain = saveDomain(seed, "일시_TS", "TIMESTAMP");
        final var term = saveTerm(seed, "등록 일시", "reg_dt", domain);
        termService.deleteTerm(seed.memberLogin(), seed.teamId(), seed.setId(), term.getId(), null);
        final var versionBefore = contentVersion(seed.setId());

        mockMvc
            .perform(
                post(termsPath(seed) + "/" + term.getId() + "/restore")
                    .with(jwt().jwt((token) -> token.subject(seed.memberLogin())))
                    .header(HttpHeaders.ACCEPT_LANGUAGE, "en")
            )
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.id").value(term.getId()))
            .andExpect(jsonPath("$.physicalName").value("reg_dt"))
            .andExpect(jsonPath("$.domainId").value(domain.getId()))
            .andExpect(jsonPath("$.version").value(1));

        assertThat(contentVersion(seed.setId())).isEqualTo(versionBefore + 1);
        assertThat(
            jdbcTemplate.queryForObject("SELECT count(*) FROM retired_terms WHERE id = ?", Long.class, term.getId())
        ).isZero();
        assertThat(
            jdbcTemplate.queryForObject(
                "SELECT operation FROM dictionary_change_logs WHERE set_id = ? ORDER BY id DESC LIMIT 1",
                String.class,
                seed.setId()
            )
        ).isEqualTo("RESTORE");
    }

    @Test
    @DisplayName("복원: 동결 도메인이 세트에서 사라졌으면 400, 묘비가 없으면 404")
    void restoreRejectsMissingDomainOrTombstone() {
        final var seed = seed();
        final var domain = saveDomain(seed, "일시_TS", "TIMESTAMP");
        final var term = saveTerm(seed, "등록 일시", "reg_dt", domain);
        termService.deleteTerm(seed.memberLogin(), seed.teamId(), seed.setId(), term.getId(), null);
        domainService.deleteDomain(seed.memberLogin(), seed.teamId(), seed.setId(), domain.getId(), null);

        assertThatThrownBy(() -> termService.restoreTerm(seed.memberLogin(), seed.teamId(), seed.setId(), term.getId()))
            .isInstanceOf(BusinessException.class)
            .extracting("messageCode")
            .isEqualTo(MessageCode.ERROR_BUSINESS_TERM_RESTORE_DOMAIN_MISSING.code());
        assertThatThrownBy(() -> termService.restoreTerm(seed.memberLogin(), seed.teamId(), seed.setId(), 987_654_321L))
            .isInstanceOf(EntityNotFoundException.class)
            .extracting("messageCode")
            .isEqualTo(MessageCode.ERROR_NOT_FOUND_RETIRED_TERM.code());
    }

    @Test
    @DisplayName("세트 재바인딩: 같은 세트면 폐기 termId를 유지하고, 다른 세트로 바꾸면 제거한다")
    void rebindingKeepsRetiredReferencesOfTheSameSet() {
        final var seed = seed();
        final var term = saveTerm(seed, "등록 일시", "reg_dt", null);
        termService.deleteTerm(seed.memberLogin(), seed.teamId(), seed.setId(), term.getId(), null);
        final var project = projectRepository.save(new Project("dp-project", null, seed.team()));
        final var content =
            "{\"nodes\":[{\"id\":\"t1\",\"data\":{\"label\":\"t\",\"columns\":[" +
            "{\"id\":\"c1\",\"name\":\"reg_dt\",\"type\":\"TIMESTAMP\",\"termId\":" +
            term.getId() +
            "}]}}],\"edges\":[]}";
        final var diagram = diagramRepository.save(new Diagram("dp-diagram", null, project, content, seed.set()));

        final var sameSet = diagramService.updateDiagramDictionarySet(
            seed.adminLogin(),
            seed.teamId(),
            project.getId(),
            diagram.getId(),
            seed.setId()
        );
        assertThat(sameSet.invalidatedTermBindingCount()).isZero();
        assertThat(diagramRepository.findById(diagram.getId()).orElseThrow().getContent()).contains(
            "\"termId\":" + term.getId()
        );

        final var otherSet = dictionarySetRepository.save(
            new DictionarySet("dp-other-" + seed.setId(), null, seed.team(), false)
        );
        final var moved = diagramService.updateDiagramDictionarySet(
            seed.adminLogin(),
            seed.teamId(),
            project.getId(),
            diagram.getId(),
            otherSet.getId()
        );
        assertThat(moved.invalidatedTermBindingCount()).isEqualTo(1);
    }

    @Test
    @DisplayName("세트 삭제는 그 세트의 묘비도 지운다")
    void deletingSetRemovesItsTombstones() {
        final var seed = seed();
        final var term = saveTerm(seed, "등록 일시", "reg_dt", null);
        termService.deleteTerm(seed.memberLogin(), seed.teamId(), seed.setId(), term.getId(), null);

        dictionarySetService.deleteDictionarySet(seed.adminLogin(), seed.teamId(), seed.setId());

        assertThat(
            jdbcTemplate.queryForObject(
                "SELECT count(*) FROM retired_terms WHERE dictionary_set_id = ?",
                Long.class,
                seed.setId()
            )
        ).isZero();
    }

    /**
     * 용어 API 경로.
     *
     * @param seed 시드
     * @return 경로
     */
    private String termsPath(Seed seed) {
        return "/api/teams/" + seed.teamId() + "/dictionary-sets/" + seed.setId() + "/terms";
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
