import {
  annotateBaseline,
  type ProjectTableFn,
} from '@/collaboration/plugins/erd/erd-dictionary-writer';
import type { DdlParseResult } from '@/lib/ddl-parser';
import { projectNodesForOutput } from '@/lib/dictionary-projection';
import { generateDsl, type DslGeneratorDictionary } from '@/lib/dsl-generator';
import { parseDsl, type DslDictionary } from '@/lib/dsl-parser';
import type { ERDEdge, TableNode } from '@/types/erd';

/**
 * 현재 문서로 DSL 편집 기준선을 만든다 — 편집기가 문서 생성문으로 맞춰졌을 때와 같은 방식(같은 생성기로 만든
 * 텍스트를 같은 사전으로 파싱한 뒤 각 줄이 가리키는 문서 항목을 표시)이다. 표시 전용 경로(공유 초안 오버레이)가
 * 적용 경로와 같은 작성기 판정을 받게 하는 데 쓴다(쓰기 없음).
 *
 * @param nodes        현재 문서 노드
 * @param edges        현재 문서 엣지
 * @param projectTable 현재 사전 투영
 * @param lookups      DSL 생성용 용어·도메인 조회
 * @param dictionary   DSL 파싱용 사전
 * @returns 문서 항목을 표시한 기준선 (줄을 하나도 얻지 못하면 null — 작성기는 보수 판정)
 */
export function buildDocumentDslBaseline(
  nodes: TableNode[],
  edges: ERDEdge[],
  projectTable: ProjectTableFn,
  lookups: DslGeneratorDictionary,
  dictionary: DslDictionary,
): DdlParseResult | null {
  const text = generateDsl(projectNodesForOutput(nodes, projectTable), edges, lookups);
  const parsed = parseDsl(text, dictionary).result;
  // 파싱 오류가 있어도 파싱된 줄은 부분 기준선으로 쓴다(적용 경로와 같다).
  return parsed.errors.length > 0 && parsed.tables.length === 0
    ? null
    : annotateBaseline(parsed, nodes, projectTable);
}
