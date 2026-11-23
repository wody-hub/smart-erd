/**
 * 저장 모델 작성기 규칙 (Astra 전체 리뷰 [R1]·[R3]·[C5]·[C1] 적용 경로).
 *
 * - R1: FK 자동 생성은 명령 시점의 **투영된** 부모 PK(이름·타입)를 따른다.
 * - R3: 다른 물리 키의 추가·삭제는 위치로 개명을 추정하지 않고 허용한다.
 * - C5: 도메인 단독 컬럼의 DDL 타입 변경은 성공 처리하지 않고 거절한다.
 * - C1: 투영 물리명이 같은 테이블이 생기는 적용은 거절한다.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as Y from 'yjs';
import { planParsedSchemaWrite } from '../../src/collaboration/plugins/erd/erd-dictionary-writer.js';
import { ErdDocumentMutationApplier } from '../../src/collaboration/plugins/erd/erd-document-mutation-applier.js';
import { YjsSharedDocumentEngine } from '../../src/collaboration/core/engines/yjs-shared-document-engine.js';
import { migrateJsonToYDoc, yDocToJson } from '../../src/collaboration/yjsBridge.js';
import {
  createDictionaryProjectionSource,
  projectTableData,
} from '../../src/lib/dictionary-projection.js';
import { parseDdl, type DdlParseResult } from '../../src/lib/ddl-parser.js';
import type { Domain, Term } from '../../src/types/dictionary.js';
import type { TableNode, TableNodeData } from '../../src/types/erd.js';
import { documentBaseline } from '../helpers/document-baseline.js';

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

/** 테스트 도메인. @param id ID @param physicalType 타입 @returns 도메인 */
function domain(id: number, physicalType: string): Domain {
  return {
    id,
    logicalName: `d${id}`,
    domainGroup: null,
    domainClassification: null,
    dataType: null,
    dataLength: null,
    dataScale: null,
    physicalType,
    description: null,
    teamId: 1,
    dictionarySetId: 7,
    createdAt: '',
    updatedAt: '',
  };
}

/** 사전 개명 뒤 스냅샷: 회원(테이블) → member, 회원 번호 → id BIGINT */
const RENAMED = createDictionaryProjectionSource({
  terms: [term(30, '회원', 'member', null), term(21, '회원 번호', 'id', 12)],
  domains: [domain(12, 'BIGINT'), domain(13, 'VARCHAR(20)')],
  words: [],
  retiredTerms: [],
});
const project = (data: TableNodeData) => projectTableData(data, RENAMED);

/** 저장값은 사전 개명 전 이름(old_tbl.old_id INT)이고 용어에 명시 연결돼 있다. */
const PARENT: TableNode = {
  id: 'parent',
  type: 'table',
  position: { x: 0, y: 0 },
  data: {
    label: 'old_tbl',
    logicalTableName: '회원',
    tableTermId: 30,
    columns: [
      {
        id: 'pk',
        name: 'old_id',
        type: 'INT',
        pk: true,
        nullable: false,
        logicalName: '회원 번호',
        termId: 21,
      },
    ],
  },
};
const CHILD: TableNode = {
  id: 'child',
  type: 'table',
  position: { x: 300, y: 0 },
  data: {
    label: 'orders',
    columns: [{ id: 'o1', name: 'order_no', type: 'BIGINT', pk: true, nullable: false }],
  },
};

test('R1: FK 자동 생성은 명령 시점의 투영 부모 PK 이름·타입으로 자식 컬럼을 만든다', () => {
  const doc = new Y.Doc();
  migrateJsonToYDoc(doc, JSON.stringify({ nodes: [PARENT, CHILD], edges: [] }), 'test');
  const parentView = project(PARENT.data);
  assert.equal(parentView.label, 'member');
  assert.equal(parentView.columns[0].name, 'id');
  assert.equal(parentView.columns[0].type, 'BIGINT');

  const applier = new ErdDocumentMutationApplier(new YjsSharedDocumentEngine(doc));
  const result = applier.apply({
    key: 'edge:add-fk-relation',
    payload: {
      parentTableId: 'parent',
      childTableId: 'child',
      relationType: 'non-identifying',
      parentLabel: parentView.label,
      parentKeys: parentView.columns
        .filter((column) => column.pk)
        .map((column) => ({
          columnId: column.id,
          childName: `${parentView.label}_${column.name}`,
          name: column.name,
          type: column.type,
        })),
    },
    affectedScopes: [],
  });
  assert.equal(result.applied, true);
  const { nodes } = JSON.parse(yDocToJson(doc)) as { nodes: TableNode[] };
  const fk = nodes.find((node) => node.id === 'child')!.data.columns.find((column) => column.fk);
  assert.equal(
    fk?.name,
    'member_id',
    '옛 저장 이름(old_tbl_old_id)이 아니라 화면의 부모 PK를 따른다',
  );
  assert.equal(fk?.type, 'BIGINT', '옛 저장 타입(INT)이 아니라 화면의 부모 PK 타입을 따른다');
  doc.destroy();
});

