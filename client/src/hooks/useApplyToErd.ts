import { useState, useCallback, useMemo, useRef } from 'react';
import {
  annotateAppliedBaseline,
  annotateBaseline,
  buildApprovedDiffPlan,
  isReorderedFromBaseline,
  planParsedSchemaWrite,
  type DictionaryWriteApproved,
  type ProjectTableFn,
} from '@/collaboration/plugins/erd/erd-dictionary-writer';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import type { Edge, Node } from '@xyflow/react';
import useAuthStore from '@/stores/useAuthStore';
import {
  applyErdLayout,
  applyIncrementalLayoutByLabel,
  ERD_AUTO_LAYOUT_CALLER_STRATEGY,
} from '@/lib/auto-layout';
import type { DdlParseResult } from '@/lib/ddl-parser';
import type { ApplyDiffResult } from '@/lib/erd-diff-apply';
import { buildFallbackGroupAssignments } from '@/lib/erd-fallback-group-remap';
import { loadDiffApplyLocalOverride, resolveDiffApplyRollout } from '@/lib/diff-apply-rollout';
import type { DiffPlan, TableDiff } from '@/lib/erd-diff-plan';
import type { ERDEdge, TableGroup, TableNode, TableNodeData } from '@/types/erd';
import {
  getAutoApplyBlockReason,
  LARGE_DIAGRAM_WARNING_THRESHOLD,
  loadSyncPolicy,
  resolveLayoutMode,
  type SyncLayoutMode,
  type SyncPolicy,
  type SyncPolicyScope,
} from '@/lib/sync-policy';
import { shouldOpenApplyConfirm } from '@/lib/code-sync-apply-gate';
import { useDiagramErdApplyActions } from '@/collaboration/channel/diagram/use-diagram-erd-apply-actions';
import { useDiagramErdApplyRuntime } from '@/collaboration/channel/diagram/use-diagram-erd-apply-runtime';

/** useApplyToErd 훅 옵션 */
interface UseApplyToErdOptions {
  /** 편집 가능 여부 */
  canEdit: boolean;
  /** 파싱 결과 (null이면 Apply 불가) */
  parseResult: DdlParseResult | null;
  /** 파싱 중 여부 */
  parsing: boolean;
  /**
   * 편집기에 오류가 표시된 파싱인지 (DSL은 진단이 파싱 결과 밖에 있어 패널이 알려 준다).
   * 오류가 있으면 수동·자동 반영 모두 막는다 — 부분 결과는 오류 줄의 항목을 지운다(사용자 결정).
   */
  hasBlockingParseErrors?: boolean;
  /** 다이어그램 단위 정책 스코프 */
  policyScope?: SyncPolicyScope;
  /** 구조 변경 차단 여부 */
  hasBlockingStructureLocks?: boolean;
  /**
   * 파싱에 쓴 사전이 완전한지 여부 (기본 true — 사전을 쓰지 않는 DDL 입력).
   * false면 사전에서 못 찾은 용어·도메인이 "연결 없음"으로 파싱돼 기존 연결을 지우므로 적용을 막는다.
   */
  isDictionaryComplete?: boolean;
  /**
   * 적용 직전 사전 상태 조정에 쓰는 현재 사전 투영 (DSL·DDL 모두 필수).
   * 파서가 해석한 용어 ID는 기록하지 않고, 대응 테이블·컬럼의 저장 참조·해제 표식·사전 소유 값을 되살리며,
   * 연결 컬럼의 타입 덮어쓰기는 거절한다(결정 ①·②·⑤, I2).
   */
  dictionaryProjection: {
    /** 현재 사전으로 저장 테이블을 투영하는 함수 */
    projectTable: ProjectTableFn;
  };
  /** 수동 ERD 적용 직전 실행할 사전 검증 */
  beforeManualApply?: () => boolean;
  /** 수동 ERD 적용을 실제 실행하기 직전 수행할 후처리 */
  beforeExecuteManualApply?: () => void;
  /**
   * 확인 대화상자의 개수 계산과 수동 적용에 쓸 최종 파싱 결과 (포맷 후 원문을 다시 파싱한 결과).
   * null이면 현재 파싱 결과를 쓴다.
   */
  resolveParseResultForApply?: () => DdlParseResult | null;
  /** 수동 ERD 적용 성공 직후 실행할 후처리 */
  onManualApplySuccess?: () => void;
  /**
   * 수동 적용(승인)의 스키마 쓰기가 성공한 직후, 같은 호출 흐름 안에서 적용한 파싱 결과를 받는다.
   * 동기화 훅의 자동 반영 완료 처리를 이 결과로 한 번 호출하는 데 쓴다(쓰기 리비전을 관찰하기 전에).
   */
  onManualSchemaApplied?: (appliedParseResult: DdlParseResult) => void;
  /**
   * 문서로 생성해 편집기에 넣은 텍스트를 파싱한다 (기준선). 작성기는 기준선 대비 사용자가 바꾼 필드에만
   * 규칙 T·R2를 쓴다. 없거나 파싱에 실패하면 그 텍스트를 기준선으로 쓰지 않는다(보수).
   */
  parseBaselineText?: (text: string) => DdlParseResult | null | Promise<DdlParseResult | null>;
}

