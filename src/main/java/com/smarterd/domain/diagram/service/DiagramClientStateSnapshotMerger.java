package com.smarterd.domain.diagram.service;

import com.smarterd.domain.diagram.repository.DiagramRepository;
import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateFormat;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 클라이언트 전체 Y.Doc 상태를 persisted snapshot에 무손실로 병합한다 (authoritative content 저장 경로).
 *
 * <p>클라이언트 전체 상태는 기존 영속 프레임을 통째로 대체하지 않는다. 클라이언트가 상태를 인코딩한 뒤 서버가 받아
 * 영속한 다른 클라이언트의 update가 있을 수 있기 때문이다(QA r23). 대신 전체 상태가 struct·삭제를 모두 덮는
 * 프레임만 제거하고 나머지는 보존한다({@link DiagramSnapshotFrameReducer}).</p>
 */
@Component
@RequiredArgsConstructor
@Slf4j
public class DiagramClientStateSnapshotMerger {

    private final DiagramRepository diagramRepository;

    /**
     * 행 잠금 아래에서 기존 snapshot 프레임을 클라이언트 전체 상태로 줄인 snapshot을 만든다.
     * 호출한 트랜잭션 안에서 행 잠금을 잡아 같은 트랜잭션이 커밋할 때까지 flush가 끼어들지 못하게 한다.
     *
     * @param diagramId 다이어그램 ID
     * @param fullStateUpdate 클라이언트 전체 상태 update
     * @return 저장할 snapshot (YLPF)
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public byte[] mergeUnderRowLock(Long diagramId, byte[] fullStateUpdate) {
        diagramRepository.findContentRevisionForUpdate(diagramId);
        final var existing = diagramRepository.findYdocSnapshotById(diagramId).orElse(new byte[0]);
        final var reduced = DiagramSnapshotFrameReducer.reduce(YjsUpdateFormat.decode(existing), fullStateUpdate);
        final var snapshot = YjsUpdateFormat.encode(reduced.frames());
        log.info(
            "authoritative 저장 snapshot 병합: diagramId={}, superseded={}, retained={}, unparsed={}, before={}B, after={}B",
            diagramId,
            reduced.superseded(),
            reduced.retained(),
            reduced.unparsed(),
            existing.length,
            snapshot.length
        );
        return snapshot;
    }
}
