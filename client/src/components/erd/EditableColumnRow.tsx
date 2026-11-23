import { useState } from 'react';
import { Handle } from '@xyflow/react';
import { X, AlertTriangle, Pin, Unlink } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { LogicalNameResolution } from '@/lib/logical-name-resolution';
import type { Column, ProjectedColumn, TableHandleLayout } from '@/types/erd';
import {
  getValidationStatusI18nKey,
  type ColumnWarning,
  type WarningValidationStatus,
} from '@/hooks/useColumnValidation';
import type { Domain } from '@/types/dictionary';
import type { TermSelectResult } from './ColumnAutocomplete';
import { cn } from '@/lib/utils';
import { buildColumnHandleId, buildLegacyColumnHandleId } from '@/lib/handle-id';
import { getColumnFieldLock } from '@/lib/dictionary-link-lock';
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip';
import ColumnAutocomplete from './ColumnAutocomplete';
import DictionaryLinkBadge from './DictionaryLinkBadge';
import DomainSelectPopover from './DomainSelectPopover';
import { getColumnHandlePlacements } from './columnHandleLayout';
import { getColumnHandleRenderState } from './tableNodeHandleSignature';

const LEGACY_HANDLE_CLASSNAME =
  '!w-2 !h-2 !opacity-0 !pointer-events-none !border-0 !bg-transparent';

/** EditableColumnRow 컴포넌트 props */
export interface EditableColumnRowProps {
  /** 화면용 컬럼 (사전 투영값 — 문서에 그대로 쓰지 않는다) */
  col: ProjectedColumn;
  /** 노드 ID */
  nodeId: string;
  /** 핸들 레이아웃 */
  handleLayout: TableHandleLayout;
  /** 편집 가능 여부 */
  canEdit: boolean;
  /** FK 모드 활성 여부 */
  fkMode: boolean;
  /** 엣지 연결 여부 */
  connected: boolean;
  /** 컬럼 유효성 경고 */
  warning: ColumnWarning;
  /** 중복 논리명 여부 */
  hasDuplicateLogicalName: boolean;
  /** 정규화된 논리명 (중복 경고 표시용) */
  normalizedLogicalName: string;
  /** 연결된 도메인 정보 */
  domain: Domain | undefined;
  /** 도메인 Popover가 열린 상태인지 여부 */
  domainPopoverOpen: boolean;
  /** 도메인 Popover 열림/닫힘 콜백 */
  onDomainPopoverOpenChange: (open: boolean) => void;
  /** 컬럼 업데이트 핸들러 */
  onUpdateColumn: (colId: string, updates: Partial<Column>) => void;
  /** 컬럼 삭제 핸들러 */
  onDeleteColumn: (colId: string) => void;
  /** 논리명 변경 핸들러 (편집 세션 중이면 시작 시점 잠금 기준을 함께 넘긴다, R2) */
  onLogicalNameChange: (
    colId: string,
    value: string,
    editBasis?: Pick<ProjectedColumn, 'link' | 'domainId'>,
  ) => 'applied' | 'rejected' | void;
  /** 용어 선택 핸들러 */
  onSelectTerm: (colId: string, result: TermSelectResult) => 'applied' | 'rejected' | void;
  /** 단어사전 기반 해석 결과 적용 핸들러 */
  onSelectDerived: (
    colId: string,
    resolution: LogicalNameResolution,
  ) => 'applied' | 'rejected' | void;
  /** 빠른 등록 흐름 요청 핸들러 */
  onRegisterNew: (colId: string, logicalName: string) => void;
  /** 도메인 변경 핸들러 */
  onDomainChange: (colId: string, domainId: number | null, physicalType?: string) => void;
  /** 용어 연결 해제 핸들러 (보이는 값을 사용자 값으로 고정) */
  onUnlink: (colId: string) => 'applied' | 'rejected' | void;
  /** 사전 스냅샷 준비 여부 (준비 전에는 저장된 명시 참조로 잠그고 연결 해제를 숨긴다) */
  dictionaryVerified: boolean;
  /** 읽기 시 자동 연결을 문서에 고정하는 핸들러 */
  onPin: (colId: string) => 'applied' | 'rejected' | void;
}

/**
 * 편집 가능한 컬럼 행 컴포넌트.
 *
 * PK/FK/AI/NN 토글, 논리명 자동완성, 경고 아이콘, 삭제 버튼,
 * 도메인 배지, 물리명/타입 입력 필드를 포함한다.
 * 사전이 소유한 필드(용어 연결 컬럼의 이름·논리명·타입·도메인, 도메인 컬럼의 타입)는 읽기 전용이며
 * 용어 연결 컬럼은 "연결 해제" 버튼으로만 편집 가능 상태로 바꾼다(결정 ②·⑥).
 * Handle(source/target)을 배치하여 컬럼 레벨의 관계 연결을 지원한다.
 *
 * @param props EditableColumnRowProps
 */
