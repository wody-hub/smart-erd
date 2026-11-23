import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as Y from 'yjs';
import {
  findTermOwnedOverrides,
  preserveUnlinkedDictionaryState,
} from '../../src/lib/dsl-dictionary-ownership.js';
import { populateFromDdl } from '../../src/lib/erd-ddl-yjs-utils.js';
import { getEdgesMap, getTablesMap, yDocToJson } from '../../src/collaboration/yjsBridge.js';
import type { DdlParseResult } from '../../src/lib/ddl-parser.js';
import type { Term } from '../../src/types/dictionary.js';
import type { TableNode } from '../../src/types/erd.js';

/** 현재 문서: 해제된 테이블·컬럼과 연결 컬럼 */
const CURRENT: TableNode[] = [
  {
    id: 'n1',
    type: 'table',
    position: { x: 0, y: 0 },
    data: {
      label: 'my_member',
      logicalTableName: '회원',
      tableTermUnlinked: true,
      columns: [
        { id: 'c1', name: 'my_reg', type: 'DATE', logicalName: '등록 일시', termUnlinked: true },
        { id: 'c2', name: 'mbr_no', type: 'BIGINT', logicalName: '회원 번호', termId: 21 },
      ],
    },
  },
];

/**
 * DSL 파서가 만든 것과 같은 결과(등록 논리명이면 termId를 해석)를 만든다.
 *
 * @returns 파싱 결과
 */
function parsed(): DdlParseResult {
  return {
    tables: [
      {
        name: 'mbr',
        logicalTableName: '회원',
        tableTermId: 30,
        columns: [
          {
            name: 'reg_dt',
            type: 'DATE',
            pk: false,
            nullable: true,
            autoIncrement: false,
            logicalName: '등록 일시',
            termId: 20,
          },
          {
            name: 'mbr_no',
            type: 'BIGINT',
            pk: false,
            nullable: true,
            autoIncrement: false,
            logicalName: '회원 번호',
            termId: 21,
            domainId: 12,
          },
        ],
      },
      {
        name: 'child',
        logicalTableName: '자식',
        columns: [
          {
            name: 'reg_dt',
            type: 'DATE',
            pk: false,
            nullable: true,
            autoIncrement: false,
            logicalName: '등록 일시',
            termId: 20,
          },
        ],
      },
    ],
    relations: [
      { childTable: 'child', childColumn: 'reg_dt', parentTable: 'mbr', parentColumn: 'reg_dt' },
    ],
    errors: [],
    diagnostics: [],
    tableRanges: [],
  };
}

test('결정 1: DSL 적용은 해제된 테이블·컬럼에 ID를 다시 쓰지 않고 표식과 사용자 이름을 보존한다', () => {
  const result = preserveUnlinkedDictionaryState(parsed(), CURRENT);
  const [table, child] = result.tables;
  assert.equal(table.tableTermId, undefined);
  assert.equal(table.tableTermUnlinked, true);
  assert.equal(table.name, 'my_member');
  assert.equal(table.columns[0].termId, undefined);
  assert.equal(table.columns[0].termUnlinked, true);
  assert.equal(table.columns[0].name, 'my_reg');
  assert.equal(table.columns[1].termId, 21, '연결 컬럼은 그대로');
  assert.equal(child.columns[0].termId, 20, '다른 테이블의 같은 논리명은 영향 없음');
  assert.deepEqual(result.relations, [
    {
      childTable: 'child',
      childColumn: 'reg_dt',
      parentTable: 'my_member',
      parentColumn: 'my_reg',
    },
  ]);
});

test('결정 1: 전체 교체 경로도 해제 표식을 문서에 남긴다', () => {
  const doc = new Y.Doc();
  const result = preserveUnlinkedDictionaryState(parsed(), CURRENT);
  doc.transact(() => {
    populateFromDdl(getTablesMap(doc), getEdgesMap(doc), result, {
      resolveTableName: (name) => name,
      startY: 0,
    });
  });
  const nodes = (JSON.parse(yDocToJson(doc)) as { nodes: TableNode[] }).nodes;
  const member = nodes.find((node) => node.data.logicalTableName === '회원')!;
  assert.equal(member.data.tableTermUnlinked, true);
  assert.equal(member.data.tableTermId, undefined);
  assert.equal(member.data.columns[0].termUnlinked, true);
  assert.equal(member.data.columns[0].termId, undefined);
});

const TERMS = new Map<number, Pick<Term, 'id' | 'domainId'>>([
  [20, { id: 20, domainId: 11 }],
  [21, { id: 21, domainId: 12 }],
  [22, { id: 22, domainId: null }],
]);

test('결정 1·②: 용어 연결 컬럼에 다른 도메인이나 타입을 적으면 위반으로 거절한다', () => {
  const base = parsed();
  base.tables[0].columns[1].domainId = 13; // :다른도메인
  base.tables[1].columns[0].domainId = undefined; // ::TYPE (용어 20은 도메인 11 소유)
  base.tables[1].columns.push({
    name: 'nm',
    type: 'VARCHAR(10)',
    pk: false,
    nullable: true,
    autoIncrement: false,
    logicalName: '이름',
    termId: 22,
  });
  const violations = findTermOwnedOverrides(
    preserveUnlinkedDictionaryState(base, CURRENT),
    (id: number) => TERMS.get(id),
  );
  assert.deepEqual(violations, [
    { table: '회원', column: '회원 번호' },
    { table: '자식', column: '등록 일시' },
  ]);
});

test('결정 1: 해제된 컬럼의 도메인·타입은 사용자 값이라 위반이 아니다', () => {
  const base = parsed();
  base.tables[0].columns[0].domainId = 13;
  base.tables[1].columns[0].domainId = 11;
  const violations = findTermOwnedOverrides(
    preserveUnlinkedDictionaryState(base, CURRENT),
    (id: number) => TERMS.get(id),
  );
  assert.deepEqual(violations, []);
});
