import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QueryClient } from '@tanstack/query-core';
import {
  dictionaryEntryKindOfBulkMode,
  invalidateDictionaryEntryQueries,
} from '../../src/lib/dictionary-query-invalidation.js';
import { queryKeys } from '../../src/constants/query-keys.js';

/**
 * 키별 캐시를 채운 QueryClient를 만든다.
 *
 * @returns 클라이언트
 */
function seededClient(): QueryClient {
  const client = new QueryClient();
  for (const key of [
    queryKeys.dictionary.snapshot('1', '7'),
    queryKeys.dictionary.terms('1', '7'),
    queryKeys.dictionary.termsPage('1', '7', 0, 20, ''),
    queryKeys.dictionary.domains('1', '7'),
    queryKeys.dictionary.words('1', '7'),
    queryKeys.dictionary.snapshot('1', '8'),
  ]) {
    client.setQueryData(key, { seeded: true });
  }
  return client;
}

/**
 * 무효화된 키 목록을 문자열로 돌려준다.
 *
 * @param client 클라이언트
 * @returns 무효화된 쿼리 키 문자열 (정렬)
 */
function invalidatedKeys(client: QueryClient): string[] {
  return client
    .getQueryCache()
    .getAll()
    .filter((query) => query.state.isInvalidated)
    .map((query) => JSON.stringify(query.queryKey))
    .sort();
}

for (const kind of ['terms', 'domains', 'words'] as const) {
  test(`C1: ${kind} 저장 후 ERD는 해당 세트 스냅샷 키 하나만 무효화된다 (+ 탭 목록)`, async () => {
    const client = seededClient();
    await invalidateDictionaryEntryQueries(client, '1', '7', kind);
    const keys = invalidatedKeys(client);
    client.clear();

    const expected = [JSON.stringify(queryKeys.dictionary.snapshot('1', '7'))];
    expected.push(JSON.stringify(queryKeys.dictionary[kind]('1', '7')));
    if (kind === 'terms') {
      expected.push(JSON.stringify(queryKeys.dictionary.termsPage('1', '7', 0, 20, '')));
    }
    assert.deepEqual(keys, expected.sort());
  });
}

test('F: 대량 업로드 모드는 같은 무효화 대상 종류로 이어진다', () => {
  assert.equal(dictionaryEntryKindOfBulkMode('domain'), 'domains');
  assert.equal(dictionaryEntryKindOfBulkMode('term'), 'terms');
  assert.equal(dictionaryEntryKindOfBulkMode('word'), 'words');
});
