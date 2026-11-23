package com.smarterd.api.diagram.dto;

import io.swagger.v3.oas.annotations.media.Schema;

/**
 * 다이어그램 정의서 엑셀 다운로드 요청.
 *
 * @param content           현재 캔버스 기준 직렬화된 다이어그램 JSON (nullable, 투영 전 저장값)
 * @param dictionaryVersion 클라이언트가 표시 중인 사전 세트 버전 (nullable). 주면 서버 사전 버전과 다를 때 409.
 */
@Schema(description = "다이어그램 정의서 엑셀 다운로드 요청")
public record ExportDiagramWorkbookRequest(
    @Schema(description = "현재 캔버스 기준 직렬화된 다이어그램 JSON (투영 전 저장값)", nullable = true) String content,
    @Schema(
        description = "클라이언트가 표시 중인 사전 세트 버전. 서버 버전과 다르면 409 (화면·산출물 동일 버전 보장)",
        nullable = true,
        example = "12"
    )
    Long dictionaryVersion
) {}
