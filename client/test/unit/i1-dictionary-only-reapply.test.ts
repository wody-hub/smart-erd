/**
 * 기준선 파싱 결과 설계 (리뷰 10): 작성기는 이 편집기가 마지막으로 문서와 동기화된 시점의 텍스트(기준선) 대비
 * 사용자가 바꾼 필드에만 규칙 T·R2를 적용하고, 바뀌지 않은 필드는 저장값을 그대로 둔다(I1).
 *
 * 실제 파서 → 저장 모델 작성기 → useApplyToErd(같은 훅 인스턴스 유지) → 실제 문서 적용기(Y.Doc).
 */
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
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
import { buildPreviewGraphFromDslParsedSchema } from '../../src/lib/dsl-preview-graph.js';
import { buildDocumentDslBaseline } from '../../src/lib/dsl-document-baseline.js';
import { generateDsl } from '../../src/lib/dsl-generator.js';
import { buildPreviewDraftOverlayGraph } from '../../src/lib/preview-draft-merge.js';
import {
  getSharedSchemaDraftMap,
  readSharedSchemaDraftSnapshot,
  writeSharedSchemaDraftSnapshot,
} from '../../src/lib/shared-schema-draft.js';
import { approvedForTest } from '../helpers/approved-write.js';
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
  /** 오류 토스트 (키와 값) */
  const toasts: string[] = [];
  const h = sourceHookHarness('src/hooks/useApplyToErd.ts', {
    'react-i18next': {
      useTranslation: () => ({
        t: (key: string, values?: object) => (values ? `${key} ${JSON.stringify(values)}` : key),
      }),
    },
    sonner: {
      toast: {
        error: (message: string) => toasts.push(message),
        success: () => undefined,
        info: () => undefined,
        warning: () => undefined,
      },
    },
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
        captureBeforeState: () => ({
          nodes: nodes(),
          edges: (JSON.parse(yDocToJson(doc)) as { edges: unknown[] }).edges,
          groups: [],
          layoutNodes: nodes(),
        }),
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
    executeApply: () => void;
    markDocumentSyncedText: (text: string) => void;
  };
  /** 투영 함수 */
  type Project = (data: TableNodeData) => ReturnType<typeof projectTableData>;
  /**
   * 기준선을 정하고 렌더한다.
   *
   * @param parsed  적용할 파싱 결과
   * @param project 적용 시점 사전
   * @param synced  편집기가 문서로 생성한 텍스트에서 시작했으면 그 텍스트·파싱·당시 사전
   * @returns 렌더 함수
   */
  const prepare = (
    parsed: DdlParseResult,
    project: Project,
    synced?: { text: string; parsed: DdlParseResult; project?: Project },
  ) => {
    const renderWith = (projectTable: Project) =>
      h.render(() =>
        hook({
          canEdit: true,
          parsing: false,
          parseResult: parsed,
          hasBlockingParseErrors: PARSE_ERROR_RESULTS.has(parsed),
          dictionaryProjection: { projectTable },
          parseBaselineText: () => synced?.parsed ?? null,
        }),
      );
    // 편집기가 문서로 생성한 텍스트에서 시작했다(기준선 — 생성 당시 사전).
    if (synced) renderWith(synced.project ?? project).markDocumentSyncedText(synced.text);
    renderWith(project);
    h.runEffects();
    return () => renderWith(project);
  };
  const apply = (
    parsed: DdlParseResult,
    project: Project,
    synced?: { text: string; parsed: DdlParseResult; project?: Project },
  ) => prepare(parsed, project, synced)().applyParsedToErd();
  /**
   * 수동 적용(확인 후 실행)한다.
   *
   * @param parsed  적용할 파싱 결과
   * @param project 적용 시점 사전
   * @param synced  기준선
   */
  const manual = async (
    parsed: DdlParseResult,
    project: Project,
    synced?: { text: string; parsed: DdlParseResult; project?: Project },
  ) => {
    prepare(parsed, project, synced)().executeApply();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  /**
   * 편집기에 문서 생성문을 넣었음을 훅에 알린다 (적용 없이 기준선만 정한다).
   *
   * @param synced 생성문·파싱·당시 사전
   */
  const mark = (synced: { text: string; parsed: DdlParseResult; project: Project }) => {
    prepare(synced.parsed, synced.project, synced);
  };
  /**
   * 적용 버튼을 눌러 확인 대화상자 설명을 읽는다 (쓰기 없음).
   *
   * @param parsed  적용할 파싱 결과
   * @param project 현재 사전
   * @param synced  기준선
   * @returns 확인 설명
   */
  const confirmText = (
    parsed: DdlParseResult,
    project: Project,
    synced?: { text: string; parsed: DdlParseResult; project?: Project },
  ) => {
    const render = prepare(parsed, project, synced) as unknown as () => {
      handleApply: () => void;
      confirmDescription: string;
    };
    render().handleApply();
    return render().confirmDescription;
  };
  /**
   * 편집기가 공유 초안 원문을 복원했다 (기준선 = 문서 생성문, 복원 원문은 확인 표시용).
   *
   * @param text   복원한 원문
   * @param synced 문서 생성문·파싱·당시 사전
   */
  const restore = (
    text: string,
    synced: { text: string; parsed: DdlParseResult; project: Project },
  ) => {
    const renderWith = () =>
      h.render(() =>
        hook({
          canEdit: true,
          parsing: false,
          parseResult: synced.parsed,
          dictionaryProjection: { projectTable: synced.project },
          parseBaselineText: (value: string) =>
            value === synced.text ? synced.parsed : parseDsl(value, dictionaryOf(V1).dsl).result,
        }),
      ) as unknown as {
        markDocumentSyncedText: (text: string) => void;
        markRestoredText: (text: string) => void;
      };
    renderWith().markDocumentSyncedText(synced.text);
    renderWith().markRestoredText(text);
  };
  return Object.assign(apply, { toasts, manual, mark, confirmText, restore });
}

/** 편집기에 오류가 표시되는 파싱 결과 (패널이 훅에 알려 주는 오류 여부) */
const PARSE_ERROR_RESULTS = new WeakSet<DdlParseResult>();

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

/** 사전 물리명(·논리명)만 바꾼 판 @param physicalName 물리명 @param logicalName 논리명 @returns 투영 */
const renamedTerm21 = (physicalName: string, logicalName = '번호') =>
  dictionaryOf({
    ...V1,
    terms: V1.terms.map((item) => (item.id === 21 ? { ...item, physicalName, logicalName } : item)),
  }).project;

/** 명시 연결(termId 21) 컬럼 하나짜리 문서 @param name 저장 물리명 @returns 노드 */
const explicitDoc = (name = 'old_no'): TableNode[] => [
  {
    id: 't',
    type: 'table',
    position: { x: 0, y: 0 },
    data: {
      label: 't',
      columns: [
        { id: 'k', name: 'id', type: 'BIGINT' },
        { id: 'c', name, type: 'BIGINT', logicalName: '번호', termId: 21 },
      ],
    },
  },
];

for (const path of ['diff', 'replace'] as const) {
  test(`리뷰 12 (1) [R] (${path}): DDL 테이블 순서만 바꿔 적용하면 전체 교체는 그 순서를 저장한다`, async () => {
    const doc = new Y.Doc();
    migrateJsonToYDoc(doc, JSON.stringify({ nodes: [], edges: [] }), 'test');
    const apply = applyHarness(doc, path);
    const ab = 'CREATE TABLE a (x INT);\nCREATE TABLE b (y INT);';
    const ba = 'CREATE TABLE b (y INT);\nCREATE TABLE a (x INT);';
    assert.equal(await apply(await parseDdl(ab, 'postgresql'), PROJECT), true);
    assert.equal(await apply(await parseDdl(ba, 'postgresql'), PROJECT), true);
    assert.deepEqual(
      storedNodes(doc).map(({ data }) => data.label),
      path === 'replace' ? ['b', 'a'] : ['a', 'b'],
    );
    doc.destroy();
  });

  test(`리뷰 12 (2) (${path}): 사전 물리명 변경 뒤 명시 연결 컬럼의 주석만 바꾸면 R2 거절 (ID·termId 유지)`, async () => {
    const { doc, synced } = await seeded(explicitDoc(), PROJECT);
    const edited = synced.text.replace("IS '번호'", "IS '비고'");
    assert.notEqual(edited, synced.text);
    const stored = yDocToJson(doc);
    const apply = applyHarness(doc, path);
    await apply.manual(await parseDdl(edited, 'postgresql'), renamedTerm21('new_no'), {
      ...synced,
      project: PROJECT,
    });
    assert.equal(yDocToJson(doc), stored);
    assert.equal(apply.toasts.length, 1);
    doc.destroy();
  });

  test(`리뷰 12 (3) (${path}): 사전 논리명·물리명을 함께 바꾼 뒤 무편집 DDL 재적용은 쓰지 않는다 (명시 연결 유지)`, async () => {
    const { doc, synced } = await seeded(explicitDoc(), PROJECT);
    const stored = yDocToJson(doc);
    let updates = 0;
    doc.on('update', () => updates++);
    const apply = applyHarness(doc, path);
    await apply.manual(synced.parsed, renamedTerm21('new_no', '새번호'), {
      ...synced,
      project: PROJECT,
    });
    assert.equal(updates, 0);
    assert.equal(yDocToJson(doc), stored);
    assert.deepEqual(apply.toasts, []);
    doc.destroy();
  });

  test(`리뷰 12 원칙 (${path}): 기준선에 있던 명시 연결 줄을 사용자가 지우면 삭제(R4), 기준선에 없던(이후 생긴) 명시 연결 컬럼이 텍스트에 없으면 거절`, async () => {
    // 사용자 삭제: 기준선의 "no" 줄과 주석을 지운다 → 적용된다
    const deleted = await seeded(explicitDoc('no'), PROJECT);
    const removed = deleted.synced.text
      .replace(/,\s*"no" BIGINT/, '')
      .replace(/COMMENT ON COLUMN "t"\."no"[^\n]*\n?/, '');
    assert.doesNotMatch(removed, /"no"/);
    const applyDeleted = applyHarness(deleted.doc, path);
    await applyDeleted.manual(await parseDdl(removed, 'postgresql'), PROJECT, deleted.synced);
    // 전체 교체는 dev와 같이 ID를 새로 만든다 — 이름으로 확인한다
    assert.deepEqual(
      storedNodes(deleted.doc)[0].data.columns.map(({ name }) => name),
      ['id'],
    );
    deleted.doc.destroy();
    // 기준선 뒤에 생긴 명시 연결 컬럼: 기준선은 id만 있던 문서에서 생성했다 → 거절
    const later = explicitDoc('no');
    const { doc, synced } = await seeded(
      [{ ...later[0], data: { ...later[0].data, columns: [later[0].data.columns[0]] } }],
      PROJECT,
    );
    doc.destroy();
    const live = new Y.Doc();
    migrateJsonToYDoc(live, JSON.stringify({ nodes: later, edges: [] }), 'test');
    const stored = yDocToJson(live);
    const apply = applyHarness(live, path);
    // 기준선 표시는 id만 있던 문서 시점이다
    const before = new Y.Doc();
    migrateJsonToYDoc(
      before,
      JSON.stringify({
        nodes: [{ ...later[0], data: { ...later[0].data, columns: [later[0].data.columns[0]] } }],
        edges: [],
      }),
      'test',
    );
    const plan = writer.planParsedSchemaWrite(
      synced.parsed,
      later,
      PROJECT,
      writer.annotateBaseline(synced.parsed, storedNodes(before), PROJECT),
    );
    assert.equal(plan.violation?.reason, 'linked-item-missing');
    before.destroy();
    await apply.manual(synced.parsed, PROJECT);
    assert.equal(
      yDocToJson(live),
      stored,
      '훅 기준선(적용 직전 문서와 맞춘 적 없음)에서도 지우지 않는다',
    );
    live.destroy();
  });

  test(`리뷰 12 (5) (${path}): 도메인 단독 컬럼에 용어 주석만 더하면 저장 타입은 그대로 (투영값을 저장하지 않음)`, async () => {
    const nodes: TableNode[] = [
      {
        id: 't',
        type: 'table',
        position: { x: 0, y: 0 },
        data: { label: 't', columns: [{ id: 'c', name: 'cnt', type: 'BIGINT', domainId: 12 }] },
      },
    ];
    const { doc, synced } = await seeded(nodes, PROJECT);
    const changed = dictionaryOf(CHANGES['도메인 타입 변경']).project;
    const edited = `${synced.text.trimEnd()}\nCOMMENT ON COLUMN "t"."cnt" IS '번호';\n`;
    const apply = applyHarness(doc, path);
    await apply.manual(await parseDdl(edited, 'postgresql'), changed, {
      ...synced,
      project: PROJECT,
    });
    const [column] = storedNodes(doc)[0].data.columns;
    assert.equal(column.type, 'BIGINT', '저장 타입 유지');
    assert.equal(column.domainId, 12);
    assert.equal(column.termUnlinked, true);
    const [shown] = projectNodesForOutput(storedNodes(doc), changed)[0].data.columns;
    assert.deepEqual([shown.name, shown.type], ['cnt', 'INT']);
    doc.destroy();
  });
}

test('리뷰 12 (4): 공유 원문 복원 뒤 새로 쓴 `번호 ::TEXT`는 규칙 T — 복원 경로가 문서 생성문을 기준선으로 둔다', () => {
  const dsl = dictionaryOf(V1).dsl;
  const nodes: TableNode[] = [
    {
      id: 't',
      type: 'table',
      position: { x: 0, y: 0 },
      data: {
        label: '회원',
        logicalTableName: '회원',
        columns: [{ id: 'q', name: 'qty', type: 'BIGINT', logicalName: '수량' }],
      },
    },
  ];
  const generated = 'Table 회원 {\n  수량\n}';
  const baseline = writer.annotateBaseline(parseDsl(generated, dsl).result, nodes, PROJECT);
  const restoredThenTyped = parseDsl('Table 회원 {\n  수량\n  번호 ::TEXT\n}', dsl).result;
  const plan = writer.planParsedSchemaWrite(restoredThenTyped, nodes, PROJECT, baseline);
  assert.equal(plan.violation, undefined);
  const added = plan.result.tables[0].columns[1];
  assert.deepEqual([added.type, added.termUnlinked], ['TEXT', true]);
  // 패널: 복원 경로마다 문서 생성문을 기준선으로 기록한다
  const panel = readFileSync('src/components/erd/DslCodeEditorPanel.tsx', 'utf8');
  const restores = panel.match(/markRestoredDraftBaseline\([^)]*\);\n\s*syncCodeChange\(/g) ?? [];
  assert.ok(restores.length >= 4, `복원 경로 ${restores.length}곳`);
});

test('리뷰 12 (6): 테이블 단위 거절은 테이블 문구로 알린다 (컬럼 빈 서식 없음)', async () => {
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
  const { doc, synced } = await seeded(nodes, PROJECT);
  const apply = applyHarness(doc, 'diff');
  await apply.manual(
    await parseDdl(synced.text.replaceAll('"mbr"', '"old_tbl"'), 'postgresql'),
    PROJECT,
    { ...synced, project: PROJECT },
  );
  assert.equal(apply.toasts.length, 1);
  assert.match(apply.toasts[0], /^erd\.codeEditor\.dictionaryTableLockedApply /);
  doc.destroy();
});

for (const path of ['diff', 'replace'] as const) {
  test(`리뷰 13 (1) [R] (${path}): 사전 개명 뒤 무편집 승인 다음에도 같은 편집기의 후속 편집(일반 컬럼 추가·연결 줄 삭제)이 적용된다`, async () => {
    const { doc, synced } = await seeded(explicitDoc(), PROJECT);
    const renamed = renamedTerm21('new_no');
    const apply = applyHarness(doc, path);
    await apply.manual(synced.parsed, renamed, { ...synced, project: PROJECT });
    assert.deepEqual(apply.toasts, []);
    // 같은 편집기(같은 훅): 일반 컬럼 memo 추가
    const withMemo = synced.text.replace('"id" BIGINT', '"id" BIGINT,\n  "memo" TEXT');
    assert.notEqual(withMemo, synced.text);
    await apply.manual(await parseDdl(withMemo, 'postgresql'), renamed);
    assert.deepEqual(apply.toasts, []);
    assert.ok(storedNodes(doc)[0].data.columns.some(({ name }) => name === 'memo'));
    // 연결 컬럼 줄 삭제
    const removed = withMemo
      .replace(/,\s*"no" BIGINT/, '')
      .replace(/COMMENT ON COLUMN "t"\."no"[^\n]*\n?/, '');
    await apply.manual(await parseDdl(removed, 'postgresql'), renamed);
    assert.deepEqual(apply.toasts, []);
    assert.deepEqual(
      storedNodes(doc)[0].data.columns.map(({ name }) => name),
      ['id', 'memo'],
    );
    doc.destroy();
  });

  test(`리뷰 13 (2) (${path}): 사전에서 명시 연결 두 컬럼의 물리명을 맞바꾼 뒤 no의 NOT NULL을 빼면 21이 바뀐다 (기준선 ID 우선)`, async () => {
    const nodes: TableNode[] = [
      {
        id: 't',
        type: 'table',
        position: { x: 0, y: 0 },
        data: {
          label: 't',
          columns: [
            {
              id: 'c21',
              name: 'no',
              type: 'BIGINT',
              logicalName: '번호',
              termId: 21,
              nullable: false,
            },
            {
              id: 'c22',
              name: 'qty',
              type: 'BIGINT',
              logicalName: '수량',
              termId: 22,
              nullable: false,
            },
          ],
        },
      },
    ];
    const { doc, synced } = await seeded(nodes, PROJECT);
    assert.match(synced.text, /"no" BIGINT NOT NULL/);
    const swapped = dictionaryOf({
      ...V1,
      terms: V1.terms.map((item) =>
        item.id === 21
          ? { ...item, physicalName: 'qty' }
          : item.id === 22
            ? { ...item, physicalName: 'no' }
            : item,
      ),
    }).project;
    const edited = synced.text.replace('"no" BIGINT NOT NULL', '"no" BIGINT');
    const apply = applyHarness(doc, path);
    await apply.manual(await parseDdl(edited, 'postgresql'), swapped, {
      ...synced,
      project: PROJECT,
    });
    const byTerm = new Map(storedNodes(doc)[0].data.columns.map((c) => [c.termId, c.nullable]));
    assert.equal(byTerm.get(21), true, '사용자가 고친 줄(기준선의 21)');
    assert.equal(byTerm.get(22), false, '22는 그대로');
    doc.destroy();
  });

  test(`리뷰 13 (3) (${path}): 저장 순서(자식→부모)와 생성 순서(부모→자식)가 달라도 무편집 승인은 쓰지 않는다 (테이블 ID·그룹 유지)`, async () => {
    const nodes: TableNode[] = [
      {
        id: 'child',
        type: 'table',
        position: { x: 0, y: 0 },
        data: {
          label: 'child',
          columns: [
            { id: 'cid', name: 'id', type: 'BIGINT', pk: true, nullable: false },
            { id: 'cfk', name: 'parent_id', type: 'BIGINT', nullable: true },
          ],
        },
      },
      {
        id: 'parent',
        type: 'table',
        position: { x: 300, y: 0 },
        data: {
          label: 'parent',
          columns: [{ id: 'pid', name: 'id', type: 'BIGINT', pk: true, nullable: false }],
        },
      },
    ];
    const edges = [
      {
        id: 'e-parent-pid-source-child-cfk-target',
        source: 'parent',
        target: 'child',
        sourceHandle: 'parent-pid-source',
        targetHandle: 'child-cfk-target',
        type: 'relation',
        data: { relationType: 'non-identifying' },
      },
    ];
    const doc = new Y.Doc();
    migrateJsonToYDoc(doc, JSON.stringify({ nodes, edges }), 'test');
    const text = generateDdl(projectNodesForOutput(nodes, PROJECT), edges as never, 'postgresql');
    assert.ok(text.indexOf('"parent"') < text.indexOf('"child"'), '생성기는 부모→자식');
    const parsed = await parseDdl(text, 'postgresql');
    const stored = yDocToJson(doc);
    let updates = 0;
    doc.on('update', () => updates++);
    const apply = applyHarness(doc, path);
    await apply.manual(parsed, PROJECT, { text, parsed, project: PROJECT });
    assert.deepEqual(apply.toasts, []);
    assert.equal(updates, 0);
    assert.equal(yDocToJson(doc), stored);
    doc.destroy();
  });

  test(`리뷰 13 (4) (${path}): 추론 컬럼의 주석만 바꿔 이름 보정·해제 표식이 필요해도 편집하지 않은 저장 타입은 그대로`, async () => {
    const nodes: TableNode[] = [
      {
        id: 't',
        type: 'table',
        position: { x: 0, y: 0 },
        data: {
          label: 't',
          columns: [{ id: 'c', name: 'number', type: 'TEXT', logicalName: '번호', domainId: 12 }],
        },
      },
    ];
    const shownBefore = PROJECT(nodes[0].data).columns[0];
    assert.deepEqual(
      [shownBefore.name, shownBefore.type, shownBefore.link],
      ['no', 'BIGINT', 'inferred'],
    );
    const { doc, synced } = await seeded(nodes, PROJECT);
    const edited = synced.text.replace("IS '번호'", "IS '수량'");
    const apply = applyHarness(doc, path);
    await apply.manual(await parseDdl(edited, 'postgresql'), PROJECT, {
      ...synced,
      project: PROJECT,
    });
    assert.deepEqual(apply.toasts, []);
    const [column] = storedNodes(doc)[0].data.columns;
    assert.equal(column.type, 'TEXT', '편집하지 않은 저장 타입 유지');
    const [shown] = projectNodesForOutput(storedNodes(doc), PROJECT)[0].data.columns;
    assert.deepEqual([shown.name, shown.type], ['no', 'BIGINT'], '사용자가 보던 값 유지');
    doc.destroy();
  });
}

/** 사전에 없는 논리명을 단 테이블·컬럼 문서 */
const PLAIN_LOGICAL: TableNode[] = [
  {
    id: 'o',
    type: 'table',
    position: { x: 0, y: 0 },
    data: {
      label: 'orders',
      logicalTableName: '주문기록',
      columns: [{ id: 'oi', name: 'id', type: 'BIGINT', logicalName: '일련값' }],
    },
  },
];

for (const path of ['diff', 'replace'] as const) {
  for (const how of ['삭제', "IS ''"] as const) {
    test(`리뷰 14 (1) [R] (${path}, ${how}): 사전 미연결 테이블·컬럼의 논리명을 DDL에서 비우면 비운 값이 저장된다`, async () => {
      assert.equal(PROJECT(PLAIN_LOGICAL[0].data).tableLink, 'none');
      const { doc, synced } = await seeded(PLAIN_LOGICAL, PROJECT);
      assert.match(synced.text, /IS '주문기록'/);
      const edited =
        how === '삭제'
          ? synced.text.replace(/COMMENT ON [^\n]*\n?/g, '')
          : synced.text.replace("IS '주문기록'", "IS ''").replace("IS '일련값'", "IS ''");
      assert.notEqual(edited, synced.text);
      const apply = applyHarness(doc, path);
      assert.equal(await apply(await parseDdl(edited, 'postgresql'), PROJECT, synced), true);
      const [table] = storedNodes(doc);
      assert.ok(!table.data.logicalTableName, '테이블 논리명 비움');
      assert.ok(!table.data.columns[0].logicalName, '컬럼 논리명 비움');
      doc.destroy();
    });
  }
}

test('리뷰 14 (1): 기준선에도 논리명이 없던 줄은 텍스트가 비어 있어도 저장 논리명을 유지한다', async () => {
  const before: TableNode[] = [
    {
      ...PLAIN_LOGICAL[0],
      data: {
        label: 'orders',
        columns: [{ id: 'oi', name: 'id', type: 'BIGINT' }],
      },
    },
  ];
  const text = generateDdl(projectNodesForOutput(before, PROJECT), [], 'postgresql');
  const parsed = await parseDdl(text, 'postgresql');
  const baseline = writer.annotateBaseline(parsed, before, PROJECT);
  // 기준선 뒤에 다른 사용자가 논리명을 달았다
  const plan = writer.planParsedSchemaWrite(parsed, PLAIN_LOGICAL, PROJECT, baseline);
  assert.equal(plan.violation, undefined);
  assert.equal(plan.result.tables[0].logicalTableName, '주문기록');
  assert.equal(plan.result.tables[0].columns[0].logicalName, '일련값');
});

for (const path of ['diff', 'replace'] as const) {
  for (const target of ['table', 'column'] as const) {
    test(`리뷰 14 (2) (${path}, ${target}): 명시 연결의 논리명을 IS ''로 비우면 R2 거절 — 성공을 보고하지 않고 문서도 그대로`, async () => {
      const nodes: TableNode[] = [
        {
          id: 't',
          type: 'table',
          position: { x: 0, y: 0 },
          data: {
            label: 'mbr',
            logicalTableName: '회원',
            tableTermId: 30,
            columns: [{ id: 'c', name: 'no', type: 'BIGINT', logicalName: '번호', termId: 21 }],
          },
        },
      ];
      const { doc, synced } = await seeded(nodes, PROJECT);
      const edited = synced.text.replace(target === 'table' ? "IS '회원'" : "IS '번호'", "IS ''");
      assert.notEqual(edited, synced.text);
      const parsed = await parseDdl(edited, 'postgresql');
      const plan = writer.planParsedSchemaWrite(
        parsed,
        nodes,
        PROJECT,
        synced.parsed && writer.annotateBaseline(synced.parsed, nodes, PROJECT),
      );
      assert.equal(plan.violation?.reason, 'logical-name-override');
      const stored = yDocToJson(doc);
      const apply = applyHarness(doc, path);
      assert.equal(await apply(parsed, PROJECT, synced), false);
      assert.equal(yDocToJson(doc), stored);
      doc.destroy();
    });
  }
}

/** QA r18 항목 4 사전: 고객번호·고객식별(같은 물리명·도메인), 주문번호(다른 물리명·도메인) */
const QA18 = dictionaryOf({
  terms: [
    term(41, '고객번호', 'customer_no', 1),
    term(42, '고객식별', 'customer_no', 1),
    term(43, '주문번호', 'order_no', 3),
  ],
  domains: [domain(1, '정수', 'BIGINT'), domain(3, '문자', 'TEXT')],
  words: words([
    ['고객번호', 'customer_no'],
    ['고객식별', 'customer_no'],
    ['주문번호', 'order_no'],
  ]),
}).project;
/** 저장 code_x|TEXT, 화면은 추론 연결 customer_no|BIGINT */
const QA18_DOC: TableNode[] = [
  {
    id: 't',
    type: 'table',
    position: { x: 0, y: 0 },
    data: {
      label: 't',
      columns: [{ id: 'c', name: 'code_x', type: 'TEXT', logicalName: '고객번호' }],
    },
  },
];

for (const path of ['diff', 'replace'] as const) {
  test(`QA r18 항목 4 (${path}): 주석 변경으로 추론이 다른 화면값을 내면, 사용자가 보던 화면값(이름·타입)을 해제 표식과 함께 저장한다 (규칙 T)`, async () => {
    const shown = QA18(QA18_DOC[0].data).columns[0];
    assert.deepEqual([shown.name, shown.type, shown.link], ['customer_no', 'BIGINT', 'inferred']);
    const { doc, synced } = await seeded(QA18_DOC, QA18);
    const edited = synced.text.replace("IS '고객번호'", "IS '주문번호'");
    assert.notEqual(edited, synced.text);
    const apply = applyHarness(doc, path);
    assert.equal(
      await apply(await parseDdl(edited, 'postgresql'), QA18, { ...synced, project: QA18 }),
      true,
    );
    const [column] = storedNodes(doc)[0].data.columns;
    assert.deepEqual(
      [column.name, column.type, column.logicalName, column.termUnlinked],
      ['customer_no', 'BIGINT', '주문번호', true],
    );
    const [after] = projectNodesForOutput(storedNodes(doc), QA18)[0].data.columns;
    assert.deepEqual([after.name, after.type], ['customer_no', 'BIGINT'], '사용자가 보던 값');
    doc.destroy();
  });

  test(`QA r18 항목 4 대조 (${path}): 주석을 바꿔도 추론 화면값이 그대로면 저장 이름·타입을 유지하고 해제 표식도 쓰지 않는다`, async () => {
    const { doc, synced } = await seeded(QA18_DOC, QA18);
    const edited = synced.text.replace("IS '고객번호'", "IS '고객식별'");
    const apply = applyHarness(doc, path);
    assert.equal(
      await apply(await parseDdl(edited, 'postgresql'), QA18, { ...synced, project: QA18 }),
      true,
    );
    const [column] = storedNodes(doc)[0].data.columns;
    assert.deepEqual(
      [column.name, column.type, column.logicalName, column.termUnlinked],
      ['code_x', 'TEXT', '고객식별', undefined],
    );
    doc.destroy();
  });
}

test('리뷰 15 (1) [R]: DSL 미리보기는 적용과 같은 편집 기준선으로 만든다 — 기존 테이블에 `번호 ::TEXT`를 더하면 미리보기도 TEXT', () => {
  const dsl = dictionaryOf(V1).dsl;
  const nodes: TableNode[] = [
    {
      id: 't',
      type: 'table',
      position: { x: 0, y: 0 },
      data: {
        label: '회원',
        logicalTableName: '회원',
        columns: [{ id: 'q', name: 'qty', type: 'BIGINT', logicalName: '수량' }],
      },
    },
  ];
  const baseline = writer.annotateBaseline(
    parseDsl('Table 회원 {\n  수량\n}', dsl).result,
    nodes,
    PROJECT,
  );
  const typed = parseDsl('Table 회원 {\n  수량\n  번호 ::TEXT\n}', dsl).result;
  /** 미리보기에 보일 번호 컬럼 타입 @param base 기준선 @returns 타입 */
  const previewType = (base: DdlParseResult | null) => {
    const graph = buildPreviewGraphFromDslParsedSchema(
      writer.planParsedSchemaWrite(typed, nodes, PROJECT, base).result,
    );
    return PROJECT(graph.nodes[0].data).columns.find((column) => column.logicalName === '번호')
      ?.type;
  };
  assert.equal(previewType(baseline), 'TEXT', '적용 결과와 같다');
  assert.equal(previewType(null), 'BIGINT', '기준선 없이 만들면 적용 결과와 다르다(리뷰 15 재현)');
  // 패널: 미리보기 작성기 호출이 적용 훅의 기준선을 받는다
  const panel = readFileSync('src/components/erd/DslCodeEditorPanel.tsx', 'utf8');
  assert.match(
    panel,
    /buildPreviewGraphFromDslParsedSchema\(\s*planParsedSchemaWrite\(\s*parseResult\.result,\s*diagramErdStructureSnapshot\.currentNodes,\s*projectTable,\s*readApplyBaseline\(\),\s*\)/,
  );
});

test('리뷰 15 (1): 적용 훅은 미리보기용으로 현재 편집 기준선을 읽게 한다', async () => {
  const { doc, synced } = await seeded(explicitDoc(), PROJECT);
  const h = sourceHookHarness('src/hooks/useApplyToErd.ts', {
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    useAuthStore: { __esModule: true, default: () => 'user' },
    'use-diagram-erd-apply-actions': { useDiagramErdApplyActions: () => ({}) },
    'use-diagram-erd-apply-runtime': {
      useDiagramErdApplyRuntime: () => ({
        currentNodes: storedNodes(doc),
        getCurrentNodes: () => storedNodes(doc),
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
      resolveDiffApplyRollout: () => ({ enabled: true }),
      loadDiffApplyLocalOverride: () => null,
    },
  });
  const hook = h.exports.useApplyToErd as (params: unknown) => {
    markDocumentSyncedText: (text: string) => void;
    readBaseline: () => DdlParseResult | null;
  };
  const render = () =>
    h.render(() =>
      hook({
        canEdit: true,
        parsing: false,
        parseResult: synced.parsed,
        dictionaryProjection: { projectTable: PROJECT },
        parseBaselineText: () => synced.parsed,
      }),
    );
  assert.equal(render().readBaseline(), null);
  render().markDocumentSyncedText(synced.text);
  const baseline = render().readBaseline();
  assert.ok(baseline);
  assert.equal(baseline.tables[0].name, synced.parsed.tables[0].name);
  doc.destroy();
});

test('리뷰 15 결정 (1): 공유 초안 오버레이는 현재 문서로 만든 편집 기준선(같은 생성기·annotateBaseline)을 써서 적용 결과와 같다', async () => {
  const dict = dictionaryOf(V1);
  const lookups = {
    findTermById: (id: number) => V1.terms.find((item) => item.id === id),
    findDomainById: (id: number) => V1.domains.find((item) => item.id === id),
  };
  const nodes: TableNode[] = [
    {
      id: 't',
      type: 'table',
      position: { x: 0, y: 0 },
      data: {
        label: '회원',
        logicalTableName: '회원',
        columns: [{ id: 'q', name: 'qty', type: 'BIGINT', logicalName: '수량' }],
      },
    },
  ];
  // 초안 작성자의 편집기: 문서 생성문에서 시작해 `번호 ::TEXT`를 더했다
  const generated = generateDsl(projectNodesForOutput(nodes, PROJECT), [], lookups);
  const draftText = generated.replace(/\n}\s*$/, '\n  번호 ::TEXT\n}\n');
  assert.notEqual(draftText, generated);
  const draft = parseDsl(draftText, dict.dsl).result;
  // 적용 경로: 편집기 기준선 = 문서 생성문 파싱 + annotateBaseline
  const applyBaseline = writer.annotateBaseline(
    parseDsl(generated, dict.dsl).result,
    nodes,
    PROJECT,
  );
  const applied = writer.planParsedSchemaWrite(draft, nodes, PROJECT, applyBaseline).result;
  // 오버레이 경로: 현재 문서로 같은 방식의 기준선을 만든다(쓰기 없음)
  const overlayBaseline = buildDocumentDslBaseline(nodes, [], PROJECT, lookups, dict.dsl);
  const overlay = writer.planParsedSchemaWrite(draft, nodes, PROJECT, overlayBaseline).result;
  assert.deepEqual(overlay, applied, '오버레이 = 적용 결과');
  const added = overlay.tables[0].columns.find((column) => column.logicalName === '번호');
  assert.deepEqual([added?.type, added?.termUnlinked], ['TEXT', true]);
  // 런타임: 오버레이가 기준선을 작성기에 넘긴다
  const runtime = readFileSync('src/pages/diagram/use-diagram-page-runtime-state.ts', 'utf8');
  assert.match(
    runtime,
    /planParsedSchemaWrite\(\s*draftParseResult,\s*persistedNodes,\s*draftProjectTable,\s*[\s\S]*?draftBaseline\?\.\(persistedNodes, persistedEdges\) \?\? null\)?,?\s*\)/,
  );
});

test('QA r19 항목 2: 명시 연결 테이블 논리명 비우기 거절 토스트에 테이블 식별명이 들어간다', async () => {
  const nodes: TableNode[] = [
    {
      id: 't',
      type: 'table',
      position: { x: 0, y: 0 },
      data: {
        label: 'mbr',
        logicalTableName: '회원',
        tableTermId: 30,
        columns: [{ id: 'c', name: 'no', type: 'BIGINT', logicalName: '번호', termId: 21 }],
      },
    },
  ];
  const { doc, synced } = await seeded(nodes, PROJECT);
  const apply = applyHarness(doc, 'diff');
  await apply.manual(
    await parseDdl(synced.text.replace("IS '회원'", "IS ''"), 'postgresql'),
    PROJECT,
    { ...synced, project: PROJECT },
  );
  assert.equal(apply.toasts.length, 1);
  assert.match(
    apply.toasts[0],
    /^erd\.codeEditor\.dictionaryTableLockedApply \{"table":"[^"]+"\}$/,
  );
  doc.destroy();
});

/** V1 DSL 생성용 조회 */
const V1_LOOKUPS = {
  findTermById: (id: number) => V1.terms.find((item) => item.id === id),
  findDomainById: (id: number) => V1.domains.find((item) => item.id === id),
};

for (const path of ['diff', 'replace'] as const) {
  test(`리뷰 16 (1) [R] (${path}): 생성문 파싱에 오류가 있어도 파싱된 줄은 부분 기준선 — 이후 쓴 \`번호 ::TEXT\`는 TEXT·해제 표식`, async () => {
    const dict = dictionaryOf(V1);
    const nodes: TableNode[] = [
      {
        id: 't',
        type: 'table',
        position: { x: 0, y: 0 },
        data: {
          label: '회원',
          logicalTableName: '회원',
          columns: [
            { id: 'q', name: 'qty', type: 'BIGINT', logicalName: '수량' },
            { id: 'z', name: 'zz', type: 'TEXT', logicalName: '미등록열' },
          ],
        },
      },
    ];
    const doc = new Y.Doc();
    migrateJsonToYDoc(doc, JSON.stringify({ nodes, edges: [] }), 'test');
    const generated = generateDsl(projectNodesForOutput(nodes, PROJECT), [], V1_LOOKUPS);
    const baselineParse = parseDsl(generated, dict.dsl).result;
    assert.ok(baselineParse.errors.length > 0, '생성문 파싱 오류(미등록 용어)');
    assert.ok(baselineParse.tables.length > 0, '그래도 줄은 파싱된다');
    // 사용자는 오류 줄을 지우고 `번호 ::TEXT`를 더했다(유효한 원문)
    const userText = generated
      .split('\n')
      .filter((line) => !line.includes('미등록열'))
      .join('\n')
      .replace(/\n}\s*$/, '\n  번호 ::TEXT\n}\n');
    const user = parseDsl(userText, dict.dsl).result;
    assert.deepEqual(user.errors, []);
    const apply = applyHarness(doc, path);
    await apply.manual(user, PROJECT, { text: generated, parsed: baselineParse, project: PROJECT });
    assert.deepEqual(apply.toasts, []);
    const added = storedNodes(doc)[0].data.columns.find((column) => column.logicalName === '번호');
    assert.deepEqual([added?.type, added?.termUnlinked], ['TEXT', true]);
    doc.destroy();
  });

  test(`리뷰 16 (3) [R] (${path}): 원격이 같은 정의로 재생성해 문서 ID만 바뀐 뒤에도 명시 연결 줄 삭제가 적용된다`, async () => {
    const { doc, synced } = await seeded(explicitDoc('no'), PROJECT);
    const apply = applyHarness(doc, path);
    apply.mark({ ...synced, project: PROJECT });
    // 원격: 같은 정의로 재생성(테이블·컬럼 ID 변경). 생성문은 같으므로 편집기 기준선 갱신은 없다
    const before = storedNodes(doc);
    new ErdDocumentMutationApplier(new YjsSharedDocumentEngine(doc)).apply({
      key: 'ddl:replace',
      payload: {
        result: approvedForTest({
          ...synced.parsed,
          tables: before.map(({ data }) => ({
            name: data.label,
            columns: data.columns.map((column) => ({
              ...column,
              pk: column.pk ?? false,
              nullable: column.nullable ?? false,
              autoIncrement: column.autoIncrement ?? false,
            })),
          })),
        }),
      },
      affectedScopes: [],
    });
    const after = storedNodes(doc);
    assert.notEqual(
      after[0].data.columns[1].id,
      before[0].data.columns[1].id,
      '문서 ID가 바뀌었다',
    );
    assert.equal(after[0].data.columns[1].termId, 21);
    assert.equal(
      generateDdl(projectNodesForOutput(after, PROJECT), [], 'postgresql'),
      synced.text,
      '생성문은 같다',
    );
    const removed = synced.text
      .replace(/,\s*"no" BIGINT/, '')
      .replace(/COMMENT ON COLUMN "t"\."no"[^\n]*\n?/, '');
    await apply.manual(await parseDdl(removed, 'postgresql'), PROJECT);
    assert.deepEqual(apply.toasts, []);
    assert.deepEqual(
      storedNodes(doc)[0].data.columns.map(({ name }) => name),
      ['id'],
    );
    doc.destroy();
  });
}

test('리뷰 16 (2) [R]: 해제 표식만 다른 초안도 오버레이에 보인다 (컬럼 termUnlinked·테이블 tableTermUnlinked)', () => {
  const persisted: TableNode[] = [
    {
      id: 't',
      type: 'table',
      position: { x: 0, y: 0 },
      data: {
        label: 'mbr',
        logicalTableName: '회원',
        columns: [
          { id: 'c', name: 'no', type: 'BIGINT', logicalName: '번호', pk: false, nullable: true },
        ],
      },
    },
  ];
  /** 초안 그래프 @param table 테이블 덮어쓰기 @param column 컬럼 덮어쓰기 @returns 오버레이 */
  const overlayOf = (table: object, column: object) =>
    buildPreviewDraftOverlayGraph(
      buildPreviewGraphFromDslParsedSchema({
        diagnostics: [],
        errors: [],
        relations: [],
        tableRanges: [],
        tables: [
          {
            name: 'mbr',
            logicalTableName: '회원',
            ...table,
            columns: [
              {
                name: 'no',
                type: 'BIGINT',
                pk: false,
                nullable: true,
                autoIncrement: false,
                logicalName: '번호',
                ...column,
              },
            ],
          },
        ],
      }),
      persisted,
      [],
    );
  assert.equal(overlayOf({}, {}), null, '같으면 오버레이 없음(대조군)');
  assert.ok(overlayOf({}, { termUnlinked: true }), '컬럼 해제 표식만 달라도 오버레이');
  assert.ok(overlayOf({ tableTermUnlinked: true }, {}), '테이블 해제 표식만 달라도 오버레이');
});

test('리뷰 17 (4) [C]: 문서 ID 재표시는 살아 있는 ID를 먼저 예약하고, 남은 같은 키 후보가 유일할 때만 한다', () => {
  const dict = dictionaryOf(V1);
  const nodes: TableNode[] = [
    {
      id: 't',
      type: 'table',
      position: { x: 0, y: 0 },
      data: {
        label: '회원',
        logicalTableName: '회원',
        columns: [
          { id: 'c21', name: 'no', type: 'BIGINT', logicalName: '번호', termId: 21 },
          { id: 'c22', name: 'qty', type: 'BIGINT', logicalName: '수량', termId: 22 },
        ],
      },
    },
  ];
  const generated = generateDsl(projectNodesForOutput(nodes, PROJECT), [], V1_LOOKUPS);
  const baseline = writer.annotateBaseline(parseDsl(generated, dict.dsl).result, nodes, PROJECT);
  // 원격: 번호(c21) 삭제, 사전에서 용어 22의 이름을 번호로 재사용
  const reused = dictionaryOf({
    ...V1,
    terms: V1.terms
      .filter((item) => item.id !== 21)
      .map((item) =>
        item.id === 22 ? { ...item, logicalName: '번호', physicalName: 'no' } : item,
      ),
  });
  const later: TableNode[] = [
    { ...nodes[0], data: { ...nodes[0].data, columns: [nodes[0].data.columns[1]] } },
  ];
  assert.equal(reused.project(later[0].data).columns[0].logicalName, '번호');
  // 사용자는 옛 번호 줄만 지웠다(수량 줄은 그대로)
  const text = generated
    .split('\n')
    .filter((line) => !/^\s*번호(\s|$)/.test(line))
    .join('\n');
  const plan = writer.planParsedSchemaWrite(
    parseDsl(text, dict.dsl).result,
    later,
    reused.project,
    baseline,
  );
  assert.equal(plan.violation, undefined);
  assert.equal(plan.result.tables[0].columns.length, 1);
  assert.equal(plan.result.tables[0].columns[0].termId, 22, '살아 있는 c22의 연결 유지');
});

for (const path of ['diff', 'replace'] as const) {
  test(`리뷰 17 (5) [R] (${path}): 빈 MySQL 테이블(생성문 파싱 실패·줄 0개)에 첫 컬럼을 쓰면 규칙 T — custom_no TEXT`, async () => {
    const nodes: TableNode[] = [
      {
        id: 'e',
        type: 'table',
        position: { x: 0, y: 0 },
        data: { label: 'emp', logicalTableName: '빈표', columns: [] },
      },
    ];
    const doc = new Y.Doc();
    migrateJsonToYDoc(doc, JSON.stringify({ nodes, edges: [] }), 'test');
    const text = generateDdl(projectNodesForOutput(nodes, PROJECT), [], 'mysql');
    const parsed = await parseDdl(text, 'mysql');
    assert.equal(parsed.tables.length, 0, '빈 테이블 생성문은 파싱되지 않는다');
    const edited =
      "CREATE TABLE `emp` (\n  `custom_no` TEXT COMMENT '번호'\n) ENGINE=InnoDB COMMENT='빈표';";
    const user = await parseDdl(edited, 'mysql');
    assert.deepEqual(user.errors, []);
    const apply = applyHarness(doc, path);
    await apply.manual(user, PROJECT, { text, parsed, project: PROJECT });
    assert.deepEqual(apply.toasts, []);
    const [column] = projectNodesForOutput(storedNodes(doc), PROJECT)[0].data.columns;
    assert.deepEqual([column.name, column.type], ['custom_no', 'TEXT']);
    doc.destroy();
  });
}

test('리뷰 17 (5): 줄 0개 기준선에서도 명시 연결 테이블의 논리명 변경은 R2로 거절한다', async () => {
  const nodes: TableNode[] = [
    {
      id: 'm',
      type: 'table',
      position: { x: 0, y: 0 },
      data: { label: 'mbr', logicalTableName: '회원', tableTermId: 30, columns: [] },
    },
  ];
  const text = generateDdl(projectNodesForOutput(nodes, PROJECT), [], 'mysql');
  const parsed = await parseDdl(text, 'mysql');
  assert.equal(parsed.tables.length, 0);
  const edited = await parseDdl(
    "CREATE TABLE `mbr` (\n  `a` INT\n) ENGINE=InnoDB COMMENT='다른표';",
    'mysql',
  );
  const plan = writer.planParsedSchemaWrite(
    edited,
    nodes,
    PROJECT,
    writer.annotateBaseline(parsed, nodes, PROJECT),
  );
  assert.equal(plan.violation?.reason, 'logical-name-override');
});

/**
 * 공유 초안 오버레이 파이프라인(런타임과 같은 순서): 현재 문서로 만든 기준선 → 작성기 → 미리보기 그래프 → 현재 사전 투영.
 *
 * @param draft   초안 파싱 결과
 * @param nodes   현재 문서
 * @param version 현재 사전 판
 * @returns 오버레이 노드의 화면 투영 [테이블 라벨, [컬럼 논리명, 물리명, 타입]]
 */
function overlayShown(draft: DdlParseResult, nodes: TableNode[], version: DictionaryVersion) {
  const { project, dsl } = dictionaryOf(version);
  const lookups = {
    findTermById: (id: number) => version.terms.find((item) => item.id === id),
    findDomainById: (id: number) => version.domains.find((item) => item.id === id),
  };
  const reconciled = writer.planParsedSchemaWrite(
    draft,
    nodes,
    project,
    buildDocumentDslBaseline(nodes, [], project, lookups, dsl),
  ).result;
  return buildPreviewGraphFromDslParsedSchema(reconciled).nodes.map(({ data }) => {
    const view = project(data);
    return [view.label, view.columns.map((c) => [c.logicalName, c.name, c.type])] as const;
  });
}

/** 수량 컬럼 하나짜리 회원 문서 */
const MEMBER_QTY: TableNode[] = [
  {
    id: 't',
    type: 'table',
    position: { x: 0, y: 0 },
    data: {
      label: '회원',
      logicalTableName: '회원',
      columns: [{ id: 'q', name: 'qty', type: 'BIGINT', logicalName: '수량' }],
    },
  },
];

/**
 * 작성자가 문서 생성문에서 시작해 한 줄을 더한 초안 (V1 사전으로 파싱).
 *
 * @param line 더한 줄
 * @returns 초안 파싱 결과
 */
function authorDraft(line: string) {
  const generated = generateDsl(projectNodesForOutput(MEMBER_QTY, PROJECT), [], V1_LOOKUPS);
  return parseDsl(generated.replace(/\n}\s*$/, `\n  ${line}\n}\n`), dictionaryOf(V1).dsl).result;
}