test('R1: 명령 뒤 문서의 부모 PK 구성이 바뀌었으면 FK를 만들지 않는다 (화면과 다른 값 금지)', () => {
  const doc = new Y.Doc();
  migrateJsonToYDoc(doc, JSON.stringify({ nodes: [PARENT, CHILD], edges: [] }), 'test');
  const applier = new ErdDocumentMutationApplier(new YjsSharedDocumentEngine(doc));
  const result = applier.apply({
    key: 'edge:add-fk-relation',
    payload: {
      parentTableId: 'parent',
      childTableId: 'child',
      relationType: 'non-identifying',
      parentLabel: 'member',
      parentKeys: [{ columnId: 'gone', childName: 'member_id', name: 'id', type: 'BIGINT' }],
    },
    affectedScopes: [],
  });
  assert.equal(result.applied, false);
  doc.destroy();
});

/** 도메인 단독 컬럼과 용어 연결 컬럼을 가진 문서 (DDL 재적용 대상) */
const DDL_DOC: TableNode[] = [
  {
    id: 't',
    type: 'table',
    position: { x: 0, y: 0 },
    data: {
      label: 'member',
      columns: [
        { id: 'a', name: 'id', type: 'BIGINT', pk: true, nullable: false, termId: 21 },
        { id: 'b', name: 'code', type: 'VARCHAR(20)', nullable: true, domainId: 13 },
      ],
    },
  },
];

test('R3: DDL에서 연결 컬럼을 지우고 같은 위치에 주석 없는 다른 컬럼을 추가하면 삭제+추가로 허용한다', async () => {
  const ddl = await parseDdl(
    'CREATE TABLE member (other INT NOT NULL, code VARCHAR(20));',
    'postgresql',
  );
  assert.deepEqual(ddl.errors, []);
  // 기준선(문서 생성문)의 연결 컬럼 줄을 사용자가 지웠다 → 삭제(R4)
  const plan = planParsedSchemaWrite(ddl, DDL_DOC, project, documentBaseline(DDL_DOC, project, 'postgresql'));
  assert.equal(plan.violation, undefined, '위치로 개명을 추정하지 않는다');
  const other = plan.result.tables[0].columns[0];
  assert.equal(other.name, 'other');
  assert.equal(other.termId, undefined, '새 키는 상태 없음');
  assert.ok(plan.lostState.references >= 1, '사라진 연결은 적용 확인에 집계된다');
});

test('R3: 같은 논리 주석으로 연결 컬럼의 물리명만 바꾼 DDL은 여전히 거절한다 (텍스트에 드러난 개명)', async () => {
  const ddl = await parseDdl(
    "CREATE TABLE member (renamed_id BIGINT NOT NULL, code VARCHAR(20));\nCOMMENT ON COLUMN member.renamed_id IS '회원 번호';",
    'postgresql',
  );
  const plan = planParsedSchemaWrite(ddl, DDL_DOC, project);
  assert.equal(plan.violation?.reason, 'physical-name-override');
});

test('C5: 도메인 단독 컬럼의 타입을 DDL로 바꾸면 성공 처리하지 않고 거절한다', async () => {
  const ddl = await parseDdl('CREATE TABLE member (id BIGINT NOT NULL, code TEXT);', 'postgresql');
  const plan = planParsedSchemaWrite(ddl, DDL_DOC, project);
  assert.equal(plan.violation?.reason, 'type-override');
  assert.equal(plan.approved, undefined, '승인값이 없으면 문서 명령을 보낼 수 없다');
});

test('C5 대조: 도메인 단독 컬럼의 같은 타입 재적용은 저장 도메인을 승계한다', async () => {
  const ddl = await parseDdl(
    'CREATE TABLE member (id BIGINT NOT NULL, code VARCHAR(20));',
    'postgresql',
  );
  const plan = planParsedSchemaWrite(ddl, DDL_DOC, project);
  assert.equal(plan.violation, undefined);
  assert.equal(plan.result.tables[0].columns[1].domainId, 13);
});

test('C1: 적용 결과 두 테이블의 투영 물리명이 같아지면 duplicate-name으로 거절한다', () => {
  const result: DdlParseResult = {
    tables: [
      { name: 'member', logicalTableName: '회원', columns: [] },
      { name: 'old_tbl', logicalTableName: '회원2', columns: [] },
    ],
    relations: [],
    errors: [],
    diagnostics: [],
    tableRanges: [],
  };
  const current: TableNode[] = [
    { ...PARENT, data: { ...PARENT.data, columns: [] } },
    {
      id: 'x',
      type: 'table',
      position: { x: 0, y: 0 },
      data: { label: 'member', logicalTableName: '회원2', columns: [] },
    },
  ];
  // 저장명은 old_tbl·member로 다르지만, 첫 테이블은 용어 연결로 member로 보인다.
  const plan = planParsedSchemaWrite(result, current, project);
  assert.equal(plan.violation?.reason, 'duplicate-name');
});
