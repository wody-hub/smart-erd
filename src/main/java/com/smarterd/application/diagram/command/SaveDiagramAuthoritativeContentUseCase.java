package com.smarterd.application.diagram.command;

import com.smarterd.domain.diagram.entity.Diagram;
import com.smarterd.domain.diagram.service.DiagramClientStateSnapshotMerger;
import com.smarterd.domain.diagram.service.DiagramSnapshotService;
import com.smarterd.domain.markdown.service.MarkdownDocumentDescriptorService;
import java.util.Objects;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * authoritative diagram content 저장과 realtime 상태 정렬을 조율하는 유스케이스.
 */
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class SaveDiagramAuthoritativeContentUseCase {

    private final DiagramSnapshotService diagramSnapshotService;
    private final DiagramClientStateSnapshotMerger clientStateSnapshotMerger;
    private final MarkdownDocumentDescriptorService markdownDocumentDescriptorService;

    /**
     * authoritative content 저장을 적용한다.
     *
     * <p>Diagram 엔티티의 authoritative content를 갱신하고, 저장 시점 snapshot이 있으면 기존 영속 프레임에
     * 무손실로 병합해(덮이는 프레임만 제거, 통째로 대체하지 않음) 같은 revision 기준으로 붙인 뒤
     * after-commit realtime reconcile을 예약한다.</p>
     *
     * @param diagram       저장 대상 다이어그램
     * @param content       authoritative content JSON
     * @param ydocSnapshot  저장 시점 전체 Y.Doc 상태 update
     */
    @Transactional
    public void execute(Diagram diagram, String content, byte[] ydocSnapshot) {
        Objects.requireNonNull(diagram);
        // 클라이언트 상태는 기존 영속 프레임과 병합한다. updateContent가 엔티티 snapshot을 비우므로(자동 flush로 DB에
        // 반영될 수 있다) 그 전에 행 잠금 아래에서 기존 프레임을 읽어 둔다.
        final var hasClientState = ydocSnapshot != null && ydocSnapshot.length > 0;
        final var appendedSnapshot = hasClientState
            ? clientStateSnapshotMerger.mergeUnderRowLock(diagram.getId(), ydocSnapshot)
            : null;
        diagram.updateContent(content);
        if (diagram.isMarkdownDocument()) {
            final var descriptor = markdownDocumentDescriptorService.describe(content);
            diagram.updateSummary(descriptor.templateKey(), descriptor.summaryText());
        }
        if (appendedSnapshot != null) {
            diagram.updateYdocSnapshot(appendedSnapshot);
            diagram.syncSnapshotRevision(diagram.getContentRevision());
        }
        diagramSnapshotService.reconcileRealtimeStateWithPersistedContentAfterCommit(diagram.getId(), ydocSnapshot);
    }
}
