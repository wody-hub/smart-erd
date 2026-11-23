import { memo } from 'react';
import { Handle } from '@xyflow/react';
import { AlertTriangle } from 'lucide-react';
import type { ReadableColumn } from '@/types/erd';
import DictionaryLinkBadge, { type DictionaryLinkBadgeKind } from './DictionaryLinkBadge';
import type { ColumnWarning } from '@/hooks/useColumnValidation';
import { cn } from '@/lib/utils';
import { buildColumnHandleId, buildLegacyColumnHandleId } from '@/lib/handle-id';
import type { ColumnHandlePlacement } from './columnHandleLayout';
import type { CompactTableRenderingMode } from './CompactTableRenderingContext';

const LEGACY_HANDLE_CLASSNAME =
  '!w-2 !h-2 !opacity-0 !pointer-events-none !border-0 !bg-transparent';

function getLegacyHandlePlacement(
  placements: ColumnHandlePlacement[],
  type: 'source' | 'target',
): ColumnHandlePlacement | null {
  const preferredSide = type === 'source' ? 'right' : 'left';
  return placements.find((placement) => placement.side === preferredSide) ?? placements[0] ?? null;
}

/** StaticColumnRow 컴포넌트 props */
interface StaticColumnRowProps {
  /** 컬럼 데이터 */
  col: ReadableColumn;
  /** 노드 ID */
  nodeId: string;
  /** target 핸들 렌더 여부 */
  showTargetHandles: boolean;
  /** source 핸들 렌더 여부 */
  showSourceHandles: boolean;
  /** target 핸들 배치 */
  targetHandlePlacements: ColumnHandlePlacement[];
  /** source 핸들 배치 */
  sourceHandlePlacements: ColumnHandlePlacement[];
  /** 컬럼 유효성 경고 */
  warning: ColumnWarning;
  /** 유효성 경고 aria-label */
  validationWarningLabel?: string;
  /** 유효성 경고 설명 */
  validationWarningText?: string;
  /** 컬럼 논리명 중복 여부 */
  hasDuplicateLogicalName?: boolean;
  /** 논리명 중복 경고 aria-label */
  duplicateLogicalNameLabel?: string;
  /** 논리명 중복 경고 설명 */
  duplicateLogicalNameText?: string;
  /** 도메인 논리명 */
  domainLogicalName?: string;
  /** 도메인 물리 타입 */
  domainPhysicalType?: string;
  /** 대형 다이어그램 overview용 compact 렌더 모드 */
  compactMode?: CompactTableRenderingMode;
  /** `ie` 변형에서 PK 행을 굵게·회색 채움으로 강조할지 여부 */
  emphasizePk?: boolean;
  /** `ie` 변형에서 PK 블록 바로 아래 첫 행인지 여부 (구분선 강조) */
  afterPkBlock?: boolean;
  /** 사전 연결 상태 배지 (폐기 동결값 / 읽기 시 자동 연결) */
  linkBadge?: DictionaryLinkBadgeKind;
}

/**
 * 정적 컬럼 행 컴포넌트.
 *
 * 편집 불가 상태의 컬럼을 가볍게 렌더링한다.
 * DndContext, SortableContext, ColumnAutocomplete, DomainSelectPopover 없이
 * 순수 span/div만 사용하여 렌더링 비용을 최소화한다.
 * Handle은 연결된 컬럼이거나 FK 모드일 때만 렌더링해 초기 DOM 비용을 줄인다.
 *
 * @param props.col                 컬럼 데이터
 * @param props.nodeId              노드 ID
 * @param props.showHandles         핸들 렌더 여부
 * @param props.warning             유효성 경고
 * @param props.domainLogicalName   도메인 논리명
 * @param props.domainPhysicalType  도메인 물리 타입
 */
