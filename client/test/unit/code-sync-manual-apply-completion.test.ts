/**
 * 결정 A: O1 확인창 승인으로 수동 적용이 성공하면, dev 동기화 훅의 "자동 반영 완료" 처리를 그 적용 결과로
 * 정확히 한 번 호출한다(completeCodeToErdApply). 리뷰 7·8·9 시나리오를 실제 훅으로 돌려 dev와 같은 최종 상태를 고정한다.
 *
 * 문서 모형: 코드 → ERD 반영은 문서 텍스트를 바꾸고 리비전을 올린다. React처럼 쓰기 직후(await 중) 다시 렌더해
 * 리비전을 관찰한다. 자동 반영은 참조를 잃는 삭제(memo 제거)만 거절한다(O1).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { sourceHookHarness } from '../helpers/source-hook-harness.js';
import * as hash from '../../src/lib/hash.js';
import * as applyGate from '../../src/lib/code-sync-apply-gate.js';
import * as codeSync from '../../src/constants/code-sync.js';
import { getCodeEditorRefreshConfirmReason } from '../../src/lib/code-editor-draft-policy.js';
import type { DraftState } from '../../src/collaboration/core/draft/draft-state.js';

const FULL = 'CREATE TABLE t (id INT, memo TEXT);';
const DELETED = 'CREATE TABLE t (id INT);';
const QTY = 'CREATE TABLE t (id INT, memo TEXT, qty INT);';
const REMOTE = 'CREATE TABLE t (id INT, remote_col INT);';

interface SyncHook {
  handleUserCodeChange: (value: string) => void;
  completeCodeToErdApply: (appliedSchemaHash: string | null, revisionAfter: string) => void;
  syncStatus: string | null;
  draftState: DraftState;
}

/** 파싱 해시 모형 (텍스트별 고정) @param text 원문 @returns 해시 */
const hashOf = (text: string) => `h:${text}`;

/**
 * 실제 동기화 훅 + 문서 모형.
 *
 * @returns 조작 헬퍼
 */
