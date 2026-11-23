/**
 * 수동 적용(승인) 뒤 자동 반영 기준 (리뷰 7·8).
 * - 수동 적용이 만든 문서 리비전은 자기 쓰기다: 원격 변경 대기(remote-pending)를 만들지 않는다.
 * - 기준선은 "적용한 파싱 결과를 만든 원문"이다(최신 편집기 텍스트가 아니다).
 * - 같은 원문이 사전 변경으로 다시 파싱되면 자동 반영하지 않는다(I1).
 * 실제 useBidirectionalCodeSync를 가짜 타이머로 돌린다.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { sourceHookHarness } from '../helpers/source-hook-harness.js';
import * as hash from '../../src/lib/hash.js';
import * as applyGate from '../../src/lib/code-sync-apply-gate.js';
import * as codeSync from '../../src/constants/code-sync.js';
import { resolveAppliedSourceText } from '../../src/lib/code-sync-applied-source.js';

const FULL = 'CREATE TABLE t (id INT, memo TEXT);';
const DELETED = 'CREATE TABLE t (id INT);';
const QTY = 'CREATE TABLE t (id INT, memo TEXT, qty INT);';

interface SyncHook {
  handleUserCodeChange: (value: string) => void;
  beginManualApply: () => void;
  endManualApply: (
    applied: boolean,
    appliedText: string | null,
    appliedHash: string | null,
    revisionAfter: string,
  ) => void;
  syncStatus: string | null;
}

/**
 * 실제 동기화 훅 하네스. 자동 반영은 "참조를 잃는 삭제(DELETED)"만 거절한다(O1).
 *
 * @returns 단계 실행 헬퍼와 자동 반영 기록
 */
function harness() {
  const applied: string[] = [];
  let current = '';
  const h = sourceHookHarness(
    'src/hooks/useBidirectionalCodeSync.ts',
    { hash, 'code-sync-apply-gate': applyGate, 'code-sync': codeSync },
    { Date },
  );
  const hookFn = h.exports.useBidirectionalCodeSync as (options: unknown) => SyncHook;
  let last: SyncHook | null = null;
  const renderOnce = (codeText: string, parsedSchemaHash: string, revision: string) => {
    current = codeText;
    last = h.render(() =>
      hookFn({
        enableCodeToErdSync: true,
        enableErdToCodeSync: false,
        codeText,
        parsing: false,
        hasBlockingErrors: false,
        hasParsedTables: true,
        hasRemoteEditLocks: false,
        onCodeTextChange: () => {},
        generateCodeFromErd: () => '',
        currentErdRevisionHash: revision,
        applyParsedToErd: async () => {
          if (current === DELETED) return false;
          applied.push(current);
          return true;
        },
        parsedSchemaHash,
        autoApplyIdleMs: 0,
      }),
    );
    h.runEffects();
  };
  /** 상태 갱신까지 반영한 한 단계 (React처럼 효과 뒤 다시 렌더) */
  const step = async (codeText: string, parsedSchemaHash: string, revision: string) => {
    renderOnce(codeText, parsedSchemaHash, revision);
    renderOnce(codeText, parsedSchemaHash, revision);
    h.flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
    return last!;
  };
  return { step, applied, hook: () => last! };
}

for (const observed of ['before-restore', 'after-restore'] as const) {
  test(`리뷰 8 (1): 승인 직후(리비전 관찰 ${observed}) 원래 DDL을 복원하면 반영되고 후속 qty도 반영된다`, async () => {
    const { step, applied, hook } = harness();
    await step(FULL, 'h-full', 'rev0');
    await step(FULL, 'h-full', 'rev1'); // 자동 반영의 자기 쓰기
    hook().handleUserCodeChange(DELETED);
    await step(DELETED, 'h-deleted', 'rev1');
    assert.deepEqual(applied, [FULL], '삭제는 수동 확인 대기');
    // 사용자가 확인창에서 승인 → 문서 리비전 rev2
    hook().beginManualApply();
    hook().endManualApply(true, DELETED, 'h-deleted', 'rev2');
    if (observed === 'before-restore') {
      await step(DELETED, 'h-deleted', 'rev2'); // 650ms: 리비전을 먼저 관찰
      hook().handleUserCodeChange(FULL);
      await step(FULL, 'h-full', 'rev2');
    } else {
      hook().handleUserCodeChange(FULL); // 200·400ms: 리비전 관찰 전에 복원 입력
      await step(FULL, 'h-full', 'rev2');
    }
    assert.notEqual(hook().syncStatus, 'hold-manual-confirm');
    assert.deepEqual(applied, [FULL, FULL], '원래 DDL 복원 반영');
    hook().handleUserCodeChange(QTY);
    await step(QTY, 'h-qty', 'rev2');
    assert.deepEqual(applied, [FULL, FULL, QTY], '후속 편집 반영');
  });
}

