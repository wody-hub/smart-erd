import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { onlineManager, QueryClient, QueryObserver } from '@tanstack/query-core';
import { isSnapshotVerifiedForWrites } from '../../src/lib/dictionary-snapshot-query.js';

/**
 * src 아래 TS/TSX 파일을 모은다.
 *
 * @param dir 시작 디렉터리
 * @returns 파일 경로 목록
 */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry) ? [full] : [];
  });
}

test('P5: 앱 어디에서도 사전 재조정 계획을 만들거나 문서에 쓰지 않는다', () => {
  const offenders = sourceFiles('src').filter((file) => {
    if (file.endsWith(path.join('lib', 'diagram-dictionary-reconciliation.ts'))) return false;
    const source = readFileSync(file, 'utf8');
    return (
      source.includes('buildDiagramDictionaryReconciliationPlan') ||
      source.includes('useDiagramDictionaryReconciliation') ||
      /\.reconcileDictionary\(/.test(source)
    );
  });
  assert.deepEqual(offenders, []);
});

test('P1-1: 이전 세션 캐시만 있고 재조회가 일시 중단(paused)·실패면 쓰기 경로에 쓸 수 없다', async () => {
  const client = new QueryClient();
  client.mount();
  const key = ['snapshot-probe'];
  client.setQueryData(key, { cached: true }, { updatedAt: 1_000 });
  const observedSince = 2_000;
  onlineManager.setOnline(false);
  let resolveFetch: (value: unknown) => void = () => {};
  const observer = new QueryObserver(client, {
    queryKey: key,
    queryFn: () => new Promise((resolve) => (resolveFetch = resolve)),
    retry: false,
    staleTime: 0,
  });
  const unsubscribe = observer.subscribe(() => {});
  try {
    await new Promise((resolve) => setTimeout(resolve, 10));
    const paused = observer.getCurrentResult();
    assert.equal(paused.fetchStatus, 'paused');
    assert.equal(paused.data !== undefined, true, 'cache is shown');
    assert.equal(isSnapshotVerifiedForWrites(paused, observedSince), false);

    onlineManager.setOnline(true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    resolveFetch({ fresh: true });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(isSnapshotVerifiedForWrites(observer.getCurrentResult(), observedSince), true);
  } finally {
    unsubscribe();
    onlineManager.setOnline(true);
    client.unmount();
    client.clear();
  }
});

test('P1-1: 이번 세션에서 받은 스냅샷이라도 마지막 조회가 실패면 쓰기 경로를 막는다', () => {
  assert.equal(
    isSnapshotVerifiedForWrites({ data: {}, status: 'error', dataUpdatedAt: 5_000 }, 2_000),
    false,
  );
  assert.equal(
    isSnapshotVerifiedForWrites({ data: undefined, status: 'pending', dataUpdatedAt: 0 }, 2_000),
    false,
  );
  assert.equal(
    isSnapshotVerifiedForWrites({ data: {}, status: 'success', dataUpdatedAt: 5_000 }, 2_000),
    true,
  );
});
