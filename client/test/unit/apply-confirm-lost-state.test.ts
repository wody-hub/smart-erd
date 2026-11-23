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
  const h = sourceHookHarness('src/hooks/useApplyToErd.ts', {
    'react-i18next': {
      useTranslation: () => ({
        t: (key: string, args?: Record<string, unknown>) =>
          args && 'references' in args ? `${key}:${args.references}` : key,
      }),
    },
    useAuthStore: { __esModule: true, default: () => 'user' },
    'use-diagram-erd-apply-actions': { useDiagramErdApplyActions: () => ({}) },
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
    confirmDescription: string;
  };
  const options = {
    canEdit: true,
    parsing: false,
    parseResult: parsed,
    dictionaryProjection: { projectTable: (data: TableNodeData) => projectTableData(data, SOURCE) },
  };
  h.render(() => hook(options)).handleApply();
  descriptions.push(h.render(() => hook(options)).confirmDescription);
  assert.match(descriptions[0], /confirmLostDictionaryState:2/);
});
