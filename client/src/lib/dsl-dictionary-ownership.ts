import type { DdlParseResult, ParsedColumn, ParsedTable } from './ddl-parser.js';
import type {
  Column,
  ProjectedColumn,
  ProjectedTableData,
  TableNode,
  TableNodeData,
} from '../types/erd.js';

/** 적용 거절 사유 */
export type DictionaryReconcileViolationReason =
  /** 연결 컬럼에 사전 투영 타입과 다른 타입을 적음 (DSL `:도메인`/`::타입` 덮어쓰기) */
  | 'type-override'
  /** 승계한 저장 물리명과 새 컬럼의 물리명이 한 테이블 안에서 겹침 */
  | 'duplicate-name';

/** 적용을 거절한 위치 */
export interface TermOwnedOverride {
  /** 거절 사유 */
  reason: DictionaryReconcileViolationReason;
  /** 테이블 식별자 (논리명 우선) */
  table: string;
  /** 컬럼 식별자 */
  column?: string;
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

/**
 * 결정적 식별 키를 만든다: 이름 + 같은 이름 사이의 순번(출현 순서).
 *
 * @param names 출현 순서대로의 이름
 * @returns 각 항목의 키 (`이름#순번`)
 */
function ordinalKeys(names: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const ordinal = seen.get(name) ?? 0;
    seen.set(name, ordinal + 1);
    return `${name}#${ordinal}`;
  });
}

/** 저장 테이블과 투영 */
interface CurrentTable {
  /** 저장 노드 */
  node: TableNode;
  /** 투영 */
  view: ProjectedTableData;
}

