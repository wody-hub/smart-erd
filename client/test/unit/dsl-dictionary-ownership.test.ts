import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as Y from 'yjs';
import { reconcileParsedDictionaryState } from '../../src/lib/dsl-dictionary-ownership.js';
import { createDictionaryProjectionSource, projectTableData } from '../../src/lib/dictionary-projection.js';
import { populateFromDdl } from '../../src/lib/erd-ddl-yjs-utils.js';
import { getEdgesMap, getTablesMap, yDocToJson } from '../../src/collaboration/yjsBridge.js';
import type { DdlParseResult } from '../../src/lib/ddl-parser.js';
import type { Domain, Term, Word } from '../../src/types/dictionary.js';
import type { TableNode, TableNodeData } from '../../src/types/erd.js';

/** 테스트 용어. @param id ID @param logicalName 논리명 @param physicalName 물리명 @param domainId 도메인 @returns 용어 */
function term(id: number, logicalName: string, physicalName: string, domainId: number | null): Term {
  return { id, logicalName, physicalName, domainId, description: null, teamId: 1, dictionarySetId: 7, domainLogicalName: null, createdAt: '', updatedAt: '' };
}
/** 테스트 도메인. @param id ID @param physicalType 타입 @returns 도메인 */
function domain(id: number, physicalType: string): Domain {
  return { id, logicalName: `d${id}`, domainGroup: null, domainClassification: null, dataType: null, dataLength: null, dataScale: null, physicalType, description: null, teamId: 1, dictionarySetId: 7, createdAt: '', updatedAt: '' };
}
/** 테스트 단어. @param id ID @param logicalName 논리명 @param physicalName 물리명 @returns 단어 */
function word(id: number, logicalName: string, physicalName: string): Word {
  return { id, logicalName, physicalName, description: null, teamId: 1, dictionarySetId: 7, createdAt: '', updatedAt: '' };
}

const SOURCE = createDictionaryProjectionSource({
  terms: [term(20, '등록 일시', 'reg_dt', 11), term(21, '회원 번호', 'mbr_no', 12), term(22, '이름', 'nm', null), term(30, '회원', 'mbr', null)],
  domains: [domain(11, 'DATE'), domain(12, 'BIGINT'), domain(13, 'VARCHAR(10)')],
  words: [word(1, '등록', 'reg'), word(2, '일시', 'dt'), word(3, '회원', 'mbr'), word(4, '번호', 'no'), word(5, '이름', 'nm')],
  retiredTerms: [],
});
const projectTable = (data: TableNodeData) => projectTableData(data, SOURCE);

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
        { id: 'c2', name: 'mbr_no', type: 'BIGINT', logicalName: '회원 번호', termId: 21, domainId: 12 },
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
          { name: 'reg_dt', type: 'DATE', pk: false, nullable: true, autoIncrement: false, logicalName: '등록 일시', termId: 20, domainId: 11 },
          { name: 'mbr_no', type: 'BIGINT', pk: false, nullable: true, autoIncrement: false, logicalName: '회원 번호', termId: 21, domainId: 12 },
        ],
      },
      {
        name: 'child',
        logicalTableName: '자식',
        columns: [
          { name: 'reg_dt', type: 'DATE', pk: false, nullable: true, autoIncrement: false, logicalName: '등록 일시', termId: 20, domainId: 11 },
        ],
      },
    ],
    relations: [{ childTable: 'child', childColumn: 'reg_dt', parentTable: 'mbr', parentColumn: 'reg_dt' }],
    errors: [],
    diagnostics: [],
    tableRanges: [],
  };
}

test('결정 1: DSL 적용은 해제된 테이블·컬럼에 ID를 다시 쓰지 않고 표식과 사용자 이름을 보존한다', () => {
  const { result, violation } = reconcileParsedDictionaryState(parsed(), CURRENT, projectTable);
  assert.equal(violation, undefined);
  const [table, child] = result.tables;
  assert.equal(table.tableTermId, undefined);
  assert.equal(table.tableTermUnlinked, true);
  assert.equal(table.name, 'my_member');
  assert.equal(table.columns[0].termId, undefined);
  assert.equal(table.columns[0].termUnlinked, true);
  assert.equal(table.columns[0].name, 'my_reg');
  assert.equal(table.columns[1].termId, 21, '연결 컬럼은 저장 참조 그대로');
  assert.equal(child.columns[0].termId, undefined, '다른 테이블의 새 컬럼은 ID를 기록하지 않는다(읽을 때 추론)');
  assert.deepEqual(result.relations, [
    { childTable: 'child', childColumn: 'reg_dt', parentTable: 'my_member', parentColumn: 'my_reg' },
  ]);
});

test('결정 1: 전체 교체 경로도 해제 표식을 문서에 남긴다', () => {
  const doc = new Y.Doc();
  const { result } = reconcileParsedDictionaryState(parsed(), CURRENT, projectTable);
  doc.transact(() => {
    populateFromDdl(getTablesMap(doc), getEdgesMap(doc), result, { resolveTableName: (name) => name, startY: 0 });
  });
  const nodes = (JSON.parse(yDocToJson(doc)) as { nodes: TableNode[] }).nodes;
  const member = nodes.find((node) => node.data.logicalTableName === '회원')!;
  assert.equal(member.data.tableTermUnlinked, true);
  assert.equal(member.data.tableTermId, undefined);
  assert.equal(member.data.columns[0].termUnlinked, true);
  assert.equal(member.data.columns[0].termId, undefined);
});

test('결정 1·②: 용어 연결 컬럼에 용어 도메인과 다른 타입을 적으면 위반으로 거절한다', () => {
  const base = parsed();
  base.tables[0].columns[1].domainId = 13; // :다른도메인 (타입 VARCHAR(10) ≠ BIGINT)
  base.tables[0].columns[1].type = 'VARCHAR(10)';
  assert.deepEqual(reconcileParsedDictionaryState(base, CURRENT, projectTable).violation, {
    reason: 'type-override',
    table: '회원',
    column: '회원 번호',
  });
  const typed = parsed();
  typed.tables[1].columns[0].domainId = undefined; // ::TYPE (새 컬럼, 용어 20은 도메인 11 소유)
  typed.tables[1].columns[0].type = 'TIMESTAMP';
  assert.deepEqual(reconcileParsedDictionaryState(typed, CURRENT, projectTable).violation, {
    reason: 'type-override',
    table: '자식',
    column: '등록 일시',
  });
});

test('결정 1: 해제된 컬럼의 도메인·타입은 사용자 값이라 위반이 아니다', () => {
  const base = parsed();
  base.tables[0].columns[0].domainId = 13;
  base.tables[0].columns[0].domainExplicit = true;
  base.tables[0].columns[0].type = 'VARCHAR(10)';
  const { result, violation } = reconcileParsedDictionaryState(base, CURRENT, projectTable);
  assert.equal(violation, undefined);
  assert.equal(result.tables[0].columns[0].type, 'VARCHAR(10)');
  assert.equal(result.tables[0].columns[0].domainId, 13);
});
