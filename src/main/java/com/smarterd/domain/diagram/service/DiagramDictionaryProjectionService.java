package com.smarterd.domain.diagram.service;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.smarterd.domain.diagram.entity.Diagram;
import com.smarterd.domain.dictionary.service.DictionarySnapshotService;
import com.smarterd.utils.AppStringUtils;
import lombok.RequiredArgsConstructor;
import org.springframework.lang.Nullable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 서버 산출물(정의서 Excel 3종)이 읽는 다이어그램 JSON에 사전 투영을 적용한다 (P4).
 *
 * <p>요청 JSON(현재 캔버스)과 저장 본문 모두 같은 규칙으로 투영해 화면·클라이언트 산출물과 값을 맞춘다.
 * 이미 투영된 JSON을 다시 투영해도 결과는 같다(연결 컬럼은 같은 용어 값, 해제 표식은 유지).</p>
 */
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class DiagramDictionaryProjectionService {

    private final DictionarySnapshotService snapshotService;
    private final ObjectMapper objectMapper;

    /**
     * 다이어그램 JSON을 다이어그램에 연결된 사전 세트 스냅샷으로 투영한다.
     *
     * <p>세트가 없거나 본문이 비었거나 JSON이 아니면 원문을 그대로 돌려준다(기존 산출물 동작 유지).</p>
     *
     * @param loginId 요청 사용자 로그인 ID
     * @param teamId  팀 ID
     * @param diagram 대상 다이어그램 (읽기 권한 확인 완료)
     * @param content 다이어그램 JSON (nullable)
     * @return 투영된 JSON 또는 원문
     */
    @Nullable
    public String projectContent(String loginId, Long teamId, Diagram diagram, @Nullable String content) {
        final var dictionarySet = diagram.getDictionarySet();
        if (AppStringUtils.isBlank(content) || dictionarySet == null) {
            return content;
        }
        try {
            final var root = objectMapper.readTree(content);
            final var snapshot = snapshotService.getSnapshot(loginId, teamId, dictionarySet.getId());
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
