package com.smarterd.domain.diagram.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.smarterd.domain.common.exception.ConflictException;
import com.smarterd.domain.diagram.entity.Diagram;
import com.smarterd.domain.dictionary.entity.DictionarySet;
import com.smarterd.domain.dictionary.service.DictionarySnapshot;
import com.smarterd.domain.dictionary.service.DictionarySnapshotService;
import com.smarterd.domain.dictionary.service.DomainService.DomainResult;
import com.smarterd.domain.dictionary.service.TermService.TermResult;
import com.smarterd.domain.project.entity.Project;
import com.smarterd.domain.team.entity.Team;
import com.smarterd.domain.user.entity.User;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 서버 Excel 산출물이 사전 투영값을 쓰는지 검증한다 (P4).
 */
@ExtendWith(MockitoExtension.class)
class DiagramDictionaryProjectionServiceTest {

    private static final String STORED = """
        {"nodes":[{"id":"t1","type":"table","data":{
          "label":"t_event","logicalTableName":"이벤트",
          "columns":[
            {"id":"c1","name":"reg_dt","logicalName":"등록 일시","type":"TIMESTAMP","termId":20,"domainId":11},
            {"id":"c2","name":"memo","logicalName":"비고","type":"TEXT"}
          ]}}],"edges":[],"groups":[]}
        """;

    @Mock
    private DiagramService diagramService;

    @Mock
    private DictionarySnapshotService snapshotService;

    @Test
    void columnDefinitionUsesTheProjectedDictionaryValues() {
        final var diagram = buildDiagram(STORED, 748L);
        when(diagramService.loadReadableDiagram("tester", 1L, 10L, 100L)).thenReturn(diagram);
        when(snapshotService.getSnapshot("tester", 1L, 748L)).thenReturn(snapshotV2());
        final var objectMapper = new ObjectMapper();
        final var service = new DiagramColumnDefinitionExportService(
            diagramService,
            objectMapper,
            new DiagramDictionaryProjectionService(snapshotService, objectMapper)
        );

        final var sheet = service
            .generateColumnDefinition("tester", 1L, 10L, 100L, null, null)
            .excelBook()
            .getSheetAt(0);

        assertThat(sheet.getRow(2).getCell(3).getStringCellValue()).isEqualTo("reg_dt_v2");
        assertThat(sheet.getRow(2).getCell(7).getStringCellValue()).isEqualTo("TIMESTAMPTZ");
        assertThat(sheet.getRow(3).getCell(3).getStringCellValue()).isEqualTo("memo");
    }

    @Test
    void requestedDictionaryVersionMustMatchTheServerVersion() {
        final var diagram = buildDiagram(STORED, 748L);
        when(snapshotService.getSnapshot("tester", 1L, 748L)).thenReturn(snapshotV2());
        final var service = new DiagramDictionaryProjectionService(snapshotService, new ObjectMapper());

        assertThatThrownBy(() -> service.projectContent("tester", 1L, diagram, STORED, 1L))
            .isInstanceOf(ConflictException.class)
            .hasMessageContaining("dictionary-snapshot-version-conflict");
        assertThat(service.projectContent("tester", 1L, diagram, STORED, 2L)).contains("reg_dt_v2");
        assertThat(service.projectContent("tester", 1L, diagram, STORED, null)).contains("reg_dt_v2");
    }

    @Test
    void exportAndProjectionServicesReadInOneRepeatableReadTransaction() {
        for (final var type : new Class<?>[] {
            DiagramDictionaryProjectionService.class,
            DiagramTableDefinitionExportService.class,
            DiagramColumnDefinitionExportService.class,
            DiagramIndexDefinitionExportService.class,
        }) {
            final var transactional = type.getAnnotation(Transactional.class);
            assertThat(transactional).as(type.getSimpleName()).isNotNull();
            assertThat(transactional.readOnly()).as(type.getSimpleName()).isTrue();
            assertThat(transactional.isolation()).as(type.getSimpleName()).isEqualTo(Isolation.REPEATABLE_READ);
        }
    }

    @Test
    void diagramWithoutDictionarySetKeepsStoredContent() {
        final var diagram = buildDiagram(STORED, null);
        final var service = new DiagramDictionaryProjectionService(snapshotService, new ObjectMapper());

        assertThat(service.projectContent("tester", 1L, diagram, STORED, null)).isEqualTo(STORED);
    }

    /**
     * 용어 물리명·도메인 타입이 바뀐 v2 스냅샷.
     *
     * @return 스냅샷
     */
    private static DictionarySnapshot snapshotV2() {
        final var now = Instant.EPOCH;
        return new DictionarySnapshot(
            748L,
            2L,
            1,
            List.of(new TermResult(20L, "등록 일시", "reg_dt_v2", null, 1L, 748L, 11L, "일시", now, now, 1L)),
            List.of(
                new DomainResult(11L, "일시", null, null, null, null, null, "TIMESTAMPTZ", null, 1L, 748L, now, now, 1L)
            ),
            List.of(),
            List.of()
        );
    }

    /**
     * 테스트 다이어그램을 만든다.
     *
     * @param content 본문
     * @param setId   사전 세트 ID (없으면 세트 없음)
     * @return 다이어그램
     */
    private static Diagram buildDiagram(String content, Long setId) {
        final var owner = User.builder().loginId("riskzero").password("hashed").name("Risk Zero").build();
        final var team = Team.builder().name("core-team").owner(owner).build();
        final var project = Project.builder().name("common").description("Shared database").team(team).build();
        DictionarySet set = null;
        if (setId != null) {
            set = new DictionarySet("기본", null, team, true);
            ReflectionTestUtils.setField(set, "id", setId);
        }
        return Diagram.builder().name("mail-diagram").project(project).content(content).dictionarySet(set).build();
    }
}
