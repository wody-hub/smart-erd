import assert from 'node:assert/strict';
import { test } from 'node:test';
import { onlineManager, QueryClient, QueryObserver } from '@tanstack/query-core';
import {
  isDictionaryQuerySetComplete,
  isWithinSingleBulkPage,
  type DictionaryQueryState,
} from '../../src/lib/dictionary-completeness.js';
import { BULK_FETCH_PAGE_SIZE } from '../../src/lib/fetch-all-pages.js';

/** 성공 후 대기 없는 쿼리 상태. */
const OK: DictionaryQueryState = { status: 'success', fetchStatus: 'idle' };

test('첫 조회 실패는 isFetched=true지만 완전한 사전이 아니다 (설치된 query-core 실측)', async () => {
  const client = new QueryClient();
  const observer = new QueryObserver(client, {
    queryKey: ['dictionary-completeness-probe'],
    queryFn: () => Promise.reject(new Error('boom')),
    retry: false,
  });
  const unsubscribe = observer.subscribe(() => {});
  await new Promise((resolve) => setTimeout(resolve, 20));
  const result = observer.getCurrentResult();
  unsubscribe();
  client.clear();

  // 기존 판정(isFetched && !isFetching)은 실패한 조회를 "준비됨"으로 본다.
  assert.equal(result.isFetched, true);
  assert.equal(result.isFetching, false);
  assert.equal(result.data, undefined);
  assert.equal(result.status, 'error');
  // 새 판정은 거부한다.
  assert.equal(
    isDictionaryQuerySetComplete(true, [
      OK,
      OK,
      { status: result.status, fetchStatus: result.fetchStatus },
    ]),
    false,
  );
});

test('세 조회가 모두 success이고 fetching이 아니면 완전하다', () => {
  assert.equal(isDictionaryQuerySetComplete(true, [OK, OK, OK]), true);
});

test('하나라도 error면 완전하지 않다 (재조회 실패로 이전 data가 남아 있어도 동일)', () => {
  for (let failed = 0; failed < 3; failed += 1) {
    const states = [OK, OK, OK].map((state, index) =>
      index === failed ? { status: 'error' as const, fetchStatus: 'idle' as const } : state,
    );
    assert.equal(isDictionaryQuerySetComplete(true, states), false, `failed=${failed}`);
  }
});

test('하나라도 pending이거나 fetching이면 완전하지 않다', () => {
  assert.equal(
    isDictionaryQuerySetComplete(true, [OK, { status: 'pending', fetchStatus: 'fetching' }, OK]),
    false,
  );
  assert.equal(
    isDictionaryQuerySetComplete(true, [OK, { status: 'pending', fetchStatus: 'idle' }, OK]),
    false,
  );
  assert.equal(
    isDictionaryQuerySetComplete(true, [OK, OK, { status: 'success', fetchStatus: 'fetching' }]),
    false,
  );
  assert.equal(
    isDictionaryQuerySetComplete(true, [OK, OK, { status: 'success', fetchStatus: 'paused' }]),
    false,
  );
});

test('캐시가 있는 재조회가 오프라인으로 paused이면 완전하지 않다 (설치된 query-core 실측)', async () => {
  const client = new QueryClient();
  client.setQueryData(['dictionary-completeness-paused'], ['cached']);
  onlineManager.setOnline(false);
  try {
    const observer = new QueryObserver(client, {
      queryKey: ['dictionary-completeness-paused'],
      queryFn: () => Promise.resolve(['fresh']),
      staleTime: 0,
      retry: false,
    });
    const unsubscribe = observer.subscribe(() => {});
    await new Promise((resolve) => setTimeout(resolve, 20));
    const result = observer.getCurrentResult();
    unsubscribe();

    // isFetching만 보면 "끝난 조회"처럼 보이지만 실제로는 일시 중단 상태다.
    assert.equal(result.status, 'success');
    assert.equal(result.isFetching, false);
    assert.equal(result.fetchStatus, 'paused');
    assert.equal(
      isDictionaryQuerySetComplete(true, [
        OK,
        OK,
        { status: result.status, fetchStatus: result.fetchStatus },
      ]),
      false,
    );
  } finally {
    onlineManager.setOnline(true);
    client.clear();
  }
});

test('조회가 비활성(teamId/setId 없음)이거나 쿼리가 없으면 완전하지 않다', () => {
  assert.equal(isDictionaryQuerySetComplete(false, [OK, OK, OK]), false);
  assert.equal(isDictionaryQuerySetComplete(true, []), false);
});

test('전체 조회가 한 페이지(상한 미만)로 끝난 목록만 재조정용으로 일관된다고 본다', () => {
  const below = new Array<number>(BULK_FETCH_PAGE_SIZE - 1).fill(0);
  const full = new Array<number>(BULK_FETCH_PAGE_SIZE).fill(0);
  const over = new Array<number>(BULK_FETCH_PAGE_SIZE + 1).fill(0);
  assert.equal(isWithinSingleBulkPage([[], below, [1, 2]]), true);
  // 여러 페이지 결과는 첫 페이지가 가득 차야 생기므로, 페이지 크기 이상이면 여러 페이지였을 수 있다.
  assert.equal(isWithinSingleBulkPage([[], full, []]), false);
  assert.equal(isWithinSingleBulkPage([over, [], []]), false);
});
