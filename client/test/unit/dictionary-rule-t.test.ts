/**
 * 규칙 T — 텍스트·사용자가 명시한 값이 읽기 시 추론보다 우선한다 (astra-writer2).
 * 새로 쓰는(또는 R2로 승계하지 않는) 항목의 이름·타입이 읽기 시 자동 연결로 다르게 보이면 거절하지 않고
 * 해제 표식을 함께 기록한다. 명시 연결(저장 termId)의 사전 소유 필드 변경은 R2로 거절한다.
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
import {
  getEdgesMap,
  getTablesMap,
  migrateJsonToYDoc,
  yDocToJson,
} from '../../src/collaboration/yjsBridge.js';
import {
  createDictionaryProjectionSource,
  projectNodesForOutput,
  projectTableData,
} from '../../src/lib/dictionary-projection.js';
import { findDdlNameCollisions, generateDdl } from '../../src/lib/ddl-generator.js';
import { parseDdl, type DdlParseResult } from '../../src/lib/ddl-parser.js';
import { parseDsl } from '../../src/lib/dsl-parser.js';
import { populateFromDdl } from '../../src/lib/erd-ddl-yjs-utils.js';
import { applyDiffToYDoc } from '../../src/lib/erd-diff-apply.js';
import { buildWordMatchIndex } from '../../src/lib/word-composition.js';
import type { Domain, Term, Word } from '../../src/types/dictionary.js';
import type { TableNode, TableNodeData } from '../../src/types/erd.js';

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
const TERM: Term = {
  id: 21,
  logicalName: '번호',
  physicalName: 'id',
  domainId: 12,
  description: null,
  teamId: 1,
  dictionarySetId: 7,
  domainLogicalName: '번호형',
  createdAt: '',
  updatedAt: '',
};
const TABLE_TERM: Term = {
  ...TERM,
  id: 30,
  logicalName: '주문',
  physicalName: 'orders',
  domainId: null,
};
const WORDS: Word[] = [
  ['번호', 'id'],
  ['주문', 'orders'],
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
const SOURCE = createDictionaryProjectionSource({
  terms: [TERM, TABLE_TERM],
  domains: [DOMAIN],
  words: WORDS,
  retiredTerms: [],
});
const project = (data: TableNodeData) => projectTableData(data, SOURCE);

/**
 * 저장 노드를 읽는다.
 *
 * @param doc 문서
 * @returns 저장 노드
 */
function nodesOf(doc: Y.Doc): TableNode[] {
  return (JSON.parse(yDocToJson(doc)) as { nodes: TableNode[] }).nodes;
}

/**
 * 화면(투영) 컬럼 [이름, 타입] 목록.
 *
 * @param nodes 저장 노드
 * @returns 테이블별 [이름, 타입]
 */
function shown(nodes: TableNode[]): [string, string][][] {
  return projectNodesForOutput(nodes, project).map((node) =>
    node.data.columns.map((column) => [column.name, column.type]),
  );
}

/** 연결 해제한 `old_code TEXT`(논리명 번호)를 가진 문서 */
const UNLINKED: TableNode[] = [
  {
    id: 't',
    type: 'table',
    position: { x: 0, y: 0 },
    data: {
      label: 't',
      columns: [
        { id: 'c', name: 'old_code', type: 'TEXT', logicalName: '번호', termUnlinked: true },
      ],
    },
  },
];

