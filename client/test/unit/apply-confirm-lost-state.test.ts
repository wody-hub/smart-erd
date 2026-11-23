/**
 * [O1] 적용 확인의 "사라질 사전 참조" 개수는 실제 적용과 같은 최신 문서로 센다.
 * 화면 구독 스냅샷(currentNodes)이 늦게 갱신되는 환경(erd-local DDL 탭)에서도 0으로 보이지 않는다.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { sourceHookHarness } from '../helpers/source-hook-harness.js';
import * as writer from '../../src/collaboration/plugins/erd/erd-dictionary-writer.js';
import * as codeSyncApplyGate from '../../src/lib/code-sync-apply-gate.js';
import {
  createDictionaryProjectionSource,
  projectTableData,
} from '../../src/lib/dictionary-projection.js';
import { parseDdl } from '../../src/lib/ddl-parser.js';
import type { TableNode, TableNodeData } from '../../src/types/erd.js';

const SOURCE = createDictionaryProjectionSource({
  terms: [],
  domains: [],
  words: [],
  retiredTerms: [],
});

/** 최신 문서: 참조 2개(termId·domainId)를 가진 컬럼 */
const FRESH: TableNode[] = [
  {
    id: 't',
    type: 'table',
    position: { x: 0, y: 0 },
    data: {
      label: 'cust_tbl',
      columns: [
        { id: 'a', name: 'id', type: 'BIGINT', pk: true },
        { id: 'b', name: 'customer_no', type: 'BIGINT', termId: 1, domainId: 1 },
      ],
    },
  },
];

test('O1: 컬럼 삭제+새 컬럼 추가의 적용 확인은 최신 문서 기준으로 사라질 참조를 센다', async () => {
  const parsed = await parseDdl(
    'CREATE TABLE cust_tbl (id BIGINT, extra_col VARCHAR(10));',
    'postgresql',
  );
  const descriptions: string[] = [];
  const writes: string[] = [];
  const h = sourceHookHarness('src/hooks/useApplyToErd.ts', {
    'react-i18next': {
      useTranslation: () => ({
        t: (key: string, args?: Record<string, unknown>) =>
          args && 'references' in args ? `${key}:${args.references}` : key,
      }),
    },
    useAuthStore: { __esModule: true, default: () => 'user' },
    'use-diagram-erd-apply-actions': {
      useDiagramErdApplyActions: () => ({
        replaceFromDdl: () => {
          writes.push('replace');
          return 'applied';
        },
        applyDiffPlan: () => {
          writes.push('diff');
          return null;
        },
        updateGroupTables: () => 'applied',
      }),
    },
    'use-diagram-erd-apply-runtime': {
      useDiagramErdApplyRuntime: () => ({
        // 화면 구독 스냅샷은 늦다(테이블은 있으나 참조 필드가 아직 없음)
        currentNodes: [{ ...FRESH[0], data: { ...FRESH[0].data, columns: [] } }],
        getCurrentNodes: () => FRESH,
        captureBeforeState: () => ({ nodes: FRESH, edges: [], groups: [], layoutNodes: FRESH }),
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
    handleApply: () => void;
    applyParsedToErd: () => Promise<boolean>;
    confirmDescription: string;
  };
  const options = {
    canEdit: true,
    parsing: false,
    parseResult: parsed,
    dictionaryProjection: { projectTable: (data: TableNodeData) => projectTableData(data, SOURCE) },
  };
  // erd-local DDL 탭은 코드→ERD 자동 반영이 켜져 있다. 사전 참조를 지우는 변경은 자동 반영하지 않고
  // 수동 확인(사라질 참조 표시)으로 넘긴다 — 자동 반영이 먼저 지우면 확인 대화상자가 0개를 보인다(O1 브라우저).
  assert.equal(await h.render(() => hook(options)).applyParsedToErd(), false);
  assert.deepEqual(writes, [], '자동 반영은 사전 참조를 지우지 않는다');
  h.render(() => hook(options)).handleApply();
  descriptions.push(h.render(() => hook(options)).confirmDescription);
  assert.match(descriptions[0], /confirmLostDictionaryState:2/);
});

test('O1 경로 고정: erd-local DDL 탭은 자동 반영이 켜진 DdlCodeEditorPanel이고, 자동 반영 거절은 수동 확인 대기로 표시된다', async () => {
  const { readFileSync } = await import('node:fs');
  const page = readFileSync('src/pages/erd-local/ErdLocalPage.tsx', 'utf8');
  assert.match(page, /<DdlCodeEditorPanel canEdit \/>/);
  const panel = readFileSync('src/components/erd/DdlCodeEditorPanel.tsx', 'utf8');
  assert.match(panel, /enableCodeToErdAutoSync = true,/);
  assert.match(panel, /enableCodeToErdSync: canEdit && enableCodeToErdAutoSync,/);
  assert.match(panel, /applyParsedToErd,\n\s*\}\);/);
  assert.equal(codeSyncApplyGate.resolveCodeAutoApplyStatus(false), 'hold-manual-confirm');
});