function harness(mode: 'dev' | 'o1' = 'o1') {
  let now = 1_000_000;
  const clock = { now: () => now };
  let doc = '';
  let revision = 0;
  let codeText = '';
  let parsedHash = '';
  let parsing = false;
  const h = sourceHookHarness(
    'src/hooks/useBidirectionalCodeSync.ts',
    { hash, 'code-sync-apply-gate': applyGate, 'code-sync': codeSync },
    { Date: clock },
  );
  const hookFn = h.exports.useBidirectionalCodeSync as (options: unknown) => SyncHook;
  let last: SyncHook | null = null;
  /** 문서에 쓰고 리비전을 올린다 @param text 새 문서 */
  const writeDoc = (text: string) => {
    if (doc !== text) {
      doc = text;
      revision += 1;
    }
  };
  const render = () => {
    last = h.render(() =>
      hookFn({
        enableCodeToErdSync: true,
        enableErdToCodeSync: true,
        codeText,
        parsing,
        hasBlockingErrors: false,
        hasParsedTables: true,
        hasRemoteEditLocks: false,
        onCodeTextChange: (value: string) => {
          codeText = value;
        },
        onSyncCodeTextChange: (value: string) => {
          codeText = value;
          parsedHash = hashOf(value);
        },
        generateCodeFromErd: () => doc,
        currentErdRevisionHash: `rev${revision}`,
        applyParsedToErd: async () => {
          // O1: 참조를 잃는 삭제는 자동 반영하지 않는다 (dev 모드는 O1이 없던 dev처럼 자동 반영)
          if (mode === 'o1' && doc.includes('memo') && !codeText.includes('memo')) return false;
          writeDoc(codeText);
          render(); // await 중 렌더: 자기 쓰기 리비전 관찰
          return true;
        },
        parsedSchemaHash: parsedHash,
        autoApplyIdleMs: 0,
        codeIdleMs: 0,
        erdIdleMs: 0,
      }),
    );
    h.runEffects();
  };
  /** 렌더·효과·타이머를 안정될 때까지 돌린다 */
  const settle = async () => {
    for (let i = 0; i < 4; i += 1) {
      render();
      render();
      h.flush();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  return {
    settle,
    /** 사용자 입력 (파싱 완료 여부 선택) */
    type: async (text: string, parsed = true) => {
      last!.handleUserCodeChange(text);
      codeText = text;
      parsing = !parsed;
      if (parsed) parsedHash = hashOf(text);
      await settle();
    },
    /** 파싱 완료 */
    finishParse: async () => {
      parsing = false;
      parsedHash = hashOf(codeText);
      await settle();
    },
    /** 확인창 승인: 적용한 파싱 결과(원문 appliedText)로 쓰고 완료 진입점을 한 번 호출한다 */
    approve: async (appliedText: string) => {
      if (mode === 'dev') return; // dev는 이미 자동 반영돼 확인창이 없다
      writeDoc(appliedText);
      last!.completeCodeToErdApply(hashOf(appliedText), `rev${revision}`);
      await settle();
    },
    /** 원격 변경 */
    remote: async (text: string) => {
      writeDoc(text);
      await settle();
    },
    wait: async (ms: number) => {
      now += ms;
      await settle();
    },
    doc: () => doc,
    hook: () => last!,
    begin: async (text: string) => {
      codeText = text;
      parsedHash = hashOf(text);
      await settle();
    },
  };
}

/** 시나리오 결과 (dev 동등 비교용) */
interface Outcome {
  doc: string;
  reconcileState: string;
  refreshReason: string | null;
}

/**
 * 같은 시나리오를 dev(O1 없음, 삭제 자동 반영)와 결정 A(O1 보류 + 승인 완료 처리)로 돌려 최종 상태를 비교한다.
 *
 * @param script 시나리오
 * @returns [dev 결과, 결정 A 결과]
 */
async function compare(script: (t: ReturnType<typeof harness>) => Promise<void>) {
  const outcomes: Outcome[] = [];
  for (const mode of ['dev', 'o1'] as const) {
    const t = harness(mode);
    await script(t);
    outcomes.push({
      doc: t.doc(),
      reconcileState: t.hook().draftState.reconcileState,
      refreshReason: getCodeEditorRefreshConfirmReason({ draftState: t.hook().draftState }),
    });
  }
  return outcomes;
}

for (const delay of [0, 200, 400, 650, 2000]) {
  test(`리뷰 7·8 (dev 동등): 삭제 승인 ${delay}ms 뒤 원래 DDL 복원 → 반영, 후속 qty 반영`, async () => {
    const [dev, decided] = await compare(async (t) => {
      await t.begin(FULL);
      await t.type(DELETED);
      await t.approve(DELETED);
      assert.equal(t.doc(), DELETED);
      await t.wait(delay);
      await t.type(FULL);
      assert.equal(t.doc(), FULL, '복원 반영');
      await t.type(QTY);
    });
    assert.equal(decided.doc, QTY, '후속 편집 반영');
    assert.deepEqual(decided, dev);
  });
}

test('리뷰 8 (dev 동등): 파싱 전에 승인(이전 파싱 결과 적용)해도 파싱 뒤 qty가 반영된다', async () => {
  const [dev, decided] = await compare(async (t) => {
    await t.begin(FULL);
    await t.type(DELETED);
    await t.approve(DELETED);
    await t.type(QTY, false); // 입력, 파싱 전
    await t.approve(DELETED); // 이전 파싱 결과가 적용된 승인 (dev는 확인창 없음)
    await t.finishParse();
  });
  assert.equal(decided.doc, QTY);
  assert.deepEqual(decided, dev);
});

test('리뷰 9 (dev 동등): 원격 변경을 받은 뒤 수동 승인했던 스키마로 되돌린 결과가 dev와 같다', async () => {
  const [dev, decided] = await compare(async (t) => {
    await t.begin(FULL);
    await t.type(DELETED);
    await t.approve(DELETED);
    await t.wait(1000);
    await t.remote(REMOTE); // 원격에서 remote_col 추가 → 편집기에도 표시
    await t.wait(1000);
    await t.type(DELETED); // remote_col 줄 삭제 (승인했던 스키마와 같음)
  });
  // 이 하네스에서는 dev(삭제 자동 반영)도 같은 해시 중복 판정으로 remote_col을 남긴다 — 결정 A는 dev와 같다.
  assert.deepEqual(decided, dev);
});

test('리뷰 9 (dev 동등): 승인 성공 뒤 추가 입력이 없을 때 새로고침 확인 판정이 dev와 같다', async () => {
  const [dev, decided] = await compare(async (t) => {
    await t.begin(FULL);
    await t.type(DELETED);
    await t.wait(700);
    await t.approve(DELETED);
    await t.wait(12_000);
  });
  assert.equal(decided.doc, DELETED);
  assert.deepEqual(decided, dev);
});

test('결정 A 배선: DDL·DSL 패널은 수동 적용 스키마 쓰기 직후 완료 진입점을 적용한 파싱 결과로 한 번 부른다', () => {
  const apply = readFileSync('src/hooks/useApplyToErd.ts', 'utf8');
  assert.match(apply, /if \(source === 'manual'\) \{\s*onManualSchemaApplied\?\.\(parseResult\);/);
  for (const file of [
    'src/components/erd/DdlCodeEditorPanel.tsx',
    'src/components/erd/DslCodeEditorPanel.tsx',
  ]) {
    const panel = readFileSync(file, 'utf8');
    assert.match(
      panel,
      /completeCodeToErdApplyRef\.current\?\.\(\s*buildParsedSchemaHash\(appliedParseResult\),/,
      file,
    );
    assert.match(panel, /completeCodeToErdApplyRef\.current = completeCodeToErdApply;/, file);
  }
  const hook = readFileSync('src/hooks/useBidirectionalCodeSync.ts', 'utf8');
  assert.equal((hook.match(/useCallback\(/g) ?? []).length >= 1, true);
  assert.doesNotMatch(
    hook,
    /lastAppliedCodeTextRef|manualSelfWriteRef|beginManualApply|endManualApply/,
  );
});