test('리뷰 8 (2): 파싱 전에 승인해 이전 파싱 결과가 적용되면, 기준선은 그 결과의 원문이라 최신 qty가 반영된다', async () => {
  const { step, applied, hook } = harness();
  await step(FULL, 'h-full', 'rev0');
  hook().handleUserCodeChange(QTY);
  // 파싱 전(해시는 아직 h-full) 승인: 적용한 결과는 FULL 원문에서 나온 것
  hook().beginManualApply();
  hook().endManualApply(true, FULL, 'h-full', 'rev0');
  await step(QTY, 'h-qty', 'rev0'); // 파싱 완료
  assert.deepEqual(applied.at(-1), QTY);
});

test('리뷰 8: 수동 적용 뒤 사전만 바뀌어 같은 원문이 다시 파싱돼도 자동 반영(문서 쓰기)은 없다 (I1)', async () => {
  const { step, applied, hook } = harness();
  await step(FULL, 'h-full', 'rev0');
  hook().handleUserCodeChange(DELETED);
  await step(DELETED, 'h-deleted', 'rev0');
  hook().beginManualApply();
  hook().endManualApply(true, DELETED, 'h-deleted', 'rev1');
  await step(DELETED, 'h-deleted', 'rev1');
  const before = applied.length;
  await step(DELETED, 'h-deleted-dict-v2', 'rev1'); // 사전 변경으로 해시만 바뀜
  assert.equal(applied.length, before);
});

test('리뷰 8: 수동 적용이 실패하면 자기 쓰기 예약을 지워 이후 원격 변경을 삼키지 않는다', async () => {
  const { step, hook } = harness();
  await step(FULL, 'h-full', 'rev0');
  hook().handleUserCodeChange(DELETED);
  await step(DELETED, 'h-deleted', 'rev0');
  hook().beginManualApply();
  hook().endManualApply(false, null, null, 'rev0');
  await step(DELETED, 'h-deleted', 'rev-remote');
  assert.equal(hook().syncStatus, 'hold-manual-confirm', '원격 변경은 대기로 표시');
});

test('리뷰 8: DDL·DSL 패널은 수동 적용을 자기 쓰기로 감싸고, 적용한 파싱 결과의 원문으로 기준선을 알린다', () => {
  const apply = readFileSync('src/hooks/useApplyToErd.ts', 'utf8');
  assert.match(
    apply,
    /onManualApplySettled\?\.\(applied, applied \? lastManualAppliedRef\.current : null\)/,
  );
  assert.match(apply, /onManualApplyStart\?\.\(\);\s*\/\/[^\n]*\n\s*void runApply\('manual'/);
  for (const file of [
    'src/components/erd/DdlCodeEditorPanel.tsx',
    'src/components/erd/DslCodeEditorPanel.tsx',
  ]) {
    const panel = readFileSync(file, 'utf8');
    assert.match(panel, /beginManualApply\(\)/, file);
    assert.match(panel, /endManualApply\(/, file);
    assert.match(panel, /resolveAppliedSourceText\(/, file);
    assert.doesNotMatch(panel, /markManualApplied/, file);
  }
});

test('리뷰 8: 적용한 파싱 결과와 같은 객체의 원문만 기준선으로 쓴다 (DSL은 포맷·재파싱 결과의 원문 우선)', () => {
  const stale = { tables: [], relations: [], errors: [], diagnostics: [], tableRanges: [] };
  const latest = { ...stale };
  const formatted = { ...stale };
  assert.equal(
    resolveAppliedSourceText(stale, [[latest, QTY]]),
    null,
    '파싱 전 승인: 최신 텍스트를 쓰지 않음',
  );
  assert.equal(resolveAppliedSourceText(latest, [[latest, QTY]]), QTY);
  assert.equal(
    resolveAppliedSourceText(formatted, [
      [formatted, 'Table 회원 {\n  이름\n}\n'],
      [latest, 'Table   회원 {\n    이름\n}'],
    ]),
    'Table 회원 {\n  이름\n}\n',
  );
  assert.equal(resolveAppliedSourceText(null, [[latest, QTY]]), null);
});
