/**
 * 기준선 파싱 결과 설계 (리뷰 10): 작성기는 이 편집기가 마지막으로 문서와 동기화된 시점의 텍스트(기준선) 대비
 * 사용자가 바꾼 필드에만 규칙 T·R2를 적용하고, 바뀌지 않은 필드는 저장값을 그대로 둔다(I1).
 *
 * 실제 파서 → 저장 모델 작성기 → useApplyToErd(같은 훅 인스턴스 유지) → 실제 문서 적용기(Y.Doc).
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as Y from 'yjs';
import { sourceHookHarness } from '../helpers/source-hook-harness.js';
import * as writer from '../../src/collaboration/plugins/erd/erd-dictionary-writer.js';
import { ErdDocumentMutationApplier } from '../../src/collaboration/plugins/erd/erd-document-mutation-applier.js';
import { YjsSharedDocumentEngine } from '../../src/collaboration/core/engines/yjs-shared-document-engine.js';
import * as codeSyncApplyGate from '../../src/lib/code-sync-apply-gate.js';
import {
  getGroupsMap,
  getTablesMap,
  migrateJsonToYDoc,
  yDocToJson,
} from '../../src/collaboration/yjsBridge.js';
import {
  createDictionaryProjectionSource,
  projectNodesForOutput,
  projectTableData,
} from '../../src/lib/dictionary-projection.js';
import { generateDdl } from '../../src/lib/ddl-generator.js';
import { parseDdl, type DdlParseResult } from '../../src/lib/ddl-parser.js';
import { parseDsl } from '../../src/lib/dsl-parser.js';
import { buildWordMatchIndex } from '../../src/lib/word-composition.js';
import type { DiffPlan } from '../../src/lib/erd-diff-plan.js';
import type { Domain, Term, Word } from '../../src/types/dictionary.js';
import type { TableNode, TableNodeData } from '../../src/types/erd.js';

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

/** 사전 한 판 */
interface DictionaryVersion {
  terms: Term[];
  domains: Domain[];
  words: Word[];
}

const BASE_WORDS: [string, string][] = [
  ['회원', 'mbr'],
  ['등록', 'reg'],
  ['일시', 'dt'],
  ['비고', 'rmk'],
  ['번호', 'no'],
  ['수량', 'qty'],
];
const V1: DictionaryVersion = {
  terms: [
    term(30, '회원', 'mbr', null),
    term(20, '등록 일시', 'reg_dt', 11),
    term(21, '번호', 'no', 12),
    term(22, '수량', 'qty', 12),
  ],
  domains: [domain(11, '일시형', 'TIMESTAMP'), domain(12, '정수형', 'BIGINT')],
  words: words(BASE_WORDS),
};
/** 사전만 바뀐 판들 */
const CHANGES: Record<string, DictionaryVersion> = {
  '도메인 타입 변경': {
    ...V1,
    domains: [domain(11, '일시형', 'DATE'), domain(12, '정수형', 'INT')],
  },
  '용어 물리명 변경': {
    ...V1,
    terms: [
      term(30, '회원', 'mbr', null),
      term(20, '등록 일시', 'reg_dttm', 11),
      term(21, '번호', 'no', 12),
      term(22, '수량', 'qty', 12),
    ],
  },
  '단어 추가': { ...V1, words: words([...BASE_WORDS, ['메모', 'memo']]) },
};

/**
 * 사전 판으로 투영 함수와 DSL 사전을 만든다.
 *
 * @param version 사전 판
 * @returns 투영 함수와 DSL 사전
 */
function dictionaryOf(version: DictionaryVersion) {
  const source = createDictionaryProjectionSource({ ...version, retiredTerms: [] });
  return {
    project: (data: TableNodeData) => projectTableData(data, source),
    dsl: {
      termByName: new Map(version.terms.map((item) => [item.logicalName, item])),
      domainByName: new Map(version.domains.map((item) => [item.logicalName, item])),
      domainById: new Map(version.domains.map((item) => [item.id, item])),
      wordMatchIndex: buildWordMatchIndex(version.words),
    },
  };
}