/**
 * 파싱 결과에 현재 문서의 사전 상태를 되살린다 (순수 함수, 입력 불변). 적용 직전 규칙 R1~R5:
 *
 * - R1 대응은 결정적 식별 키로만 한다. 테이블 키 = (투영 논리명, 없으면 라벨) + 같은 키 사이의 순번.
 *   컬럼 키 = (테이블 키, 투영 논리명 — 없으면 물리명) + 테이블 안 같은 키 사이의 순번. 점수·이동 추적·모호 판정은 없다.
 * - R2 키가 같은 항목은 저장 상태(termId·해제 표식·domainId·저장된 사전 소유 값)를 그대로 잇는다.
 *   연결(명시·폐기·자동) 항목의 텍스트 타입이 투영 타입과 다르면 `type-override`로 거절한다(DSL).
 * - R3 키가 없는 새 항목은 상태가 없다(termId·표식 없음). 텍스트에 `:도메인`을 명시한 경우에만 그 domainId를 쓴다.
 * - R4 키가 사라진 항목은 삭제다. "삭제+추가"를 이름 변경으로 추정하지 않는다 — 해제 컬럼을 텍스트로 이름 바꾸면
 *   해제 표식이 사라지고 새 이름이 용어와 맞으면 읽을 때 자동 연결된다(사용자의 텍스트 행위).
 * - R5 투영값을 저장 모델의 사전 소유 필드에 쓰지 않는다. 도메인 단독 컬럼은 텍스트 도메인이 같거나(또는 DDL처럼
 *   도메인을 표현할 수 없으면) 저장 타입·도메인을 유지하고, 다른 도메인이면 domainId만 바꾸며(타입은 도메인 소유),
 *   DSL `::타입`은 도메인 해제(타입은 사용자 값)다.
 * - 승계한 저장 물리명이 새 컬럼의 물리명과 한 테이블 안에서 겹치면 `duplicate-name`으로 거절한다.
 * - 바뀐 물리명은 관계 양끝에도 반영한다.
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
  let violation: TermOwnedOverride | undefined;
  const report = (next: TermOwnedOverride) => {
    violation ??= next;
  };

  // R1 테이블 키
  const currentTables: CurrentTable[] = currentNodes.map((node) => ({
    node,
    view: projectTable(node.data),
  }));
  const currentTableByKey = new Map(
    ordinalKeys(
      currentTables.map(({ view }) => nameKey(view.logicalTableName) || nameKey(view.label)),
    ).map((key, index) => [key, currentTables[index]]),
  );
  const parsedTableKeys = ordinalKeys(
    result.tables.map(
      (table) => nameKey(table.logicalTableName ?? table.comment) || nameKey(table.name),
    ),
  );

  /**
   * 새 컬럼(대응 없음)이 읽을 때 자동 연결될지와 그 투영 타입을 본다.
   *
   * @param table  파싱 테이블
   * @param column 파싱 컬럼 (상태 제거 후)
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

  /**
   * R2: 키가 같은 저장 컬럼의 상태를 파싱 컬럼에 잇는다.
   *
   * @param table  파싱 테이블
   * @param column 파싱 컬럼 (상태 제거 후)
   * @param stored 저장 컬럼
   * @param view   저장 컬럼의 투영
   * @returns 조정된 컬럼
   */
  const inherit = (
    table: ParsedTable,
    column: ParsedColumn,
    stored: Column,
    view: ProjectedColumn,
  ): ParsedColumn => {
    const next: ParsedColumn = {
      ...column,
      termId: stored.termId,
      termUnlinked: stored.termUnlinked ? true : undefined,
    };
    if (view.link !== 'none') {
      if (rejectTypeOverrides && typeKey(view.type) !== typeKey(column.type)) {
        report({ reason: 'type-override', table: tableLabel(table), column: columnLabel(column) });
      }
      next.name = stored.name;
      next.logicalName = stored.logicalName;
      next.type = stored.type;
      next.domainId = stored.domainId;
      return next;
    }
    if (stored.termUnlinked) next.name = stored.name;
    if (stored.domainId != null) {
      const textDomain = column.domainExplicit ? column.domainId : undefined;
      if (textDomain === stored.domainId || (textDomain == null && !rejectTypeOverrides)) {
        next.type = stored.type;
        next.domainId = stored.domainId;
      } else if (textDomain != null) {
        // 사용자가 다른 도메인을 명시: domainId만 바꾸고 타입은 도메인이 정한다(저장 타입 유지, 읽을 때 투영).
        next.type = stored.type;
        next.domainId = textDomain;
      }
      // textDomain 없음 + DSL(reject): `::타입` = 도메인 해제, 타입은 사용자 값 (파싱값 그대로)
    } else {
      // R3와 같은 규칙: 명시한 도메인만 기록
      next.domainId = column.domainExplicit ? column.domainId : undefined;
    }
    return next;
  };

  const tableRenames = new Map<string, string>();
  const columnRenames = new Map<string, Map<string, string>>();
  const tables = result.tables.map((table, tableIndex): ParsedTable => {
    const current = currentTableByKey.get(parsedTableKeys[tableIndex]);
    const storedColumnByKey = new Map<string, { stored: Column; view: ProjectedColumn }>();
    if (current) {
      const keys = ordinalKeys(
        current.view.columns.map((column) => nameKey(column.logicalName) || nameKey(column.name)),
      );
      keys.forEach((key, index) => {
        const stored = current.node.data.columns[index];
        if (stored) storedColumnByKey.set(key, { stored, view: current.view.columns[index] });
      });
    }
    const parsedColumnKeys = ordinalKeys(
      table.columns.map(
        (column) => nameKey(column.logicalName ?? column.comment) || nameKey(column.name),
      ),
    );
    const renames = new Map<string, string>();
    const columns = table.columns.map((column, index): ParsedColumn => {
      const base: ParsedColumn = { ...column, termId: undefined, termUnlinked: undefined };
      const match = storedColumnByKey.get(parsedColumnKeys[index]);
      let next: ParsedColumn;
      if (match) {
        next = inherit(table, base, match.stored, match.view);
      } else {
        const view = projectNewColumn(table, base);
        if (
          rejectTypeOverrides &&
          view.link !== 'none' &&
          typeKey(view.type) !== typeKey(column.type)
        ) {
          report({
            reason: 'type-override',
            table: tableLabel(table),
            column: columnLabel(column),
          });
        }
        next = { ...base, domainId: column.domainExplicit ? column.domainId : undefined };
      }
      if (next.name !== column.name) renames.set(column.name, next.name);
      return next;
    });
    const physicalNames = columns.map((column) => column.name.toLowerCase());
    const duplicate = physicalNames.find((name, index) => physicalNames.indexOf(name) !== index);
    if (duplicate !== undefined) {
      const index = physicalNames.lastIndexOf(duplicate);
      report({
        reason: 'duplicate-name',
        table: tableLabel(table),
        column: columnLabel(table.columns[index]),
      });
    }
    let next: ParsedTable = {
      ...table,
      tableTermId: undefined,
      tableTermUnlinked: undefined,
      columns,
    };
    if (current) {
      const { node, view } = current;
      next = {
        ...next,
        tableTermId: node.data.tableTermId,
        ...(node.data.tableTermUnlinked ? { tableTermUnlinked: true } : {}),
      };
      if (view.tableLink !== 'none') {
        next.name = node.data.label;
        next.logicalTableName = node.data.logicalTableName;
      } else if (node.data.tableTermUnlinked || !node.data.logicalTableName) {
        // 해제 테이블과 논리명 없는 테이블(DSL 식별자 = 라벨)은 저장 라벨을 유지한다.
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

/**
 * 보고용 테이블 식별자.
 *
 * @param table 파싱 테이블
 * @returns 논리명 우선 식별자
 */
function tableLabel(table: ParsedTable): string {
  return table.logicalTableName ?? table.comment ?? table.name;
}

/**
 * 보고용 컬럼 식별자.
 *
 * @param column 파싱 컬럼
 * @returns 논리명 우선 식별자
 */
function columnLabel(column: ParsedColumn): string {
  return column.logicalName ?? column.comment ?? column.name;
}
