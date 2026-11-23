import { generateDsl, type DslGeneratorDictionary } from '@/lib/dsl-generator';
import { buildPreviewGraphFromDslParsedSchema } from '@/lib/dsl-preview-graph';
import {
  buildParseResultFromSharedSchemaDraft,
  type SharedSchemaDraftSnapshot,
} from '@/lib/shared-schema-draft';
import type { TableNode } from '@/types/erd';

/**
 * 원문(Y.Text) 없이 구조만 남은 공유 초안을 편집기에 복원할 DSL로 만든다 (규칙 D).
 *
 * 초안에 원문이 있으면 패널은 원문을 그대로 복원하고 이 함수를 쓰지 않는다. 이 함수는 dev 구형 구조 초안만
 * 위한 것으로 dev의 생성과 같다: 초안 값(사전 투영·명시성 추론 없음)으로 생성하므로 `::VARCHAR(255)` 같은
 * 명시 기본 타입도 dev처럼 남는다.
 *
 * @param snapshot   구조 초안 스냅샷
 * @param dictionary 용어·도메인 역조회 (dev 생성기와 같은 입력)
 * @returns 복원 DSL 원문
 */
export function generateDslFromSharedSchemaDraftSnapshot(
  snapshot: SharedSchemaDraftSnapshot,
  dictionary: DslGeneratorDictionary,
): string {
  if (snapshot.isIntentionalBlank && snapshot.isConfirmedBlank) {
    return '';
  }
  const graph = buildPreviewGraphFromDslParsedSchema(
    buildParseResultFromSharedSchemaDraft(snapshot),
    [],
    [],
    snapshot.positions,
  );
  return generateDsl(
    graph.nodes.map((node): TableNode => ({ ...node, type: 'table' })),
    graph.edges,
    dictionary,
  );
}
