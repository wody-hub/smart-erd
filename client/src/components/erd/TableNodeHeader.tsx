import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeftRight, FileCode2, Palette, Pin, Unlink } from 'lucide-react';
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import { useInlineEdit } from '@/hooks/useInlineEdit';
import { KEYS } from '@/constants/keybindings';
import { TABLE_COLORS, normalizeTableHeaderColor } from '@/lib/table-colors';
import type { LogicalNameResolution } from '@/lib/logical-name-resolution';
import type { TableHandleLayout, TableHeaderColor } from '@/types/erd';
import type { TermSelectResult } from './ColumnAutocomplete';
import { cn } from '@/lib/utils';
import { useErdCardVariant } from '@/hooks/useErdCardVariant';
import ColumnAutocomplete from './ColumnAutocomplete';
import DictionaryLinkBadge from './DictionaryLinkBadge';
import TableColorPicker from './TableColorPicker';

/** TableNodeHeader 컴포넌트 props */
export interface TableNodeHeaderProps {
  /** 테이블 물리명 */
  label: string;
  /** 테이블 논리명 */
  logicalTableName?: string;
  /** 연결된 Term ID */
  tableTermId?: number;
  /** 헤더 색상 프리셋 */
  headerColor?: TableHeaderColor;
  /** 핸들 레이아웃 */
  handleLayout?: TableHandleLayout;
  /** 편집 모드 활성 여부 */
  isEditing: boolean;
  /** 중복 논리명 컬럼 개수 */
  duplicateLogicalNameColumnCount: number;
  /** 원격 락 정보 (없으면 null) */
  lockInfo: { name: string } | undefined;
  /** 사전 용어 연결로 물리명·논리명이 잠겼는지 (연결 해제로만 편집) */
  linkLocked?: boolean;
  /** 폐기(삭제)된 사전 용어의 동결값을 쓰는지 */
  retired?: boolean;
  /** 논리명으로 읽기 시 자동 연결됐는지 */
  inferred?: boolean;
  /** 테이블 자동 연결을 문서에 고정하는 핸들러 (편집 불가 화면은 생략) */
  onPin?: () => 'applied' | 'rejected' | void;
  /** 테이블 용어 연결 해제 핸들러 (미리보기 등 편집 불가 화면은 생략) */
  onUnlink?: () => 'applied' | 'rejected' | void;
  /** 테이블 논리명 변경 핸들러 (편집 세션 중이면 시작 시점 잠금 기준을 함께 넘긴다, R2) */
  onLogicalNameChange: (
    value: string,
    editBasis?: { tableLink: 'none' },
  ) => 'applied' | 'rejected' | void;
  /** 용어 선택 핸들러 */
  onSelectTerm: (result: TermSelectResult) => 'applied' | 'rejected' | void;
  /** 단어사전 기반 해석 결과 적용 핸들러 */
  onSelectDerived: (resolution: LogicalNameResolution) => 'applied' | 'rejected' | void;
  /** 빠른 등록 흐름 요청 핸들러 */
  onRegisterNew: (logicalName: string) => void;
  /** 코드 에디터 해당 테이블로 이동 핸들러 */
  onNavigateToCode?: () => void;
  /** 테이블 물리명 변경 핸들러 */
  onRename: (value: string) => 'applied' | 'rejected' | void;
  /** 헤더 색상 변경 핸들러 */
  onColorChange: (color: TableHeaderColor) => void;
  /** 핸들 레이아웃 변경 핸들러 */
  onHandleLayoutChange: (layout: TableHandleLayout) => void;
}

/**
 * 테이블 노드 헤더 컴포넌트.
 *
 * 논리명/물리명 표시, 색상 선택기, 락 아이콘, 중복 경고 배지를 렌더링한다.
 * 편집 모드에서는 인라인 편집 입력과 자동완성을 제공한다.
 *
 * @param props TableNodeHeaderProps
 */
