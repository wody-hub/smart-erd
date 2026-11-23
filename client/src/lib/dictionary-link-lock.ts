import type { Column, ProjectedColumn, ProjectedTableData, TableNodeData } from '../types/erd.js';

/** 컬럼 필드 잠금 상태 (결정 ②·⑥: 사전이 소유한 값은 문서에서 직접 고치지 않는다) */
export interface ColumnFieldLock {
  /** 물리명 입력 잠금 */
  name: boolean;
  /** 논리명 입력 잠금 */
  logicalName: boolean;
  /** 타입 입력 잠금 */
  type: boolean;
  /** 도메인 선택 잠금 */
  domain: boolean;
  /** "연결 해제" 제공 여부 */
  canUnlink: boolean;
}

/** 테이블 필드 잠금 상태 */
export interface TableFieldLock {
  /** 물리명 입력 잠금 */
  label: boolean;
  /** 논리명 입력 잠금 */
  logicalTableName: boolean;
  /** "연결 해제" 제공 여부 */
  canUnlink: boolean;
}

/**
 * 화면용 컬럼의 필드 잠금을 계산한다 (순수 함수).
 *
 * - 용어 연결(명시·폐기·읽기 시 자동): 물리명·논리명·타입·도메인 모두 잠금, 연결 해제 제공.
 * - 비연결 + 도메인: 타입만 잠금(도메인 타입). 도메인 선택·해제는 사용자 값이다.
 * - 그 외: 잠금 없음.
 * 첫 스냅샷 전(`dictionaryReady=false`)에는 보이는 값이 사전값이 아니므로 연결 해제를 막는다.
 *
 * @param column          화면용 컬럼 (사전 투영값 또는 대기 상태 값)
 * @param dictionaryReady 사전 스냅샷 준비 여부
 * @returns 필드 잠금
 */
export function getColumnFieldLock(
  column: Pick<ProjectedColumn, 'link' | 'domainId'>,
  dictionaryReady = true,
): ColumnFieldLock {
  if (column.link !== 'none') {
    return { name: true, logicalName: true, type: true, domain: true, canUnlink: dictionaryReady };
  }
  const domainOwnsType = column.domainId != null;
  return { name: false, logicalName: false, type: domainOwnsType, domain: false, canUnlink: false };
}

/**
 * 화면용 테이블의 필드 잠금을 계산한다 (순수 함수).
 *
 * @param table           화면용 테이블 (사전 투영값 또는 대기 상태 값)
 * @param dictionaryReady 사전 스냅샷 준비 여부
 * @returns 필드 잠금
 */
export function getTableFieldLock(
  table: Pick<ProjectedTableData, 'tableLink'>,
  dictionaryReady = true,
): TableFieldLock {
  const linked = table.tableLink !== 'none';
  return { label: linked, logicalTableName: linked, canUnlink: linked && dictionaryReady };
}

/** 잠금 대상 필드와 그 잠금 키 */
const LOCKED_COLUMN_FIELDS = [
  ['name', 'name'],
  ['logicalName', 'logicalName'],
  ['type', 'type'],
  ['domainId', 'domain'],
] as const;

/**
 * 컬럼 갱신이 잠긴 필드를 직접 바꾸려는지 판정한다 (순수 함수).
 *
 * 명시 연결 조작(용어 선택 = termId 지정, 연결 해제 = termUnlinked 표식)이 함께 오면 허용한다.
 * termId만 지우는 갱신(표식 없는 해제)은 잠긴 필드를 바꾸면 거절한다.
 * 도메인 해제(domainId: undefined)는 비연결 컬럼에서 허용된다(잠금 대상이 아님).
 *
 * @param column  화면용 컬럼
 * @param updates 저장 갱신
 * @returns 잠긴 필드를 직접 바꾸면 true
 */
export function isLockedColumnUpdate(
  column: Pick<ProjectedColumn, 'link' | 'domainId'>,
  updates: Partial<Column>,
): boolean {
  if (updates.termId != null || updates.termUnlinked === true) {
    return false;
  }
  const lock = getColumnFieldLock(column);
  // 비연결 컬럼에서 도메인을 바꾸거나 해제하면 타입은 그 변경을 따른다(타입 잠금은 도메인 소유 표시일 뿐).
  const typeFollowsDomainChange = 'domainId' in updates && !lock.domain;
  return LOCKED_COLUMN_FIELDS.some(([field, lockKey]) => {
    if (!(field in updates) || !lock[lockKey]) return false;
    return !(field === 'type' && typeFollowsDomainChange);
  });
}

/**
 * "연결 해제" 저장 갱신을 만든다. 지금 보이는 값을 사용자 값으로 고정하고 termId를 지우며
 * 해제 표식을 남겨 논리명 자동 연결이 되살리지 않게 한다. 한 번의 사용자 쓰기(undo 가능)다.
 *
 * @param column 화면용 컬럼 (사전 투영값)
 * @returns 저장 갱신 (명시 필드 복사 — 투영 객체를 그대로 쓰지 않는다)
 */
export function buildColumnUnlinkUpdates(column: ProjectedColumn): Partial<Column> {
  return {
    termId: undefined,
    termUnlinked: true,
    name: column.name,
    logicalName: column.logicalName,
    type: column.type,
    domainId: column.domainId,
  };
}

/**
 * 테이블 "연결 해제" 저장 갱신을 만든다 (보이는 값 고정 + 해제 표식).
 *
 * @param table 화면용 테이블 (사전 투영값)
 * @returns 저장 갱신
 */
export function buildTableUnlinkUpdates(
  table: ProjectedTableData,
): Partial<
  Pick<TableNodeData, 'tableTermId' | 'tableTermUnlinked' | 'label' | 'logicalTableName'>
> {
  return {
    tableTermId: undefined,
    tableTermUnlinked: true,
    label: table.label,
    logicalTableName: table.logicalTableName,
  };
}
