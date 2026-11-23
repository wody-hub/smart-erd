import { CSS } from '@dnd-kit/utilities';
import type { DictionaryLinkBadgeKind } from './DictionaryLinkBadge';
import { DndContext, closestCenter, type DragEndEvent, type SensorDescriptor } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { GripVertical } from 'lucide-react';
import type { TFunction } from 'i18next';
import type { Column, ProjectedColumn, ReadableColumn, TableHandleLayout } from '@/types/erd';
import type { ColumnRenderMeta, WarningValidationStatus } from '@/hooks/useColumnValidation';
import type { LogicalNameResolution } from '@/lib/logical-name-resolution';
import type { TermSelectResult } from './ColumnAutocomplete';
import type { ColumnHandlePlacement } from './columnHandleLayout';
import type { CompactTableRenderingMode } from './CompactTableRenderingContext';
import type { ColumnConnectionDirections } from './ConnectedColumnIdsContext';
import StaticColumnRow from './StaticColumnRow';
import EditableColumnRow from './EditableColumnRow';
import type { ErdCardVariant } from '@/lib/theme';
import { getColumnHandleRenderState } from './tableNodeHandleSignature';
import { cn } from '@/lib/utils';

interface SortableColumnRowProps {
  col: ReadableColumn;
  canEdit: boolean;
  children: React.ReactNode;
  t: TFunction;
  /** `ie` 변형: PK 행을 강조한다 */
  emphasizePk?: boolean;
  /** `ie` 변형: PK 블록 바로 다음 행이면 구분선을 강조한다 */
  afterPkBlock?: boolean;
}

/**
 * 편집 모드 컬럼 행의 정렬(DnD) 래퍼. `divide-y` 구분선이 이 래퍼에 그려지므로
 * `ie` 변형의 PK 강조/블록 구분선도 여기서 적용한다.
 *
 * @param props SortableColumnRowProps
 * @returns 정렬 가능한 컬럼 행 래퍼
 */
function SortableColumnRow({
  col,
  canEdit,
  children,
  t,
  emphasizePk = false,
  afterPkBlock = false,
}: SortableColumnRowProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: col.id,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : undefined,
    zIndex: isDragging ? 10 : undefined,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        'relative',
        emphasizePk && col.pk && 'bg-surface-muted font-semibold',
        emphasizePk && afterPkBlock && '!border-foreground/40',
      )}
    >
      {canEdit && (
        <div
          className="nodrag absolute left-0 top-1/2 -translate-y-1/2 cursor-grab opacity-0 group-hover/col:opacity-100 hover:!opacity-100 transition-opacity z-10 pl-0.5"
          {...attributes}
          {...listeners}
        >
          <GripVertical className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
          <span className="sr-only">
            {t('erd.tableNode.aria.reorderColumn', { name: col.name })}
          </span>
        </div>
      )}
      {children}
    </div>
  );
}

interface TableNodeEditableRowsProps {
  nodeId: string;
  columns: ProjectedColumn[];
  canEdit: boolean;
  fkMode: boolean;
  resolvedHandleLayout: TableHandleLayout;
  renderMetaById: Map<string, ColumnRenderMeta>;
  domainPopoverColId: string | null;
  sensors: SensorDescriptor<object>[];
  isConnected: (colId: string) => boolean;
  t: TFunction;
  onDragEnd: (event: DragEndEvent) => void;
  onDomainPopoverOpenChange: (open: boolean, colId: string) => void;
  onUpdateColumn: (colId: string, updates: Partial<Column>) => void;
  onDeleteColumn: (colId: string) => void;
  onLogicalNameChange: (colId: string, value: string) => 'applied' | 'rejected' | void;
  onSelectTerm: (colId: string, result: TermSelectResult) => 'applied' | 'rejected' | void;
  onSelectDerived: (
    colId: string,
    resolution: LogicalNameResolution,
  ) => 'applied' | 'rejected' | void;
  onRegisterNew: (colId: string, logicalName: string) => void;
  onDomainChange: (colId: string, domainId: number | null, physicalType?: string) => void;
  /** 컬럼 용어 연결 해제 핸들러 */
  onUnlinkColumn: (colId: string) => 'applied' | 'rejected' | void;
  /** 사전 스냅샷이 쓰기용으로 확인됐는지 (확인 전에는 연결 해제·고정 버튼을 숨긴다) */
  dictionaryVerified: boolean;
  /** 컬럼 연결 고정 핸들러 */
  onPinColumn: (colId: string) => 'applied' | 'rejected' | void;
  /** ERD 카드 변형 (`ie`이면 PK 블록을 구분해 표시) */
  variant?: ErdCardVariant;
}

