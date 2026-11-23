import type { DdlParseResult, ParsedColumn, ParsedTable } from './ddl-parser.js';
import type {
  Column,
  ProjectedColumn,
  ProjectedTableData,
  TableNode,
  TableNodeData,
} from '../types/erd.js';

/** 용어 연결 컬럼에 사전이 정한 값과 다른 도메인·타입을 적은 위치 */
export interface TermOwnedOverride {
  /** 테이블 논리명 (DSL 식별자) */
  table: string;
  /** 컬럼 논리명 (DSL 식별자) */
  column: string;
}

/** 적용 직전 사전 상태 조정 옵션 */
export interface DictionaryReconcileOptions {
  /**
   * 연결 컬럼에 사전 투영 타입과 다른 타입을 적었을 때의 처리.
   * `reject`(기본): 위반으로 적용 거절 — DSL은 `:도메인`/`::타입`으로 덮어쓰기를 표현할 수 있으므로 거절한다.
   * `ignore`: 저장값 유지 — SQL DDL은 DBMS별 타입 표기가 달라 비교가 불안정하고 도메인을 표현할 수 없다.
   */
  typeOverrides?: 'reject' | 'ignore';
}

/** 적용 직전 사전 상태 조정 결과 */
export interface DictionaryReconcileResult {
  /** 저장 참조·해제 표식·사전 소유 값을 되살린 파싱 결과 */
  result: DdlParseResult;
  /** 첫 위반 (없으면 undefined) */
  violation?: TermOwnedOverride;
}

/** 저장 테이블 데이터를 화면용으로 투영하는 함수 (현재 사전 스냅샷 기준) */
export type ProjectTableFn = (data: TableNodeData) => ProjectedTableData;

/**
 * 비교용 이름 키 (앞뒤 공백 제거).
 *
 * @param value 이름
 * @returns 키 (없으면 빈 문자열)
 */
function nameKey(value: string | undefined): string {
  return value?.trim() ?? '';
}

/**
 * 타입 비교 키 (공백·대소문자 무시).
 *
 * @param value 타입
 * @returns 키
 */
function typeKey(value: string | undefined): string {
  return (value ?? '').replace(/\s+/g, '').toLowerCase();
}

/** 현재 문서의 테이블과 그 투영 */
interface CurrentTableEntry {
  /** 저장 노드 */
  node: TableNode;
  /** 투영 (현재 사전) */
  view: ProjectedTableData;
}

/** 현재 문서의 컬럼과 그 투영 */
interface CurrentColumnEntry {
  /** 저장 컬럼 */
  stored: Column;
  /** 투영 컬럼 */
  view: ProjectedColumn;
}

/**
 * 첫 항목만 남기는 색인 추가.
 *
 * @param index 색인
 * @param key   키 (빈 키는 무시)
 * @param value 값
 */
function indexFirst<T>(index: Map<string, T>, key: string, value: T): void {
  if (key && !index.has(key)) index.set(key, value);
}

/**
 * 파싱 테이블에 대응하는 현재 테이블을 찾는다 (DSL 식별자인 투영 논리명 우선, 다음은 투영 물리명 — DDL).
 *
 * @param table      파싱 테이블
 * @param byLogical  투영 논리명 색인
 * @param byPhysical 투영 물리명 색인
 * @returns 현재 테이블 항목 또는 undefined
 */
function matchTable(
  table: ParsedTable,
  byLogical: Map<string, CurrentTableEntry>,
  byPhysical: Map<string, CurrentTableEntry>,
): CurrentTableEntry | undefined {
  const logical = nameKey(table.logicalTableName ?? table.comment);
  return (logical ? byLogical.get(logical) : undefined) ?? byPhysical.get(nameKey(table.name));
}

/**
 * 파싱 컬럼에 대응하는 현재 컬럼을 찾는다 (투영 논리명 우선, 다음은 투영 물리명).
 *
 * @param column 파싱 컬럼
 * @param entry  현재 테이블 항목
 * @returns 현재 컬럼 항목 또는 undefined
 */
function matchColumn(
  column: ParsedColumn,
  entry: CurrentTableEntry,
): CurrentColumnEntry | undefined {
  const logical = nameKey(column.logicalName ?? column.comment);
  const physical = nameKey(column.name);
  let byPhysical: CurrentColumnEntry | undefined;
  for (const [index, view] of entry.view.columns.entries()) {
    const stored = entry.node.data.columns[index];
    if (!stored) continue;
    if (logical && nameKey(view.logicalName) === logical) return { stored, view };
    if (!byPhysical && physical && nameKey(view.name) === physical) byPhysical = { stored, view };
  }
  return byPhysical;
}