/**
 * 실제 useApplyToErd를 한 인스턴스로 유지하며 실제 문서 적용기로 적용한다.
 *
 * @param doc  문서
 * @param path 증분(diff) 또는 전체 교체(replace)
 * @returns 적용 함수
 */
function applyHarness(doc: Y.Doc, path: 'diff' | 'replace') {
  const applier = new ErdDocumentMutationApplier(new YjsSharedDocumentEngine(doc));
  const nodes = () => (JSON.parse(yDocToJson(doc)) as { nodes: TableNode[] }).nodes;
  const h = sourceHookHarness('src/hooks/useApplyToErd.ts', {
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    useAuthStore: { __esModule: true, default: () => 'user' },
    'use-diagram-erd-apply-actions': {
      useDiagramErdApplyActions: () => ({
        replaceFromDdl: (result: DdlParseResult) =>
          applier.apply({ key: 'ddl:replace', payload: { result }, affectedScopes: [] }).applied
            ? 'applied'
            : 'rejected',
        applyDiffPlan: (plan: DiffPlan) =>
          applier.apply({ key: 'diff:apply-plan', payload: { plan }, affectedScopes: [] }).value ??
          null,
        updateGroupTables: () => 'applied',
      }),
    },
    'use-diagram-erd-apply-runtime': {
      useDiagramErdApplyRuntime: () => ({
        currentNodes: nodes(),
        getCurrentNodes: nodes,
        captureBeforeState: () => ({ nodes: nodes(), edges: [], groups: [], layoutNodes: nodes() }),
        getCurrentState: () => ({ nodes: [], edges: [] }),
        applyLayout: () => 'applied',
      }),
    },
    'code-sync-apply-gate': codeSyncApplyGate,
    'erd-dictionary-writer': writer,
    'sync-policy': {
      loadSyncPolicy: () => ({ layoutMode: 'none', largeDiagramThreshold: 100 }),
      resolveLayoutMode: () => 'none',
      getAutoApplyBlockReason: () => null,
    },
    'diff-apply-rollout': {
      resolveDiffApplyRollout: () => ({ enabled: path === 'diff' }),
      loadDiffApplyLocalOverride: () => null,
    },
  });
  const hook = h.exports.useApplyToErd as (params: unknown) => {
    applyParsedToErd: () => Promise<boolean>;
    markDocumentSyncedText: (text: string) => void;
  };
  return (
    parsed: DdlParseResult,
    project: (data: TableNodeData) => ReturnType<typeof projectTableData>,
    synced?: { text: string; parsed: DdlParseResult },
  ) => {
    const render = () =>
      h.render(() =>
        hook({
          canEdit: true,
          parsing: false,
          parseResult: parsed,
          dictionaryProjection: { projectTable: project },
          parseBaselineText: () => synced?.parsed ?? null,
        }),
      );
    // 편집기가 문서로 생성한 텍스트에서 시작했다(기준선).
    if (synced) render().markDocumentSyncedText(synced.text);
    render();
    h.runEffects();
    return render().applyParsedToErd();
  };
}

const DSL_TEXT = 'Table 회원 {\n  등록 일시\n  비고 ::TEXT\n  번호 ::BIGINT\n  수량\n}';
const DDL_TEXT =
  "CREATE TABLE mbr (reg_dt TIMESTAMP, rmk TEXT);\nCOMMENT ON TABLE mbr IS '회원';\nCOMMENT ON COLUMN mbr.reg_dt IS '등록 일시';";