test('리뷰 18: 공유 초안 페이로드는 dev와 같은 구조다 — 작성자 기준선 키를 쓰지 않고, 남아 있는 구형 키도 읽지 않는다', () => {
  const doc = new Y.Doc();
  const draft = authorDraft('번호 ::TEXT');
  writeSharedSchemaDraftSnapshot(
    doc,
    {
      mode: 'dsl',
      baselineRevision: 'r1',
      schemaHash: 'h1',
      tables: draft.tables,
      relations: draft.relations,
      positions: {},
      isIntentionalBlank: false,
      isConfirmedBlank: false,
    },
    'test',
  );
  const map = getSharedSchemaDraftMap(doc);
  assert.deepEqual([...map.keys()].sort(), [
    'baselineRevision',
    'mode',
    'positions',
    'relations',
    'schemaHash',
    'tables',
    'updatedAt',
  ]);
  // 6522e757 클라이언트가 남긴 키가 있어도 스냅샷 모양은 같다(읽지 않음)
  const before = readSharedSchemaDraftSnapshot(doc);
  doc.transact(() => {
    map.set('editBaseline', JSON.stringify({ tables: [], ids: [] }));
    map.set('editBaselineDraftHash', 'x');
  });
  assert.deepEqual(readSharedSchemaDraftSnapshot(doc), before);
  assert.equal('baseline' in readSharedSchemaDraftSnapshot(doc), false);
  doc.destroy();
});