/** useApplyToErd 훅 반환 타입 */
interface UseApplyToErdReturn {
  /** Apply 버튼 클릭 핸들러 (기존 테이블이 있으면 확인 다이얼로그 표시) */
  handleApply: () => void;
  /** 파싱 결과를 ERD에 즉시 반영한다 (확인 다이얼로그에서 호출) */
  executeApply: () => void;
  /** 코드 자동 동기화 경로에서 파싱 결과를 ERD에 반영한다 (차단 시 false) */
  applyParsedToErd: () => Promise<boolean>;
  /** 교체 확인 다이얼로그 열림 상태 */
  confirmOpen: boolean;
  /** 교체 확인 다이얼로그 열림 상태 변경 함수 */
  setConfirmOpen: (open: boolean) => void;
  /** 교체 확인 다이얼로그 설명 문구 */
  confirmDescription: string;
  /** Apply 버튼 활성화 여부 */
  canApply: boolean;
  /**
   * 문서로 생성한 텍스트를 편집기에 넣었음을 알린다 (그 텍스트가 새 기준선이 된다).
   *
   * @param text 문서에서 생성해 편집기에 넣은 텍스트
   */
  markDocumentSyncedText: (text: string) => void;
  /**
   * 현재 편집 기준선을 읽는다. 미리보기도 적용과 같은 기준선으로 작성기를 거쳐 미리보기 = 적용 결과가 되게 한다.
   *
   * @returns 기준선 (모르면 null)
   */
  readBaseline: () => DdlParseResult | null;
  /**
   * 초안 원문을 복원했음을 알린다. 복원 뒤 고치지 않은 줄이 기존 연결 항목을 새로 해제하면 확인에 보이고
   * 자동 반영하지 않는다.
   *
   * @param text 복원한 원문
   */
  markRestoredText: (text: string) => void;
}

/** 빈 텍스트의 기준선 (빈 스키마) */
const EMPTY_BASELINE: DdlParseResult = {
  diagnostics: [],
  tables: [],
  relations: [],
  errors: [],
  tableRanges: [],
};

/**
 * 파싱 오류가 1건 이상인지 판정한다. 오류가 있는 부분 파싱 결과를 반영하면 파서가 빠뜨린 줄의 항목이 지워진다.
 * 오류 진단(편집기 오류 표시와 같은 기준)과, SQL DDL의 실패한 문장을 오류로 본다. DSL의 `errors`에는 막지 않는
 * 미등록 용어 안내가 섞여 있어(편집기도 경고로 표시하지 않음) 진단만 쓴다.
 *
 * @param result 파싱 결과
 * @returns 오류가 있으면 true
 */
function hasParseErrors(result: DdlParseResult): boolean {
  return (
    result.diagnostics.some(({ severity }) => severity === 'error') ||
    (result.dialect !== undefined && result.errors.length > 0)
  );
}

type ApplySource = 'manual' | 'auto';
type ApplyPath = 'diff' | 'full-replace' | 'full-replace-fallback';

/** logApplyMetrics 파라미터 */
interface ApplyMetricsParams {
  source: ApplySource;
  diffPhase: DiffPhaseResult;
  layoutPhase: LayoutPhaseResult;
  syncPolicy: SyncPolicy;
  diffApplyRollout: ReturnType<typeof resolveDiffApplyRollout>;
  replaceDurationMs: number;
  totalDurationMs: number;
}

/**
 * ERD Apply 파이프라인 실행 메트릭을 콘솔에 로깅한다.
 *
 * @param params 메트릭 로깅에 필요한 파라미터
 */
function logApplyMetrics(params: ApplyMetricsParams): void {
  console.info('[erd-sync-metrics]', {
    source: params.source,
    applyPath: params.diffPhase.applyPath,
    nodeCount: params.layoutPhase.freshNodes.length,
    edgeCount: params.layoutPhase.freshEdges.length,
    policyLayoutMode: params.syncPolicy.layoutMode,
    effectiveLayoutMode: params.layoutPhase.effectiveLayoutMode,
    largeDiagramThreshold: params.syncPolicy.largeDiagramThreshold,
    rollout: {
      mode: params.diffApplyRollout.mode,
      enabled: params.diffApplyRollout.enabled,
      reason: params.diffApplyRollout.reason,
      bucket: params.diffApplyRollout.bucket ?? null,
      betaPercent: params.diffApplyRollout.betaPercent ?? null,
    },
    diff: {
      appliedOperations: params.diffPhase.diffAppliedOperations,
      skippedOperations: params.diffPhase.diffSkippedOperations,
      groupDroppedCount: params.diffPhase.groupDroppedCount,
    },
    metrics: {
      replaceMs: Math.round(params.replaceDurationMs),
      layoutMs: Math.round(params.layoutPhase.layoutDurationMs),
      applyTotalMs: Math.round(params.totalDurationMs),
    },
  });
}

