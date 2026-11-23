import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as Y from 'yjs';
import { mergeThreeWayText } from '../../src/lib/text-three-way-merge.js';
import {
  observeCodeModeSharedDraft,
  readCodeModeSharedDraftText,
  replaceCodeModeSharedDraftText,
  writeCodeModeSharedDraftTextMerged,
  getCodeModeSharedDraftMap,
} from '../../src/lib/code-mode-shared-draft.js';
import {
  deriveSharedSchemaDraftStructure,
  readSharedSchemaDraftSnapshot,
  getSharedSchemaDraftMap,
} from '../../src/lib/shared-schema-draft.js';
import { buildWordMatchIndex } from '../../src/lib/word-composition.js';
import type { DslDictionary } from '../../src/lib/dsl-parser.js';

/** 빈 DSL 사전 (단어만). @returns 사전 */
function dictionary(): DslDictionary {
  return {
    termByName: new Map(),
    domainByName: new Map(),
    domainById: new Map(),
    wordMatchIndex: buildWordMatchIndex([
      { id: 1, logicalName: '회원', physicalName: 'mbr' },
      { id: 2, logicalName: '수량', physicalName: 'qty' },
      { id: 3, logicalName: '비고', physicalName: 'memo' },
    ] as never),
  };
}
/** 두 문서를 양방향 동기화한다. @param a 문서 @param b 문서 */
function sync(a: Y.Doc, b: Y.Doc) {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
}

test('3-way 병합: 겹치지 않는 두 편집은 둘 다 남고, 겹치면 내 편집이 이긴다', () => {
  const base = 'Table 회원 {\n  수량\n}';
  assert.equal(mergeThreeWayText(base, base, 'x'), 'x');
  assert.equal(mergeThreeWayText(base, 'y', base), 'y');
  const local = '// mine\nTable 회원 {\n  수량\n}';
  const remote = 'Table 회원 {\n  수량\n  비고 // theirs\n}';
  assert.equal(mergeThreeWayText(base, local, remote), '// mine\nTable 회원 {\n  수량\n  비고 // theirs\n}');
  assert.equal(mergeThreeWayText(base, 'Table 회원 {\n  수량 ::INT\n}', 'Table 회원 {\n  수량 ::BIGINT\n}'), 'Table 회원 {\n  수량 ::INT\n}');
});

test('Astra 공백 3: 두 편집기의 동시 편집·주석만 변경을 낡은 원문 flush가 지우지 않고, 원문 변경이 구독에 알려진다', () => {
  const a = new Y.Doc();
  const b = new Y.Doc();
  const base = 'Table 회원 {\n  수량\n}';
  replaceCodeModeSharedDraftText(a, base, 'a');
  sync(a, b);
  let notified = 0;
  const unobserve = observeCodeModeSharedDraft(b, () => notified++);
  // B: 주석만 추가해 flush (base 기준)
  const bWrite = writeCodeModeSharedDraftTextMerged(b, base + '\n// B comment', base, null, false, false, 'b');
  assert.equal(bWrite.changed, true);
  sync(a, b);
  assert.equal(notified > 0, true, '원문 변경 알림');
  // A: 낡은 원문(base)에 자기 줄을 추가해 flush — B의 주석이 살아남아야 한다
  const aWrite = writeCodeModeSharedDraftTextMerged(a, '// A top\n' + base, base, null, false, false, 'a');
  assert.equal(aWrite.text, '// A top\n' + base + '\n// B comment');
  sync(a, b);
  assert.equal(readCodeModeSharedDraftText(a), readCodeModeSharedDraftText(b));
  assert.match(readCodeModeSharedDraftText(a), /B comment/);
  // 같은 원문 재flush(사전 갱신 등)는 쓰기 0
  let updates = 0;
  a.on('update', () => updates++);
  const again = writeCodeModeSharedDraftTextMerged(a, aWrite.text, aWrite.text, null, false, false, 'a');
  assert.equal(again.changed, false);
  assert.equal(updates, 0);
  unobserve();
  a.destroy();
  b.destroy();
});

test('구형 초안: 구조가 원문보다 나중이면 구조가 우선하고, 중첩 Y.Text 승격은 멱등이라 병합본에 원문이 한 번만 남는다', () => {
  const doc = new Y.Doc();
  const legacyText = new Y.Text();
  getCodeModeSharedDraftMap(doc).set('text', legacyText);
  legacyText.insert(0, 'Table 회원 {\n  수량\n}');
  getCodeModeSharedDraftMap(doc).set('updatedAt', 1000);
  const map = getSharedSchemaDraftMap(doc);
  map.set('tables', JSON.stringify([{ name: 'newer', columns: [] }]));
  map.set('updatedAt', 2000);
  const snapshot = readSharedSchemaDraftSnapshot(doc);
  assert.equal(deriveSharedSchemaDraftStructure(snapshot, dictionary()).tables[0].name, 'newer', '구형 구조가 더 새로우면 구조 우선');
  map.set('updatedAt', 500);
  assert.equal(deriveSharedSchemaDraftStructure(readSharedSchemaDraftSnapshot(doc), dictionary()).tables[0].name, 'mbr', '원문이 더 새로우면 원문 파생');
  // 두 협업자가 동시에 중첩 Y.Text 초안에 쓰기(승격) → 루트로 복사하지 않으므로 중복 없음
  const peer = new Y.Doc();
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
  writeCodeModeSharedDraftTextMerged(doc, 'Table 회원 {\n  수량\n  비고\n}', 'Table 회원 {\n  수량\n}', null, false, false, 'a');
  writeCodeModeSharedDraftTextMerged(peer, '// p\nTable 회원 {\n  수량\n}', 'Table 회원 {\n  수량\n}', null, false, false, 'b');
  sync(doc, peer);
  const merged = readCodeModeSharedDraftText(doc);
  assert.equal(merged, readCodeModeSharedDraftText(peer));
  assert.equal((merged.match(/Table 회원/g) ?? []).length, 1, '테이블 선언이 두 번 나타나지 않는다');
  doc.destroy();
  peer.destroy();
});
