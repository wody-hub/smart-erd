package com.smarterd.domain.dictionary.projection;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smarterd.domain.common.exception.BusinessException;
import com.smarterd.domain.common.exception.ConflictException;
import com.smarterd.domain.common.message.MessageCode;
import com.smarterd.domain.dictionary.service.TermBulkService;
import com.smarterd.domain.dictionary.service.TermService;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Locale;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;

/**
 * S6: 서버 단어 조합 검증 (결정 ④B — 신규 또는 물리명이 바뀔 때만).
 */
class TermCompositionValidationTest extends DictionaryIntegrationTestSupport {

    @Autowired
    private TermService termService;

    @Autowired
    private TermBulkService termBulkService;

    @Test
    @DisplayName("생성: 물리명이 단어 조합과 다르면 400 mismatch")
    void createRejectsPhysicalNameDifferentFromComposition() {
        final var seed = seed();
        saveWord(seed, "등록", "reg");
        saveWord(seed, "일시", "dt");

        assertThatThrownBy(() ->
            termService.createTerm(seed.memberLogin(), seed.teamId(), seed.setId(), "등록 일시", "regdt", null, null)
        )
            .isInstanceOf(BusinessException.class)
            .extracting("messageCode")
            .isEqualTo(MessageCode.ERROR_BUSINESS_TERM_PHYSICAL_NAME_COMPOSITION_MISMATCH.code());
    }

    @Test
    @DisplayName("생성: 단어가 없으면 400 word-missing, 모호하면 400 word-ambiguous")
    void createRejectsMissingOrAmbiguousWords() {
        final var seed = seed();
        saveWord(seed, "등록", "reg");
        saveWord(seed, "사용 자", "user");
        saveWord(seed, "사용자", "usr");

        assertThatThrownBy(() ->
            termService.createTerm(seed.memberLogin(), seed.teamId(), seed.setId(), "등록 시각", "reg_tm", null, null)
        )
            .isInstanceOf(BusinessException.class)
            .extracting("messageCode")
            .isEqualTo(MessageCode.ERROR_BUSINESS_TERM_PHYSICAL_NAME_WORD_MISSING.code());
        assertThatThrownBy(() ->
            termService.createTerm(seed.memberLogin(), seed.teamId(), seed.setId(), "사용자", "user", null, null)
        )
            .isInstanceOf(BusinessException.class)
            .extracting("messageCode")
            .isEqualTo(MessageCode.ERROR_BUSINESS_TERM_PHYSICAL_NAME_WORD_AMBIGUOUS.code());
    }

    @Test
    @DisplayName("생성: 단어 조합과 같으면 저장된다")
    void createAcceptsComposedPhysicalName() {
        final var seed = seed();
        saveWord(seed, "등록", "reg");
        saveWord(seed, "일시", "dt");

        final var created = termService.createTerm(
            seed.memberLogin(),
            seed.teamId(),
            seed.setId(),
            "등록 일시",
            "reg_dt",
            null,
            null
        );

        assertThat(created.physicalName()).isEqualTo("reg_dt");
    }

    @Test
    @DisplayName("수정: 기존 불일치 용어도 물리명을 그대로 두면 설명·도메인 수정이 통과한다")
    void updateWithUnchangedPhysicalNameSkipsCompositionCheck() {
        final var seed = seed();
        saveWord(seed, "등록", "reg");
        saveWord(seed, "일시", "dt");
        final var legacy = saveTerm(seed, "등록 일시", "legacy_reg_date", null);
        final var domain = saveDomain(seed, "일시_TS", "TIMESTAMP");

        final var updated = termService.updateTerm(
            seed.memberLogin(),
            seed.teamId(),
            seed.setId(),
            legacy.getId(),
            "등록 일시",
            "legacy_reg_date",
            domain.getId(),
            "설명만 수정",
            null
        );

        assertThat(updated.physicalName()).isEqualTo("legacy_reg_date");
        assertThat(updated.description()).isEqualTo("설명만 수정");
    }

