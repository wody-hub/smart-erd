import type { DdlParseResult, ParsedTable } from './ddl-parser.js';
import type { Term } from '../types/dictionary.js';
import type { TableNode } from '../types/erd.js';

/** 용어 연결 컬럼에 용어와 다른 도메인·타입을 적은 위치 */
export interface TermOwnedOverride {
  /** 테이블 논리명 (DSL 식별자) */
  table: string;
  /** 컬럼 논리명 (DSL 식별자) */
  column: string;
}

/**
 * 비교용 논리명 키 (앞뒤 공백 제거).
 *
 * @param value 논리명
 * @returns 키 (없으면 빈 문자열)
 */
function nameKey(value: string | undefined): string {
  return value?.trim() ?? '';
}

/**
 * DSL 파싱 결과에 현재 문서의 "연결 해제" 의도를 되살린다 (순수 함수, 입력 불변).
 *
 * DSL 문법에는 해제 상태를 적을 수 없고 파서는 등록 논리명을 항상 용어에 연결한다.
 * 그래서 적용 직전에 현재 문서에서 해제된 테이블·컬럼(논리명으로 대응)을 찾아
 * 용어 ID를 지우고 사용자 물리명과 해제 표식을 유지한다. 바뀐 물리명은 관계에도 반영한다.
 * 도메인·타입은 DSL 텍스트 값(사용자 값)을 그대로 쓴다.
 *
 * @param result       DSL 파싱 결과
 * @param currentNodes 현재 문서 노드 (저장값)
 * @returns 해제 의도를 반영한 파싱 결과
 */
export function preserveUnlinkedDictionaryState(
  result: DdlParseResult,
  currentNodes: readonly TableNode[],
): DdlParseResult {
  const currentByLogical = new Map<string, TableNode>();
  for (const node of currentNodes) {
    const key = nameKey(node.data.logicalTableName);
    if (key && !currentByLogical.has(key)) currentByLogical.set(key, node);
  }
  const tableRenames = new Map<string, string>();
  const columnRenames = new Map<string, Map<string, string>>();

  const tables = result.tables.map((table): ParsedTable => {
    const current = currentByLogical.get(nameKey(table.logicalTableName));
    if (!current) return table;
    const unlinkedColumns = new Map(
      current.data.columns
        .filter((column) => column.termUnlinked && nameKey(column.logicalName))
        .map((column) => [nameKey(column.logicalName), column]),
    );
    const renames = new Map<string, string>();
    const columns = table.columns.map((column) => {
      const unlinked = unlinkedColumns.get(nameKey(column.logicalName));
      if (!unlinked) return column;
      if (unlinked.name !== column.name) renames.set(column.name, unlinked.name);
      return { ...column, name: unlinked.name, termId: undefined, termUnlinked: true };
    });
    const tableUnlinked = current.data.tableTermUnlinked === true;
    const name = tableUnlinked ? current.data.label : table.name;
    if (name !== table.name) tableRenames.set(table.name, name);
    if (renames.size > 0) columnRenames.set(table.name, renames);
    return tableUnlinked
      ? { ...table, name, tableTermId: undefined, tableTermUnlinked: true, columns }
      : { ...table, columns };
  });

  const relations = result.relations.map((relation) => ({
    ...relation,
    childTable: tableRenames.get(relation.childTable) ?? relation.childTable,
    childColumn:
      columnRenames.get(relation.childTable)?.get(relation.childColumn) ?? relation.childColumn,
    parentTable: tableRenames.get(relation.parentTable) ?? relation.parentTable,
    parentColumn:
      columnRenames.get(relation.parentTable)?.get(relation.parentColumn) ?? relation.parentColumn,
  }));
  return { ...result, tables, relations };
}

/**
 * 용어 연결 컬럼에 용어가 소유한 도메인과 다른 도메인·타입을 적은 곳을 찾는다 (결정 ②, 순수 함수).
 *
 * 연결 컬럼의 도메인은 용어가 정한다. `:도메인`이 용어 도메인과 다르거나, 도메인이 있는 용어에
 * `::타입`을 적으면 위반이다. 도메인 없는 용어의 `::타입`, 해제된 컬럼은 사용자 값이라 허용한다.
 *
 * @param result       DSL 파싱 결과 (해제 의도 반영 후)
 * @param findTermById 활성 용어 조회
 * @returns 위반 목록 (없으면 빈 배열)
 */
export function findTermOwnedOverrides(
  result: DdlParseResult,
  findTermById: (id: number) => Pick<Term, 'id' | 'domainId'> | undefined,
): TermOwnedOverride[] {
  const violations: TermOwnedOverride[] = [];
  for (const table of result.tables) {
    for (const column of table.columns) {
      if (column.termId == null) continue;
      const term = findTermById(column.termId);
      if (!term) continue;
      if ((column.domainId ?? null) !== (term.domainId ?? null)) {
        violations.push({
          table: table.logicalTableName ?? table.name,
          column: column.logicalName ?? column.name,
        });
      }
    }
  }
  return violations;
}