function StaticColumnRow({
  col,
  nodeId,
  showTargetHandles,
  showSourceHandles,
  targetHandlePlacements,
  sourceHandlePlacements,
  warning,
  validationWarningLabel,
  validationWarningText,
  hasDuplicateLogicalName = false,
  duplicateLogicalNameLabel,
  duplicateLogicalNameText,
  domainLogicalName,
  domainPhysicalType,
  compactMode = 'off',
  emphasizePk = false,
  afterPkBlock = false,
  linkBadge,
}: StaticColumnRowProps) {
  /** 행 루트 공통 class (중복 논리명 경고 + `ie` PK 블록 구분) */
  const rowClassName = cn(
    'relative px-3 py-1 text-xs group/col',
    hasDuplicateLogicalName && 'bg-destructive/5',
    emphasizePk && col.pk && 'bg-surface-muted font-semibold',
    emphasizePk && afterPkBlock && '!border-foreground/40',
  );
  const legacyTargetPlacement = showTargetHandles
    ? getLegacyHandlePlacement(targetHandlePlacements, 'target')
    : null;
  const legacySourcePlacement = showSourceHandles
    ? getLegacyHandlePlacement(sourceHandlePlacements, 'source')
    : null;
  const targetHandles = showTargetHandles ? (
    <>
      {legacyTargetPlacement && (
        <Handle
          key={buildLegacyColumnHandleId(nodeId, col.id, 'target')}
          type="target"
          position={legacyTargetPlacement.position}
          id={buildLegacyColumnHandleId(nodeId, col.id, 'target')}
          className={LEGACY_HANDLE_CLASSNAME}
          style={legacyTargetPlacement.style}
        />
      )}
      {targetHandlePlacements.map((placement) => (
        <Handle
          key={buildColumnHandleId(nodeId, col.id, 'target', placement.side)}
          type="target"
          position={placement.position}
          id={buildColumnHandleId(nodeId, col.id, 'target', placement.side)}
          className="!w-2 !h-2 !bg-erd-handle !border-erd-handle-border"
          style={placement.style}
        />
      ))}
    </>
  ) : null;
  const sourceHandles = showSourceHandles ? (
    <>
      {legacySourcePlacement && (
        <Handle
          key={buildLegacyColumnHandleId(nodeId, col.id, 'source')}
          type="source"
          position={legacySourcePlacement.position}
          id={buildLegacyColumnHandleId(nodeId, col.id, 'source')}
          className={LEGACY_HANDLE_CLASSNAME}
          style={legacySourcePlacement.style}
        />
      )}
      {sourceHandlePlacements.map((placement) => (
        <Handle
          key={buildColumnHandleId(nodeId, col.id, 'source', placement.side)}
          type="source"
          position={placement.position}
          id={buildColumnHandleId(nodeId, col.id, 'source', placement.side)}
          className="!w-2 !h-2 !bg-erd-handle !border-erd-handle-border"
          style={placement.style}
        />
      ))}
    </>
  ) : null;

  if (compactMode === 'aggressive') {
    return (
      <div className="relative px-3 py-1 text-xs group/col">
        <div className="flex items-center gap-1.5" style={{ paddingLeft: '12px' }}>
          {targetHandles}

          <span className="min-w-0 flex-1 truncate text-xs">{col.logicalName || col.name}</span>

          {sourceHandles}
        </div>
      </div>
    );
  }

  if (compactMode === 'compact') {
    return (
      <div className={rowClassName}>
        <div className="flex items-center gap-1.5" style={{ paddingLeft: '12px' }}>
          {targetHandles}

          <span
            className={cn(
              'w-5 shrink-0 text-center font-bold text-2xs',
              col.pk ? 'text-erd-pk' : 'text-muted-foreground/40',
            )}
          >
            PK
          </span>
          <span
            className={cn(
              'w-5 shrink-0 text-center font-bold text-2xs',
              col.fk ? 'text-erd-fk' : 'text-muted-foreground/40',
            )}
          >
            FK
          </span>
          <span className="min-w-0 flex-1 truncate text-xs">{col.logicalName || col.name}</span>
          <span className="min-w-0 flex-1 truncate px-1 font-mono text-muted-foreground">
            {col.name}
          </span>

          {sourceHandles}
        </div>
      </div>
    );
  }

  return (
    <div className={rowClassName}>
      <div className="flex items-center gap-1.5" style={{ paddingLeft: '12px' }}>
        {targetHandles}

        {/* PK badge */}
        <span
          className={cn(
            'w-5 text-center font-bold text-2xs',
            col.pk ? 'text-erd-pk' : 'text-muted-foreground/40',
          )}
        >
          PK
        </span>

        {/* FK badge */}
        <span
          className={cn(
            'w-5 text-center font-bold text-2xs',
            col.fk ? 'text-erd-fk' : 'text-muted-foreground/40',
          )}
        >
          FK
        </span>

        {/* AI badge — PK 컬럼에서만 표시 */}
        {col.pk && (
          <span
            className={cn(
              'w-5 text-center font-bold text-2xs',
              col.autoIncrement ? 'text-erd-ai' : 'text-muted-foreground/40',
            )}
          >
            AI
          </span>
        )}

        <span
          className="flex-[1.2] whitespace-nowrap text-xs"
          style={{ minWidth: `${Math.max((col.logicalName?.length ?? 0) + 2, 10)}ch` }}
        >
          {col.logicalName || ''}
        </span>
        {linkBadge && <DictionaryLinkBadge kind={linkBadge} />}

        {warning.status && validationWarningText && (
          <span
            className="inline-flex shrink-0"
            aria-label={validationWarningLabel}
            title={validationWarningText}
          >
            <AlertTriangle className="h-3 w-3 text-erd-warning" />
          </span>
        )}

        {hasDuplicateLogicalName && duplicateLogicalNameText && (
          <span
            className="inline-flex shrink-0"
            aria-label={duplicateLogicalNameLabel}
            title={duplicateLogicalNameText}
          >
            <AlertTriangle className="h-3 w-3 text-destructive" />
          </span>
        )}

        <span
          className="flex-1 min-w-0 whitespace-nowrap px-1 font-mono text-left text-muted-foreground"
          style={{ minWidth: `${Math.max(col.name.length + 2, 10)}ch` }}
        >
          {col.name}
        </span>

        <div className="w-28 shrink-0 px-1 text-right">
          {domainLogicalName && (
            <span
              className="inline-flex max-w-full truncate rounded-full bg-erd-domain px-1.5 text-2xs text-erd-domain-foreground align-middle"
              title={`${domainLogicalName} (${domainPhysicalType ?? ''})`}
            >
              {domainLogicalName}
            </span>
          )}
        </div>

        <span className="w-24 shrink-0 px-1 text-left font-mono text-muted-foreground">
          {col.type}
        </span>

        {/* NN (NOT NULL) badge */}
        <span
          className={cn(
            'w-5 text-center font-bold text-2xs',
            !col.nullable ? 'text-erd-nn' : 'text-muted-foreground/40',
          )}
        >
          NN
        </span>

        {sourceHandles}
      </div>
    </div>
  );
}

export default memo(StaticColumnRow);