for (const path of ['diff', 'replace'] as const) {
  for (const [name, changed] of Object.entries(CHANGES)) {
    for (const language of ['DSL', 'DDL'] as const) {
      test(`I1 (${language}, ${name}, ${path}): 같은 텍스트를 사전 변경 뒤 다시 적용해도 Y.Doc update 0, 테이블 ID·그룹 불변`, async () => {
        const doc = new Y.Doc();
        migrateJsonToYDoc(doc, JSON.stringify({ nodes: [], edges: [] }), 'test');
        const apply = applyHarness(doc, path);
        const parse = async (version: DictionaryVersion) =>
          language === 'DSL'
            ? parseDsl(DSL_TEXT, dictionaryOf(version).dsl).result
            : await parseDdl(DDL_TEXT, 'postgresql');
        assert.equal(await apply(await parse(V1), dictionaryOf(V1).project), true);
        // 그룹에 테이블을 넣어 둔다
        const tableId = [...getTablesMap(doc).keys()][0];
        const groupApplier = new ErdDocumentMutationApplier(new YjsSharedDocumentEngine(doc));
        groupApplier.apply({ key: 'group:add', payload: { label: 'g' }, affectedScopes: [] });
        const groupId = [...getGroupsMap(doc).keys()][0];
        groupApplier.apply({
          key: 'group:update-tables',
          payload: { groupId, toAdd: [tableId], toRemove: [] },
          affectedScopes: [],
        });
        const stored = yDocToJson(doc);
        let updates = 0;
        doc.on('update', () => updates++);
        await apply(await parse(changed), dictionaryOf(changed).project);
        assert.equal(updates, 0, `${language} ${name} ${path}: 문서 쓰기 0`);
        assert.equal(yDocToJson(doc), stored);
        assert.deepEqual([...getTablesMap(doc).keys()], [tableId]);
        doc.destroy();
      });
    }
  }
}

/** 기준선 판정 대상 문서 (사전 V1) */
const PROJECT = dictionaryOf(V1).project;

test('리뷰 10 (1) T: 저장 VARCHAR(255)·추론 BIGINT 컬럼에서 사용자가 타입을 VARCHAR(255)로 바꿔 쓰면 해제 표식과 함께 그 값이 보인다', async () => {
  const current: TableNode[] = [
    {
      id: 't',
      type: 'table',
      position: { x: 0, y: 0 },
      data: {
        label: 't',
        columns: [{ id: 'c', name: 'no', type: 'VARCHAR(255)', logicalName: '번호' }],
      },
    },
  ];
  assert.equal(PROJECT(current[0].data).columns[0].type, 'BIGINT');
  // DDL: 기준선은 문서에서 생성한 텍스트
  const baselineDdl = generateDdl(projectNodesForOutput(current, PROJECT), [], 'postgresql');
  const edited = baselineDdl.replace('"no" BIGINT', '"no" VARCHAR(255)');
  const ddlPlan = writer.planParsedSchemaWrite(
    await parseDdl(edited, 'postgresql'),
    current,
    PROJECT,
    await parseDdl(baselineDdl, 'postgresql'),
  );
  assert.equal(ddlPlan.violation, undefined);
  assert.equal(ddlPlan.result.tables[0].columns[0].termUnlinked, true);
  assert.equal(ddlPlan.result.tables[0].columns[0].type, 'VARCHAR(255)');
  // DSL: `번호` → `번호 ::VARCHAR(255)`
  const dsl = dictionaryOf(V1).dsl;
  const dslPlan = writer.planParsedSchemaWrite(
    parseDsl('Table t {\n  번호 ::VARCHAR(255)\n}', dsl).result,
    current,
    PROJECT,
    parseDsl('Table t {\n  번호\n}', dsl).result,
  );
  assert.equal(dslPlan.result.tables[0].columns[0].termUnlinked, true);
  assert.equal(dslPlan.result.tables[0].columns[0].type, 'VARCHAR(255)');
});

test('리뷰 10 (2) R2: 명시 연결 컬럼(저장 old_id, 화면 id)의 물리명을 DDL에서 old_id로 바꾸면 거절한다', async () => {
  const current: TableNode[] = [
    {
      id: 't',
      type: 'table',
      position: { x: 0, y: 0 },
      data: {
        label: 't',
        columns: [{ id: 'c', name: 'old_id', type: 'BIGINT', logicalName: '번호', termId: 21 }],
      },
    },
  ];
  const baselineDdl = generateDdl(projectNodesForOutput(current, PROJECT), [], 'postgresql');
  assert.match(baselineDdl, /"no" BIGINT/);
  const edited = baselineDdl.replaceAll('"no"', '"old_id"');
  const plan = writer.planParsedSchemaWrite(
    await parseDdl(edited, 'postgresql'),
    current,
    PROJECT,
    await parseDdl(baselineDdl, 'postgresql'),
  );
  assert.equal(plan.violation?.reason, 'physical-name-override');
});

