/**
 * 작성기 리뷰(astra-writer) 필수 수정: FK 해제 부모(R1 잔여), DDL 가져오기 승인=실제 결과,
 * 사라진 도메인의 타입 잠금, R1 키 공백 정규화(O2).
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as Y from 'yjs';
import {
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
import { findDdlNameCollisions } from '../../src/lib/ddl-generator.js';
import { parseDdl, type DdlParseResult } from '../../src/lib/ddl-parser.js';
import type { Domain, Term, Word } from '../../src/types/dictionary.js';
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
const WORDS: Word[] = [
  ['번호', 'id'],
  ['회원', 'member'],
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
  terms: [term(21, '번호', 'id', 12), term(30, '회원', 'member', null)],
  domains: [DOMAIN],
  words: WORDS,
  retiredTerms: [],
});
const project = (data: TableNodeData) => projectTableData(data, SOURCE);

/**
 * Y.Doc의 노드를 읽는다.
 *
 * @param doc 문서
 * @returns 저장 노드
 */
function nodesOf(doc: Y.Doc): TableNode[] {
  return (JSON.parse(yDocToJson(doc)) as { nodes: TableNode[] }).nodes;
}

test('R1 잔여: 연결 해제한 부모에서 FK를 만들면 자식은 부모의 보이는 이름·타입을 따르고 다시 연결되지 않는다', () => {
  const nodes: TableNode[] = [
    {
      id: 'p',
      type: 'table',
      position: { x: 0, y: 0 },
      data: {
        label: 'parent',
        columns: [
          {
            id: 'pk',
            name: 'manual_id',
            type: 'TEXT',
            pk: true,
            nullable: false,
            logicalName: '번호',
            termUnlinked: true,
          },
        ],
      },
    },
    { id: 'c', type: 'table', position: { x: 300, y: 0 }, data: { label: 'child', columns: [] } },
  ];
  const parentView = project(nodes[0].data);
  assert.deepEqual([parentView.columns[0].name, parentView.columns[0].type], ['manual_id', 'TEXT']);
  const doc = new Y.Doc();
  migrateJsonToYDoc(doc, JSON.stringify({ nodes, edges: [] }), 'test');
  const decision = writeFkRelation('p', parentView, 'c', 'non-identifying');
  assert.equal(decision.status, 'write');
  if (decision.status !== 'write') return;
  const applier = new ErdDocumentMutationApplier(new YjsSharedDocumentEngine(doc));
  assert.equal(
    applier.apply({
      key: 'edge:add-fk-relation',
      payload: { ...decision.value },
      affectedScopes: [],
    }).applied,
    true,
  );
  const child = projectNodesForOutput(nodesOf(doc), project).find((node) => node.id === 'c')!;
  const fk = child.data.columns[0];
  assert.deepEqual(
    [fk.name, fk.type],
    ['parent_manual_id', 'TEXT'],
    '자식은 id BIGINT로 재연결되지 않는다',
  );
  assert.equal(fk.logicalName, '번호', '논리명은 정의서용으로 그대로 복사한다');
  doc.destroy();
});

/** 기존 문서: 저장명 old_tbl, 용어 연결로 화면에 member로 보이는 테이블 */
const EXISTING: TableNode[] = [
  {
    id: 'x',
    type: 'table',
    position: { x: 0, y: 0 },
    data: { label: 'old_tbl', logicalTableName: '회원', tableTermId: 30, columns: [] },
  },
];

test('가져오기: 기존 테이블의 화면 물리명과 같은 테이블 추가는 승인하지 않는다 (적용 뒤 내보내기 차단 방지)', async () => {
  const ddl = await parseDdl('CREATE TABLE member (a INT);', 'postgresql');
  const plan = planImportedSchemaWrite(ddl, EXISTING, project);
  assert.equal(plan.violation?.reason, 'duplicate-name');
  assert.equal(plan.approved, undefined);
  const ok = planImportedSchemaWrite(
    await parseDdl('CREATE TABLE other (a INT);', 'postgresql'),
    EXISTING,
    project,
  );
  assert.ok(ok.approved);
});

