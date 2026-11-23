/**
 * [C2] 공유 초안 쓰기는 사용자 입력에 연결한다 (I1: 사전 변경만으로 쓰기 없음).
 * [C3] 공유 초안 복원은 생략된 도메인·타입을 명시 입력으로 승격하지 않는다 (I2, `domainExplicit`·`typeExplicit` 보존).
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import {
  buildSharedDraftWriteKey,
  decideSharedDraftWrite,
} from '../../src/lib/shared-draft-write-key.js';
import { generateDslFromSharedSchemaDraftSnapshot } from '../../src/lib/shared-draft-dsl-restore.js';
import { parseDsl, type DslDictionary } from '../../src/lib/dsl-parser.js';
import { planParsedSchemaWrite } from '../../src/collaboration/plugins/erd/erd-dictionary-writer.js';
import {
  createDictionaryProjectionSource,
  projectTableData,
} from '../../src/lib/dictionary-projection.js';
import { buildWordMatchIndex } from '../../src/lib/word-composition.js';
import type { SharedSchemaDraftSnapshot } from '../../src/lib/shared-schema-draft.js';
import type { Domain, Term, Word } from '../../src/types/dictionary.js';
import type { TableNodeData } from '../../src/types/erd.js';

const FIELDS = {
  baselineRevision: 'r1',
  positions: {},
  isIntentionalBlank: false,
  isConfirmedBlank: false,
};

test('C2: 오류로 막힌 입력은 예약을 소모한다 — 원문 그대로 사전 등록으로 오류가 풀려도 쓰지 않는다', () => {
  const text = 'Table 회원 {\n  미등록 용어\n}';
  const key = buildSharedDraftWriteKey(text, FIELDS);
  // 사용자가 입력 → 유휴 저장 시점에 오류(미등록 용어)로 스냅샷 없음
  const blocked = decideSharedDraftWrite({
    inputKey: key,
    lastConsumedInputKey: null,
    parsePending: false,
    snapshotReady: false,
  });
  assert.equal(blocked.decision, 'blocked');
  // 다른 탭에서 용어 등록 → 같은 원문이 오류 없이 파싱됨 (사용자 입력 없음)
  const afterRegistration = decideSharedDraftWrite({
    inputKey: key,
    lastConsumedInputKey: blocked.consumedInputKey,
    parsePending: false,
    snapshotReady: true,
  });
  assert.equal(afterRegistration.decision, 'no-new-input', '사전 변경만으로는 쓰기 0');
  // 사용자가 다시 입력하면 쓴다
  const edited = decideSharedDraftWrite({
    inputKey: buildSharedDraftWriteKey(`${text}\n`, FIELDS),
    lastConsumedInputKey: afterRegistration.consumedInputKey,
    parsePending: false,
    snapshotReady: true,
  });
  assert.equal(edited.decision, 'write');
});

test('C2: 파싱이 아직 끝나지 않은 입력은 예약을 유지해 파싱 뒤 한 번 쓴다 (입력 유실 없음)', () => {
  const key = buildSharedDraftWriteKey('Table 회원 {\n  이름\n}', FIELDS);
  const pending = decideSharedDraftWrite({
    inputKey: key,
    lastConsumedInputKey: null,
    parsePending: true,
    snapshotReady: false,
  });
  assert.equal(pending.decision, 'wait-parse');
  assert.equal(pending.consumedInputKey, null);
  const parsed = decideSharedDraftWrite({
    inputKey: key,
    lastConsumedInputKey: pending.consumedInputKey,
    parsePending: false,
    snapshotReady: true,
  });
  assert.equal(parsed.decision, 'write');
  assert.equal(
    decideSharedDraftWrite({
      inputKey: key,
      lastConsumedInputKey: parsed.consumedInputKey,
      parsePending: false,
      snapshotReady: true,
    }).decision,
    'no-new-input',
  );
});

test('C2: 패널은 스냅샷을 만들기 전에 사용자 입력 게이트를 거치고, 공유 초안 복원 시 입력 키를 소모한다', () => {
  const panel = readFileSync('src/components/erd/DslCodeEditorPanel.tsx', 'utf8');
  const flush = panel.slice(panel.indexOf('const flushSharedSchemaDraftImmediately'));
  assert.ok(
    flush.indexOf('decideSharedDraftWrite(') < flush.indexOf('writeSharedSchemaDraftSnapshot('),
  );
  assert.equal(
    (panel.match(/lastSharedDraftWriteKeyRef\.current = buildSharedDraftInputKey\(/g) ?? []).length,
    3,
    '공유 초안 복원 세 경로(원문·구조·늦은 원문) 모두 복원 입력을 소모한다',
  );
});

const NUMBER_DOMAIN: Domain = {
  id: 11,
  logicalName: '번호형',
  domainGroup: null,
  domainClassification: null,
  dataType: null,
  dataLength: null,
  dataScale: null,
  physicalType: 'BIGINT',
  description: null,
  teamId: 1,
  dictionarySetId: 7,
  createdAt: '',
  updatedAt: '',
};
const NUMBER_TERM: Term = {
  id: 21,
  logicalName: '번호',
  physicalName: 'no',
  domainId: 11,
  description: null,
  teamId: 1,
  dictionarySetId: 7,
  domainLogicalName: '번호형',
  createdAt: '',
  updatedAt: '',
};
const WORDS: Word[] = [
  ['주문', 'ord'],
  ['수량', 'qty'],
  ['비고', 'rmk'],
  ['번호', 'no'],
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
const ORDER_TERM: Term = {
  ...NUMBER_TERM,
  id: 30,
  logicalName: '주문',
  physicalName: 'ord',
  domainId: null,
  domainLogicalName: null,
};
const DICT: DslDictionary = {
  termByName: new Map([NUMBER_TERM, ORDER_TERM].map((item) => [item.logicalName, item])),
  domainByName: new Map([[NUMBER_DOMAIN.logicalName, NUMBER_DOMAIN]]),
  domainById: new Map([[NUMBER_DOMAIN.id, NUMBER_DOMAIN]]),
  wordMatchIndex: buildWordMatchIndex(WORDS),
};
const SOURCE = createDictionaryProjectionSource({
  terms: [NUMBER_TERM, ORDER_TERM],
  domains: [NUMBER_DOMAIN],
  words: WORDS,
  retiredTerms: [],
});
const project = (data: TableNodeData) => projectTableData(data, SOURCE);

/**
 * DSL 원문을 파싱해 구조 초안 스냅샷을 만든다 (패널의 초안 쓰기와 같은 필드).
 *
 * @param text DSL 원문
 * @returns 구조 초안 스냅샷
 */
