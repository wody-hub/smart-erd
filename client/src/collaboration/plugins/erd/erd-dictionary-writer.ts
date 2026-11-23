/**
 * ERD 저장 모델 작성기 (사전 소유 필드의 유일한 쓰기 판정 지점).
 *
 * 문서에 쓰는 모든 ERD 경로(캔버스·사이드바 CRUD와 빠른 등록·고정·해제, FK 생성, 통합 DSL 블록 패치,
 * 전체 DSL·DDL 증분·교체·가져오기, 레거시 초안 미리보기)는 이 모듈이 승인한 값만 문서 명령으로 보낸다.
 *
 * 입력 = 현재 저장값 + 확인된 사전(투영 함수·확인 여부) + 사용자 조작 의도.
 * 출력 = 승인된 저장 패치(`DictionaryWriteApproved`) 또는 거절 사유.
 *
 * 규칙(R1~R5): 식별 키 = (DSL 투영 논리명 | DDL 투영 물리명) + 같은 키 순번. 같은 키는 저장 상태를 승계하고
 * 사전 소유 필드 변경은 거절한다. 새 키는 상태 없음(텍스트에 명시한 `:도메인`만 기록). 사라진 키는 삭제.
 * 투영값·추론값을 저장 사전 소유 필드에 쓰지 않는다. 해제 표식은 termId보다 우선한다.
 *
 * 이 모듈은 협업 코어 밖(ERD 플러그인)에 있고, 화면용 투영 모듈을 직접 가져오지 않는다(투영 함수만 받는다).
 */
import type { DdlParseResult, ParsedColumn, ParsedTable } from '@/lib/ddl-parser';
import { DEFAULT_COLUMN_TYPE } from '@/lib/diagram-dictionary-reconciliation';
import { ddlIdentifierKey } from '@/lib/ddl-generator';
import { buildFkPrefix, buildUniqueName } from '@/lib/erd-yjs-utils';
import {
  getColumnFieldLock,
  getStoredColumnFieldLock,
  getStoredTableFieldLock,
  getTableFieldLock,
  type StoredLinkResolver,
} from '@/lib/dictionary-link-lock';
import {
  createCurrentSnapshots,
  type DiffParsedRelation,
  type DiffParsedTable,
  type DiffPlan,
} from '@/lib/erd-diff-plan';
import { buildErdTableDiffPlan } from '@/lib/erd-diff-builder';
import { buildScopedDiffPlan } from '@/lib/erd-scoped-diff-builder';
import type {
  Column,
  DbmsType,
  ERDEdge,
  ProjectedColumn,
  ProjectedTableData,
  RelationType,
  TableNode,
  TableNodeData,
} from '@/types/erd';

/** 작성기 승인 표식 (타입 전용, 런타임 값 없음) */
declare const dictionaryWriteApproval: unique symbol;

/**
 * 작성기가 승인한 저장 값. 사전에 영향을 주는 문서 명령(컬럼·테이블 메타 갱신, 테이블 개명, FK 생성,
 * DDL 가져오기·교체, 증분 계획)은 이 타입만 받는다. 이 모듈 밖에서는 만들 수 없다(구조 테스트가 캐스팅을 막는다).
 */
export type DictionaryWriteApproved<T> = T & { readonly [dictionaryWriteApproval]: true };

/**
 * 값을 승인 표식으로 감싼다 (이 모듈 내부 전용).
 *
 * @param value 판정을 통과한 저장 값
 * @returns 승인된 값
 */
function approve<T>(value: T): DictionaryWriteApproved<T> {
  return value as DictionaryWriteApproved<T>;
}

/** 작성기 판정 결과 */
export type DictionaryWriteDecision<T> =
  | {
      /** 쓰기 승인 */
      status: 'write';
      /** 승인된 저장 패치 */
      value: DictionaryWriteApproved<T>;
    }
  | {
      /** 쓰기 거절 */
      status: 'reject';
      /** 거절 사유 */
      reason: DictionaryWriteRejectReason;
    };

/** 캔버스·사이드바·FK 쓰기 거절 사유 */
export type DictionaryWriteRejectReason =
  /** 사전이 소유한 필드를 연결 해제 없이 바꾸려 함 */
  | 'dictionary-linked'
  /** 확인되지 않은 사전으로 연결 조작을 하려 함 (I3) */
  | 'dictionary-unverified'
  /** 해제·고정할 연결이 없음 */
  | 'no-link'
  /** 대상이 없음 (부모 PK 없음 등) */
  | 'missing-target';

/**
 * 거절 판정을 만든다.
 *
 * @param reason 거절 사유
 * @returns 거절 판정
 */
function reject<T>(reason: DictionaryWriteRejectReason): DictionaryWriteDecision<T> {
  return { status: 'reject', reason };
}

/**
 * 승인 판정을 만든다.
 *
 * @param value 저장 패치
 * @returns 승인 판정
 */
function write<T>(value: T): DictionaryWriteDecision<T> {
  return { status: 'write', value: approve(value) };
}

// ────────────────────────────────────────────────────────────────────────────
// ① 캔버스·사이드바 CRUD, 빠른 등록·고정·해제
// ────────────────────────────────────────────────────────────────────────────

/** 테이블 메타 저장 갱신 */
export type TableMetaWrite = Partial<
  Pick<
    TableNodeData,
    | 'label'
    | 'logicalTableName'
    | 'tableTermId'
    | 'tableTermUnlinked'
    | 'headerColor'
    | 'handleLayout'
  >
>;

/** 잠금 대상 컬럼 필드와 그 잠금 키 */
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
 * @param column             화면용 컬럼
 * @param updates            저장 갱신
 * @param dictionaryVerified 사전 스냅샷이 쓰기용으로 확인됐는지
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
 * 컬럼 갱신 의도를 판정한다. 잠긴 필드 직접 변경은 거절하고, 명시 연결(termId 지정)은 해제 표식을 지운다.
 *
 * @param view               화면용 컬럼 (없으면 잠금 없음)
 * @param updates            사용자 조작 의도
 * @param dictionaryVerified 사전 스냅샷이 쓰기용으로 확인됐는지
 * @returns 승인된 저장 갱신 또는 거절
 */
