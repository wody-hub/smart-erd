/**
 * [C1] 투영 물리명이 같은 테이블의 DDL 누락 (I4).
 * DDL 생성은 노드 ID로 순회해 어떤 테이블도 빠뜨리지 않고, 충돌은 대상과 함께 보고해 다운로드를 막는다.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { findDdlNameCollisions, generateDdl } from '../../src/lib/ddl-generator.js';
import {
  createDictionaryProjectionSource,
  projectNodesForOutput,
  projectTableData,
} from '../../src/lib/dictionary-projection.js';
import type { Term } from '../../src/types/dictionary.js';
import type { TableNode, TableNodeData } from '../../src/types/erd.js';

const MEMBER: Term = {
  id: 30,
  logicalName: '회원',
  physicalName: 'member',
  domainId: null,
  description: null,
  teamId: 1,
  dictionarySetId: 7,
  domainLogicalName: null,
  createdAt: '',
  updatedAt: '',
};
const SOURCE = createDictionaryProjectionSource({
  terms: [MEMBER],
  domains: [],
  words: [],
  retiredTerms: [],
});
const project = (data: TableNodeData) => projectTableData(data, SOURCE);

/** 저장명은 old_tbl·member로 다르지만 첫 테이블이 용어 연결로 member로 투영된다. */
const NODES: TableNode[] = [
  {
    id: 'n-old',
    type: 'table',
    position: { x: 0, y: 0 },
    data: {
      label: 'old_tbl',
      logicalTableName: '회원',
      tableTermId: 30,
      columns: [{ id: 'a', name: 'only_in_old', type: 'INT' }],
    },
  },
  {
    id: 'n-member',
    type: 'table',
    position: { x: 300, y: 0 },
    data: { label: 'member', columns: [{ id: 'b', name: 'only_in_member', type: 'INT' }] },
  },
];

test('C1: 투영 물리명이 같은 두 테이블도 DDL에서 빠지지 않는다 (노드 ID 순회)', () => {
  const ddl = generateDdl(projectNodesForOutput(NODES, project), [], 'postgresql');
  assert.equal(ddl.match(/CREATE TABLE/g)?.length, 2);
  assert.match(ddl, /only_in_old/);
  assert.match(ddl, /only_in_member/);
});

test('C1: 투영 물리명 충돌 대상(테이블·컬럼)을 보고한다', () => {
  const projected = projectNodesForOutput(NODES, project);
  assert.deepEqual(findDdlNameCollisions(projected), [
    { kind: 'table', name: 'member', nodeIds: ['n-old', 'n-member'] },
  ]);
  const withColumnClash: TableNode[] = [
    {
      ...NODES[1],
      data: {
        ...NODES[1].data,
        columns: [
          { id: 'x', name: 'Code', type: 'INT' },
          { id: 'y', name: 'code', type: 'INT' },
        ],
      },
    },
  ];
  assert.deepEqual(findDdlNameCollisions(withColumnClash), [
    { kind: 'column', name: 'code', nodeIds: ['n-member'], table: 'member', columnIds: ['x', 'y'] },
  ]);
  assert.deepEqual(findDdlNameCollisions([NODES[1]]), []);
});

test('C1: DDL 내보내기 대화상자는 충돌이 있으면 대상을 표시하고 다운로드·복사를 막는다', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync('src/components/erd/DdlExportDialog.tsx', 'utf8');
  assert.match(source, /findDdlNameCollisions\(/);
  assert.match(source, /disabled=\{hasCollisions\}/);
  assert.match(source, /erd\.ddlExport\.nameCollision/);
});