function draftOf(text: string): SharedSchemaDraftSnapshot {
  const parsed = parseDsl(text, DICT).result;
  assert.deepEqual(parsed.errors, []);
  return {
    mode: 'dsl',
    baselineRevision: 'r1',
    schemaHash: 'h',
    tables: parsed.tables,
    relations: parsed.relations,
    positions: {},
    isIntentionalBlank: false,
    isConfirmedBlank: false,
    updatedAt: 0,
  };
}

/**
 * 초안 복원 → 재파싱 → 작성기 판정까지 돌려 새 컬럼의 저장 도메인·타입을 돌려준다.
 *
 * @param text 처음 입력한 DSL 원문
 * @returns 복원 원문과 저장될 첫 컬럼
 */
function restoreAndApply(text: string) {
  const restored = generateDslFromSharedSchemaDraftSnapshot(draftOf(text), {
    projectTable: project,
    findTermById: SOURCE.findTermById,
    findDomainById: SOURCE.findDomainById,
  });
  const plan = planParsedSchemaWrite(parseDsl(restored, DICT).result, [], project);
  assert.equal(plan.violation, undefined);
  return { restored, column: plan.result.tables[0].columns[0] };
}

test('C3: 생략한 도메인은 초안 복원 후에도 생략돼 저장 domainId가 생기지 않는다', () => {
  const direct = planParsedSchemaWrite(
    parseDsl('Table 주문 {\n  번호\n}', DICT).result,
    [],
    project,
  ).result.tables[0].columns[0];
  assert.equal(direct.domainId, undefined, '바로 적용하면 domainId 없음');
  const { restored, column } = restoreAndApply('Table 주문 {\n  번호\n}');
  assert.doesNotMatch(restored, /:번호형/, '복원 원문에 사용자가 쓰지 않은 :도메인이 없다');
  assert.equal(column.domainId, undefined, '복원 후 적용해도 domainId 없음');
});

test('C3: 명시한 도메인·타입은 복원 후에도 그대로 명시된다', () => {
  assert.equal(restoreAndApply('Table 주문 {\n  번호 :번호형\n}').column.domainId, 11);
  const typed = restoreAndApply('Table 주문 {\n  주문 ::TEXT\n}');
  assert.match(typed.restored, /::TEXT/);
  assert.equal(typed.column.type, 'TEXT');
});

test('C3 구형 초안: 명시 여부 표식이 없는 dev 구조 초안도 사용자가 쓴 ::타입은 dev처럼 보존한다', () => {
  const snapshot = draftOf('Table 주문 {\n  주문 ::TEXT\n}');
  // dev 파서가 만든 초안에는 typeExplicit·domainExplicit 표식이 없다
  const legacy = {
    ...snapshot,
    tables: snapshot.tables.map((table) => ({
      ...table,
      columns: table.columns.map(({ typeExplicit: _t, domainExplicit: _d, ...column }) => column),
    })),
  };
  const restored = generateDslFromSharedSchemaDraftSnapshot(legacy, {
    projectTable: project,
    findTermById: SOURCE.findTermById,
    findDomainById: SOURCE.findDomainById,
  });
  assert.match(restored, /::TEXT/);
  const plan = planParsedSchemaWrite(parseDsl(restored, DICT).result, [], project);
  assert.equal(plan.result.tables[0].columns[0].type, 'TEXT');
  // 구형 초안의 용어 파생 도메인(용어 도메인과 같음)은 여전히 승격하지 않는다
  const derived = draftOf('Table 주문 {\n  번호\n}');
  const restoredDerived = generateDslFromSharedSchemaDraftSnapshot(derived, {
    projectTable: project,
    findTermById: SOURCE.findTermById,
    findDomainById: SOURCE.findDomainById,
  });
  assert.doesNotMatch(restoredDerived, /:번호형/);
});
