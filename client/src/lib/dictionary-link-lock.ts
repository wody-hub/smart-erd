import type { LogicalNameResolution } from './logical-name-resolution.js';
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
 * - 용어 연결(명시·폐기·읽기 시 자동·미확인): 물리명·논리명·타입·도메인 모두 잠금.
 * - 연결 해제는 확인된 사전(`dictionaryVerified`)에서 찾은 연결에만 제공한다 — 확인되지 않은 사전
 *   (캐시·첫 스냅샷 전)으로는 유효할 수 있는 참조를 지우지 않는다(I3).
 * - 비연결 + 도메인: 타입만 잠금(도메인 타입). 도메인 선택·해제는 사용자 값이다.
 * - 그 외: 잠금 없음.
 *
 * @param column             화면용 컬럼 (사전 투영값 또는 대기 상태 값)
 * @param dictionaryVerified 사전 스냅샷이 이번 세션에서 서버로 확인됐는지
 * @returns 필드 잠금
 */
export function getColumnFieldLock(
  column: Pick<ProjectedColumn, 'link' | 'domainId'>,
  dictionaryVerified = true,
): ColumnFieldLock {
  if (column.link !== 'none') {
    return {
      name: true,
      logicalName: true,
      type: true,
      domain: true,
      canUnlink: dictionaryVerified && column.link !== 'unverified',
    };
  }
  const domainOwnsType = column.domainId != null;
  // 미확인 사전에서는 저장 도메인 참조를 바꾸거나 지울 수 없다(캐시 내용과 무관, I3). 이름·논리명은 편집 가능.
  const domainLocked = domainOwnsType && !dictionaryVerified;
  return {
    name: false,
    logicalName: false,
    type: domainOwnsType,
    domain: domainLocked,
    canUnlink: false,
  };
}

/**
 * 화면용 테이블의 필드 잠금을 계산한다 (순수 함수, 컬럼과 같은 규칙).
 *
 * @param table              화면용 테이블 (사전 투영값 또는 대기 상태 값)
 * @param dictionaryVerified 사전 스냅샷이 이번 세션에서 서버로 확인됐는지
 * @returns 필드 잠금
 */
