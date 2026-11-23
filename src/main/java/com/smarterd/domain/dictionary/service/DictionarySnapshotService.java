package com.smarterd.domain.dictionary.service;

import com.smarterd.domain.common.exception.BusinessException;
import com.smarterd.domain.common.exception.EntityNotFoundException;
import com.smarterd.domain.common.message.MessageCode;
import com.smarterd.domain.dictionary.entity.DictionarySet;
import com.smarterd.domain.dictionary.repository.DictionarySetRepository;
import com.smarterd.domain.dictionary.repository.DomainRepository;
import com.smarterd.domain.dictionary.repository.RetiredTermRepository;
import com.smarterd.domain.dictionary.repository.TermRepository;
import com.smarterd.domain.dictionary.repository.WordRepository;
import com.smarterd.domain.dictionary.service.DictionarySnapshot.RetiredTermResult;
import com.smarterd.domain.team.service.TeamService;
import com.smarterd.domain.user.service.AuthService;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 사전 세트 복합 스냅샷 조회 (설계 D2, 작업 S4).
 *
 * <p>세트 버전과 용어·도메인·단어·폐기 용어를 하나의 PostgreSQL REPEATABLE READ 읽기 전용 트랜잭션에서 읽는다.
 * RR은 첫 문장 시점의 스냅샷을 트랜잭션 끝까지 쓰므로 모든 목록과 버전이 같은 커밋 시점 값이 된다(READ COMMITTED는
 * 문장마다 스냅샷이 달라 목록 사이에 커밋이 끼어든다). 읽기 전용 RR은 직렬화 실패가 나지 않는다. 페이지 나눔과 부분 결과는
 * 없으며, 상한을 넘으면 오류를 낸다. 읽기 권한은 용어 조회와 같다(팀 멤버, 세트가 그 팀 소속).</p>
 */
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
public class DictionarySnapshotService {

    /** 투영 스키마 버전 (클라이언트·서버 투영 규칙이 바뀌면 올린다) */
    public static final int PROJECTION_SCHEMA = 1;

    /** 목록당 최대 항목 수 */
    static final int MAX_ENTRIES_PER_LIST = 20_000;

    private final AuthService authService;
    private final TeamService teamService;
    private final DictionarySetService dictionarySetService;
    private final DictionarySetRepository dictionarySetRepository;
    private final TermRepository termRepository;
    private final DomainRepository domainRepository;
    private final WordRepository wordRepository;
    private final RetiredTermRepository retiredTermRepository;

    /**
     * 읽기 권한을 확인하고 현재 세트 버전만 읽는다 (조건부 조회 304 판단용).
     *
     * @param loginId 요청 사용자 loginId
     * @param teamId  팀 ID
     * @param setId   사전 세트 ID
     * @return 현재 세트 버전
     */
    public long getVersion(String loginId, Long teamId, Long setId) {
        return currentVersion(verifyReadAccess(loginId, teamId, setId));
    }

    /**
     * 세트 전체 스냅샷을 읽는다.
     *
     * @param loginId 요청 사용자 loginId
     * @param teamId  팀 ID
     * @param setId   사전 세트 ID
     * @return 스냅샷
     */
    public DictionarySnapshot getSnapshot(String loginId, Long teamId, Long setId) {
        final var dictionarySet = verifyReadAccess(loginId, teamId, setId);
        final var version = currentVersion(dictionarySet);
        verifyWithinLimit(
            List.of(
                termRepository.countByDictionarySet(dictionarySet),
                domainRepository.countByDictionarySet(dictionarySet),
                wordRepository.countByDictionarySet(dictionarySet),
                retiredTermRepository.countByDictionarySetId(dictionarySet.getId())
            ),
            MAX_ENTRIES_PER_LIST
        );
        return new DictionarySnapshot(
            dictionarySet.getId(),
            version,
            PROJECTION_SCHEMA,
            termRepository
                .findByDictionarySetOrderByLogicalNameAscIdAsc(dictionarySet)
                .stream()
                .map(TermService::toTermResult)
                .toList(),
            domainRepository
                .findByDictionarySetOrderByLogicalNameAscIdAsc(dictionarySet)
                .stream()
                .map(DomainService::toDomainResult)
                .toList(),
            wordRepository
                .findByDictionarySetOrderByLogicalNameAscIdAsc(dictionarySet)
                .stream()
                .map(WordResult::from)
                .toList(),
            retiredTermRepository
                .findByDictionarySetIdOrderByLogicalNameAscIdAsc(dictionarySet.getId())
                .stream()
                .map(RetiredTermResult::from)
                .toList()
        );
    }

    /**
     * 목록 크기가 상한 이내인지 확인한다. 넘으면 부분 결과 대신 오류를 낸다.
     *
     * @param counts 목록별 항목 수
     * @param limit  목록당 상한
     * @throws BusinessException 상한 초과 (400)
     */
    static void verifyWithinLimit(List<Long> counts, int limit) {
        if (counts.stream().anyMatch((count) -> count > limit)) {
            throw new BusinessException(MessageCode.ERROR_BUSINESS_DICTIONARY_SNAPSHOT_TOO_LARGE.code(), limit);
        }
    }

    /**
     * 같은 트랜잭션 스냅샷에서 세트 버전을 읽는다.
     *
     * @param dictionarySet 사전 세트
     * @return 세트 버전
     */
    private long currentVersion(DictionarySet dictionarySet) {
        final var version = dictionarySetRepository.findContentVersionById(dictionarySet.getId());
        if (version == null) {
            throw new EntityNotFoundException(MessageCode.ERROR_NOT_FOUND_DICTIONARY_SET.code(), dictionarySet.getId());
        }
        return version;
    }

    /**
     * 읽기 접근을 검증한다. 모든 팀 멤버가 접근 가능하다.
     *
     * @param loginId 요청 사용자 loginId
     * @param teamId  팀 ID
     * @param setId   사전 세트 ID
     * @return 사전 세트
     */
    private DictionarySet verifyReadAccess(String loginId, Long teamId, Long setId) {
        final var user = authService.findUserByLoginId(loginId);
        final var team = teamService.findTeamById(teamId);
        teamService.verifyMembership(team, user);
        return dictionarySetService.findByTeamAndId(team, setId);
    }
}
