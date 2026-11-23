import axiosInstance from './axiosInstance';
import type { DictionarySnapshot, DictionarySnapshotFetchResult } from '@/types/dictionary';

/** 변경 없음 응답 상태 코드 */
const HTTP_NOT_MODIFIED = 304;

/**
 * 사전 세트 복합 스냅샷을 조건부로 조회한다.
 *
 * `etag`를 주면 `If-None-Match`로 보내고, 서버가 같은 버전이면 304(본문 없음)를 돌려준다.
 * 응답은 한 DB 시점의 전체 목록이며 부분 결과는 없다(상한 초과는 400 오류).
 *
 * @param teamId 팀 ID
 * @param setId  사전 세트 ID
 * @param etag   이전 응답의 ETag (없으면 전체 조회)
 * @returns 304이면 `notModified: true`, 아니면 새 스냅샷과 ETag
 */
export async function fetchDictionarySnapshot(
  teamId: string,
  setId: string,
  etag?: string | null,
): Promise<DictionarySnapshotFetchResult> {
  const res = await axiosInstance.get<DictionarySnapshot>(
    `/teams/${teamId}/dictionary-sets/${setId}/snapshot`,
    {
      headers: etag ? { 'If-None-Match': etag } : undefined,
      validateStatus: (status) => (status >= 200 && status < 300) || status === HTTP_NOT_MODIFIED,
    },
  );
  if (res.status === HTTP_NOT_MODIFIED) {
    return { notModified: true };
  }
  const header = res.headers['etag'];
  return {
    notModified: false,
    etag: typeof header === 'string' && header ? header : null,
    snapshot: res.data,
  };
}