/**
 * 파싱 결과에 현재 문서의 사전 상태를 되살린다 (순수 함수, 입력 불변). 적용 직전 단 하나의 규칙:
 *
 * - 파서가 논리명으로 해석한 용어 ID(`termId`·`tableTermId`)는 절대 기록하지 않는다(결정 ⑤ — 연결은 읽을 때
 *   해석, 명시 선택·연결 고정만 문서에 남는다). 대응하는 현재 테이블·컬럼의 저장 참조와 해제 표식을 그대로 잇는다.
 * - 연결(명시·폐기·자동)된 테이블·컬럼의 사전 소유 필드(물리명·논리명·타입·도메인)는 텍스트로 쓰지 않는다.
 *   텍스트의 타입이 투영 타입과 다르면 위반이다(DSL `:도메인`/`::타입` 덮어쓰기 거절).
 * - 해제된 테이블·컬럼은 사용자 물리명을 유지하고 타입·도메인은 텍스트(사용자 값)를 쓴다.
 * - 새 컬럼의 타입이 자동 연결될 용어의 투영 타입과 다르면 같은 위반이다.
 * - 바뀐 물리명은 관계 양끝에도 반영한다.
 *
 * 테이블은 투영 논리명(DSL 식별자)으로, 없으면 투영 물리명(DDL)으로 대응한다. 컬럼도 같다.
 *
 * @param result       파싱 결과 (DSL 또는 SQL DDL)
 * @param currentNodes 현재 문서 노드 (저장값)
 * @param projectTable 현재 사전으로 투영하는 함수
 * @param options      타입 덮어쓰기 처리
 * @returns 조정된 파싱 결과와 첫 위반
 */
export function reconcileParsedDictionaryState(
  result: DdlParseResult,
  currentNodes: readonly TableNode[],
  projectTable: ProjectTableFn,
  options: DictionaryReconcileOptions = {},
): DictionaryReconcileResult {
  const rejectTypeOverrides = (options.typeOverrides ?? 'reject') === 'reject';
  const byLogical = new Map<string, CurrentTableEntry>();
  const byPhysical = new Map<string, CurrentTableEntry>();
  for (const node of currentNodes) {
    const entry = { node, view: projectTable(node.data) };
    indexFirst(byLogical, nameKey(entry.view.logicalTableName), entry);
    indexFirst(byPhysical, nameKey(entry.view.label), entry);
  }
  const tableRenames = new Map<string, string>();
  const columnRenames = new Map<string, Map<string, string>>();
  let violation: TermOwnedOverride | undefined;

  /**
   * 위반을 기록한다 (첫 위반만 보고).
   *
   * @param table  파싱 테이블
   * @param column 파싱 컬럼
   */
  const report = (table: ParsedTable, column: ParsedColumn) => {
    violation ??= {
      table: table.logicalTableName ?? table.comment ?? table.name,
      column: column.logicalName ?? column.comment ?? column.name,
    };
  };

  /**
   * 새 컬럼(대응 없음)이 읽을 때 자동 연결될지와 그 투영 타입을 본다.
   *
   * @param table  파싱 테이블
   * @param column 파싱 컬럼 (ID 제거 후)
   * @returns 투영 컬럼
   */
  const projectNewColumn = (table: ParsedTable, column: ParsedColumn): ProjectedColumn =>
    projectTable({
      label: table.name,
      columns: [
        {
          id: 'new',
          name: column.name,
          type: column.type,
          logicalName: column.logicalName ?? column.comment,
          domainId: column.domainId,
        },
      ],
    }).columns[0];

  const tables = result.tables.map((table): ParsedTable => {
    const entry = matchTable(table, byLogical, byPhysical);
    const renames = new Map<string, string>();
    const columns = table.columns.map((column): ParsedColumn => {
      const base: ParsedColumn = { ...column, termId: undefined, termUnlinked: undefined };
      const match = entry ? matchColumn(column, entry) : undefined;
      let next: ParsedColumn;
      if (!match) {
        const view = projectNewColumn(table, base);
        if (
          rejectTypeOverrides &&
          view.link !== 'none' &&
          typeKey(view.type) !== typeKey(column.type)
        ) {
          report(table, column);
        }
        next = base;
      } else {
        const { stored, view } = match;
        next = {
          ...base,
          termId: stored.termId,
          ...(stored.termUnlinked ? { termUnlinked: true } : {}),
        };
        if (view.link !== 'none') {
          if (rejectTypeOverrides && typeKey(view.type) !== typeKey(column.type)) {
            report(table, column);
          }
          next.name = stored.name;
          next.logicalName = stored.logicalName;
          next.type = stored.type;
          next.domainId = stored.domainId;
        } else if (stored.termUnlinked) {
          next.name = stored.name;
        }
      }
      if (next.name !== column.name) renames.set(column.name, next.name);
      return next;
    });
    let next: ParsedTable = {
      ...table,
      tableTermId: undefined,
      tableTermUnlinked: undefined,
      columns,
    };
    if (entry) {
      const { node, view } = entry;
      next = {
        ...next,
        tableTermId: node.data.tableTermId,
        ...(node.data.tableTermUnlinked ? { tableTermUnlinked: true } : {}),
      };
      if (view.tableLink !== 'none') {
        next.name = node.data.label;
        next.logicalTableName = node.data.logicalTableName;
      } else if (node.data.tableTermUnlinked) {
        next.name = node.data.label;
      }
    }
    if (next.name !== table.name) tableRenames.set(table.name, next.name);
    if (renames.size > 0) columnRenames.set(table.name, renames);
    return next;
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
  return { result: { ...result, tables, relations }, violation };
}
