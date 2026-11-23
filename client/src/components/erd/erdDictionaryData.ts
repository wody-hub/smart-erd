import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchDictionarySnapshot } from '@/api/dictionarySnapshotApi';
import { queryKeys } from '@/constants/query-keys';
import { DICTIONARY_SNAPSHOT_POLICY } from '@/constants/dictionary-snapshot';
import {
  createDictionarySnapshotQueryFn,
  dictionarySnapshotRevision,
  isSnapshotVerifiedForWrites,
} from '@/lib/dictionary-snapshot-query';
import { buildWordMatchIndex, type WordMatchIndex } from '@/lib/word-composition';
import {
  resolveLogicalName as resolveLogicalNameFromDictionary,
  type LogicalNameResolution,
} from '@/lib/logical-name-resolution';
import { DEFAULT_COLUMN_TYPE } from '@/lib/diagram-dictionary-reconciliation';
import { indexByLogicalName } from '@/lib/dictionary-projection';
import type { DictionarySnapshotState, Domain, RetiredTerm, Term, Word } from '@/types/dictionary';
import type { Column } from '@/types/erd';

/**
 * 도메인 연결이 해제될 때, 이전 도메인의 물리 타입이 그대로 남아 있으면
 * 기본 타입으로 롤백한다.
 *
 * @param column         현재 컬럼 (undefined 허용)
 * @param findDomainById 도메인 ID로 도메인을 조회하는 함수
 * @returns 롤백할 타입 값. 롤백이 불필요하면 undefined
 */
export function revertDomainTypeIfNeeded(
  column: Column | undefined,
  findDomainById: (id: number) => { physicalType: string } | undefined,
): string | undefined {
  if (column?.domainId == null) {
    return undefined;
  }
  const previousDomain = findDomainById(column.domainId);
  if (previousDomain && column.type === previousDomain.physicalType) {
    return DEFAULT_COLUMN_TYPE;
  }
  return undefined;
}

export function buildColumnUpdatesFromTerm(
  term: { logicalName: string; physicalName: string; id: number; domainId?: number | null },
  findDomain: (id: number) => { physicalType: string } | undefined,
): Partial<Column> {
  const updates: Partial<Column> = {
    logicalName: term.logicalName,
    name: term.physicalName,
    termId: term.id,
    domainId: term.domainId ?? undefined,
  };
  if (term.domainId) {
    const domain = findDomain(term.domainId);
    if (domain) {
      updates.type = domain.physicalType;
    }
  }
  return updates;
}

export interface TermWithType extends Term {
  /** 연결 도메인의 물리 타입 */
  physicalType?: string;
}

/**
 * 사전 파생 뷰(맵·검색·해석 함수 묶음).
 *
 * `useErdDictionaryData`의 반환 중 terms/domains/words·ready 상태를 제외한 순수 파생 부분.
 */
export interface ErdDictionaryView {
  /** 도메인 id → 도메인 */
  domainMap: Map<number, Domain>;
  /** 용어 id → 용어 */
  termMap: Map<number, Term>;
  /** 용어 논리명 → 용어 */
  termByNameMap: Map<string, Term>;
  /** 도메인 논리명 → 도메인 */
  domainByNameMap: Map<string, Domain>;
  /** 단어 id → 단어 */
  wordMap: Map<number, Word>;
  /** 폐기 용어 id → 삭제 직전 동결값 */
  retiredTermMap: Map<number, RetiredTerm>;
  /** 단어 매칭 인덱스 */
  wordMatchIndex: WordMatchIndex;
  /** 용어 검색 (상위 10개) */
  searchTerms: (query: string) => Term[];
  /** 용어 id 조회 */
  findTermById: (termId: number) => Term | undefined;
  /** 도메인 id 조회 */
  findDomainById: (domainId: number) => Domain | undefined;
  /** 단어 id 조회 */
  findWordById: (wordId: number) => Word | undefined;
  /** 폐기 용어 id 조회 (활성 용어에 없을 때 동결값) */
  findRetiredTermById: (termId: number) => RetiredTerm | undefined;
  /** 용어에 연결 도메인의 물리 타입 첨부 */
  getTermWithType: (term: Term) => TermWithType;
  /** 논리명 해석 */
  resolveLogicalName: (query: string) => LogicalNameResolution;
}

