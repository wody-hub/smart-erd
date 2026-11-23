import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as Y from 'yjs';
import { sourceHookHarness } from '../helpers/source-hook-harness.js';
import { readColumnYMaps } from '../../src/collaboration/yjs-columns.js';
import * as dslParser from '../../src/lib/dsl-parser.js';
import { parseDsl } from '../../src/lib/dsl-parser.js';
import * as parseQueueKey from '../../src/lib/parse-queue-key.js';
import { applyDiffToYDoc } from '../../src/lib/erd-diff-apply.js';
import * as erdDiffBuilder from '../../src/lib/erd-diff-builder.js';
import * as erdDiffPlan from '../../src/lib/erd-diff-plan.js';
import * as erdScopedDiffBuilder from '../../src/lib/erd-scoped-diff-builder.js';
import * as erdFallbackGroupRemap from '../../src/lib/erd-fallback-group-remap.js';
import * as codeSyncApplyGate from '../../src/lib/code-sync-apply-gate.js';
import * as dslDictionaryOwnership from '../../src/collaboration/plugins/erd/erd-dictionary-writer.js';
import {
  createDictionaryProjectionSource,
  projectTableData,
} from '../../src/lib/dictionary-projection.js';
import type { TableNodeData } from '../../src/types/erd.js';
import { buildWordMatchIndex } from '../../src/lib/word-composition.js';
import type { Domain, Term, Word } from '../../src/types/dictionary.js';
import type { DiffPlan } from '../../src/lib/erd-diff-plan.js';

/**
 * 테스트용 단어를 만든다.
 *
 * @param id           단어 ID
 * @param logicalName  논리명
 * @param physicalName 물리명
 * @returns 단어
 */
function word(id: number, logicalName: string, physicalName: string): Word {
  return {
    id,
    logicalName,
    physicalName,
    description: null,
    teamId: 1,
    dictionarySetId: 1,
    createdAt: '2026-11-20T00:00:00Z',
    updatedAt: '2026-11-20T00:00:00Z',
  };
}

/** 단어 조회는 성공하고 용어·도메인 조회만 실패해 빈 목록이 된 사전으로 파싱한 결과. */
function parseWithIncompleteDictionary() {
  return parseDsl('Table 사용자 {\n  사용자 아이디\n}', {
    termByName: new Map<string, Term>(),
    domainByName: new Map<string, Domain>(),
    domainById: new Map<number, Domain>(),
    wordMatchIndex: buildWordMatchIndex([word(1, '사용자', 'user'), word(2, '아이디', 'id')]),
  });
}

/** 용어 3·도메인 9에 연결된 user.user_id(BIGINT) 컬럼 하나짜리 문서. */
function seedDoc(): Y.Doc {
  const doc = new Y.Doc();
  const tables = doc.getMap('tables') as Y.Map<Y.Map<unknown>>;
  doc.transact(() => {
    const table = new Y.Map<unknown>();
    table.set('label', 'user');
    table.set('logicalTableName', '사용자');
    const position = new Y.Map<number>();
    position.set('x', 0);
    position.set('y', 0);
    table.set('position', position);
    const columns = new Y.Array<Y.Map<unknown>>();
    const column = new Y.Map<unknown>();
    column.set('id', 'col-1');
    column.set('name', 'user_id');
    column.set('type', 'BIGINT');
    column.set('logicalName', '사용자 아이디');
    column.set('termId', 3);
    column.set('domainId', 9);
    columns.push([column]);
    table.set('columns', columns);
    tables.set('table-1', table);
  });
  return doc;
}

/** 문서와 같은 내용의 React Flow 노드 (적용 직전 상태). */
const BEFORE_NODES = [
  {
    id: 'table-1',
    type: 'table',
    position: { x: 0, y: 0 },
    data: {
      label: 'user',
      logicalTableName: '사용자',
      columns: [
        {
          id: 'col-1',
          name: 'user_id',
          type: 'BIGINT',
          logicalName: '사용자 아이디',
          termId: 3,
          domainId: 9,
        },
      ],
    },
  },
];

/**
 * 문서의 user_id 컬럼을 읽는다.
 *
 * @param doc Y.Doc
 * @returns 컬럼 Y.Map
 */
