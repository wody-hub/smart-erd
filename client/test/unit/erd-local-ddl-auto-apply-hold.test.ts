/**
 * QA r11 [C 낮음] 추적 결과 고정: erd-local DDL 탭에서 `user_no TEXT`(TEXT 도메인)에 용어 논리명 주석을 더했을 때
 * 자동 반영이 멈춘 원인은 작성기가 아니라 파서 진단이다. QA 시드에는 같은 논리명(고객번호)을 주석으로 가진
 * 다른 컬럼(id2 → customer_no)이 이미 있어, 파서가 `duplicateLogicalColumnInTable` 오류 진단을 낸다.
 * DdlCodeEditorPanel은 오류 진단을 hasBlockingErrors로 넘기고, useBidirectionalCodeSync는 'hold-parse-error'로
 * 자동 반영을 보류한다(dev와 같은 동작). 수동 적용 버튼은 진단과 무관하게 열려 있어 "사라질 참조 0개"로 적용된다.
 * 중복이 없는 같은 편집(대조군)은 작성기 판정이 승인·사라질 참조 0이라 자동 반영된다.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { sourceHookHarness } from '../helpers/source-hook-harness.js';
import * as writer from '../../src/collaboration/plugins/erd/erd-dictionary-writer.js';
import * as codeSyncApplyGate from '../../src/lib/code-sync-apply-gate.js';
import {
  createDictionaryProjectionSource,
  projectNodesForOutput,
  projectTableData,
} from '../../src/lib/dictionary-projection.js';
import { generateDdl } from '../../src/lib/ddl-generator.js';
import { parseDdl } from '../../src/lib/ddl-parser.js';
import type { Domain, Term, Word } from '../../src/types/dictionary.js';
import type { TableNode, TableNodeData } from '../../src/types/erd.js';

const NOW = '2026-11-23T00:00:00Z';
/** 테스트 도메인. @param id ID @param physicalType 타입 @returns 도메인 */
function domain(id: number, physicalType: string): Domain {
  return {
    id,
    logicalName: `d${id}`,
    domainGroup: null,
    domainClassification: null,
    dataType: physicalType,
    dataLength: null,
    dataScale: null,
    physicalType,
    description: null,
    teamId: 0,
    dictionarySetId: null,
    createdAt: NOW,
    updatedAt: NOW,
  } as Domain;
}
/** 테스트 용어. @param id ID @param logicalName 논리명 @param physicalName 물리명 @returns 용어 */
function term(id: number, logicalName: string, physicalName: string): Term {
  return {
    id,
    logicalName,
    physicalName,
    domainId: 1,
    description: null,
    teamId: 0,
    dictionarySetId: null,
    domainLogicalName: 'd1',
    createdAt: NOW,
    updatedAt: NOW,
  } as Term;
}
/** 테스트 단어. @param id ID @param logicalName 논리명 @param physicalName 물리명 @returns 단어 */
function word(id: number, logicalName: string, physicalName: string): Word {
  return {
    id,
    logicalName,
    physicalName,
    description: null,
    teamId: 0,
    dictionarySetId: null,
    createdAt: NOW,
    updatedAt: NOW,
  } as Word;
}
/** QA r11 L0g 시드와 같은 로컬 사전 */
const SOURCE = createDictionaryProjectionSource({
  terms: [term(1, '고객번호', 'customer_no'), term(4, '주문번호', 'order_no')],
  domains: [domain(1, 'BIGINT'), domain(3, 'TEXT')],
  words: [word(1, '고객번호', 'customer_no'), word(4, '주문번호', 'order_no')],
  retiredTerms: [],
});
const project = (data: TableNodeData) => projectTableData(data, SOURCE);
/** QA r11 L0g 시드 문서 */
const SEED: TableNode[] = [
  {
    id: 't1',
    type: 'table',
    position: { x: 60, y: 60 },
    data: {
      label: 'cust_tbl',
      columns: [
        { id: 'c0', name: 'id', type: 'BIGINT', pk: true, nullable: false },
        { id: 'c1', name: 'user_no', type: 'TEXT', domainId: 3, nullable: true },
        {
          id: 'c2',
          name: 'id2',
          type: 'BIGINT',
          logicalName: '고객번호',
          domainId: 3,
          nullable: true,
        },
      ],
    },
  },
];

