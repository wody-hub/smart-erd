import type { QueryClient } from '@tanstack/react-query';
import { queryKeys } from '../constants/query-keys.js';

/** 사전 항목 종류 (탭·목록 쿼리 키 이름) */
export type DictionaryEntryKind = 'terms' | 'domains' | 'words';

/**
 * 사전 항목 저장 후 무효화할 쿼리를 한곳에서 정한다.
 *
 * ERD 투영은 세트 스냅샷 키 하나만 읽으므로 그 키만 무효화하면 된다(C1).
 * 사전 탭·폼이 쓰는 해당 종류의 목록·페이지 키도 함께 무효화한다.
 *
 * @param queryClient React Query 클라이언트
 * @param teamId      팀 ID
 * @param setId       사전 세트 ID
 * @param kind        저장한 항목 종류
 * @returns 모든 무효화가 끝나면 resolve
 */
export async function invalidateDictionaryEntryQueries(
  queryClient: QueryClient,
  teamId: string,
  setId: string,
  kind: DictionaryEntryKind,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.dictionary[kind](teamId, setId) }),
    queryClient.invalidateQueries({ queryKey: queryKeys.dictionary.snapshot(teamId, setId) }),
  ]);
}

/**
 * 대량 업로드 모드를 사전 항목 종류로 바꾼다.
 *
 * @param mode 대량 업로드 모드
 * @returns 사전 항목 종류
 */
export function dictionaryEntryKindOfBulkMode(
  mode: 'domain' | 'term' | 'word',
): DictionaryEntryKind {
  if (mode === 'domain') return 'domains';
  return mode === 'term' ? 'terms' : 'words';
}
