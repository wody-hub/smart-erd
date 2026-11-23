/**
 * 리뷰 7 [R]: 수동 적용(승인) 성공 뒤 "마지막 적용 텍스트·해시"를 수동 적용한 값으로 갱신한다.
 * `t(id, memo)` 자동 반영 → `memo` 삭제(참조 소실)를 수동 승인 → 원래 DDL로 되돌리면 dev처럼 자동 반영된다.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { sourceHookHarness } from '../helpers/source-hook-harness.js';
import * as hash from '../../src/lib/hash.js';
import * as applyGate from '../../src/lib/code-sync-apply-gate.js';
import * as codeSync from '../../src/constants/code-sync.js';

const FULL = 'CREATE TABLE t (id INT, memo TEXT);';
const DELETED = 'CREATE TABLE t (id INT);';

test('리뷰 7 [R]: 수동 승인 직후 이전 DDL로 되돌리면 자동 반영된다 (실제 useBidirectionalCodeSync)', async () => {
  const applied: string[] = [];
  let current = '';
  const h = sourceHookHarness(
    'src/hooks/useBidirectionalCodeSync.ts',
    { hash, 'code-sync-apply-gate': applyGate, 'code-sync': codeSync },
    { Date },
  );
  const hook = h.exports.useBidirectionalCodeSync as (options: unknown) => {
    markManualApplied: (text: string, schemaHash: string | null) => void;
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const render = (codeText: string, parsedSchemaHash: string) => {
    current = codeText;
    const result = h.render(() =>
      hook({
        enableCodeToErdSync: true,
        enableErdToCodeSync: false,
        codeText,
        parsing: false,
        hasBlockingErrors: false,
        hasParsedTables: true,
        hasRemoteEditLocks: false,
        onCodeTextChange: () => {},
        generateCodeFromErd: () => '',
        currentErdRevisionHash: 'rev',
        // 참조를 잃는 삭제는 자동 반영하지 않는다(O1) — 수동 확인으로 넘긴다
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
    h.flush();
    return result;
  };
  render(FULL, 'h-full');
  await settle();
  assert.deepEqual(applied, [FULL], '처음 DDL 자동 반영');
  const afterDelete = render(DELETED, 'h-deleted');
  await settle();
  assert.deepEqual(applied, [FULL], '삭제는 자동 반영하지 않고 수동 확인 대기');
  // 사용자가 확인창에서 승인 → 수동 적용 성공 (패널이 적용한 텍스트·해시를 알린다)
  afterDelete.markManualApplied(DELETED, 'h-deleted');
  render(FULL, 'h-full');
  await settle();
  assert.deepEqual(applied, [FULL, FULL], '원래 DDL 복원은 다시 자동 반영된다');
});

test('리뷰 7 [R]: DDL·DSL 패널 모두 수동 적용 성공 시 적용한 텍스트·해시를 동기화 훅에 알린다', () => {
  const apply = readFileSync('src/hooks/useApplyToErd.ts', 'utf8');
  assert.match(apply, /onManualApplySuccess\?\.\(parseResult\)/);
  for (const file of [
    'src/components/erd/DdlCodeEditorPanel.tsx',
    'src/components/erd/DslCodeEditorPanel.tsx',
  ]) {
    const panel = readFileSync(file, 'utf8');
    assert.match(panel, /markManualAppliedRef\.current = markManualApplied;/, file);
    assert.match(panel, /markManualAppliedRef\.current\?\.\(/, file);
    assert.match(panel, /buildParsedSchemaHash\(appliedParseResult\)/, file);
  }
});
