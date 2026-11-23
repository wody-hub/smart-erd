package com.smarterd.domain.diagram.service;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.smarterd.domain.common.exception.ConflictException;
import com.smarterd.domain.common.message.MessageCode;
import com.smarterd.domain.diagram.entity.Diagram;
import com.smarterd.domain.dictionary.service.DictionarySnapshotService;
import com.smarterd.utils.AppStringUtils;
import lombok.RequiredArgsConstructor;
import org.springframework.lang.Nullable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 서버 산출물(정의서 Excel 3종)이 읽는 다이어그램 JSON에 사전 투영을 적용한다 (P4).
 *
 * <p>요청 JSON(현재 캔버스 저장값)과 저장 본문 모두 같은 규칙으로 투영해 화면·클라이언트 산출물과 값을 맞춘다.
 * 클라이언트가 표시 중인 사전 버전을 주면 서버 사전 버전과 같을 때만 투영한다(다르면 409) — 화면·DSL·DDL·Excel이
 * 같은 사전 버전의 같은 투영값을 쓴다(I4). 세트 버전과 용어·도메인·폐기 용어 조회는 REPEATABLE READ 한 트랜잭션에서
 * 읽어 조회 사이에 커밋이 끼어들지 않는다(바깥 트랜잭션 격리가 기본이면 안쪽 선언은 무시되므로 산출물 서비스도 같은
 * 격리를 선언한다).</p>
 */
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
public class DiagramDictionaryProjectionService {

    private final DictionarySnapshotService snapshotService;
    private final ObjectMapper objectMapper;

    /**
     * 다이어그램 JSON을 다이어그램에 연결된 사전 세트 스냅샷으로 투영한다.
     *
     * <p>세트가 없거나 본문이 비었거나 JSON이 아니면 원문을 그대로 돌려준다(기존 산출물 동작 유지).</p>
     *
     * @param loginId         요청 사용자 로그인 ID
     * @param teamId          팀 ID
     * @param diagram         대상 다이어그램 (읽기 권한 확인 완료)
     * @param content         다이어그램 JSON (nullable, 투영 전 저장값)
     * @param expectedVersion 클라이언트가 표시 중인 사전 세트 버전 (nullable이면 검사하지 않음)
     * @return 투영된 JSON 또는 원문
     * @throws ConflictException 사전 세트 버전이 {@code expectedVersion}과 다를 때 (409)
     */
    @Nullable
    public String projectContent(
        String loginId,
        Long teamId,
        Diagram diagram,
        @Nullable String content,
        @Nullable Long expectedVersion
    ) {
        final var dictionarySet = diagram.getDictionarySet();
        if (AppStringUtils.isBlank(content) || dictionarySet == null) {
            return content;
        }
        try {
            final var root = objectMapper.readTree(content);
            final var snapshot = snapshotService.getSnapshot(loginId, teamId, dictionarySet.getId());
            if (expectedVersion != null && snapshot.version() != expectedVersion) {
                throw new ConflictException(
                    MessageCode.ERROR_BUSINESS_DICTIONARY_SNAPSHOT_VERSION_CONFLICT.code(),
                    expectedVersion,
                    snapshot.version()
                );
            }
            final var projected = DiagramDictionaryProjector.projectContent(
                root,
                DiagramDictionaryProjector.Dictionary.of(snapshot)
            );
            return objectMapper.writeValueAsString(projected);
        } catch (JsonProcessingException e) {
            return content;
        }
    }
}
