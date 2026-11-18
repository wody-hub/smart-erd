package com.smarterd.domain.diagram.websocket.session;

import com.smarterd.domain.team.entity.TeamMemberRole;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * DB에서 사용자의 다이어그램 편집 권한을 조회한다.
 *
 * <p>다이어그램·프로젝트·팀·멤버십을 조인한 <b>단일 SELECT</b>로 판단한다.
 * 규칙은 REST 변경 API의 {@code TeamService.verifyEditable}과 같다: 팀 구성원이면서 역할이
 * {@link TeamMemberRole#VIEWER}가 아니어야 편집 가능하다. 캐싱은 {@link CachedDiagramWriteAccessPolicy}가 담당한다.</p>
 */
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class DiagramWriteAccessResolver {

    private final DiagramWriteAccessQueryRepository queryRepository;

    /**
     * 사용자가 다이어그램이 속한 팀에서 편집 가능한 역할(ADMIN/MEMBER)인지 조회한다.
     *
     * @param diagramId 다이어그램 ID
     * @param userId 인증 userId (숫자 문자열)
     * @return 판단 결과. 다이어그램 미존재/삭제, 사용자 ID 형식 오류, 팀 미소속, VIEWER이면 {@code writable=false}
     * @throws RuntimeException DB 조회 자체가 실패한 경우(호출 측이 fail-closed 처리한다)
     */
    public WriteAccessVerdict resolve(Long diagramId, String userId) {
        final long parsedUserId;
        try {
            parsedUserId = Long.parseLong(userId);
        } catch (NumberFormatException e) {
            return WriteAccessVerdict.DENIED_UNKNOWN_DIAGRAM;
        }
        return queryRepository
            .findTeamAndRole(diagramId, parsedUserId)
            .map((row) ->
                new WriteAccessVerdict(row.role() != null && row.role() != TeamMemberRole.VIEWER, row.teamId())
            )
            .orElse(WriteAccessVerdict.DENIED_UNKNOWN_DIAGRAM);
    }
}