test('리뷰 10: 한 줄만 고친 적용(증분·전체 교체)에서 다른 줄의 저장값은 그대로다', async () => {
  for (const path of ['diff', 'replace'] as const) {
    const doc = new Y.Doc();
    migrateJsonToYDoc(doc, JSON.stringify({ nodes: [], edges: [] }), 'test');
    const apply = applyHarness(doc, path);
    const dsl = dictionaryOf(V1).dsl;
    await apply(parseDsl(DSL_TEXT, dsl).result, PROJECT);
    const before = (JSON.parse(yDocToJson(doc)) as { nodes: TableNode[] }).nodes[0].data.columns;
    const changed = dictionaryOf(CHANGES['도메인 타입 변경']);
    // 사전이 바뀐 뒤 사용자가 비고 한 줄만 고친다
    await apply(
      parseDsl(DSL_TEXT.replace('비고 ::TEXT', '비고 ::VARCHAR(10)'), changed.dsl).result,
      changed.project,
    );
    const after = (JSON.parse(yDocToJson(doc)) as { nodes: TableNode[] }).nodes[0].data.columns;
    const pick = (columns: typeof before) =>
      columns
        .filter((column) => column.logicalName !== '비고')
        .map(({ name, type, logicalName, termId, domainId, termUnlinked }) => ({
          name,
          type,
          logicalName,
          termId,
          domainId,
          termUnlinked,
        }));
    assert.deepEqual(pick(after), pick(before), path);
    assert.equal(after.find((column) => column.logicalName === '비고')?.type, 'VARCHAR(10)', path);
    doc.destroy();
  }
});

/**
 * 문서를 만들고 그 문서로 생성한 DDL을 기준선으로 돌려준다.
 *
 * @param nodes   저장 노드
 * @param project 투영 함수
 * @returns 문서, 생성 DDL과 그 파싱 결과
 */
async function seeded(
  nodes: TableNode[],
  project: (data: TableNodeData) => ReturnType<typeof projectTableData>,
) {
  const doc = new Y.Doc();
  migrateJsonToYDoc(doc, JSON.stringify({ nodes, edges: [] }), 'test');
  const text = generateDdl(projectNodesForOutput(nodes, project), [], 'postgresql');
  return { doc, synced: { text, parsed: await parseDdl(text, 'postgresql') } };
}

/** 문서의 저장 노드 @param doc 문서 @returns 노드 */
const storedNodes = (doc: Y.Doc) => (JSON.parse(yDocToJson(doc)) as { nodes: TableNode[] }).nodes;