/**
 * 내보낸 DDL에 user_no 주석을 더해 파싱한다 (QA I12 편집).
 *
 * @param logicalName 더할 주석
 * @returns 파싱 결과
 */
async function editedDdl(logicalName: string) {
  return parseDdl(
    `${exportedDdl().trimEnd()}\nCOMMENT ON COLUMN "cust_tbl"."user_no" IS '${logicalName}';\n`,
    'postgresql',
  );
}

/**
 * 문서로 생성한 DDL (편집기 기준선).
 *
 * @returns DDL 원문
 */
function exportedDdl() {
  return generateDdl(projectNodesForOutput(SEED, project), [], 'postgresql');
}

test('QA r11 추적: 같은 논리명 주석이 이미 다른 컬럼에 있으면 파서 오류 진단이 생겨 자동 반영이 보류된다 (dev 동작)', async () => {
  const parsed = await editedDdl('고객번호');
  assert.ok(
    parsed.diagnostics.some(
      (d) =>
        d.severity === 'error' && d.messageKey === 'erd.ddlImport.duplicateLogicalColumnInTable',
    ),
  );
  // 작성기 판정 자체는 승인·사라질 참조 0 (원인이 작성기가 아님)
  const plan = writer.planParsedSchemaWrite(
    parsed,
    SEED,
    project,
    await parseDdl(exportedDdl(), 'postgresql'),
  );
  assert.ok(plan.approved);
  assert.deepEqual(plan.lostState, { references: 0, unlinkMarkers: 0 });
  // 실제 UI 경로: 패널은 오류 진단을 hasBlockingErrors로 넘기고, 동기화 훅은 hold-parse-error로 자동 반영을 멈춘다
  const panel = readFileSync('src/components/erd/DdlCodeEditorPanel.tsx', 'utf8');
  assert.match(panel, /parseResult\?\.diagnostics\.some\(\(d\) => d\.severity === 'error'\)/);
  assert.match(panel, /hasBlockingErrors,\n/);
  const sync = readFileSync('src/hooks/useBidirectionalCodeSync.ts', 'utf8');
  assert.match(
    sync,
    /if \(parsing \|\| hasBlockingErrors \|\| !hasParsedTables\) \{\s*if \(hasBlockingErrors\) \{\s*setStatus\('hold-parse-error'\);/,
  );
});

test('QA r11 대조군: 중복 없는 용어 주석(주문번호)은 해제 표식·도메인 유지로 승인되고 실제 훅에서 자동 반영된다', async () => {
  const parsed = await editedDdl('주문번호');
  assert.equal(parsed.diagnostics.filter((d) => d.severity === 'error').length, 0);
  const writes: string[] = [];
  const h = sourceHookHarness('src/hooks/useApplyToErd.ts', {
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    useAuthStore: { __esModule: true, default: () => 'user' },
    'use-diagram-erd-apply-actions': {
      useDiagramErdApplyActions: () => ({
        replaceFromDdl: () => {
          writes.push('replace');
          return 'applied';
        },
        applyDiffPlan: () => {
          writes.push('diff');
          return { appliedOperations: 1, skippedOperations: 0, groupRemap: { droppedCount: 0 } };
        },
        updateGroupTables: () => 'applied',
      }),
    },
    'use-diagram-erd-apply-runtime': {
      useDiagramErdApplyRuntime: () => ({
        currentNodes: SEED,
        getCurrentNodes: () => SEED,
        captureBeforeState: () => ({ nodes: SEED, edges: [], groups: [], layoutNodes: SEED }),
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
    markDocumentSyncedText: (text: string) => void;
  };
  // 편집기는 문서로 생성한 DDL에서 시작했다(기준선).
  const baseline = await parseDdl(exportedDdl(), 'postgresql');
  const render = () =>
    h.render(() =>
      hook({
        canEdit: true,
        parsing: false,
        parseResult: parsed,
        dictionaryProjection: { projectTable: project },
        parseBaselineText: () => baseline,
      }),
    );
  render().markDocumentSyncedText(exportedDdl());
  const result = render();
  assert.equal(await result.applyParsedToErd(), true);
  assert.deepEqual(writes, ['diff']);
});
