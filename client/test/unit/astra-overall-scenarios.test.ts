/**
 * Astra 전체 리뷰 §4 검증 시나리오 (단위·통합).
 *
 * 1. 사전 개명 후 FK 생성 → DDL·Excel 본문 → 검증 패널·DSL 물리명 대조 (한 문서)
 * 2. R3·C5·R4 재적용: 증분·전체 교체 양쪽에서 Y.Doc 저장 참조까지 검사
 * 3. 미등록 초안 + 다른 탭 용어 등록 → 공유 초안 쓰기 0
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as Y from 'yjs';
import { planParsedSchemaWrite } from '../../src/collaboration/plugins/erd/erd-dictionary-writer.js';
import { writeFkRelation } from '../../src/collaboration/plugins/erd/erd-dictionary-writer.js';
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
import { parseDsl, type DslDictionary } from '../../src/lib/dsl-parser.js';
import { formatDslPreservingSource } from '../../src/lib/dsl-canonical-format.js';
import { buildDiagramDefinitionExportRequest } from '../../src/lib/diagram-definition-export.js';
import { buildErdPhysicalNameSourceEntries } from '../../src/lib/dsl-physical-name-hints.js';
import { getColumnWarning } from '../../src/lib/column-validation.js';
import { populateFromDdl } from '../../src/lib/erd-ddl-yjs-utils.js';
import { createCurrentSnapshots } from '../../src/lib/erd-diff-plan.js';
import { buildErdTableDiffPlan } from '../../src/lib/erd-diff-builder.js';
import { applyDiffToYDoc } from '../../src/lib/erd-diff-apply.js';
import {
  buildSharedDraftInputKey,
  decideSharedDraftWrite,
  type SharedDraftWriteDecision,
} from '../../src/lib/shared-draft-write-key.js';
import { writeSharedSchemaDraftSnapshot } from '../../src/lib/shared-schema-draft.js';
import { buildWordMatchIndex } from '../../src/lib/word-composition.js';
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
/** 테스트 단어 목록. @param pairs [논리명, 물리명] @returns 단어 */
function words(pairs: [string, string][]): Word[] {
  return pairs.map(([logicalName, physicalName], index) => ({
    id: index + 1,
    logicalName,
    physicalName,
    description: null,
    teamId: 1,
    dictionarySetId: 7,
    createdAt: '',
    updatedAt: '',
  }));
}

// 사전 개명 뒤: 회원 → member, 회원 번호 → member_id BIGINT (저장값은 old_tbl.old_id INT)
const WORDS = words([
  ['회원', 'member'],
  ['번호', 'id'],
  ['주문', 'orders'],
  ['미등록', 'unreg'],
  ['항목', 'item'],
]);
const DOMAINS = [domain(12, '번호형', 'BIGINT'), domain(13, '코드형', 'VARCHAR(20)')];
const SOURCE = createDictionaryProjectionSource({
  terms: [term(30, '회원', 'member', null), term(21, '회원 번호', 'member_id', 12)],
  domains: DOMAINS,
  words: WORDS,
  retiredTerms: [],
});
const project = (data: TableNodeData) => projectTableData(data, SOURCE);

const NODES: TableNode[] = [
  {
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
  },
  {
    id: 'child',
    type: 'table',
    position: { x: 300, y: 0 },
    data: {
      label: 'orders',
      logicalTableName: '주문',
      columns: [{ id: 'o', name: 'order_no', type: 'BIGINT', pk: true, nullable: false }],
    },
  },
];

/**
 * Y.Doc의 노드·엣지를 읽는다.
 *
 * @param doc 문서
 * @returns 저장 노드·엣지
 */
function read(doc: Y.Doc): { nodes: TableNode[]; edges: ERDEdge[] } {
  return JSON.parse(yDocToJson(doc)) as { nodes: TableNode[]; edges: ERDEdge[] };
}

