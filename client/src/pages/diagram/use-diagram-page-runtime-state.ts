import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { toast } from 'sonner';
import type { PreviewSyncStatus } from '@/collaboration/core/collaboration-preview-sync-status';
import type {
  CodeEditorTableFocusRequest,
  CodeEditorTableRevealRequest,
} from '@/lib/code-editor-table-navigation';
import type { DiagramPreviewPositionRecord } from '@/lib/diagram-code-draft';
import type { DslPreviewCanvasState } from '@/lib/dsl-preview-graph';
import {
  buildPreviewEdgePresentationEntries,
  buildPreviewGraphFromDslParsedSchema,
  buildPreviewLayoutSourceEntries,
} from '@/lib/dsl-preview-graph';
import type { DiagramWorkMode } from '@/lib/diagram-work-mode';
import {
  hasSharedSchemaDraftContent,
  type SharedSchemaDraftSnapshot,
} from '@/lib/shared-schema-draft';
import { resolveDiagramWorkModeRuntimeState } from '@/lib/diagram-work-mode';
import type { DiagramWorkModeCapabilities } from '@/lib/diagram-work-mode';
import { buildPreviewDraftOverlayGraph } from '@/lib/preview-draft-merge';
import { buildParseResultFromSharedSchemaDraft } from '@/lib/shared-schema-draft';
import {
  importBaselineIdentity,
  planParsedSchemaWrite,
  type ProjectTableFn,
} from '@/collaboration/plugins/erd/erd-dictionary-writer';
import type { ERDEdge, TableNode } from '@/types/erd';
import type { DdlParseResult } from '@/lib/ddl-parser';

/**
 * persisted 캔버스에서 shared draft overlay를 허용할 최대 테이블 수.
 *
 * 큰 다이어그램에서 overlay를 전체 렌더하면 persisted 노드와 draft overlay 노드가
 * 거의 두 배로 겹쳐져 React Flow startup과 상호작용이 급격히 느려진다.
 */
const MAX_VISIBLE_SHARED_DRAFT_OVERLAY_TABLES = 80;

/**
 * persisted 캔버스에서 shared draft overlay를 허용할 최대 컬럼 수.
 *
 * split handle 레이아웃 기준 컬럼 수가 많을수록 handle/measurement 비용이 급격히 커진다.
 */
const MAX_VISIBLE_SHARED_DRAFT_OVERLAY_COLUMNS = 1000;

type GroupSummary = {
  id: string;
  label: string;
  tableIds: string[];
};

type DiagramSummary = {
  name: string;
  content?: string | null;
  hasYdocSnapshot?: boolean;
  dictionarySetId?: number | null;
  dictionarySetName?: string | null;
};

type UseDiagramPageRuntimeStateParams = {
  beforeViewGroup?: () => void;
  canEdit: boolean;
  documentCommandReady: boolean;
  collaborationSetupErrorKind: string | null;
  /** 사용자에게 보이는 연결 문제 (강등 등 — 헤더 문구를 잠금 상태와 맞춘다) */
  connectionIssue?: string | null;
  /** 공유 초안 오버레이 표시용 투영 (읽기 전용: 저장 참조·해제 표식 승계 후 투영, 쓰기 없음) */
  draftProjectTable?: ProjectTableFn | null;
  /**
   * 공유 초안 오버레이의 편집 기준선을 현재 문서로 만든다 (적용 경로와 같은 생성기·문서 항목 표시).
   * 없으면 기준선을 모르는 보수 판정을 한다.
   */
  draftBaseline?: ((nodes: TableNode[], edges: ERDEdge[]) => DdlParseResult | null) | null;
  diagram: DiagramSummary | undefined;
  diagramId: string | undefined;
  groups: GroupSummary[];
  isLoading: boolean;
  isPreviewMode: boolean;
  leftPanel: 'sidebar' | 'code';
  persistedEdges: ERDEdge[];
  persistedNodes: TableNode[];
  previewSyncStatus: PreviewSyncStatus;
  projectId: string | undefined;
  setLeftPanel: (panel: 'sidebar' | 'code') => void;
  sharedSchemaDraft: SharedSchemaDraftSnapshot | null;
  storeHasRenderableGraph: boolean;
  toggleCodeEditorPanel?: () => void;
  t: TFunction;
  workModeCapabilities: DiagramWorkModeCapabilities;
  workMode: DiagramWorkMode;
  writePreviewPositionOverrides: (positions: DiagramPreviewPositionRecord) => void;
};

