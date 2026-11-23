import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as Y from 'yjs';
import { reconcileParsedDictionaryState } from '../../src/lib/dsl-dictionary-ownership.js';
import {
  createDictionaryProjectionSource,
  projectNodesForOutput,
  projectTableData,
} from '../../src/lib/dictionary-projection.js';
import { generateDsl } from '../../src/lib/dsl-generator.js';
import { generateDdl } from '../../src/lib/ddl-generator.js';
import { parseDsl } from '../../src/lib/dsl-parser.js';
import { buildWordMatchIndex } from '../../src/lib/word-composition.js';
import { buildErdTableDiffPlan } from '../../src/lib/erd-diff-builder.js';
import { createCurrentSnapshots } from '../../src/lib/erd-diff-plan.js';
import { applyDiffToYDoc } from '../../src/lib/erd-diff-apply.js';
import { populateFromDdl } from '../../src/lib/erd-ddl-yjs-utils.js';
import {
  getEdgesMap,
  getTablesMap,
  migrateJsonToYDoc,
  yDocToJson,
} from '../../src/collaboration/yjsBridge.js';
import type { DdlParseResult } from '../../src/lib/ddl-parser.js';
import type { Domain, RetiredTerm, Term, Word } from '../../src/types/dictionary.js';
import type { Column, TableNode, TableNodeData } from '../../src/types/erd.js';