export default function TableNodeHeader({
  label,
  logicalTableName,
  tableTermId,
  headerColor,
  handleLayout,
  isEditing,
  duplicateLogicalNameColumnCount,
  lockInfo,
  linkLocked = false,
  retired = false,
  inferred = false,
  onPin,
  onUnlink,
  onLogicalNameChange,
  onSelectTerm,
  onSelectDerived,
  onRegisterNew,
  onNavigateToCode,
  onRename,
  onColorChange,
  onHandleLayoutChange,
}: TableNodeHeaderProps) {
  const { t } = useTranslation();
  /** `ie` 변형이면 물리명(위) + 논리명(아래)을 중앙 정렬로 쌓는다 */
  const isIe = useErdCardVariant() === 'ie';
  /**
   * 논리명 편집이 잠기지 않은 상태에서 시작됐는지 (포커스 이탈 시 해제).
   * 입력 중 중간값의 자동 연결로 입력기를 바꾸거나 다음 입력을 막지 않는다(R2).
   */
  const [logicalEditStartedUnlocked, setLogicalEditStartedUnlocked] = useState(false);

  /** 헤더 색상 설정 */
  const normalizedHeaderColor = normalizeTableHeaderColor(headerColor);
  const colorConfig = TABLE_COLORS[normalizedHeaderColor];

  const { editing, value, setValue, startEdit, confirmEdit, cancelEdit } = useInlineEdit(onRename);

  const showHeaderControls = !!onNavigateToCode || isEditing;

  return (
    <div
      className={cn('px-3 py-2 group', isIe ? 'rounded-t-sm' : 'rounded-t')}
      style={{
        backgroundColor: `hsl(${colorConfig.bg})`,
        color: `hsl(${colorConfig.fg})`,
      }}
    >
      <div className="flex items-start gap-2">
        {/* 색상 선택기 트리거 (hover/focus 시 표시, M-1: 터치 대응 추가) */}
        {showHeaderControls && (
          <div className="mt-0.5 flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
            {onNavigateToCode && (
              <button
                className="nodrag h-4 w-4 rounded-sm hover:bg-foreground/20"
                style={{ touchAction: 'manipulation' }}
                aria-label={t('erd.tableNode.aria.navigateToCode')}
                onClick={onNavigateToCode}
              >
                <FileCode2 className="h-3 w-3" />
              </button>
            )}

            {isEditing && (
              <Popover>
                <PopoverTrigger asChild>
                  <button
                    className="nodrag h-4 w-4 rounded-sm hover:bg-foreground/20"
                    style={{ touchAction: 'manipulation' }}
                    aria-label={t('erd.tableNode.aria.changeColor')}
                  >
                    <Palette className="h-3 w-3" />
                  </button>
                </PopoverTrigger>
                <PopoverContent side="bottom" align="start" className="w-auto p-2">
                  <TableColorPicker currentColor={normalizedHeaderColor} onSelect={onColorChange} />
                </PopoverContent>
              </Popover>
            )}

            {isEditing && (
              <Popover>
                <PopoverTrigger asChild>
                  <button
                    className="nodrag h-4 w-4 rounded-sm hover:bg-foreground/20"
                    style={{ touchAction: 'manipulation' }}
                    aria-label={t('erd.tableNode.aria.changeHandleLayout')}
                  >
                    <ArrowLeftRight className="h-3 w-3" />
                  </button>
                </PopoverTrigger>
                <PopoverContent side="bottom" align="start" className="w-auto p-2">
                  <div className="mb-2 text-2xs font-medium text-muted-foreground">
                    {t('erd.tableNode.handleLayout.label')}
                  </div>
                  <div className="flex items-center gap-1">
                    {(['split', 'left', 'right'] as const).map((layout) => (
                      <button
                        key={layout}
                        className={cn(
                          'nodrag rounded px-2 py-1 text-2xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                          (handleLayout ?? 'split') === layout
                            ? 'bg-accent text-accent-foreground'
                            : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
                        )}
                        onClick={() => onHandleLayoutChange(layout)}
                      >
                        {t(`erd.tableNode.handleLayout.${layout}`)}
                      </button>
                    ))}
                  </div>
                </PopoverContent>
              </Popover>
            )}
          </div>
        )}

        <div className="flex-1 min-w-0">
          {lockInfo && (
            <div
              className="text-2xs opacity-80 truncate"
              title={t('erd.lock.lockedBy', { name: lockInfo.name })}
              aria-label={t('erd.lock.badgeAria', { name: lockInfo.name })}
            >
              {t('erd.lock.lockedBy', { name: lockInfo.name })}
            </div>
          )}
          <div
            className={cn(
              'flex',
              isIe ? 'flex-col-reverse items-stretch gap-0.5 text-center' : 'items-center gap-4',
            )}
          >
            <div
              className={cn('whitespace-nowrap', !isIe && 'flex-1')}
              style={{
                minWidth: `${Math.max((logicalTableName?.length ?? 0) + 2, 12)}ch`,
              }}
              onFocus={() => {
                if (!linkLocked) setLogicalEditStartedUnlocked(true);
              }}
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                  setLogicalEditStartedUnlocked(false);
                }
              }}
            >
              {isEditing && (!linkLocked || logicalEditStartedUnlocked) ? (
                <ColumnAutocomplete
                  value={logicalTableName ?? ''}
                  onChange={(value) =>
                    onLogicalNameChange(
                      value,
                      logicalEditStartedUnlocked ? { tableLink: 'none' } : undefined,
                    )
                  }
                  onSelectTerm={onSelectTerm}
                  onSelectDerived={onSelectDerived}
                  onRegisterNew={onRegisterNew}
                  termLinked={!!tableTermId}
                  highlightOnHover={false}
                />
              ) : logicalTableName ? (
                <div
                  className={cn('whitespace-nowrap', isIe ? 'opacity-90' : 'opacity-85')}
                  style={{
                    fontSize: 'var(--erd-table-header-logical-font-size, 12px)',
                    lineHeight: 'var(--erd-table-header-logical-line-height, 14px)',
                  }}
                  title={
                    linkLocked && isEditing
                      ? t('erd.tableNode.title.linkedField')
                      : logicalTableName
                  }
                >
                  {logicalTableName}
                  {(retired || inferred) && (
                    <span className="ml-1 align-middle">
                      <DictionaryLinkBadge kind={retired ? 'retired' : 'inferred'} />
                    </span>
                  )}
                  {inferred && isEditing && onPin && (
                    <button
                      className="nodrag ml-1 inline-flex h-4 w-4 items-center justify-center rounded-sm align-middle hover:bg-foreground/20 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      style={{ touchAction: 'manipulation' }}
                      onClick={onPin}
                      title={t('erd.tableNode.title.pinTerm')}
                      aria-label={t('erd.tableNode.aria.pinTableTerm')}
                    >
                      <Pin className="h-3 w-3" />
                    </button>
                  )}
                  {linkLocked && isEditing && onUnlink && (
                    <button
                      className="nodrag ml-1 inline-flex h-4 w-4 items-center justify-center rounded-sm align-middle hover:bg-foreground/20 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      style={{ touchAction: 'manipulation' }}
                      onClick={onUnlink}
                      title={t('erd.tableNode.title.unlinkTerm')}
                      aria-label={t('erd.tableNode.aria.unlinkTableTerm')}
                    >
                      <Unlink className="h-3 w-3" />
                    </button>
                  )}
                </div>
              ) : (
                <div
                  className="opacity-0 whitespace-nowrap"
                  style={{
                    fontSize: 'var(--erd-table-header-logical-font-size, 12px)',
                    lineHeight: 'var(--erd-table-header-logical-line-height, 14px)',
                  }}
                >
                  &nbsp;
                </div>
              )}
            </div>

            <div
              className={cn('whitespace-nowrap', isIe ? 'text-center' : 'flex-1 text-right')}
              style={{ minWidth: `${Math.max(label.length + 2, 12)}ch` }}
            >
              {editing && isEditing ? (
                <input
                  className={cn(
                    'nodrag bg-transparent font-semibold w-full whitespace-nowrap outline-none focus-visible:ring-1 focus-visible:ring-ring rounded placeholder-current/50',
                    isIe ? 'text-center' : 'text-right',
                  )}
                  style={{
                    fontSize: 'var(--erd-table-header-physical-font-size, 16px)',
                    lineHeight: 'var(--erd-table-header-physical-line-height, 20px)',
                  }}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  onBlur={confirmEdit}
                  onKeyDown={(e) => {
                    if (e.key === KEYS.ENTER) confirmEdit();
                    if (e.key === KEYS.ESCAPE) cancelEdit();
                  }}
                  autoFocus
                  aria-label={t('erd.tableNode.aria.tableName')}
                />
              ) : (
                <div
                  className="font-semibold cursor-pointer select-none whitespace-nowrap"
                  style={{
                    fontSize: 'var(--erd-table-header-physical-font-size, 16px)',
                    lineHeight: 'var(--erd-table-header-physical-line-height, 20px)',
                  }}
                  onDoubleClick={isEditing && !linkLocked ? () => startEdit(label) : undefined}
                  title={linkLocked && isEditing ? t('erd.tableNode.title.linkedField') : label}
                >
                  {label}
                </div>
              )}
            </div>
          </div>

          {duplicateLogicalNameColumnCount > 0 && (
            <div
              className="mt-1 inline-flex items-center rounded-full bg-destructive/20 px-1.5 py-0.5 text-2xs"
              title={t('erd.tableNode.duplicateLogicalNameCount', {
                count: duplicateLogicalNameColumnCount,
              })}
            >
              {t('erd.tableNode.duplicateLogicalNameCount', {
                count: duplicateLogicalNameColumnCount,
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
