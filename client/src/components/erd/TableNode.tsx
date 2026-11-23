import { memo, useEffect, useMemo, useRef } from 'react';
import { useUpdateNodeInternals, type NodeProps } from '@xyflow/react';
import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TableNode as TableNodeType } from '@/types/erd';
import useCanvasStore from '@/stores/erd/useCanvasStore';
import { useErdDictionary } from './ErdDictionaryContext';
import { useErdPermission } from './ErdPermissionContext';
import { useErdFkMode } from './ErdFkModeContext';
import { useRemoteEditLock } from './RemoteEditLocksContext';
import type { WarningValidationStatus } from '@/hooks/useColumnValidation';
import { cn } from '@/lib/utils';
import { TABLE_COLORS, normalizeTableHeaderColor } from '@/lib/table-colors';
import { useErdCardVariant } from '@/hooks/useErdCardVariant';
import QuickTermDialog from './QuickTermDialog';
import TableNodeHeader from './TableNodeHeader';
import { useDiagramCodeNavigation } from './DiagramCodeNavigationContext';
import { getColumnHandlePlacements } from './columnHandleLayout';
import { useConnectedColumnDirections, useConnectedColumnIds } from './ConnectedColumnIdsContext';
import { useCompactTableRenderingMode } from './CompactTableRenderingContext';
import { useTableColumnRenderModel } from './useTableColumnRenderModel';
import { useTableNodeInteractions } from './useTableNodeInteractions';
import { TableNodeEditableRows, TableNodeStaticRows } from './TableNodeRows';
import { useCompactTableRowExpansion } from './useCompactTableRowExpansion';
import { getTableNodeHandleRenderSignature } from './tableNodeHandleSignature';
import {
  projectTableData,
  projectTableDataPending,
  type DictionaryProjectionSource,
} from '@/lib/dictionary-projection';
import {
  probeAggregateEnd,
  probeAggregateStart,
  probeCounter,
  probeMark,
  probeMarkInternalsQueueStart,
  probeSetInternalsPending,
} from '@/lib/erd-performance-probe';

const TABLE_NODE_INTERNALS_BATCH_SIZE = 6;

const pendingNodeInternalsUpdates = new Map<string, (id: string) => void>();
let nodeInternalsFlushHandle: number | null = null;

function flushPendingNodeInternalsUpdates() {
  const flushStartedAt = probeAggregateStart();
  nodeInternalsFlushHandle = null;

  const queued = Array.from(pendingNodeInternalsUpdates.entries()).slice(
    0,
    TABLE_NODE_INTERNALS_BATCH_SIZE,
  );

  for (const [nodeId, updateInternals] of queued) {
    pendingNodeInternalsUpdates.delete(nodeId);
    updateInternals(nodeId);
  }

  probeMark('node-internals-flush', {
    batchSize: queued.length,
    pendingAfter: pendingNodeInternalsUpdates.size,
  });
  probeSetInternalsPending(pendingNodeInternalsUpdates.size);
  probeAggregateEnd('node-internals-flush', flushStartedAt);

  if (pendingNodeInternalsUpdates.size > 0) {
    nodeInternalsFlushHandle = window.requestAnimationFrame(flushPendingNodeInternalsUpdates);
  }
}

function scheduleNodeInternalsUpdate(nodeId: string, updateInternals: (id: string) => void) {
  const wasEmpty = pendingNodeInternalsUpdates.size === 0;
  pendingNodeInternalsUpdates.set(nodeId, updateInternals);
  probeCounter('node-internals-queued');
  probeSetInternalsPending(pendingNodeInternalsUpdates.size);
  if (wasEmpty) probeMarkInternalsQueueStart(pendingNodeInternalsUpdates.size);

  if (nodeInternalsFlushHandle == null) {
    nodeInternalsFlushHandle = window.requestAnimationFrame(flushPendingNodeInternalsUpdates);
  }
}

