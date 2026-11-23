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
  assert.deepEqual(rejected.violation, { reason: 'type-override', table: '회원', column: '등록 일시' });
});

test('결정(메인 세션): 연결 컬럼의 :도메인/::타입 덮어쓰기는 거절하고, 해제 컬럼의 타입은 사용자 값이다', () => {
  const current = storedNodes();
  // 화면(투영)의 고객 번호 타입은 용어 도메인 '번호'의 BIGINT다. ::INT는 덮어쓰기라 거절한다.
  const parsed = parseDsl(
    "Table 회원 {\n  수량 ::INT\n  '고객 번호' ::INT [PK]\n  '등록 일시'\n  비고 ::VARCHAR(10)\n}",
    DSL_DICTIONARY,
  );
  const reconciled = reconcileParsedDictionaryState(parsed.result, current, projectTable);
  assert.deepEqual(reconciled.violation, { reason: 'type-override', table: '회원', column: '고객 번호' }, '투영 BIGINT 연결 컬럼에 INT');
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

/** 파싱 컬럼 보조. @param name 물리명 @param logicalName 논리명 @param extra 추가 필드 @returns 컬럼 */
function col(name: string, logicalName: string, extra: Partial<DdlParseResult['tables'][number]['columns'][number]> = {}) {
  return { name, type: 'INT', pk: false, nullable: true, autoIncrement: false, logicalName, ...extra };
}

test('Astra ② 일대일: 같은 논리명의 두 컬럼은 물리명으로 각자 승계하고 한 후보를 두 번 쓰지 않는다 (DDL qty/custom)', () => {
  const current: TableNode[] = [
    { id: 'n1', type: 'table', position: { x: 0, y: 0 }, data: { label: 'order', logicalTableName: '주문', columns: [
      { id: 'c1', name: 'old', type: 'INT', logicalName: '수량', termId: 2 },
      { id: 'c2', name: 'custom', type: 'INT', logicalName: '수량', termUnlinked: true },
    ] } },
  ];
  // DDL: qty INT COMMENT '수량', custom INT COMMENT '수량' (투영 물리명 qty = 용어 2)
  const parsed = parsedResult([{ name: 'order', comment: '주문', columns: [col('qty', '수량'), col('custom', '수량')] }]);
  const { result, violation } = reconcileParsedDictionaryState(parsed, current, projectTable, { typeOverrides: 'ignore' });
  assert.equal(violation, undefined);
  const [a, b] = result.tables[0].columns;
  assert.deepEqual([a.name, a.termId, a.termUnlinked], ['old', 2, undefined]);
  assert.deepEqual([b.name, b.termId, b.termUnlinked], ['custom', undefined, true]);
});

test('Astra ② 논리명 없는 테이블은 DSL 식별자(물리명)로 대응해 해제 표식을 잃지 않는다', () => {
  const current: TableNode[] = [
    { id: 'n1', type: 'table', position: { x: 0, y: 0 }, data: { label: '회원', columns: [
      { id: 'c1', name: 'my_memo', type: 'TEXT', logicalName: '비고', termUnlinked: true },
    ] } },
  ];
  const dsl = generateDsl(projectNodesForOutput(current, projectTable), [], { findTermById, findDomainById });
  const parsed = parseDsl(dsl, DSL_DICTIONARY);
  assert.equal(parsed.result.tables[0].name, 'mbr', '파서는 회원을 단어 조합으로 재해석한다');
  const { result, violation } = reconcileParsedDictionaryState(parsed.result, current, projectTable);
  assert.equal(violation, undefined);
  assert.equal(result.tables[0].name, '회원', '저장 라벨 유지');
  assert.equal(result.tables[0].columns[0].termUnlinked, true);
  assert.equal(result.tables[0].columns[0].name, 'my_memo');
});

test('R1/R4 결정적 키: 다른 테이블로 옮긴 컬럼은 새 항목(상태 없음)이고 원래 자리의 항목은 삭제다 — 이동 추적 없음', () => {
  const current: TableNode[] = [
    { id: 'a', type: 'table', position: { x: 0, y: 0 }, data: { label: 'a', logicalTableName: 'A', columns: [
      { id: 'c1', name: 'cust_no', type: 'BIGINT', logicalName: '고객 번호', termId: 8 },
      { id: 'c2', name: 'memo', type: 'TEXT', logicalName: '비고', termUnlinked: true },
    ] } },
    { id: 'b', type: 'table', position: { x: 0, y: 0 }, data: { label: 'b', logicalTableName: 'B', columns: [] } },
  ];
  const parsed = parsedResult([
    { name: 'a', logicalTableName: 'A', columns: [col('memo', '비고', { type: 'TEXT' })] },
    { name: 'b', logicalTableName: 'B', columns: [col('cust_no', '고객 번호', { type: 'BIGINT', termId: 8, domainId: 12 })] },
  ]);
  const { result, violation } = reconcileParsedDictionaryState(parsed, current, projectTable);
  assert.equal(violation, undefined, '모호 거절 없음');
  assert.equal(result.tables[1].columns[0].termId, undefined, '새 키의 컬럼은 상태 없음(읽을 때 자동 연결)');
  assert.equal(result.tables[1].columns[0].domainId, undefined, '명시하지 않은 도메인은 기록하지 않는다(R3)');
  assert.equal(result.tables[0].columns[0].termUnlinked, true, '같은 키는 승계');
});

test('R4: 연결·해제 컬럼의 이름을 텍스트로 바꾸면 삭제+추가다 — 표식·참조가 사라지고 새 이름은 읽을 때 자동 연결된다', () => {
  const current: TableNode[] = [
    { id: 'a', type: 'table', position: { x: 0, y: 0 }, data: { label: 'a', logicalTableName: 'A', columns: [
      { id: 'c1', name: 'cust_no', type: 'BIGINT', logicalName: '고객 번호', termId: 8 },
      { id: 'c2', name: 'my_memo', type: 'TEXT', logicalName: '비고', termUnlinked: true },
    ] } },
  ];
  const parsed = parsedResult([{ name: 'a', logicalTableName: 'A', columns: [
    col('other', '다른 이름', { type: 'BIGINT' }),
    col('reg_dt', '등록 일시', { type: 'TIMESTAMP', termId: 20, domainId: 13 }),
  ] }]);
  const { result, violation } = reconcileParsedDictionaryState(parsed, current, projectTable);
  assert.equal(violation, undefined);
  assert.deepEqual(result.tables[0].columns.map((c) => [c.termId, c.termUnlinked, c.domainId]), [
    [undefined, undefined, undefined],
    [undefined, undefined, undefined],
  ]);
  assert.equal(projectTable({ label: 'a', columns: [{ id: 'n', name: 'reg_dt', type: 'TIMESTAMP', logicalName: '등록 일시' }] }).columns[0].link, 'inferred');
});

test('R1 순번: 같은 논리명 두 컬럼(QA N2)은 출현 순서로 각자 승계하고 재적용이 거절되지 않는다', () => {
  const current: TableNode[] = [
    { id: 'a', type: 'table', position: { x: 0, y: 0 }, data: { label: 'a', logicalTableName: 'A', columns: [
      { id: 'c1', name: 'old', type: 'INT', logicalName: '수량', termId: 2 },
      { id: 'c2', name: 'custom', type: 'INT', logicalName: '수량', termUnlinked: true },
    ] } },
  ];
  const parsed = parsedResult([{ name: 'a', logicalTableName: 'A', columns: [col('qty', '수량', { type: 'BIGINT', termId: 2, domainId: 11 }), col('qty', '수량', { type: 'BIGINT', termId: 2, domainId: 11 })] }]);
  const { result, violation } = reconcileParsedDictionaryState(parsed, current, projectTable);
  assert.equal(violation, undefined);
  assert.deepEqual(result.tables[0].columns.map((c) => [c.name, c.termId, c.termUnlinked]), [['old', 2, undefined], ['custom', undefined, true]]);
});

test('R1: 테이블 논리명과 라벨을 둘 다 바꾸면 새 테이블이고 옛 테이블은 삭제다(결정적, 거절 없음)', () => {
  const current: TableNode[] = [
    { id: 'a', type: 'table', position: { x: 0, y: 0 }, data: { label: 'a', logicalTableName: 'A', tableTermUnlinked: true, columns: [
      { id: 'c1', name: 'cust_no', type: 'BIGINT', logicalName: '고객 번호', termId: 8 },
    ] } },
  ];
  const parsed = parsedResult([{ name: 'z', logicalTableName: 'Z', columns: [col('cust_no', '고객 번호', { type: 'BIGINT', termId: 8 })] }]);
  const { result, violation } = reconcileParsedDictionaryState(parsed, current, projectTable);
  assert.equal(violation, undefined);
  assert.equal(result.tables[0].tableTermUnlinked, undefined);
  assert.equal(result.tables[0].columns[0].termId, undefined);
});

test('저장명 충돌: 승계한 저장 물리명과 새 컬럼의 물리명이 겹치면 duplicate-name으로 거절한다', () => {
  const current: TableNode[] = [
    { id: 'a', type: 'table', position: { x: 0, y: 0 }, data: { label: 'a', logicalTableName: 'A', columns: [
      { id: 'c1', name: 'old', type: 'INT', logicalName: '수량', termId: 2 },
    ] } },
  ];
  const parsed = parsedResult([{ name: 'a', logicalTableName: 'A', columns: [col('qty', '수량', { type: 'BIGINT', termId: 2, domainId: 11 }), col('old', '옛값', { type: 'INT' })] }]);
  const { violation } = reconcileParsedDictionaryState(parsed, current, projectTable);
  assert.deepEqual(violation, { reason: 'duplicate-name', table: 'A', column: '옛값' });
});

test('R3/R5: 새 컬럼은 텍스트에 명시한 :도메인만 기록하고, 도메인 단독 컬럼의 타입은 쓰지 않는다', () => {
  const current: TableNode[] = [
    { id: 'a', type: 'table', position: { x: 0, y: 0 }, data: { label: 'a', logicalTableName: 'A', columns: [
      { id: 'c1', name: 'no', type: 'INTEGER', logicalName: '번호', domainId: 12, termUnlinked: true },
    ] } },
  ];
  const parsed = parsedResult([{ name: 'a', logicalTableName: 'A', columns: [
    col('no', '번호', { type: 'BIGINT', domainId: 11, domainExplicit: true }),
    col('amt', '금액', { type: 'BIGINT', domainId: 12, domainExplicit: true }),
    col('cnt', '건수', { type: 'INT', domainId: 11 }),
  ] }]);
  const { result, violation } = reconcileParsedDictionaryState(parsed, current, projectTable);
  assert.equal(violation, undefined);
  const [no, amt, cnt] = result.tables[0].columns;
  assert.deepEqual([no.domainId, no.type], [11, 'INTEGER'], '다른 도메인 명시: domainId만 바꾸고 타입은 도메인 소유(저장값 유지)');
  assert.deepEqual([amt.domainId, amt.type], [12, 'BIGINT'], '새 컬럼의 명시 도메인은 기록');
  assert.equal(cnt.domainId, undefined, '명시하지 않은(용어 파생) 도메인은 기록하지 않는다');
});

test('QA B / Astra ③: 도메인 단독 컬럼의 타입은 도메인이 정하므로 같은 도메인 재적용·DDL 왕복에서 저장 타입·도메인을 쓰지 않는다', () => {
  const current: TableNode[] = [
    { id: 'a', type: 'table', position: { x: 0, y: 0 }, data: { label: 'a', logicalTableName: 'A', columns: [
      // 해제 컬럼 + 도메인 12(번호, BIGINT) 유지, 저장 타입은 옛 값
      { id: 'c1', name: 'no', type: 'INTEGER', logicalName: '번호', domainId: 12, termUnlinked: true },
    ] } },
  ];
  // DSL 재적용: 같은 도메인 → 타입은 도메인 소유, 저장값 유지
  const same = parsedResult([{ name: 'a', logicalTableName: 'A', columns: [col('no', '번호', { type: 'BIGINT', domainId: 12, domainExplicit: true })] }]);
  const r1 = reconcileParsedDictionaryState(same, current, projectTable);
  assert.equal(r1.violation, undefined);
  assert.deepEqual([r1.result.tables[0].columns[0].type, r1.result.tables[0].columns[0].domainId], ['INTEGER', 12]);
  // DDL 왕복(도메인 표현 불가): 도메인 단독 참조 보존
  const ddl = parsedResult([{ name: 'a', comment: 'A', columns: [col('no', '번호', { type: 'BIGINT' })] }]);
  const r2 = reconcileParsedDictionaryState(ddl, current, projectTable, { typeOverrides: 'ignore' });
  assert.deepEqual([r2.result.tables[0].columns[0].type, r2.result.tables[0].columns[0].domainId], ['INTEGER', 12]);
  // DSL에서 도메인을 바꾸면 새 도메인과 그 타입을 쓴다
  const changed = parsedResult([{ name: 'a', logicalTableName: 'A', columns: [col('no', '번호', { type: 'BIGINT', domainId: 11, domainExplicit: true })] }]);
  const r3 = reconcileParsedDictionaryState(changed, current, projectTable);
  assert.deepEqual([r3.result.tables[0].columns[0].type, r3.result.tables[0].columns[0].domainId], ['INTEGER', 11], 'R5: 타입은 도메인 소유라 쓰지 않는다');
  // DSL ::타입은 도메인 해제(사용자 값)
  const typed = parsedResult([{ name: 'a', logicalTableName: 'A', columns: [col('no', '번호', { type: 'VARCHAR(10)' })] }]);
  const r4 = reconcileParsedDictionaryState(typed, current, projectTable);
  assert.deepEqual([r4.result.tables[0].columns[0].type, r4.result.tables[0].columns[0].domainId], ['VARCHAR(10)', undefined]);
});