    @Test
    @DisplayName("수정: 물리명을 바꾸면 조합과 같아야 한다")
    void updateWithChangedPhysicalNameIsChecked() {
        final var seed = seed();
        saveWord(seed, "등록", "reg");
        saveWord(seed, "일시", "dt");
        final var legacy = saveTerm(seed, "등록 일시", "legacy_reg_date", null);

        assertThatThrownBy(() ->
            termService.updateTerm(
                seed.memberLogin(),
                seed.teamId(),
                seed.setId(),
                legacy.getId(),
                "등록 일시",
                "reg_date",
                null,
                null,
                null
            )
        )
            .isInstanceOf(BusinessException.class)
            .extracting("messageCode")
            .isEqualTo(MessageCode.ERROR_BUSINESS_TERM_PHYSICAL_NAME_COMPOSITION_MISMATCH.code());

        final var fixed = termService.updateTerm(
            seed.memberLogin(),
            seed.teamId(),
            seed.setId(),
            legacy.getId(),
            "등록 일시",
            "reg_dt",
            null,
            null,
            null
        );
        assertThat(fixed.physicalName()).isEqualTo("reg_dt");
    }

    @Test
    @DisplayName("대량 업로드: 조합 불일치 신규 행은 오류, 물리명이 그대로인 기존 불일치 행은 통과")
    void bulkValidationMarksCompositionErrorsPerRow() {
        final var seed = seed();
        saveWord(seed, "등록", "reg");
        saveWord(seed, "일시", "dt");
        saveWord(seed, "수정", "upd");
        saveTerm(seed, "수정 일시", "legacy_upd_date", null);
        final var csv = """
            logicalName,physicalName,domainLogicalName,description
            등록 일시,reg_dt,,
            등록 시각,reg_tm,,
            수정 일시,legacy_upd_date,,설명만
            """;

        final var validation = termBulkService.validateUpload(
            seed.memberLogin(),
            seed.teamId(),
            seed.setId(),
            csvFile(csv),
            Locale.KOREAN
        );

        assertThat(validation.validCount()).isEqualTo(2);
        assertThat(validation.errorCount()).isEqualTo(1);
        assertThat(validation.rows())
            .filteredOn((row) -> !row.valid())
            .singleElement()
            .satisfies((row) -> assertThat(row.data().get("logicalName")).isEqualTo("등록 시각"));
    }

    @Test
    @DisplayName("대량 업로드: 검증 후 단어가 바뀌어 조합이 어긋나면 저장을 거부한다")
    void bulkSaveRejectsWhenWordsChangedAfterValidation() {
        final var seed = seed();
        final var reg = saveWord(seed, "등록", "reg");
        saveWord(seed, "일시", "dt");
        final var csv = """
            logicalName,physicalName,domainLogicalName,description
            등록 일시,reg_dt,,
            """;
        final var validation = termBulkService.validateUpload(
            seed.memberLogin(),
            seed.teamId(),
            seed.setId(),
            csvFile(csv),
            Locale.KOREAN
        );
        assertThat(validation.validCount()).isEqualTo(1);
        reg.update("등록", "regist", null);
        wordRepository.save(reg);

        assertThatThrownBy(() ->
            termBulkService.bulkSave(
                seed.memberLogin(),
                seed.teamId(),
                seed.setId(),
                validation.validationToken(),
                List.of()
            )
        )
            .isInstanceOf(ConflictException.class)
            .extracting("messageCode")
            .isEqualTo(MessageCode.ERROR_BUSINESS_TERM_COMPOSITION_CHANGED_BEFORE_SAVE.code());
        assertThat(termRepository.findByDictionarySet(seed.set())).isEmpty();
    }

    /**
     * CSV 업로드 파일을 만든다.
     *
     * @param csv CSV 본문
     * @return 업로드 파일
     */
    private MockMultipartFile csvFile(String csv) {
        return new MockMultipartFile("file", "terms.csv", "text/csv", csv.getBytes(StandardCharsets.UTF_8));
    }
}