function cancelScheduledNodeInternalsUpdate(nodeId: string) {
  pendingNodeInternalsUpdates.delete(nodeId);
  probeSetInternalsPending(pendingNodeInternalsUpdates.size);

  if (pendingNodeInternalsUpdates.size === 0 && nodeInternalsFlushHandle != null) {
    window.cancelAnimationFrame(nodeInternalsFlushHandle);
    nodeInternalsFlushHandle = null;
  }
}

/**
 * ERD 테이블 커스텀 노드 컴포넌트.
 *
 * 테이블 헤더(논리명 + 물리명)와 컬럼 목록을 렌더링한다.
 * 헤더는 논리명이 있으면 2줄(논리명 + 물리명), 없으면 1줄(물리명만) 레이아웃.
 * 각 컬럼에 PK/FK 뱃지와 좌우 Handle(source/target)을 배치하여
 * 컬럼 레벨의 관계 연결을 지원한다.
 * @dnd-kit으로 컬럼 드래그 앤 드롭 순서 변경을 지원한다.
 *
 * @param props.id   React Flow 노드 ID
 * @param props.data 테이블 데이터 (label, columns, logicalTableName, headerColor)
 * @param props.selected 선택 상태
 */
function TableNode({ id, data, selected = false }: NodeProps<TableNodeType>) {
  const { t } = useTranslation();
  /** 문서 저장값 (편집 상호작용은 이 값을 기준으로 쓴다) */
  const { label, columns: storedColumns, logicalTableName, headerColor, handleLayout } = data;
  const updateNodeInternals = useUpdateNodeInternals();
  const isHighlighted = useCanvasStore((s) => s.highlightedNodeIds.includes(id));
  /** `ie` 변형이면 헤더 색을 따르는 1px 직각 외곽선 카드로 그린다 */
  const isIe = useErdCardVariant() === 'ie';

  useEffect(() => {
    probeCounter('table-node-mount');
    return () => probeCounter('table-node-unmount');
  }, []);

  const {
    findTermById,
    findRetiredTermById,
    findDomainById,
    resolveLogicalName,
    isDictionaryReady,
  } = useErdDictionary();
  /** 읽기 시점 투영 입력 (사전 스냅샷이 바뀔 때만 새로 만든다) */
  const projectionSource = useMemo<DictionaryProjectionSource>(
    () => ({ findTermById, findRetiredTermById, findDomainById, resolveLogicalName }),
    [findTermById, findRetiredTermById, findDomainById, resolveLogicalName],
  );
  /** 화면용 투영 (저장값 + 사전 스냅샷, 첫 스냅샷 전에는 저장값 + 명시 참조 잠금). 문서에 쓰지 않는다. */
  const view = useMemo(
    () =>
      isDictionaryReady ? projectTableData(data, projectionSource) : projectTableDataPending(data),
    [data, isDictionaryReady, projectionSource],
  );
  const columns = view.columns;
  const { canNavigateToCode, navigateToCode } = useDiagramCodeNavigation();
  const { canEdit: permissionCanEdit } = useErdPermission();
  const lockInfo = useRemoteEditLock(id);
  const canEdit = permissionCanEdit && !lockInfo;
  /** 이 노드가 현재 편집 모드인지 여부 (파생 boolean으로 전환 시 최대 2개 노드만 리렌더링) */
  const isEditingState = useCanvasStore((s) => s.activeEditNodeId === id);
  /** 편집 권한이 있고, 이 노드가 편집 모드로 활성화된 상태 */
  const isEditing = canEdit && isEditingState;
  const fkMode = useErdFkMode();
  const resolvedHandleLayout = handleLayout ?? 'split';
  const targetHandlePlacements = useMemo(
    () => getColumnHandlePlacements(resolvedHandleLayout, 'target'),
    [resolvedHandleLayout],
  );
  const sourceHandlePlacements = useMemo(
    () => getColumnHandlePlacements(resolvedHandleLayout, 'source'),
    [resolvedHandleLayout],
  );

  /** 관계선이 연결된 컬럼 ID 셋 */
  const connectedColumnIds = useConnectedColumnIds(id);
  const connectedColumnDirections = useConnectedColumnDirections(id);
  const compactTableRenderingMode = useCompactTableRenderingMode();

  /** 해당 컬럼이 엣지에 연결되어 있는지 확인한다. */
  const isConnected = (colId: string) => connectedColumnIds.has(colId);
  const getConnectedDirections = (colId: string) =>
    connectedColumnDirections.get(colId) ?? { source: false, target: false };
  const {
    compactMode: staticRowCompactMode,
    canExpandHiddenColumns,
    expandHiddenColumns,
  } = useCompactTableRowExpansion(compactTableRenderingMode, {
    selected,
    isEditing,
    fkMode,
  });
  const {
    renderMetaById: columnRenderMetaById,
    duplicateLogicalNameColumnCount,
    validationWarningTextByStatus,
    visibleColumns: visibleStaticColumns,
    hiddenUnconnectedColumnCount,
  } = useTableColumnRenderModel({
    columns,
    t,
    resolveLogicalName,
    findTermById,
    findDomainById,
  });
  const handleRenderSignature = getTableNodeHandleRenderSignature({
    nodeId: id,
    mode: isEditing ? 'editable' : 'static',
    fkMode,
    handleLayout: resolvedHandleLayout,
    rows: (isEditing ? columns : visibleStaticColumns).map((column) => {
      const directions = getConnectedDirections(column.id);
      return {
        columnId: column.id,
        connected: connectedColumnIds.has(column.id),
        sourceConnected: directions.source,
        targetConnected: directions.target,
      };
    }),
  });
  const previousHandleRenderSignatureRef = useRef(handleRenderSignature);
  const {
    sensors,
    quickTermTarget,
    domainPopoverColId,
    tableQuickTermLogicalName,
    setDomainPopoverColId,
    setTableQuickTermLogicalName,
    setQuickTermTarget,
    applyColumnUpdates,
    handleAddColumn,
    handleDeleteColumn,
    handleRename,
    handleTableLogicalNameChange,
    handleTableSelectTerm,
    handleTableSelectDerived,
    handleDragEnd,
    handleLogicalNameChange,
    handleSelectTerm,
    handleDomainChange,
    handleDerivedSelect,
    handleQuickTermApply,
    handleTableQuickTermApply,
    handleNavigateToCode,
    handleHeaderColorChange,
    handleHeaderHandleLayoutChange,
    handleUnlinkColumn,
    handleUnlinkTable,
    tableLock,
  } = useTableNodeInteractions({
    nodeId: id,
    label,
    logicalTableName,
    columns: storedColumns,
    view,
    dictionaryReady: isDictionaryReady,
    resolveLogicalName,
    findDomainById,
    canNavigateToCode,
    navigateToCode,
  });

  useEffect(() => {
    const handlesChanged = previousHandleRenderSignatureRef.current !== handleRenderSignature;
    previousHandleRenderSignatureRef.current = handleRenderSignature;
    if (!handlesChanged) return;

    scheduleNodeInternalsUpdate(id, updateNodeInternals);
    return () => {
      cancelScheduledNodeInternalsUpdate(id);
    };
  }, [handleRenderSignature, id, updateNodeInternals]);

  return (
    <div
      data-table-node-kind="persisted"
      data-table-name={view.label}
      data-table-logical-name={view.logicalTableName ?? ''}
      className={cn(
        'w-max min-w-[420px] shadow-operational',
        isIe ? 'rounded-sm border bg-card' : 'surface-data rounded',
        isHighlighted && 'ring-2 ring-primary shadow-editorial',
      )}
      style={
        isIe
          ? { borderColor: `hsl(${TABLE_COLORS[normalizeTableHeaderColor(headerColor)].bg})` }
          : undefined
      }
    >
      {/* Table header */}
      <TableNodeHeader
        label={view.label}
        logicalTableName={view.logicalTableName}
        tableTermId={view.tableTermId}
        headerColor={headerColor}
        handleLayout={handleLayout}
        isEditing={isEditing}
        duplicateLogicalNameColumnCount={duplicateLogicalNameColumnCount}
        lockInfo={lockInfo}
        linkLocked={tableLock.label}
        onUnlink={handleUnlinkTable}
        onLogicalNameChange={handleTableLogicalNameChange}
        onSelectTerm={handleTableSelectTerm}
        onSelectDerived={handleTableSelectDerived}
        onRegisterNew={setTableQuickTermLogicalName}
        onNavigateToCode={canNavigateToCode ? handleNavigateToCode : undefined}
        onRename={handleRename}
        onColorChange={handleHeaderColorChange}
        onHandleLayoutChange={handleHeaderHandleLayoutChange}
      />

      {/* Columns — 편집 모드: DnD 래핑, 정적 모드: StaticColumnRow */}
      {isEditing ? (
        <TableNodeEditableRows
          nodeId={id}
          columns={columns}
          canEdit={canEdit}
          fkMode={fkMode}
          resolvedHandleLayout={resolvedHandleLayout}
          renderMetaById={columnRenderMetaById}
          domainPopoverColId={domainPopoverColId}
          sensors={sensors}
          isConnected={isConnected}
          t={t}
          onDragEnd={handleDragEnd}
          onDomainPopoverOpenChange={(open, colId) => setDomainPopoverColId(open ? colId : null)}
          onUpdateColumn={applyColumnUpdates}
          onDeleteColumn={handleDeleteColumn}
          onLogicalNameChange={handleLogicalNameChange}
          onSelectTerm={handleSelectTerm}
          onSelectDerived={handleDerivedSelect}
          onRegisterNew={(colId, logicalName) =>
            setQuickTermTarget({
              nodeId: id,
              colId,
              logicalName,
            })
          }
          onDomainChange={handleDomainChange}
          onUnlinkColumn={handleUnlinkColumn}
          dictionaryReady={isDictionaryReady}
          variant={isIe ? 'ie' : 'classic'}
        />
      ) : (
        <TableNodeStaticRows
          nodeId={id}
          visibleColumns={visibleStaticColumns}
          hiddenUnconnectedColumnCount={hiddenUnconnectedColumnCount}
          compactMode={staticRowCompactMode}
          fkMode={fkMode}
          targetHandlePlacements={targetHandlePlacements}
          sourceHandlePlacements={sourceHandlePlacements}
          renderMetaById={columnRenderMetaById}
          validationWarningTextByStatus={
            validationWarningTextByStatus as Record<WarningValidationStatus, string>
          }
          getConnectedDirections={getConnectedDirections}
          onExpandHiddenColumns={
            canExpandHiddenColumns && hiddenUnconnectedColumnCount > 0
              ? expandHiddenColumns
              : undefined
          }
          variant={isIe ? 'ie' : 'classic'}
          t={t}
        />
      )}

      {/* Add column button */}
      {isEditing && (
        <div className="border-t border-border">
          <button
            className="nodrag flex w-full items-center justify-center gap-1 px-3 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            onClick={handleAddColumn}
          >
            <Plus className="h-3 w-3" />
            {t('erd.tableNode.addColumn')}
          </button>
        </div>
      )}
      {quickTermTarget && (
        <QuickTermDialog
          open
          onOpenChange={(open) => {
            if (!open) setQuickTermTarget(null);
          }}
          initialLogicalName={quickTermTarget.logicalName}
          onApply={handleQuickTermApply}
        />
      )}
      {tableQuickTermLogicalName && (
        <QuickTermDialog
          open
          onOpenChange={(open) => {
            if (!open) setTableQuickTermLogicalName(null);
          }}
          initialLogicalName={tableQuickTermLogicalName}
          onApply={handleTableQuickTermApply}
        />
      )}
    </div>
  );
}

export default memo(TableNode);
