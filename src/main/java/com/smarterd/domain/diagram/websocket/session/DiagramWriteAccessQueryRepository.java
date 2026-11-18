package com.smarterd.domain.diagram.websocket.session;

import static com.smarterd.domain.diagram.entity.QDiagram.diagram;
import static com.smarterd.domain.project.entity.QProject.project;
import static com.smarterd.domain.team.entity.QTeam.team;
import static com.smarterd.domain.team.entity.QTeamMember.teamMember;

import com.querydsl.jpa.impl.JPAQueryFactory;
import com.smarterd.domain.team.entity.TeamMemberRole;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.springframework.lang.Nullable;
import org.springframework.stereotype.Repository;

/**
 * 다이어그램 쓰기 권한 판단에 필요한 팀 ID와 사용자 역할을 한 번의 SELECT로 조회한다.
 *
 * <p>다이어그램 → 프로젝트 → 팀을 조인하고 해당 사용자의 팀 멤버십을 LEFT JOIN한다.
 * 삭제된 다이어그램은 제외한다({@code findByIdWithProjectAndTeam}와 같은 조건).</p>
 */
@Repository
@RequiredArgsConstructor
public class DiagramWriteAccessQueryRepository {

    private final JPAQueryFactory queryFactory;

    /**
     * 팀 ID와 사용자의 팀 내 역할을 조회한다.
     *
     * @param diagramId 다이어그램 ID
     * @param userId 사용자 ID
     * @return 다이어그램이 없으면 비어 있고, 있으면 팀 ID와 역할(비구성원이면 역할 {@code null})
     */
    public Optional<TeamAndRole> findTeamAndRole(Long diagramId, Long userId) {
        final var row = queryFactory
            .select(team.id, teamMember.role)
            .from(diagram)
            .join(diagram.project, project)
            .join(project.team, team)
            .leftJoin(teamMember)
            .on(teamMember.team.id.eq(team.id).and(teamMember.user.id.eq(userId)))
            .where(diagram.id.eq(diagramId).and(diagram.deletedAt.isNull()))
            .fetchFirst();
        if (row == null) {
            return Optional.empty();
        }
        return Optional.of(new TeamAndRole(row.get(team.id), row.get(teamMember.role)));
    }

    /**
     * 조회 결과.
     *
     * @param teamId 팀 ID
     * @param role 사용자의 팀 내 역할. 비구성원이면 {@code null}
     */
    public record TeamAndRole(Long teamId, @Nullable TeamMemberRole role) {}
}
