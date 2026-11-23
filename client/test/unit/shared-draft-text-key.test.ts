import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as Y from 'yjs';
import {
  deriveSharedSchemaDraftStructure,
  hasSharedSchemaDraftContent,
  readSharedSchemaDraftSnapshot,
  writeSharedSchemaDraftSnapshot,
  getSharedSchemaDraftMap,
} from '../../src/lib/shared-schema-draft.js';
import { replaceCodeModeSharedDraftText } from '../../src/lib/code-mode-shared-draft.js';
import { buildWordMatchIndex } from '../../src/lib/word-composition.js';
import type { DslDictionary } from '../../src/lib/dsl-parser.js';
import type { Domain, Term, Word } from '../../src/types/dictionary.js';

/** 사전 v1/v2. @param physicalType 수량 도메인 타입 @returns DSL 사전 */
function dictionary(physicalType: string): DslDictionary {
  const domain = { id: 11, logicalName: '수량', physicalType } as Domain;
  const term = { id: 2, logicalName: '수량', physicalName: 'qty', domainId: 11 } as Term;
  const words = [
    { id: 1, logicalName: '수량', physicalName: 'qty' },
    { id: 2, logicalName: '회원', physicalName: 'mbr' },
    { id: 3, logicalName: '비고', physicalName: 'memo' },
  ] as Word[];
  return {
    termByName: new Map([[term.logicalName, term]]),
    domainByName: new Map([[domain.logicalName, domain]]),
    domainById: new Map([[domain.id, domain]]),
    wordMatchIndex: buildWordMatchIndex(words),
  };
}
const BASE = {
  mode: 'dsl' as const,
  baselineRevision: 'r1',
  schemaHash: null,
  tables: [],
  relations: [],
  positions: {},
  isIntentionalBlank: false,
  isConfirmedBlank: false,
};

test('B (Sol 공백 3): 초안은 원문만 저장하고 구조는 현재 사전으로 파생한다 — 사전 변경은 쓰기 0, 병합 원문이 구조다', () => {
  const doc = new Y.Doc();
  replaceCodeModeSharedDraftText(doc, 'Table 회원 {\n  수량\n}', 'user');
  let updates = 0;
  doc.on('update', () => updates++);
  assert.equal(writeSharedSchemaDraftSnapshot(doc, { ...BASE, sourceText: 'x' }, 'u'), true);
  assert.equal(updates, 1);
  const stored = readSharedSchemaDraftSnapshot(doc);
  assert.deepEqual(stored.tables, [], '구조를 저장하지 않는다');
  assert.equal(getSharedSchemaDraftMap(doc).has('tables'), false);
  assert.equal(hasSharedSchemaDraftContent(stored), true, '원문이 있으면 초안이다');
  // 사전 v1 → v2: 파생 구조만 바뀌고 문서는 그대로
  assert.equal(deriveSharedSchemaDraftStructure(stored, dictionary('INT')).tables[0].columns[0].type, 'INT');
  assert.equal(deriveSharedSchemaDraftStructure(stored, dictionary('BIGINT')).tables[0].columns[0].type, 'BIGINT');
  assert.equal(writeSharedSchemaDraftSnapshot(doc, { ...BASE, sourceText: 'x' }, 'u'), false);
  assert.equal(updates, 1, '사전 변경만으로는 쓰기 0');
  // 두 협업자의 서로 다른 컬럼 추가 병합 → 구조는 병합 원문에서
  const peer = new Y.Doc();
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
  replaceCodeModeSharedDraftText(doc, 'Table 회원 {\n  수량\n  비고\n}', 'a');
  replaceCodeModeSharedDraftText(peer, 'Table 회원 {\n  수량\n}\nTable 비고 {\n  수량\n}', 'b');
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
  const merged = readSharedSchemaDraftSnapshot(doc);
  assert.equal(merged.text, readSharedSchemaDraftSnapshot(peer).text, '양쪽 원문 일치');
  const structure = deriveSharedSchemaDraftStructure(merged, dictionary('INT'));
  assert.equal(structure.tables.length >= 1, true);
  assert.deepEqual(structure, deriveSharedSchemaDraftStructure(readSharedSchemaDraftSnapshot(peer), dictionary('INT')));
  doc.destroy();
  peer.destroy();
});

test('B 읽기 호환: 원문 없는 구형 초안은 저장 구조를 쓰고, 사용자가 실제로 쓰기 전에는 구조 필드를 건드리지 않는다', () => {
  const doc = new Y.Doc();
  const map = getSharedSchemaDraftMap(doc);
  doc.transact(() => {
    map.set('mode', 'dsl');
    map.set('tables', JSON.stringify([{ name: 'legacy', columns: [] }]));
    map.set('relations', '[]');
    map.set('schemaHash', 'h-legacy');
  }, 'legacy');
  const legacy = readSharedSchemaDraftSnapshot(doc);
  assert.equal(hasSharedSchemaDraftContent(legacy), true);
  assert.deepEqual(deriveSharedSchemaDraftStructure(legacy, dictionary('INT')).tables, [{ name: 'legacy', columns: [] }]);
  let updates = 0;
  doc.on('update', () => updates++);
  // 사전 변경 등 파생 입력만 바뀐 호출: 쓰기 0, 구조 유지
  assert.equal(writeSharedSchemaDraftSnapshot(doc, { ...BASE, baselineRevision: null, schemaHash: 'h2' }, 'u'), false);
  assert.equal(updates, 0);
  assert.equal(map.has('tables'), true);
  // 사용자가 실제로 편집(원문 권위): 구형 구조 필드를 지운다
  replaceCodeModeSharedDraftText(doc, 'Table 회원 {\n  수량\n}', 'user');
  assert.equal(writeSharedSchemaDraftSnapshot(doc, { ...BASE, baselineRevision: null, sourceText: 'x', clearLegacyStructure: true }, 'u'), true);
  assert.equal(map.has('tables'), false);
  assert.equal(deriveSharedSchemaDraftStructure(readSharedSchemaDraftSnapshot(doc), dictionary('INT')).tables[0].name, 'mbr');
  doc.destroy();
});
