/**
 * [C2 잔여] 사전 등록으로 오류가 1→0이 될 때 같은 원문에서 원문 재기록 → 레거시 구조 승격 → 원문 지우기
 * (Y.Doc update 3건)가 일어나지 않는다. 패널의 세 쓰기 경로가 모두 사용자 입력 게이트를 거친다.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import * as Y from 'yjs';
import {
  buildSharedDraftInputKey,
  decideSharedDraftWrite,
  resolveRestoredTextKey,
} from '../../src/lib/shared-draft-write-key.js';
import {
  clearCodeModeSharedDraft,
  readCodeModeSharedDraftSnapshot,
  readCodeModeSharedDraftText,
  writeCodeModeSharedDraftTextSnapshot,
} from '../../src/lib/code-mode-shared-draft.js';
import {
  buildSharedSchemaDraftSnapshotFromLegacyCodeModeDraft,
  writeSharedSchemaDraftSnapshot,
} from '../../src/lib/shared-schema-draft.js';
import type { DslDictionary } from '../../src/lib/dsl-parser.js';
import { buildWordMatchIndex } from '../../src/lib/word-composition.js';
import type { Term, Word } from '../../src/types/dictionary.js';

const WORDS: Word[] = [
  ['주문', 'orders'],
  ['미등록', 'unreg'],
  ['항목', 'item'],
].map(([logicalName, physicalName], index) => ({
  id: index + 1,
  logicalName,
  physicalName,
  description: null,
  teamId: 1,
  dictionarySetId: 7,
  createdAt: '',
  updatedAt: '',
}));

/** 테스트 용어. @param id ID @param logicalName 논리명 @param physicalName 물리명 @returns 용어 */
function term(id: number, logicalName: string, physicalName: string): Term {
  return {
    id,
    logicalName,
    physicalName,
    domainId: null,
    description: null,
    teamId: 1,
    dictionarySetId: 7,
    domainLogicalName: null,
    createdAt: '',
    updatedAt: '',
  };
}

/** 사전. @param terms 등록 용어 @returns DSL 사전 */
function dictionary(terms: Term[]): DslDictionary {
  return {
    termByName: new Map(terms.map((item) => [item.logicalName, item])),
    domainByName: new Map(),
    domainById: new Map(),
    wordMatchIndex: buildWordMatchIndex(WORDS),
  };
}

const TEXT = 'Table 주문 {\n  미등록 항목\n}';
const BEFORE = dictionary([term(50, '주문', 'orders')]);
const AFTER = dictionary([term(50, '주문', 'orders'), term(51, '미등록 항목', 'unreg_item')]);

/** 패널의 게이트 상태 (입력 키 소모 기록) */
interface GateState {
  text: string | null;
  promotion: string | null;
}

/**
 * 패널의 유휴 저장 + 레거시 승격 효과를 같은 순서로 한 번 실행한다.
 *
 * @param doc        공유 문서
 * @param dict       현재 사전
 * @param state      게이트 소모 기록 (패널 ref)
 * @param gated      false면 게이트 없이 기존 순서대로 실행 (대조군)
 * @returns 없음
 */
function runPanelTick(doc: Y.Doc, dict: DslDictionary, state: GateState, gated: boolean): void {
  const inputKey = buildSharedDraftInputKey(TEXT, {
    baselineRevision: 'r1',
    positions: {},
    confirmedBlank: false,
  });
  // ① 유휴 저장: 원문 재기록
  const textGate = decideSharedDraftWrite({
    inputKey,
    lastConsumedInputKey: state.text,
    parsePending: false,
    snapshotReady: true,
  });
  state.text = textGate.consumedInputKey;
  if (!gated || textGate.decision === 'write') {
    writeCodeModeSharedDraftTextSnapshot(doc, TEXT, 'r1', false, false, 'draft');
  }
  // ② 레거시 원문 → 구조 승격, ③ 원문 지우기
  const legacy = readCodeModeSharedDraftSnapshot(doc);
  if (!legacy.text) return;
  const migrated = buildSharedSchemaDraftSnapshotFromLegacyCodeModeDraft(legacy, dict);
  const promotionGate = decideSharedDraftWrite({
    inputKey: buildSharedDraftInputKey(legacy.text, {
      baselineRevision: legacy.baselineRevision,
      positions: {},
      confirmedBlank: legacy.isConfirmedBlank,
    }),
    lastConsumedInputKey: state.promotion,
    parsePending: false,
    snapshotReady: migrated != null,
  });
  state.promotion = promotionGate.consumedInputKey;
  if (!migrated || (gated && promotionGate.decision !== 'write')) return;
  writeSharedSchemaDraftSnapshot(doc, migrated, 'draft');
  clearCodeModeSharedDraft(doc, 'draft');
}

