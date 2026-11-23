package com.smarterd.domain.dictionary.projection;

import static org.assertj.core.api.Assertions.assertThat;

import com.smarterd.domain.diagram.entity.Diagram;
import com.smarterd.domain.diagram.repository.DiagramRepository;
import com.smarterd.domain.diagram.service.DiagramDictionaryBindingService;
import com.smarterd.domain.dictionary.service.TermService;
import com.smarterd.domain.project.entity.Project;
import com.smarterd.domain.project.repository.ProjectRepository;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 리뷰 항목 1: 재바인딩이 유효 용어 ID(활성 + 묘비)를 읽는 사이에 복원·삭제가 커밋돼도, 같은 세트의 참조를
 * "무효"로 보고 지우면 안 된다. 활성·묘비 ID를 한 SQL 문장(한 스냅샷)으로 읽어야 성립한다.
 */
class BindingRestoreRaceTest extends DictionaryIntegrationTestSupport {

    @Autowired
    private TermService termService;

    @Autowired
    private DiagramDictionaryBindingService bindingService;

    @Autowired
    private DiagramRepository diagramRepository;

    @Autowired
    private ProjectRepository projectRepository;

    @Test
    @DisplayName("삭제·복원이 반복되는 동안 같은 세트로 재바인딩해도 참조가 무효로 판정되지 않는다")
    void rebindingNeverDropsReferenceWhileTermFlipsBetweenActiveAndRetired() throws Exception {
        final var seed = seed();
        final var term = saveTerm(seed, "등록 일시", "reg_dt", null);
        final var project = projectRepository.save(new Project("dp-race", null, seed.team()));
        final var content =
            "{\"nodes\":[{\"id\":\"t1\",\"data\":{\"label\":\"t\",\"columns\":[" +
            "{\"id\":\"c1\",\"name\":\"reg_dt\",\"type\":\"TIMESTAMP\",\"termId\":" +
            term.getId() +
            "}]}}],\"edges\":[]}";
        final var diagramId = diagramRepository
            .save(new Diagram("dp-race", null, project, content, seed.set()))
            .getId();
        final var stop = new AtomicBoolean(false);
        final var flips = new AtomicInteger();
        final var executor = Executors.newSingleThreadExecutor();
        final var flipper = executor.submit(() -> {
            while (!stop.get()) {
                termService.deleteTerm(seed.memberLogin(), seed.teamId(), seed.setId(), term.getId(), null);
                termService.restoreTerm(seed.memberLogin(), seed.teamId(), seed.setId(), term.getId());
                flips.incrementAndGet();
            }
            return null;
        });

        var dropped = 0;
        try {
            for (var i = 0; i < 600; i++) {
                // 매번 DB의 원본을 다시 읽은 분리 엔티티로 판정만 한다(본문 변경은 저장되지 않음).
                final var detached = diagramRepository.findById(diagramId).orElseThrow();
                dropped += bindingService.invalidateBindings(detached, seed.set()).invalidatedTermBindingCount();
            }
        } finally {
            stop.set(true);
            flipper.get(60, TimeUnit.SECONDS);
            executor.shutdownNow();
        }

        assertThat(flips.get()).as("writer must actually flip").isGreaterThan(20);
        assertThat(dropped).as("valid reference judged invalid").isZero();
    }
}
