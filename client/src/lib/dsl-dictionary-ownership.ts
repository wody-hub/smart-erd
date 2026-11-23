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
  /** 연결·해제 상태를 가진 저장 항목의 대응이 모호함 (일대일 대응 불가) */
  | 'ambiguous';

/** 적용을 거절한 위치 */
export interface TermOwnedOverride {
  /** 거절 사유 */
  reason: DictionaryReconcileViolationReason;
  /** 테이블 식별자 (논리명 우선) */
  table: string;
  /** 컬럼 식별자 (테이블 단위 거절이면 undefined) */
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

/** 승계 후보 (저장 항목 + 투영) */
interface Candidate<TStored, TView> {
  /** 저장값 */
  stored: TStored;
  /** 투영값 */
  view: TView;
  /** 투영 논리명 (DSL 식별자 — 없으면 물리명이 식별자다) */
  logical: string;
  /** 투영 물리명 */
  physical: string;
  /** 연결·해제·도메인 상태를 가져 대응이 확실해야 하는 항목인지 */
  important: boolean;
  /** 보고용 식별자 */
  label: string;
}

/** 파싱 항목 (대응 입력) */
interface ParsedItem<T> {
  /** 파싱값 */
  parsed: T;
  /** 논리명 식별자 (DSL 논리명 또는 DDL COMMENT) */
  logical: string;
  /** 물리명 */
  physical: string;
  /** 보고용 식별자 */
  label: string;
}

/**
 * 파싱 항목과 후보의 대응 점수 (논리명·물리명 각 1점; 논리명이 없는 저장 항목은 물리명이 식별자를 겸한다).
 *
 * @param item      파싱 항목
 * @param candidate 후보
 * @returns 0~2
 */
function matchScore<T, S, V>(item: ParsedItem<T>, candidate: Candidate<S, V>): number {
  const identifier = candidate.logical || candidate.physical;
  const logical = item.logical !== '' && item.logical === identifier ? 1 : 0;
  const physical = item.physical !== '' && item.physical === candidate.physical ? 1 : 0;
  return logical + physical;
}

/** 일대일 대응 결과 */
interface Assignment<T, S, V> {
  /** 파싱 항목 → 후보 */
  matches: Map<ParsedItem<T>, Candidate<S, V>>;
  /** 모호한 항목 (첫 번째) */
  ambiguous?: { label: string };
}

/**
 * 파싱 항목과 저장 후보를 일대일로 대응시킨다 (순수 함수).
 *
 * 점수 2(논리명+물리명) → 1(둘 중 하나) 순으로, 양쪽 모두 유일할 때만 대응한다. 같은 점수에서 파싱 항목이
 * 후보 여럿을 노리거나 후보 하나를 파싱 항목 여럿이 노리면, 그 후보(또는 노린 후보 중 하나)가 연결·해제·도메인
 * 상태를 가질 때 모호로 보고한다. 상태 없는 항목의 모호함은 새 항목·삭제로 처리한다.
 *
 * @param items      파싱 항목
 * @param candidates 저장 후보
 * @param minScore   대응에 필요한 최소 점수
 * @returns 대응과 모호 항목
 */
function assignOneToOne<T, S, V>(
  items: ParsedItem<T>[],
  candidates: Candidate<S, V>[],
  minScore = 1,
): Assignment<T, S, V> {
  const matches = new Map<ParsedItem<T>, Candidate<S, V>>();
  const claimed = new Set<Candidate<S, V>>();
  let ambiguous: { label: string } | undefined;
  for (const level of [2, 1]) {
    if (level < minScore) break;
    const wanted = new Map<Candidate<S, V>, ParsedItem<T>[]>();
    const options = new Map<ParsedItem<T>, Candidate<S, V>[]>();
    for (const item of items) {
      if (matches.has(item)) continue;
      const found = candidates.filter(
        (candidate) => !claimed.has(candidate) && matchScore(item, candidate) === level,
      );
      if (found.length === 0) continue;
      options.set(item, found);
      for (const candidate of found)
        wanted.set(candidate, [...(wanted.get(candidate) ?? []), item]);
    }
    for (const [item, found] of options) {
      if (found.length === 1 && wanted.get(found[0])!.length === 1) {
        matches.set(item, found[0]);
        claimed.add(found[0]);
        continue;
      }
      if (ambiguous) continue;
      const contested = found.find((candidate) => wanted.get(candidate)!.length > 1);
      if (contested?.important) ambiguous = { label: contested.label };
      else if (found.length > 1 && found.some((candidate) => candidate.important))
        ambiguous = { label: item.label };
    }
  }
  return { matches, ambiguous };
}

/**
 * 테이블·컬럼이 연결·해제·도메인 상태를 가지는지 (대응이 확실해야 하는 항목).
 *
 * @param column 저장 컬럼
 * @returns 상태가 있으면 true
 */
function columnHasLinkState(column: Column): boolean {
  return column.termId != null || column.termUnlinked === true || column.domainId != null;
}

/**
 * 컬럼 후보를 만든다.
 *
 * @param node 저장 노드
 * @param view 투영
 * @returns 후보 목록
 */
function columnCandidates(
  node: TableNode,
  view: ProjectedTableData,
): Candidate<Column, ProjectedColumn>[] {
  return view.columns.flatMap((viewColumn, index) => {
    const stored = node.data.columns[index];
    if (!stored) return [];
    return [
      {
        stored,
        view: viewColumn,
        logical: nameKey(viewColumn.logicalName),
        physical: nameKey(viewColumn.name),
        important: columnHasLinkState(stored),
        label: viewColumn.logicalName ?? viewColumn.name,
      },
    ];
  });
}

/**
 * 파싱 컬럼을 대응 입력으로 만든다.
 *
 * @param column 파싱 컬럼
 * @returns 대응 입력
 */
function parsedColumnItem(column: ParsedColumn): ParsedItem<ParsedColumn> {
  return {
    parsed: column,
    logical: nameKey(column.logicalName ?? column.comment),
    physical: nameKey(column.name),
    label: column.logicalName ?? column.comment ?? column.name,
  };
}

/**
 * 파싱 결과에 현재 문서의 사전 상태를 되살린다 (순수 함수, 입력 불변). 적용 직전 단 하나의 규칙:
 *
 * - 파서가 논리명으로 해석한 용어 ID(`termId`·`tableTermId`)는 절대 기록하지 않는다(결정 ⑤ — 연결은 읽을 때
 *   해석, 명시 선택·연결 고정만 문서에 남는다). 대응하는 현재 테이블·컬럼의 저장 참조와 해제 표식을 그대로 잇는다.
 * - 대응은 일대일이다: 테이블을 먼저(투영 논리명·물리명 점수), 그 안에서 컬럼을, 마지막으로 남은 컬럼을 테이블 밖
 *   (이동 컬럼, 논리명+물리명 모두 일치할 때만)에서 대응한다. 한 저장 후보는 최대 한 번 승계된다.
 *   연결·해제·도메인 상태를 가진 항목의 대응이 모호하거나, 그런 저장 컬럼이 사라졌는데 같은 테이블에 새 컬럼이
 *   있으면 쓰기 전에 `ambiguous`로 거절한다(순수 삭제는 허용).
 * - 연결(명시·폐기·자동)된 테이블·컬럼의 사전 소유 필드(물리명·논리명·타입·도메인)는 텍스트로 쓰지 않는다.
 *   텍스트의 타입이 투영 타입과 다르면 `type-override`다(DSL `:도메인`/`::타입` 덮어쓰기 거절).
 * - 도메인 단독 컬럼의 타입은 도메인이 정한다: 텍스트가 같은 도메인을 적었거나(또는 DDL처럼 도메인을 표현할 수
 *   없으면) 저장 타입·도메인을 유지하고, 다른 도메인이면 새 도메인과 그 타입을, DSL `::타입`이면 도메인 해제를 쓴다.
 * - 해제된 테이블·컬럼은 사용자 물리명을 유지한다. 새 컬럼의 타입이 자동 연결될 용어의 투영 타입과 다르면 위반이다.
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

  // 1. 테이블 일대일 대응
  const tableCandidates: Candidate<TableNode, ProjectedTableData>[] = currentNodes.map((node) => {
    const view = projectTable(node.data);
    return {
      stored: node,
      view,
      logical: nameKey(view.logicalTableName),
      physical: nameKey(view.label),
      important:
        node.data.tableTermId != null ||
        node.data.tableTermUnlinked === true ||
        node.data.columns.some(columnHasLinkState),
      label: view.logicalTableName ?? view.label,
    };
  });
  const tableItems: ParsedItem<ParsedTable>[] = result.tables.map((table) => ({
    parsed: table,
    logical: nameKey(table.logicalTableName ?? table.comment),
    physical: nameKey(table.name),
    label: table.logicalTableName ?? table.comment ?? table.name,
  }));
  const tableAssignment = assignOneToOne(tableItems, tableCandidates);
  if (tableAssignment.ambiguous) {
    report({ reason: 'ambiguous', table: tableAssignment.ambiguous.label });
  }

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

  /**
   * 대응된 저장 컬럼의 상태를 파싱 컬럼에 잇는다.
   *
   * @param table     파싱 테이블
   * @param column    파싱 컬럼
   * @param candidate 저장 후보
   * @returns 조정된 컬럼
   */
  const inherit = (
    table: ParsedTable,
    column: ParsedColumn,
    candidate: Candidate<Column, ProjectedColumn>,
  ): ParsedColumn => {
    const { stored, view } = candidate;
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
      const textDomain = column.domainId;
      const keepsDomain =
        textDomain === stored.domainId || (textDomain == null && !rejectTypeOverrides);
      if (keepsDomain) {
        next.type = stored.type;
        next.domainId = stored.domainId;
      }
    }
    return next;
  };

  // 2. 테이블 안 컬럼 대응 → 남은 컬럼(이동) 대응
  const columnPlans = new Map<ParsedTable, Map<ParsedColumn, Candidate<Column, ProjectedColumn>>>();
  const leftoverCandidates: Candidate<Column, ProjectedColumn>[] = [];
  const leftoverItems: Array<{ table: ParsedTable; item: ParsedItem<ParsedColumn> }> = [];
  for (const tableItem of tableItems) {
    const tableCandidate = tableAssignment.matches.get(tableItem);
    const items = tableItem.parsed.columns.map(parsedColumnItem);
    if (!tableCandidate) {
      leftoverItems.push(...items.map((item) => ({ table: tableItem.parsed, item })));
      continue;
    }
    const candidates = columnCandidates(tableCandidate.stored, tableCandidate.view);
    const assignment = assignOneToOne(items, candidates);
    if (assignment.ambiguous) {
      report({ reason: 'ambiguous', table: tableItem.label, column: assignment.ambiguous.label });
    }
    const plan = new Map<ParsedColumn, Candidate<Column, ProjectedColumn>>();
    for (const [item, candidate] of assignment.matches) plan.set(item.parsed, candidate);
    columnPlans.set(tableItem.parsed, plan);
    const unmatchedItems = items.filter((item) => !assignment.matches.has(item));
    const unmatchedImportant = candidates.filter(
      (candidate) => candidate.important && ![...assignment.matches.values()].includes(candidate),
    );
    // 상태 있는 저장 컬럼이 사라졌는데 같은 테이블에 새 컬럼이 있으면 이름을 모두 바꾼 것일 수 있다.
    if (unmatchedImportant.length > 0 && unmatchedItems.length > 0) {
      report({ reason: 'ambiguous', table: tableItem.label, column: unmatchedImportant[0].label });
    }
    leftoverCandidates.push(...unmatchedImportant);
    leftoverItems.push(...unmatchedItems.map((item) => ({ table: tableItem.parsed, item })));
  }
  // 테이블 대응이 없는 저장 테이블의 상태 있는 컬럼도 이동 후보다.
  for (const candidate of tableCandidates) {
    if ([...tableAssignment.matches.values()].includes(candidate)) continue;
    leftoverCandidates.push(
      ...columnCandidates(candidate.stored, candidate.view).filter((column) => column.important),
    );
  }
  const moved = assignOneToOne(
    leftoverItems.map(({ item }) => item),
    leftoverCandidates,
    2,
  );
  for (const { table, item } of leftoverItems) {
    const candidate = moved.matches.get(item);
    if (!candidate) continue;
    const plan = columnPlans.get(table) ?? new Map();
    plan.set(item.parsed, candidate);
    columnPlans.set(table, plan);
  }

  // 3. 조정된 파싱 결과 생성
  const tableRenames = new Map<string, string>();
  const columnRenames = new Map<string, Map<string, string>>();
  const tables = result.tables.map((table, index): ParsedTable => {
    const tableCandidate = tableAssignment.matches.get(tableItems[index]);
    const plan = columnPlans.get(table);
    const renames = new Map<string, string>();
    const columns = table.columns.map((column): ParsedColumn => {
      const base: ParsedColumn = { ...column, termId: undefined, termUnlinked: undefined };
      const candidate = plan?.get(column);
      let next: ParsedColumn;
      if (candidate) {
        next = inherit(table, base, candidate);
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
        next = base;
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
    if (tableCandidate) {
      const { stored: node, view } = tableCandidate;
      next = {
        ...next,
        tableTermId: node.data.tableTermId,
        ...(node.data.tableTermUnlinked ? { tableTermUnlinked: true } : {}),
      };
      if (view.tableLink !== 'none') {
        next.name = node.data.label;
        next.logicalTableName = node.data.logicalTableName;
      } else if (node.data.tableTermUnlinked || !node.data.logicalTableName) {
        // 해제 테이블과 논리명 없는 테이블(DSL 식별자 = 물리명)은 저장 라벨을 유지한다.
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
