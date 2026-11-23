import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QueryClient, QueryObserver } from '@tanstack/query-core';
import {
  createDictionarySnapshotQueryFn,
  dictionarySnapshotRevision,
  resolveDictionarySnapshotState,
} from '../../src/lib/dictionary-snapshot-query.js';
import type {
  Domain,
  Term,
  DictionarySnapshot,
  DictionarySnapshotFetchResult,
  DictionarySnapshotState,
} from '../../src/types/dictionary.js';

/**
 * 테스트용 스냅샷을 만든다.
 *
 * @param version 세트 버전
 * @param termPhysicalName 용어 물리명
 * @returns 스냅샷
 */
function snapshot(version: number, termPhysicalName = 'reg_dt'): DictionarySnapshot {
  return {
    setId: 7,
    version,
    projectionSchema: 1,
    terms: [
      {
        id: 20,
        logicalName: '등록 일시',
        physicalName: termPhysicalName,
        description: null,
        teamId: 1,
        dictionarySetId: 7,
        domainId: null,
        domainLogicalName: null,
        createdAt: '',
        updatedAt: '',
      },
    ],
    domains: [],
    words: [],
    retiredTerms: [],
  };
}

/**
 * 응답 큐를 차례로 돌려주는 가짜 조회 함수와 호출 기록을 만든다.
 *
 * @param responses 차례로 돌려줄 결과 (Error면 거절)
 * @returns 조회 함수와 받은 ETag 기록
 */
function scriptedFetcher(responses: Array<DictionarySnapshotFetchResult | Error>) {
  const etags: Array<string | null | undefined> = [];
  const fetcher = async (etag: string | null | undefined) => {
    etags.push(etag);
    const next = responses.shift();
    if (!next) throw new Error('no scripted response');
    if (next instanceof Error) throw next;
    return next;
  };
  return { fetcher, etags };
}

/**
 * QueryObserver로 스냅샷 쿼리를 구독하고 수동 재조회 함수를 돌려준다.
 *
 * @param fetcher 조회 함수
 * @returns 현재 결과 읽기·재조회·정리 함수
 */
function observe(
  fetcher: (etag: string | null | undefined) => Promise<DictionarySnapshotFetchResult>,
) {
  const client = new QueryClient();
  const queryKey = ['dictionary-snapshot-probe'];
  const observer = new QueryObserver<DictionarySnapshotState>(client, {
    queryKey,
    queryFn: createDictionarySnapshotQueryFn(fetcher, () =>
      client.getQueryData<DictionarySnapshotState>(queryKey),
    ),
    retry: false,
  });
  const unsubscribe = observer.subscribe(() => {});
  return {
    current: () => observer.getCurrentResult(),
    refetch: () => observer.refetch(),
    settle: () => new Promise((resolve) => setTimeout(resolve, 10)),
    dispose: () => {
      unsubscribe();
      client.clear();
    },
  };
}

test('C1: 304이면 이전 스냅샷 객체를 그대로 유지하고 이전 ETag로 조건부 조회한다', async () => {
  const { fetcher, etags } = scriptedFetcher([
    { notModified: false, etag: 'W/"7:3:1"', snapshot: snapshot(3) },
    { notModified: true },
  ]);
  const probe = observe(fetcher);
  await probe.settle();
  const first = probe.current().data;
  assert.equal(first?.snapshot.version, 3);

  await probe.refetch();
  const second = probe.current().data;
  probe.dispose();

  assert.equal(second, first, '304 후 캐시 값의 참조가 같아야 하위 useMemo가 다시 돌지 않는다');
  assert.deepEqual(etags, [undefined, 'W/"7:3:1"']);
});

test('C1: 조회 실패는 이전 스냅샷을 유지한다 (삭제로 해석하지 않는다)', async () => {
  const { fetcher } = scriptedFetcher([
    { notModified: false, etag: 'W/"7:3:1"', snapshot: snapshot(3) },
    new Error('network down'),
  ]);
  const probe = observe(fetcher);
  await probe.settle();
  const first = probe.current().data;

  await probe.refetch();
  const result = probe.current();
  probe.dispose();

  assert.equal(result.status, 'error');
  assert.equal(result.data, first);
  assert.equal(result.data?.snapshot.terms.length, 1);
});