export default function EditableColumnRow({
  col,
  nodeId,
  handleLayout,
  canEdit,
  fkMode,
  connected,
  warning,
  hasDuplicateLogicalName,
  normalizedLogicalName,
  domain,
  domainPopoverOpen,
  onDomainPopoverOpenChange,
  onUpdateColumn,
  onDeleteColumn,
  onLogicalNameChange,
  onSelectTerm,
  onSelectDerived,
  onRegisterNew,
  onDomainChange,
  onUnlink,
  dictionaryVerified,
  onPin,
}: EditableColumnRowProps) {
  const { t } = useTranslation();
  /** 사전 소유 필드 잠금 (화면용 투영 연결 상태 기준) */
  const lock = getColumnFieldLock(col, dictionaryVerified);
  /**
   * 논리명 편집 세션의 잠금 기준 (편집을 시작할 때 잠기지 않았던 화면 상태, null이면 편집 중 아님).
   * 입력 중 중간값이 등록 용어로 자동 연결돼도 확정(포커스 이탈) 전에는 입력기를 바꾸지 않는다(R2).
   */
  const [logicalEditBasis, setLogicalEditBasis] = useState<Pick<
    ProjectedColumn,
    'link' | 'domainId'
  > | null>(null);
  const termLocked = lock.name;
  const linkedFieldTitle = termLocked ? t('erd.tableNode.title.linkedField') : undefined;
  const typeLockedTitle = termLocked
    ? t('erd.tableNode.title.linkedField')
    : t('erd.tableNode.title.domainOwnsType');
  const targetHandlePlacements = getColumnHandlePlacements(handleLayout, 'target');
  const sourceHandlePlacements = getColumnHandlePlacements(handleLayout, 'source');
  const { source: showSourceHandles, target: showTargetHandles } = getColumnHandleRenderState({
    mode: 'editable',
    fkMode,
    connected,
  });
  const legacyTargetPlacement = showTargetHandles
    ? (targetHandlePlacements.find((placement) => placement.side === 'left') ??
      targetHandlePlacements[0] ??
      null)
    : null;
  const legacySourcePlacement = showSourceHandles
    ? (sourceHandlePlacements.find((placement) => placement.side === 'right') ??
      sourceHandlePlacements[0] ??
      null)
    : null;

  return (
    <div
      className={cn(
        'relative px-3 py-1 text-xs group/col',
        hasDuplicateLogicalName && 'bg-destructive/5',
      )}
    >
      <div
        className="flex items-center gap-1.5"
        style={{ paddingLeft: canEdit ? '12px' : undefined }}
      >
        {showTargetHandles && legacyTargetPlacement && (
          <Handle
            key={buildLegacyColumnHandleId(nodeId, col.id, 'target')}
            type="target"
            position={legacyTargetPlacement.position}
            id={buildLegacyColumnHandleId(nodeId, col.id, 'target')}
            className={LEGACY_HANDLE_CLASSNAME}
            style={legacyTargetPlacement.style}
          />
        )}
        {showTargetHandles &&
          targetHandlePlacements.map((placement) => (
            <Handle
              key={buildColumnHandleId(nodeId, col.id, 'target', placement.side)}
              type="target"
              position={placement.position}
              id={buildColumnHandleId(nodeId, col.id, 'target', placement.side)}
              className="!w-2 !h-2 !bg-erd-handle !border-erd-handle-border"
              style={placement.style}
            />
          ))}

        {/* PK toggle */}
        <button
          className={cn(
            'nodrag w-5 text-center font-bold text-2xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
            canEdit ? 'cursor-pointer' : 'cursor-default',
            col.pk ? 'text-erd-pk' : 'text-muted-foreground/40 hover:text-erd-pk/80',
          )}
          onClick={
            canEdit
              ? () =>
                  onUpdateColumn(
                    col.id,
                    col.pk ? { pk: false, autoIncrement: undefined } : { pk: true },
                  )
              : undefined
          }
          title={t('erd.tableNode.title.togglePk')}
          aria-label={t('erd.tableNode.aria.togglePk', { name: col.name })}
        >
          PK
        </button>

        {/* FK toggle */}
        <button
          className={cn(
            'nodrag w-5 text-center font-bold text-2xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
            canEdit ? 'cursor-pointer' : 'cursor-default',
            col.fk ? 'text-erd-fk' : 'text-muted-foreground/40 hover:text-erd-fk/80',
          )}
          onClick={canEdit ? () => onUpdateColumn(col.id, { fk: !col.fk }) : undefined}
          title={t('erd.tableNode.title.toggleFk')}
          aria-label={t('erd.tableNode.aria.toggleFk', { name: col.name })}
        >
          FK
        </button>

        {/* AI (Auto Increment) toggle — PK 컬럼에서만 표시 */}
        {col.pk && (
          <button
            className={cn(
              'nodrag w-5 text-center font-bold text-2xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
              canEdit ? 'cursor-pointer' : 'cursor-default',
              col.autoIncrement ? 'text-erd-ai' : 'text-muted-foreground/40 hover:text-erd-ai/80',
            )}
            onClick={
              canEdit
                ? () =>
                    onUpdateColumn(col.id, {
                      autoIncrement: col.autoIncrement ? undefined : true,
                    })
                : undefined
            }
            title={t('erd.tableNode.title.toggleAutoIncrement')}
            aria-label={t('erd.tableNode.aria.toggleAutoIncrement', {
              name: col.name,
            })}
          >
            AI
          </button>
        )}

        <div
          className="flex-[1.2] whitespace-nowrap"
          style={{ minWidth: `${Math.max((col.logicalName?.length ?? 0) + 2, 10)}ch` }}
          onFocus={() => {
            if (!lock.logicalName && !logicalEditBasis) {
              setLogicalEditBasis({ link: col.link, domainId: col.domainId });
            }
          }}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              setLogicalEditBasis(null);
            }
          }}
        >
          {canEdit && (!lock.logicalName || logicalEditBasis) ? (
            <ColumnAutocomplete
              value={col.logicalName ?? ''}
              onChange={(newValue) =>
                onLogicalNameChange(col.id, newValue, logicalEditBasis ?? undefined)
              }
              onSelectTerm={(result) => onSelectTerm(col.id, result)}
              onSelectDerived={(resolution) => onSelectDerived(col.id, resolution)}
              onRegisterNew={(logicalName) => onRegisterNew(col.id, logicalName)}
              termLinked={!!col.termId}
            />
          ) : (
            <span className="block whitespace-nowrap text-xs" title={linkedFieldTitle}>
              {col.logicalName || ''}
            </span>
          )}
        </div>

        {(col.link === 'retired' || col.link === 'inferred') && (
          <DictionaryLinkBadge kind={col.link} />
        )}

        {canEdit && dictionaryVerified && col.link === 'inferred' && (
          <button
            className="nodrag shrink-0 text-muted-foreground hover:text-foreground cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            onClick={() => onPin(col.id)}
            title={t('erd.tableNode.title.pinTerm')}
            aria-label={t('erd.tableNode.aria.pinTerm', { name: col.name })}
          >
            <Pin className="h-3 w-3" />
          </button>
        )}

        {canEdit && lock.canUnlink && (
          <button
            className="nodrag shrink-0 text-muted-foreground hover:text-foreground cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            onClick={() => onUnlink(col.id)}
            title={t('erd.tableNode.title.unlinkTerm')}
            aria-label={t('erd.tableNode.aria.unlinkTerm', { name: col.name })}
          >
            <Unlink className="h-3 w-3" />
          </button>
        )}

        {warning.status && (
          <Tooltip>
            <TooltipTrigger asChild>
              <AlertTriangle
                className="h-3 w-3 text-erd-warning shrink-0"
                aria-label={t('erd.tableNode.aria.validationWarning', {
                  name: col.name,
                })}
              />
            </TooltipTrigger>
            <TooltipContent side="top" className="text-xs">
              {t(getValidationStatusI18nKey(warning.status as WarningValidationStatus))}
            </TooltipContent>
          </Tooltip>
        )}

        {hasDuplicateLogicalName && (
          <Tooltip>
            <TooltipTrigger asChild>
              <AlertTriangle
                className="h-3 w-3 text-destructive shrink-0"
                aria-label={t('erd.tableNode.aria.duplicateLogicalNameWarning', {
                  name: normalizedLogicalName,
                })}
              />
            </TooltipTrigger>
            <TooltipContent side="top" className="text-xs">
              {t('erd.tableNode.duplicateLogicalNameWarning', {
                name: normalizedLogicalName,
              })}
            </TooltipContent>
          </Tooltip>
        )}

        <input
          className="nodrag flex-1 min-w-0 rounded bg-transparent px-1 font-mono text-left text-muted-foreground outline-none hover:bg-accent focus:bg-accent focus-visible:ring-1 focus-visible:ring-ring"
          value={col.name}
          onChange={(e) => onUpdateColumn(col.id, { name: e.target.value })}
          readOnly={!canEdit || lock.name}
          title={lock.name ? linkedFieldTitle : undefined}
          aria-label={t('erd.tableNode.aria.columnName')}
          style={{ minWidth: `${Math.max(col.name.length + 2, 10)}ch` }}
        />

        <div className="w-28 shrink-0 px-1 text-right">
          {canEdit && !lock.domain ? (
            <DomainSelectPopover
              open={domainPopoverOpen}
              onOpenChange={onDomainPopoverOpenChange}
              selectedDomainId={col.domainId}
              onSelect={(domainId, physicalType) => onDomainChange(col.id, domainId, physicalType)}
              align="end"
            >
              {domain ? (
                <button
                  className="nodrag inline-flex max-w-full truncate rounded-full bg-erd-domain px-1.5 text-2xs text-erd-domain-foreground hover:bg-erd-domain/80 cursor-pointer align-middle focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  title={`${domain.logicalName} (${domain.physicalType})`}
                  aria-label={t('erd.tableNode.aria.domainBadge', {
                    colName: col.name,
                    domainName: domain.logicalName,
                  })}
                >
                  {domain.logicalName}
                </button>
              ) : (
                <button
                  className="nodrag inline-flex h-4 w-4 items-center justify-center rounded-full border border-dashed border-muted-foreground/40 text-2xs text-muted-foreground/40 opacity-0 group-hover/col:opacity-100 hover:!opacity-100 hover:border-muted-foreground hover:text-muted-foreground cursor-pointer transition-opacity focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring align-middle"
                  title={t('erd.tableNode.selectDomain')}
                  aria-label={t('erd.tableNode.aria.selectDomain', {
                    colName: col.name,
                  })}
                >
                  D
                </button>
              )}
            </DomainSelectPopover>
          ) : (
            domain && (
              <span
                className="inline-flex max-w-full truncate rounded-full bg-erd-domain px-1.5 text-2xs text-erd-domain-foreground align-middle"
                title={
                  lock.domain
                    ? `${domain.logicalName} (${domain.physicalType}) — ${linkedFieldTitle}`
                    : `${domain.logicalName} (${domain.physicalType})`
                }
              >
                {domain.logicalName}
              </span>
            )
          )}
        </div>

        <input
          className="nodrag w-24 shrink-0 rounded bg-transparent px-1 text-left font-mono text-muted-foreground outline-none hover:bg-accent focus:bg-accent focus-visible:ring-1 focus-visible:ring-ring"
          value={col.type}
          onChange={(e) => onUpdateColumn(col.id, { type: e.target.value })}
          readOnly={!canEdit || lock.type}
          title={lock.type ? typeLockedTitle : undefined}
          aria-label={t('erd.tableNode.aria.columnType')}
        />

        <button
          className={cn(
            'nodrag w-5 text-center font-bold text-2xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
            canEdit ? 'cursor-pointer' : 'cursor-default',
            !col.nullable ? 'text-erd-nn' : 'text-muted-foreground/40 hover:text-erd-nn/80',
          )}
          onClick={canEdit ? () => onUpdateColumn(col.id, { nullable: !col.nullable }) : undefined}
          title={t('erd.tableNode.title.toggleNotNull')}
          aria-label={t('erd.tableNode.aria.toggleNotNull', { name: col.name })}
        >
          NN
        </button>

        {canEdit && (
          <button
            className="nodrag opacity-0 group-hover/col:opacity-100 transition-opacity text-muted-foreground hover:text-destructive cursor-pointer focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            onClick={() => onDeleteColumn(col.id)}
            title={t('erd.tableNode.title.deleteColumn')}
            aria-label={t('erd.tableNode.aria.deleteColumn', { name: col.name })}
          >
            <X className="h-3 w-3" />
          </button>
        )}

        {showSourceHandles && legacySourcePlacement && (
          <Handle
            key={buildLegacyColumnHandleId(nodeId, col.id, 'source')}
            type="source"
            position={legacySourcePlacement.position}
            id={buildLegacyColumnHandleId(nodeId, col.id, 'source')}
            className={LEGACY_HANDLE_CLASSNAME}
            style={legacySourcePlacement.style}
          />
        )}
        {showSourceHandles &&
          sourceHandlePlacements.map((placement) => (
            <Handle
              key={buildColumnHandleId(nodeId, col.id, 'source', placement.side)}
              type="source"
              position={placement.position}
              id={buildColumnHandleId(nodeId, col.id, 'source', placement.side)}
              className="!w-2 !h-2 !bg-erd-handle !border-erd-handle-border"
              style={placement.style}
            />
          ))}
      </div>
    </div>
  );
}
