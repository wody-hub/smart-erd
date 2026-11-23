import type {
  DictionarySnapshot,
  DictionarySnapshotFetchResult,
  DictionarySnapshotState,
} from '../types/dictionary.js';

/** 이 클라이언트가 이해하는 투영 스키마 버전 */
export const SUPPORTED_PROJECTION_SCHEMA = 1;

/**
 * 값이 객체이고 지정 필드가 지정 타입인지 확인한다.
 *
 * @param value  대상
 * @param fields 필드 이름 → typeof 결과
 * @returns 모두 맞으면 true
 */
function hasFields(value: unknown, fields: Record<string, 'number' | 'string'>): boolean {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return Object.entries(fields).every(([key, type]) => typeof record[key] === type);
}

/**
 * 목록이 배열이고 모든 원소가 필수 필드를 가지는지 확인한다.
 *
 * @param list   대상 목록
 * @param fields 원소 필수 필드
 * @returns 모두 맞으면 true
 */
function isListOf(list: unknown, fields: Record<string, 'number' | 'string'>): boolean {
  return Array.isArray(list) && list.every((item) => hasFields(item, fields));
}

/** 투영에 쓰는 이름 항목의 필수 필드 */
const NAMED_ENTRY_FIELDS = { id: 'number', logicalName: 'string', physicalName: 'string' } as const;

/**
 * 응답 본문이 완전한 스냅샷 모양인지 확인한다 (부분 결과 거절).
 *
 * @param snapshot 응답 본문
 * @returns 버전과 네 목록, 원소의 필수 필드가 모두 있으면 true
 */
function isCompleteSnapshot(snapshot: DictionarySnapshot | null | undefined): boolean {
  return (
    !!snapshot &&
    typeof snapshot.setId === 'number' &&
    typeof snapshot.version === 'number' &&
    isListOf(snapshot.terms, NAMED_ENTRY_FIELDS) &&
    isListOf(snapshot.domains, { id: 'number', logicalName: 'string', physicalType: 'string' }) &&
    isListOf(snapshot.words, NAMED_ENTRY_FIELDS) &&
    isListOf(snapshot.retiredTerms, NAMED_ENTRY_FIELDS)
  );
}

/**
 * 조건부 조회 결과를 이전 캐시 값에 적용한다 (순수 함수).
 *
 * - 304: 이전 값을 같은 참조로 돌려준다(하위 메모가 다시 돌지 않는다).
 * - 목록이 빠진 응답: 오류로 실패한다. 호출자(react-query)는 이전 값을 유지한다.
 * - 같은 세트의 더 낮은 버전: 늦게 도착한 응답이므로 이전 값을 유지한다.
 * - 요청한 세트가 아닌 응답, 모르는 투영 스키마: 오류로 실패한다.
 *
 * 어떤 실패도 "사전에서 삭제됨"으로 해석될 빈 목록을 만들지 않는다.
 *
 * @param previous      이전 캐시 값 (없으면 undefined)
 * @param result        조건부 조회 결과
 * @param expectedSetId 요청한 세트 ID (주면 다른 세트 응답을 거절)
 * @returns 새 캐시 값
 */
export function resolveDictionarySnapshotState(
  previous: DictionarySnapshotState | undefined,
  result: DictionarySnapshotFetchResult,
  expectedSetId?: number,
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
  if (expectedSetId !== undefined && result.snapshot.setId !== expectedSetId) {
    throw new Error('[dictionary-snapshot] response setId does not match the request');
  }
  if (result.snapshot.projectionSchema !== SUPPORTED_PROJECTION_SCHEMA) {
    throw new Error('[dictionary-snapshot] unsupported projectionSchema');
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
 * @param expectedSetId 요청한 세트 ID (선택)
 * @returns react-query `queryFn`
 */
export function createDictionarySnapshotQueryFn(
  fetchSnapshot: (etag: string | null | undefined) => Promise<DictionarySnapshotFetchResult>,
  readPrevious: () => DictionarySnapshotState | undefined,
  expectedSetId?: number,
): () => Promise<DictionarySnapshotState> {
  return async () => {
    const previous = readPrevious();
    const result = await fetchSnapshot(previous?.etag ?? undefined);
    return resolveDictionarySnapshotState(readPrevious() ?? previous, result, expectedSetId);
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

/** 쓰기 허용 판정에 필요한 쿼리 상태 */
export interface SnapshotWriteGateState {
  /** 캐시 값 (없으면 undefined) */
  data: unknown;
  /** react-query 상태 */
  status: 'pending' | 'error' | 'success';
  /** 마지막으로 값을 받은 시각 (ms, 304 포함) */
  dataUpdatedAt: number;
}

/**
 * 스냅샷을 "목록에 없음"을 결과로 쓰는 경로(DSL 적용 등)에 써도 되는지 판정한다 (순수 함수).
 *
 * 표시는 캐시로 바로 하되, 쓰기는 이번 세션에서 서버가 확인한 스냅샷일 때만 허용한다.
 * 이전 세션 캐시만 있고 재조회가 일시 중단·진행 중·실패이면 false다.
 *
 * @param state         쿼리 상태
 * @param observedSince 이 화면이 사전을 쓰기 시작한 시각 (ms)
 * @returns 마지막 조회가 성공했고 그 시각 이후에 확인된 값이면 true
 */
export function isSnapshotVerifiedForWrites(
  state: SnapshotWriteGateState,
  observedSince: number,
): boolean {
  return (
    state.data !== undefined && state.status === 'success' && state.dataUpdatedAt >= observedSince
  );
}
