/**
 * 테스트용 기준선: 편집기가 문서와 맞춰진 시점의 텍스트(문서 생성문)를 파싱한 것과 같은 결과를 투영값으로 만들고,
 * 각 줄이 가리키는 문서 항목을 표시한다 (작성기 `annotateBaseline`).
 */
import {
  annotateBaseline,
  type ProjectTableFn,
} from '../../src/collaboration/plugins/erd/erd-dictionary-writer.js';
import type { DdlParseResult } from '../../src/lib/ddl-parser.js';
import type { DbmsType, TableNode } from '../../src/types/erd.js';

/**
 * 문서 생성문 기준선을 만든다.
 *
 * @param nodes        문서 노드
 * @param projectTable 그 시점 사전 투영
 * @param dialect      SQL 방언 (DSL이면 생략)
 * @returns 문서 항목을 표시한 기준선
 */
export function documentBaseline(
  nodes: readonly TableNode[],
  projectTable: ProjectTableFn,
  dialect?: DbmsType,
): DdlParseResult {
  const parsed: DdlParseResult = {
    ...(dialect ? { dialect } : {}),
    diagnostics: [],
    errors: [],
    relations: [],
    tableRanges: [],
    tables: nodes.map((node) => {
      const view = projectTable(node.data);
      return {
        name: view.label,
        ...(dialect
          ? { comment: view.logicalTableName ?? undefined }
          : { logicalTableName: view.logicalTableName ?? undefined }),
        columns: view.columns.map((column) => ({
          name: column.name,
          type: column.type,
          pk: column.pk ?? false,
          nullable: column.nullable ?? true,
          autoIncrement: column.autoIncrement ?? false,
          ...(dialect
            ? { comment: column.logicalName ?? undefined }
            : { logicalName: column.logicalName ?? undefined }),
        })),
      };
    }),
  } as DdlParseResult;
  return annotateBaseline(parsed, nodes, projectTable);
}