test('가져오기: 등록 용어 주석 때문에 적은 물리명·타입과 다르게 보일 컬럼은 승인하지 않는다', async () => {
  const ddl = await parseDdl(
    "CREATE TABLE t (old_code TEXT);\nCOMMENT ON COLUMN t.old_code IS '번호';",
    'postgresql',
  );
  const plan = planImportedSchemaWrite(ddl, [], project);
  assert.equal(plan.violation?.reason, 'physical-name-override');
  // 용어와 같은 물리명·타입이면 그대로 보이므로 승인한다
  const same = await parseDdl(
    "CREATE TABLE t (id BIGINT);\nCOMMENT ON COLUMN t.id IS '번호';",
    'postgresql',
  );
  const approved = planImportedSchemaWrite(same, [], project);
  assert.equal(approved.violation, undefined);
  // 승인 결과를 실제로 투영하면 적은 값 그대로다
  const view = project({
    label: approved.result.tables[0].name,
    columns: approved.result.tables[0].columns.map((column, index) => ({
      id: String(index),
      name: column.name,
      type: column.type,
      logicalName: column.logicalName ?? column.comment,
    })),
  });
  assert.deepEqual([view.columns[0].name, view.columns[0].type], ['id', 'BIGINT']);
});

test('가져오기 판정은 적용과 같은 이름 접미사 규칙을 쓴다 (저장명이 같은 테이블은 _1로 들어가 충돌하지 않는다)', async () => {
  const stored: TableNode[] = [
    { id: 'y', type: 'table', position: { x: 0, y: 0 }, data: { label: 'orders', columns: [] } },
  ];
  const plan = planImportedSchemaWrite(
    await parseDdl('CREATE TABLE orders (a INT);', 'postgresql'),
    stored,
    project,
  );
  assert.ok(plan.approved);
  const doc = new Y.Doc();
  migrateJsonToYDoc(doc, JSON.stringify({ nodes: stored, edges: [] }), 'test');
  new ErdDocumentMutationApplier(new YjsSharedDocumentEngine(doc)).apply({
    key: 'ddl:import',
    payload: { result: plan.approved },
    affectedScopes: [],
  });
  assert.deepEqual(
    findDdlNameCollisions(projectNodesForOutput(nodesOf(doc), project), 'postgresql'),
    [],
  );
  doc.destroy();
});

test('사라진 도메인: 확인된 사전에 없는 도메인은 캔버스처럼 DDL 타입도 잠그지 않는다', async () => {
  const current: TableNode[] = [
    {
      id: 't',
      type: 'table',
      position: { x: 0, y: 0 },
      data: {
        label: 't',
        columns: [{ id: 'a', name: 'code', type: 'VARCHAR(20)', nullable: true, domainId: 99 }],
      },
    },
  ];
  const view = project(current[0].data).columns[0];
  assert.equal(view.domainId, undefined, '투영(캔버스)은 사라진 도메인을 잠금 근거로 보지 않는다');
  const plan = planParsedSchemaWrite(
    await parseDdl('CREATE TABLE t (code TEXT);', 'postgresql'),
    current,
    project,
  );
  assert.equal(plan.violation, undefined);
  assert.equal(plan.result.tables[0].columns[0].type, 'TEXT');
});

test('O2: DSL 논리 키는 공백 연속을 하나로 보고 대응한다 (따옴표 안 공백 두 칸 테이블의 참조 유지)', () => {
  const current: TableNode[] = [
    {
      id: 't',
      type: 'table',
      position: { x: 0, y: 0 },
      data: {
        label: 'member_tbl',
        logicalTableName: '회원  목록',
        tableTermUnlinked: true,
        columns: [
          { id: 'a', name: 'nm', type: 'TEXT', logicalName: '이름  값', termUnlinked: true },
        ],
      },
    },
  ];
  const parsed: DdlParseResult = {
    tables: [
      {
        name: '회원 목록',
        logicalTableName: '회원 목록',
        columns: [
          {
            name: '이름 값',
            type: 'VARCHAR(255)',
            pk: false,
            nullable: true,
            autoIncrement: false,
            logicalName: '이름 값',
          },
        ],
      },
    ],
    relations: [],
    errors: [],
    diagnostics: [],
    tableRanges: [],
  };
  const plan = planParsedSchemaWrite(parsed, current, project);
  assert.equal(plan.result.tables[0].tableTermUnlinked, true);
  assert.equal(plan.result.tables[0].columns[0].termUnlinked, true);
  assert.deepEqual(plan.lostState, { references: 0, unlinkMarkers: 0 });
});