export function writeColumnUpdate(
  view: Pick<ProjectedColumn, 'link' | 'domainId'> | undefined,
  updates: Partial<Column>,
  dictionaryVerified: boolean,
): DictionaryWriteDecision<Partial<Column>> {
  if (view && isLockedColumnUpdate(view, updates, dictionaryVerified)) {
    return reject('dictionary-linked');
  }
  return write(updates.termId != null ? { ...updates, termUnlinked: undefined } : updates);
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
 * 컬럼 "연결 해제"를 판정한다. 확인된 사전에서 찾은 연결에만 허용한다(I3).
 *
 * @param view               화면용 컬럼
 * @param findDomainById     현재 사전의 도메인 조회
 * @param dictionaryVerified 사전 스냅샷이 쓰기용으로 확인됐는지
 * @returns 승인된 저장 갱신 또는 거절
 */
export function writeColumnUnlink(
  view: ProjectedColumn | undefined,
  findDomainById: (id: number) => { physicalType: string } | undefined,
  dictionaryVerified: boolean,
): DictionaryWriteDecision<Partial<Column>> {
  if (!view || !getColumnFieldLock(view, dictionaryVerified).canUnlink) return reject('no-link');
  return write(buildColumnUnlinkUpdates(view, findDomainById));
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
 * 컬럼 "연결 고정"을 판정한다.
 *
 * @param view               화면용 컬럼
 * @param dictionaryVerified 사전 스냅샷이 쓰기용으로 확인됐는지
 * @returns 승인된 저장 갱신 또는 거절
 */
export function writeColumnPin(
  view: ProjectedColumn | undefined,
  dictionaryVerified: boolean,
): DictionaryWriteDecision<Partial<Column>> {
  if (!dictionaryVerified) return reject('dictionary-unverified');
  const updates = view ? buildColumnPinUpdates(view) : null;
  return updates ? write(updates) : reject('no-link');
}

/**
 * 테이블 메타 갱신 의도를 판정한다. 연결 테이블의 이름·논리명 직접 변경은 거절하고, 명시 연결은 해제 표식을 지운다.
 *
 * @param view               화면용 테이블
 * @param updates            사용자 조작 의도
 * @param dictionaryVerified 사전 스냅샷이 쓰기용으로 확인됐는지
 * @returns 승인된 저장 갱신 또는 거절
 */
export function writeTableMeta(
  view: Pick<ProjectedTableData, 'tableLink'>,
  updates: TableMetaWrite,
  dictionaryVerified: boolean,
): DictionaryWriteDecision<TableMetaWrite> {
  const relinks = updates.tableTermId != null;
  const isLinkOperation = relinks || updates.tableTermUnlinked === true;
  const touchesLockedField = 'label' in updates || 'logicalTableName' in updates;
  if (getTableFieldLock(view, dictionaryVerified).label && touchesLockedField && !isLinkOperation) {
    return reject('dictionary-linked');
  }
  return write(relinks ? { ...updates, tableTermUnlinked: undefined } : updates);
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
 * 테이블 "연결 고정"을 판정한다.
 *
 * @param view               화면용 테이블
 * @param dictionaryVerified 사전 스냅샷이 쓰기용으로 확인됐는지
 * @returns 승인된 저장 갱신 또는 거절
 */
export function writeTablePin(
  view: ProjectedTableData,
  dictionaryVerified: boolean,
): DictionaryWriteDecision<TableMetaWrite> {
  if (!dictionaryVerified) return reject('dictionary-unverified');
  const updates = buildTablePinUpdates(view);
  return updates ? write(updates) : reject('no-link');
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

/**
 * 테이블 "연결 해제"를 판정한다.
 *
 * @param view               화면용 테이블
 * @param dictionaryVerified 사전 스냅샷이 쓰기용으로 확인됐는지
 * @returns 승인된 저장 갱신 또는 거절
 */
export function writeTableUnlink(
  view: ProjectedTableData,
  dictionaryVerified: boolean,
): DictionaryWriteDecision<TableMetaWrite> {
  if (!getTableFieldLock(view, dictionaryVerified).canUnlink) return reject('no-link');
  return write(buildTableUnlinkUpdates(view));
}

/**
 * 테이블 물리명 직접 변경을 판정한다 (사이드바·헤더 인라인 편집).
 *
 * @param view               화면용 테이블 (없으면 잠금 없음)
 * @param label              새 물리명
 * @param dictionaryVerified 사전 스냅샷이 쓰기용으로 확인됐는지
 * @returns 승인된 물리명 또는 거절
 */
export function writeTableRename(
  view: Pick<ProjectedTableData, 'tableLink'> | undefined,
  label: string,
  dictionaryVerified: boolean,
): DictionaryWriteDecision<string> {
  const trimmed = label.trim();
  if (!trimmed) return reject('missing-target');
  if (view && getTableFieldLock(view, dictionaryVerified).label) return reject('dictionary-linked');
  return write(trimmed);
}

/** 컬럼 논리명 편집 세션의 잠금 기준 (편집을 시작할 때의 화면 연결 상태) */
export type ColumnEditBasis = Pick<ProjectedColumn, 'link' | 'domainId'>;

/** 테이블 논리명 편집 세션의 잠금 기준 */
export type TableEditBasis = Pick<ProjectedTableData, 'tableLink'>;

/**
 * 컬럼 논리명 입력을 판정한다 (R2: 조합·편집 확정 후에만 잠금).
 *
 * 편집을 시작할 때 논리명이 잠기지 않았다면, 그 세션의 입력은 시작 시점 기준으로 판정한다. 중간값
 * (`회원 번호`를 치다 멈춘 `회원`)이 등록 용어로 읽기 시 자동 연결돼도 같은 세션의 다음 입력은 막지 않는다.
 * 시작부터 잠긴 기준이나 기준이 없으면 현재 화면 상태로 판정한다.
 *
 * @param sessionBasis       편집 시작 시점 기준 (편집 세션이 아니면 undefined)
 * @param view               현재 화면용 컬럼
 * @param updates            사용자 조작 의도
 * @param dictionaryVerified 사전 스냅샷이 쓰기용으로 확인됐는지
 * @returns 승인된 저장 갱신 또는 거절
 */
export function writeLogicalNameEdit(
  sessionBasis: ColumnEditBasis | undefined,
  view: ColumnEditBasis | undefined,
  updates: Partial<Column>,
  dictionaryVerified: boolean,
): DictionaryWriteDecision<Partial<Column>> {
  const basis =
    sessionBasis && !getColumnFieldLock(sessionBasis, dictionaryVerified).logicalName
      ? sessionBasis
      : view;
  return writeColumnUpdate(basis, updates, dictionaryVerified);
}

/**
 * 테이블 논리명 입력을 판정한다 (R2, 컬럼과 같은 규칙).
 *
 * @param sessionBasis       편집 시작 시점 기준 (편집 세션이 아니면 undefined)
 * @param view               현재 화면용 테이블
 * @param updates            사용자 조작 의도
 * @param dictionaryVerified 사전 스냅샷이 쓰기용으로 확인됐는지
 * @returns 승인된 저장 갱신 또는 거절
 */
export function writeTableLogicalNameEdit(
  sessionBasis: TableEditBasis | undefined,
  view: TableEditBasis,
  updates: TableMetaWrite,
  dictionaryVerified: boolean,
): DictionaryWriteDecision<TableMetaWrite> {
  const basis =
    sessionBasis && !getTableFieldLock(sessionBasis, dictionaryVerified).logicalTableName
      ? sessionBasis
      : view;
  return writeTableMeta(basis, updates, dictionaryVerified);
}

// ────────────────────────────────────────────────────────────────────────────
// ② FK 관계 생성 (명령 시점의 투영된 부모 PK 기준)
// ────────────────────────────────────────────────────────────────────────────

/** FK 자식 컬럼이 복사할 부모 PK 값 (명령 시점 화면값) */
export interface FkParentKey {
  /** 부모 PK 컬럼 ID */
  columnId: string;
  /** 자식에 만들 FK 컬럼 저장명 (작성기가 한 번만 계산, 저장명·화면명과 겹치지 않음) */
  childName: string;
  /** 투영 물리명 */
  name: string;
  /** 투영 타입 */
  type: string;
  /** 부모 논리명 (저장 또는 투영) */
  logicalName?: string;
  /** 부모 도메인 (투영) */
  domainId?: number;
  /**
   * 규칙 T: 자식에 저장할 FK 이름·타입이 복사한 논리명의 읽기 시 자동 연결로 다르게 보이면 해제 표식을 쓴다
   * (해제 부모·연결 부모 모두). 논리명은 정의서용으로 그대로 복사한다.
   */
  termUnlinked?: boolean;
}

/**
 * 대소문자를 무시하고 겹치지 않는 이름을 만든다 (가장 보수적인 방언 — MySQL·SQL Server — 기준).
 * 접미사 형식은 기존 FK 이름 규칙(`이름_1`)과 같다.
 *
 * @param base  기본 이름
 * @param taken 이미 쓰는 이름 (저장명·화면명)
 * @returns 겹치지 않는 이름
 */
function uniqueNameIgnoringCase(base: string, taken: readonly string[]): string {
  const used = new Set(taken.map((name) => name.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  let suffix = 1;
  while (used.has(`${base}_${suffix}`.toLowerCase())) suffix += 1;
  return `${base}_${suffix}`;
}

/** FK 관계 생성 명령 입력 */
export interface FkRelationWrite {
  /** 부모 테이블 ID */
  parentTableId: string;
  /** 자식 테이블 ID */
  childTableId: string;
  /** 관계 유형 */
  relationType: RelationType;
  /** 투영 부모 테이블 물리명 (FK 접두어) */
  parentLabel: string;
  /** 투영 부모 PK 목록 */
  parentKeys: FkParentKey[];
}

/**
 * FK 관계 생성을 판정한다. 자식 FK 컬럼의 이름·타입은 **명령 시점에 화면에 보이는** 부모 PK(투영값)를 따른다.
 * 적용기는 문서의 부모 PK 집합이 명령과 같을 때만 쓴다(그사이 PK가 바뀌면 거절).
 *
 * @param parentId     부모 테이블 ID
 * @param parentView   투영 부모 테이블
 * @param childId      자식 테이블 ID
 * @param childData    자식 테이블 저장값 (FK 이름 충돌 계산)
 * @param relationType 관계 유형
 * @param projectTable 현재 사전으로 투영하는 함수
 * @param dictionaryVerified 사전 스냅샷이 쓰기용으로 확인됐는지
 * @returns 승인된 FK 명령 입력 또는 거절
 */
export function writeFkRelation(
  parentId: string,
  parentView: ProjectedTableData,
  childId: string,
  childData: TableNodeData,
  relationType: RelationType,
  projectTable: ProjectTableFn,
  dictionaryVerified: boolean,
): DictionaryWriteDecision<FkRelationWrite> {
  const parentPks = parentView.columns.filter((column) => column.pk);
  // 미확인 사전으로는 부모 PK의 화면값도, 복사한 논리명이 자식에서 자동 연결될지도(규칙 T) 정할 수 없다.
  // 추측으로 해제 표식을 쓰거나 옛 값을 복사하지 않고 생성을 보류한다(I3 — 가져오기 보류와 같은 판단).
  // 자식에 화면명이 사전에 달린(추론될 수 있는) 컬럼이 있어도 같다: 조회 후 FK 이름과 겹칠 수 있다.
  if (
    parentPks.some((column) => column.link === 'unverified') ||
    (!dictionaryVerified &&
      (parentPks.some((column) => !!column.logicalName) ||
        childData.columns.some(
          (column) => column.termId != null || (!!column.logicalName && !column.termUnlinked),
        )))
  ) {
    return reject('dictionary-unverified');
  }
  if (parentPks.length === 0) return reject('missing-target');
  // FK 이름은 여기서 한 번만 정한다(적용기는 그대로 쓴다). 자식의 저장명과 화면명 모두와 겹치지 않게 한다.
  const prefix = buildFkPrefix(parentView.label);
  const taken = [
    ...childData.columns.map((column) => column.name),
    ...projectTable(childData).columns.map((column) => column.name),
  ];
  const parentKeys = parentPks.map((column): FkParentKey => {
    const childName = uniqueNameIgnoringCase(
      prefix ? `${prefix}_${column.name}` : column.name,
      taken,
    );
    taken.push(childName);
    const candidate = {
      id: column.id,
      name: childName,
      type: column.type,
      logicalName: column.logicalName,
      domainId: column.domainId,
      termUnlinked: undefined as boolean | undefined,
    };
    const project = () =>
      projectTable({ label: childData.label, columns: [{ ...candidate }] }).columns[0];
    // 규칙 T: 복사한 논리명의 자동 연결로 다른 이름·타입이 보이면 해제 표식을 쓴다(해제·연결 부모 모두).
    const inferred = project();
    if (
      inferred.link === 'inferred' &&
      (inferred.name !== childName ||
        typeKey(inferred.type, undefined) !== typeKey(column.type, undefined))
    ) {
      candidate.termUnlinked = true;
    }
    // 자식은 부모의 보이는 타입을 따른다: 도메인이 다른 타입을 보이게 하면(폐기 부모의 동결 타입) 도메인을 싣지 않는다.
    if (typeKey(project().type, undefined) !== typeKey(column.type, undefined)) {
      candidate.domainId = undefined;
    }
    return {
      columnId: column.id,
      childName,
      name: column.name,
      type: column.type,
      logicalName: column.logicalName,
      domainId: candidate.domainId,
      ...(candidate.termUnlinked ? { termUnlinked: true } : {}),
    };
  });
  return write({
    parentTableId: parentId,
    childTableId: childId,
    relationType,
    parentLabel: parentView.label,
    parentKeys,
  });
}

// ────────────────────────────────────────────────────────────────────────────
// ③ 통합 DSL 블록 필드 패치 (계산 단계·적용기 공통 잠금)
// ────────────────────────────────────────────────────────────────────────────

/** 블록 패치 잠금 판정 대상 컬럼 필드 */
export type CodeBlockColumnLockField = 'name' | 'logicalName' | 'type';

/**
 * 블록 패치가 저장 테이블의 잠긴 필드를 바꾸는지 판정한다.
 *
 * @param stored  저장 테이블 연결값
 * @param resolve 논리명 해석 (적용기처럼 사전이 없으면 항상 undefined)
 * @returns 이름·논리명이 잠겼으면 true
 */
export function isCodeBlockTableLocked(
  stored: Pick<TableNodeData, 'tableTermId' | 'tableTermUnlinked' | 'logicalTableName'>,
  resolve: StoredLinkResolver,
): boolean {
  return getStoredTableFieldLock(stored, resolve).label;
}

/**
 * 블록 패치가 저장 컬럼의 잠긴 필드를 바꾸는지 판정한다.
 *
 * @param stored  저장 컬럼 연결값
 * @param field   패치 필드
 * @param resolve 논리명 해석 (적용기처럼 사전이 없으면 항상 undefined)
 * @returns 잠겼으면 true
 */
export function isCodeBlockColumnFieldLocked(
  stored: Pick<Column, 'termId' | 'termUnlinked' | 'logicalName' | 'domainId'>,
  field: CodeBlockColumnLockField,
  resolve: StoredLinkResolver,
): boolean {
  return getStoredColumnFieldLock(stored, resolve)[field];
}

// ────────────────────────────────────────────────────────────────────────────
// ④ 전체 DSL·DDL 증분 적용·전체 교체·가져오기, ⑤ 초안 미리보기
// ────────────────────────────────────────────────────────────────────────────

/** 적용 거절 사유 */
export type DictionaryReconcileViolationReason =
  | 'type-override'
  | 'domain-override'
  | 'physical-name-override'
  /** 연결 테이블·컬럼의 논리명을 SQL COMMENT로 바꿈 (사전 소유 필드) */
  | 'logical-name-override'
  | 'duplicate-name'
  /** 명시 연결 항목을 텍스트에서 찾지 못함 (기준선 줄을 지운 사용자 삭제가 아님 — 사전 개명 등) */
  | 'linked-item-missing'
  /** 확인되지 않은 사전으로는 자동 연결 여부(규칙 T)를 판정할 수 없다 (I3) */
  | 'dictionary-unverified';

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
export interface LostDictionaryState {
  /** 용어·도메인 참조 수 */
  references: number;
  /** 테이블·컬럼 연결 해제 표식 수 */
  unlinkMarkers: number;
}

/** 저장 테이블 데이터를 화면용으로 투영하는 함수 (현재 사전 스냅샷 기준) */
export type ProjectTableFn = (data: TableNodeData) => ProjectedTableData;

/** 적용으로 기존 항목에 새로 생길 연결 해제 (적용 확인에 표시하고 자동 반영하지 않는다) */
export interface GainedUnlinkState {
  /** 새로 연결 해제될 기존 테이블·컬럼 수 */
  count: number;
  /** 새로 연결 해제될 항목 이름 (테이블 또는 테이블.컬럼) */
  names: string[];
  /** 그중 화면 타입이 바뀌는 컬럼 이름 (테이블.컬럼) */
  typeChanged: string[];
}

/** 파싱 결과 적용 판정 */
export interface ParsedSchemaWritePlan {
  /** 저장 참조·해제 표식·사전 소유 값을 되살린 파싱 결과 (위반이 있어도 미리보기에 쓴다) */
  result: DdlParseResult;
  /** 위반이 없을 때만 있는 승인된 결과 (문서 명령 입력) */
  approved?: DictionaryWriteApproved<DdlParseResult>;
  /** 첫 위반 (없으면 undefined) */
  violation?: TermOwnedOverride;
  /** 적용 확인에 표시할 삭제·교체 영향 */
  lostState: LostDictionaryState;
  /** 기존 항목에 새로 생길 연결 해제 (복원한 원문의 옛 명시 타입 등 — 사용자가 보지 못한 변화일 수 있다) */
  gainedUnlinks: GainedUnlinkState;
}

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
 * DSL 논리 키를 정규화한다: 앞뒤 공백을 지우고 공백 연속을 하나로 본다(O2 — 따옴표 안 공백 두 칸 이름이
 * 정렬·생성 과정에서 한 칸이 돼도 같은 항목으로 대응한다). SQL 물리 키는 그대로 비교한다.
 *
 * @param name 논리명 또는 라벨
 * @returns 비교 키
 */
function logicalKey(name: string): string {
  return name.replace(/\s+/g, ' ').trim();
}

/**
 * 결정적 식별 키를 만든다 (R1).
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
 * 같은 키 컬럼에 텍스트가 제공한 필드만 사전 소유 값과 비교한다 (R2).
 *
 * - 용어 연결 컬럼: 명시 도메인 변경, (DDL 또는 명시 타입·도메인이 있을 때) 타입 변경은 거절.
 * - 도메인 단독 컬럼(DDL): 도메인이 소유한 타입을 바꾸면 거절한다(C5). DDL에는 도메인 표기가 없으므로
 *   타입을 바꾸면 저장 도메인 승계로 조용히 원래 타입이 되돌아온다 — 성공으로 보고하지 않는다.
 *
 * @param column  파싱 컬럼
 * @param view    현재 투영 컬럼
 * @param dialect SQL 방언 (DSL이면 undefined)
 * @returns 최초 잠금 위반 사유
 */
function sameKeyColumnViolation(
  column: ParsedColumn,
  view: ProjectedColumn,
  dialect: DbmsType | undefined,
): DictionaryReconcileViolationReason | undefined {
  if (view.link !== 'none') {
    if (column.domainExplicit && column.domainId !== view.domainId) return 'domain-override';
    if (
      (dialect || column.typeExplicit || column.domainExplicit) &&
      typeKey(column.type, dialect) !== typeKey(view.type, dialect)
    ) {
      return 'type-override';
    }
    return undefined;
  }
  // 도메인 소유 타입 잠금은 캔버스와 같은 투영 기준이다: 확인된 사전에서 사라진 도메인은 잠그지 않는다.
  if (
    dialect &&
    view.domainId != null &&
    typeKey(column.type, dialect) !== typeKey(view.type, dialect)
  ) {
    return 'type-override';
  }
  return undefined;
}

/**
 * 같은 키의 컬럼에 저장 상태를 승계한다. SQL 주석이 없으면 저장 논리명을 사용한다.
 *
 * @param column  파싱 컬럼
 * @param stored  저장 컬럼
 * @param view    현재 투영 컬럼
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
    if (view.domainId == null && typeKey(column.type, dialect) !== typeKey(view.type, dialect)) {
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
 * 새 DSL 컬럼에서 사전 추론값을 제외한다 (R3·R5). 명시한 도메인 또는 자유 타입만 사용자 입력이다.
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

/**
 * 파싱 항목을 현재 항목에 대응시킨다 (R1). 기준선 표시(문서 항목 ID)가 있으면 먼저 그것으로, 다음에 투영 키(DDL 화면 물리명·DSL 논리명)+순번으로 맞추고,
 * DDL에서 맞지 않은 항목 중 기준선과 같은 항목만 저장 물리명+순번으로 한 번 더 맞춘다 — 사전 변경으로 화면
 * 물리명만 바뀌고 텍스트가 그대로인 경우 같은 항목으로 본다(삭제+추가로 쓰지 않는다, I1). 한 현재 항목은 한 번만 쓴다.
 *
 * @param parsedKeys  파싱 항목 키
 * @param currentKeys 현재 항목의 투영 키
 * @param storedKeys  현재 항목의 저장 물리명 키 (DSL이면 null)
 * @param allowStoredFallback 파싱 위치별 저장명 대응 허용 여부 (기준선과 같은 항목만 — 명시 연결 개명은 R2로 간다)
 * @param logicalNames 기준선과 같은 항목의 마지막 대응 — 파싱 논리명과 현재 화면 논리명 (DDL만). 사전이 물리명만
 *   바꿔 화면 키가 달라진 항목을 기준선의 같은 항목으로 잇는다(I1)
 * @param identities 파싱 위치별 기준선이 가리키던 문서 항목 ID와 현재 항목 ID (기준선에 표시된 경우)
 * @returns 파싱 위치별 현재 항목 위치
 */
function matchKeys(
  parsedKeys: readonly string[],
  currentKeys: readonly string[],
  storedKeys: readonly string[] | null,
  allowStoredFallback: readonly boolean[],
  logicalNames?: {
    parsed: readonly (string | undefined)[];
    current: readonly (string | undefined)[];
  },
  identities?: {
    parsed: readonly (string | undefined)[];
    current: readonly string[];
  },
): (number | undefined)[] {
  const byKey = new Map(currentKeys.map((key, index) => [key, index]));
  const used = new Set<number>();
  // 기준선이 가리키던 문서 항목이 먼저다(같은 텍스트 줄 = 같은 항목). 사전이 이름을 바꾸거나 맞바꿔도
  // 현재 화면 이름으로 다른 항목에 잇지 않는다.
  let matches = parsedKeys.map((_, position) => {
    const id = identities?.parsed[position];
    const index = id === undefined ? -1 : identities!.current.indexOf(id);
    if (index < 0 || used.has(index)) return undefined;
    used.add(index);
    return index;
  });
  matches = matches.map((matched, position) => {
    if (matched !== undefined) return matched;
    const index = byKey.get(parsedKeys[position]);
    if (index === undefined || used.has(index)) return undefined;
    used.add(index);
    return index;
  });
  /**
   * 맞지 않은 위치를 한 번 더 맞춘다.
   *
   * @param find    위치별 후보 찾기 (없으면 -1)
   * @param allowed 위치별 허용 여부
   */
  const fill = (find: (position: number) => number, allowed: (position: number) => boolean) => {
    matches = matches.map((index, position) => {
      if (index !== undefined || !allowed(position)) return index;
      const fallback = find(position);
      if (fallback < 0 || used.has(fallback)) return undefined;
      used.add(fallback);
      return fallback;
    });
  };
  if (storedKeys) {
    const byStored = new Map(storedKeys.map((key, index) => [key, index]));
    fill(
      (position) => byStored.get(parsedKeys[position]) ?? -1,
      (position) => allowStoredFallback[position],
    );
  }
  if (logicalNames) {
    fill(
      (position) => {
        const logicalName = logicalNames.parsed[position];
        return logicalName
          ? logicalNames.current.findIndex(
              (name, candidate) => name === logicalName && !used.has(candidate),
            )
          : -1;
      },
      (position) => allowStoredFallback[position],
    );
  }
  return matches;
}

/** 기준선 대비 사용자가 바꾼 사전 관련 필드 */
interface FieldChange {
  /** 물리명 (DDL) */
  name: boolean;
  /** 적힌 타입 (DDL 타입, DSL 명시 타입) */
  type: boolean;
  /** 논리명 (DDL 주석, DSL 라벨) */
  logical: boolean;
  /** 명시 도메인 (DSL) */
  domain: boolean;
  /** 기준선에 있던 논리명을 사용자가 비움 (DDL 주석 삭제 또는 빈 값) */
  logicalCleared: boolean;
}

/**
 * 기준선 대비 사전 관련 필드를 하나도 바꾸지 않았는지 판정한다.
 *
 * @param change 바뀐 필드 (null이면 기준선 모름)
 * @returns 기준선을 알고 아무 필드도 바뀌지 않았으면 true
 */
function isUnchanged(change: FieldChange | null): boolean {
  return change != null && !change.name && !change.type && !change.logical && !change.domain;
}

/**
 * R2 검사용 컬럼: 기준선 대비 바뀌지 않은 필드는 현재 화면값으로 바꿔 검사에서 뺀다.
 *
 * @param column 파싱 컬럼
 * @param view   현재 투영 컬럼
 * @param change 기준선 대비 바뀐 필드
 * @returns 검사용 컬럼
 */
function onlyChangedFields(
  column: ParsedColumn,
  view: ProjectedColumn,
  change: FieldChange,
): ParsedColumn {
  return {
    ...column,
    ...(change.type ? {} : { type: view.type, typeExplicit: false }),
    ...(change.domain ? {} : { domainId: view.domainId ?? undefined, domainExplicit: false }),
  };
}

/**
 * 기준선 대비 바뀌지 않은 사전 관련 필드는 저장값을 그대로 둔다(I1).
 *
 * @param column 승계한 컬럼
 * @param stored 저장 컬럼
 * @param change 기준선 대비 바뀐 필드
 * @returns 저장용 컬럼
 */
function keepUnchangedStoredFields(
  column: ParsedColumn,
  stored: Column,
  change: FieldChange,
): ParsedColumn {
  return {
    ...column,
    ...(change.type || change.domain ? {} : { type: stored.type, domainId: stored.domainId }),
    ...(change.logical ? {} : { logicalName: stored.logicalName }),
  };
}

/** 저장 컬럼과 투영의 대응 */
interface CurrentColumn {
  stored: Column;
  view: ProjectedColumn;
}

/**
 * 이름이 중복된 첫 항목의 위치를 찾는다 (DSL은 대소문자 무시, DDL은 방언의 식별자 규칙).
 *
 * @param names 이름 목록
 * @param dialect SQL 방언 (DSL이면 undefined)
 * @returns 첫 중복 위치 (-1이면 없음)
 */
function firstDuplicateIndex(names: readonly string[], dialect?: DbmsType): number {
  const seen = new Set<string>();
  return names.findIndex((name) => {
    const key = dialect ? ddlIdentifierKey(name, dialect) : name.toLowerCase();
    if (seen.has(key)) return true;
    seen.add(key);
    return false;
  });
}

/** 기준선 테이블이 가리키던 문서 테이블 ID */
const baselineTableIds = new WeakMap<ParsedTable, string>();
/** 기준선 컬럼이 가리키던 문서 컬럼 ID */
const baselineColumnIds = new WeakMap<ParsedColumn, string>();
/** 문서 항목을 표시한 기준선 */
const annotatedBaselines = new WeakSet<DdlParseResult>();

/**
 * 텍스트 테이블 키 (R1: DDL 물리명, DSL 논리명).
 *
 * @param table   파싱 테이블
 * @param dialect SQL 방언 (DSL이면 undefined)
 * @returns 키
 */
function textTableKey(table: ParsedTable, dialect: DbmsType | undefined): string {
  return dialect ? table.name : logicalKey(tableLabel(table));
}

/**
 * 텍스트 컬럼 키 (R1: DDL 물리명, DSL 논리명).
 *
 * @param column  파싱 컬럼
 * @param dialect SQL 방언 (DSL이면 undefined)
 * @returns 키
 */
function textColumnKey(column: ParsedColumn, dialect: DbmsType | undefined): string {
  return dialect ? column.name : logicalKey(columnLabel(column) ?? '') || logicalKey(column.name);
}

/**
 * 화면 테이블 키 (텍스트 키와 같은 규칙으로 투영값에서 만든다).
 *
 * @param view    투영 테이블
 * @param dialect SQL 방언 (DSL이면 undefined)
 * @returns 키
 */
function viewTableKey(view: ProjectedTableData, dialect: DbmsType | undefined): string {
  return dialect ? view.label : logicalKey(view.logicalTableName ?? '') || logicalKey(view.label);
}

/**
 * 화면 컬럼 키 (텍스트 키와 같은 규칙으로 투영값에서 만든다).
 *
 * @param view    투영 컬럼
 * @param dialect SQL 방언 (DSL이면 undefined)
 * @returns 키
 */
function viewColumnKey(view: ProjectedColumn, dialect: DbmsType | undefined): string {
  return dialect ? view.name : logicalKey(view.logicalName ?? '') || logicalKey(view.name);
}

/**
 * 기준선의 각 줄이 가리키는 문서 항목을 표시한다. 기준선 텍스트가 문서와 맞춰진 시점(문서로 생성한 직후,
 * 적용 직후)의 문서·사전으로 호출한다 — 그 시점 화면 키 = 텍스트 키이므로 키로 맞춘다. 이후 사전이 이름을
 * 바꿔도 작성기는 이 표시로 같은 항목을 찾고(I1·R2), 명시 연결 항목이 텍스트에서 사라졌는지 판정한다.
 *
 * @param baseline     기준선 파싱 결과
 * @param nodes        그 시점의 저장 노드
 * @param projectTable 그 시점의 사전 투영
 * @returns 표시한 기준선 (입력은 바꾸지 않는다)
 */
export function annotateBaseline(
  baseline: DdlParseResult,
  nodes: readonly TableNode[],
  projectTable: ProjectTableFn,
): DdlParseResult {
  const { dialect } = baseline;
  const views = nodes.map((node) => ({ node, view: projectTable(node.data) }));
  const byTableKey = new Map(
    ordinalKeys(views.map(({ view }) => viewTableKey(view, dialect))).map((key, index) => [
      key,
      views[index],
    ]),
  );
  const tables = baseline.tables.map((table) => ({
    ...table,
    columns: table.columns.map((column) => ({ ...column })),
  }));
  const tableKeys = ordinalKeys(tables.map((table) => textTableKey(table, dialect)));
  tables.forEach((table, tableIndex) => {
    const current = byTableKey.get(tableKeys[tableIndex]);
    if (!current) return;
    baselineTableIds.set(table, current.node.id);
    const byColumnKey = new Map(
      ordinalKeys(current.view.columns.map((view) => viewColumnKey(view, dialect))).map(
        (key, index) => [key, current.node.data.columns[index].id],
      ),
    );
    const columnKeys = ordinalKeys(table.columns.map((column) => textColumnKey(column, dialect)));
    table.columns.forEach((column, index) => {
      const id = byColumnKey.get(columnKeys[index]);
      if (id !== undefined) baselineColumnIds.set(column, id);
    });
  });
  const annotated = { ...baseline, tables };
  annotatedBaselines.add(annotated);
  return annotated;
}

/**
 * 기준선 표시 중 현재 문서에 없는 항목 ID(원격 재생성 등으로 ID만 바뀜)를 현재 문서의 같은 키 항목으로 다시
 * 표시한다. 남아 있는 ID는 그대로 둔다 — 생성문이 같아 편집기 기준선이 갱신되지 않아도 ID가 끊기지 않는다.
 *
 * @param baseline     표시한 기준선
 * @param nodes        현재 저장 노드
 * @param projectTable 현재 사전 투영
 * @returns 다시 표시한 기준선 (바꿀 것이 없으면 입력 그대로)
 */
function refreshBaselineIdentity(
  baseline: DdlParseResult,
  nodes: readonly TableNode[],
  projectTable: ProjectTableFn,
): DdlParseResult {
  if (!annotatedBaselines.has(baseline)) return baseline;
  const { dialect } = baseline;
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const stale = baseline.tables.some((table) => {
    const tableId = baselineTableIds.get(table);
    if (tableId === undefined) return false;
    const node = nodeById.get(tableId);
    if (!node) return true;
    return table.columns.some((column) => {
      const id = baselineColumnIds.get(column);
      return id !== undefined && !node.data.columns.some((stored) => stored.id === id);
    });
  });
  if (!stale) return baseline;
  // 살아 있는 ID를 먼저 예약한다 — 사라진 줄이 살아 있는 항목의 ID를 가져가지 않게 한다.
  const reservedTables = new Set(
    baseline.tables.flatMap((table) => {
      const id = baselineTableIds.get(table);
      return id !== undefined && nodeById.has(id) ? [id] : [];
    }),
  );
  /**
   * 같은 키 후보가 하나뿐일 때만 그 후보를 고른다(중복 키면 표시하지 않는다 — 명시 연결은 보수적으로 거절된다).
   *
   * @param key        텍스트 키
   * @param candidates 예약되지 않은 [키, ID] 후보
   * @returns 유일한 후보 ID
   */
  const unique = (key: string, candidates: readonly (readonly [string, string])[]) => {
    const found = candidates.filter(([candidate]) => candidate === key);
    return found.length === 1 ? found[0][1] : undefined;
  };
  const tableCandidates = nodes
    .filter(({ id }) => !reservedTables.has(id))
    .map((node) => [viewTableKey(projectTable(node.data), dialect), node.id] as const);
  const tables = baseline.tables.map((table) => {
    const copy = { ...table, columns: table.columns.map((column) => ({ ...column })) };
    const kept = baselineTableIds.get(table);
    const tableId =
      kept !== undefined && nodeById.has(kept)
        ? kept
        : unique(textTableKey(table, dialect), tableCandidates);
    const node = tableId === undefined ? undefined : nodeById.get(tableId);
    if (!tableId || !node) return copy;
    baselineTableIds.set(copy, tableId);
    const liveColumns = new Set(node.data.columns.map(({ id }) => id));
    const reservedColumns = new Set(
      table.columns.flatMap((column) => {
        const id = baselineColumnIds.get(column);
        return id !== undefined && liveColumns.has(id) ? [id] : [];
      }),
    );
    const view = projectTable(node.data);
    const columnCandidates = node.data.columns
      .map((stored, index) => [viewColumnKey(view.columns[index], dialect), stored.id] as const)
      .filter(([, id]) => !reservedColumns.has(id));
    copy.columns.forEach((column, index) => {
      const old = baselineColumnIds.get(table.columns[index]);
      const id =
        old !== undefined && liveColumns.has(old)
          ? old
          : unique(textColumnKey(column, dialect), columnCandidates);
      if (id !== undefined) baselineColumnIds.set(column, id);
    });
    return copy;
  });
  const refreshed = { ...baseline, tables };
  annotatedBaselines.add(refreshed);
  return refreshed;
}

/**
 * 적용 직후의 기준선을 표시한다. 적용한 원문의 각 줄은 작성기가 정한 저장 이름(승인 결과)으로 문서에 쓰였으므로
 * 화면 이름이 아니라 저장 이름으로 문서 항목을 찾는다 — 사전 개명으로 화면 이름이 텍스트와 달라도 ID가 끊기지 않는다.
 *
 * @param parsed   적용한 원문의 파싱 결과
 * @param approved 같은 위치의 승인 결과 (저장 이름)
 * @param nodes    적용 직후 저장 노드
 * @returns 표시한 기준선
 */
export function annotateAppliedBaseline(
  parsed: DdlParseResult,
  approved: DdlParseResult,
  nodes: readonly TableNode[],
): DdlParseResult {
  const byLabel = new Map(
    ordinalKeys(nodes.map(({ data }) => data.label)).map((key, index) => [key, nodes[index]]),
  );
  const tableKeys = ordinalKeys(approved.tables.map(({ name }) => name));
  const tables = parsed.tables.map((table, tableIndex) => {
    const copy = { ...table, columns: table.columns.map((column) => ({ ...column })) };
    const node = byLabel.get(tableKeys[tableIndex]);
    const written = approved.tables[tableIndex];
    if (!node || !written) return copy;
    baselineTableIds.set(copy, node.id);
    const byName = new Map(
      ordinalKeys(node.data.columns.map(({ name }) => name)).map((key, index) => [
        key,
        node.data.columns[index].id,
      ]),
    );
    const columnKeys = ordinalKeys(written.columns.map(({ name }) => name));
    copy.columns.forEach((column, index) => {
      const id = byName.get(columnKeys[index]);
      if (id !== undefined) baselineColumnIds.set(column, id);
    });
    return copy;
  });
  const annotated = { ...parsed, tables };
  annotatedBaselines.add(annotated);
  return annotated;
}

/**
 * 사용자가 기준선 대비 테이블·컬럼 순서를 바꿨는지 판정한다. 생성기 출력 순서(FK 부모 먼저 등)와 저장 순서의
 * 차이는 사용자 변경이 아니다. 둘 다에 있는 키의 상대 순서만 비교한다.
 *
 * @param parsed   적용할 원문의 파싱 결과
 * @param baseline 기준선 (null이면 모름)
 * @returns 바꿨으면 true, 아니면 false, 기준선을 모르면 null
 */
export function isReorderedFromBaseline(
  parsed: DdlParseResult,
  baseline: DdlParseResult | null,
): boolean | null {
  if (!baseline) return null;
  const { dialect } = parsed;
  /**
   * 두 키 목록에서 공통 키의 상대 순서가 다른지 본다.
   *
   * @param next 새 키
   * @param base 기준선 키
   * @returns 순서가 다르면 true
   */
  const reordered = (next: readonly string[], base: readonly string[]) => {
    const common = new Set(next.filter((key) => base.includes(key)));
    const a = next.filter((key) => common.has(key));
    const b = base.filter((key) => common.has(key));
    return a.some((key, index) => key !== b[index]);
  };
  const nextKeys = ordinalKeys(parsed.tables.map((table) => textTableKey(table, dialect)));
  const baseKeys = ordinalKeys(baseline.tables.map((table) => textTableKey(table, dialect)));
  if (reordered(nextKeys, baseKeys)) return true;
  const baseByKey = new Map(baseKeys.map((key, index) => [key, baseline.tables[index]]));
  return parsed.tables.some((table, index) => {
    const base = baseByKey.get(nextKeys[index]);
    if (!base) return false;
    return reordered(
      ordinalKeys(table.columns.map((column) => textColumnKey(column, dialect))),
      ordinalKeys(base.columns.map((column) => textColumnKey(column, dialect))),
    );
  });
}

/**
 * 파싱 결과에 현재 문서의 사전 상태를 되살리고 쓰기를 판정한다.
 * 이름과 순번이 같은 항목만 저장 상태를 승계한다(R1·R2). DDL은 투영 물리명을, DSL은 투영 논리명(없으면
 * 라벨)을 비교한다. 다른 키의 추가·삭제는 위치로 개명을 추정하지 않고 허용한다(R3·R4). 같은 논리 주석으로
 * 연결 컬럼의 물리명만 바꾼 DDL은 텍스트에 드러난 개명이므로 거절한다. FK에도 저장 이름을 반영한다.
 *
 * @param result 파싱 결과 (DSL 또는 SQL DDL)
 * @param currentNodes 현재 문서의 저장 노드 (가져오기는 빈 배열 — 모든 항목이 새 키)
 * @param projectTable 현재 사전으로 투영하는 함수
 * @param baselineInput 기준선 파싱 결과 — 편집기가 문서와 마지막으로 맞춰졌을 때의 텍스트(문서로 생성한 텍스트 또는
 *   마지막으로 적용한 원문)를 파싱한 것. 항목별로 기준선 대비 사용자가 바꾼 필드에만 규칙 T·R2를 쓰고 나머지는
 *   저장값을 둔다(I1). null이면 기준선을 모르므로 사전 소유 필드(해제 표식)를 쓰지 않는다(빈 문서는 빈 기준선).
 * @param restoredOrigin 복원한 초안 원문의 파싱 결과 (복원 세션일 때만). 복원 뒤 사용자가 고치지 않은 줄이
 *   기존 연결 항목을 새로 해제하면(옛 원문의 명시 타입 등) 확인에 보이도록 센다. 사용자가 이번에 고친 줄은 세지 않는다
 * @returns 조정된 결과, 승인 결과(위반 없을 때), 첫 위반, 사라질 저장 상태 개수, 새로 해제될 항목
 */
export function planParsedSchemaWrite(
  result: DdlParseResult,
  currentNodes: readonly TableNode[],
  projectTable: ProjectTableFn,
  baselineInput: DdlParseResult | null = null,
  restoredOrigin: DdlParseResult | null = null,
): ParsedSchemaWritePlan {
  const { dialect } = result;
  // 빈 문서의 기준선은 모름이 아니라 빈 스키마다(텍스트 전체가 사용자가 쓴 새 항목).
  // 표시한 문서 항목 ID가 현재 문서에 없으면(원격 재생성 등) 같은 키 항목으로 다시 표시한다.
  const baseline = baselineInput
    ? refreshBaselineIdentity(baselineInput, currentNodes, projectTable)
    : currentNodes.length === 0
      ? { ...result, tables: [], relations: [] }
      : null;
  /** 텍스트 테이블 키 (R1: DDL 물리명, DSL 논리명) */
  const tableTextKey = (table: ParsedTable) => textTableKey(table, dialect);
  /** 텍스트 컬럼 키 (R1: DDL 물리명, DSL 논리명) */
  const columnTextKey = (column: ParsedColumn) => textColumnKey(column, dialect);
  /** 기준선이 문서 항목을 가리키는지 (모르면 명시 연결 항목이 사라진 이유를 판정할 수 없다) */
  const identityKnown = baseline != null && annotatedBaselines.has(baseline);
  /** 기준선이 가리키던 문서 테이블 ID 목록 */
  const baselineTableIdSet = new Set(
    (baseline?.tables ?? []).flatMap((table) => baselineTableIds.get(table) ?? []),
  );
  /** 기준선 테이블 (텍스트 키 → 테이블). null이면 기준선을 알 수 없다 */
  const baselineTables = baseline
    ? new Map(
        ordinalKeys(baseline.tables.map(tableTextKey)).map((key, index) => [
          key,
          baseline.tables[index],
        ]),
      )
    : null;
  /** 복원 원문 테이블 (텍스트 키 → 테이블). 복원 세션이 아니면 null */
  const originTables = restoredOrigin
    ? new Map(
        ordinalKeys(restoredOrigin.tables.map(tableTextKey)).map((key, index) => [
          key,
          restoredOrigin.tables[index],
        ]),
      )
    : null;
  let violation: TermOwnedOverride | undefined;
  const lostState: LostDictionaryState = { references: 0, unlinkMarkers: 0 };
  const gainedUnlinks: GainedUnlinkState = { count: 0, names: [], typeChanged: [] };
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
    currentTables.map(({ view }) => viewTableKey(view, dialect)),
  );
  const parsedTableKeys = ordinalKeys(result.tables.map(tableTextKey));
  /** 테이블 텍스트 논리명 (DDL 주석) */
  const tableLogical = (table: ParsedTable) => table.logicalTableName ?? table.comment;
  /** 기준선 대비 테이블 이름·논리명 변경 (null: 기준선 모름; 새 항목은 모두 바뀜) */
  const tableFieldChanges = result.tables.map((table, index) => {
    if (!baselineTables) return null;
    const base = baselineTables.get(parsedTableKeys[index]);
    return {
      name: !base || (!!dialect && table.name !== base.name),
      logical: !base || (tableLogical(table) ?? '') !== (tableLogical(base) ?? ''),
      /** 기준선에 있던 논리명을 사용자가 비움 */
      logicalCleared: !!dialect && !!base && !!tableLogical(base) && !tableLogical(table),
    };
  });
  /** 기준선 대비 테이블 변경 여부 (null: 기준선 모름) */
  const tableChanges = tableFieldChanges.map((change) =>
    change ? change.name || change.logical : null,
  );
  const tableMatches = matchKeys(
    parsedTableKeys,
    currentTableKeys,
    dialect ? ordinalKeys(currentTables.map(({ data }) => data.label)) : null,
    // 저장명·논리명 대응은 기준선과 같은(사용자가 바꾸지 않은) 항목에만 쓴다 — 사전 변경으로 화면명만 바뀐 경우(I1).
    tableChanges.map((changed) => changed === false),
    dialect
      ? {
          parsed: result.tables.map(tableLogical),
          current: currentTables.map(({ view }) => view.logicalTableName),
        }
      : undefined,
    {
      parsed: parsedTableKeys.map((key) => {
        const base = baselineTables?.get(key);
        return base ? baselineTableIds.get(base) : undefined;
      }),
      current: currentNodes.map(({ id }) => id),
    },
  );
  // R2: 사라진 명시 연결 테이블을 같은 논리 주석의 새 DDL 테이블이 가리키면 사전 소유 이름의 개명이다.
  const matchedTables = new Set(tableMatches.filter((index) => index !== undefined));
  const vanishedLinkedTableLogicalNames = new Set<string>();
  currentTables.forEach(({ data, view }, index) => {
    if (dialect && data.tableTermId != null && !matchedTables.has(index) && view.logicalTableName) {
      vanishedLinkedTableLogicalNames.add(view.logicalTableName);
    }
  });
  const tableRenames = new Map<string, string>();
  const columnRenames = new Map<string, Map<string, string>>();
  const projectedTableLabels: string[] = [];

  /**
   * 새 키 컬럼을 단독으로 투영한다 (상태 없음, 텍스트의 논리명·명시 도메인만).
   *
   * @param column   파싱 컬럼
   * @param domainId 기록할 명시 도메인
   * @returns 적용 뒤 보일 투영 컬럼
   */
  const projectNewColumn = (column: ParsedColumn, domainId: number | undefined) =>
    projectTable({
      label: '',
      columns: [
        {
          id: column.name,
          name: column.name,
          type: column.type,
          logicalName: columnLabel(column),
          domainId,
        },
      ],
    }).columns[0];

  /**
   * 규칙 T — 텍스트·사용자가 명시한 값이 읽기 시 추론보다 우선한다.
   * 명시 연결(termId)도 해제 표식도 없는 항목에서, 텍스트에 적힌 값(DDL 물리명·타입, DSL 명시 타입·도메인)이
   * 적용 뒤 읽기 시 자동 연결로 화면에 보일 값과 다르면 거절하지 않고 해제 표식과 함께 적힌 값을 기록한다(I4).
   * 비교 대상은 승계한 저장값이 아니라 기준선 대비 사용자가 바꾼 텍스트 값이다(바꾸지 않은 항목은 호출하지 않는다).
   *
   * @param column  기록할 컬럼 (저장값)
   * @param written 텍스트에 적힌 값 (DDL은 물리명·타입, DSL은 명시 타입·도메인; 없으면 저장값 기준)
   * @returns 필요하면 해제 표식을 더한 컬럼
   */
  const keepWrittenValueVisible = (
    column: ParsedColumn,
    written: { name?: string; type?: string; domainId?: number } = {},
  ): ParsedColumn => {
    /** 저장값 그대로 투영한 화면 컬럼 (저장 termId·해제 표식·도메인 포함) */
    const shownOf = (candidate: ParsedColumn) =>
      projectTable({
        label: '',
        columns: [
          {
            id: candidate.name,
            name: candidate.name,
            type: candidate.type,
            logicalName: columnLabel(candidate),
            termId: candidate.termId,
            termUnlinked: candidate.termUnlinked,
            domainId: candidate.domainId,
          },
        ],
      }).columns[0];
    const view = shownOf(column);
    // 유효한 명시 연결만 R2(호출부)에 맡긴다. 사전에 없는 저장 termId는 투영에서 참조 없음이다(기존 계약).
    if (view.link === 'explicit' || view.link === 'retired' || view.link === 'unverified') {
      return column;
    }
    const name = written.name ?? view.name;
    const type = written.type ?? view.type;
    /** 적용 뒤 화면값이 텍스트와 같은가 */
    const matchesWritten = (candidate: ParsedColumn) => {
      const shown = shownOf(candidate);
      return (
        shown.name === name &&
        typeKey(shown.type, dialect) === typeKey(type, dialect) &&
        (written.domainId === undefined || shown.domainId === written.domainId)
      );
    };
    if (matchesWritten(column)) return column;
    // 필요한 만큼만 정리한다: (추론이면) 해제 표식 → 텍스트 값 → 그래도 남은 도메인이 화면 타입을 바꾸면 도메인 정리.
    // 해제 표식을 쓰는 컬럼의 죽은 termId(사전에 없음 = 참조 없음)는 지워 termId·표식이 함께 남지 않게 한다.
    // 저장 이름·타입은 해제 표식만으로 화면값이 지켜지지 않을 때만 바꾼다(투영값을 저장하지 않는다 — R5).
    let candidate: ParsedColumn = {
      ...column,
      ...(written.domainId !== undefined ? { domainId: written.domainId } : {}),
      ...(view.link === 'inferred' ? { termUnlinked: true, termId: undefined } : {}),
    };
    // 이름·타입은 각각 화면값이 다를 때만 쓴다(편집하지 않은 저장 타입을 이름 보정 때문에 덮지 않는다).
    if (!matchesWritten(candidate) && shownOf(candidate).name !== name) {
      candidate = { ...candidate, name };
    }
    if (
      !matchesWritten(candidate) &&
      typeKey(shownOf(candidate).type, dialect) !== typeKey(type, dialect)
    ) {
      candidate = { ...candidate, type };
    }
    if (
      !matchesWritten(candidate) &&
      written.domainId === undefined &&
      candidate.domainId != null
    ) {
      candidate = { ...candidate, domainId: undefined };
    }
    return candidate;
  };

  /**
   * 기준선 대비 사용자가 바꾼 사전 관련 필드 (물리명·타입·논리명·명시 도메인).
   *
   * @param column 파싱 컬럼
   * @param base   기준선의 같은 키 컬럼 (없으면 새 항목 — 모두 바뀜)
   * @returns 바뀐 필드
   */
  const changedFields = (column: ParsedColumn, base: ParsedColumn | undefined): FieldChange => {
    if (!base)
      return { name: true, type: true, logical: true, domain: true, logicalCleared: false };
    const writtenType = (item: ParsedColumn) =>
      dialect || item.typeExplicit ? typeKey(item.type, dialect) : null;
    const writtenDomain = (item: ParsedColumn) =>
      !dialect && item.domainExplicit ? (item.domainId ?? null) : null;
    return {
      name: !!dialect && column.name !== base.name,
      type: writtenType(column) !== writtenType(base),
      logical: (columnLabel(column) ?? '') !== (columnLabel(base) ?? ''),
      domain: writtenDomain(column) !== writtenDomain(base),
      logicalCleared: !!dialect && !!columnLabel(base) && !columnLabel(column),
    };
  };

  /**
   * 텍스트에 적힌 값 중 사용자가 기준선 대비 바꾼 것만 읽는다 (규칙 T 비교 대상).
   *
   * @param column 파싱 컬럼
   * @param change 기준선 대비 바뀐 필드
   * @param shownBefore 편집 전 화면값 (기존 항목). 논리명만 바꿨으면 지키는 값은 텍스트가 아니라 사용자가 보던 값이다
   * @returns DDL은 물리명·타입, DSL은 명시한 도메인·타입 (바뀐 것만; DDL 논리명이 바뀌면 물리명·타입 모두)
   */
  const writtenValues = (
    column: ParsedColumn,
    change: FieldChange,
    shownBefore?: { name: string; type: string },
  ) => {
    if (dialect) {
      /** 바뀐 필드는 텍스트, 논리명만 바뀌었으면 편집 전 화면값 */
      const pick = (changed: boolean, written: string, shown: string | undefined) =>
        changed ? written : change.logical ? (shown ?? written) : undefined;
      const name = pick(change.name, column.name, shownBefore?.name);
      const type = pick(change.type, column.type, shownBefore?.type);
      return {
        ...(name !== undefined ? { name } : {}),
        ...(type !== undefined ? { type } : {}),
      };
    }
    if ((change.domain || change.type) && column.domainExplicit && column.domainId != null) {
      return { domainId: column.domainId, type: column.type };
    }
    return change.type && column.typeExplicit ? { type: column.type } : {};
  };

  /**
   * 기준선 대비 사전 관련 필드를 바꾸지 않은 항목: 사전 소유 필드는 저장값을 그대로 둔다(I1).
   * 화면값이 달라졌다면 사전 변경 때문이다. 사전과 무관한 필드(PK·NULL 등)만 텍스트를 따른다.
   *
   * @param column 파싱 컬럼
   * @param stored 저장 컬럼
   * @returns 저장용 컬럼
   */
  const keepStoredDictionaryFields = (column: ParsedColumn, stored: Column): ParsedColumn => ({
    ...column,
    name: stored.name,
    type: stored.type,
    comment: undefined,
    logicalName: stored.logicalName,
    termId: stored.termId,
    termUnlinked: stored.termUnlinked,
    domainId: stored.domainId,
  });

  const tables = result.tables.map((table, tableIndex): ParsedTable => {
    const tableMatch = tableMatches[tableIndex];
    const current = tableMatch === undefined ? undefined : currentTables[tableMatch];
    const currentColumnKeys = ordinalKeys(
      (current?.view.columns ?? []).map((column) => viewColumnKey(column, dialect)),
    );
    const parsedColumnKeys = ordinalKeys(table.columns.map(columnTextKey));
    const baseTable = baselineTables?.get(parsedTableKeys[tableIndex]);
    const baseColumns = baseTable
      ? new Map(
          ordinalKeys(baseTable.columns.map(columnTextKey)).map((key, index) => [
            key,
            baseTable.columns[index],
          ]),
        )
      : undefined;
    const originTable = originTables?.get(parsedTableKeys[tableIndex]);
    const originColumns = originTable
      ? new Map(
          ordinalKeys(originTable.columns.map(columnTextKey)).map((key, index) => [
            key,
            originTable.columns[index],
          ]),
        )
      : undefined;
    /**
     * 복원한 원문에서 그대로 온 줄인지 (복원 뒤 사용자가 고치지 않음).
     *
     * @param index 파싱 컬럼 위치
     * @returns 복원 원문의 같은 키 줄과 사전 관련 필드가 같으면 true
     */
    const fromRestoredText = (index: number) => {
      const origin = originColumns?.get(parsedColumnKeys[index]);
      return !!origin && isUnchanged(changedFields(table.columns[index], origin));
    };
    /** 기준선 대비 바뀐 필드 (null: 기준선 모름) */
    const columnChanges = table.columns.map((_, index) =>
      baselineTables
        ? changedFields(table.columns[index], baseColumns?.get(parsedColumnKeys[index]))
        : null,
    );
    const columnMatches = matchKeys(
      parsedColumnKeys,
      currentColumnKeys,
      dialect && current ? ordinalKeys(current.data.columns.map(({ name }) => name)) : null,
      // 저장명·논리명 대응은 기준선과 같은(사용자가 바꾸지 않은) 항목에만 쓴다(R2: 명시 연결 개명은 대응하지 않는다).
      columnChanges.map(isUnchanged),
      dialect && current
        ? {
            parsed: table.columns.map((column) => columnLabel(column)),
            current: current.view.columns.map(({ logicalName }) => logicalName),
          }
        : undefined,
      current &&
        tableMatch !== undefined &&
        baseTable &&
        baselineTableIds.get(baseTable) === currentNodes[tableMatch].id
        ? {
            parsed: parsedColumnKeys.map((key) => {
              const baseColumn = baseColumns?.get(key);
              return baseColumn ? baselineColumnIds.get(baseColumn) : undefined;
            }),
            current: current.data.columns.map(({ id }) => id),
          }
        : undefined,
    );
    const matchedColumns = new Set(columnMatches.filter((index) => index !== undefined));
    const vanishedLinkedByLogicalName = new Map<string, CurrentColumn>();
    current?.view.columns.forEach((view, index) => {
      // 텍스트 개명 거절은 명시 연결(저장 termId)에만 한다(R2). 추론 연결 컬럼은 규칙 T(새 항목)를 따른다.
      const stored = current.data.columns[index];
      if (dialect && stored.termId != null && !matchedColumns.has(index) && view.logicalName) {
        vanishedLinkedByLogicalName.set(view.logicalName, { stored, view });
      }
    });

    // 메시지용 테이블 식별명: 빈 논리명(`IS ''`)은 건너뛰고 현재 논리명, 없으면 물리명을 쓴다.
    const tableName =
      tableLogical(table) || current?.view.logicalTableName || current?.view.label || table.name;
    const renames = new Map<string, string>();
    const columns = table.columns.map((column, index): ParsedColumn => {
      const base: ParsedColumn = {
        ...column,
        termId: undefined,
        termUnlinked: undefined,
        domainId: column.domainExplicit ? column.domainId : undefined,
      };
      const matchIndex = columnMatches[index];
      const match =
        current && matchIndex !== undefined
          ? { stored: current.data.columns[matchIndex], view: current.view.columns[matchIndex] }
          : undefined;
      const columnName = columnLabel(column) ?? match?.view.logicalName ?? column.name;
      let next = base;
      if (match) {
        const parsedLogical = columnLabel(column);
        const change = columnChanges[index];
        // R2 거절은 명시 연결(저장 termId — 활성·폐기·미확인)에만 한다. 추론 연결·연결 없음은 규칙 T를 따른다.
        const explicitLink = ['explicit', 'retired', 'unverified'].includes(match.view.link);
        if (isUnchanged(change)) {
          next = keepStoredDictionaryFields(column, match.stored);
        } else {
          // R2는 기준선 대비 바뀐 필드만 검사한다(바꾸지 않은 필드는 화면값으로 둔다 — 사전이 바꾼 값을 탓하지 않음).
          const checked = change ? onlyChangedFields(column, match.view, change) : column;
          const reason = explicitLink
            ? (sameKeyColumnViolation(checked, match.view, dialect) ??
              (dialect &&
              change?.logical !== false &&
              ((parsedLogical && parsedLogical !== match.view.logicalName) ||
                change?.logicalCleared)
                ? 'logical-name-override'
                : undefined))
            : match.view.link === 'none'
              ? sameKeyColumnViolation(checked, match.view, dialect)
              : undefined;
          if (reason) violation ??= { reason, table: tableName, column: columnName };
          next = inheritColumn(column, match.stored, match.view, dialect);
          if (change) next = keepUnchangedStoredFields(next, match.stored, change);
          // 기준선에 있던 논리명을 사용자가 비웠으면 빈 값을 쓴다(명시 연결은 위에서 R2 거절).
          if (!explicitLink && change?.logicalCleared) next = { ...next, logicalName: undefined };
          // 규칙 T는 기준선 대비 바뀐 필드에만 쓴다. 기준선을 모르면 사전 소유 필드를 쓰지 않는다(보수).
          if (!explicitLink && change) {
            if (
              match.view.link === 'inferred' &&
              dialect &&
              parsedLogical &&
              parsedLogical !== match.view.logicalName
            ) {
              next = { ...next, logicalName: parsedLogical };
            }
            next = keepWrittenValueVisible(next, writtenValues(column, change, match.view));
          }
        }
        // 규칙 T가 죽은 termId를 정리했으면 승계하지 않은 참조로 센다(적용 확인에 보인다).
        lostState.references -= Number(
          match.stored.termId != null && next.termId === match.stored.termId,
        );
        if (next.domainId === match.stored.domainId) {
          lostState.references -= Number(match.stored.domainId != null);
        }
        lostState.unlinkMarkers -= Number(match.stored.termUnlinked === true);
        // 기존 연결 컬럼이 이번 적용으로 새로 해제되면 확인에 보인다(화면 타입이 바뀌면 함께).
        if (
          match.stored.termUnlinked !== true &&
          next.termUnlinked === true &&
          fromRestoredText(index)
        ) {
          const target = `${tableName}.${columnName}`;
          gainedUnlinks.count += 1;
          gainedUnlinks.names.push(target);
          const after = projectTable({
            label: '',
            columns: [
              {
                id: next.name,
                name: next.name,
                type: next.type,
                logicalName: columnLabel(next),
                termId: next.termId,
                termUnlinked: true,
                domainId: next.domainId,
              },
            ],
          }).columns[0];
          if (typeKey(after.type, dialect) !== typeKey(match.view.type, dialect)) {
            gainedUnlinks.typeChanged.push(target);
          }
        }
      } else if (dialect) {
        // 새 물리 키 (R3). 위치로 개명을 추정하지 않는다. 텍스트가 같은 논리 주석으로 사라진 연결 컬럼을
        // 가리킬 때만 사전 소유 물리명의 개명으로 보고 거절한다.
        const logicalName = columnLabel(column);
        const renamed = logicalName ? vanishedLinkedByLogicalName.get(logicalName) : undefined;
        if (renamed) {
          violation ??= {
            reason: 'physical-name-override',
            table: tableName,
            column: renamed.view.logicalName ?? renamed.view.name,
          };
        }
        // 규칙 T: 주석 논리명이 읽기 시 자동 연결돼 적은 물리명·타입과 다르게 보이면 해제 표식을 함께 쓴다.
        // 기준선을 모르면 사전 소유 필드(해제 표식)를 쓰지 않는다(보수).
        const change = columnChanges[index];
        next = change ? keepWrittenValueVisible(base, writtenValues(column, change)) : base;
      } else {
        const view = projectNewColumn(column, base.domainId);
        // 기준선을 모르면 해제 표식을 쓰지 않는다(보수).
        const overridesInference =
          columnChanges[index] != null &&
          view.link !== 'none' &&
          ((column.domainExplicit && column.domainId !== view.domainId) ||
            ((column.typeExplicit || column.domainExplicit) &&
              typeKey(column.type, dialect) !== typeKey(view.type, dialect)));
        // 규칙 T: 텍스트에 명시한 도메인·타입이 읽기 시 자동 연결 값과 다르면 명시값이 보이도록 해제 표식을 쓴다.
        next = overridesInference
          ? {
              ...base,
              // 이름은 텍스트가 정하지 않았다(논리명만 적음): 파싱 시점 사전의 물리명이 아니라 현재 사전으로 보던
              // 이름을 쓴다 — 사전 개명 뒤 오버레이·적용이 옛 이름을 굳히지 않는다(QA r21).
              name: view.name,
              type: column.typeExplicit
                ? column.type
                : base.domainId != null
                  ? column.type
                  : DEFAULT_COLUMN_TYPE,
              termUnlinked: true,
            }
          : newDslColumn(base, view);
      }
      if (next.name !== column.name) renames.set(column.name, next.name);
      return next;
    });

    // 명시 연결(저장 termId) 컬럼을 텍스트에서 찾지 못하면 삭제가 아니라 거절한다. 단 기준선에 그 컬럼의 줄이
    // 있었는데 텍스트에서 사라졌으면 사용자가 지운 것이다(R4). 줄이 텍스트에 남아 있으면 위에서 기준선 표시로
    // 대응됐을 것이므로, 대응되지 않은 경우는 "기준선에 없던 컬럼"이거나 "기준선이 가리키는지 모름"이다.
    const baseColumnIdSet = new Set(
      (baseTable?.columns ?? []).flatMap((column) => baselineColumnIds.get(column) ?? []),
    );
    current?.data.columns.forEach((stored, index) => {
      if (stored.termId == null || matchedColumns.has(index)) return;
      const deletedByUser = identityKnown && baseColumnIdSet.has(stored.id);
      if (!deletedByUser) {
        violation ??= {
          reason: 'linked-item-missing',
          table: current.view.logicalTableName ?? current.view.label,
          column: current.view.columns[index].logicalName ?? current.view.columns[index].name,
        };
      }
    });

    let next: ParsedTable = {
      ...table,
      tableTermId: undefined,
      tableTermUnlinked: undefined,
      columns,
    };
    if (current) {
      const { data, view } = current;
      const logicalName = table.logicalTableName ?? table.comment;
      const explicitTableLink = ['explicit', 'retired', 'unverified'].includes(view.tableLink);
      // 기준선 대비 바꾸지 않은 테이블은 저장 논리명을 둔다(I1). 바꿨거나 기준선을 모르면 텍스트를 판정한다.
      const tableEdited = tableFieldChanges[tableIndex]?.logical !== false;
      const useDdlComment =
        dialect && tableEdited && !explicitTableLink && logicalName !== view.logicalTableName;
      const tableLogicalCleared = tableFieldChanges[tableIndex]?.logicalCleared === true;
      if (
        dialect &&
        tableEdited &&
        explicitTableLink &&
        ((logicalName && logicalName !== view.logicalTableName) || tableLogicalCleared)
      ) {
        violation ??= { reason: 'logical-name-override', table: tableName };
      }
      next = {
        ...next,
        name: data.label,
        comment: undefined,
        // 기준선에 있던 논리명을 사용자가 비웠으면 빈 값을 쓴다(명시 연결은 위에서 R2 거절).
        logicalTableName: tableLogicalCleared
          ? undefined
          : (useDdlComment && logicalName) || data.logicalTableName,
        tableTermId: data.tableTermId,
        tableTermUnlinked: data.tableTermUnlinked,
      };
      lostState.references -= Number(data.tableTermId != null);
      lostState.unlinkMarkers -= Number(data.tableTermUnlinked === true);
    } else if (!dialect && table.tableTermId != null && table.logicalTableName) {
      next.name = table.logicalTableName;
    } else if (dialect) {
      const logicalName = tableLogical(table);
      if (logicalName && vanishedLinkedTableLogicalNames.has(logicalName)) {
        violation ??= { reason: 'physical-name-override', table: logicalName };
      }
    }
    if (dialect) {
      // 규칙 T: DDL에 적힌 테이블 이름(table.name)과 적용 뒤 화면 이름(투영)을 비교한다. 다르면 적힌 이름을
      // 저장하고, 추론 연결이면 해제 표식도 쓴다(주석 변경으로 추론이 풀려 저장명이 보이게 되는 경우 포함).
      // 유효한 명시 연결은 R2(위)에 맡긴다.
      const view = projectTable({
        label: next.name,
        logicalTableName: next.logicalTableName ?? next.comment,
        tableTermId: next.tableTermId,
        tableTermUnlinked: next.tableTermUnlinked,
        columns: [],
      });
      const explicitTable = ['explicit', 'retired', 'unverified'].includes(view.tableLink);
      // 규칙 T는 기준선 대비 이름·논리명을 바꾼 테이블에만 쓴다(바꾸지 않았으면 사전 변경 — I1; 모르면 보수).
      // 이름을 바꾸지 않고 논리명만 바꿨으면 지키는 이름은 편집 전 화면 이름이다.
      const writtenName =
        current && tableFieldChanges[tableIndex]?.name === false ? current.view.label : table.name;
      if (!explicitTable && tableChanges[tableIndex] === true && view.label !== writtenName) {
        next = {
          ...next,
          name: writtenName,
          // 해제 표식을 쓰면 죽은 tableTermId(사전에 없음 = 참조 없음)는 지워 함께 남지 않게 한다.
          ...(view.tableLink === 'inferred'
            ? { tableTermUnlinked: true, tableTermId: undefined }
            : {}),
        };
        if (current?.data.tableTermId != null && next.tableTermId == null) {
          lostState.references += 1;
        }
        const tableFromRestoredText =
          !!originTable &&
          originTable.name === table.name &&
          (tableLogical(originTable) ?? '') === (tableLogical(table) ?? '');
        if (
          current &&
          tableFromRestoredText &&
          current.data.tableTermUnlinked !== true &&
          next.tableTermUnlinked === true
        ) {
          gainedUnlinks.count += 1;
          gainedUnlinks.names.push(tableName);
        }
      }
    }

    // 중복 검사는 화면·DDL·Excel에 보일 **투영 물리명**과 저장 물리명 둘 다로 한다(QA N8, C1).
    // 새 DSL 컬럼의 저장 name은 논리명이므로 저장 name만 비교하면 같은 용어의 두 컬럼을 놓친다.
    const projected = projectTable({
      label: next.name,
      logicalTableName: next.logicalTableName ?? next.comment,
      tableTermId: next.tableTermId,
      tableTermUnlinked: next.tableTermUnlinked,
      columns: columns.map((column) => ({
        id: column.name,
        name: column.name,
        type: column.type,
        logicalName: column.logicalName ?? column.comment,
        termId: column.termId,
        domainId: column.domainId,
        termUnlinked: column.termUnlinked,
      })),
    });
    projectedTableLabels.push(projected.label);
    const duplicateIndex = Math.max(
      firstDuplicateIndex(
        projected.columns.map(({ name }) => name),
        dialect,
      ),
      firstDuplicateIndex(
        columns.map(({ name }) => name),
        dialect,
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
    if (next.name !== table.name) tableRenames.set(table.name, next.name);
    if (renames.size > 0) columnRenames.set(table.name, renames);
    return next;
  });

  // 명시 연결(테이블 용어·컬럼 용어)을 가진 테이블을 텍스트에서 찾지 못하면 삭제가 아니라 거절한다. 기준선에
  // 그 테이블의 줄이 있었는데 사라졌으면 사용자가 지운 것이다(R4).
  currentTables.forEach(({ data, view }, index) => {
    const hasExplicitLink =
      data.tableTermId != null || data.columns.some((column) => column.termId != null);
    const deletedByUser = identityKnown && baselineTableIdSet.has(currentNodes[index].id);
    if (hasExplicitLink && !matchedTables.has(index) && !deletedByUser) {
      violation ??= { reason: 'linked-item-missing', table: view.logicalTableName ?? view.label };
    }
  });
  const duplicateTableIndex = Math.max(
    firstDuplicateIndex(
      tables.map(({ name }) => name),
      dialect,
    ),
    firstDuplicateIndex(projectedTableLabels, dialect),
  );
  if (duplicateTableIndex >= 0) {
    violation ??= { reason: 'duplicate-name', table: tableLabel(tables[duplicateTableIndex]) };
  }

  const relations = result.relations.map((relation) => ({
    ...relation,
    childTable: tableRenames.get(relation.childTable) ?? relation.childTable,
    childColumn:
      columnRenames.get(relation.childTable)?.get(relation.childColumn) ?? relation.childColumn,
    parentTable: tableRenames.get(relation.parentTable) ?? relation.parentTable,
    parentColumn:
      columnRenames.get(relation.parentTable)?.get(relation.parentColumn) ?? relation.parentColumn,
  }));
  const reconciled: DdlParseResult = { ...result, tables, relations };
  return {
    result: reconciled,
    approved: violation ? undefined : approve(reconciled),
    violation,
    lostState,
    gainedUnlinks,
  };
}

/**
 * DDL 가져오기(추가형)를 판정한다. 가져온 항목은 모두 새 키다(R3). 적용기와 같은 이름 접미사 규칙으로
 * 실제 들어갈 저장명을 계산하고, 그 결과를 투영한 화면 물리명이 기존 테이블의 화면 물리명과 겹치면
 * 승인하지 않는다 — 승인 결과가 실제 적용 후 화면과 같아야 한다(I4).
 *
 * @param result       DDL 파싱 결과
 * @param currentNodes 현재 문서의 저장 노드
 * @param projectTable 현재 사전으로 투영하는 함수
 * @param dictionaryVerified 사전 스냅샷이 쓰기용으로 확인됐는지
 * @returns 판정 (승인값은 위반이 없을 때만)
 */
export function planImportedSchemaWrite(
  result: DdlParseResult,
  currentNodes: readonly TableNode[],
  projectTable: ProjectTableFn,
  dictionaryVerified: boolean,
): ParsedSchemaWritePlan {
  // 가져온 텍스트는 모두 사용자가 쓴 새 항목이다(빈 기준선 — 규칙 T 적용).
  const plan = planParsedSchemaWrite(result, [], projectTable, { ...result, tables: [] });
  if (plan.violation) return plan;
  const hasLogicalNames = result.tables.some(
    (table) =>
      !!(table.logicalTableName || table.comment) ||
      table.columns.some((column) => !!columnLabel(column)),
  );
  // 미확인 사전에서는 기존 항목의 화면명도 알 수 없다: 화면명이 사전에 달린 테이블(연결·추론 가능)이 있으면
  // 논리명 없는 입력이라도 확인 후로 보류한다(항목 6).
  const existingMayProject = currentNodes.some(
    ({ data }) =>
      data.tableTermId != null || (!!data.logicalTableName && data.tableTermUnlinked !== true),
  );
  if (!dictionaryVerified && (hasLogicalNames || existingMayProject)) {
    // 규칙 T의 해제 표식은 확인된 사전으로만 정한다. 미확인 사전에서는 논리명 있는 가져오기를 보류한다(I3).
    return {
      ...plan,
      approved: undefined,
      violation: { reason: 'dictionary-unverified', table: tableLabel(result.tables[0]) },
    };
  }
  const keyOf = (name: string) =>
    result.dialect ? ddlIdentifierKey(name, result.dialect) : name.toLowerCase();
  const visible = new Set(currentNodes.map(({ data }) => keyOf(projectTable(data).label)));
  const assigned = currentNodes.map(({ data }) => data.label);
  for (const table of plan.result.tables) {
    const label = buildUniqueName(table.name, assigned);
    assigned.push(label);
    const view = projectTable({
      label,
      logicalTableName: table.logicalTableName ?? table.comment,
      tableTermUnlinked: table.tableTermUnlinked,
      columns: [],
    });
    const key = keyOf(view.label);
    if (visible.has(key)) {
      return {
        ...plan,
        approved: undefined,
        violation: { reason: 'duplicate-name', table: tableLabel(table) },
      };
    }
    visible.add(key);
  }
  return plan;
}

/**
 * 승인된 파싱 결과에서 증분 적용 계획을 만든다. 계획 빌더는 작성기 안에 있고 입력은 승인값과 현재 저장 문서뿐이다
 * (호출자가 임의 패치를 끼워 승인 표식을 얻는 범용 파생 함수는 두지 않는다).
 *
 * @param approved    승인된 파싱 결과
 * @param beforeNodes 적용 직전 저장 노드
 * @param beforeEdges 적용 직전 저장 엣지
 * @returns 승인된 증분 계획 (계획을 만들 수 없으면 예외 — 호출자는 전체 교체로 폴백)
 */
export function buildApprovedDiffPlan(
  approved: DictionaryWriteApproved<DdlParseResult>,
  beforeNodes: TableNode[],
  beforeEdges: ERDEdge[],
): DictionaryWriteApproved<DiffPlan> {
  const currentSnapshots = createCurrentSnapshots(beforeNodes, beforeEdges);
  const nextTables = toDiffParsedTables(approved);
  const nextRelations = toDiffParsedRelations(approved);
  const scoped = buildScopedDiffPlan(
    currentSnapshots.tables,
    Object.values(currentSnapshots.edgeById),
    nextTables,
    nextRelations,
  );
  return approve(
    scoped?.safe === true
      ? scoped.plan
      : buildErdTableDiffPlan({
          currentTables: currentSnapshots.tables,
          currentEdges: Object.values(currentSnapshots.edgeById),
          nextTables,
          nextRelations,
        }),
  );
}

/**
 * DDL 파싱 결과 테이블을 DiffPlan 입력 스냅샷으로 변환한다.
 *
 * @param result DDL 파싱 결과
 * @returns DiffPlan 비교용 테이블 배열
 */
function toDiffParsedTables(result: DdlParseResult): DiffParsedTable[] {
  return result.tables.map((table) => ({
    name: table.name,
    logicalTableName: table.logicalTableName || table.comment || undefined,
    tableTermId: table.tableTermId,
    tableTermUnlinked: table.tableTermUnlinked,
    columns: table.columns.map((column) => ({
      name: column.name,
      type: column.type,
      pk: column.pk,
      nullable: column.nullable,
      autoIncrement: column.autoIncrement,
      logicalName: column.logicalName || column.comment || undefined,
      termId: column.termId,
      domainId: column.domainId,
      termUnlinked: column.termUnlinked,
    })),
  }));
}

/**
 * DDL 파싱 결과 관계를 DiffPlan 입력 스냅샷으로 변환한다.
 *
 * @param result DDL 파싱 결과
 * @returns DiffPlan 비교용 관계 배열
 */
function toDiffParsedRelations(result: DdlParseResult): DiffParsedRelation[] {
  return result.relations.map((relation) => ({
    parentTable: relation.parentTable,
    parentColumn: relation.parentColumn,
    childTable: relation.childTable,
    childColumn: relation.childColumn,
  }));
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
