package com.smarterd.domain.diagram.service;

import com.smarterd.domain.diagram.repository.DiagramRepository;
import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateFormat;
import java.util.ArrayList;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 클라이언트 전체 Y.Doc 상태를 저장 snapshot에 추가한다 (authoritative content 저장 경로).
 *
 * <p>클라이언트 전체 상태 저장은 기존 영속 데이터를 절대 대체하지 않고 추가만 한다. 클라이언트가 상태를 인코딩한 뒤
 * 서버가 받아 영속한 다른 클라이언트의 update가 있을 수 있기 때문이다(QA r23). Yjs update는 중복 적용해도 안전하다.</p>
 */
@Component
@RequiredArgsConstructor
public class DiagramClientStateSnapshotAppender {

    private final DiagramRepository diagramRepository;

    /**
     * 행 잠금 아래에서 기존 snapshot 프레임 뒤에 클라이언트 상태 프레임을 붙인 snapshot을 만든다.
     * 호출한 트랜잭션 안에서 행 잠금을 잡아 같은 트랜잭션이 커밋할 때까지 flush가 끼어들지 못하게 한다.
     *
     * @param diagramId 다이어그램 ID
     * @param fullStateUpdate 클라이언트 전체 상태 update
     * @return 저장할 snapshot (YLPF)
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public byte[] appendUnderRowLock(Long diagramId, byte[] fullStateUpdate) {
        diagramRepository.findContentRevisionForUpdate(diagramId);
        final var existing = diagramRepository.findYdocSnapshotById(diagramId).orElse(new byte[0]);
        final var frames = new ArrayList<byte[]>(YjsUpdateFormat.decode(existing));
        frames.add(fullStateUpdate);
        return YjsUpdateFormat.encode(List.copyOf(frames));
    }
}