test('규칙 T [R]: 직접 내보낸 DDL(해제 컬럼 + 논리명 주석)을 다시 가져오면 해제 표식과 함께 그대로 들어간다', async () => {
  const ddl = generateDdl(projectNodesForOutput(UNLINKED, project), [], 'postgresql');
  assert.match(ddl, /COMMENT ON COLUMN "t"\."old_code" IS '번호'/);
  const plan = planImportedSchemaWrite(await parseDdl(ddl, 'postgresql'), [], project, true);
  assert.equal(plan.violation, undefined);
  assert.ok(plan.approved);
  const doc = new Y.Doc();
  new ErdDocumentMutationApplier(new YjsSharedDocumentEngine(doc)).apply({
    key: 'ddl:import',
    payload: { result: plan.approved },
    affectedScopes: [],
  });
  assert.deepEqual(shown(nodesOf(doc)), [[['old_code', 'TEXT']]]);
  assert.equal(nodesOf(doc)[0].data.columns[0].termUnlinked, true);
  doc.destroy();
});

test('규칙 T [C]: 미확인 사전에서는 논리명 있는 가져오기를 보류한다 (I3), 논리명 없는 가져오기는 진행', async () => {
  const withComment = await parseDdl(
    "CREATE TABLE t (old_code TEXT);\nCOMMENT ON COLUMN t.old_code IS '번호';",
    'postgresql',
  );
  assert.equal(
    planImportedSchemaWrite(withComment, [], project, false).violation?.reason,
    'dictionary-unverified',
  );
  const plain = await parseDdl('CREATE TABLE t (old_code TEXT);', 'postgresql');
  assert.ok(planImportedSchemaWrite(plain, [], project, false).approved);
});

/** 연결 없는 `old_code TEXT` (논리명 없음) */
const PLAIN: TableNode[] = [
  {
    id: 't',
    type: 'table',
    position: { x: 0, y: 0 },
    data: { label: 't', columns: [{ id: 'c', name: 'old_code', type: 'TEXT' }] },
  },
];

/**
 * 승인 결과를 증분 또는 전체 교체로 적용한다.
 *
 * @param approved 승인 결과
 * @param mode     적용 방식
 * @returns 적용 뒤 저장 노드
 */
function apply(
  approved: NonNullable<ReturnType<typeof planParsedSchemaWrite>['approved']>,
  mode: 'diff' | 'replace',
) {
  const doc = new Y.Doc();
  try {
    if (mode === 'replace') {
      doc.transact(() =>
        populateFromDdl(getTablesMap(doc), getEdgesMap(doc), approved, {
          resolveTableName: (name) => name,
          startY: 0,
        }),
      );
    } else {
      migrateJsonToYDoc(doc, JSON.stringify({ nodes: PLAIN, edges: [] }), 'test');
      applyDiffToYDoc(doc, buildApprovedDiffPlan(approved, PLAIN, []));
    }
    return nodesOf(doc);
  } finally {
    doc.destroy();
  }
}

for (const mode of ['diff', 'replace'] as const) {
  test(`규칙 T [C] (${mode}): 연결 없는 컬럼에 등록 용어 주석만 더해도 적은 old_code TEXT가 그대로 보인다`, async () => {
    const ddl = await parseDdl(
      "CREATE TABLE t (old_code TEXT);\nCOMMENT ON COLUMN t.old_code IS '번호';",
      'postgresql',
    );
    // 기준선: 문서로 생성한 DDL(주석 없음) — 사용자가 주석을 더했다.
    const baseline = await parseDdl(
      generateDdl(projectNodesForOutput(PLAIN, project), [], 'postgresql'),
      'postgresql',
    );
    const plan = planParsedSchemaWrite(ddl, PLAIN, project, baseline);
    assert.equal(plan.violation, undefined);
    assert.ok(plan.approved);
    const nodes = apply(plan.approved, mode);
    assert.deepEqual(shown(nodes), [[['old_code', 'TEXT']]], '승인 = 실제 화면값');
    assert.equal(nodes[0].data.columns[0].logicalName, '번호');
    assert.equal(nodes[0].data.columns[0].termUnlinked, true);
  });
}