export function getTableFieldLock(
  table: Pick<ProjectedTableData, 'tableLink'>,
  dictionaryVerified = true,
): TableFieldLock {
  const linked = table.tableLink !== 'none';
  return {
    label: linked,
    logicalTableName: linked,
    canUnlink: linked && dictionaryVerified && table.tableLink !== 'unverified',
  };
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
 * 미확인 참조(`unverified`)는 연결 조작까지 거절한다 — 확인되지 않은 사전으로 참조를 바꾸지 않는다.
 *
 * @param column  화면용 컬럼
 * @param updates 저장 갱신
 * @returns 잠긴 필드를 직접 바꾸면 true
 */
export function isLockedColumnUpdate(
  column: Pick<ProjectedColumn, 'link' | 'domainId'>,
  updates: Partial<Column>,
  dictionaryVerified = true,
): boolean {
  if (!dictionaryVerified && column.domainId != null && column.link === 'none') {
    // 미확인 사전: 도메인 참조를 건드리는 갱신(해제 포함)과 도메인 소유 타입 변경을 거절한다.
    return 'domainId' in updates || 'type' in updates;
  }
  if (column.link === 'unverified') {
    return (
      'termId' in updates ||
      'termUnlinked' in updates ||
      LOCKED_COLUMN_FIELDS.some(([field]) => field in updates)
    );
  }
  if (updates.termId != null || updates.termUnlinked === true) {
    return false;
  }
  const lock = getColumnFieldLock(column, dictionaryVerified);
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
 * 해제 뒤 컬럼은 비연결 컬럼이 되어 명시 도메인이 있으면 타입을 도메인에서 다시 읽는다. 그래서
 * 도메인은 지금 도메인 타입이 보이는 타입과 같을 때만 남긴다(폐기 용어의 동결 타입이 현재 도메인과
 * 다르면 도메인 없이 동결 타입을 고정해 해제 직후 화면값이 바뀌지 않게 한다).
 *
 * @param column         화면용 컬럼 (사전 투영값)
 * @param findDomainById 현재 사전의 도메인 조회
 * @returns 저장 갱신 (명시 필드 복사 — 투영 객체를 그대로 쓰지 않는다)
 */
export function buildColumnUnlinkUpdates(
  column: ProjectedColumn,
  findDomainById: (id: number) => { physicalType: string } | undefined,
): Partial<Column> {
  const keepDomain =
    column.domainId != null && findDomainById(column.domainId)?.physicalType === column.type;
  return {
    termId: undefined,
    termUnlinked: true,
    name: column.name,
    logicalName: column.logicalName,
    type: column.type,
    domainId: keepDomain ? column.domainId : undefined,
  };
}

/**
 * "연결 고정" 저장 갱신을 만든다 (결정 ⑤). 읽기 시 자동 연결된 용어 ID를 문서에 기록하고 해제 표식을 지운다.
 * 자동 연결이 아니면 고정할 것이 없다.
 *
 * @param column 화면용 컬럼 (사전 투영값)
 * @returns 저장 갱신 또는 null
 */
export function buildColumnPinUpdates(column: ProjectedColumn): Partial<Column> | null {
  if (column.link !== 'inferred' || column.termId == null) return null;
  return { termId: column.termId, termUnlinked: undefined };
}

/**
 * 테이블 "연결 고정" 저장 갱신을 만든다.
 *
 * @param table 화면용 테이블 (사전 투영값)
 * @returns 저장 갱신 또는 null
 */
export function buildTablePinUpdates(
  table: ProjectedTableData,
): Partial<Pick<TableNodeData, 'tableTermId' | 'tableTermUnlinked'>> | null {
  if (table.tableLink !== 'inferred' || table.tableTermId == null) return null;
  return { tableTermId: table.tableTermId, tableTermUnlinked: undefined };
}

/**
 * 테이블 "연결 해제" 저장 갱신을 만든다 (보이는 값 고정 + 해제 표식).
 * 적용기는 해제 갱신의 물리명을 충돌 처리(`_1`) 없이 그대로 쓴다(보이던 이름 유지).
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

/** 저장값 기준 잠금 판정에 쓰는 논리명 해석 (사전이 없으면 undefined를 돌려준다) */
export type StoredLinkResolver = (
  logicalName: string,
) => Pick<LogicalNameResolution, 'isRegisteredTerm'> | undefined;

/**
 * 저장값과 논리명 해석만으로 연결 여부를 판정한다 (투영 객체가 없는 쓰기 경계용).
 *
 * 해제 표식이 있으면 연결 없음, 저장된 명시 ID가 있으면 연결(폐기 목록을 모르는 경계에서는 보수적으로 잠금),
 * 아니면 논리명이 등록 용어로 해석될 때 자동 연결로 본다(투영과 같은 규칙).
 *
 * @param termId      저장된 용어 ID
 * @param logicalName 저장된 논리명
 * @param unlinked    해제 표식
 * @param resolve     논리명 해석
 * @returns 연결 종류 (자동 연결은 inferred)
 */
function storedLink(
  termId: number | undefined,
  logicalName: string | undefined,
  unlinked: boolean | undefined,
  resolve: StoredLinkResolver,
): ProjectedColumn['link'] {
  if (unlinked) return 'none';
  if (termId != null) return 'explicit';
  const name = logicalName?.trim();
  return name && resolve(name)?.isRegisteredTerm ? 'inferred' : 'none';
}

/**
 * 저장 컬럼의 필드 잠금 (DSL 블록 커밋·문서 적용기처럼 투영 객체가 없는 쓰기 경계용).
 * 캔버스와 같은 `getColumnFieldLock` 규칙을 쓴다.
 *
 * @param column  저장 컬럼
 * @param resolve 논리명 해석 (사전이 없으면 항상 undefined)
 * @returns 필드 잠금
 */
export function getStoredColumnFieldLock(
  column: Pick<Column, 'termId' | 'termUnlinked' | 'logicalName' | 'domainId'>,
  resolve: StoredLinkResolver,
): ColumnFieldLock {
  return getColumnFieldLock({
    link: storedLink(column.termId, column.logicalName, column.termUnlinked, resolve),
    domainId: column.domainId,
  });
}

/**
 * 저장 테이블의 필드 잠금 (투영 객체가 없는 쓰기 경계용, 캔버스와 같은 규칙).
 *
 * @param data    저장 테이블 데이터
 * @param resolve 논리명 해석 (사전이 없으면 항상 undefined)
 * @returns 필드 잠금
 */
export function getStoredTableFieldLock(
  data: Pick<TableNodeData, 'tableTermId' | 'tableTermUnlinked' | 'logicalTableName'>,
  resolve: StoredLinkResolver,
): TableFieldLock {
  return getTableFieldLock({
    tableLink: storedLink(data.tableTermId, data.logicalTableName, data.tableTermUnlinked, resolve),
  });
}
