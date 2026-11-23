import type { DdlParseResult, ParsedColumn, ParsedTable } from '@/lib/ddl-parser';
import { DEFAULT_COLUMN_TYPE } from '@/lib/diagram-dictionary-reconciliation';
import type {
  Column,
  DbmsType,
  ProjectedColumn,
  ProjectedTableData,
  TableNode,
  TableNodeData,
} from '@/types/erd';

/** 적용 거절 사유 */
export type DictionaryReconcileViolationReason =
  | 'type-override'
  | 'domain-override'
  | 'physical-name-override'
  /** 연결 테이블·컬럼의 논리명을 SQL COMMENT로 바꿈 (사전 소유 필드) */
  | 'logical-name-override'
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

/** 적용 후 사라질 저장 사전 상태 */
interface LostDictionaryState {
  /** 용어·도메인 참조 수 */
  references: number;
  /** 테이블·컬럼 연결 해제 표식 수 */
  unlinkMarkers: number;
}

/** 적용 직전 사전 상태 조정 결과 */
export interface DictionaryReconcileResult {
  /** 저장 참조·해제 표식·사전 소유 값을 되살린 파싱 결과 */
  result: DdlParseResult;
  /** 첫 위반 (없으면 undefined) */
  violation?: TermOwnedOverride;
  /** 적용 확인에 표시할 삭제·교체 영향 */
  lostState: LostDictionaryState;
}

/** 저장 테이블 데이터를 화면용으로 투영하는 함수 (현재 사전 스냅샷 기준) */
export type ProjectTableFn = (data: TableNodeData) => ProjectedTableData;

/** DBMS 공통 동의어와 PostgreSQL 타입 별칭. 정밀도·길이·부호 등은 비교에서 유지한다. */
const SQL_TYPE_ALIASES: Readonly<Record<string, string>> = {
  INTEGER: 'INT',
  DEC: 'DECIMAL',
  NUMERIC: 'DECIMAL',
};
const POSTGRES_TYPE_ALIASES: Readonly<Record<string, string>> = {
  'CHARACTER VARYING': 'VARCHAR',
  CHARACTER: 'CHAR',
  INT2: 'SMALLINT',
  INT4: 'INT',
  INT8: 'BIGINT',
  FLOAT4: 'REAL',
  FLOAT8: 'DOUBLE PRECISION',
  BOOL: 'BOOLEAN',
};

/**
 * 타입을 비교한다. DDL에서는 방언의 동의어와 파서가 펼친 SERIAL 표현을 정규화한다.
 *
 * @param value 타입 문자열
 * @param dialect SQL 방언 (DSL이면 undefined)
 * @returns 비교 키
 */
function typeKey(value: string, dialect: DbmsType | undefined): string {
  const tokens = /'(?:''|[^'])*'|[^']+/g;
  let normalized = value
    .trim()
    .replace(tokens, (token) =>
      token.startsWith("'") ? token : token.replace(/\s+/g, ' ').toUpperCase(),
    );
  if (dialect) {
    if (dialect === 'postgresql') {
      normalized = normalized
        .replace(/^SMALLSERIAL$/, 'SMALLINT')
        .replace(/^BIGSERIAL$/, 'BIGINT')
        .replace(/^SERIAL$/, 'INT')
        .replace(/^(TIMESTAMP|TIME)\s*(\(\d+\))? WITH TIME ZONE$/, '$1TZ$2')
        .replace(/^(TIMESTAMP|TIME)\s*(\(\d+\))? WITHOUT TIME ZONE$/, '$1$2')
        .replace(
          /^(CHARACTER(?: VARYING)?|INT[248]|FLOAT[48]|BOOL)\b/,
          (base) => POSTGRES_TYPE_ALIASES[base],
        );
    }
    normalized = normalized.replace(/^(INTEGER|DEC|NUMERIC)\b/, (base) => SQL_TYPE_ALIASES[base]);
  }
  return normalized.replace(tokens, (token) =>
    token.startsWith("'") ? token : token.replace(/\s+/g, ''),
  );
}

/**
 * 결정적 식별 키를 만든다.
 *
 * @param names DSL 논리명(없으면 라벨) 또는 SQL 물리명 목록
 * @returns 이름과 같은 이름 사이의 순번을 결합한 키 목록
 */
function ordinalKeys(names: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const ordinal = seen.get(name) ?? 0;
    seen.set(name, ordinal + 1);
    return `${name}#${ordinal}`;
  });
}

