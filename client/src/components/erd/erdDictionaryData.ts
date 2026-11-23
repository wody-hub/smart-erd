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
import { DEFAULT_COLUMN_TYPE } from '@/lib/diagram-dictionary-reconciliation';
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

export {
  buildErdDictionaryView,
  type ErdDictionaryView,
  type TermWithType,
} from '@/lib/erd-dictionary-view';
import { buildErdDictionaryView } from '@/lib/erd-dictionary-view';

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
  /** 표시 중인 스냅샷의 세트 버전 (서버 산출물 요청에 같은 버전을 요구한다, I4) */
  const dictionaryVersion = state?.snapshot.version ?? null;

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
      dictionaryVersion,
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
      dictionaryVersion,
      view,
    ],
  );
}
