import {
  resolveLogicalName as resolveLogicalNameFromDictionary,
  type LogicalNameResolution,
} from './logical-name-resolution.js';
import { buildWordMatchIndex } from './word-composition.js';
import type { Domain, RetiredTerm, Term, Word } from '../types/dictionary.js';
import type {
  Column,
  DictionaryLinkKind,
  ProjectedBrand,
  ProjectedColumn,
  ProjectedTableData,
  ReadableColumn,
  TableNodeData,
} from '../types/erd.js';

/**
 * 투영 결과에 투영 브랜드를 붙인다. 투영값을 만들 수 있는 곳은 이 모듈뿐이다(타입 전용, 런타임 비용 없음).
 *
 * @param value 투영 결과 (브랜드 제외)
 * @returns 브랜드가 붙은 투영 결과
 */
function brandProjected<T extends ProjectedColumn | ProjectedTableData>(
  value: Omit<T, ProjectedBrand>,
): T {
  return value as T;
}

/**
 * 읽기 시점 투영에 필요한 사전 조회 계약.
 *
 * `ErdDictionaryView`(서버 스냅샷·로컬 사전)가 구조적으로 만족한다.
 */
export interface DictionaryProjectionSource {
  /** 활성 용어 id 조회 */
  findTermById: (termId: number) => Term | undefined;
  /** 폐기 용어 동결값 id 조회 */
  findRetiredTermById: (termId: number) => RetiredTerm | undefined;
  /** 도메인 id 조회 */
  findDomainById: (domainId: number) => Domain | undefined;
  /** 논리명 해석 (엄격 단어 조합 + 등록 용어) */
  resolveLogicalName: (logicalName: string) => LogicalNameResolution;
}

/** 투영 입력을 만드는 사전 목록 */
export interface DictionaryProjectionLists {
  /** 활성 용어 */
  terms: readonly Term[];
  /** 도메인 */
  domains: readonly Domain[];
  /** 단어 */
  words: readonly Word[];
  /** 폐기 용어 동결값 */
  retiredTerms: readonly RetiredTerm[];
}

/**
 * 같은 논리명이 여러 번 나오면 ID가 가장 작은 항목을 남긴다 (목록 순서와 무관한 결정적 색인).
 *
 * @param items 대상 목록
 * @returns 논리명 → 항목
 */
export function indexByLogicalName<T extends { id: number; logicalName: string }>(
  items: readonly T[],
): Map<string, T> {
  const byName = new Map<string, T>();
  for (const item of items) {
    const current = byName.get(item.logicalName);
    if (!current || item.id < current.id) {
      byName.set(item.logicalName, item);
    }
  }
  return byName;
}

/**
 * 사전 목록에서 투영 입력을 만든다 (순수 함수, 논리명 해석은 호출 단위로 캐시).
 *
 * @param lists 용어·도메인·단어·폐기 용어 목록
 * @returns 투영 입력
 */
export function createDictionaryProjectionSource(
  lists: DictionaryProjectionLists,
): DictionaryProjectionSource {
  const termById = new Map(lists.terms.map((term) => [term.id, term]));
  const retiredById = new Map(lists.retiredTerms.map((retired) => [retired.id, retired]));
  const domainById = new Map(lists.domains.map((domain) => [domain.id, domain]));
  const termByName = indexByLogicalName(lists.terms);
  const wordMatchIndex = buildWordMatchIndex([...lists.words]);
  const resolutionCache = new Map<string, LogicalNameResolution>();
  return {
    findTermById: (termId) => termById.get(termId),
    findRetiredTermById: (termId) => retiredById.get(termId),
    findDomainById: (domainId) => domainById.get(domainId),
    resolveLogicalName: (logicalName) => {
      const cached = resolutionCache.get(logicalName);
      if (cached) return cached;
      const resolved = resolveLogicalNameFromDictionary(logicalName, {
        termByName,
        domainById,
        wordMatchIndex,
      });
      resolutionCache.set(logicalName, resolved);
      return resolved;
    },
  };
}

/** 투영 옵션 */
export interface DictionaryProjectionOptions {
  /**
   * 투영 입력이 이번 세션에서 서버가 확인한 스냅샷인지 여부 (기본 true).
   * false(이전 세션 캐시·첫 스냅샷 전)이면 못 찾은 명시 참조를 지우지 않고 `unverified`로 잠근다.
   */
  verified?: boolean;
}

/** 사전에서 정해진 컬럼 값 (용어 또는 폐기 동결값 기준) */
interface TermDerivedValues {
  /** 논리명 */
  logicalName: string;
  /** 물리명 */
  name: string;
  /** 용어 ID */
  termId: number;
  /** 도메인 ID (용어가 소유, 없으면 undefined) */
  domainId: number | undefined;
  /** 도메인 물리 타입 (없으면 undefined → 저장 타입 유지) */
  physicalType: string | undefined;
}

