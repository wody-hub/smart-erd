import { BULK_FETCH_PAGE_SIZE } from '@/lib/fetch-all-pages';

/** 사전 조회 쿼리 하나의 완전성 판정에 필요한 최소 상태 */
export interface DictionaryQueryState {
  /** react-query 상태 (success일 때만 현재 data가 최신 완전 조회 결과) */
  status: 'pending' | 'error' | 'success';
  /** 조회 진행 상태 (idle만 확정. fetching은 진행 중, paused는 오프라인 등으로 일시 중단) */
  fetchStatus: 'fetching' | 'paused' | 'idle';
}

/**
 * 용어·도메인·단어 조회가 모두 성공했고 진행 중인 조회가 없는지 판정한다 (순수 함수).
 *
 * `isFetched`는 첫 조회가 실패해도 true가 되고, 재조회가 실패하면 이전 data를 유지한 채
 * status만 error가 된다. 캐시가 있는 재조회가 오프라인으로 paused이면 `isFetching`은
 * false지만 최신 조회가 끝난 것이 아니므로 `fetchStatus === 'idle'`을 요구한다.
 * 이런 상태의 사전을 "삭제됨"으로 해석하면 안 되므로 사전 재조정 같은 파괴적 적용은
 * 이 판정이 true일 때만 수행한다.
 *
 * @param enabled 조회 활성 여부 (teamId·setId 존재)
 * @param queries 판정 대상 쿼리 상태 목록 (비어 있으면 false)
 * @returns 모든 쿼리가 success이고 fetchStatus가 idle이면 true
 */
export function isDictionaryQuerySetComplete(
  enabled: boolean,
  queries: readonly DictionaryQueryState[],
): boolean {
  return (
    enabled &&
    queries.length > 0 &&
    queries.every((query) => query.status === 'success' && query.fetchStatus === 'idle')
  );
}

/**
 * 사전 목록들이 모두 전체 조회 한 페이지 안에서 끝났다고 확정할 수 있는지 판정한다 (순수 함수).
 *
 * 전체 조회는 오프셋 페이지를 순회하므로, 여러 페이지가 필요했다면 페이지 사이의 삭제·추가로
 * 살아 있는 항목이 빠질 수 있다. 여러 페이지 결과는 첫 페이지가 가득 차야(`BULK_FETCH_PAGE_SIZE`)
 * 생기므로 목록 길이가 페이지 크기 이상이면 여러 페이지였을 가능성을 배제할 수 없다.
 * 재조정처럼 "목록에 없음"을 삭제로 해석하는 소비자는 이때 불완전으로 취급한다.
 * (서버 목록 API의 페이지 상한이 `BULK_FETCH_PAGE_SIZE` 이상이라는 전제에 의존한다.)
 *
 * @param lists 판정 대상 목록 (용어·도메인·단어)
 * @returns 모든 목록 길이가 페이지 크기 미만이면 true
 */
export function isWithinSingleBulkPage(lists: readonly (readonly unknown[])[]): boolean {
  return lists.every((list) => list.length < BULK_FETCH_PAGE_SIZE);
}