function userIdColumn(doc: Y.Doc): Y.Map<unknown> {
  const table = (doc.getMap('tables') as Y.Map<Y.Map<unknown>>).get('table-1')!;
  return readColumnYMaps(table).find((column) => column.get('name') === 'user_id')!;
}

/**
 * 실제 diff 계획·Y.Doc 적용 함수를 연결한 useApplyToErd 하네스를 만든다.
 *
 * @param isDictionaryComplete 사전 완전성 (undefined면 옵션을 넘기지 않는다)
 * @returns 문서, 훅 결과, 호출 기록
 */
function createApplyHarness(isDictionaryComplete: boolean | undefined) {
  const doc = seedDoc();
  const calls = { replace: 0, diff: 0, info: [] as string[] };
  const h = sourceHookHarness('src/hooks/useApplyToErd.ts', {
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    useAuthStore: { __esModule: true, default: () => 'user' },
    'use-diagram-erd-apply-actions': {
      useDiagramErdApplyActions: () => ({
        replaceFromDdl: () => {
          calls.replace++;
          return 'applied';
        },
        applyDiffPlan: (plan: DiffPlan) => {
          calls.diff++;
          return applyDiffToYDoc(doc, plan);
        },
        updateGroupTables: () => 'applied',
      }),
    },
    'use-diagram-erd-apply-runtime': {
      useDiagramErdApplyRuntime: () => ({
        currentNodes: BEFORE_NODES,
        captureBeforeState: () => ({
          nodes: BEFORE_NODES,
          edges: [],
          groups: [],
          layoutNodes: BEFORE_NODES,
        }),
        getCurrentNodes: () => BEFORE_NODES,
        getCurrentState: () => ({ nodes: [], edges: [] }),
        applyLayout: () => 'applied',
      }),
    },
    'erd-diff-plan': erdDiffPlan,
    'erd-diff-builder': erdDiffBuilder,
    'erd-scoped-diff-builder': erdScopedDiffBuilder,
    'erd-fallback-group-remap': erdFallbackGroupRemap,
    'code-sync-apply-gate': codeSyncApplyGate,
    'erd-dictionary-writer': dslDictionaryOwnership,
    'sync-policy': {
      loadSyncPolicy: () => ({ layoutMode: 'none', largeDiagramThreshold: 100 }),
      resolveLayoutMode: () => 'none',
      getAutoApplyBlockReason: () => null,
    },
    'diff-apply-rollout': {
      resolveDiffApplyRollout: () => ({ enabled: true }),
      loadDiffApplyLocalOverride: () => null,
    },
    sonner: {
      toast: {
        success: () => undefined,
        error: () => undefined,
        warning: () => undefined,
        info: (message: string) => calls.info.push(message),
      },
    },
  });
  const hook = h.exports.useApplyToErd as (params: unknown) => {
    canApply: boolean;
    executeApply: () => void;
    applyParsedToErd: () => Promise<boolean>;
  };
  const parsed = parseWithIncompleteDictionary();
  // 용어·도메인 조회가 실패한 빈(그러나 확인된) 사전으로 투영한다.
  const emptySource = createDictionaryProjectionSource({
    terms: [],
    domains: [],
    words: [],
    retiredTerms: [],
  });
  const options: Record<string, unknown> = {
    canEdit: true,
    parsing: false,
    parseResult: parsed.result,
    dictionaryProjection: { projectTable: (data: TableNodeData) => projectTableData(data, emptySource) },
  };
  if (isDictionaryComplete !== undefined) {
    options.isDictionaryComplete = isDictionaryComplete;
  }
  const result = h.render(() => hook(options));
  return { doc, calls, result, parsed };
}