/**
 * 사전 연결 컬럼에 텍스트가 제공한 필드만 투영값과 비교한다.
 *
 * @param column 파싱 컬럼
 * @param view 현재 투영 컬럼
 * @param dialect SQL 방언 (DSL이면 undefined)
 * @returns 최초 잠금 위반 사유
 */
function linkedColumnViolation(
  column: ParsedColumn,
  view: ProjectedColumn,
  dialect: DbmsType | undefined,
): DictionaryReconcileViolationReason | undefined {
  if (column.domainExplicit && column.domainId !== view.domainId) return 'domain-override';
  if (
    (dialect || column.typeExplicit || column.domainExplicit) &&
    typeKey(column.type, dialect) !== typeKey(view.type, dialect)
  ) {
    return 'type-override';
  }
  return undefined;
}

/**
 * 같은 키의 컬럼에 저장 상태를 승계한다. SQL 주석이 없으면 저장 논리명을 사용한다.
 *
 * @param column 파싱 컬럼
 * @param stored 저장 컬럼
 * @param view 현재 투영 컬럼
 * @param dialect SQL 방언 (DSL이면 undefined)
 * @returns 저장용 컬럼
 */
function inheritColumn(
  column: ParsedColumn,
  stored: Column,
  view: ProjectedColumn,
  dialect: DbmsType | undefined,
): ParsedColumn {
  const logicalName = columnLabel(column);
  const useDdlComment = dialect && view.link === 'none' && logicalName !== view.logicalName;
  const next: ParsedColumn = {
    ...column,
    name: stored.name,
    comment: undefined,
    logicalName: (useDdlComment && logicalName) || stored.logicalName,
    termId: stored.termId,
    termUnlinked: stored.termUnlinked,
    type: stored.type,
    domainId: stored.domainId,
  };
  if (view.link !== 'none') return next;

  if (dialect) {
    if (stored.domainId == null && typeKey(column.type, dialect) !== typeKey(view.type, dialect)) {
      next.type = column.type;
    }
  } else if (column.typeExplicit) {
    next.type = column.type;
    next.domainId = undefined;
  } else if (column.domainExplicit) {
    next.domainId = column.domainId;
  }
  return next;
}

/**
 * 새 DSL 컬럼에서 사전 추론값을 제외한다. 명시한 도메인 또는 자유 타입은 사용자 입력이다.
 *
 * @param column 파싱 컬럼
 * @param view 새 테이블에 넣었을 때의 투영 컬럼
 * @returns 저장용 컬럼
 */
function newDslColumn(column: ParsedColumn, view: ProjectedColumn): ParsedColumn {
  return {
    ...column,
    name: view.link === 'none' ? column.name : (columnLabel(column) ?? column.name),
    type: column.typeExplicit && view.domainId == null ? column.type : DEFAULT_COLUMN_TYPE,
    domainId: column.domainExplicit ? column.domainId : undefined,
  };
}

/** 저장 컬럼과 투영의 대응 */
interface CurrentColumn {
  stored: Column;
  view: ProjectedColumn;
}

/**
 * DDL 물리 키에서 사라진 연결 컬럼의 이름 변경을 검사한다. 동일 논리 주석이 있거나
 * 주석이 없는 DDL에서 같은 위치의 이전 물리 키가 사라졌다면 적용을 거절한다.
 * 이 검사는 잠금 검증에만 쓰며, 저장 상태는 물리 키로만 승계한다.
 *
 * @param column 새 물리 키의 입력 컬럼
 * @param index 입력 위치
 * @param unmatched 현재 위치 기준으로 정렬한 사라진 연결 컬럼
 * @param unmatchedByLogicalName 논리명으로 색인한 사라진 연결 컬럼
 * @returns 이름 변경으로 판단할 수 있는 연결 컬럼
 */
function findLockedDdlRename(
  column: ParsedColumn,
  index: number,
  unmatched: ReadonlyMap<number, CurrentColumn>,
  unmatchedByLogicalName: ReadonlyMap<string, CurrentColumn>,
): CurrentColumn | undefined {
  const logicalName = columnLabel(column);
  return logicalName ? unmatchedByLogicalName.get(logicalName) : unmatched.get(index);
}

/**
 * 이름이 중복된 첫 항목을 찾는다. 증분 적용과 전체 교체에 같은 검사 결과를 전달한다.
 *
 * @param items 이름을 검사할 테이블 또는 컬럼
 * @returns 첫 중복 항목
 */
function findDuplicateName<T extends { name: string }>(items: readonly T[]): T | undefined {
  const names = new Set<string>();
  return items.find(({ name }) => {
    const key = name.toLowerCase();
    if (names.has(key)) return true;
    names.add(key);
    return false;
  });
}