/**
 * 화면용 컬럼의 사전 연결 배지 종류를 고른다.
 *
 * @param column 화면 컬럼 (투영값이면 link를 가진다)
 * @returns 배지 종류 (없으면 undefined)
 */
function linkBadgeOf(column: ReadableColumn): DictionaryLinkBadgeKind | undefined {
  if (!('link' in column)) return undefined;
  if (column.link === 'retired') return 'retired';
  return column.link === 'inferred' ? 'inferred' : undefined;
}

export function TableNodeEditableRows({
  nodeId,
  columns,
  canEdit,
  fkMode,
  resolvedHandleLayout,
  renderMetaById,
  domainPopoverColId,
  sensors,
  isConnected,
  t,
  onDragEnd,
  onDomainPopoverOpenChange,
  onUpdateColumn,
  onDeleteColumn,
  onLogicalNameChange,
  onSelectTerm,
  onSelectDerived,
  onRegisterNew,
  onDomainChange,
  onUnlinkColumn,
  dictionaryVerified,
  onPinColumn,
  variant = 'classic',
}: TableNodeEditableRowsProps) {
  const emphasizePk = variant === 'ie';
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <SortableContext
        items={columns.map((column) => column.id)}
        strategy={verticalListSortingStrategy}
      >
        <div className="divide-y divide-border">
          {columns.map((column, index) => {
            const renderMeta = renderMetaById.get(column.id);
            if (!renderMeta) {
              return null;
            }

            return (
              <SortableColumnRow
                key={column.id}
                col={column}
                canEdit={canEdit}
                t={t}
                emphasizePk={emphasizePk}
                afterPkBlock={index > 0 && !column.pk && columns[index - 1].pk === true}
              >
                <EditableColumnRow
                  col={column}
                  nodeId={nodeId}
                  canEdit={canEdit}
                  fkMode={fkMode}
                  connected={isConnected(column.id)}
                  handleLayout={resolvedHandleLayout}
                  warning={renderMeta.warning}
                  hasDuplicateLogicalName={renderMeta.hasDuplicateLogicalName}
                  normalizedLogicalName={renderMeta.normalizedLogicalName}
                  domain={renderMeta.domain}
                  domainPopoverOpen={domainPopoverColId === column.id}
                  onDomainPopoverOpenChange={(open) => onDomainPopoverOpenChange(open, column.id)}
                  onUpdateColumn={onUpdateColumn}
                  onDeleteColumn={onDeleteColumn}
                  onLogicalNameChange={onLogicalNameChange}
                  onSelectTerm={onSelectTerm}
                  onSelectDerived={onSelectDerived}
                  onRegisterNew={onRegisterNew}
                  onDomainChange={onDomainChange}
                  onUnlink={onUnlinkColumn}
                  dictionaryVerified={dictionaryVerified}
                  onPin={onPinColumn}
                />
              </SortableColumnRow>
            );
          })}
        </div>
      </SortableContext>
    </DndContext>
  );
}