test('규칙 T: 새 DDL 테이블의 주석이 테이블 용어로 자동 연결돼도 적은 테이블 이름이 보인다', async () => {
  const ddl = await parseDdl(
    "CREATE TABLE my_orders (a INT);\nCOMMENT ON TABLE my_orders IS '주문';",
    'postgresql',
  );
  const plan = planImportedSchemaWrite(ddl, [], project, true);
  assert.ok(plan.approved);
  assert.equal(plan.result.tables[0].tableTermUnlinked, true);
  assert.equal(
    project({ label: 'my_orders', logicalTableName: '주문', tableTermUnlinked: true, columns: [] })
      .label,
    'my_orders',
  );
});

test('규칙 T [C]: 연결 부모 FK는 기본 FK 이름으로 보여 자식 PK와 충돌하지 않는다 (DDL 차단 없음)', () => {
  const nodes: TableNode[] = [
    {
      id: 'p',
      type: 'table',
      position: { x: 0, y: 0 },
      data: {
        label: 'parent',
        columns: [
          { id: 'pp', name: 'id', type: 'BIGINT', pk: true, nullable: false, logicalName: '번호' },
        ],
      },
    },
    {
      id: 'c',
      type: 'table',
      position: { x: 300, y: 0 },
      data: {
        label: 'child',
        columns: [
          { id: 'cp', name: 'id', type: 'BIGINT', pk: true, nullable: false, logicalName: '번호' },
        ],
      },
    },
  ];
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
  if (decision.status !== 'write') return;
  new ErdDocumentMutationApplier(new YjsSharedDocumentEngine(doc)).apply({
    key: 'edge:add-fk-relation',
    payload: { ...decision.value },
    affectedScopes: [],
  });
  const projected = projectNodesForOutput(nodesOf(doc), project);
  const child = projected.find((node) => node.id === 'c')!;
  assert.deepEqual(
    child.data.columns.map((column) => [column.name, column.type]),
    [
      ['id', 'BIGINT'],
      ['parent_id', 'BIGINT'],
    ],
  );
  assert.deepEqual(findDdlNameCollisions(projected, 'postgresql'), []);
  doc.destroy();
});

test('규칙 T: 새 DSL 컬럼의 명시 타입이 용어 도메인과 달라도 거절하지 않고 해제 표식으로 명시값을 보인다', () => {
  const parsed = parseDsl('Table 주문 {\n  번호 ::TEXT\n}', {
    termByName: new Map([TERM, TABLE_TERM].map((item) => [item.logicalName, item])),
    domainByName: new Map([[DOMAIN.logicalName, DOMAIN]]),
    domainById: new Map([[DOMAIN.id, DOMAIN]]),
    wordMatchIndex: buildWordMatchIndex(WORDS),
  }).result;
  // 빈 문서에서 사용자가 새로 쓴 텍스트(빈 기준선)
  const plan = planParsedSchemaWrite(parsed, [], project, { ...parsed, tables: [] });
  assert.equal(plan.violation, undefined);
  const column = plan.result.tables[0].columns[0];
  assert.equal(column.termUnlinked, true);
  assert.equal(column.type, 'TEXT');
  const view = project({
    label: 'x',
    columns: [
      {
        id: 'a',
        name: column.name,
        type: column.type,
        logicalName: column.logicalName,
        termUnlinked: true,
      },
    ],
  }).columns[0];
  assert.deepEqual([view.name, view.type], ['id', 'TEXT']);
});

test('규칙 T 경계: 명시 연결(저장 termId) 컬럼의 사전 소유 타입 변경은 여전히 R2 거절이다', async () => {
  const linked: TableNode[] = [
    {
      id: 't',
      type: 'table',
      position: { x: 0, y: 0 },
      data: { label: 't', columns: [{ id: 'c', name: 'id', type: 'BIGINT', termId: 21 }] },
    },
  ];
  const ddl: DdlParseResult = await parseDdl('CREATE TABLE t (id TEXT);', 'postgresql');
  assert.equal(planParsedSchemaWrite(ddl, linked, project).violation?.reason, 'type-override');
});