/**
 * 파싱 결과에 현재 문서의 사전 상태를 되살린다. 이름과 순번이 같은 항목만 저장 상태를 승계한다.
 * SQL DDL은 투영 물리명을, DSL은 투영 논리명(없으면 라벨)을 비교한다. FK에도 저장 이름을 반영한다.
 *
 * @param result 파싱 결과 (DSL 또는 SQL DDL)
 * @param currentNodes 현재 문서의 저장 노드
 * @param projectTable 현재 사전으로 투영하는 함수
 * @returns 조정된 결과, 첫 위반 및 사라질 저장 상태 개수
 */
export function reconcileParsedDictionaryState(
  result: DdlParseResult,
  currentNodes: readonly TableNode[],
  projectTable: ProjectTableFn,
): DictionaryReconcileResult {
  const { dialect } = result;
  let violation: TermOwnedOverride | undefined;
  const lostState: LostDictionaryState = { references: 0, unlinkMarkers: 0 };
  const currentTables = currentNodes.map(({ data }) => {
    lostState.references += Number(data.tableTermId != null);
    lostState.unlinkMarkers += Number(data.tableTermUnlinked === true);
    for (const column of data.columns) {
      lostState.references += Number(column.termId != null) + Number(column.domainId != null);
      lostState.unlinkMarkers += Number(column.termUnlinked === true);
    }
    return { data, view: projectTable(data) };
  });
  const currentTableKeys = ordinalKeys(
    currentTables.map(({ view }) =>
      dialect ? view.label : view.logicalTableName?.trim() || view.label.trim(),
    ),
  );
  const currentTableByKey = new Map(
    currentTableKeys.map((key, index) => [key, currentTables[index]]),
  );
  const parsedTableKeys = ordinalKeys(
    result.tables.map((table) => (dialect ? table.name : tableLabel(table).trim())),
  );
  const tableRenames = new Map<string, string>();
  const columnRenames = new Map<string, Map<string, string>>();

  const tables = result.tables.map((table, tableIndex): ParsedTable => {
    const current = currentTableByKey.get(parsedTableKeys[tableIndex]);
    const currentColumnKeys = ordinalKeys(
      (current?.view.columns ?? []).map((column) =>
        dialect ? column.name : column.logicalName?.trim() || column.name.trim(),
      ),
    );
    const parsedColumnKeys = ordinalKeys(
      table.columns.map((column) =>
        dialect ? column.name : columnLabel(column)?.trim() || column.name.trim(),
      ),
    );
    const parsedColumnKeySet = new Set(parsedColumnKeys);
    const storedColumnByKey = new Map<string, CurrentColumn>();
    const unmatched = new Map<number, CurrentColumn>();
    const unmatchedByLogicalName = new Map<string, CurrentColumn>();
    currentColumnKeys.forEach((key, index) => {
      if (!current) return;
      const view = current.view.columns[index];
      const match = { stored: current.data.columns[index], view };
      storedColumnByKey.set(key, match);
      if (dialect && view.link !== 'none' && !parsedColumnKeySet.has(key)) {
        unmatched.set(index, match);
        if (view.logicalName) unmatchedByLogicalName.set(view.logicalName, match);
      }
    });

    const tableName =
      table.logicalTableName ?? table.comment ?? current?.view.logicalTableName ?? table.name;
    const renames = new Map<string, string>();
    const columns = table.columns.map((column, index): ParsedColumn => {
      const base: ParsedColumn = {
        ...column,
        termId: undefined,
        termUnlinked: undefined,
        domainId: column.domainExplicit ? column.domainId : undefined,
      };
      const match = storedColumnByKey.get(parsedColumnKeys[index]);
      const columnName = columnLabel(column) ?? match?.view.logicalName ?? column.name;
      let next = base;
      if (match) {
        const parsedLogical = columnLabel(column);
        const reason =
          match.view.link !== 'none'
            ? (linkedColumnViolation(column, match.view, dialect) ??
              (dialect && parsedLogical && parsedLogical !== match.view.logicalName
                ? 'logical-name-override'
                : undefined))
            : undefined;
        if (reason) violation ??= { reason, table: tableName, column: columnName };
        next = inheritColumn(column, match.stored, match.view, dialect);
        lostState.references -= Number(match.stored.termId != null);
        if (next.domainId === match.stored.domainId) {
          lostState.references -= Number(match.stored.domainId != null);
        }
        lostState.unlinkMarkers -= Number(match.stored.termUnlinked === true);
      } else if (dialect) {
        const locked = findLockedDdlRename(column, index, unmatched, unmatchedByLogicalName);
        if (locked) {
          violation ??= {
            reason: 'physical-name-override',
            table: tableName,
            column: locked.view.logicalName ?? locked.view.name,
          };
        }
      } else {
        const view = projectTable({
          label: table.name,
          columns: [
            {
              id: column.name,
              name: column.name,
              type: column.type,
              logicalName: columnLabel(column),
              domainId: base.domainId,
            },
          ],
        }).columns[0];
        if (view.link !== 'none') {
          const reason = linkedColumnViolation(column, view, dialect);
          if (reason) violation ??= { reason, table: tableName, column: columnName };
        }
        next = newDslColumn(base, view);
      }
      if (next.name !== column.name) renames.set(column.name, next.name);
      return next;
    });

    // 중복 검사는 화면·DDL·Excel에 보일 **투영 물리명**으로 한다(QA N8). 새 DSL 컬럼의 저장 name은
    // 논리명이므로(R5: 투영값을 저장하지 않고 읽을 때 투영) 저장 name만 비교하면 같은 용어의 두 컬럼을
    // 놓친다. 저장 name이 겹치는 경우도 해제 뒤 그대로 드러나므로 함께 거절한다.
    const projectedColumns = projectTable({
      label: table.name,
      columns: columns.map((column) => ({
        id: column.name,
        name: column.name,
        type: column.type,
        logicalName: column.logicalName ?? column.comment,
        termId: column.termId,
        domainId: column.domainId,
        termUnlinked: column.termUnlinked,
      })),
    }).columns;
    const duplicateIndex = projectedColumns.findIndex((projected, index) =>
      projectedColumns.some(
        (other, otherIndex) =>
          otherIndex < index &&
          (other.name.toLowerCase() === projected.name.toLowerCase() ||
            columns[otherIndex].name.toLowerCase() === columns[index].name.toLowerCase()),
      ),
    );
    if (duplicateIndex >= 0) {
      const duplicate = columns[duplicateIndex];
      violation ??= {
        reason: 'duplicate-name',
        table: tableName,
        column: columnLabel(duplicate) ?? duplicate.name,
      };
    }
    let next: ParsedTable = {
      ...table,
      tableTermId: undefined,
      tableTermUnlinked: undefined,
      columns,
    };
    if (current) {
      const { data, view } = current;
      const logicalName = table.logicalTableName ?? table.comment;
      const useDdlComment =
        dialect && view.tableLink === 'none' && logicalName !== view.logicalTableName;
      if (
        dialect &&
        view.tableLink !== 'none' &&
        logicalName &&
        logicalName !== view.logicalTableName
      ) {
        violation ??= { reason: 'logical-name-override', table: tableName };
      }
      next = {
        ...next,
        name: data.label,
        comment: undefined,
        logicalTableName: (useDdlComment && logicalName) || data.logicalTableName,
        tableTermId: data.tableTermId,
        tableTermUnlinked: data.tableTermUnlinked,
      };
      lostState.references -= Number(data.tableTermId != null);
      lostState.unlinkMarkers -= Number(data.tableTermUnlinked === true);
    } else if (!dialect && table.tableTermId != null && table.logicalTableName) {
      next.name = table.logicalTableName;
    }
    if (next.name !== table.name) tableRenames.set(table.name, next.name);
    if (renames.size > 0) columnRenames.set(table.name, renames);
    return next;
  });

  const duplicate = findDuplicateName(tables);
  if (duplicate) violation ??= { reason: 'duplicate-name', table: tableLabel(duplicate) };

  const relations = result.relations.map((relation) => ({
    ...relation,
    childTable: tableRenames.get(relation.childTable) ?? relation.childTable,
    childColumn:
      columnRenames.get(relation.childTable)?.get(relation.childColumn) ?? relation.childColumn,
    parentTable: tableRenames.get(relation.parentTable) ?? relation.parentTable,
    parentColumn:
      columnRenames.get(relation.parentTable)?.get(relation.parentColumn) ?? relation.parentColumn,
  }));
  return { result: { ...result, tables, relations }, violation, lostState };
}

/**
 * 보고·DSL 대응에 쓰는 테이블 식별자를 읽는다.
 *
 * @param table 파싱 테이블
 * @returns 논리명 우선 식별자
 */
function tableLabel(table: ParsedTable): string {
  return table.logicalTableName || table.comment || table.name;
}

/**
 * 텍스트가 제공한 컬럼 논리명을 읽는다.
 *
 * @param column 파싱 컬럼
 * @returns DSL 논리명 또는 DDL 주석
 */
function columnLabel(column: ParsedColumn): string | undefined {
  return column.logicalName || column.comment || undefined;
}
