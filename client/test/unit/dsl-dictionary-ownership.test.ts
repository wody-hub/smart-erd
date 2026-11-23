import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as Y from 'yjs';
import {
  annotateBaseline,
  planParsedSchemaWrite,
} from '../../src/collaboration/plugins/erd/erd-dictionary-writer.js';
import {
  createDictionaryProjectionSource,
  getColumnDictionaryLinkBadge,
  projectNodesForOutput,
  projectTableData,
} from '../../src/lib/dictionary-projection.js';
import { populateFromDdl } from '../../src/lib/erd-ddl-yjs-utils.js';
import {
  getEdgesMap,
  getTablesMap,
  migrateJsonToYDoc,
  yDocToJson,
} from '../../src/collaboration/yjsBridge.js';
import { parseDdl, type DdlParseResult } from '../../src/lib/ddl-parser.js';
import { generateDdl } from '../../src/lib/ddl-generator.js';
import { generateDsl } from '../../src/lib/dsl-generator.js';
import { parseDsl, type DslDictionary } from '../../src/lib/dsl-parser.js';
import { buildWordMatchIndex } from '../../src/lib/word-composition.js';
import { buildPreviewGraphFromDslParsedSchema } from '../../src/lib/dsl-preview-graph.js';
import { buildDiagramDefinitionExportRequest } from '../../src/lib/diagram-definition-export.js';
import { createCurrentSnapshots } from '../../src/lib/erd-diff-plan.js';
import { buildErdTableDiffPlan } from '../../src/lib/erd-diff-builder.js';
import { applyDiffToYDoc } from '../../src/lib/erd-diff-apply.js';
import type { Domain, Term, Word } from '../../src/types/dictionary.js';
import type { ERDEdge, TableNode, TableNodeData } from '../../src/types/erd.js';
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

const SOURCE = createDictionaryProjectionSource({
  terms: [
    term(20, '등록 일시', 'reg_dt', 11),
    term(21, '회원 번호', 'mbr_no', 12),
    term(22, '이름', 'nm', null),
    term(30, '회원', 'mbr', null),
  ],
  domains: [domain(11, 'DATE'), domain(12, 'BIGINT'), domain(13, 'VARCHAR(10)')],
  words: [
    word(1, '등록', 'reg'),
    word(2, '일시', 'dt'),
    word(3, '회원', 'mbr'),
    word(4, '번호', 'no'),
    word(5, '이름', 'nm'),
  ],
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
        {
          id: 'c2',
          name: 'mbr_no',
          type: 'BIGINT',
          logicalName: '회원 번호',
          termId: 21,
          domainId: 12,
        },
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
            domainId: 11,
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
            domainId: 11,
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
  const { result, violation } = planParsedSchemaWrite(parsed(), CURRENT, projectTable);
  assert.equal(violation, undefined);
  const [table, child] = result.tables;
  assert.equal(table.tableTermId, undefined);
  assert.equal(table.tableTermUnlinked, true);
  assert.equal(table.name, 'my_member');
  assert.equal(table.columns[0].termId, undefined);
  assert.equal(table.columns[0].termUnlinked, true);
  assert.equal(table.columns[0].name, 'my_reg');
  assert.equal(table.columns[1].termId, 21, '연결 컬럼은 저장 참조 그대로');
  assert.equal(
    child.columns[0].termId,
    undefined,
    '다른 테이블의 새 컬럼은 ID를 기록하지 않는다(읽을 때 추론)',
  );
  assert.deepEqual(result.relations, [
    {
      childTable: 'child',
      childColumn: '등록 일시',
      parentTable: 'my_member',
      parentColumn: 'my_reg',
    },
  ]);
});