test('§4-1: 사전 개명 후 FK 생성 → DDL·Excel 본문·검증 패널·DSL 힌트가 같은 부모 PK 값을 보인다', () => {
  const doc = new Y.Doc();
  migrateJsonToYDoc(doc, JSON.stringify({ nodes: NODES, edges: [] }), 'test');
  const decision = writeFkRelation(
    'parent',
    project(NODES[0].data),
    'child',
    NODES[1].data,
    'non-identifying',
    project,
    true,
  );
  assert.equal(decision.status, 'write');
  if (decision.status !== 'write') return;
  const applier = new ErdDocumentMutationApplier(new YjsSharedDocumentEngine(doc));
  const applied = applier.apply({
    key: 'edge:add-fk-relation',
    payload: { ...decision.value },
    affectedScopes: [],
  });
  assert.equal(applied.applied, true);

  const { nodes, edges } = read(doc);
  const projected = projectNodesForOutput(nodes, project);
  // DDL
  assert.deepEqual(findDdlNameCollisions(projected, 'postgresql'), []);
  const ddl = generateDdl(projected, edges, 'postgresql');
  assert.match(ddl, /CREATE TABLE "member"/);
  assert.match(ddl, /"member_id" BIGINT NOT NULL/, '부모 PK');
  // 자식 FK는 화면의 부모 PK 타입(BIGINT)과 기본 FK 이름 규칙(부모_PK)으로 보인다 (규칙 T: 복사한 논리명의
  // 자동 연결로 다른 이름이 보이지 않게 해제 표식).
  const childView = projected.find((node) => node.id === 'child')!;
  const fkView = childView.data.columns.find((column) => column.fk)!;
  assert.deepEqual([fkView.name, fkView.type], ['member_member_id', 'BIGINT']);
  assert.match(ddl, /CREATE TABLE "orders" \([\s\S]*"member_member_id" BIGINT,/);
  assert.match(ddl, /FOREIGN KEY \("member_member_id"\)\s+REFERENCES "member" \("member_id"\)/);
  assert.doesNotMatch(ddl, /old_id|old_tbl|\bINT\b/, '옛 부모 값이 어디에도 없다');
  // Excel 요청 본문(저장 형태 — 서버가 같은 규칙으로 투영): FK 저장 타입이 화면과 같고, 투영하면 DDL과 같다
  const body = JSON.parse(buildDiagramDefinitionExportRequest(nodes, edges, 7).content) as {
    nodes: TableNode[];
  };
  const fkStored = body.nodes.find((node) => node.id === 'child')!.data.columns.find((c) => c.fk)!;
  assert.equal(fkStored.type, 'BIGINT');
  assert.deepEqual(
    projectNodesForOutput(body.nodes, project)
      .find((node) => node.id === 'child')!
      .data.columns.map((column) => [column.name, column.type]),
    childView.data.columns.map((column) => [column.name, column.type]),
  );
  // 검증 패널(투영 컬럼): 부모 PK는 정상
  const parentView = projected.find((node) => node.id === 'parent')!;
  const warning = getColumnWarning(
    parentView.data.columns[0],
    SOURCE.findTermById,
    SOURCE.findDomainById,
    SOURCE.resolveLogicalName,
  );
  assert.equal(warning.status, null);
  // DSL 물리명 힌트(투영 노드): 옛 저장명(old_tbl/old_id)이 없다
  const hints = buildErdPhysicalNameSourceEntries(projected).join('\n');
  assert.match(hints, /member_id/);
  assert.doesNotMatch(hints, /old_id|old_tbl/);
  doc.destroy();
});

/** R3·C5 재적용 대상: 연결 PK + 도메인 단독 컬럼 + 비연결 컬럼 */
const REAPPLY: TableNode[] = [
  {
    id: 't',
    type: 'table',
    position: { x: 0, y: 0 },
    data: {
      label: 'member',
      columns: [
        { id: 'a', name: 'member_id', type: 'BIGINT', pk: true, nullable: false, termId: 21 },
        { id: 'b', name: 'code', type: 'VARCHAR(20)', nullable: true, domainId: 13 },
        { id: 'c', name: 'memo', type: 'TEXT', nullable: true },
      ],
    },
  },
];

/**
 * 승인된 결과를 Y.Doc에 증분 또는 전체 교체로 적용하고 저장 노드를 돌려준다.
 *
 * @param result 승인된 파싱 결과
 * @param mode   증분(diff) 또는 전체 교체(replace)
 * @returns 적용 뒤 저장 노드
 */
function applyTo(result: DdlParseResult, mode: 'diff' | 'replace'): TableNode[] {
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
      migrateJsonToYDoc(doc, JSON.stringify({ nodes: REAPPLY, edges: [] }), 'test');
      const current = createCurrentSnapshots(REAPPLY, []);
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
    return read(doc).nodes;
  } finally {
    doc.destroy();
  }
}

for (const mode of ['diff', 'replace'] as const) {
  test(`§4-2 (${mode}): R3 — 연결 컬럼 삭제 + 다른 물리 키 추가는 적용되고, 남은 컬럼의 저장 참조는 그대로다`, async () => {
    const ddl = await parseDdl(
      'CREATE TABLE member (other INT NOT NULL, code VARCHAR(20), memo TEXT);',
      'postgresql',
    );
    // 기준선(문서 생성문)에 있던 연결 컬럼 줄을 사용자가 지웠다 → 삭제(R4)
    const plan = planParsedSchemaWrite(ddl, REAPPLY, project, documentBaseline(REAPPLY, project, 'postgresql'));
    assert.equal(plan.violation, undefined);
    assert.ok(plan.approved);
    const [table] = applyTo(plan.approved, mode);
    const byName = new Map(table.data.columns.map((column) => [column.name, column]));
    assert.equal(byName.get('member_id'), undefined, '사라진 키는 삭제(R4)');
    assert.equal(byName.get('other')?.termId, undefined, '새 키는 상태 없음(R3)');
    assert.equal(byName.get('code')?.domainId, 13, '같은 키는 저장 도메인 승계(R2)');
  });

  test(`§4-2 (${mode}): C5 — 도메인 소유 타입 변경은 승인되지 않아 문서에 쓸 수 없다`, async () => {
    const ddl = await parseDdl(
      'CREATE TABLE member (member_id BIGINT NOT NULL, code TEXT, memo TEXT);',
      'postgresql',
    );
    const plan = planParsedSchemaWrite(ddl, REAPPLY, project);
    assert.equal(plan.violation?.reason, 'type-override');
    assert.equal(plan.approved, undefined);
    void mode;
  });
}