type UseDiagramPageRuntimeStateResult = {
  activeGroupId: string | null;
  activeGroup: GroupSummary | null;
  activeGroupTableIds: Set<string> | null;
  canOpenDictionaryContext: boolean;
  captureCodeEditorPreviewState: boolean;
  codeDraftPersistEnabled: boolean;
  delayCodeDraftHydration: boolean;
  diagramName: string;
  dictionaryContextName?: string;
  dictionaryContextSetId: string;
  dslPreviewPositionOverrides: DiagramPreviewPositionRecord;
  dslPreviewState: DslPreviewCanvasState | null;
  handleBackToAll: () => void;
  handleDslPreviewStateChange: (nextState: DslPreviewCanvasState | null) => void;
  handleNavigateToCodeFromDiagram: (request: CodeEditorTableRevealRequest) => void;
  handleNavigateToTableFromEditor: (request: CodeEditorTableFocusRequest) => void;
  handleSharedSchemaDraftPositionsChange: (nextPositions: DiagramPreviewPositionRecord) => void;
  handleLocalSchemaDraftPositionsChange: (nextPositions: DiagramPreviewPositionRecord) => void;
  handleToggleCodeEditor: (() => void) | undefined;
  handleViewGroup: (groupId: string) => void;
  previewReadOnlyMessage: string | undefined;
  sharedDraftOverlayGraph: ReturnType<typeof buildPreviewDraftOverlayGraph> | null;
  sharedDraftOverlaySuppressed: boolean;
  showOverlay: boolean;
  showPreviewCanvas: boolean;
  tableCodeRevealRequest: CodeEditorTableRevealRequest | null;
  tableFocusRequest: CodeEditorTableFocusRequest | null;
  workModeRuntimeState: ReturnType<typeof resolveDiagramWorkModeRuntimeState>;
};