interface TableNodeStaticRowsProps {
  nodeId: string;
  visibleColumns: ReadableColumn[];
  hiddenUnconnectedColumnCount: number;
  compactMode: CompactTableRenderingMode;
  fkMode: boolean;
  targetHandlePlacements: ColumnHandlePlacement[];
  sourceHandlePlacements: ColumnHandlePlacement[];
  renderMetaById: Map<string, ColumnRenderMeta>;
  validationWarningTextByStatus: Record<WarningValidationStatus, string>;
  getConnectedDirections: (colId: string) => ColumnConnectionDirections;
  onExpandHiddenColumns?: () => void;
  /** ERD 카드 변형 (`ie`이면 PK 블록을 구분해 표시) */
  variant?: ErdCardVariant;
  t: TFunction;
}

export function TableNodeStaticRows({
  nodeId,
  visibleColumns,
  hiddenUnconnectedColumnCount,
  compactMode,
  fkMode,
  targetHandlePlacements,
  sourceHandlePlacements,
  renderMetaById,
  validationWarningTextByStatus,
  getConnectedDirections,
  onExpandHiddenColumns,
  variant = 'classic',
  t,
}: TableNodeStaticRowsProps) {
  const emphasizePk = variant === 'ie';
  return (
    <div className="divide-y divide-border">
      {visibleColumns.map((column, index) => {
        const renderMeta = renderMetaById.get(column.id);
        if (!renderMeta) {
          return null;
        }

        const directions = getConnectedDirections(column.id);
        const handleState = getColumnHandleRenderState({
          mode: 'static',
          fkMode,
          sourceConnected: directions.source,
          targetConnected: directions.target,
        });

        return (
          <StaticColumnRow
            key={column.id}
            col={column}
            linkBadge={linkBadgeOf(column)}
            nodeId={nodeId}
            showTargetHandles={handleState.target}
            showSourceHandles={handleState.source}
            targetHandlePlacements={targetHandlePlacements}
            sourceHandlePlacements={sourceHandlePlacements}
            warning={renderMeta.warning}
            validationWarningLabel={
              renderMeta.warning.status
                ? t('erd.tableNode.aria.validationWarning', { name: column.name })
                : undefined
            }
            validationWarningText={
              renderMeta.warning.status
                ? validationWarningTextByStatus[
                    renderMeta.warning.status as WarningValidationStatus
                  ]
                : undefined
            }
            hasDuplicateLogicalName={renderMeta.hasDuplicateLogicalName}
            duplicateLogicalNameLabel={
              renderMeta.hasDuplicateLogicalName
                ? t('erd.tableNode.aria.duplicateLogicalNameWarning', {
                    name: column.logicalName ?? column.name,
                  })
                : undefined
            }
            duplicateLogicalNameText={
              renderMeta.hasDuplicateLogicalName
                ? t('erd.tableNode.duplicateLogicalNameWarning', {
                    name: column.logicalName ?? column.name,
                  })
                : undefined
            }
            domainLogicalName={renderMeta.domain?.logicalName}
            domainPhysicalType={renderMeta.domain?.physicalType}
            compactMode={compactMode}
            emphasizePk={emphasizePk}
            afterPkBlock={index > 0 && !column.pk && visibleColumns[index - 1].pk === true}
          />
        );
      })}
      {hiddenUnconnectedColumnCount > 0 &&
        (onExpandHiddenColumns ? (
          <button
            type="button"
            className="w-full px-3 py-1 text-left text-2xs text-muted-foreground hover:bg-accent hover:text-foreground"
            onClick={onExpandHiddenColumns}
            aria-label={t('erd.tableNode.aria.expandHiddenColumns', {
              count: hiddenUnconnectedColumnCount,
            })}
          >
            {t('erd.tableNode.hiddenColumnSummary', { count: hiddenUnconnectedColumnCount })}
          </button>
        ) : (
          <div className="px-3 py-1 text-2xs text-muted-foreground">
            {t('erd.tableNode.hiddenColumnSummary', { count: hiddenUnconnectedColumnCount })}
          </div>
        ))}
    </div>
  );
}