interface DiffPhaseResult {
  applyPath: ApplyPath;
  diffAppliedOperations: number;
  diffSkippedOperations: number;
  groupDroppedCount: number;
  groupRestoreRejected: boolean;
}

interface LayoutPhaseResult {
  freshNodes: Node<TableNodeData>[];
  freshEdges: Edge[];
  effectiveLayoutMode: SyncPolicy['layoutMode'];
  layoutDurationMs: number;
  layoutRejected: boolean;
}

interface ExecuteDiffPhaseParams {
  diffApplyEnabled: boolean;
  source: ApplySource;
  beforeNodes: TableNode[];
  beforeEdges: ERDEdge[];
  beforeGroups: TableGroup[];
  /** 저장 모델 작성기가 승인한 파싱 결과 */
  parseResult: DictionaryWriteApproved<DdlParseResult>;
  replaceFromDdl: (result: DictionaryWriteApproved<DdlParseResult>) => boolean;
  applyDiffPlan: (plan: DictionaryWriteApproved<DiffPlan>) => ApplyDiffResult | null;
  updateGroupTables: (groupId: string, toAdd: string[], toRemove: string[]) => boolean;
  getCurrentNodes: () => TableNode[];
  onFallback: (droppedCount: number, error: unknown) => void;
}

/**
 * 승인 결과의 테이블 순서와 테이블별 컬럼 순서가 현재 문서와 같은지 판정한다. 증분 계획은 순서를 연산으로
 * 보지 않으므로 무변경(쓰기 생략) 판정에 따로 더한다 — 전체 교체는 텍스트의 순서를 저장한다(dev 동작).
 *
 * @param approved    작성기가 승인한 파싱 결과
 * @param beforeNodes 적용 전 저장 노드
 * @returns 테이블·컬럼 이름 순서가 모두 같으면 true
 */
function hasSameOrder(approved: DdlParseResult, beforeNodes: readonly TableNode[]): boolean {
  const byLabel = new Map(beforeNodes.map((node) => [node.data.label, node.data.columns]));
  const sameTableOrder =
    approved.tables.length === beforeNodes.length &&
    approved.tables.every((table, index) => table.name === beforeNodes[index].data.label);
  return (
    sameTableOrder &&
    approved.tables.every((table) => {
      const columns = byLabel.get(table.name);
      return (
        columns !== undefined &&
        columns.length === table.columns.length &&
        columns.every((column, index) => column.name === table.columns[index].name)
      );
    })
  );
}

/** 문서 명령 거절은 전체 교체나 일반 오류 알림으로 재시도하지 않는다. */
class DiagramApplyRejectedError extends Error {}

/**
 * Diff 적용 경로를 실행하고, 실패 시 Full Replace 폴백까지 처리한다.
 *
 * @param params 실행 파라미터
 * @returns 적용 경로/디프 통계 결과
 */
function executeDiffPhase(params: ExecuteDiffPhaseParams): DiffPhaseResult {
  if (!params.diffApplyEnabled) {
    if (!params.replaceFromDdl(params.parseResult)) {
      throw new DiagramApplyRejectedError('replaceFromDdl rejected');
    }
    return {
      applyPath: 'full-replace',
      diffAppliedOperations: 0,
      diffSkippedOperations: 0,
      groupDroppedCount: 0,
      groupRestoreRejected: false,
    };
  }

  let diffTableDiffs: TableDiff[] = [];
  let diffPlan: DictionaryWriteApproved<DiffPlan>;
  try {
    // 증분 계획은 작성기가 승인한 파싱 결과에서만 만든다(작성기 내부 빌더 — 임의 패치를 끼울 수 없다).
    diffPlan = buildApprovedDiffPlan(params.parseResult, params.beforeNodes, params.beforeEdges);
    diffTableDiffs = diffPlan.tables;
  } catch (error) {
    if (!params.replaceFromDdl(params.parseResult)) {
      throw new DiagramApplyRejectedError('replaceFromDdl rejected');
    }
    const replacedNodes = params.getCurrentNodes();
    const assignments = buildFallbackGroupAssignments(
      params.beforeGroups,
      diffTableDiffs,
      replacedNodes,
    );
    let groupRestoreRejected = false;
    for (const assignment of assignments) {
      if (!params.updateGroupTables(assignment.groupId, assignment.tableIds, [])) {
        // 스키마 교체는 이미 완료됐으므로 재시도/전체 실패 대신 부분 적용으로 반환한다.
        groupRestoreRejected = true;
        break;
      }
    }
    const droppedCount = assignments.reduce((sum, item) => sum + item.droppedCount, 0);
    if (!groupRestoreRejected) params.onFallback(droppedCount, error);
    return {
      applyPath: 'full-replace-fallback',
      diffAppliedOperations: 0,
      diffSkippedOperations: 0,
      groupDroppedCount: droppedCount,
      groupRestoreRejected,
    };
  }
  const diffResult = params.applyDiffPlan(diffPlan);
  if (!diffResult) {
    throw new DiagramApplyRejectedError('applyDiffPlan rejected');
  }
  return {
    applyPath: 'diff',
    diffAppliedOperations: diffResult.appliedOperations,
    diffSkippedOperations: diffResult.skippedOperations,
    groupDroppedCount: diffResult.groupRemap.droppedCount,
    groupRestoreRejected: false,
  };
}

