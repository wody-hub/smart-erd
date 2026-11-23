package com.smarterd.domain.team.service;

import com.smarterd.api.team.dto.AddMemberRequest;
import com.smarterd.api.team.dto.CreateTeamRequest;
import com.smarterd.api.team.dto.MyRoleResponse;
import com.smarterd.api.team.dto.TeamMemberResponse;
import com.smarterd.api.team.dto.TeamResponse;
import com.smarterd.api.team.dto.UpdateMemberRoleRequest;
import com.smarterd.api.team.dto.UpdateTeamRequest;
import com.smarterd.domain.common.exception.BusinessException;
import com.smarterd.domain.common.exception.DomainAccessDeniedException;
import com.smarterd.domain.common.exception.DuplicateException;
import com.smarterd.domain.common.exception.EntityNotFoundException;
import com.smarterd.domain.common.message.MessageCode;
import com.smarterd.domain.diagram.repository.DiagramRepository;
import com.smarterd.domain.diagram.service.DiagramSnapshotService;
import com.smarterd.domain.diagram.websocket.room.DiagramRoomManager;
import com.smarterd.domain.dictionary.entity.DictionaryChangeOperation;
import com.smarterd.domain.dictionary.entity.DictionaryEntryType;
import com.smarterd.domain.dictionary.repository.DictionarySetRepository;
import com.smarterd.domain.dictionary.repository.DomainRepository;
import com.smarterd.domain.dictionary.repository.RetiredTermRepository;
import com.smarterd.domain.dictionary.repository.TermRepository;
import com.smarterd.domain.dictionary.repository.WordRepository;
import com.smarterd.domain.dictionary.service.DictionaryChangeRecorder;
import com.smarterd.domain.project.repository.ProjectRepository;
import com.smarterd.domain.team.entity.Team;
import com.smarterd.domain.team.entity.TeamMember;
import com.smarterd.domain.team.entity.TeamMemberRole;
import com.smarterd.domain.team.event.TeamMembershipChangedEvent;
import com.smarterd.domain.team.repository.TeamMemberRepository;
import com.smarterd.domain.team.repository.TeamRepository;
import com.smarterd.domain.user.entity.User;
import com.smarterd.domain.user.repository.UserRepository;
import com.smarterd.domain.user.service.AuthService;
import java.util.List;
import java.util.Objects;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 팀 관련 비즈니스 로직 서비스.
 *
 * <p>
 * 팀 CRUD, 멤버 초대·제거·역할 변경 등을 처리한다.
 * </p>
 */
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class TeamService {

    /** 팀 레포지토리 */
    private final TeamRepository teamRepository;

    /** 팀 멤버 레포지토리 */
    private final TeamMemberRepository teamMemberRepository;

    /** 사용자 레포지토리 */
    private final UserRepository userRepository;

    /** 인증 서비스 (사용자 조회) */
    private final AuthService authService;

    /** 멤버십 변경 도메인 이벤트 발행기 (권한 캐시 무효화 등) */
    private final ApplicationEventPublisher eventPublisher;

    /** 프로젝트 레포지토리 (팀 삭제 cascade용) */
    private final ProjectRepository projectRepository;

    /** 다이어그램 레포지토리 (팀 삭제 cascade용) */
    private final DiagramRepository diagramRepository;

    /** 다이어그램 방 관리자 (팀 삭제 시 WebSocket 세션 정리용) */
    private final DiagramRoomManager roomManager;

    /** 다이어그램 스냅샷 서비스 (팀 삭제 시 컴팩션 쿨다운 정리용) */
    private final DiagramSnapshotService diagramSnapshotService;

    /** 도메인 레포지토리 (팀 삭제 cascade용) */
    private final DomainRepository domainRepository;

    /** 용어 레포지토리 (팀 삭제 cascade용) */
    private final TermRepository termRepository;

    /** 삭제된 용어 묘비 레포지토리 */
    private final RetiredTermRepository retiredTermRepository;

    /** 사전 세트 레포지토리 (팀 삭제 cascade용) */
    private final DictionarySetRepository dictionarySetRepository;

    /** 단어 레포지토리 (팀 삭제 cascade용) */
    private final WordRepository wordRepository;

    /** 세트 버전 증가·변경 로그 (팀 삭제 시 세트 행 선잠금) */
    private final DictionaryChangeRecorder dictionaryChangeRecorder;

    /**
     * 새 팀을 생성한다.
     *
     * @param loginId 요청 사용자의 로그인 ID
     * @param request 팀 생성 요청
     * @return 생성된 팀 응답
     */
    @Transactional
    public TeamResponse createTeam(String loginId, CreateTeamRequest request) {
        final var user = authService.findUserByLoginId(loginId);

        final var team = Team.builder().name(request.name()).owner(user).build();
        teamRepository.save(Objects.requireNonNull(team));

        final var member = TeamMember.builder().team(team).user(user).role(TeamMemberRole.ADMIN).build();
        teamMemberRepository.save(Objects.requireNonNull(member));

        return TeamResponse.from(team);
    }

    /**
     * 요청 사용자가 속한 팀 목록을 조회한다.
     *
     * @param loginId 요청 사용자의 로그인 ID
     * @return 팀 응답 목록
     */
    public List<TeamResponse> getMyTeams(String loginId) {
        final var user = authService.findUserByLoginId(loginId);
        return teamMemberRepository
            .findByUserWithTeamAndOwner(user)
            .stream()
            .map((m) -> TeamResponse.from(m.getTeam()))
            .toList();
    }

    /**
     * 팀 상세 정보를 조회한다.
     *
     * @param loginId 요청 사용자의 로그인 ID
     * @param teamId  팀 ID
     * @return 팀 응답
     */
    public TeamResponse getTeam(String loginId, Long teamId) {
        final var user = authService.findUserByLoginId(loginId);
        final var team = findTeamById(teamId);
        verifyMembership(team, user);
        return TeamResponse.from(team);
    }

    /**
     * 팀에 새 멤버를 초대한다.
     *
     * @param loginId 요청 사용자의 로그인 ID
     * @param teamId  팀 ID
     * @param request 멤버 추가 요청
     * @return 추가된 멤버 응답
     */
    @Transactional
    public TeamMemberResponse addMember(String loginId, Long teamId, AddMemberRequest request) {
        final var requester = authService.findUserByLoginId(loginId);
        final var team = findTeamById(teamId);
        verifyAdmin(team, requester);

        final var targetUser = authService.findUserByLoginId(request.loginId());

        if (teamMemberRepository.existsByTeamAndUser(team, targetUser)) {
            throw new DuplicateException(MessageCode.ERROR_DUPLICATE_MEMBER.code(), request.loginId());
        }

        final var member = TeamMember.builder().team(team).user(targetUser).role(request.role()).build();
        teamMemberRepository.save(Objects.requireNonNull(member));
        eventPublisher.publishEvent(new TeamMembershipChangedEvent(team.getId()));

        return TeamMemberResponse.from(member);
    }

    /**
     * 팀에서 멤버를 제거한다.
     *
     * @param loginId 요청 사용자의 로그인 ID
     * @param teamId  팀 ID
     * @param userId  제거할 사용자 ID
     */
    @Transactional
    public void removeMember(String loginId, Long teamId, Long userId) {
        final var requester = authService.findUserByLoginId(loginId);
        final var team = findTeamById(teamId);
        verifyAdmin(team, requester);

        final var targetUser = findUserById(userId);

        if (team.getOwner().getId().equals(targetUser.getId())) {
            throw new BusinessException(MessageCode.ERROR_BUSINESS_REMOVE_OWNER.code());
        }

        final var member = teamMemberRepository
            .findByTeamAndUser(team, targetUser)
            .orElseThrow(() -> new DomainAccessDeniedException(MessageCode.ERROR_ACCESS_DENIED_NOT_MEMBER.code()));
        teamMemberRepository.delete(Objects.requireNonNull(member));
        eventPublisher.publishEvent(new TeamMembershipChangedEvent(team.getId()));
    }

    /**
     * 팀 멤버의 역할을 변경한다.
     *
     * @param loginId 요청 사용자의 로그인 ID
     * @param teamId  팀 ID
     * @param userId  대상 사용자 ID
     * @param request 역할 변경 요청
     * @return 변경된 멤버 응답
     */
    @Transactional
    public TeamMemberResponse updateMemberRole(
        String loginId,
        Long teamId,
        Long userId,
        UpdateMemberRoleRequest request
    ) {
        final var requester = authService.findUserByLoginId(loginId);
        final var team = findTeamById(teamId);
        verifyAdmin(team, requester);

        final var targetUser = findUserById(userId);

        if (team.getOwner().getId().equals(targetUser.getId())) {
            throw new BusinessException(MessageCode.ERROR_BUSINESS_CHANGE_OWNER_ROLE.code());
        }

        final var member = teamMemberRepository
            .findByTeamAndUser(team, targetUser)
            .orElseThrow(() -> new DomainAccessDeniedException(MessageCode.ERROR_ACCESS_DENIED_NOT_MEMBER.code()));
        if (member.getRole() != request.role()) {
            member.changeRole(request.role());
            // 역할이 실제로 바뀐 경우에만 알린다. 무변경 요청이 다른 사용자의 권한 캐시를 흔들지 않게 한다.
            eventPublisher.publishEvent(new TeamMembershipChangedEvent(team.getId()));
        }

        return TeamMemberResponse.from(member);
    }

    /**
     * 팀의 멤버 목록을 조회한다.
     *
     * @param loginId 요청 사용자의 로그인 ID
     * @param teamId  팀 ID
     * @return 멤버 응답 목록
     */
    public List<TeamMemberResponse> getMembers(String loginId, Long teamId) {
        final var user = authService.findUserByLoginId(loginId);
        final var team = findTeamById(teamId);
        verifyMembership(team, user);
        return teamMemberRepository.findByTeam(team).stream().map(TeamMemberResponse::from).toList();
    }

    /**
     * 현재 사용자의 팀 내 역할을 조회한다.
     *
     * @param loginId 요청 사용자의 로그인 ID
     * @param teamId  팀 ID
     * @return 역할 응답
     */
    public MyRoleResponse getMyRole(String loginId, Long teamId) {
        final var user = authService.findUserByLoginId(loginId);
        final var team = findTeamById(teamId);
        final var member = teamMemberRepository
            .findByTeamAndUser(team, user)
            .orElseThrow(() -> new DomainAccessDeniedException(MessageCode.ERROR_ACCESS_DENIED_NOT_MEMBER.code()));
        return new MyRoleResponse(member.getRole());
    }

    /**
     * 팀의 멤버 수를 조회한다.
     *
     * @param team 팀 엔티티
     * @return 멤버 수
     */
    public long countMembers(Team team) {
        return teamMemberRepository.countByTeam(team);
    }

    /**
     * 팀 이름을 변경한다. (ADMIN 전용)
     *
     * @param loginId 요청 사용자의 로그인 ID
     * @param teamId  팀 ID
     * @param request 팀 수정 요청
     * @return 수정된 팀 응답
     */
    @Transactional
    public TeamResponse updateTeam(String loginId, Long teamId, UpdateTeamRequest request) {
        final var user = authService.findUserByLoginId(loginId);
        final var team = findTeamById(teamId);
        verifyAdmin(team, user);
        team.rename(request.name());
        return TeamResponse.from(team);
    }

    /**
     * 팀을 삭제한다. 모든 하위 리소스를 함께 삭제한다. (ADMIN 전용)
     *
     * @param loginId 요청 사용자의 로그인 ID
     * @param teamId  팀 ID
     */
    @Transactional
    public void deleteTeam(String loginId, Long teamId) {
        final var user = authService.findUserByLoginId(loginId);
        // 잠금 순서: 팀 행 → 세트 행(ID 오름차순) → 자식 행. 팀 행을 먼저 잡아 세트 생성(팀 행 잠금)과 세트 열거를 직렬화한다.
        // NO KEY UPDATE라 사전 쓰기의 FK 확인(KEY SHARE)은 막지 않는다.
        final var team = Objects.requireNonNull(findTeamByIdForUpdate(teamId));
        verifyAdmin(team, user);

        // 일반 사전 쓰기와 같은 순서로 팀의 세트 행을 ID 오름차순으로 먼저 잠근다(교착 방지, 그 사이 생긴 묘비도 함께 삭제).
        final var setChanges = dictionarySetRepository
            .findByTeamOrderByIdAsc(team)
            .stream()
            .map((dictionarySet) -> dictionaryChangeRecorder.begin(dictionarySet, loginId))
            .toList();

        // WebSocket 세션 정리 + CASCADE 삭제: Diagram → Project → Term → Word → Domain → Set → Team(+Members)
        final var projects = projectRepository.findByTeam(team);
        if (!projects.isEmpty()) {
            for (final var project : projects) {
                for (final var diagram : diagramRepository.findAllByProject(project)) {
                    final var diagramId = Objects.requireNonNull(diagram.getId());
                    roomManager.discardRoom(diagramId);
                    diagramSnapshotService.clearCompactionCoolDown(diagramId);
                }
            }
            diagramRepository.deleteByProjectIn(projects);
            projectRepository.deleteByTeam(team);
        }
        termRepository.deleteByTeam(team);
        retiredTermRepository.deleteByTeamId(team.getId());
        wordRepository.deleteByTeam(team);
        domainRepository.deleteByTeam(team);
        dictionarySetRepository.deleteByTeam(team);
        teamRepository.delete(team); // members는 orphanRemoval
        setChanges.forEach((change) ->
            dictionaryChangeRecorder.record(
                change,
                DictionaryEntryType.SET,
                change.setId(),
                DictionaryChangeOperation.DELETE,
                null,
                null
            )
        );
        eventPublisher.publishEvent(new TeamMembershipChangedEvent(team.getId()));
    }

    /**
     * 팀 ID로 팀을 조회한다.
     *
     * @param teamId 팀 ID
     * @return 팀 엔티티
     * @throws EntityNotFoundException 팀이 존재하지 않는 경우
     */
    public Team findTeamById(Long teamId) {
        return teamRepository
            .findByIdWithOwner(teamId)
            .orElseThrow(() -> new EntityNotFoundException(MessageCode.ERROR_NOT_FOUND_TEAM.code(), teamId));
    }

    /**
     * 팀 ID로 팀을 비관적 락과 함께 조회한다.
     *
     * <p>동일 팀 범위의 동시 쓰기 경쟁을 직렬화해야 할 때 사용한다.</p>
     *
     * @param teamId 팀 ID
     * @return 팀 엔티티
     * @throws EntityNotFoundException 팀이 존재하지 않는 경우
     */
    public Team findTeamByIdForUpdate(Long teamId) {
        return teamRepository
            .findByIdForUpdate(teamId)
            .orElseThrow(() -> new EntityNotFoundException(MessageCode.ERROR_NOT_FOUND_TEAM.code(), teamId));
    }

    /**
     * 사용자가 팀의 멤버인지 확인한다.
     *
     * @param team 팀 엔티티
     * @param user 사용자 엔티티
     * @throws DomainAccessDeniedException 팀 멤버가 아닌 경우
     */
    public void verifyMembership(Team team, User user) {
        if (!teamMemberRepository.existsByTeamAndUser(team, user)) {
            throw new DomainAccessDeniedException(MessageCode.ERROR_ACCESS_DENIED_NOT_MEMBER.code());
        }
    }

    /**
     * 사용자가 팀에서 편집 가능한 역할(ADMIN 또는 MEMBER)인지 확인한다.
     * VIEWER는 읽기 전용이므로 DomainAccessDeniedException을 발생시킨다.
     *
     * @param team 팀 엔티티
     * @param user 사용자 엔티티
     * @throws DomainAccessDeniedException 팀 멤버가 아니거나 VIEWER인 경우
     */
    public void verifyEditable(Team team, User user) {
        final var member = teamMemberRepository
            .findByTeamAndUser(team, user)
            .orElseThrow(() -> new DomainAccessDeniedException(MessageCode.ERROR_ACCESS_DENIED_NOT_MEMBER.code()));
        if (member.getRole() == TeamMemberRole.VIEWER) {
            throw new DomainAccessDeniedException(MessageCode.ERROR_ACCESS_DENIED_VIEWER_READONLY.code());
        }
    }

    private User findUserById(Long userId) {
        return userRepository
            .findById(Objects.requireNonNull(userId))
            .orElseThrow(() -> new EntityNotFoundException(MessageCode.ERROR_NOT_FOUND_USER.code(), userId));
    }

    private void verifyAdmin(Team team, User user) {
        final var member = teamMemberRepository
            .findByTeamAndUser(team, user)
            .orElseThrow(() -> new DomainAccessDeniedException(MessageCode.ERROR_ACCESS_DENIED_NOT_MEMBER.code()));
        if (member.getRole() != TeamMemberRole.ADMIN) {
            throw new DomainAccessDeniedException(MessageCode.ERROR_ACCESS_DENIED_NOT_ADMIN.code());
        }
    }
}
