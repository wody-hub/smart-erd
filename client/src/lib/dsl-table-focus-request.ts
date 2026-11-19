import type { BlockMetadata } from './dsl-block-contracts.js';
import type { CodeEditorTableFocusRequest } from './code-editor-table-navigation.js';
import { buildTableLockKey } from './table-lock-key.js';

/** 요청이 유효한 시간(ms). 이 안에 캔버스가 노드를 찾지 못하면 버린다. */
export const TABLE_FOCUS_REQUEST_TTL_MS = 3000;

/** 같은 테이블을 연속으로 눌러도 캔버스가 새 요청으로 인식하도록 단조 증가시키는 ID. */
let lastRequestId = 0;

/**
 * 다음 요청 ID를 만든다. 시간 기반이라 새로고침 뒤에도 이전 요청과 겹치지 않는다.
 *
 * @returns 이전보다 항상 큰 ID
 */
export function nextTableFocusRequestId(): number {
  lastRequestId = Math.max(lastRequestId + 1, Date.now());
  return lastRequestId;
}

/**
 * 투영 블록의 테이블을 ERD 캔버스에서 찾아 이동하라는 요청을 만든다.
 *
 * 캔버스는 소프트 락 키(논리·물리 이름) → 물리명 → 논리명 순으로 노드를 찾는다.
 *
 * @param metadata  블록 메타데이터
 * @param startLine 블록 머리 줄(1-기반)
 * @param endLine   블록 끝 줄(1-기반)
 * @param requestId 요청 ID(기본은 새 ID)
 * @returns 캔버스 포커스 요청
 */
export function buildTableFocusRequest(
  metadata: Pick<BlockMetadata, 'tablePhysicalName' | 'tableLogicalName'>,
  startLine: number,
  endLine: number,
  requestId: number = nextTableFocusRequestId(),
): CodeEditorTableFocusRequest {
  const logicalName = metadata.tableLogicalName?.trim() || null;
  return {
    requestId,
    tableKey: buildTableLockKey({
      physicalName: metadata.tablePhysicalName,
      logicalName: logicalName ?? undefined,
      columns: [],
    }),
    physicalName: metadata.tablePhysicalName,
    logicalName,
    startLine,
    endLine,
    expiresAt: Date.now() + TABLE_FOCUS_REQUEST_TTL_MS,
  };
}