interface ExecuteLayoutPhaseParams {
  source: ApplySource;
  beforeNodes: Node<TableNodeData>[];
  estimatedNodeCount: number;
  syncPolicy: SyncPolicy;
  applyPath: ApplyPath;
  diffAppliedOperations: number;
  applyLayout: (
    nodes: Node<TableNodeData>[],
    fromNodes: readonly Node<TableNodeData>[],
  ) => 'applied' | 'rejected';
  getCurrentState: () => { nodes: Node<TableNodeData>[]; edges: Edge[] };
}

/**
 * 정책과 변경량을 기반으로 레이아웃 단계를 수행한다.
 *
 * @param params 실행 파라미터
 * @returns 레이아웃 결과와 최신 노드/엣지
 */
async function executeLayoutPhase(params: ExecuteLayoutPhaseParams): Promise<LayoutPhaseResult> {
  const { nodes: freshNodes, edges: freshEdges } = params.getCurrentState();
  const shouldRunLayout = params.applyPath !== 'diff' || params.diffAppliedOperations > 0;
  const preserveExistingDiagram = params.beforeNodes.length > 0;
  const nodeCountForLayout = Math.max(params.estimatedNodeCount, freshNodes.length);
  let effectiveLayoutMode: SyncLayoutMode = 'none';
  if (!preserveExistingDiagram && shouldRunLayout) {
    effectiveLayoutMode = resolveLayoutMode(
      params.syncPolicy.layoutMode,
      nodeCountForLayout,
      params.syncPolicy.largeDiagramThreshold,
    );
    // 빈 ERD에 처음 적용하는데 정책이 'none'이면 좌표가 DSL 기본 격자(가로 한 줄·겹침)로 남는다.
    // 보존할 기존 배치가 없으므로 대형 다이어그램이 아닐 때는 방사형 전체 배치를 쓴다.
    if (
      effectiveLayoutMode === 'none' &&
      nodeCountForLayout < params.syncPolicy.largeDiagramThreshold
    ) {
      effectiveLayoutMode = 'full';
    }
  }

  let layoutDurationMs = 0;
  let layoutRejected = false;
  if (freshNodes.length > 0 && shouldRunLayout) {
    const layoutStart = performance.now();
    if (effectiveLayoutMode === 'full') {
      const layoutResult = await applyErdLayout(freshNodes, freshEdges, {
        strategy: ERD_AUTO_LAYOUT_CALLER_STRATEGY,
      });
      if (layoutResult.status === 'failed') {
        console.warn('[erd-sync] full layout failed; preserving existing positions');
      }
      if (
        layoutResult.status !== 'failed' &&
        params.applyLayout(layoutResult.nodes, freshNodes) === 'rejected'
      ) {
        layoutRejected = true;
      }
    } else if (effectiveLayoutMode === 'incremental') {
      const layoutedNodes = applyIncrementalLayoutByLabel(params.beforeNodes, freshNodes);
      if (params.applyLayout(layoutedNodes, freshNodes) === 'rejected') {
        layoutRejected = true;
      }
    }
    layoutDurationMs = performance.now() - layoutStart;
  }

  return {
    freshNodes,
    freshEdges,
    effectiveLayoutMode,
    layoutDurationMs,
    layoutRejected,
  };
}

/**
 * DDL/DSL 파싱 결과를 ERD 캔버스에 반영하는 공통 훅.
 *
 * replaceFromDdl → 정책 기반 ERD/ELK 레이아웃 → toast 알림 흐름을 캡슐화하여
 * SqlDdlEditor와 DslCodeEditorPanel에서 중복 없이 재사용한다.
 *
 * @param options.canEdit     편집 가능 여부
 * @param options.parseResult 파싱 결과
 * @param options.parsing     파싱 중 여부
 * @returns Apply 관련 상태 및 핸들러
 */