/**
 * 활성 용어의 파생값을 만든다. 도메인은 용어가 소유한다(결정 ②).
 *
 * @param term   활성 용어
 * @param source 투영 입력
 * @returns 파생값
 */
function deriveFromTerm(term: Term, source: DictionaryProjectionSource): TermDerivedValues {
  const domain = term.domainId != null ? source.findDomainById(term.domainId) : undefined;
  return {
    logicalName: term.logicalName,
    name: term.physicalName,
    termId: term.id,
    domainId: domain?.id,
    physicalType: domain?.physicalType,
  };
}

/**
 * 폐기 용어의 동결값을 파생값으로 만든다(결정 ③).
 *
 * @param retired 폐기 용어 동결값
 * @returns 파생값
 */
function deriveFromRetired(retired: RetiredTerm): TermDerivedValues {
  return {
    logicalName: retired.logicalName,
    name: retired.physicalName,
    termId: retired.id,
    domainId: retired.domainId ?? undefined,
    physicalType: retired.physicalType ?? undefined,
  };
}

/** 연결 해석 결과 */
interface LinkResolution {
  /** 연결 종류 */
  link: DictionaryLinkKind;
  /** 파생값 (link가 none이면 undefined) */
  derived?: TermDerivedValues;
}

/**
 * 저장된 용어 참조와 논리명으로 연결을 해석한다.
 *
 * 순서: 해제 표식이 있으면 연결 없음(표식이 ID보다 우선 — 동시 편집 병합에서 해제 의도가 이긴다)
 * → 명시 참조(활성 → 폐기 동결값) → 논리명 자동 연결(엄격 조합 + 등록 용어).
 * 확인된 사전에서 참조가 활성·폐기 어디에도 없으면 참조가 없는 것과 같다(저장값, 이어서 논리명 자동 연결 허용).
 * 확인되지 않은 사전에서 못 찾은 참조는 `unverified`다 — 유효할 수 있는 참조를 지우거나 풀지 않는다(I3).
 *
 * @param termId      저장된 용어 ID
 * @param logicalName 저장된 논리명
 * @param unlinked    사용자 연결 해제 표식
 * @param source      투영 입력
 * @param verified    투영 입력이 확인된 스냅샷인지
 * @returns 연결 해석 결과
 */
function resolveLink(
  termId: number | undefined,
  logicalName: string | undefined,
  unlinked: boolean | undefined,
  source: DictionaryProjectionSource,
  verified: boolean,
): LinkResolution {
  if (unlinked) {
    return { link: 'none' };
  }
  if (termId != null) {
    const term = source.findTermById(termId);
    if (term) return { link: 'explicit', derived: deriveFromTerm(term, source) };
    const retired = source.findRetiredTermById(termId);
    if (retired) return { link: 'retired', derived: deriveFromRetired(retired) };
    if (!verified) return { link: 'unverified' };
  }
  if (!logicalName?.trim()) {
    return { link: 'none' };
  }
  const resolution = source.resolveLogicalName(logicalName);
  if (resolution.isRegisteredTerm && resolution.term) {
    return { link: 'inferred', derived: deriveFromTerm(resolution.term, source) };
  }
  return { link: 'none' };
}

/**
 * 저장 컬럼 하나를 화면용 컬럼으로 투영한다 (순수 함수, 입력 불변).
 *
 * - 연결(명시·폐기·자동): 논리명·물리명·termId·domainId는 사전 값, type은 용어 도메인 타입(없으면 저장값).
 * - 미확인(unverified): 저장값 그대로, 잠금만 적용.
 * - 비연결: 저장값. 명시 도메인이 사전에 있으면 type만 도메인 타입. 단어 조합만 맞는 경우 물리명은 덮어쓰지 않는다.
 *
 * @param column  저장 컬럼
 * @param source  투영 입력
 * @param options 투영 옵션 (확인 여부)
 * @returns 화면용 컬럼
 */
export function projectColumn(
  column: Column,
  source: DictionaryProjectionSource,
  options: DictionaryProjectionOptions = {},
): ProjectedColumn {
  const { link, derived } = resolveLink(
    column.termId,
    column.logicalName,
    column.termUnlinked,
    source,
    options.verified ?? true,
  );
  if (link === 'unverified') {
    return brandProjected<ProjectedColumn>({ ...column, link, retired: false });
  }
  if (derived) {
    return brandProjected<ProjectedColumn>({
      ...column,
      logicalName: derived.logicalName,
      name: derived.name,
      termId: derived.termId,
      domainId: derived.domainId,
      type: derived.physicalType ?? column.type,
      link,
      retired: link === 'retired',
    });
  }
  const domain = column.domainId != null ? source.findDomainById(column.domainId) : undefined;
  // 확인되지 않은 사전에서는 저장 도메인 참조를 캐시 내용과 무관하게 그대로 둔다(지우지 않음, 잠금은 lock 규칙).
  const keepStoredDomain = options.verified === false && column.domainId != null;
  return brandProjected<ProjectedColumn>({
    ...column,
    termId: undefined,
    domainId: keepStoredDomain ? column.domainId : domain?.id,
    type: domain?.physicalType ?? column.type,
    link: 'none',
    retired: false,
  });
}

