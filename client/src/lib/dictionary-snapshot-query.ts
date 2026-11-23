import type {
  DictionarySnapshot,
  DictionarySnapshotFetchResult,
  DictionarySnapshotState,
} from '../types/dictionary.js';

/**
 * 응답 본문이 완전한 스냅샷 모양인지 확인한다 (부분 결과 거절).
 *
 * @param snapshot 응답 본문
 * @returns 버전과 네 목록이 모두 있으면 true
 */
function isCompleteSnapshot(snapshot: DictionarySnapshot | null | undefined): boolean {
  return (
    !!snapshot &&
    typeof snapshot.setId === 'number' &&
    typeof snapshot.version === 'number' &&
    Array.isArray(snapshot.terms) &&
    Array.isArray(snapshot.domains) &&
    Array.isArray(snapshot.words) &&
    Array.isArray(snapshot.retiredTerms)
  );
}

/**
 * 조건부 조회 결과를 이전 캐시 값에 적용한다 (순수 함수).
 *
 * - 304: 이전 값을 같은 참조로 돌려준다(하위 메모가 다시 돌지 않는다).
 * - 목록이 빠진 응답: 오류로 실패한다. 호출자(react-query)는 이전 값을 유지한다.
 * - 같은 세트의 더 낮은 버전: 늦게 도착한 응답이므로 이전 값을 유지한다.
 *
 * 어떤 실패도 "사전에서 삭제됨"으로 해석될 빈 목록을 만들지 않는다.
 *
 * @param previous 이전 캐시 값 (없으면 undefined)
 * @param result   조건부 조회 결과
 * @returns 새 캐시 값
 */
export function resolveDictionarySnapshotState(
  previous: DictionarySnapshotState | undefined,
  result: DictionarySnapshotFetchResult,
): DictionarySnapshotState {
  if (result.notModified) {
    if (!previous) {
      throw new Error('[dictionary-snapshot] 304 without a cached snapshot');
    }
    return previous;
  }
  if (!isCompleteSnapshot(result.snapshot)) {
    throw new Error('[dictionary-snapshot] incomplete snapshot response');
  }
  if (
    previous &&
    previous.snapshot.setId === result.snapshot.setId &&
    result.snapshot.version < previous.snapshot.version
  ) {
    return previous;
  }
  return { snapshot: result.snapshot, etag: result.etag };
}

/**
 * 스냅샷 쿼리 함수를 만든다. 이전 캐시 값의 ETag로 조건부 조회한다.
 *
 * @param fetchSnapshot 조건부 조회 함수 (ETag를 받아 결과를 돌려준다)
 * @param readPrevious  현재 캐시 값을 읽는 함수
 * @returns react-query `queryFn`
 */
export function createDictionarySnapshotQueryFn(
  fetchSnapshot: (etag: string | null | undefined) => Promise<DictionarySnapshotFetchResult>,
  readPrevious: () => DictionarySnapshotState | undefined,
): () => Promise<DictionarySnapshotState> {
  return async () => {
    const previous = readPrevious();
    const result = await fetchSnapshot(previous?.etag ?? undefined);
    return resolveDictionarySnapshotState(readPrevious() ?? previous, result);
  };
}

/**
 * 스냅샷의 사전 revision 키. 서버 세트 버전에서만 정해진다(조회 시각과 무관).
 *
 * @param state 스냅샷 캐시 값 (없으면 빈 문자열)
 * @returns `"{setId}:{version}"`
 */
export function dictionarySnapshotRevision(state: DictionarySnapshotState | undefined): string {
  return state ? `${state.snapshot.setId}:${state.snapshot.version}` : '';
}
