package com.smarterd.domain.dictionary.service;

import static com.smarterd.domain.dictionary.entity.DictionaryChangeOperation.CREATE;
import static com.smarterd.domain.dictionary.entity.DictionaryChangeOperation.DELETE;
import static com.smarterd.domain.dictionary.entity.DictionaryChangeOperation.RESTORE;
import static com.smarterd.domain.dictionary.entity.DictionaryChangeOperation.UPDATE;
import static com.smarterd.domain.dictionary.entity.DictionaryEntryType.TERM;

import com.smarterd.domain.common.exception.BusinessException;
import com.smarterd.domain.common.exception.DuplicateException;
import com.smarterd.domain.common.exception.EntityNotFoundException;
import com.smarterd.domain.common.message.MessageCode;
import com.smarterd.domain.dictionary.entity.DictionarySet;
import com.smarterd.domain.dictionary.entity.Domain;
import com.smarterd.domain.dictionary.entity.RetiredTerm;
import com.smarterd.domain.dictionary.entity.Term;
import com.smarterd.domain.dictionary.repository.DomainRepository;
import com.smarterd.domain.dictionary.repository.RetiredTermRepository;
import com.smarterd.domain.dictionary.repository.TermRepository;
import com.smarterd.domain.team.entity.Team;
import com.smarterd.domain.team.service.TeamService;
import com.smarterd.domain.user.entity.User;
import com.smarterd.domain.user.service.AuthService;
import com.smarterd.utils.AppStringUtils;
import java.time.Instant;
import java.util.List;
import java.util.Objects;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.lang.Nullable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 용어(이름 사전) 관련 비즈니스 로직 서비스.
 *
 * <p>용어 CRUD를 처리하며, 팀 소속 여부, 논리명 중복, 도메인 소속 검증을 수행한다.</p>
 */
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class TermService {

    private static final int MAX_PAGE_SIZE = 5_000;

    /** 용어 레포지토리 */
    private final TermRepository termRepository;

    /** 도메인 서비스 (도메인 참조 조회) */
    private final DomainService domainService;

    /** 인증 서비스 (사용자 조회) */
    private final AuthService authService;

    /** 팀 서비스 (팀 조회, 멤버십 확인) */
    private final TeamService teamService;

    /** 사전 세트 서비스 */
    private final DictionarySetService dictionarySetService;

    /** 용어 물리명 조합 정책 */
    private final TermCompositionPolicy termCompositionPolicy;

    /** 세트 버전 증가·변경 로그 */
    private final DictionaryChangeRecorder dictionaryChangeRecorder;
    private final DictionarySetCapacityPolicy dictionarySetCapacityPolicy;

    /** 삭제된 용어 묘비 레포지토리 */
    private final RetiredTermRepository retiredTermRepository;

    /** 도메인 레포지토리 (복원 시 동결 도메인 확인) */
    private final DomainRepository domainRepository;

    /**
     * 용어를 생성한다.
     *
     * @param loginId 요청 사용자의 로그인 ID
     * @param teamId  팀 ID
     * @param setId   사전 세트 ID
     * @param logicalName 생성할 논리명
     * @param physicalName 생성할 물리명
     * @param domainId 연결할 도메인 ID
     * @param description 생성할 설명
     * @return 생성된 용어 결과
     */
    @Transactional
    public TermResult createTerm(
        String loginId,
        Long teamId,
        Long setId,
        String logicalName,
        String physicalName,
        Long domainId,
        String description
    ) {
        final var context = verifyWriteAccess(loginId, teamId, setId);
        final var change = dictionaryChangeRecorder.begin(context.dictionarySet(), loginId);
        dictionarySetCapacityPolicy.verifyCanAdd(TERM, context.dictionarySet(), 1);

        if (termRepository.existsByDictionarySetAndLogicalName(context.dictionarySet(), logicalName)) {
            throw new DuplicateException(MessageCode.ERROR_DUPLICATE_TERM_LOGICAL_NAME.code(), logicalName);
        }

        termCompositionPolicy.verifyNewTerm(context.dictionarySet(), logicalName, physicalName);
        final var domain = resolveDomain(domainId, context.team(), context.dictionarySet());

        final var term = Term.builder()
            .logicalName(logicalName)
            .physicalName(physicalName)
            .description(description)
            .team(context.team())
            .dictionarySet(context.dictionarySet())
            .domain(domain)
            .build();
        termRepository.save(Objects.requireNonNull(term));
        dictionaryChangeRecorder.record(change, TERM, term.getId(), CREATE, null, DictionaryEntryStates.term(term));

        return toTermResult(term);
    }

    /**
     * 팀의 용어 목록을 조회한다.
     *
     * @param loginId       요청 사용자의 로그인 ID
     * @param teamId        팀 ID
     * @param setId         사전 세트 ID
     * @param page          페이지 번호
     * @param size          페이지 크기
     * @param keyword       복합 검색어
     * @return 용어 결과 페이지
     */
    public Page<TermResult> getTerms(String loginId, Long teamId, Long setId, int page, int size, String keyword) {
        final var context = verifyReadAccess(loginId, teamId, setId);

        final var pageable = PageRequest.of(
            Math.max(page, 0),
            Math.min(Math.max(size, 1), MAX_PAGE_SIZE),
            Sort.by(Sort.Order.asc("logicalName"), Sort.Order.asc("id"))
        );
        final var normalizedKeyword = AppStringUtils.trimToNull(keyword);
        final var resultPage = (
            normalizedKeyword == null
                ? termRepository.findByDictionarySet(context.dictionarySet(), pageable)
                : termRepository.searchByDictionarySet(context.dictionarySet(), normalizedKeyword, pageable)
        ).map(TermService::toTermResult);
        return resultPage;
    }

    /**
     * 엑셀 내보내기용 전체 용어 목록을 조회한다.
     *
     * @param loginId 요청 사용자의 로그인 ID
     * @param teamId 팀 ID
     * @param setId 사전 세트 ID
     * @return 사전 세트명과 정렬된 용어 목록
     */
    public TermExportResult getTermsForExport(String loginId, Long teamId, Long setId) {
        final var context = verifyReadAccess(loginId, teamId, setId);
        final var terms = termRepository
            .findByDictionarySetOrderByLogicalNameAscIdAsc(context.dictionarySet())
            .stream()
            .map(TermService::toTermResult)
            .toList();
        return new TermExportResult(context.dictionarySet().getName(), terms);
    }

    /**
     * 용어 상세를 조회한다.
     *
     * @param loginId 요청 사용자의 로그인 ID
     * @param teamId  팀 ID
     * @param setId   사전 세트 ID
     * @param termId  용어 ID
     * @return 용어 결과
     */
    public TermResult getTerm(String loginId, Long teamId, Long setId, Long termId) {
        verifyReadAccess(loginId, teamId, setId);

        final var term = findTermById(termId);
        verifyTermBelongsToTeam(term, teamId);
        verifyTermBelongsToSet(term, setId);

        return toTermResult(term);
    }

    /**
     * 용어를 수정한다.
     *
     * @param loginId 요청 사용자의 로그인 ID
     * @param teamId  팀 ID
     * @param setId   사전 세트 ID
     * @param termId  용어 ID
     * @param logicalName 변경할 논리명
     * @param physicalName 변경할 물리명
     * @param domainId 변경할 도메인 ID
     * @param description 변경할 설명
     * @param expectedVersion 기대 행 버전 (nullable, 불일치 시 409)
     * @return 수정된 용어 결과
     */
    @Transactional
    public TermResult updateTerm(
        String loginId,
        Long teamId,
        Long setId,
        Long termId,
        String logicalName,
        String physicalName,
        Long domainId,
        String description,
        @Nullable Long expectedVersion
    ) {
        final var context = verifyWriteAccess(loginId, teamId, setId);
        final var change = dictionaryChangeRecorder.begin(context.dictionarySet(), loginId);

        final var term = findTermById(termId);
        verifyTermBelongsToTeam(term, teamId);
        verifyTermBelongsToSet(term, setId);
        DictionaryEntryVersionCheck.verify(expectedVersion, term.getVersion(), TERM, termId);
        final var before = DictionaryEntryStates.term(term);

        if (termRepository.existsByDictionarySetAndLogicalNameAndIdNot(context.dictionarySet(), logicalName, termId)) {
            throw new DuplicateException(MessageCode.ERROR_DUPLICATE_TERM_LOGICAL_NAME.code(), logicalName);
        }

        termCompositionPolicy.verifyChangedTerm(
            context.dictionarySet(),
            term.getPhysicalName(),
            logicalName,
            physicalName
        );
        final var domain = resolveDomain(domainId, context.team(), context.dictionarySet());
        term.update(logicalName, physicalName, domain, description);
        termRepository.flush();
        dictionaryChangeRecorder.record(change, TERM, term.getId(), UPDATE, before, DictionaryEntryStates.term(term));

        return toTermResult(term);
    }

    /**
     * 용어를 삭제한다 (결정 ③: 삭제 직전 값을 묘비에 동결한 소프트 삭제).
     *
     * <p>문서가 가진 {@code termId}는 묘비로 계속 해석되어 폐기 표시와 동결값을 보여 줄 수 있다.</p>
     *
     * @param loginId 요청 사용자의 로그인 ID
     * @param teamId  팀 ID
     * @param setId   사전 세트 ID
     * @param termId  용어 ID
     * @param expectedVersion 기대 행 버전 (nullable, 불일치 시 409)
     */
    @Transactional
    public void deleteTerm(String loginId, Long teamId, Long setId, Long termId, @Nullable Long expectedVersion) {
        final var context = verifyWriteAccess(loginId, teamId, setId);
        final var change = dictionaryChangeRecorder.begin(context.dictionarySet(), loginId);

        final var term = Objects.requireNonNull(findTermById(termId));
        verifyTermBelongsToTeam(term, teamId);
        verifyTermBelongsToSet(term, setId);
        DictionaryEntryVersionCheck.verify(expectedVersion, term.getVersion(), TERM, termId);
        final var before = DictionaryEntryStates.term(term);

        retiredTermRepository.save(RetiredTerm.freeze(term, change.setVersion(), Instant.now(), loginId));
        termRepository.delete(term);
        dictionaryChangeRecorder.record(change, TERM, termId, DELETE, before, null);
    }

    /**
     * 삭제된 용어를 같은 ID와 삭제 직전 값으로 복원한다.
     *
     * <p>같은 세트에 같은 논리명의 활성 용어가 있으면 409, 동결된 도메인이 세트에 없으면 400으로 거부한다(값이 조용히
     * 바뀌지 않도록). 복원은 새 물리명을 만들지 않으므로 단어 조합 검사를 하지 않는다. 복원된 행 버전은 삭제 전보다 1 크다.</p>
     *
     * <p>한계: v3 클라이언트는 활성 목록에 없는 {@code termId}를 문서(Y.Doc)에서 지우거나 같은 논리명의 다른 용어로
     * 바꾼다. v3가 편집 중이던 문서에서 이미 끊긴 참조는 복원해도 돌아오지 않는다. 그래서 이 서버는 v4 클라이언트와 함께
     * 배포하고 최소 편집 버전 4 전환(E1)을 짧게 가져간다.</p>
     *
     * @param loginId 요청 사용자의 로그인 ID
     * @param teamId  팀 ID
     * @param setId   사전 세트 ID
     * @param termId  삭제된 용어 ID
     * @return 복원된 용어 결과
     */
    @Transactional
    public TermResult restoreTerm(String loginId, Long teamId, Long setId, Long termId) {
        final var context = verifyWriteAccess(loginId, teamId, setId);
        final var change = dictionaryChangeRecorder.begin(context.dictionarySet(), loginId);

        final var retired = retiredTermRepository
            .findById(Objects.requireNonNull(termId, "termId must not be null"))
            .filter((found) -> found.getTeamId().equals(teamId) && found.getDictionarySetId().equals(setId))
            .orElseThrow(() -> new EntityNotFoundException(MessageCode.ERROR_NOT_FOUND_RETIRED_TERM.code(), termId));
        if (termRepository.existsByDictionarySetAndLogicalName(context.dictionarySet(), retired.getLogicalName())) {
            throw new DuplicateException(
                MessageCode.ERROR_DUPLICATE_TERM_LOGICAL_NAME.code(),
                retired.getLogicalName()
            );
        }
        if (retired.getDomainId() != null && !domainExistsInSet(retired.getDomainId(), setId)) {
            throw new BusinessException(
                MessageCode.ERROR_BUSINESS_TERM_RESTORE_DOMAIN_MISSING.code(),
                retired.getDomainLogicalName()
            );
        }

        retiredTermRepository.reinstate(retired, retired.getTermVersion() + 1, Instant.now(), loginId);
        retiredTermRepository.delete(retired);
        final var term = findTermById(termId);
        dictionaryChangeRecorder.record(change, TERM, termId, RESTORE, null, DictionaryEntryStates.term(term));
        return toTermResult(term);
    }

    /**
     * 도메인이 지정 세트에 아직 있는지 확인한다.
     *
     * @param domainId 도메인 ID
     * @param setId    사전 세트 ID
     * @return 있으면 true
     */
    private boolean domainExistsInSet(Long domainId, Long setId) {
        return domainRepository
            .findById(domainId)
            .filter((domain) -> domain.getDictionarySet() != null && domain.getDictionarySet().getId().equals(setId))
            .isPresent();
    }

    /**
     * 용어 ID로 용어를 조회한다.
     *
     * @param termId 용어 ID
     * @return 용어 엔티티
     * @throws EntityNotFoundException 용어가 존재하지 않는 경우
     */
    private Term findTermById(Long termId) {
        Objects.requireNonNull(termId, "termId must not be null");
        return termRepository
            .findById(termId)
            .orElseThrow(() -> new EntityNotFoundException(MessageCode.ERROR_NOT_FOUND_TERM.code(), termId));
    }

    // ── 접근 검증 메서드 ──

    /**
     * 읽기 접근을 검증한다. 모든 팀 멤버가 접근 가능하다.
     *
     * @param loginId 요청 사용자의 로그인 ID
     * @param teamId  팀 ID
     * @param setId   사전 세트 ID
     * @return 검증된 접근 컨텍스트
     */
    private AccessContext verifyReadAccess(String loginId, Long teamId, Long setId) {
        final var user = authService.findUserByLoginId(loginId);
        final var team = teamService.findTeamById(teamId);
        teamService.verifyMembership(team, user);
        final var dictionarySet = dictionarySetService.findByTeamAndId(team, setId);
        return new AccessContext(user, team, dictionarySet);
    }

    /**
     * 쓰기 접근을 검증한다. ADMIN과 MEMBER만 접근 가능하다.
     *
     * @param loginId 요청 사용자의 로그인 ID
     * @param teamId  팀 ID
     * @param setId   사전 세트 ID
     * @return 검증된 접근 컨텍스트
     */
    private AccessContext verifyWriteAccess(String loginId, Long teamId, Long setId) {
        final var user = authService.findUserByLoginId(loginId);
        final var team = teamService.findTeamById(teamId);
        teamService.verifyEditable(team, user);
        final var dictionarySet = dictionarySetService.findByTeamAndId(team, setId);
        return new AccessContext(user, team, dictionarySet);
    }

    // ── 소속 검증 메서드 ──

    /**
     * 용어가 해당 팀에 소속되어 있는지 확인한다.
     *
     * @param term   용어 엔티티
     * @param teamId 팀 ID
     * @throws BusinessException 용어가 해당 팀에 소속되지 않은 경우
     */
    private void verifyTermBelongsToTeam(Term term, Long teamId) {
        if (!term.getTeam().getId().equals(teamId)) {
            throw new BusinessException(MessageCode.ERROR_BUSINESS_TERM_TEAM_MISMATCH.code());
        }
    }

    /**
     * 용어가 지정된 사전 세트에 소속되어 있는지 검증한다.
     *
     * @param term  검증 대상 용어 엔티티
     * @param setId 대상 사전 세트 ID
     * @throws BusinessException 용어가 해당 사전 세트에 소속되지 않은 경우
     */
    private void verifyTermBelongsToSet(Term term, Long setId) {
        if (term.getDictionarySet() == null || !term.getDictionarySet().getId().equals(setId)) {
            throw new BusinessException(MessageCode.ERROR_BUSINESS_DICTIONARY_SET_TEAM_MISMATCH.code());
        }
    }

    /**
     * 도메인 ID를 기반으로 도메인 엔티티를 조회한다. null이면 null을 반환한다.
     *
     * @param domainId      도메인 ID (nullable)
     * @param team          요청 팀
     * @param dictionarySet 대상 사전 세트
     * @return 도메인 엔티티 또는 null
     * @throws EntityNotFoundException 도메인이 존재하지 않는 경우
     * @throws BusinessException       도메인이 해당 팀에 소속되지 않은 경우
     */
    @Nullable
    private Domain resolveDomain(Long domainId, Team team, DictionarySet dictionarySet) {
        if (domainId == null) {
            return null;
        }
        final var domain = domainService.findDomainById(domainId);
        if (!domain.getTeam().getId().equals(team.getId())) {
            throw new BusinessException(MessageCode.ERROR_BUSINESS_TERM_DOMAIN_TEAM_MISMATCH.code());
        }
        if (domain.getDictionarySet() == null || !domain.getDictionarySet().getId().equals(dictionarySet.getId())) {
            throw new BusinessException(MessageCode.ERROR_BUSINESS_TERM_DOMAIN_SET_MISMATCH.code());
        }
        return domain;
    }

    /**
     * 용어 엔티티를 서비스 결과로 변환한다.
     *
     * @param term 용어 엔티티
     * @return 서비스 계층 용어 결과
     */
    static TermResult toTermResult(Term term) {
        final var domain = term.getDomain();
        return new TermResult(
            term.getId(),
            term.getLogicalName(),
            term.getPhysicalName(),
            term.getDescription(),
            term.getTeam().getId(),
            term.getDictionarySet() != null ? term.getDictionarySet().getId() : null,
            domain != null ? domain.getId() : null,
            domain != null ? domain.getLogicalName() : null,
            term.getCreatedAt(),
            term.getUpdatedAt(),
            term.getVersion()
        );
    }

    /**
     * 접근 검증 결과를 담는 내부 컨텍스트.
     *
     * @param user          인증된 사용자
     * @param team          대상 팀
     * @param dictionarySet 대상 사전 세트
     */
    private record AccessContext(User user, Team team, DictionarySet dictionarySet) {}

    /**
     * 용어 응답용 서비스 결과.
     *
     * @param id 용어 ID
     * @param logicalName 논리명
     * @param physicalName 물리명
     * @param description 설명
     * @param teamId 소속 팀 ID
     * @param dictionarySetId 소속 사전 세트 ID
     * @param domainId 연결 도메인 ID
     * @param domainLogicalName 연결 도메인 논리명
     * @param createdAt 생성 시각
     * @param updatedAt 수정 시각
     * @param version 행 버전
     */
    public record TermResult(
        Long id,
        String logicalName,
        String physicalName,
        String description,
        Long teamId,
        Long dictionarySetId,
        Long domainId,
        String domainLogicalName,
        Instant createdAt,
        Instant updatedAt,
        long version
    ) {}

    /**
     * 용어 사전 엑셀 내보내기 결과.
     *
     * @param dictionarySetName 사전 세트명
     * @param terms 정렬된 용어 목록
     */
    public record TermExportResult(String dictionarySetName, List<TermResult> terms) {}
}
