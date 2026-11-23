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