export function useApplyToErd({
  canEdit,
  parseResult: currentParseResult,
  parsing,
  hasBlockingParseErrors = false,
  policyScope = {},
  hasBlockingStructureLocks = false,
  isDictionaryComplete = true,
  dictionaryProjection,
  beforeManualApply,
  beforeExecuteManualApply,
  resolveParseResultForApply,
  onManualApplySuccess,
  onManualSchemaApplied,
  parseBaselineText,
}: UseApplyToErdOptions): UseApplyToErdReturn {
  const parseResult = currentParseResult;
  const { t } = useTranslation();
  const { teamId, projectId, diagramId } = policyScope;
  const loginId = useAuthStore((s) => s.loginId);

  const diagramErdApplyActions = useDiagramErdApplyActions();
  const diagramErdApplyRuntime = useDiagramErdApplyRuntime();

  /** 교체 확인 다이얼로그 열림 상태 */
  const [confirmOpen, setConfirmOpen] = useState(false);
  /**
   * 기준선 파싱 결과 — 편집기가 문서와 마지막으로 맞춰졌을 때의 텍스트(문서로 생성한 텍스트 또는 마지막으로
   * 적용한 원문)를 파싱한 것. null이면 모른다(작성기가 사전 소유 필드를 쓰지 않는다).
   */
  const baselineRef = useRef<DdlParseResult | null>(null);
  /** 복원한 초안 원문의 파싱 결과 (복원 세션일 때만 — 고치지 않은 복원 줄의 새 해제를 확인에 보인다) */
  const restoredOriginRef = useRef<DdlParseResult | null>(null);
  /** 기준선 갱신 순번 (늦게 끝난 기준선 파싱이 더 최근 기준선을 덮지 않게 한다) */
  const baselineSeqRef = useRef(0);

  /**
   * 기준선을 바꾼다.
   *
   * @param next 새 기준선 (null이면 모름)
   * @returns 이 갱신의 순번
   */
  const setBaseline = useCallback((next: DdlParseResult | null) => {
    baselineRef.current = next;
    baselineSeqRef.current += 1;
    return baselineSeqRef.current;
  }, []);

  /**
   * 문서로 생성해 편집기에 넣은 텍스트를 새 기준선으로 삼는다.
   *
   * @param text 문서에서 생성한 텍스트
   */
  const markDocumentSyncedText = useCallback(
    (text: string) => {
      // 파싱이 끝나기 전에는 기준선을 모른다(보수). 문서 생성문을 넣었으니 복원 세션도 끝난다.
      const seq = setBaseline(null);
      restoredOriginRef.current = null;
      if (!parseBaselineText) return;
      // 기준선 줄이 가리키는 문서 항목은 텍스트를 넣는 지금의 문서·사전으로 표시한다(파싱이 늦게 끝나도).
      const nodesAtSync = diagramErdApplyRuntime.getCurrentNodes();
      const { projectTable } = dictionaryProjection;
      const accept = (parsed: DdlParseResult | null) => {
        if (seq !== baselineSeqRef.current) return;
        // 파싱 오류가 있어도 파싱된 줄은 부분 기준선으로 쓴다. 기준선에 없는 줄은 사용자가 쓴 값이다(규칙 T) —
        // 줄을 하나도 얻지 못해도(빈 테이블 생성문 등) 텍스트 우선이다. 명시 연결은 R2로 보호된다.
        baselineRef.current = parsed ? annotateBaseline(parsed, nodesAtSync, projectTable) : null;
      };
      // 빈 텍스트는 빈 스키마다(파서마다 빈 입력 처리가 달라 직접 정한다).
      if (!text.trim()) {
        accept({ ...EMPTY_BASELINE });
        return;
      }
      try {
        const parsed = parseBaselineText(text);
        if (parsed instanceof Promise) {
          parsed.then(accept, () => accept(null));
        } else {
          accept(parsed);
        }
      } catch {
        accept(null);
      }
    },
    [diagramErdApplyRuntime, dictionaryProjection, parseBaselineText, setBaseline],
  );
  /**
   * 현재 편집 기준선을 읽는다 (미리보기용).
   *
   * @returns 기준선 (모르면 null)
   */
  const readBaseline = useCallback(() => baselineRef.current, []);
  /**
   * 초안 원문을 복원했음을 알린다 (기준선은 문서 생성문 그대로, 원문은 확인 표시용으로만 쓴다).
   *
   * @param text 복원한 원문
   */
  const markRestoredText = useCallback(
    (text: string) => {
      const parsed = text.trim() && parseBaselineText ? parseBaselineText(text) : null;
      restoredOriginRef.current = parsed && !(parsed instanceof Promise) ? parsed : null;
    },
    [parseBaselineText],
  );
  /** 다이어그램별 동기화 정책 */
  const syncPolicy = useMemo(
    () => loadSyncPolicy({ teamId, projectId, diagramId }),
    [diagramId, projectId, teamId],
  );
  /** Diff Apply rollout 판정 */
  const diffApplyRollout = useMemo(
    () =>
      resolveDiffApplyRollout({
        mode: import.meta.env.VITE_ERD_DIFF_APPLY_MODE,
        betaPercent: import.meta.env.VITE_ERD_DIFF_APPLY_BETA_PERCENT,
        internalIds: import.meta.env.VITE_ERD_DIFF_APPLY_INTERNAL_IDS,
        teamId,
        projectId,
        diagramId,
        loginId,
        localOverride: loadDiffApplyLocalOverride(),
      }),
    [diagramId, loginId, projectId, teamId],
  );
  /** 현재 또는 반영 예정 노드 수 */
  const projectedNodeCount = Math.max(
    diagramErdApplyRuntime.currentNodes.length,
    parseResult?.tables.length ?? 0,
  );
  /** 대형 다이어그램 여부 */
  const isLargeDiagram = projectedNodeCount >= syncPolicy.largeDiagramThreshold;
  /** 반영 가능한 파싱 결과인지 여부 (빈 스키마 포함) */
  const hasApplicableParseResult =
    parseResult != null && !(parseResult.tables.length === 0 && parseResult.errors.length > 0);

  /** Apply 버튼 활성화 여부 */
  const canApply =
    canEdit &&
    hasApplicableParseResult &&
    !parsing &&
    isDictionaryComplete &&
    !hasBlockingParseErrors &&
    !(parseResult && hasParseErrors(parseResult));
  /** 교체 확인 다이얼로그 설명 문구 */
  const confirmDescription = useMemo(() => {
    const description = isLargeDiagram
      ? t('erd.codeEditor.confirmDescriptionLarge', {
          count: projectedNodeCount,
          threshold: syncPolicy.largeDiagramThreshold,
        })
      : t('erd.codeEditor.confirmDescription');

    if (!confirmOpen || !parseResult) return description;
    // 실제 적용(captureBeforeState)과 같은 최신 문서로 센다 — 화면 구독 스냅샷이 늦어도 0으로 보이지 않는다(O1).
    const { lostState, gainedUnlinks } = planParsedSchemaWrite(
      resolveParseResultForApply?.() ?? parseResult,
      diagramErdApplyRuntime.getCurrentNodes(),
      dictionaryProjection.projectTable,
      baselineRef.current,
      restoredOriginRef.current,
    );
    /** 대표 이름 (앞의 3개, 더 있으면 줄임표) @param names 이름 @returns 표시 문자열 */
    const summarize = (names: readonly string[]) =>
      names.slice(0, 3).join(', ') + (names.length > 3 ? ', …' : '');
    return [
      description,
      t('erd.codeEditor.confirmLostDictionaryState', { ...lostState }),
      ...(gainedUnlinks.count > 0
        ? [
            t('erd.codeEditor.confirmNewUnlinks', {
              count: gainedUnlinks.count,
              names: summarize(gainedUnlinks.names),
            }),
          ]
        : []),
      ...(gainedUnlinks.typeChanged.length > 0
        ? [
            t('erd.codeEditor.confirmTypeChanges', {
              names: summarize(gainedUnlinks.typeChanged),
            }),
          ]
        : []),
      t('erd.codeEditor.confirmMatchByOrder'),
    ].join(' ');
  }, [
    confirmOpen,
    diagramErdApplyRuntime,
    dictionaryProjection.projectTable,
    isLargeDiagram,
    parseResult,
    resolveParseResultForApply,
    projectedNodeCount,
    syncPolicy.largeDiagramThreshold,
    t,
  ]);

  /**
   * 파싱 결과를 ERD에 반영한다.
   *
   * @param source 반영 트리거 출처 (수동/자동)
   * @returns 반영 성공 여부
   */
  const runApply = useCallback(
    async (
      source: ApplySource,
      parseResultOverride: DdlParseResult | null = null,
    ): Promise<boolean> => {
      // 수동 적용은 포맷 후 원문을 다시 파싱한 결과(override)로 진행한다.
      const parseResult = parseResultOverride ?? currentParseResult;
      if (!parseResult || (parseResult.tables.length === 0 && parseResult.errors.length > 0)) {
        return false;
      }
      // 파싱 오류가 있으면 반영하지 않는다(사용자 결정): 부분 결과는 오류 줄의 항목을 지운다.
      if (hasBlockingParseErrors || hasParseErrors(parseResult)) {
        if (source === 'manual') {
          toast.error(t('erd.codeEditor.parseErrorApply'));
        }
        return false;
      }
      const beforeState = diagramErdApplyRuntime.captureBeforeState();
      const beforeNodes = beforeState.nodes;
      const beforeEdges = beforeState.edges;
      const beforeGroups = beforeState.groups;
      const beforeLayoutNodes = beforeState.layoutNodes;
      const estimatedNodeCount = Math.max(beforeNodes.length, parseResult.tables.length);

      if (hasBlockingStructureLocks) {
        if (source === 'manual') {
          toast.info(t('erd.edge.structureBlockedApply'));
        }
        return false;
      }

      if (!isDictionaryComplete) {
        if (source === 'manual') {
          toast.info(t('erd.codeEditor.dictionaryIncompleteApply'));
        }
        return false;
      }

      const {
        approved: applicableResult,
        violation,
        lostState,
        gainedUnlinks,
      } = planParsedSchemaWrite(
        parseResult,
        beforeNodes,
        dictionaryProjection.projectTable,
        baselineRef.current,
        restoredOriginRef.current,
      );
      if (violation || !applicableResult) {
        if (source === 'manual' && violation) {
          const { table, column } = violation;
          if (violation.reason === 'duplicate-name') {
            toast.error(
              column
                ? t('erd.codeEditor.duplicatePhysicalNameApply', { table, column })
                : t('erd.codeEditor.duplicateTablePhysicalNameApply', { table }),
            );
          } else if (violation.reason === 'linked-item-missing') {
            toast.error(
              t('erd.codeEditor.dictionaryLinkedMissingApply', {
                target: column ? `${table}.${column}` : table,
              }),
            );
          } else if (column) {
            toast.error(t('erd.codeEditor.dictionaryFieldLockedApply', { table, column }));
          } else {
            toast.error(t('erd.codeEditor.dictionaryTableLockedApply', { table }));
          }
        }
        return false;
      }

      // 사전 참조·해제 표식을 지우는 변경은 자동 반영하지 않는다: 수동 적용의 확인 대화상자가 사라질 개수를
      // 보여 준 뒤에만 쓴다(자동 반영이 먼저 지우면 확인 개수가 0으로 보인다 — QA O1, I2).
      if (source === 'auto' && lostState.references + lostState.unlinkMarkers > 0) {
        return false;
      }
      // 기존 연결 항목을 새로 해제하는 변경도 자동 반영하지 않는다: 확인 대화상자가 해제될 항목과 타입 변화를
      // 보여 준 뒤 수동 적용으로만 쓴다(O1과 같은 경로).
      if (source === 'auto' && gainedUnlinks.count > 0) {
        return false;
      }

      if (source === 'manual' && beforeManualApply && !beforeManualApply()) {
        return false;
      }

      if (source === 'auto') {
        const blockReason = getAutoApplyBlockReason(syncPolicy, estimatedNodeCount);
        if (blockReason) {
          return false;
        }
      }

      const totalStart = performance.now();
      const replaceFromDdlThroughSession = (result: DictionaryWriteApproved<DdlParseResult>) =>
        diagramErdApplyActions.replaceFromDdl(result) === 'applied';
      const updateGroupTablesThroughSession = (
        groupId: string,
        toAdd: string[],
        toRemove: string[],
      ) => {
        return diagramErdApplyActions.updateGroupTables(groupId, toAdd, toRemove) === 'applied';
      };
      const applyDiffPlanThroughSession = (plan: DictionaryWriteApproved<DiffPlan>) =>
        diagramErdApplyActions.applyDiffPlan(plan);

      // 승인 결과가 현재 문서와 같으면(무편집 재적용, 사전 변경만 있음) 쓰지 않는다 — 전체 교체 경로에서도
      // 테이블 ID·그룹이 그대로다(I1).
      let unchanged = false;
      try {
        unchanged =
          buildApprovedDiffPlan(applicableResult, beforeNodes, beforeEdges).summary
            .totalOperations === 0 &&
          // 순서는 사용자가 기준선 대비 바꿨을 때만 변경이다(생성기 출력 순서와 저장 순서의 차이는 아님).
          (isReorderedFromBaseline(parseResult, baselineRef.current) === false ||
            hasSameOrder(applicableResult, beforeNodes));
      } catch {
        unchanged = false;
      }
      if (unchanged) {
        setBaseline(
          annotateAppliedBaseline(
            parseResult,
            applicableResult,
            diagramErdApplyRuntime.getCurrentNodes(),
          ),
        );
        // 적용이 성공하면 편집기 원문이 문서와 맞춰졌다: 복원 세션도 끝난다(이후 편집은 사용자 편집이다).
        restoredOriginRef.current = null;
        if (source === 'manual') {
          onManualSchemaApplied?.(parseResult);
          onManualApplySuccess?.();
          toast.success(t('erd.codeEditor.success', { count: parseResult.tables.length }));
        }
        return true;
      }

      try {
        const replaceStart = performance.now();
        const diffPhase = executeDiffPhase({
          diffApplyEnabled: diffApplyRollout.enabled,
          source,
          beforeNodes,
          beforeEdges,
          beforeGroups,
          parseResult: applicableResult,
          replaceFromDdl: replaceFromDdlThroughSession,
          applyDiffPlan: applyDiffPlanThroughSession,
          updateGroupTables: updateGroupTablesThroughSession,
          getCurrentNodes: diagramErdApplyRuntime.getCurrentNodes,
          onFallback: (droppedCount, error) => {
            if (source === 'manual') {
              toast.info(t('erd.codeEditor.diffFallbackApplied', { dropped: droppedCount }));
            }
            console.warn('[erd-sync-metrics] diff-apply-fallback', error);
          },
        });
        const replaceDurationMs = performance.now() - replaceStart;
        // 적용한 원문이 새 기준선이다(편집기 텍스트 = 문서).
        setBaseline(
          annotateAppliedBaseline(
            parseResult,
            applicableResult,
            diagramErdApplyRuntime.getCurrentNodes(),
          ),
        );
        // 적용이 성공하면 편집기 원문이 문서와 맞춰졌다: 복원 세션도 끝난다(이후 편집은 사용자 편집이다).
        restoredOriginRef.current = null;
        if (source === 'manual') {
          onManualSchemaApplied?.(parseResult);
        }

        const layoutPhase = await executeLayoutPhase({
          source,
          beforeNodes: beforeLayoutNodes,
          estimatedNodeCount,
          syncPolicy,
          applyPath: diffPhase.applyPath,
          diffAppliedOperations: diffPhase.diffAppliedOperations,
          applyLayout: diagramErdApplyRuntime.applyLayout,
          getCurrentState: diagramErdApplyRuntime.getCurrentState,
        });

        const totalDurationMs = performance.now() - totalStart;
        logApplyMetrics({
          source,
          diffPhase,
          layoutPhase,
          syncPolicy,
          diffApplyRollout,
          replaceDurationMs,
          totalDurationMs,
        });

        if (diffPhase.groupRestoreRejected) {
          toast.warning(
            t('erd.codeEditor.partialGroupApply', {
              defaultValue:
                '스키마는 적용했지만 그룹 복원을 완료하지 못했습니다. 연결 상태를 확인한 뒤 그룹을 다시 지정해 주세요.',
            }),
            { id: 'diagram-schema-partial-apply' },
          );
        } else if (layoutPhase.layoutRejected) {
          toast.warning(
            t('erd.codeEditor.partialApply', {
              defaultValue:
                '스키마는 적용했지만 자동정렬을 적용하지 못했습니다. 연결 상태를 확인한 뒤 자동정렬을 다시 실행해 주세요.',
            }),
            { id: 'diagram-schema-partial-apply' },
          );
        }
        if (source === 'manual') {
          onManualApplySuccess?.();
          if (!layoutPhase.layoutRejected && !diffPhase.groupRestoreRejected) {
            toast.success(t('erd.codeEditor.success', { count: parseResult.tables.length }));
          }
        }
        return true;
      } catch (err) {
        if (err instanceof DiagramApplyRejectedError) return false;
        console.error('[erd-sync-metrics] apply-failed', err);
        if (source === 'manual') {
          toast.error(t('erd.codeEditor.failed'));
        }
        return false;
      }
    },
    [
      diagramErdApplyActions,
      diagramErdApplyRuntime,
      diffApplyRollout,
      parseResult,
      syncPolicy,
      hasBlockingStructureLocks,
      hasBlockingParseErrors,
      isDictionaryComplete,
      dictionaryProjection,
      beforeManualApply,
      onManualApplySuccess,
      onManualSchemaApplied,
      setBaseline,
      t,
    ],
  );

  /**
   * 파싱 결과를 수동으로 ERD에 즉시 반영한다.
   *
   * replaceFromDdl + 정책 기반 ERD/ELK 레이아웃 분기를 수행하고 성공 토스트를 표시한다.
   */
  const executeApply = useCallback(() => {
    if (!parseResult) {
      return;
    }
    beforeExecuteManualApply?.();
    // 포맷 후 원문을 다시 파싱한 결과로 적용한다(포맷 전 파싱 결과로 진행하지 않는다).
    void runApply('manual', resolveParseResultForApply?.() ?? null);
    setConfirmOpen(false);
  }, [beforeExecuteManualApply, parseResult, resolveParseResultForApply, runApply]);

  /**
   * 파싱 결과를 코드 자동 동기화 경로에서 ERD에 반영한다.
   *
   * @returns 반영 성공 여부 (차단 시 false)
   */
  const applyParsedToErd = useCallback(async () => {
    if (!parseResult || (parseResult.tables.length === 0 && parseResult.errors.length > 0)) {
      return false;
    }
    if (hasBlockingStructureLocks) {
      return false;
    }

    const estimatedNodeCount = Math.max(
      diagramErdApplyRuntime.currentNodes.length,
      parseResult.tables.length,
    );
    const blockReason = getAutoApplyBlockReason(syncPolicy, estimatedNodeCount);
    if (blockReason) {
      return false;
    }

    return runApply('auto');
  }, [
    diagramErdApplyRuntime.currentNodes.length,
    hasBlockingStructureLocks,
    parseResult,
    runApply,
    syncPolicy,
  ]);

  /**
   * Apply 버튼 클릭 핸들러.
   *
   * 기존 테이블이 있으면 확인 다이얼로그를 표시하고, 없으면 즉시 적용한다.
   */
  const handleApply = useCallback(() => {
    if (!parseResult || (parseResult.tables.length === 0 && parseResult.errors.length > 0)) {
      return;
    }
    if (projectedNodeCount >= LARGE_DIAGRAM_WARNING_THRESHOLD) {
      toast.info(
        t('erd.codeEditor.largeDiagramWarning', {
          count: projectedNodeCount,
          threshold: syncPolicy.largeDiagramThreshold,
        }),
      );
    }
    if (shouldOpenApplyConfirm(diagramErdApplyRuntime.currentNodes.length, isLargeDiagram)) {
      setConfirmOpen(true);
    } else {
      executeApply();
    }
  }, [
    diagramErdApplyRuntime.currentNodes.length,
    executeApply,
    isLargeDiagram,
    parseResult,
    projectedNodeCount,
    syncPolicy,
    t,
  ]);

  return {
    handleApply,
    executeApply,
    applyParsedToErd,
    confirmOpen,
    setConfirmOpen,
    confirmDescription,
    canApply,
    markDocumentSyncedText,
    readBaseline,
    markRestoredText,
  };
}