/** 적용 경로의 비동기 처리를 끝까지 흘려보낸다. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test('대조군: 적용 게이트를 우회해도 DSL에 명시하지 않은 도메인·타입은 저장값을 보존한다', async () => {
  const { doc, calls, result, parsed } = createApplyHarness(true);
  // 단어로 물리명은 같게 나오지만 용어 연결은 사라진 파싱 결과다.
  assert.equal(parsed.result.tables[0]?.columns[0]?.name, 'user_id');
  assert.equal(parsed.result.tables[0]?.columns[0]?.termId, undefined);
  assert.equal(await result.applyParsedToErd(), true);
  assert.equal(calls.diff, 1);
  const column = userIdColumn(doc);
  assert.equal(column.get('termId'), 3, '저장 참조는 적용 직전 조정이 잇는다(I2)');
  assert.equal(column.get('domainId'), 9, '미명시 도메인은 저장값 유지');
  assert.equal(column.get('type'), 'BIGINT', '파서 기본 타입은 저장하지 않는다');
});

test('사전이 불완전하면 수동 적용 버튼이 비활성화되고 실행해도 문서를 바꾸지 않는다', async () => {
  const { doc, calls, result } = createApplyHarness(false);
  assert.equal(result.canApply, false);
  result.executeApply();
  await settle();
  assert.equal(calls.diff, 0);
  assert.equal(calls.replace, 0);
  assert.deepEqual(calls.info, ['erd.codeEditor.dictionaryIncompleteApply']);
  const column = userIdColumn(doc);
  assert.equal(column.get('termId'), 3);
  assert.equal(column.get('domainId'), 9);
  assert.equal(column.get('type'), 'BIGINT');
});

test('사전이 불완전하면 코드 자동 동기화 적용도 거부되고 연결이 보존된다', async () => {
  const { doc, calls, result } = createApplyHarness(false);
  assert.equal(await result.applyParsedToErd(), false);
  assert.equal(calls.diff + calls.replace, 0);
  assert.equal(userIdColumn(doc).get('termId'), 3);
});

test('사전을 쓰지 않는 DDL 에디터는 옵션 없이 기존처럼 적용 가능하다', () => {
  const { result } = createApplyHarness(undefined);
  assert.equal(result.canApply, true);
});

test('DSL 패널은 사전 완전성과 현재 사전으로 파싱됐는지를 적용 게이트와 초안 승격에 연결한다', () => {
  const panel = readFileSync('src/components/erd/DslCodeEditorPanel.tsx', 'utf8');
  assert.match(panel, /isDictionaryComplete: isDictionaryApplySafe,/);
  assert.match(
    panel,
    /const isDictionaryApplySafe =\s+isDictionaryComplete && \(parsedDictionary === dictionary \|\| !hasParsedTablesForApply\);/,
  );
  // 레거시 초안의 shared schema draft 승격(Y.Doc 쓰기)은 완전한 사전에서만 한다.
  assert.match(panel, /!persistDraft \|\|\s+!ydoc \|\|\s+!isDictionaryComplete \|\|/);
  assert.match(panel, /dictionaryBlockedReason=\{/);
});

test('useDslParse는 현재 파싱 결과를 만든 사전을 알려 주고, 사전이 바뀌면 재파싱 전까지 이전 사전을 유지한다', () => {
  // vm 하네스는 import.meta를 해석하지 못하므로 워커 URL만 치환한 사본을 읽는다 (Worker가 없어 동기 파싱 경로).
  const copy = path.join(mkdtempSync(path.join(tmpdir(), 'use-dsl-parse-')), 'useDslParse.ts');
  writeFileSync(
    copy,
    readFileSync('src/hooks/useDslParse.ts', 'utf8').replaceAll('import.meta.url', "'file:///x'"),
  );
  const h = sourceHookHarness(copy, { 'dsl-parser': dslParser, 'parse-queue-key': parseQueueKey });
  const hook = h.exports.useDslParse as (options: { dictionary: unknown }) => {
    parseResult: { result: { tables: unknown[] } } | null;
    parsedDictionary: unknown;
    handleDslChange: (value: string) => void;
  };
  const incomplete = {
    termByName: new Map(),
    domainByName: new Map(),
    domainById: new Map(),
    wordMatchIndex: buildWordMatchIndex([]),
  };
  const complete = {
    ...incomplete,
    wordMatchIndex: buildWordMatchIndex([word(1, '사용자', 'user')]),
  };
  let dictionary: unknown = incomplete;
  const render = () => {
    const result = h.render(() => hook({ dictionary }));
    h.runEffects();
    return result;
  };
  render().handleDslChange('Table 사용자 {\n  사용자\n}');
  render();
  h.flush();
  assert.equal(render().parsedDictionary, incomplete);

  dictionary = complete;
  const stale = render();
  assert.equal(stale.parseResult?.result.tables.length, 1);
  assert.equal(stale.parsedDictionary, incomplete, '재파싱 전 결과는 이전 사전 기준이다');
  h.flush();
  assert.equal(render().parsedDictionary, complete);
});
