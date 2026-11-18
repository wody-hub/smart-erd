package com.smarterd.domain.diagram.websocket.session;

import com.smarterd.domain.common.exception.DomainAccessDeniedException;
import com.smarterd.domain.diagram.repository.DiagramRepository;
import com.smarterd.domain.team.service.TeamService;
import com.smarterd.domain.user.repository.UserRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * DB에서 사용자의 다이어그램 편집 권한을 조회한다.
 *
 * <p>REST 변경 API가 쓰는 {@link TeamService#verifyEditable}를 그대로 재사용하므로
 * 역할 판단 기준이 REST와 어긋나지 않는다. 캐싱은 {@link CachedDiagramWriteAccessPolicy}가 담당한다.</p>
 */
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class DiagramWriteAccessResolver {

    private final DiagramRepository diagramRepository;
    private final UserRepository userRepository;
    private final TeamService teamService;

    /**
     * 사용자가 다이어그램이 속한 팀에서 편집 가능한 역할(ADMIN/MEMBER)인지 조회한다.
     *
     * @param diagramId 다이어그램 ID
     * @param userId 인증 userId (숫자 문자열)
     * @return 편집 가능하면 {@code true}. 다이어그램/사용자 미존재, 팀 미소속, VIEWER이면 {@code false}
     * @throws RuntimeException DB 조회 자체가 실패한 경우(호출 측이 fail-closed 처리한다)
     */
    public boolean canEdit(Long diagramId, String userId) {
        final long parsedUserId;
        try {
            parsedUserId = Long.parseLong(userId);
        } catch (NumberFormatException e) {
            return false;
        }
        final var diagram = diagramRepository.findByIdWithProjectAndTeam(diagramId).orElse(null);
        final var user = userRepository.findById(parsedUserId).orElse(null);
        if (diagram == null || user == null) {
            return false;
        }
        try {
            teamService.verifyEditable(diagram.getProject().getTeam(), user);
            return true;
        } catch (DomainAccessDeniedException e) {
            return false;
        }
    }
}
