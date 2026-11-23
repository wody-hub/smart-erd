/**
 * 리뷰 3(astra-writer3): 규칙 T의 일관 적용.
 * 1. 비교 대상은 텍스트에 적힌 값 vs 적용 후 화면값 (무편집 재적용은 무변경)
 * 2. 저장 termId·해제 표식이 없는 추론 항목의 타입 수정은 해제 표식과 함께 승인 (termId만 R2 거절)
 * 5. FK: 화면명 기준 이름 충돌 회피, 미확인 사전 보류, 폐기 부모의 보이는(동결) 타입
 * 6. 미확인 사전 + 화면명이 사전에 달린 기존 테이블 → 가져오기 보류
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as Y from 'yjs';
import {
  buildApprovedDiffPlan,
  planImportedSchemaWrite,
  planParsedSchemaWrite,
  writeFkRelation,
} from '../../src/collaboration/plugins/erd/erd-dictionary-writer.js';
import { ErdDocumentMutationApplier } from '../../src/collaboration/plugins/erd/erd-document-mutation-applier.js';
import { YjsSharedDocumentEngine } from '../../src/collaboration/core/engines/yjs-shared-document-engine.js';
import { migrateJsonToYDoc, yDocToJson } from '../../src/collaboration/yjsBridge.js';
import {
  createDictionaryProjectionSource,
  projectNodesForOutput,
  projectTableData,
} from '../../src/lib/dictionary-projection.js';
import { findDdlNameCollisions, generateDdl } from '../../src/lib/ddl-generator.js';
import { parseDdl } from '../../src/lib/ddl-parser.js';
import { parseDsl } from '../../src/lib/dsl-parser.js';
import { applyDiffToYDoc } from '../../src/lib/erd-diff-apply.js';
import { buildWordMatchIndex } from '../../src/lib/word-composition.js';
import type { Domain, RetiredTerm, Term, Word } from '../../src/types/dictionary.js';
import type { TableNode, TableNodeData } from '../../src/types/erd.js';

/** 테스트 용어. @param id ID @param logicalName 논리명 @param physicalName 물리명 @param domainId 도메인 @returns 용어 */
function term(
  id: number,
  logicalName: string,
  physicalName: string,
  domainId: number | null,
): Term {
  return {
    id,
    logicalName,
    physicalName,
    domainId,
    description: null,
    teamId: 1,
    dictionarySetId: 7,
    domainLogicalName: null,
    createdAt: '',
    updatedAt: '',
  };
}
const DOMAIN: Domain = {
  id: 12,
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
const RETIRED: RetiredTerm = {
  id: 40,
  logicalName: '옛 번호',
  physicalName: 'old_no',
  domainId: 12,
  domainLogicalName: '번호형',
  physicalType: 'INT',
  description: null,
  retiredAt: '',
  retiredSetVersion: 3,
};
const TERMS = [
  term(21, '번호', 'id', 12),
  term(30, '주문', 'orders', null),
  term(31, '부모 번호', 'parent_id', 12),
];
const WORDS: Word[] = [
  ['번호', 'id'],
  ['주문', 'orders'],
  ['부모', 'parent'],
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
const TEXT_DOMAIN: Domain = { ...DOMAIN, id: 13, logicalName: '문자형', physicalType: 'TEXT' };
const SOURCE = createDictionaryProjectionSource({
  terms: TERMS,
  domains: [DOMAIN, TEXT_DOMAIN],
  words: WORDS,
  retiredTerms: [RETIRED],
});
const project = (data: TableNodeData) => projectTableData(data, SOURCE);
const DICT = {
  termByName: new Map(TERMS.map((item) => [item.logicalName, item])),
  domainByName: new Map([[DOMAIN.logicalName, DOMAIN]]),
  domainById: new Map([[DOMAIN.id, DOMAIN]]),
  wordMatchIndex: buildWordMatchIndex(WORDS),
};

/** 추론 연결 테이블(저장명 주문 → 화면 orders)과 추론 연결 컬럼(번호 → id BIGINT), 저장 termId·표식 없음 */
const INFERRED: TableNode[] = [
  {
    id: 't',
    type: 'table',
    position: { x: 0, y: 0 },
    data: {
      label: '주문',
      logicalTableName: '주문',
      columns: [{ id: 'c', name: '번호', type: 'VARCHAR(255)', logicalName: '번호' }],
    },
  },
];

/**
 * 문서로 생성한 DDL을 파싱한 기준선 (편집기가 문서와 맞춰졌을 때의 텍스트).
 *
 * @param nodes 문서
 * @returns 기준선 파싱 결과
 */
function generatedBaseline(nodes: TableNode[]) {
  return parseDdl(
    generateDdl(projectNodesForOutput(nodes, project), [], 'postgresql'),
    'postgresql',
  );
}

test('항목 1: 추론 테이블에서 내보낸 DDL을 그대로 재적용하면 아무것도 바꾸지 않는다 (표식·개명 없음)', async () => {
  const shownBefore = project(INFERRED[0].data);
  assert.deepEqual([shownBefore.label, shownBefore.columns[0].name], ['orders', 'id']);
  const ddl = generateDdl(projectNodesForOutput(INFERRED, project), [], 'postgresql');
  const plan = planParsedSchemaWrite(await parseDdl(ddl, 'postgresql'), INFERRED, project);
  assert.equal(plan.violation, undefined);
  const [table] = plan.result.tables;
  assert.equal(table.tableTermUnlinked, undefined);
  assert.equal(table.name, '주문', '저장명 승계');
  assert.equal(table.columns[0].termUnlinked, undefined);
  assert.equal(table.columns[0].name, '번호');
});

test('항목 2: 추론 컬럼(저장 termId 없음)의 DDL id TEXT·DSL 번호 ::TEXT는 해제 표식과 함께 승인된다', async () => {
  const ddl = generateDdl(projectNodesForOutput(INFERRED, project), [], 'postgresql').replace(
    '"id" BIGINT',
    '"id" TEXT',
  );
  const ddlPlan = planParsedSchemaWrite(
    await parseDdl(ddl, 'postgresql'),
    INFERRED,
    project,
    await generatedBaseline(INFERRED),
  );
  assert.equal(ddlPlan.violation, undefined);
  const ddlColumn = ddlPlan.result.tables[0].columns[0];
  assert.deepEqual([ddlColumn.name, ddlColumn.type, ddlColumn.termUnlinked], ['id', 'TEXT', true]);

  const dsl = parseDsl('Table 주문 {\n  번호 ::TEXT\n}', DICT).result;
  const dslPlan = planParsedSchemaWrite(
    dsl,
    INFERRED,
    project,
    parseDsl('Table 주문 {\n  번호\n}', DICT).result,
  );
  assert.equal(dslPlan.violation, undefined);
  const dslColumn = dslPlan.result.tables[0].columns[0];
  assert.deepEqual([dslColumn.name, dslColumn.type, dslColumn.termUnlinked], ['id', 'TEXT', true]);

  // 대조군: 저장 termId(명시 연결)는 R2 거절
  const explicit: TableNode[] = [
    {
      ...INFERRED[0],
      data: {
        ...INFERRED[0].data,
        columns: [{ ...INFERRED[0].data.columns[0], termId: 21 }],
      },
    },
  ];
  assert.equal(
    planParsedSchemaWrite(
      await parseDdl(ddl, 'postgresql'),
      explicit,
      project,
      await generatedBaseline(explicit),
    ).violation?.reason,
    'type-override',
  );
});

/**
 * FK를 작성기 → 적용기로 만들고 자식 화면 컬럼을 돌려준다.
 *
 * @param nodes 문서
 * @returns 자식 화면 [이름, 타입]과 충돌 목록
 */
function createFk(nodes: TableNode[]) {
  const doc = new Y.Doc();
  migrateJsonToYDoc(doc, JSON.stringify({ nodes, edges: [] }), 'test');
  const decision = writeFkRelation(
    'p',
    project(nodes[0].data),
    'c',
    nodes[1].data,
    'non-identifying',
    project,
    true,
  );
  assert.equal(decision.status, 'write');
  if (decision.status !== 'write') throw new Error('rejected');
  const applied = new ErdDocumentMutationApplier(new YjsSharedDocumentEngine(doc)).apply({
    key: 'edge:add-fk-relation',
    payload: { ...decision.value },
    affectedScopes: [],
  });
  assert.equal(applied.applied, true);
  const projected = projectNodesForOutput(
    (JSON.parse(yDocToJson(doc)) as { nodes: TableNode[] }).nodes,
    project,
  );
  doc.destroy();
  return {
    child: projected
      .find((node) => node.id === 'c')!
      .data.columns.map((column) => [column.name, column.type]),
    collisions: findDdlNameCollisions(projected, 'postgresql'),
  };
}

test('항목 5a: FK 이름은 자식의 화면명(저장명 부모번호 → 화면 parent_id)과도 겹치지 않는다', () => {
  const { child, collisions } = createFk([
    {
      id: 'p',
      type: 'table',
      position: { x: 0, y: 0 },
      data: { label: 'parent', columns: [{ id: 'pk', name: 'id', type: 'BIGINT', pk: true }] },
    },
    {
      id: 'c',
      type: 'table',
      position: { x: 300, y: 0 },
      data: {
        label: 'child',
        columns: [{ id: 'x', name: '부모번호', type: 'BIGINT', logicalName: '부모 번호' }],
      },
    },
  ]);
  assert.equal(child[0][0], 'parent_id');
  assert.notEqual(child[1][0], 'parent_id');
  assert.deepEqual(collisions, []);
});

test('항목 5b: 미확인 사전에서 논리명 있는 부모 PK로는 FK를 만들지 않는다 (I3, 보류)', () => {
  const parent: TableNodeData = {
    label: 'parent',
    columns: [
      { id: 'pk', name: 'my_id', type: 'TEXT', pk: true, logicalName: '번호', termUnlinked: true },
    ],
  };
  const decision = writeFkRelation(
    'p',
    project(parent),
    'c',
    { label: 'child', columns: [] },
    'non-identifying',
    project,
    false,
  );
  assert.equal(decision.status, 'reject');
  // 논리명 없는 PK는 사전과 무관하므로 미확인이어도 만든다
  const plain = writeFkRelation(
    'p',
    project({ label: 'parent', columns: [{ id: 'pk', name: 'k', type: 'INT', pk: true }] }),
    'c',
    { label: 'child', columns: [] },
    'non-identifying',
    project,
    false,
  );
  assert.equal(plain.status, 'write');
});

test('항목 5c: 폐기 부모의 동결 타입 INT를 자식도 그대로 보인다 (현재 도메인 BIGINT로 바뀌지 않음)', () => {
  const nodes: TableNode[] = [
    {
      id: 'p',
      type: 'table',
      position: { x: 0, y: 0 },
      data: {
        label: 'parent',
        columns: [{ id: 'pk', name: 'x', type: 'VARCHAR(1)', pk: true, termId: 40 }],
      },
    },
    { id: 'c', type: 'table', position: { x: 300, y: 0 }, data: { label: 'child', columns: [] } },
  ];
  const parentView = project(nodes[0].data).columns[0];
  assert.deepEqual([parentView.link, parentView.type], ['retired', 'INT']);
  const { child } = createFk(nodes);
  assert.deepEqual(child, [['parent_old_no', 'INT']]);
});

test('항목 6: 미확인 사전에서는 화면명이 사전에 달린 기존 테이블이 있으면 무주석 가져오기도 보류한다', async () => {
  const ddl = await parseDdl('CREATE TABLE orders (a INT);', 'postgresql');
  assert.equal(
    planImportedSchemaWrite(ddl, INFERRED, project, false).violation?.reason,
    'dictionary-unverified',
  );
  const plainDoc: TableNode[] = [
    { id: 'y', type: 'table', position: { x: 0, y: 0 }, data: { label: 'misc', columns: [] } },
  ];
  assert.ok(planImportedSchemaWrite(ddl, plainDoc, project, false).approved);
  // 확인된 사전에서는 화면명 충돌로 거절한다(기존 동작)
  assert.equal(
    planImportedSchemaWrite(ddl, INFERRED, project, true).violation?.reason,
    'duplicate-name',
  );
});

/**
 * 승인 결과를 증분 적용하고 화면 노드를 돌려준다.
 *
 * @param nodes 현재 문서
 * @param ddl   DDL 원문
 * @returns 화면 노드
 */
async function applyShown(nodes: TableNode[], ddl: string) {
  const plan = planParsedSchemaWrite(
    await parseDdl(ddl, 'postgresql'),
    nodes,
    project,
    await generatedBaseline(nodes),
  );
  assert.equal(plan.violation, undefined);
  assert.ok(plan.approved);
  const doc = new Y.Doc();
  migrateJsonToYDoc(doc, JSON.stringify({ nodes, edges: [] }), 'test');
  applyDiffToYDoc(doc, buildApprovedDiffPlan(plan.approved, nodes, []));
  const shown = projectNodesForOutput(
    (JSON.parse(yDocToJson(doc)) as { nodes: TableNode[] }).nodes,
    project,
  );
  doc.destroy();
  return shown;
}

test('리뷰 4 항목 3: 주석을 미등록 논리명으로 바꿔 추론이 풀려도 DDL에 적힌 orders.id TEXT가 보인다', async () => {
  const ddl = generateDdl(projectNodesForOutput(INFERRED, project), [], 'postgresql')
    .replace('"id" BIGINT', '"id" TEXT')
    .replace(/IS '주문'/, "IS '미등록 표'")
    .replace(/IS '번호'/, "IS '미등록 열'");
  const [table] = await applyShown(INFERRED, ddl);
  assert.equal(table.data.label, 'orders');
  assert.deepEqual(
    table.data.columns.map((column) => [column.name, column.type]),
    [['id', 'TEXT']],
  );
});

test('리뷰 4 항목 4: 사전에서 사라진 저장 termId + 같은 논리명의 다른 용어 추론이어도 적힌 id TEXT가 보인다', async () => {
  const dangling: TableNode[] = [
    {
      id: 't',
      type: 'table',
      position: { x: 0, y: 0 },
      data: {
        label: 't',
        columns: [{ id: 'c', name: 'old', type: 'INT', logicalName: '번호', termId: 99 }],
      },
    },
  ];
  assert.equal(project(dangling[0].data).columns[0].link, 'inferred');
  const [table] = await applyShown(dangling, 'CREATE TABLE t (id TEXT);');
  assert.deepEqual(
    table.data.columns.map((column) => [column.name, column.type]),
    [['id', 'TEXT']],
  );
});

test('리뷰 4 항목 5a: 미확인 사전에서 자식에 추론 가능한 컬럼이 있으면 일반 부모 PK여도 FK를 보류한다', () => {
  const decision = writeFkRelation(
    'p',
    project({ label: 'parent', columns: [{ id: 'pk', name: 'id', type: 'BIGINT', pk: true }] }),
    'c',
    {
      label: 'child',
      columns: [{ id: 'x', name: '부모번호', type: 'BIGINT', logicalName: '부모 번호' }],
    },
    'non-identifying',
    project,
    false,
  );
  assert.equal(decision.status, 'reject');
});

test('리뷰 4 항목 5b: FK 이름 충돌 회피는 대소문자를 무시한다 (PARENT_ID 옆에 parent_id를 만들지 않음)', () => {
  const { child, collisions } = createFk([
    {
      id: 'p',
      type: 'table',
      position: { x: 0, y: 0 },
      data: { label: 'parent', columns: [{ id: 'pk', name: 'id', type: 'BIGINT', pk: true }] },
    },
    {
      id: 'c',
      type: 'table',
      position: { x: 300, y: 0 },
      data: { label: 'child', columns: [{ id: 'x', name: 'PARENT_ID', type: 'BIGINT' }] },
    },
  ]);
  assert.deepEqual(
    child.map(([name]) => name),
    ['PARENT_ID', 'parent_id_1'],
  );
  assert.deepEqual(collisions, []);
});

/**
 * DDL을 증분 적용한 뒤 저장·화면 컬럼과 사라질 참조를 돌려준다.
 *
 * @param nodes 현재 문서
 * @param ddl   DDL 원문
 * @returns 저장 컬럼, 화면 [이름, 타입], 사라질 상태
 */
async function applyStored(nodes: TableNode[], ddl: string) {
  const plan = planParsedSchemaWrite(
    await parseDdl(ddl, 'postgresql'),
    nodes,
    project,
    await generatedBaseline(nodes),
  );
  assert.equal(plan.violation, undefined);
  assert.ok(plan.approved);
  const doc = new Y.Doc();
  migrateJsonToYDoc(doc, JSON.stringify({ nodes, edges: [] }), 'test');
  applyDiffToYDoc(doc, buildApprovedDiffPlan(plan.approved, nodes, []));
  const stored = (JSON.parse(yDocToJson(doc)) as { nodes: TableNode[] }).nodes;
  doc.destroy();
  return {
    stored: stored[0].data.columns[0],
    shown: projectNodesForOutput(stored, project)[0].data.columns.map((c) => [c.name, c.type]),
    lostState: plan.lostState,
  };
}

/**
 * 컬럼 하나짜리 테이블 문서.
 *
 * @param column 저장 컬럼
 * @returns 문서
 */
function oneColumn(column: TableNode['data']['columns'][number]): TableNode[] {
  return [
    { id: 't', type: 'table', position: { x: 0, y: 0 }, data: { label: 't', columns: [column] } },
  ];
}

test('리뷰 5 항목 2: 사전에 없는 저장 termId는 참조 없음(계약) — 규칙 T로 승인하고 죽은 termId를 정리한다 (표식과 공존 없음)', async () => {
  const { stored, shown, lostState } = await applyStored(
    oneColumn({ id: 'c', name: 'old', type: 'INT', logicalName: '번호', termId: 99 }),
    // 주석을 남긴다: 주석을 지우면 논리명을 비운 사용자 변경이다(리뷰 14) — 여기서는 같은 논리명의 추론을 본다.
    "CREATE TABLE t (id TEXT);\nCOMMENT ON COLUMN t.id IS '번호';",
  );
  assert.deepEqual(shown, [['id', 'TEXT']]);
  assert.equal(lostState.references, 1, '정리한 죽은 참조는 적용 확인에 집계한다');
  assert.equal(stored.termId, undefined, '죽은 termId 정리');
  assert.equal(stored.termUnlinked, true);
});

test('리뷰 5 항목 3: 주석만 다른 BIGINT 용어로 바꾸면, 화면 타입을 바꾸는 남은 도메인(TEXT)은 정리해 id BIGINT가 보인다', async () => {
  const { stored, shown } = await applyStored(
    oneColumn({ id: 'c', name: 'id', type: 'TEXT', logicalName: '번호', domainId: 13 }),
    "CREATE TABLE t (id BIGINT);\nCOMMENT ON COLUMN t.id IS '부모 번호';",
  );
  assert.deepEqual(shown, [['id', 'BIGINT']]);
  assert.equal(stored.termUnlinked, true);
  assert.equal(stored.domainId, undefined);
});

test('리뷰 5 항목 4: 해제 표식만으로 화면값이 보존되면 도메인은 남긴다 (불필요한 참조 소실 없음)', async () => {
  const { stored, shown, lostState } = await applyStored(
    oneColumn({ id: 'c', name: 'user_no', type: 'TEXT', domainId: 13 }),
    "CREATE TABLE t (user_no TEXT);\nCOMMENT ON COLUMN t.user_no IS '번호';",
  );
  assert.deepEqual(shown, [['user_no', 'TEXT']]);
  assert.equal(stored.termUnlinked, true);
  assert.equal(stored.domainId, 13);
  assert.deepEqual(lostState, { references: 0, unlinkMarkers: 0 });
});