/**
 * 저장 테이블 데이터를 화면용으로 투영한다 (순수 함수, 입력 불변, 컬럼 순서 유지).
 *
 * @param data    저장 테이블 데이터
 * @param source  투영 입력
 * @param options 투영 옵션 (확인 여부)
 * @returns 화면용 테이블 데이터
 */
export function projectTableData(
  data: TableNodeData,
  source: DictionaryProjectionSource,
  options: DictionaryProjectionOptions = {},
): ProjectedTableData {
  const { link, derived } = resolveLink(
    data.tableTermId,
    data.logicalTableName,
    data.tableTermUnlinked,
    source,
    options.verified ?? true,
  );
  const columns = data.columns.map((column) => projectColumn(column, source, options));
  if (link === 'unverified') {
    return brandProjected<ProjectedTableData>({
      ...data,
      tableLink: link,
      tableRetired: false,
      columns,
    });
  }
  if (derived) {
    return brandProjected<ProjectedTableData>({
      ...data,
      label: derived.name,
      logicalTableName: derived.logicalName,
      tableTermId: derived.termId,
      tableLink: link,
      tableRetired: link === 'retired',
      columns,
    });
  }
  return brandProjected<ProjectedTableData>({
    ...data,
    tableTermId: undefined,
    tableLink: 'none',
    tableRetired: false,
    columns,
  });
}

/** 스냅샷이 없을 때의 빈 투영 입력 */
const EMPTY_SOURCE = createDictionaryProjectionSource({
  terms: [],
  domains: [],
  words: [],
  retiredTerms: [],
});

/**
 * 첫 사전 스냅샷을 받기 전의 화면용 테이블을 만든다 (순수 함수, 입력 불변).
 *
 * 빈 사전을 확인되지 않은 입력으로 투영한 것과 같다: 값은 저장값 그대로 보이고, 저장된 명시 참조
 * (해제 표식 없음)는 `unverified`로 잠긴다(P1-1). 자동 연결·폐기 판정은 하지 않는다.
 *
 * @param data 저장 테이블 데이터
 * @returns 화면용 테이블 데이터 (대기 상태)
 */
export function projectTableDataPending(data: TableNodeData): ProjectedTableData {
  return projectTableData(data, EMPTY_SOURCE, { verified: false });
}

/**
 * 산출물(DDL·DSL·정의서 요청 JSON)용으로 노드를 투영한다 (순수 함수, 입력 불변).
 *
 * 화면 전용 필드(link·retired·브랜드)를 빼고 사전 투영값만 담은 일반 노드를 돌려준다.
 * 결과는 출력 전용이다 — 문서 쓰기 경로에 넘기지 않는다(쓰기·동기화 계층은 이 모듈을 import할 수 없다).
 *
 * @param nodes   저장 노드
 * @param project 테이블 투영 함수 (스냅샷 준비 여부 반영)
 * @returns 사전 투영값을 담은 출력용 노드
 */
export function projectNodesForOutput<TNode extends { data: TableNodeData }>(
  nodes: readonly TNode[],
  project: (data: TableNodeData) => ProjectedTableData,
): TNode[] {
  return nodes.map((node) => {
    const view = project(node.data);
    const columns = view.columns.map(
      (column): Column =>
        withoutUndefined({
          id: column.id,
          name: column.name,
          type: column.type,
          pk: column.pk,
          fk: column.fk,
          autoIncrement: column.autoIncrement,
          nullable: column.nullable,
          logicalName: column.logicalName,
          termId: column.termId,
          domainId: column.domainId,
          ...(column.termUnlinked ? { termUnlinked: true } : {}),
        }),
    );
    const data: TableNodeData = withoutUndefined({
      label: view.label,
      logicalTableName: view.logicalTableName,
      tableTermId: view.tableTermId,
      ...(view.tableTermUnlinked ? { tableTermUnlinked: true } : {}),
      headerColor: view.headerColor,
      handleLayout: view.handleLayout,
      columns,
    });
    return { ...node, data };
  });
}

/**
 * 값이 undefined인 선택 필드를 뺀다 (저장값과 같은 모양 — 엄격 비교·직렬화에서 "없음"과 같게).
 *
 * @param value 객체
 * @returns undefined 필드를 뺀 같은 타입의 객체
 */
function withoutUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as T;
}

/**
 * 읽기 전용 컬럼에 표시할 사전 연결 배지를 결정한다. 캔버스와 미리보기가 같은 규칙을 사용한다.
 *
 * @param column 저장 또는 투영 컬럼
 * @returns 자동 연결 또는 폐기 배지 종류
 */
export function getColumnDictionaryLinkBadge(
  column: ReadableColumn,
): 'retired' | 'inferred' | undefined {
  if (!('link' in column)) return undefined;
  if (column.link === 'retired' || column.link === 'inferred') return column.link;
  return undefined;
}