for (const path of ['diff', 'replace'] as const) {
  test(`리뷰 11 (1) [R] (${path}): DDL 컬럼 순서만 바꿔 적용하면 그 순서가 저장된다`, async () => {
    const doc = new Y.Doc();
    migrateJsonToYDoc(doc, JSON.stringify({ nodes: [], edges: [] }), 'test');
    const apply = applyHarness(doc, path);
    assert.equal(
      await apply(await parseDdl('CREATE TABLE t (a INT, b INT);', 'postgresql'), PROJECT),
      true,
    );
    assert.equal(
      await apply(await parseDdl('CREATE TABLE t (b INT, a INT);', 'postgresql'), PROJECT),
      true,
    );
    // 증분 경로는 dev와 같이 순서를 연산으로 보지 않는다(쓰기 없음). 전체 교체는 dev와 같이 텍스트 순서를 저장한다.
    assert.deepEqual(
      storedNodes(doc)[0].data.columns.map(({ name }) => name),
      path === 'replace' ? ['b', 'a'] : ['a', 'b'],
    );
    doc.destroy();
  });

  test(`리뷰 11 (2) (${path}): 빈 ERD의 첫 DDL은 빈 기준선 — 주석 용어 추론보다 적은 custom_no TEXT가 보인다`, async () => {
    const doc = new Y.Doc();
    migrateJsonToYDoc(doc, JSON.stringify({ nodes: [], edges: [] }), 'test');
    const apply = applyHarness(doc, path);
    const ddl = "CREATE TABLE t (custom_no TEXT);\nCOMMENT ON COLUMN t.custom_no IS '번호';";
    assert.equal(await apply(await parseDdl(ddl, 'postgresql'), PROJECT), true);
    const [column] = projectNodesForOutput(storedNodes(doc), PROJECT)[0].data.columns;
    assert.deepEqual([column.name, column.type], ['custom_no', 'TEXT']);
    assert.equal(storedNodes(doc)[0].data.columns[0].termUnlinked, true);
    doc.destroy();
  });

  for (const link of ['inferred', 'explicit'] as const) {
    test(`리뷰 11 (3) (${path}, ${link}): 사전 물리명만 바뀐 뒤 무편집 DDL 재적용은 쓰지 않는다 (컬럼·테이블 ID 불변)`, async () => {
      const nodes: TableNode[] = [
        {
          id: 't',
          type: 'table',
          position: { x: 0, y: 0 },
          data: {
            label: 't',
            columns: [
              {
                id: 'c',
                name: 'old_no',
                type: 'BIGINT',
                logicalName: '번호',
                ...(link === 'explicit' ? { termId: 21 } : {}),
              },
            ],
          },
        },
      ];
      assert.equal(PROJECT(nodes[0].data).columns[0].name, 'no');
      const { doc, synced } = await seeded(nodes, PROJECT);
      const renamed = dictionaryOf({
        ...V1,
        terms: V1.terms.map((item) =>
          item.id === 21 ? { ...item, physicalName: 'new_no' } : item,
        ),
      }).project;
      const stored = yDocToJson(doc);
      let updates = 0;
      doc.on('update', () => updates++);
      const apply = applyHarness(doc, path);
      assert.equal(await apply(synced.parsed, renamed, synced), true);
      assert.equal(updates, 0);
      assert.equal(yDocToJson(doc), stored);
      doc.destroy();
    });
  }
}

test('리뷰 11 (4) R2: 명시 연결 테이블의 DDL 개명(화면 mbr → 저장명 old_tbl, 주석 유지)은 거절하고 아무것도 쓰지 않는다', async () => {
  const nodes: TableNode[] = [
    {
      id: 't',
      type: 'table',
      position: { x: 0, y: 0 },
      data: {
        label: 'old_tbl',
        logicalTableName: '회원',
        tableTermId: 30,
        columns: [{ id: 'c', name: 'no', type: 'BIGINT', logicalName: '번호', termId: 21 }],
      },
    },
  ];
  assert.equal(PROJECT(nodes[0].data).label, 'mbr');
  const { doc, synced } = await seeded(nodes, PROJECT);
  const edited = await parseDdl(synced.text.replaceAll('"mbr"', '"old_tbl"'), 'postgresql');
  const plan = writer.planParsedSchemaWrite(edited, storedNodes(doc), PROJECT, synced.parsed);
  assert.equal(plan.violation?.reason, 'physical-name-override');
  const stored = yDocToJson(doc);
  for (const path of ['diff', 'replace'] as const) {
    assert.equal(await applyHarness(doc, path)(edited, PROJECT, synced), false);
  }
  assert.equal(yDocToJson(doc), stored);
  doc.destroy();
});

test('리뷰 11 (5): 도메인 단독 컬럼에 주석만 더하면 사전이 바꾼 타입(BIGINT→INT)을 검사하지 않는다 — 도메인 유지', async () => {
  const nodes: TableNode[] = [
    {
      id: 't',
      type: 'table',
      position: { x: 0, y: 0 },
      data: { label: 't', columns: [{ id: 'c', name: 'cnt', type: 'BIGINT', domainId: 12 }] },
    },
  ];
  const { doc, synced } = await seeded(nodes, PROJECT);
  assert.match(synced.text, /"cnt" BIGINT/);
  const changed = dictionaryOf(CHANGES['도메인 타입 변경']).project;
  const edited = await parseDdl(
    `${synced.text.trimEnd()}\nCOMMENT ON COLUMN "t"."cnt" IS '비고';\n`,
    'postgresql',
  );
  const plan = writer.planParsedSchemaWrite(edited, storedNodes(doc), changed, synced.parsed);
  assert.equal(plan.violation, undefined);
  const [column] = plan.result.tables[0].columns;
  assert.equal(column.domainId, 12);
  assert.equal(column.logicalName, '비고');
  doc.destroy();
});