for (const gated of [false, true]) {
  test(`C2 잔여 (${gated ? '게이트' : '대조군: 게이트 없음'}): 사용자 입력 뒤 다른 탭 용어 등록만으로는 공유 초안 쓰기 0`, () => {
    const doc = new Y.Doc();
    const state: GateState = { text: null, promotion: null };
    // 사용자 입력(미등록 용어) → 원문 기록·레거시 승격(사용자 입력이므로 허용)
    runPanelTick(doc, BEFORE, state, gated);
    let updates = 0;
    doc.on('update', () => updates++);
    // 다른 탭에서 용어 등록 → 오류 1→0, 사용자 입력 없음
    runPanelTick(doc, AFTER, state, gated);
    runPanelTick(doc, AFTER, state, gated);
    if (gated) {
      assert.equal(updates, 0, '원문 재기록·승격·원문 지우기 모두 없음');
    } else {
      // Astra 재현과 같은 순서: 원문 재기록 → 레거시 구조 승격 → 원문 지우기 (사전 등록만으로 쓰기 발생)
      assert.ok(updates >= 3, `대조군은 사전 등록만으로 쓴다(${updates}건)`);
    }
    doc.destroy();
  });
}

test('C2 잔여: 패널의 원문 재기록·레거시 승격이 사용자 입력 게이트를 거친다', () => {
  const panel = readFileSync('src/components/erd/DslCodeEditorPanel.tsx', 'utf8');
  const flush = panel.slice(panel.indexOf('const flushPendingDraftImmediately'));
  assert.ok(
    flush.indexOf('lastConsumedInputKey: lastSharedDraftTextKeyRef.current') <
      flush.indexOf('writeCodeModeSharedDraftTextSnapshot('),
  );
  assert.match(flush, /textGate\.decision === 'write' && persistDraft/);
  const promotion = panel.slice(
    panel.indexOf(
      'buildSharedSchemaDraftSnapshotFromLegacyCodeModeDraft(\n      legacySharedDraft,',
    ),
  );
  assert.ok(
    promotion.indexOf('lastConsumedInputKey: lastLegacyPromotionKeyRef.current') <
      promotion.indexOf('writeSharedSchemaDraftSnapshot('),
  );
  assert.equal(
    (
      panel.match(
        /lastSharedDraftTextKeyRef\.current = lastSharedDraftWriteKeyRef\.current|consumeRestoredTextKey\((legacySharedDraft\.text|nextText), lastSharedDraftWriteKeyRef\.current\)/g,
      ) ?? []
    ).length,
    4,
    '공유 초안 복원 세 경로 모두 원문 예약도 소모한다',
  );
});

for (const invalidate of [false, true]) {
  test(`규칙 D [R] (${invalidate ? '수정' : '대조군: 키 무효화 없음'}): 주석 추가 → 유휴 저장 → 구조 승격 → 저장 직전 콜백 뒤에도 주석이 원문에 남는다`, () => {
    const doc = new Y.Doc();
    const withComment = `${TEXT}\n// 메모`;
    const key = buildSharedDraftInputKey(withComment, {
      baselineRevision: 'r1',
      positions: {},
      confirmedBlank: false,
    });
    const state: GateState = { text: null, promotion: null };
    /** 유휴 저장·저장 직전 콜백의 원문 쓰기 (패널 flushPendingDraftImmediately) */
    const flushText = () => {
      const gate = decideSharedDraftWrite({
        inputKey: key,
        lastConsumedInputKey: state.text,
        parsePending: false,
        snapshotReady: true,
      });
      state.text = gate.consumedInputKey;
      if (gate.decision === 'write') {
        writeCodeModeSharedDraftTextSnapshot(doc, withComment, 'r1', false, false, 'draft');
      }
    };
    flushText(); // 유휴 저장
    // 레거시 승격 (사용자 입력이므로 허용): 구조 쓰기 + 원문 지우기
    const legacy = readCodeModeSharedDraftSnapshot(doc);
    const migrated = buildSharedSchemaDraftSnapshotFromLegacyCodeModeDraft(legacy, AFTER)!;
    writeSharedSchemaDraftSnapshot(doc, migrated, 'draft');
    clearCodeModeSharedDraft(doc, 'draft');
    if (invalidate) state.text = null;
    flushText(); // 저장 직전 콜백
    const restored = readCodeModeSharedDraftSnapshot(doc).text;
    if (invalidate) {
      assert.equal(restored, withComment, 'dev와 같이 주석이 원문에 남는다');
    } else {
      assert.equal(restored, '', '대조군: 같은 입력 키라 재기록을 건너뛰어 주석이 사라진다');
    }
    doc.destroy();
  });
}