test('결정 1: 전체 교체 경로도 해제 표식을 문서에 남긴다', () => {
  const doc = new Y.Doc();
  const { result } = planParsedSchemaWrite(parsed(), CURRENT, projectTable);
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

test('결정 1·②: 용어 연결 컬럼에 용어 도메인과 다른 타입을 적으면 위반으로 거절한다 (새 컬럼은 규칙 T)', () => {
  const base = parsed();
  base.tables[0].columns[1].domainId = 13; // :다른도메인 (타입 VARCHAR(10) ≠ BIGINT)
  base.tables[0].columns[1].type = 'VARCHAR(10)';
  base.tables[0].columns[1].typeExplicit = true;
  assert.deepEqual(planParsedSchemaWrite(base, CURRENT, projectTable).violation, {
    reason: 'type-override',
    table: '회원',
    column: '회원 번호',
  });
  const typed = parsed();
  typed.tables[1].columns[0].domainId = undefined; // ::TYPE (새 컬럼, 용어 20은 도메인 11 소유)
  typed.tables[1].columns[0].type = 'TIMESTAMP';
  typed.tables[1].columns[0].typeExplicit = true;
  // 규칙 T: 새 컬럼(명시 연결 없음)의 명시 타입은 거절하지 않고 해제 표식으로 명시값을 보인다.
  // 기준선: 사용자가 타입을 적기 전 텍스트
  const typedPlan = planParsedSchemaWrite(typed, CURRENT, projectTable, parsed());
  assert.equal(typedPlan.violation, undefined);
  assert.equal(typedPlan.result.tables[1].columns[0].termUnlinked, true);
  assert.equal(typedPlan.result.tables[1].columns[0].type, 'TIMESTAMP');
});

test('결정 1: 해제된 컬럼의 도메인·타입은 사용자 값이라 위반이 아니다', () => {
  const base = parsed();
  base.tables[0].columns[0].domainId = 13;
  base.tables[0].columns[0].domainExplicit = true;
  base.tables[0].columns[0].type = 'VARCHAR(10)';
  const { result, violation } = planParsedSchemaWrite(base, CURRENT, projectTable);
  assert.equal(violation, undefined);
  assert.equal(result.tables[0].columns[0].type, 'DATE');
  assert.equal(
    projectTable({ label: 'my_member', columns: [{ ...result.tables[0].columns[0], id: 'c1' }] })
      .columns[0].type,
    'VARCHAR(10)',
  );
  assert.equal(result.tables[0].columns[0].domainId, 13);
});

const ROUND_TRIP_TERMS = [
  term(31, '회원', 'member', null),
  term(32, '주문', 'orders', null),
  term(41, '회원 번호', 'member_no', 11),
  term(42, '수량', 'qty', 11),
];
const ROUND_TRIP_DOMAINS = [domain(11, 'INT'), domain(12, 'BIGINT'), domain(13, 'INT')];
const ROUND_TRIP_WORDS = [
  word(1, '회원', 'member'),
  word(2, '주문', 'orders'),
  word(3, '번호', 'no'),
  word(4, '수량', 'qty'),
];
const ROUND_TRIP_SOURCE = createDictionaryProjectionSource({
  terms: ROUND_TRIP_TERMS,
  domains: ROUND_TRIP_DOMAINS,
  words: ROUND_TRIP_WORDS,
  retiredTerms: [],
});
const roundTripProject = (data: TableNodeData) => projectTableData(data, ROUND_TRIP_SOURCE);
const ROUND_TRIP_DICTIONARY: DslDictionary = {
  termByName: new Map(ROUND_TRIP_TERMS.map((item) => [item.logicalName, item])),
  domainByName: new Map(ROUND_TRIP_DOMAINS.map((item) => [item.logicalName, item])),
  domainById: new Map(ROUND_TRIP_DOMAINS.map((item) => [item.id, item])),
  wordMatchIndex: buildWordMatchIndex(ROUND_TRIP_WORDS),
};
const ROUND_TRIP_NODES: TableNode[] = [
  {
    id: 'member',
    type: 'table',
    position: { x: 0, y: 0 },
    data: {
      label: 'old_member',
      tableTermId: 31,
      columns: [
        {
          id: 'id',
          name: 'old_id',
          type: 'SMALLINT',
          pk: true,
          nullable: false,
          autoIncrement: true,
          termId: 41,
          domainId: 12,
        },
      ],
    },
  },
  {
    id: 'orders',
    type: 'table',
    position: { x: 0, y: 0 },
    data: {
      label: 'my_orders',
      logicalTableName: '주문',
      tableTermUnlinked: true,
      columns: [
        {
          id: 'qty',
          name: 'my_qty',
          type: 'SMALLINT',
          logicalName: '수량',
          termUnlinked: true,
          domainId: 12,
          nullable: true,
        },
      ],
    },
  },
];

const ROUND_TRIP_EDGES: ERDEdge[] = [
  {
    id: 'fk-orders-member',
    source: 'member',
    target: 'orders',
    sourceHandle: 'member-id-source-right',
    targetHandle: 'orders-qty-target-left',
  },
];
const STORED_RELATION = {
  childTable: 'my_orders',
  childColumn: 'my_qty',
  parentTable: 'old_member',
  parentColumn: 'old_id',
};

/** IDs와 좌표를 빼고 저장되는 사전 필드만 비교한다. @param nodes 저장 노드 @returns 저장 필드 */
function ownershipState(nodes: TableNode[]) {
  return nodes.map(({ data }) => ({
    label: data.label,
    logicalTableName: data.logicalTableName,
    tableTermId: data.tableTermId,
    tableTermUnlinked: data.tableTermUnlinked,
    columns: data.columns.map(({ name, type, logicalName, termId, domainId, termUnlinked }) => ({
      name,
      type,
      logicalName,
      termId,
      domainId,
      termUnlinked,
    })),
  }));
}

/** 저장용 결과를 실제 전체 교체·증분 적용에 전달한다. @param result 조정한 결과 @param mode 쓰기 경로 @returns Y.Doc 저장 노드 */
function applyRoundTrip(result: DdlParseResult, mode: 'replace' | 'diff'): TableNode[] {
  const doc = new Y.Doc();
  try {
    if (mode === 'replace') {
      doc.transact(() =>
        populateFromDdl(getTablesMap(doc), getEdgesMap(doc), result, {
          resolveTableName: (name) => name,
          startY: 0,
        }),
      );
    } else {
      migrateJsonToYDoc(doc, JSON.stringify({ nodes: ROUND_TRIP_NODES, edges: [] }), 'test');
      const current = createCurrentSnapshots(ROUND_TRIP_NODES, []);
      applyDiffToYDoc(
        doc,
        buildErdTableDiffPlan({
          currentTables: current.tables,
          nextTables: result.tables.map((table) => ({
            ...table,
            logicalTableName: table.logicalTableName ?? table.comment,
            columns: table.columns.map((column) => ({
              ...column,
              logicalName: column.logicalName ?? column.comment,
            })),
          })),
          nextRelations: result.relations,
        }),
      );
    }
    const { nodes, edges } = JSON.parse(yDocToJson(doc)) as {
      nodes: TableNode[];
      edges: ERDEdge[];
    };
    assert.equal(edges.length, result.relations.length);
    return nodes;
  } finally {
    doc.destroy();
  }
}

for (const dbms of ['mysql', 'postgresql', 'sqlserver'] as const) {
  test(`${dbms}: generated DDL preserves stored ownership in both Y.Doc apply paths`, async () => {
    const ddl = generateDdl(
      projectNodesForOutput(ROUND_TRIP_NODES, roundTripProject),
      ROUND_TRIP_EDGES,
      dbms,
    );
    const parsedDdl = await parseDdl(ddl, dbms);
    assert.deepEqual(parsedDdl.errors, []);
    const reconciled = planParsedSchemaWrite(
      parsedDdl,
      ROUND_TRIP_NODES,
      roundTripProject,
    );
    assert.equal(reconciled.violation, undefined);
    assert.deepEqual(reconciled.result.relations, [STORED_RELATION]);
    assert.equal(reconciled.result.tables[0].columns[0].autoIncrement, true);
    for (const mode of ['replace', 'diff'] as const) {
      assert.deepEqual(
        ownershipState(applyRoundTrip(reconciled.result, mode)),
        ownershipState(ROUND_TRIP_NODES),
      );
    }
  });

  test(`${dbms}: accepts INT/INTEGER and refuses linked type or physical name edits`, async () => {
    const ddl = generateDdl(projectNodesForOutput(ROUND_TRIP_NODES, roundTripProject), [], dbms);
    const equivalent = await parseDdl(ddl.replace(/\bINT\b/, 'INTEGER'), dbms);
    assert.deepEqual(equivalent.errors, []);
    assert.equal(
      planParsedSchemaWrite(equivalent, ROUND_TRIP_NODES, roundTripProject).violation,
      undefined,
    );

    const changedType = await parseDdl(ddl.replace(/\bINT\b/, 'BIGINT'), dbms);
    assert.deepEqual(changedType.errors, []);
    assert.equal(
      planParsedSchemaWrite(changedType, ROUND_TRIP_NODES, roundTripProject).violation
        ?.reason,
      'type-override',
    );

    const changedName = await parseDdl(ddl.replaceAll('member_no', 'member_number'), dbms);
    assert.deepEqual(changedName.errors, []);
    // 기준선(문서 생성문)의 member_no 줄이 텍스트에서 사라졌다 — 같은 주석이 남으면 개명 거절, 없으면 사용자 삭제(R4)
    const plan = planParsedSchemaWrite(
      changedName,
      ROUND_TRIP_NODES,
      roundTripProject,
      // 실제 생성문(방언별 주석 유무 포함)을 기준선으로 쓴다 — SQL Server 생성문에는 논리명 주석이 없다.
      annotateBaseline(await parseDdl(ddl, dbms), ROUND_TRIP_NODES, roundTripProject),
    );
    if (/회원 번호/.test(ddl)) {
      // 같은 논리 주석이 텍스트에 남아 사라진 연결 컬럼을 가리킨다 → 사전 소유 물리명 개명으로 거절.
      assert.equal(plan.violation?.reason, 'physical-name-override');
      assert.equal(plan.violation?.column, '회원 번호');
    } else {
      // 주석 없는 DDL(SQL Server)은 다른 물리 키의 삭제+추가다(R3·R4, 위치로 개명 추정 금지, Astra R3).
      assert.equal(plan.violation, undefined);
      assert.ok(plan.lostState.references > 0, '사라지는 참조는 적용 확인에 집계된다');
    }
  });
}

test('MySQL COMMENT clauses decode quotes and embedded apostrophes', async () => {
  const parsedDdl = await parseDdl(
    "CREATE TABLE t (c INT COMMENT '회''원') COMMENT='주''문';",
    'mysql',
  );
  assert.deepEqual(parsedDdl.errors, []);
  assert.equal(parsedDdl.tables[0].comment, "주'문");
  assert.equal(parsedDdl.tables[0].columns[0].comment, "회'원");
});

test('DSL rejects a different explicit domain with the same type', () => {
  const { result } = parseDsl('Table 회원 {\n  회원 번호 :d13 [PK]\n}', ROUND_TRIP_DICTIONARY);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(
    planParsedSchemaWrite(result, ROUND_TRIP_NODES, roundTripProject).violation,
    {
      reason: 'domain-override',
      table: '회원',
      column: '회원 번호',
    },
  );
});

test('DSL rejects table labels that collide only after inheriting stored ownership', () => {
  const current = [
    { ...ROUND_TRIP_NODES[0], data: { ...ROUND_TRIP_NODES[0].data, label: '주문' } },
  ];
  const { result } = parseDsl(
    'Table 회원 {\n  회원 번호\n}\nTable 주문 {\n  수량\n}',
    ROUND_TRIP_DICTIONARY,
  );
  assert.deepEqual(result.errors, []);
  assert.deepEqual(planParsedSchemaWrite(result, current, roundTripProject).violation, {
    reason: 'duplicate-name',
    table: '주문',
  });
});

test('DSL omitted domain leaves a detached stored domain and type intact in Y.Doc', () => {
  const { result } = parseDsl('Table 주문 {\n  수량\n}', ROUND_TRIP_DICTIONARY);
  assert.deepEqual(result.errors, []);
  // 기준선(문서 생성문)의 회원 테이블을 사용자가 지웠다 → 삭제(R4)
  const reconciled = planParsedSchemaWrite(
    result,
    ROUND_TRIP_NODES,
    roundTripProject,
    documentBaseline(ROUND_TRIP_NODES, roundTripProject),
  );
  assert.equal(reconciled.violation, undefined);
  for (const mode of ['replace', 'diff'] as const) {
    assert.deepEqual(
      ownershipState(applyRoundTrip(reconciled.result, mode)),
      ownershipState([ROUND_TRIP_NODES[1]]),
    );
  }
});

test('new DSL text does not copy its inferred physical name, type or references into Y.Doc', () => {
  const { result } = parseDsl('Table 주문 {\n  수량\n}', ROUND_TRIP_DICTIONARY);
  assert.deepEqual(result.errors, []);
  const reconciled = planParsedSchemaWrite(result, [], roundTripProject);
  assert.equal(reconciled.violation, undefined);
  const [saved] = applyRoundTrip(reconciled.result, 'replace');
  assert.equal(saved.data.label, '주문');
  assert.equal(saved.data.tableTermId, undefined);
  assert.equal(saved.data.columns[0].name, '수량');
  assert.equal(saved.data.columns[0].type, 'VARCHAR(255)');
  assert.equal(saved.data.columns[0].termId, undefined);
  assert.equal(saved.data.columns[0].domainId, undefined);
  const projected = roundTripProject(saved.data);
  assert.equal(projected.label, 'orders');
  assert.equal(projected.columns[0].name, 'qty');
  assert.equal(projected.columns[0].type, 'INT');
  assert.equal(getColumnDictionaryLinkBadge(projected.columns[0]), 'inferred');
});

test('generated DSL keeps dictionary state in Y.Doc, preview projection and the Excel request', () => {
  const dsl = generateDsl(
    projectNodesForOutput(ROUND_TRIP_NODES, roundTripProject),
    ROUND_TRIP_EDGES,
    ROUND_TRIP_SOURCE,
  );
  const { result } = parseDsl(dsl, ROUND_TRIP_DICTIONARY);
  assert.deepEqual(result.errors, []);
  const reconciled = planParsedSchemaWrite(result, ROUND_TRIP_NODES, roundTripProject);
  assert.equal(reconciled.violation, undefined);
  assert.deepEqual(
    ownershipState(applyRoundTrip(reconciled.result, 'replace')),
    ownershipState(ROUND_TRIP_NODES),
  );
  const graph = buildPreviewGraphFromDslParsedSchema(reconciled.result);
  assert.ok(graph);
  assert.deepEqual(reconciled.result.relations, [STORED_RELATION]);
  assert.equal(graph.edges.length, 1);
  const preview = roundTripProject(graph.nodes[1].data);
  assert.equal(preview.label, 'my_orders');
  assert.equal(preview.tableLink, 'none');
  assert.equal(preview.columns[0].name, 'my_qty');
  assert.equal(preview.columns[0].type, 'BIGINT');
  assert.equal(preview.columns[0].link, 'none');
  assert.equal(getColumnDictionaryLinkBadge(preview.columns[0]), undefined);
  const request = buildDiagramDefinitionExportRequest(graph.nodes, graph.edges, 4);
  const { nodes, edges } = JSON.parse(request.content) as { nodes: TableNode[]; edges: ERDEdge[] };
  assert.equal(edges.length, 1);
  assert.deepEqual(ownershipState(nodes), ownershipState(ROUND_TRIP_NODES));
  assert.equal(request.dictionaryVersion, 4);
});

test('duplicate preview column names have unique and repeatable IDs', () => {
  const { result } = parseDsl('Table 회원 {\n  회원 번호\n  회원 번호\n}', ROUND_TRIP_DICTIONARY);
  const first = buildPreviewGraphFromDslParsedSchema(result);
  const second = buildPreviewGraphFromDslParsedSchema(result);
  assert.ok(first && second);
  const ids = first.nodes[0].data.columns.map(({ id }) => id);
  assert.equal(new Set(ids).size, 2);
  assert.deepEqual(
    ids,
    second.nodes[0].data.columns.map(({ id }) => id),
  );
});

test('apply impact counts both references and markers on removed items', () => {
  const { result } = parseDsl('Table 주문 {\n  수량 :d13\n}', ROUND_TRIP_DICTIONARY);
  const reconciled = planParsedSchemaWrite(result, ROUND_TRIP_NODES, roundTripProject);
  assert.deepEqual(reconciled.lostState, { references: 4, unlinkMarkers: 0 });
  const removed = planParsedSchemaWrite(
    { ...result, tables: [] },
    ROUND_TRIP_NODES,
    roundTripProject,
  );
  assert.deepEqual(removed.lostState, { references: 4, unlinkMarkers: 2 });
});

test('PostgreSQL timestamp aliases preserve precision and array type changes', async () => {
  const withZone = await parseDdl(
    'CREATE TABLE stamp (created TIMESTAMP(3) WITH TIME ZONE, archived INT[][]);',
    'postgresql',
  );
  assert.deepEqual(withZone.errors, []);
  assert.deepEqual(
    withZone.tables[0].columns.map(({ type }) => type),
    ['TIMESTAMP(3) WITH TIME ZONE', 'INT[][]'],
  );
});

test('MySQL ENUM values survive parsing and case-changing an enum value violates the type lock', async () => {
  const source = createDictionaryProjectionSource({
    terms: ROUND_TRIP_TERMS,
    domains: [domain(11, "ENUM('low','high')")],
    words: ROUND_TRIP_WORDS,
    retiredTerms: [],
  });
  const project = (data: TableNodeData) => projectTableData(data, source);
  const current = [ROUND_TRIP_NODES[0]];
  const ddl = generateDdl(projectNodesForOutput(current, project), [], 'mysql');
  const original = await parseDdl(ddl, 'mysql');
  assert.deepEqual(original.errors, []);
  assert.equal(planParsedSchemaWrite(original, current, project).violation, undefined);
  const edited = await parseDdl(ddl.replace("'low'", "'LOW'"), 'mysql');
  assert.deepEqual(edited.errors, []);
  assert.equal(
    planParsedSchemaWrite(edited, current, project).violation?.reason,
    'type-override',
  );
});
