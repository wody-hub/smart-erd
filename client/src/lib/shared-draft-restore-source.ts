import type { CodeModeSharedDraftSnapshot } from '@/lib/code-mode-shared-draft';
import type { DiagramPreviewPositionRecord } from '@/lib/diagram-code-draft';
import {
  extractLegacyDraftPositions,
  hasSharedSchemaDraftContent,
  type SharedSchemaDraftSnapshot,
} from '@/lib/shared-schema-draft';

/** 공유 초안 복원 방법 (규칙 D) */
export type SharedDraftRestore =
  | {
      /** 원문(Y.Text)을 그대로 복원 */
      source: 'text';
      /** 복원할 원문 */
      text: string;
      /** 원문 초안 스냅샷 */
      legacy: CodeModeSharedDraftSnapshot;
      /** 미리보기 위치 */
      positions: DiagramPreviewPositionRecord;
    }
  | {
      /** 원문이 없어 구조에서 dev와 같이 재생성 */
      source: 'structure';
      /** 구조 초안 */
      snapshot: SharedSchemaDraftSnapshot;
      /** 미리보기 위치 */
      positions: DiagramPreviewPositionRecord;
    }
  | {
      /** 복원할 공유 초안 없음 */
      source: null;
    };

/**
 * 원문 초안에 사용자가 쓴 원문(비어 있지 않은 텍스트 또는 확인된 비우기)이 있는지.
 * 구형 미리보기 그래프만 있는 경우는 원문이 아니다.
 *
 * @param legacy 원문 초안
 * @returns 원문이 있으면 true
 */
export function hasSharedDraftText(legacy: CodeModeSharedDraftSnapshot | null): boolean {
  return (
    !!legacy &&
    (legacy.text.trim().length > 0 || (legacy.isIntentionalBlank && legacy.isConfirmedBlank))
  );
}

/**
 * 공유 초안 복원 방법을 정한다 (규칙 D, 순수 함수). 도착 순서와 무관하게 같은 결과다:
 * 원문이 있으면 항상 원문, 원문이 없고 구조 초안이 있을 때만 구조 재생성.
 *
 * 위치는 dev와 같이 더 최신 초안의 좌표를 쓴다: 구조 초안이 원문보다 최신(또는 같음)이고 좌표가 있으면 구조
 * 좌표, 아니면 원문 초안의 미리보기 그래프 좌표, 그것도 없으면 구조 좌표.
 *
 * @param legacy    원문 초안 (code-mode shared draft)
 * @param structure 구조 초안 (shared schema draft)
 * @returns 복원 방법
 */
export function resolveSharedDraftRestore(
  legacy: CodeModeSharedDraftSnapshot | null,
  structure: SharedSchemaDraftSnapshot | null,
): SharedDraftRestore {
  const hasStructure = hasSharedSchemaDraftContent(structure);
  if (legacy && hasSharedDraftText(legacy)) {
    const structurePositions = hasStructure && structure ? structure.positions : {};
    const legacyPositions = extractLegacyDraftPositions(legacy);
    const structureIsNewer = hasStructure && (structure?.updatedAt ?? 0) >= (legacy.updatedAt ?? 0);
    const positions =
      structureIsNewer && Object.keys(structurePositions).length > 0
        ? structurePositions
        : Object.keys(legacyPositions).length > 0
          ? legacyPositions
          : structurePositions;
    return { source: 'text', text: legacy.text, legacy, positions };
  }
  if (hasStructure && structure) {
    return { source: 'structure', snapshot: structure, positions: structure.positions };
  }
  return { source: null };
}
