import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BULK_FETCH_MAX_PAGES, fetchAllPages } from '../../src/lib/fetch-all-pages.js';
import type { PagedResponse } from '../../src/types/dictionary.js';

/**
 * 테스트용 페이지 응답을 만든다.
 *
 * @param content 페이지 항목
 * @param index   페이지 번호 (0-base)
 * @param last    마지막 페이지 여부
 * @returns 페이지 응답
 */
function page(content: number[], index: number, last: boolean): PagedResponse<number> {
  return {
    content,
    page: index,
    size: content.length,
    totalElements: content.length,
    totalPages: 0,
    first: index === 0,
    last,
  };
}

test('마지막 페이지까지 모두 이어 붙여 반환한다', async () => {
  const requested: number[] = [];
  const result = await fetchAllPages(async (index) => {
    requested.push(index);
    return page([index * 2, index * 2 + 1], index, index === 2);
  }, 'items');
  assert.deepEqual(result, [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(requested, [0, 1, 2]);
});

test('페이지 상한을 넘으면 잘린 목록을 반환하지 않고 에러로 실패한다', async () => {
  let requests = 0;
  await assert.rejects(
    fetchAllPages(async (index) => {
      requests += 1;
      return page([index], index, false);
    }, 'items'),
    /items/,
  );
  assert.equal(requests, BULK_FETCH_MAX_PAGES);
});

test('상한 페이지가 마지막이면 정상 반환한다', async () => {
  const result = await fetchAllPages(
    async (index) => page([index], index, index === BULK_FETCH_MAX_PAGES - 1),
    'items',
  );
  assert.equal(result.length, BULK_FETCH_MAX_PAGES);
});

test('페이지 조회 실패는 그대로 전파한다', async () => {
  await assert.rejects(
    fetchAllPages(async () => {
      throw new Error('network');
    }, 'items'),
    /network/,
  );
});