export function useDiagramPageRuntimeState({
  beforeViewGroup,
  canEdit,
  documentCommandReady,
  collaborationSetupErrorKind,
  connectionIssue = null,
  draftProjectTable = null,
  draftBaseline = null,
  diagram,
  diagramId,
  groups,
  isLoading,
  isPreviewMode,
  leftPanel,
  persistedEdges,
  persistedNodes,
  previewSyncStatus,
  projectId,
  setLeftPanel,
  sharedSchemaDraft,
  storeHasRenderableGraph,
  toggleCodeEditorPanel,
  t,
  workModeCapabilities,
  workMode,
  writePreviewPositionOverrides,
}: UseDiagramPageRuntimeStateParams): UseDiagramPageRuntimeStateResult {
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const [initialLoadComplete, setInitialLoadComplete] = useState(false);
  const [dslPreviewState, setDslPreviewState] = useState<DslPreviewCanvasState | null>(null);
  const [dslPreviewPositionOverrides, setDslPreviewPositionOverrides] =
    useState<DiagramPreviewPositionRecord>({});
  const [tableFocusRequest, setTableFocusRequest] = useState<CodeEditorTableFocusRequest | null>(
    null,
  );
  const [tableCodeRevealRequest, setTableCodeRevealRequest] =
    useState<CodeEditorTableRevealRequest | null>(null);
  const latchKey = `${projectId}:${diagramId}`;
  const prevLatchKeyRef = useRef(latchKey);
  const prevPreviewSyncStatusRef = useRef<PreviewSyncStatus>('inactive');
  const skipLatchEvalRef = useRef(false);

  const activeGroup = activeGroupId
    ? (groups.find((group) => group.id === activeGroupId) ?? null)
    : null;

  const activeGroupTableIds = useMemo(
    () => (activeGroup ? new Set(activeGroup.tableIds) : null),
    [activeGroup],
  );
  const dictionaryContextSetId = diagram?.dictionarySetId ? String(diagram.dictionarySetId) : '';
  const dictionaryContextName = diagram?.dictionarySetName ?? undefined;

  const diagramHasContent = !!diagram?.content;
  const isPersistedEmptyDiagram = !diagramHasContent;
  const showOverlay = !isPersistedEmptyDiagram && !storeHasRenderableGraph && !initialLoadComplete;
  const diagramName = diagram?.name ?? '';
  const codeDraftPersistEnabled = workModeCapabilities.persistCodeDraft;
  const delayCodeDraftHydration =
    codeDraftPersistEnabled && !!diagram?.hasYdocSnapshot && isPreviewMode;
  const showPreviewCanvas = workModeCapabilities.canvasSource === 'preview';
  const captureCodeEditorPreviewState = showPreviewCanvas;
  const hasSharedDraftContent = hasSharedSchemaDraftContent(sharedSchemaDraft);
  const persistedColumnCount = useMemo(
    () => persistedNodes.reduce((sum, node) => sum + node.data.columns.length, 0),
    [persistedNodes],
  );
  const sharedDraftOverlaySuppressed =
    workModeCapabilities.canvasSource !== 'preview' &&
    !activeGroupId &&
    hasSharedDraftContent &&
    (persistedNodes.length > MAX_VISIBLE_SHARED_DRAFT_OVERLAY_TABLES ||
      persistedColumnCount > MAX_VISIBLE_SHARED_DRAFT_OVERLAY_COLUMNS);

  const sharedDraftOverlayGraph = useMemo(() => {
    if (workModeCapabilities.canvasSource === 'preview' || activeGroupId) {
      return null;
    }
    if (!sharedSchemaDraft) {
      return null;
    }
    if (sharedDraftOverlaySuppressed) {
      return null;
    }

    // 표시만 한다(쓰기 없음): 적용 규칙(R2)대로 저장 참조·해제 표식을 승계한 뒤 미리보기 노드가 투영한다.
    const draftParseResult = buildParseResultFromSharedSchemaDraft(sharedSchemaDraft);
    const displayedParseResult = draftProjectTable
      ? planParsedSchemaWrite(
          draftParseResult,
          persistedNodes,
          draftProjectTable,
          // 작성자 편집 기준선이 실려 있으면 그것을(작성자 적용과 같은 입력), 없으면 현재 문서로 만든다.
          sharedSchemaDraft.baseline
            ? importBaselineIdentity(sharedSchemaDraft.baseline)
            : (draftBaseline?.(persistedNodes, persistedEdges) ?? null),
        ).result
      : draftParseResult;
    const previewGraph = buildPreviewGraphFromDslParsedSchema(
      displayedParseResult,
      buildPreviewLayoutSourceEntries(persistedNodes),
      buildPreviewEdgePresentationEntries(persistedNodes, persistedEdges),
      sharedSchemaDraft.positions,
    );
    return buildPreviewDraftOverlayGraph(previewGraph, persistedNodes, persistedEdges);
  }, [
    draftProjectTable,
    draftBaseline,
    activeGroupId,
    persistedEdges,
    persistedNodes,
    sharedSchemaDraft,
    sharedDraftOverlaySuppressed,
    workModeCapabilities.canvasSource,
  ]);

  const workModeRuntimeState = useMemo(() => {
    const base = resolveDiagramWorkModeRuntimeState({
      mode: workMode,
      capabilities: workModeCapabilities,
      canEdit,
      isAuthoritativeBootstrapBlocked:
        collaborationSetupErrorKind === 'authoritative-bootstrap-required',
      isPersistedPreviewMode: isPreviewMode,
      hasActiveGroupView: !!activeGroupId,
    });
    // 권한이 있어도 문서 명령 준비(수화·연결)가 끝나기 전에는 편집 표면을 열지 않는다.
    // 안내 배너 판정에는 권한만 쓰므로 showPreviewSyncBanner는 그대로 둔다.
    if (documentCommandReady) {
      return base;
    }
    return {
      ...base,
      persistedEditingAllowed: false,
      headerCanEdit: false,
      effectiveCanvasCanEdit: false,
      effectiveCodeCanEdit: false,
      canPersistDiagramSave: false,
      canToggleCodeEditor: false,
      canEditDictionaryManagement: false,
    };
  }, [
    activeGroupId,
    canEdit,
    documentCommandReady,
    collaborationSetupErrorKind,
    isPreviewMode,
    workMode,
    workModeCapabilities,
  ]);

  const previewReadOnlyMessage =
    connectionIssue === 'server-protocol-unsupported'
      ? t('diagram.previewSync.headerLockedProtocol')
      : isPreviewMode || (canEdit && !documentCommandReady)
        ? t('diagram.previewSync.headerReadonly')
        : undefined;
  const canOpenDictionaryContext =
    !!dictionaryContextSetId && workModeRuntimeState.canOpenDictionaryManagement;

  const handleToggleCodeEditor = useMemo(() => {
    if (!workModeRuntimeState.canToggleCodeEditor || !toggleCodeEditorPanel) {
      return undefined;
    }
    return () => toggleCodeEditorPanel();
  }, [toggleCodeEditorPanel, workModeRuntimeState.canToggleCodeEditor]);

  const handleViewGroup = useCallback(
    (groupId: string) => {
      beforeViewGroup?.();
      setActiveGroupId(groupId);
      setLeftPanel('sidebar');
    },
    [beforeViewGroup, setActiveGroupId, setLeftPanel],
  );

  const handleBackToAll = useCallback(() => {
    setActiveGroupId(null);
  }, [setActiveGroupId]);

  const handleNavigateToTableFromEditor = useCallback(
    (request: CodeEditorTableFocusRequest) => {
      setActiveGroupId(null);
      setTableFocusRequest(request);
    },
    [setActiveGroupId, setTableFocusRequest],
  );

  const handleNavigateToCodeFromDiagram = useCallback(
    (request: CodeEditorTableRevealRequest) => {
      if (!workModeCapabilities.showCodePanel) {
        return;
      }
      if (workModeCapabilities.forcedLeftPanel == null) {
        setLeftPanel('code');
      }
      setTableCodeRevealRequest(request);
    },
    [
      setLeftPanel,
      setTableCodeRevealRequest,
      workModeCapabilities.forcedLeftPanel,
      workModeCapabilities.showCodePanel,
    ],
  );

  const handleSharedSchemaDraftPositionsChange = useCallback(
    (nextPositions: DiagramPreviewPositionRecord) => {
      setDslPreviewPositionOverrides(nextPositions);
      writePreviewPositionOverrides(nextPositions);
    },
    [setDslPreviewPositionOverrides, writePreviewPositionOverrides],
  );

  const handleDslPreviewStateChange = useCallback((nextState: DslPreviewCanvasState | null) => {
    setDslPreviewState(nextState);
  }, []);

  useEffect(() => {
    setDslPreviewPositionOverrides(sharedSchemaDraft?.positions ?? {});
  }, [setDslPreviewPositionOverrides, sharedSchemaDraft]);

  useEffect(() => {
    setDslPreviewPositionOverrides({});
    setTableFocusRequest(null);
    setTableCodeRevealRequest(null);
  }, [
    diagramId,
    projectId,
    setDslPreviewPositionOverrides,
    setTableCodeRevealRequest,
    setTableFocusRequest,
  ]);

  useEffect(() => {
    if (
      workModeCapabilities.forcedLeftPanel &&
      leftPanel !== workModeCapabilities.forcedLeftPanel
    ) {
      setLeftPanel(workModeCapabilities.forcedLeftPanel);
    }
  }, [leftPanel, setLeftPanel, workModeCapabilities.forcedLeftPanel]);

  useEffect(() => {
    if (workModeCapabilities.canvasSource !== 'preview') {
      setDslPreviewState(null);
    }
  }, [setDslPreviewState, workModeCapabilities.canvasSource]);

  useEffect(() => {
    if (prevLatchKeyRef.current !== latchKey) {
      prevPreviewSyncStatusRef.current = previewSyncStatus;
      return;
    }

    if (prevPreviewSyncStatusRef.current !== 'live' && previewSyncStatus === 'live' && canEdit) {
      toast.success(t('diagram.previewSync.toast.connected'));
    }

    prevPreviewSyncStatusRef.current = previewSyncStatus;
  }, [canEdit, latchKey, previewSyncStatus, t]);

  useEffect(() => {
    if (prevLatchKeyRef.current !== latchKey) {
      prevLatchKeyRef.current = latchKey;
      skipLatchEvalRef.current = true;
      setInitialLoadComplete(false);
      return;
    }

    if (skipLatchEvalRef.current) {
      skipLatchEvalRef.current = false;
      return;
    }

    if (isLoading || !diagram) {
      return;
    }

    if (storeHasRenderableGraph || isPersistedEmptyDiagram) {
      setInitialLoadComplete(true);
    }
  }, [
    diagram,
    isLoading,
    isPersistedEmptyDiagram,
    latchKey,
    setInitialLoadComplete,
    storeHasRenderableGraph,
  ]);

  useEffect(() => {
    if (activeGroupId && !groups.some((group) => group.id === activeGroupId)) {
      setActiveGroupId(null);
      toast.info(t('erd.group.toast.groupDeleted'));
    }
  }, [activeGroupId, groups, setActiveGroupId, t]);

  return {
    activeGroupId,
    activeGroup,
    activeGroupTableIds,
    canOpenDictionaryContext,
    captureCodeEditorPreviewState,
    codeDraftPersistEnabled,
    delayCodeDraftHydration,
    diagramName,
    dictionaryContextName,
    dictionaryContextSetId,
    dslPreviewPositionOverrides,
    dslPreviewState,
    handleBackToAll,
    handleDslPreviewStateChange,
    handleNavigateToCodeFromDiagram,
    handleNavigateToTableFromEditor,
    handleSharedSchemaDraftPositionsChange,
    handleLocalSchemaDraftPositionsChange: setDslPreviewPositionOverrides,
    handleToggleCodeEditor,
    handleViewGroup,
    previewReadOnlyMessage,
    sharedDraftOverlayGraph,
    sharedDraftOverlaySuppressed,
    showOverlay,
    showPreviewCanvas,
    tableCodeRevealRequest,
    tableFocusRequest,
    workModeRuntimeState,
  };
}
