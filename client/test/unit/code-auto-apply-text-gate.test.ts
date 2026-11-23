import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sourceHookHarness } from '../helpers/source-hook-harness.js';
import * as hash from '../../src/lib/hash.js';
import * as applyGate from '../../src/lib/code-sync-apply-gate.js';
import * as codeSync from '../../src/constants/code-sync.js';

/**
 * 코드 → ERD 자동 반영 훅을 가짜 타이머로 돌린다.
 *
 * @returns 렌더·타이머 실행 헬퍼와 적용 횟수
 */
function harness() {
  let applied = 0;
  const h = sourceHookHarness(
    'src/hooks/useBidirectionalCodeSync.ts',
    { hash, 'code-sync-apply-gate': applyGate, 'code-sync': codeSync },
    { Date },
  );
  const hook = h.exports.useBidirectionalCodeSync as (options: unknown) => unknown;
  const render = (codeText: string, parsedSchemaHash: string) => {
    h.render(() =>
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
        applyParsedToErd: async () => {
          applied++;
          return true;
        },
        parsedSchemaHash,
        autoApplyIdleMs: 0,
      }),
    );
    h.runEffects();
    h.flush();
  };
  return { render, count: () => applied, settle: () => new Promise((r) => setTimeout(r, 0)) };
}

test('Astra 공백 4 (I1): 사용자 입력 없이 사전만 바뀌어 같은 텍스트가 다시 파싱되면 코드 → ERD 자동 반영이 다시 실행되지 않는다', async () => {
  const { render, count, settle } = harness();
  render('Table 회원 {\n  등록 일시\n}', 'hash-v1');
  await settle();
  assert.equal(count(), 1, '첫 텍스트는 반영한다');
  // 사전 변경(도메인 INT → BIGINT 등)으로 파싱 결과 해시만 달라졌다. 텍스트는 그대로다.
  render('Table 회원 {\n  등록 일시\n}', 'hash-v2');
  await settle();
  assert.equal(count(), 1, '텍스트가 그대로면 사전 변경만으로는 문서에 쓰지 않는다');
  render('Table 회원 {\n  등록 일시\n  비고\n}', 'hash-v3');
  await settle();
  assert.equal(count(), 2, '사용자가 텍스트를 바꾸면 반영한다');
});