/** 테스트 용어. @param id ID @param logicalName 논리명 @param physicalName 물리명 @param domainId 도메인 @returns 용어 */
function term(id: number, logicalName: string, physicalName: string, domainId: number | null): Term {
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
/** 테스트 도메인. @param id ID @param logicalName 논리명 @param physicalType 타입 @returns 도메인 */
function domain(id: number, logicalName: string, physicalType: string): Domain {
  return {
    id,
    logicalName,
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
/** 테스트 단어. @param id ID @param logicalName 논리명 @param physicalName 물리명 @returns 단어 */
function word(id: number, logicalName: string, physicalName: string): Word {
  return {
    id,
    logicalName,
    physicalName,
    description: null,
    teamId: 1,
    dictionarySetId: 7,
    createdAt: '',
    updatedAt: '',
  };
}

const TERMS = [term(2, '수량', 'qty', 11), term(8, '고객 번호', 'cust_no', 12), term(20, '등록 일시', 'reg_dt', 13)];
const DOMAINS = [domain(11, '수량', 'BIGINT'), domain(12, '번호', 'BIGINT'), domain(13, '일시', 'TIMESTAMP')];
const WORDS = [
  word(1, '수량', 'qty'),
  word(2, '고객', 'cust'),
  word(3, '번호', 'no'),
  word(4, '등록', 'reg'),
  word(5, '일시', 'dt'),
  word(6, '비고', 'memo'),
  word(7, '회원', 'mbr'),
];
/** 용어 99(수량, 동결 INT)는 폐기됐고 같은 논리명의 활성 용어 2가 있다. */
const RETIRED: RetiredTerm[] = [
  {
    id: 99,
    logicalName: '수량',
    physicalName: 'qty_old',
    domainId: 11,
    domainLogicalName: '수량',
    physicalType: 'INT',
    description: null,
    dictionarySetId: 7,
    retiredAt: '',
    retiredBy: null,
    retiredAtSetVersion: 1,
    version: 1,
  } as unknown as RetiredTerm,
];
const SOURCE = createDictionaryProjectionSource({
  terms: TERMS,
  domains: DOMAINS,
  words: WORDS,
  retiredTerms: RETIRED,
});
const DSL_DICTIONARY = {
  termByName: new Map(TERMS.map((item) => [item.logicalName, item])),
  domainByName: new Map(DOMAINS.map((item) => [item.logicalName, item])),
  domainById: new Map(DOMAINS.map((item) => [item.id, item])),
  wordMatchIndex: buildWordMatchIndex(WORDS),
};
const findTermById = (id: number) => TERMS.find((item) => item.id === id);
const findDomainById = (id: number) => DOMAINS.find((item) => item.id === id);
const projectTable = (data: TableNodeData) => projectTableData(data, SOURCE);

/** 파싱 결과 생성 보조. @param tables 테이블 @returns 파싱 결과 */
function parsedResult(tables: DdlParseResult['tables']): DdlParseResult {
  return { tables, relations: [], errors: [], diagnostics: [], tableRanges: [] };
}

/**
 * 저장 문서: 폐기 참조(99, INT 동결), 명시 연결(8, 저장값은 옛 값), 추론 연결(등록 일시, ID 없음),
 * 해제 컬럼(비고), 해제 테이블.
 *
 * @returns 저장 노드
 */
function storedNodes(): TableNode[] {
  return [
    {
      id: 'n1',
      type: 'table',
      position: { x: 0, y: 0 },
      data: {
        label: 'my_member',
        logicalTableName: '회원',
        tableTermUnlinked: true,
        columns: [
          { id: 'c1', name: 'qty_old', type: 'INT', logicalName: '수량', termId: 99, domainId: 11 },
          { id: 'c2', name: 'old_no', type: 'INT', logicalName: '고객 번호', termId: 8, pk: true },
          { id: 'c3', name: 'reg_dt', type: 'TIMESTAMP', logicalName: '등록 일시' },
          { id: 'c4', name: 'my_memo', type: 'TEXT', logicalName: '비고', termUnlinked: true },
        ],
      },
    },
  ];
}

/** 사전 소유 저장 필드와 연결 표식. @param column 컬럼 @returns 비교용 값 */
function linkFields(column: Column) {
  const { name, type, logicalName, termId, domainId, termUnlinked } = column;
  return { name, type, logicalName, termId: termId ?? null, domainId: domainId ?? null, termUnlinked: termUnlinked ?? false };
}

test('P3·I4: 생성 DSL은 폐기 동결 타입이 현재 도메인 타입과 다르면 도메인 대신 ::타입을 쓰고, 도메인이 없어도 타입을 빠뜨리지 않는다', () => {
  const dsl = generateDsl(projectNodesForOutput(storedNodes(), projectTable), [], {
    findTermById,
    findDomainById,
  });
  assert.match(dsl, /수량 ::INT/, '동결 INT ≠ 현재 도메인 BIGINT');
  assert.match(dsl, /'고객 번호' :번호 \[PK\]/, '활성 연결은 용어 도메인');
  const noDomain = generateDsl(projectNodesForOutput(storedNodes(), projectTable), [], {
    findTermById,
    findDomainById: () => undefined,
  });
  assert.match(noDomain, /수량 ::INT/, '도메인이 사라져도 타입은 남는다');
});

test('I2: DSL 재적용은 파서가 해석한 용어 ID를 쓰지 않고 저장된 참조·해제 표식·사전 소유 값을 그대로 둔다', () => {
  const current = storedNodes();
  const dsl = generateDsl(projectNodesForOutput(current, projectTable), [], {
    findTermById,
    findDomainById,
  });
  const parsed = parseDsl(dsl, DSL_DICTIONARY);
  assert.equal(parsed.result.tables[0].columns[0].termId, 2, '파서는 같은 이름의 활성 용어 2로 해석한다');
  assert.equal(parsed.result.tables[0].columns[2].termId, 20, '파서는 추론 컬럼에도 ID를 준다');
  const reconciled = reconcileParsedDictionaryState(parsed.result, current, projectTable);
  assert.equal(reconciled.violation, undefined);
  const [table] = reconciled.result.tables;
  assert.equal(table.tableTermId, undefined);
  assert.equal(table.tableTermUnlinked, true);
  assert.equal(table.name, 'my_member');
  const [qty, no, reg, memo] = table.columns;
  assert.deepEqual(linkFields(qty as Column), linkFields(current[0].data.columns[0]), '폐기 참조 99와 동결값 유지');
  assert.deepEqual(linkFields(no as Column), linkFields(current[0].data.columns[1]), '명시 연결은 저장값 유지(투영값을 되돌려 쓰지 않음)');
  assert.deepEqual(linkFields(reg as Column), linkFields(current[0].data.columns[2]), '추론 연결은 ID를 기록하지 않는다');
  assert.deepEqual(linkFields(memo as Column), linkFields(current[0].data.columns[3]), '해제 표식과 사용자 이름 유지');
});

test('I2: 새 컬럼도 파서의 용어 ID를 기록하지 않는다(읽을 때 추론) — 단 용어 도메인과 다른 타입은 거절', () => {
  const parsed = parseDsl("Table 회원 {\n  '등록 일시'\n}", DSL_DICTIONARY);
  const reconciled = reconcileParsedDictionaryState(parsed.result, [], projectTable);
  assert.equal(reconciled.violation, undefined);
  assert.equal(reconciled.result.tables[0].columns[0].termId, undefined);
  assert.equal(reconciled.result.tables[0].columns[0].name, 'reg_dt', '초기 물리명은 자동 채움');
  assert.equal(reconciled.result.tables[0].tableTermId, undefined);
  const override = parseDsl("Table 회원 {\n  '등록 일시' ::DATE\n}", DSL_DICTIONARY);
  const rejected = reconcileParsedDictionaryState(override.result, [], projectTable);
  assert.deepEqual(rejected.violation, { table: '회원', column: '등록 일시' });
});

test('결정(메인 세션): 연결 컬럼의 :도메인/::타입 덮어쓰기는 거절하고, 해제 컬럼의 타입은 사용자 값이다', () => {
  const current = storedNodes();
  // 화면(투영)의 고객 번호 타입은 용어 도메인 '번호'의 BIGINT다. ::INT는 덮어쓰기라 거절한다.
  const parsed = parseDsl(
    "Table 회원 {\n  수량 ::INT\n  '고객 번호' ::INT [PK]\n  '등록 일시'\n  비고 ::VARCHAR(10)\n}",
    DSL_DICTIONARY,
  );
  const reconciled = reconcileParsedDictionaryState(parsed.result, current, projectTable);
  assert.deepEqual(reconciled.violation, { table: '회원', column: '고객 번호' }, '투영 BIGINT 연결 컬럼에 INT');
  const ok = parseDsl(
    "Table 회원 {\n  수량 ::INT\n  '고객 번호' ::BIGINT [PK]\n  '등록 일시'\n  비고 ::VARCHAR(10)\n}",
    DSL_DICTIONARY,
  );
  const accepted = reconcileParsedDictionaryState(ok.result, current, projectTable);
  assert.equal(accepted.violation, undefined);
  assert.equal(accepted.result.tables[0].columns[3].type, 'VARCHAR(10)', '해제 컬럼 타입은 사용자 값');
  assert.equal(accepted.result.tables[0].columns[3].termUnlinked, true);
});

/**
 * 생성 DDL을 SQL DDL 파서가 돌려주는 형태(물리명 + COMMENT 논리명, 용어 ID 없음)로 만든다.
 * Node 테스트 환경은 node-sql-parser ESM 경로를 해석하지 못하므로 파서 출력 형태를 직접 구성한다.
 *
 * @param current 저장 노드
 * @returns DDL 파싱 결과
 */
function parsedDdlOf(current: TableNode[]): DdlParseResult {
  const projected = projectNodesForOutput(current, projectTable);
  assert.match(
    generateDdl(projected, [], 'postgresql'),
    /"cust_no" BIGINT NOT NULL/,
    'DDL은 투영 물리명·타입을 담는다',
  );
  return parsedResult(
    projected.map((node) => ({
      name: node.data.label,
      comment: node.data.logicalTableName,
      columns: node.data.columns.map((column) => ({
        name: column.name,
        type: column.type,
        pk: column.pk ?? false,
        nullable: column.nullable ?? true,
        autoIncrement: column.autoIncrement ?? false,
        comment: column.logicalName,
        logicalName: column.logicalName,
      })),
    })),
  );
}

test('I2: 생성 DDL 재가져오기(물리명 대응)도 참조·표식·저장값을 보존한다', () => {
  const current = storedNodes();
  const parsed = parsedDdlOf(current);
  assert.equal(parsed.tables[0].columns[1].name, 'cust_no');
  const reconciled = reconcileParsedDictionaryState(parsed, current, projectTable, {
    typeOverrides: 'ignore',
  });
  assert.equal(reconciled.violation, undefined);
  const [table] = reconciled.result.tables;
  assert.equal(table.name, 'my_member');
  assert.equal(table.tableTermUnlinked, true);
  for (const [index, column] of table.columns.entries()) {
    assert.deepEqual(linkFields(column as Column), linkFields(current[0].data.columns[index]), column.name);
  }
});

test('Astra 공백 3: DSL 증분·전체 적용과 DDL 재가져오기 뒤 Y.Doc의 사전 소유 필드와 표식이 그대로다', () => {
  const current = storedNodes();
  const dsl = generateDsl(projectNodesForOutput(current, projectTable), [], { findTermById, findDomainById });
  const cases = [
    { name: 'dsl', result: reconcileParsedDictionaryState(parseDsl(dsl, DSL_DICTIONARY).result, current, projectTable).result },
    { name: 'ddl', result: reconcileParsedDictionaryState(parsedDdlOf(current), current, projectTable, { typeOverrides: 'ignore' }).result },
  ];
  for (const { name, result } of cases) {
    // 증분(diff) 경로
    const doc = new Y.Doc();
    migrateJsonToYDoc(doc, JSON.stringify({ nodes: current, edges: [], groups: [] }), 'test');
    const before = yDocToJson(doc);
    let updates = 0;
    doc.on('update', () => updates++);
    const snapshots = createCurrentSnapshots(current, []);
    const plan = buildErdTableDiffPlan({
      currentTables: snapshots.tables,
      currentEdges: [],
      nextTables: result.tables.map((table) => ({
        name: table.name,
        logicalTableName: table.logicalTableName || table.comment || undefined,
        tableTermId: table.tableTermId,
        tableTermUnlinked: table.tableTermUnlinked,
        columns: table.columns.map((column) => ({
          name: column.name,
          type: column.type,
          pk: column.pk,
          nullable: column.nullable,
          autoIncrement: column.autoIncrement,
          logicalName: column.logicalName || column.comment || undefined,
          termId: column.termId,
          domainId: column.domainId,
          termUnlinked: column.termUnlinked,
        })),
      })),
      nextRelations: [],
    });
    applyDiffToYDoc(doc, plan, 'test');
    const afterNodes = (JSON.parse(yDocToJson(doc)) as { nodes: TableNode[] }).nodes;
    assert.equal(afterNodes[0].data.tableTermUnlinked, true, `${name} diff: 테이블 해제 표식`);
    for (const [index, column] of afterNodes[0].data.columns.entries()) {
      assert.deepEqual(linkFields(column), linkFields(current[0].data.columns[index]), `${name} diff: ${column.name}`);
    }
    assert.equal(yDocToJson(doc), before, `${name} diff: 같은 텍스트 재적용은 문서를 바꾸지 않는다`);
    assert.equal(updates, 0, `${name} diff: update 0`);
    // 전체 교체 경로
    const full = new Y.Doc();
    full.transact(() => {
      populateFromDdl(getTablesMap(full), getEdgesMap(full), result, {
        resolveTableName: (label) => label,
        startY: 0,
      });
    });
    const replaced = (JSON.parse(yDocToJson(full)) as { nodes: TableNode[] }).nodes;
    assert.equal(replaced[0].data.tableTermUnlinked, true, `${name} full: 테이블 해제 표식`);
    for (const [index, column] of replaced[0].data.columns.entries()) {
      assert.deepEqual(linkFields(column), linkFields(current[0].data.columns[index]), `${name} full: ${column.name}`);
    }
  }
});

test('Astra P1-3: 증분 적용이 테이블을 삭제·재생성해도 해제 표식이 살아남는다', () => {
  const doc = new Y.Doc();
  migrateJsonToYDoc(doc, JSON.stringify({ nodes: storedNodes(), edges: [], groups: [] }), 'test');
  const snapshots = createCurrentSnapshots(storedNodes(), []);
  // 물리명이 완전히 다른 테이블(이름 변경 후보 불일치) → delete + add
  const plan = buildErdTableDiffPlan({
    currentTables: snapshots.tables,
    currentEdges: [],
    nextTables: [
      {
        name: 'renamed_member',
        logicalTableName: '회원',
        tableTermUnlinked: true,
        columns: [
          { name: 'id', type: 'BIGINT', pk: true, nullable: false, autoIncrement: true },
          { name: 'my_memo', type: 'TEXT', pk: false, nullable: true, autoIncrement: false, logicalName: '비고', termUnlinked: true },
        ],
      },
    ],
    nextRelations: [],
  });
  applyDiffToYDoc(doc, plan, 'test');
  const nodes = (JSON.parse(yDocToJson(doc)) as { nodes: TableNode[] }).nodes;
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].data.tableTermUnlinked, true);
  assert.equal(nodes[0].data.columns.find((column) => column.name === 'my_memo')?.termUnlinked, true);
});


test('QA B3: 주석만 바뀐 레거시 DSL "ERD만 반영"은 자동 연결 컬럼에 termId와 투영값을 기록하지 않는다', () => {
  const current: TableNode[] = [
    {
      id: 'n1',
      type: 'table',
      position: { x: 0, y: 0 },
      data: {
        label: 'event',
        logicalTableName: '이벤트',
        columns: [{ id: 'c1', name: 'reg_dt', type: 'DATE', logicalName: '등록 일시' }],
      },
    },
  ];
  const parsed = parsedResult([
    {
      name: 'event',
      logicalTableName: '이벤트',
      columns: [
        { name: 'reg_dt', type: 'TIMESTAMP', pk: false, nullable: true, autoIncrement: false, logicalName: '등록 일시', termId: 20, domainId: 13 },
      ],
    },
  ]);
  const { result, violation } = reconcileParsedDictionaryState(parsed, current, projectTable);
  assert.equal(violation, undefined);
  assert.deepEqual(linkFields(result.tables[0].columns[0] as Column), linkFields(current[0].data.columns[0]));
});