test('C1: 목록이 빠진 응답은 부분 결과로 보고 거절한다 (이전 스냅샷 유지)', async () => {
  const partial = { ...snapshot(4), words: undefined } as unknown as DictionarySnapshot;
  const { fetcher } = scriptedFetcher([
    { notModified: false, etag: 'W/"7:3:1"', snapshot: snapshot(3) },
    { notModified: false, etag: 'W/"7:4:1"', snapshot: partial },
  ]);
  const probe = observe(fetcher);
  await probe.settle();
  const first = probe.current().data;

  await probe.refetch();
  const result = probe.current();
  probe.dispose();

  assert.equal(result.status, 'error');
  assert.equal(result.data, first);
});

test('C1: 같은 세트의 낮은 버전 응답은 무시하고 이전 스냅샷을 유지한다', async () => {
  const { fetcher } = scriptedFetcher([
    { notModified: false, etag: 'W/"7:5:1"', snapshot: snapshot(5, 'reg_dt_v5') },
    { notModified: false, etag: 'W/"7:4:1"', snapshot: snapshot(4, 'reg_dt_v4') },
  ]);
  const probe = observe(fetcher);
  await probe.settle();
  const first = probe.current().data;

  await probe.refetch();
  const second = probe.current().data;
  probe.dispose();

  assert.equal(second, first);
  assert.equal(second?.snapshot.terms[0].physicalName, 'reg_dt_v5');
});

test('C1: 새 버전이면 새 스냅샷과 ETag로 교체한다', async () => {
  const { fetcher, etags } = scriptedFetcher([
    { notModified: false, etag: 'W/"7:3:1"', snapshot: snapshot(3) },
    { notModified: false, etag: 'W/"7:4:1"', snapshot: snapshot(4, 'reg_dt_v4') },
    { notModified: true },
  ]);
  const probe = observe(fetcher);
  await probe.settle();
  await probe.refetch();
  const updated = probe.current().data;
  await probe.refetch();
  probe.dispose();

  assert.equal(updated?.snapshot.version, 4);
  assert.equal(updated?.snapshot.terms[0].physicalName, 'reg_dt_v4');
  assert.deepEqual(etags, [undefined, 'W/"7:3:1"', 'W/"7:4:1"']);
});

test('C1: 이전 값 없이 304를 받으면 오류로 처리한다', async () => {
  const { fetcher } = scriptedFetcher([{ notModified: true }]);
  const probe = observe(fetcher);
  await probe.settle();
  const result = probe.current();
  probe.dispose();

  assert.equal(result.status, 'error');
  assert.equal(result.data, undefined);
});

test('C1: revision은 서버 세트 버전에서만 정해진다 (조회 시각과 무관)', () => {
  const state: DictionarySnapshotState = { snapshot: snapshot(12), etag: null };
  assert.equal(dictionarySnapshotRevision(state), '7:12');
  assert.equal(dictionarySnapshotRevision({ snapshot: snapshot(12), etag: 'x' }), '7:12');
  assert.equal(dictionarySnapshotRevision(undefined), '');
});

test('F: 다른 세트의 200 응답, 지원하지 않는 projectionSchema, 형태가 깨진 원소는 거절한다', () => {
  const ok: DictionarySnapshotFetchResult = {
    notModified: false,
    etag: null,
    snapshot: snapshot(3),
  };
  assert.equal(resolveDictionarySnapshotState(undefined, ok, 7).snapshot.version, 3);
  assert.throws(() => resolveDictionarySnapshotState(undefined, ok, 8), /setId/);
  assert.throws(
    () =>
      resolveDictionarySnapshotState(undefined, {
        ...ok,
        snapshot: { ...snapshot(3), projectionSchema: 2 },
      }),
    /projectionSchema/,
  );
  const brokenTerm = { ...snapshot(3).terms[0], physicalName: undefined } as unknown as Term;
  assert.throws(
    () =>
      resolveDictionarySnapshotState(undefined, {
        ...ok,
        snapshot: { ...snapshot(3), terms: [brokenTerm] },
      }),
    /incomplete/,
  );
  assert.throws(
    () =>
      resolveDictionarySnapshotState(undefined, {
        ...ok,
        snapshot: { ...snapshot(3), domains: [{ id: 'x' } as unknown as Domain] },
      }),
    /incomplete/,
  );
});