test('리뷰 18: 오버레이와 공유 초안 복원은 같은 현재 문서 기준선을 쓴다 — 관찰자 오버레이 = 복원 후 적용', () => {
  const draft = authorDraft('번호 ::TEXT');
  const { project, dsl } = dictionaryOf(V1);
  // 복원 경로: 편집기에 문서 생성문을 넣었을 때의 기준선(적용 훅) = 파싱 + annotateBaseline
  const generated = generateDsl(projectNodesForOutput(MEMBER_QTY, project), [], V1_LOOKUPS);
  const restored = writer.planParsedSchemaWrite(
    draft,
    MEMBER_QTY,
    project,
    writer.annotateBaseline(parseDsl(generated, dsl).result, MEMBER_QTY, project),
  ).result;
  // 오버레이 경로
  const overlay = writer.planParsedSchemaWrite(
    draft,
    MEMBER_QTY,
    project,
    buildDocumentDslBaseline(MEMBER_QTY, [], project, V1_LOOKUPS, dsl),
  ).result;
  assert.deepEqual(overlay, restored);
  const added = overlay.tables[0].columns.find((column) => column.logicalName === '번호');
  assert.deepEqual([added?.type, added?.termUnlinked], ['TEXT', true]);
  // 패널: 모든 복원 경로가 현재 문서 생성문으로 기준선을 정한다
  const panel = readFileSync('src/components/erd/DslCodeEditorPanel.tsx', 'utf8');
  assert.equal(
    panel.match(/markRestoredDraftBaseline\(([\w.]+)\);\n\s*syncCodeChange\(\1\);/g)?.length,
    4,
  );
  assert.match(
    panel,
    /const markRestoredDraftBaseline = useCallback\(\s*\(restoredText: string\) => \{\n\s*markDocumentSyncedText\(generateFromErd\(\)\);\n\s*markRestoredText\(restoredText\);/,
  );
  const runtime = readFileSync('src/pages/diagram/use-diagram-page-runtime-state.ts', 'utf8');
  assert.doesNotMatch(runtime, /sharedSchemaDraft\.baseline/);
});

test('QA r20 (a): 사전 개명 뒤 오버레이는 현재 사전으로 투영한다', () => {
  const draft = authorDraft('번호');
  const renamed: DictionaryVersion = {
    ...V1,
    terms: V1.terms.map((item) =>
      item.id === 22
        ? { ...item, physicalName: 'qty_v7' }
        : item.id === 21
          ? { ...item, physicalName: 'no_v7' }
          : item,
    ),
  };
  const [[, columns]] = overlayShown(draft, MEMBER_QTY, renamed);
  assert.deepEqual(
    columns.map(([logical, name]) => [logical, name]),
    [
      ['수량', 'qty_v7'],
      ['번호', 'no_v7'],
    ],
  );
});

test('QA r20 (b): 다른 사용자가 문서에 테이블을 더하고 사전 도메인 타입이 바뀌어도 오버레이는 `번호 ::TEXT`의 TEXT를 유지한다', () => {
  const draft = authorDraft('번호 ::TEXT');
  const later: TableNode[] = [
    ...MEMBER_QTY,
    {
      id: 'b',
      type: 'table',
      position: { x: 300, y: 0 },
      data: { label: 'extra', columns: [{ id: 'x', name: 'x', type: 'INT' }] },
    },
  ];
  const shown = overlayShown(draft, later, CHANGES['도메인 타입 변경']);
  const member = shown.find(([label]) => label === 'mbr' || label === '회원');
  assert.ok(member);
  assert.equal(member[1].find(([logical]) => logical === '번호')?.[2], 'TEXT');
});

test('QA r21 1(a): 사전 개명 뒤 오버레이는 새로 쓴 `번호 ::TEXT`의 물리명도 현재 사전 이름으로 보인다 (초안 작성 시점 이름을 굳히지 않음)', () => {
  const draft = authorDraft('번호 ::TEXT');
  const renamed: DictionaryVersion = {
    ...V1,
    terms: V1.terms.map((item) => (item.id === 21 ? { ...item, physicalName: 'no_v7' } : item)),
  };
  const [[, columns]] = overlayShown(draft, MEMBER_QTY, renamed);
  const added = columns.find(([logical]) => logical === '번호');
  assert.deepEqual([added?.[1], added?.[2]], ['no_v7', 'TEXT']);
});

test('QA r22 1: 작성자 자신의 미리보기도 사전 개명 뒤 현재 사전 이름을 보인다 — 미리보기 = 적용 결과 (작성자 기준선·개명 전 파싱 유지)', () => {
  const draft = authorDraft('번호 ::TEXT');
  const { project, dsl } = dictionaryOf(V1);
  // 작성자 편집기의 기준선: 개명 전(V1) 문서 생성문
  const generated = generateDsl(projectNodesForOutput(MEMBER_QTY, project), [], V1_LOOKUPS);
  const authorBaseline = writer.annotateBaseline(
    parseDsl(generated, dsl).result,
    MEMBER_QTY,
    project,
  );
  const renamed = dictionaryOf({
    ...V1,
    terms: V1.terms.map((item) => (item.id === 21 ? { ...item, physicalName: 'no_v7' } : item)),
  }).project;
  // 패널 미리보기와 적용은 같은 입력(초안 파싱·현재 투영·같은 기준선)으로 작성기를 부른다
  const preview = writer.planParsedSchemaWrite(draft, MEMBER_QTY, renamed, authorBaseline).result;
  const graph = buildPreviewGraphFromDslParsedSchema(preview);
  const added = renamed(graph.nodes[0].data).columns.find((c) => c.logicalName === '번호');
  assert.deepEqual([added?.name, added?.type], ['no_v7', 'TEXT']);
  // 패널: 사전 투영이 바뀌면 미리보기를 다시 계산한다(의존성)
  const panel = readFileSync('src/components/erd/DslCodeEditorPanel.tsx', 'utf8');
  const effect = panel.slice(panel.indexOf('previewGraphBuildTimerRef.current = setTimeout'));
  assert.match(
    effect.slice(0, effect.indexOf('useEffect(')),
    /\[\s*diagramErdStructureSnapshot\.currentNodes,\s*projectTable,/,
  );
});

/** V1에서 번호 용어(21)의 도메인이 없던 판 */
const V0: DictionaryVersion = {
  ...V1,
  terms: V1.terms.map((item) => (item.id === 21 ? { ...item, domainId: null } : item)),
};

for (const path of ['diff', 'replace'] as const) {
  test(`리뷰 19 (${path}): 다시 연 편집기의 승인이 기존 추론 컬럼을 새로 해제하면 확인창에 항목·타입 변화를 보이고 자동 반영하지 않는다`, async () => {
    const nodes: TableNode[] = [
      {
        id: 't',
        type: 'table',
        position: { x: 0, y: 0 },
        data: {
          label: '회원',
          logicalTableName: '회원',
          columns: [{ id: 'n', name: 'no', type: 'TEXT', logicalName: '번호' }],
        },
      },
    ];
    const v0 = dictionaryOf(V0);
    assert.equal(v0.project(nodes[0].data).columns[0].link, 'inferred');
    // 초안(원문): 기존 `번호 ::TEXT` 유지 + 다른 테이블에 `번호` 추가
    const draftText = 'Table 회원 {\n  번호 ::TEXT\n}\nTable 주문 {\n  번호\n}\n';
    // 사전에서 번호에 BIGINT 도메인 지정 뒤, 다시 연 편집기(기준선 = 현재 문서 생성문)
    const v1 = dictionaryOf(V1);
    assert.equal(v1.project(nodes[0].data).columns[0].type, 'BIGINT');
    const doc = new Y.Doc();
    migrateJsonToYDoc(doc, JSON.stringify({ nodes, edges: [] }), 'test');
    const generated = generateDsl(projectNodesForOutput(nodes, v1.project), [], V1_LOOKUPS);
    const synced = {
      text: generated,
      parsed: parseDsl(generated, v1.dsl).result,
      project: v1.project,
    };
    const draft = parseDsl(draftText, v1.dsl).result;
    const apply = applyHarness(doc, path);
    apply.restore(draftText, synced);
    const stored = yDocToJson(doc);
    assert.equal(await apply(draft, v1.project), false, '자동 반영하지 않는다');
    assert.equal(yDocToJson(doc), stored);
    const confirm = apply.confirmText(draft, v1.project);
    assert.match(confirm, /erd\.codeEditor\.confirmNewUnlinks \{"count":1,"names":"회원\.번호"\}/);
    assert.match(confirm, /erd\.codeEditor\.confirmTypeChanges \{"names":"회원\.번호"\}/);
    // 사용자가 확인하고 승인하면 쓴다
    await apply.manual(draft, v1.project);
    assert.equal(storedNodes(doc)[0].data.columns[0].termUnlinked, true);
    doc.destroy();
  });

  test(`리뷰 19 (${path}): 일반 편집(새 컬럼에 타입 명시)은 새 해제로 세지 않아 자동 반영된다`, async () => {
    const v1 = dictionaryOf(V1);
    const doc = new Y.Doc();
    migrateJsonToYDoc(doc, JSON.stringify({ nodes: MEMBER_QTY, edges: [] }), 'test');
    const generated = generateDsl(projectNodesForOutput(MEMBER_QTY, v1.project), [], V1_LOOKUPS);
    const synced = {
      text: generated,
      parsed: parseDsl(generated, v1.dsl).result,
      project: v1.project,
    };
    const apply = applyHarness(doc, path);
    assert.equal(await apply(authorDraft('번호 ::TEXT'), v1.project, synced), true);
    const added = storedNodes(doc)[0].data.columns.find((c) => c.logicalName === '번호');
    assert.deepEqual([added?.type, added?.termUnlinked], ['TEXT', true]);
    doc.destroy();
  });
}

for (const path of ['diff', 'replace'] as const) {
  test(`리뷰 20 (${path}): 복원 세션에서 승인이 성공하면 복원 원문도 해제된다 — 이후 다시 쓴 \`::TEXT\`는 일반 편집으로 자동 반영`, async () => {
    const nodes: TableNode[] = [
      {
        id: 't',
        type: 'table',
        position: { x: 0, y: 0 },
        data: {
          label: '회원',
          logicalTableName: '회원',
          columns: [{ id: 'n', name: 'no', type: 'TEXT', logicalName: '번호' }],
        },
      },
    ];
    const draftText = 'Table 회원 {\n  번호 ::TEXT\n}\nTable 주문 {\n  번호\n}\n';
    const v1 = dictionaryOf(V1);
    const doc = new Y.Doc();
    migrateJsonToYDoc(doc, JSON.stringify({ nodes, edges: [] }), 'test');
    const generated = generateDsl(projectNodesForOutput(nodes, v1.project), [], V1_LOOKUPS);
    const synced = {
      text: generated,
      parsed: parseDsl(generated, v1.dsl).result,
      project: v1.project,
    };
    const apply = applyHarness(doc, path);
    apply.restore(draftText, synced);
    const draft = parseDsl(draftText, v1.dsl).result;
    await apply.manual(draft, v1.project);
    assert.equal(storedNodes(doc)[0].data.columns[0].termUnlinked, true, '승인으로 해제됨');
    // 승인 뒤 이번 세션의 일반 편집: 타입을 지웠다가(적용) 캔버스에서 연결을 되살리고, 다시 `::TEXT`를 쓴다.
    const plain = parseDsl(draftText.replace('번호 ::TEXT', '번호'), v1.dsl).result;
    assert.equal(await apply(plain, v1.project), true);
    // 전체 교체 경로는 ID를 새로 만든다: 회원 테이블의 번호 컬럼을 찾아 표식을 지운다
    const member = storedNodes(doc).find((node) => node.data.logicalTableName === '회원')!;
    const memberColumn = member.data.columns.find((c) => c.logicalName === '번호')!;
    const tableMap = getTablesMap(doc).get(member.id) as Y.Map<unknown>;
    const column = (tableMap.get('columnsById') as Y.Map<Y.Map<unknown>>).get(memberColumn.id)!;
    doc.transact(() => column.delete('termUnlinked'));
    const memberAgain = () =>
      storedNodes(doc)
        .find((node) => node.data.logicalTableName === '회원')!
        .data.columns.find((c) => c.logicalName === '번호')!;
    assert.equal(memberAgain().termUnlinked, undefined);
    assert.equal(await apply(draft, v1.project), true, '자동 반영');
    assert.equal(memberAgain().termUnlinked, true);
    doc.destroy();
  });
}

for (const path of ['diff', 'replace'] as const) {
  test(`사용자 결정 (${path}): 파싱 오류가 1건 이상인 DSL·DDL은 수동 반영을 막고 문서를 바꾸지 않는다`, async () => {
    const v1 = dictionaryOf(V1);
    const nodes: TableNode[] = [
      {
        ...MEMBER_QTY[0],
        data: {
          ...MEMBER_QTY[0].data,
          columns: [...MEMBER_QTY[0].data.columns, { id: 'm', name: 'memo', type: 'TEXT' }],
        },
      },
    ];
    const doc = new Y.Doc();
    migrateJsonToYDoc(doc, JSON.stringify({ nodes, edges: [] }), 'test');
    const stored = yDocToJson(doc);
    // DSL: 이름을 비우려다 생긴 구문 오류(리뷰 15) — 부분 파싱 결과에는 남은 줄만 있어 반영하면 memo가 지워진다
    const parsedDsl = parseDsl("Table 회원 {\n  수량\n  '' ::TEXT\n}", v1.dsl);
    const broken = parsedDsl.result;
    assert.equal(broken.tables[0]?.columns.length ?? 0, 1, '오류 줄은 빠진 부분 결과');
    // 편집기 오류 표시 기준(DSL 진단)과 같게 패널이 훅에 알린다
    assert.ok(parsedDsl.diagnostics.some((d) => d.severity === 'error'));
    PARSE_ERROR_RESULTS.add(broken);
    const apply = applyHarness(doc, path);
    await apply.manual(broken, v1.project);
    assert.equal(yDocToJson(doc), stored, 'DSL 오류: 문서 불변');
    assert.deepEqual(apply.toasts, ['erd.codeEditor.parseErrorApply']);
    // DDL: 문장 하나가 깨진 스크립트도 같다
    const ddl = await parseDdl(
      'CREATE TABLE mbr (qty BIGINT);\nCREATE TABLE broken (;',
      'postgresql',
    );
    assert.ok(ddl.errors.length > 0);
    await apply.manual(ddl, v1.project);
    assert.equal(yDocToJson(doc), stored, 'DDL 오류: 문서 불변');
    doc.destroy();
  });
}