test('규칙 D [R]: 패널은 승격으로 원문을 지운 뒤 원문 쓰기 예약을 되살린다', () => {
  const panel = readFileSync('src/components/erd/DslCodeEditorPanel.tsx', 'utf8');
  assert.match(
    panel,
    /clearCodeModeSharedDraft\(ydoc, SHARED_SCHEMA_DRAFT_ORIGIN\);\s*\/\/[^\n]*\n(\s*\/\/[^\n]*\n)*\s*lastSharedDraftTextKeyRef\.current = null;/,
  );
});

for (const order of ['promotion-first', 'restore-first'] as const) {
  test(`리뷰 4 항목 1 (${order}): 늦게 받은 원문(구조 없음)이 승격돼도 저장 직전 콜백이 주석이 담긴 원문을 다시 기록한다`, () => {
    const doc = new Y.Doc();
    const withComment = `${TEXT}\n// 메모`;
    writeCodeModeSharedDraftTextSnapshot(doc, withComment, 'r1', false, false, 'remote');
    const key = buildSharedDraftInputKey(withComment, {
      baselineRevision: 'r1',
      positions: {},
      confirmedBlank: false,
    });
    const state: GateState = { text: null, promotion: null };
    const promote = () => {
      const migrated = buildSharedSchemaDraftSnapshotFromLegacyCodeModeDraft(
        readCodeModeSharedDraftSnapshot(doc),
        AFTER,
      )!;
      writeSharedSchemaDraftSnapshot(doc, migrated, 'draft');
      clearCodeModeSharedDraft(doc, 'draft');
      state.text = null; // 승격이 원문을 비우면 예약을 되살린다
    };
    /** 늦은 복원: 공유 원문이 지금 복원 원문과 같을 때만 저장됨으로 본다 */
    const lateRestore = () => {
      state.text = resolveRestoredTextKey(readCodeModeSharedDraftText(doc), withComment, key);
    };
    if (order === 'promotion-first') {
      promote();
      lateRestore();
    } else {
      lateRestore();
      promote();
    }
    // 저장 직전 콜백
    const gate = decideSharedDraftWrite({
      inputKey: key,
      lastConsumedInputKey: state.text,
      parsePending: false,
      snapshotReady: true,
    });
    if (gate.decision === 'write') {
      writeCodeModeSharedDraftTextSnapshot(doc, withComment, 'r1', false, false, 'draft');
    }
    assert.equal(readCodeModeSharedDraftText(doc), withComment);
    doc.destroy();
  });
}

test('리뷰 4 항목 1·2: 패널은 원문 복원 키를 공유 원문 기준으로 정하고, 같은 원문이어도 최신 좌표는 전달한다', () => {
  const panel = readFileSync('src/components/erd/DslCodeEditorPanel.tsx', 'utf8');
  assert.equal(
    (panel.match(/consumeRestoredTextKey\((legacySharedDraft\.text|nextText), /g) ?? []).length,
    2,
  );
  assert.match(panel, /resolveRestoredTextKey\(readCodeModeSharedDraftText\(ydoc\), text, key\)/);
  const late = panel.slice(panel.indexOf('늦게 도착한 공유 초안 (규칙 D'));
  const branchStart = late.indexOf("if (action === 'positions-only') {");
  const equalBranch = late.slice(branchStart, late.indexOf('return;', branchStart));
  assert.match(equalBranch, /onPreviewPositionOverridesChange\?\.\(restore\.positions\)/);
});
