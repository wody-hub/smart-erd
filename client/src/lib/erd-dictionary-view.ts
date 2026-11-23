import type { Domain, RetiredTerm, Term, Word } from '../types/dictionary.js';
import { buildWordMatchIndex, type WordMatchIndex } from './word-composition.js';
import {
  resolveLogicalName as resolveLogicalNameFromDictionary,
  type LogicalNameResolution,
} from './logical-name-resolution.js';
import { indexByLogicalName } from './dictionary-projection.js';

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