/**
 * 용어/도메인/단어 배열에서 ERD 소비용 파생 뷰를 만든다 (순수 함수).
 *
 * 서버 훅과 로컬 Provider가 공유한다. `resolveLogicalName`의 해석 캐시는
 * 이 호출 단위로 유지된다 (호출자는 데이터 변경 시에만 다시 호출한다).
 *
 * @param terms        용어 목록
 * @param domains      도메인 목록
 * @param words        단어 목록
 * @param retiredTerms 폐기 용어 동결값 목록 (로컬 사전은 없음)
 * @returns 파생 뷰
 */
export function buildErdDictionaryView(
  terms: Term[],
  domains: Domain[],
  words: Word[],
  retiredTerms: readonly RetiredTerm[] = [],
): ErdDictionaryView {
  const domainMap = new Map<number, Domain>();
  for (const domain of domains) {
    domainMap.set(domain.id, domain);
  }
  const termMap = new Map<number, Term>();
  for (const term of terms) {
    termMap.set(term.id, term);
  }
  // 같은 논리명이 둘 이상이면 ID가 가장 작은 항목 (목록 순서와 무관 — 투영 결정성)
  const termByNameMap = indexByLogicalName(terms);
  const domainByNameMap = indexByLogicalName(domains);
  const wordMap = new Map<number, Word>();
  for (const word of words) {
    wordMap.set(word.id, word);
  }
  const retiredTermMap = new Map<number, RetiredTerm>();
  for (const retired of retiredTerms) {
    retiredTermMap.set(retired.id, retired);
  }
  const wordMatchIndex = buildWordMatchIndex(words);

  /** 용어 검색 (상위 10개). @param query 검색어 @returns 매칭 용어 */
  const searchTerms = (query: string): Term[] => {
    if (!query.trim()) {
      return [];
    }
    const lower = query.toLowerCase();
    return terms
      .filter(
        (term) =>
          term.logicalName.toLowerCase().includes(lower) ||
          term.physicalName.toLowerCase().includes(lower),
      )
      .slice(0, 10);
  };

  /** 용어 id 조회. @param termId 용어 ID @returns 용어 또는 undefined */
  const findTermById = (termId: number): Term | undefined => termMap.get(termId);

  /** 도메인 id 조회. @param domainId 도메인 ID @returns 도메인 또는 undefined */
  const findDomainById = (domainId: number): Domain | undefined => domainMap.get(domainId);

  /** 단어 id 조회. @param wordId 단어 ID @returns 단어 또는 undefined */
  const findWordById = (wordId: number): Word | undefined => wordMap.get(wordId);

  /** 폐기 용어 id 조회. @param termId 용어 ID @returns 동결값 또는 undefined */
  const findRetiredTermById = (termId: number): RetiredTerm | undefined =>
    retiredTermMap.get(termId);

  /** 용어에 연결 도메인의 물리 타입 첨부. @param term 용어 @returns 타입 포함 용어 */
  const getTermWithType = (term: Term): TermWithType => {
    const domain = term.domainId ? domainMap.get(term.domainId) : undefined;
    return { ...term, physicalType: domain?.physicalType };
  };

  const resolutionCache = new Map<string, LogicalNameResolution>();
  /** 논리명 해석 (호출 단위 캐시). @param query 논리명 @returns 해석 결과 */
  const resolveLogicalName = (query: string): LogicalNameResolution => {
    const cached = resolutionCache.get(query);
    if (cached) {
      return cached;
    }
    const resolved = resolveLogicalNameFromDictionary(query, {
      termByName: termByNameMap,
      domainById: domainMap,
      wordMatchIndex,
    });
    resolutionCache.set(query, resolved);
    return resolved;
  };

  return {
    domainMap,
    termMap,
    termByNameMap,
    domainByNameMap,
    wordMap,
    retiredTermMap,
    wordMatchIndex,
    searchTerms,
    findTermById,
    findDomainById,
    findWordById,
    findRetiredTermById,
    getTermWithType,
    resolveLogicalName,
  };
}

