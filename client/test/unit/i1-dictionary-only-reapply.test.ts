/**
 * I1 증명 (리뷰 9 접근 전환): 같은 텍스트 + 사전만 변경 → 실제 파서 → 저장 모델 작성기 → 자동 적용 경로에서
 * Y.Doc update 0. 동기화 훅의 텍스트 키 장치 없이도 작성기가 R5(투영·추론값 미저장)를 지키므로 쓰기가 없어야 한다.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as Y from 'yjs';
import { sourceHookHarness } from '../helpers/source-hook-harness.js';
import * as writer from '../../src/collaboration/plugins/erd/erd-dictionary-writer.js';
import * as codeSyncApplyGate from '../../src/lib/code-sync-apply-gate.js';
import { migrateJsonToYDoc, yDocToJson } from '../../src/collaboration/yjsBridge.js';
import {
  createDictionaryProjectionSource,
  projectTableData,
} from '../../src/lib/dictionary-projection.js';
import { parseDdl, type DdlParseResult } from '../../src/lib/ddl-parser.js';
import { parseDsl } from '../../src/lib/dsl-parser.js';
import { applyDiffToYDoc } from '../../src/lib/erd-diff-apply.js';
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

/** 사전 한 판 (투영 원천 + DSL 파서 사전) */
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
];
const V1: DictionaryVersion = {
  terms: [term(30, '회원', 'mbr', null), term(20, '등록 일시', 'reg_dt', 11)],
  domains: [domain(11, '일시형', 'TIMESTAMP')],
  words: words(BASE_WORDS),
};
/** 사전만 바뀐 판들 */
const CHANGES: Record<string, DictionaryVersion> = {
  '도메인 타입 변경': { ...V1, domains: [domain(11, '일시형', 'DATE')] },
  '용어 물리명 변경': {
    ...V1,
    terms: [term(30, '회원', 'mbr', null), term(20, '등록 일시', 'reg_dttm', 11)],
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
 * 실제 useApplyToErd 자동 적용 경로를 Y.Doc 위에서 실행한다.
 *
 * @param doc     문서
 * @param parsed  파싱 결과
 * @param project 투영 함수
 * @returns 적용 여부
 */
async function autoApply(
  doc: Y.Doc,
  parsed: DdlParseResult,
  project: (data: TableNodeData) => ReturnType<typeof projectTableData>,
) {
  const nodes = () => (JSON.parse(yDocToJson(doc)) as { nodes: TableNode[] }).nodes;
  const h = sourceHookHarness('src/hooks/useApplyToErd.ts', {
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    useAuthStore: { __esModule: true, default: () => 'user' },
    'use-diagram-erd-apply-actions': {
      useDiagramErdApplyActions: () => ({
        replaceFromDdl: () => 'rejected',
        applyDiffPlan: (plan: DiffPlan) => applyDiffToYDoc(doc, plan),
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
      resolveDiffApplyRollout: () => ({ enabled: true }),
      loadDiffApplyLocalOverride: () => null,
    },
  });
  const hook = h.exports.useApplyToErd as (params: unknown) => {
    applyParsedToErd: () => Promise<boolean>;
  };
  return h
    .render(() =>
      hook({
        canEdit: true,
        parsing: false,
        parseResult: parsed,
        dictionaryProjection: { projectTable: project },
      }),
    )
    .applyParsedToErd();
}

const DSL_TEXT = 'Table 회원 {\n  등록 일시\n  비고 ::TEXT\n}';
const DDL_TEXT =
  "CREATE TABLE mbr (reg_dt TIMESTAMP, rmk TEXT);\nCOMMENT ON TABLE mbr IS '회원';\nCOMMENT ON COLUMN mbr.reg_dt IS '등록 일시';";

for (const [name, changed] of Object.entries(CHANGES)) {
  for (const language of ['DSL', 'DDL'] as const) {
    test(`I1 (${language}, ${name}): 같은 텍스트를 사전 변경 뒤 자동 적용해도 Y.Doc update 0`, async () => {
      const doc = new Y.Doc();
      migrateJsonToYDoc(doc, JSON.stringify({ nodes: [], edges: [] }), 'test');
      const parse = async (version: DictionaryVersion) =>
        language === 'DSL'
          ? parseDsl(DSL_TEXT, dictionaryOf(version).dsl).result
          : await parseDdl(DDL_TEXT, 'postgresql');
      // 사용자가 텍스트를 쓰고 자동 반영됐다(v1)
      assert.equal(await autoApply(doc, await parse(V1), dictionaryOf(V1).project), true);
      const stored = yDocToJson(doc);
      let updates = 0;
      doc.on('update', () => updates++);
      // 사전만 바뀌고 같은 텍스트가 다시 파싱·자동 적용된다
      await autoApply(doc, await parse(changed), dictionaryOf(changed).project);
      assert.equal(updates, 0, `${language} ${name}: 문서 쓰기 0`);
      assert.equal(yDocToJson(doc), stored);
      doc.destroy();
    });
  }
}