test('§4-2: R4 — 따옴표 테이블 이름을 정렬해도 DSL 재적용의 논리 키가 같아 참조를 잃지 않는다', () => {
  const quoted = createDictionaryProjectionSource({
    terms: [term(40, '회원  번호', 'member_no', null), term(41, '회원 번호', 'member_id', 12)],
    domains: DOMAINS,
    words: WORDS,
    retiredTerms: [],
  });
  const dictionary: DslDictionary = {
    termByName: new Map(
      [term(40, '회원  번호', 'member_no', null), term(41, '회원 번호', 'member_id', 12)].map(
        (item) => [item.logicalName, item],
      ),
    ),
    domainByName: new Map(DOMAINS.map((item) => [item.logicalName, item])),
    domainById: new Map(DOMAINS.map((item) => [item.id, item])),
    wordMatchIndex: buildWordMatchIndex(WORDS),
  };
  const current: TableNode[] = [
    {
      id: 't',
      type: 'table',
      position: { x: 0, y: 0 },
      data: {
        label: 'member_no',
        logicalTableName: '회원  번호',
        tableTermId: 40,
        columns: [],
      },
    },
  ];
  const source = "Table   '회원  번호'   {\n}\n";
  const parsed = parseDsl(source, dictionary).result;
  const formatted = formatDslPreservingSource(source, parsed.tableRanges);
  const reparsed = parseDsl(formatted, dictionary).result;
  assert.equal(reparsed.tables[0].logicalTableName, '회원  번호');
  const plan = planParsedSchemaWrite(reparsed, current, (data) => projectTableData(data, quoted));
  assert.equal(plan.violation, undefined);
  assert.equal(plan.result.tables[0].tableTermId, 40, '같은 테이블로 대응해 저장 참조를 승계');
});

test('§4-3: 미등록 용어가 든 초안을 둔 채 다른 탭에서 용어를 등록해도 공유 초안 Y.Doc update는 0이다', () => {
  const doc = new Y.Doc();
  let updates = 0;
  doc.on('update', () => updates++);
  const text = 'Table 주문 {\n  미등록 항목\n}';
  const before = parseDsl(text, {
    termByName: new Map(),
    domainByName: new Map(),
    domainById: new Map(),
    wordMatchIndex: buildWordMatchIndex(WORDS),
  }).result;
  assert.ok(before.errors.length > 0, '등록 전에는 오류');
  const inputKey = buildSharedDraftInputKey(text, {
    baselineRevision: 'r1',
    positions: {},
    confirmedBlank: false,
  });
  const first = decideSharedDraftWrite({
    inputKey,
    lastConsumedInputKey: null,
    parsePending: false,
    snapshotReady: before.errors.length === 0,
  });
  assert.equal(first.decision, 'blocked');

  // 다른 탭에서 두 용어 등록 → 같은 원문이 오류 없이 파싱된다
  const registered = parseDsl(text, {
    termByName: new Map(
      [term(50, '주문', 'orders', null), term(51, '미등록 항목', 'unreg_item', null)].map(
        (item) => [item.logicalName, item],
      ),
    ),
    domainByName: new Map(),
    domainById: new Map(),
    wordMatchIndex: buildWordMatchIndex(WORDS),
  }).result;
  assert.deepEqual(registered.errors, []);
  const second = decideSharedDraftWrite({
    inputKey,
    lastConsumedInputKey: first.consumedInputKey,
    parsePending: false,
    snapshotReady: true,
  });
  assert.equal(second.decision, 'no-new-input');
  // 패널과 같은 순서: 판정이 write일 때만 공유 초안을 쓴다.
  const writeIfDecided = (decision: SharedDraftWriteDecision) => {
    if (decision !== 'write') return;
    writeSharedSchemaDraftSnapshot(
      doc,
      {
        mode: 'dsl',
        baselineRevision: 'r1',
        schemaHash: 'h',
        tables: registered.tables,
        relations: registered.relations,
        positions: {},
        isIntentionalBlank: false,
        isConfirmedBlank: false,
      },
      'test',
    );
  };
  writeIfDecided(first.decision);
  writeIfDecided(second.decision);
  assert.equal(updates, 0);
  doc.destroy();
});
