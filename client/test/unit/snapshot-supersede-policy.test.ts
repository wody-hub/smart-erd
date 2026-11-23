/**
 * 서버 snapshot 축약 규칙 교차 검증 (QA r23, 리뷰 20): 서버는 클라이언트 전체 상태가 struct·삭제를 모두 덮는 프레임만
 * 제거한다(픽스처 `expectedKept`). 서버(Java)에는 Yjs 엔진이 없으므로, 같은 픽스처를 실제 Yjs로 재오픈해
 * "보존 프레임 + 전체 상태 (+ 이후 update)"가 "모든 프레임 + 전체 상태 (+ 이후 update)"와 같은 문서(state vector·
 * 삭제 집합·내용 동일, 미해결 struct 없음)임을 확인한다. 픽스처: client/scripts/generate-yjs-update-fixtures.mjs
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as Y from 'yjs';

/** 축약 시나리오 */
interface Scenario {
  /** 이름 */
  name: string;
  /** 영속 프레임 (base64) */
  frames: string[];
  /** 클라이언트 전체 상태 (base64) */
  fullState: string;
  /** 서버가 보존해야 하는 프레임 인덱스 */
  expectedKept: number[];
  /** 서버가 전체 상태를 뒤에 붙이는지 (보존 프레임에 같은 바이트가 있으면 false) */
  appendsFullState?: boolean;
  /** 저장 뒤 도착하는 update (base64) */
  later: string[];
  /** 비교할 루트 Map 이름 */
  roots: string[];
}

/** 픽스처 파일 */
interface Fixture {
  /** 시나리오 */
  scenarios: Scenario[];
  /** 반복 저장 수렴 라운드 */
  convergence: {
    rounds: Array<Pick<Scenario, 'frames' | 'fullState' | 'expectedKept'>>;
    roots: string[];
  };
}

const fixture: Fixture = JSON.parse(
  readFileSync(
    path.resolve('..', 'src', 'test', 'resources', 'yjs', 'snapshot-reduce-scenarios.json'),
    'utf8',
  ),
);

/** base64 → bytes @param s base64 @returns bytes */
const bytes = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));

/** 프레임 열을 새 문서에 순서대로 적용한다 @param frames 프레임 @returns 문서 */
function reopen(frames: Uint8Array[]): Y.Doc {
  const doc = new Y.Doc();
  for (const frame of frames) Y.applyUpdate(doc, frame);
  return doc;
}

/**
 * 키를 정렬한 canonical JSON (Y.Map의 키 순서는 적용 순서에 따라 달라지므로 내용만 비교한다).
 * @param value 값
 * @returns canonical JSON 문자열
 */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** 루트 Map 내용 @param doc 문서 @param names 루트 이름 @returns canonical JSON 목록 */
const roots = (doc: Y.Doc, names: string[]) => names.map((n) => canonical(doc.getMap(n).toJSON()));

/**
 * 축약 문서가 전체 문서와 같은지 확인한다.
 * @param full 모든 프레임을 적용한 문서
 * @param reduced 보존 프레임만 적용한 문서
 * @param names 루트 Map 이름
 */
function assertSameDocument(full: Y.Doc, reduced: Y.Doc, names: string[]) {
  assert.equal(reduced.store.pendingStructs, null, '미해결 struct 없음');
  assert.equal(reduced.store.pendingDs, null, '미해결 삭제 없음');
  assert.ok(Y.equalSnapshots(Y.snapshot(full), Y.snapshot(reduced)), 'state vector·삭제 집합 동일');
  assert.deepEqual(roots(reduced, names), roots(full, names));
}

for (const scenario of fixture.scenarios) {
  test(`축약 규칙 무손실: ${scenario.name}`, () => {
    const frames = scenario.frames.map(bytes);
    const S = bytes(scenario.fullState);
    const later = scenario.later.map(bytes);
    const kept = scenario.expectedKept.map((i) => frames[i]);
    const stored = scenario.appendsFullState === false ? kept : [...kept, S];

    const full = reopen([...frames, S, ...later]);
    const reduced = reopen([...stored, ...later]);
    assertSameDocument(full, reduced, scenario.roots);
    // 실제 handoff처럼 mergeUpdates로 합쳐 재오픈해도 같다 (서로게이트 분할본은 순서에 민감)
    assertSameDocument(full, reopen([Y.mergeUpdates([...stored, ...later])]), scenario.roots);

    if (scenario.expectedKept.length > 0) {
      // 보존 프레임을 빼고 전체 상태로 통째 교체(이전 동작)하면 다른 문서가 된다 (state vector·삭제 집합 또는 내용)
      const replaced = reopen([S, ...later]);
      const differs =
        !Y.equalSnapshots(Y.snapshot(full), Y.snapshot(replaced)) ||
        roots(replaced, scenario.roots).join() !== roots(full, scenario.roots).join();
      assert.ok(differs, '통째 교체는 정보를 잃는다');
    }
  });
}

test('반복 저장 수렴: 라운드마다 전체 상태 1개로 줄여도 문서가 같고 마지막엔 보존 프레임이 없다', () => {
  for (const [index, round] of fixture.convergence.rounds.entries()) {
    const frames = round.frames.map(bytes);
    const S = bytes(round.fullState);
    const kept = round.expectedKept.map((i) => frames[i]);
    assertSameDocument(reopen([...frames, S]), reopen([...kept, S]), fixture.convergence.roots);
    assert.equal(kept.length, 0, `round ${index}: 전체 상태가 모든 프레임을 덮는다`);
  }
});