/** 데이터가 없을 때 쓰는 안정된 빈 용어 배열 (렌더마다 새 배열을 만들면 하위 useMemo 의존성이 매번 바뀐다) */
const EMPTY_TERMS: Term[] = [];
/** 데이터가 없을 때 쓰는 안정된 빈 도메인 배열 */
const EMPTY_DOMAINS: Domain[] = [];
/** 데이터가 없을 때 쓰는 안정된 빈 단어 배열 */
const EMPTY_WORDS: Word[] = [];
/** 데이터가 없을 때 쓰는 안정된 빈 폐기 용어 배열 */
const EMPTY_RETIRED_TERMS: RetiredTerm[] = [];

/**
 * ERD 전용 사전 조회 훅.
 *
 * 세트 복합 스냅샷 하나를 조회한다(C1). 문서가 열려 있는 동안 `If-None-Match`로 조건부 폴링하고
 * 창 포커스 때 다시 조회한다. 조회 실패·부분 응답은 이전 스냅샷을 유지하므로 "사전에서 삭제됨"으로
 * 해석되는 빈 목록이 생기지 않는다. revision은 서버 세트 버전이다.
 *
 * 폴링·백그라운드 조회 상태는 파생 불리언으로만 반환한다(값이 같으면 컨텍스트가 바뀌지 않아
 * 4초마다 모든 TableNode가 다시 그려지지 않는다).
 *
 * @param teamId 팀 ID
 * @param setId  사전 세트 ID
 * @returns 스냅샷 목록·준비 상태·revision·파생 뷰
 */
export function useErdDictionaryData(teamId: string | undefined, setId: string | undefined) {
  const queryClient = useQueryClient();
  /** 이 화면이 사전을 쓰기 시작한 시각 (이전 세션 캐시와 이번 세션 확인값을 가른다) */
  const [observedSince] = useState(() => Date.now());
  const enabled = !!teamId && !!setId;
  const snapshotKey = queryKeys.dictionary.snapshot(teamId!, setId!);
  const snapshotQuery = useQuery({
    queryKey: snapshotKey,
    queryFn: createDictionarySnapshotQueryFn(
      (etag) => fetchDictionarySnapshot(teamId!, setId!, etag),
      () => queryClient.getQueryData<DictionarySnapshotState>(snapshotKey),
      Number(setId),
    ),
    enabled,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    refetchInterval: DICTIONARY_SNAPSHOT_POLICY.POLL_INTERVAL_MS,
  });
  const state = snapshotQuery.data;
  const terms = state?.snapshot.terms ?? EMPTY_TERMS;
  const domains = state?.snapshot.domains ?? EMPTY_DOMAINS;
  const words = state?.snapshot.words ?? EMPTY_WORDS;
  const retiredTerms = state?.snapshot.retiredTerms ?? EMPTY_RETIRED_TERMS;
  /** 표시용 준비: 캐시를 포함해 스냅샷이 하나라도 있으면 true */
  const isDictionaryReady = enabled && state !== undefined;
  /**
   * 쓰기용 확인: 이번 세션에서 서버가 확인한 스냅샷이고 마지막 조회가 성공했을 때만 true.
   * DSL 적용처럼 "목록에 없음"을 결과로 쓰는 경로는 이 값이 true일 때만 적용한다(P1-1).
   */
  const isDictionaryComplete =
    enabled &&
    isSnapshotVerifiedForWrites(
      {
        data: state,
        status: snapshotQuery.status,
        dataUpdatedAt: snapshotQuery.dataUpdatedAt,
      },
      observedSince,
    );
  /** 확인 전 조회 진행 중 (확인 뒤 백그라운드 폴링은 포함하지 않는다) */
  const isDictionaryFetching =
    enabled && !isDictionaryComplete && snapshotQuery.fetchStatus === 'fetching';
  const dictionaryRevision = dictionarySnapshotRevision(state);

  const view = useMemo(
    () => buildErdDictionaryView(terms, domains, words, retiredTerms),
    [terms, domains, words, retiredTerms],
  );

  return useMemo(
    () => ({
      terms,
      domains,
      words,
      retiredTerms,
      isDictionaryReady,
      isDictionaryComplete,
      isDictionaryFetching,
      dictionaryRevision,
      ...view,
    }),
    [
      terms,
      domains,
      words,
      retiredTerms,
      isDictionaryReady,
      isDictionaryComplete,
      isDictionaryFetching,
      dictionaryRevision,
      view,
    ],
  );
}
