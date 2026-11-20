import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ChevronDown, ChevronRight, Download, Search } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import type { DictionaryLensIssue } from '@/lib/dictionary-lens';
import {
  countDictionaryLensCategories,
  dictionaryLensGroupsToCsv,
  filterDictionaryLensGroups,
  type DictionaryLensCategory,
  type DictionaryLensCategoryFilter,
  type DictionaryLensGroup,
} from '@/lib/dictionary-lens-groups';
import { cn } from '@/lib/utils';

/** 필터 탭 순서. */
const FILTERS: DictionaryLensCategoryFilter[] = [
  'all',
  'dictionary',
  'document',
  'type',
  'unregistered',
];

/** 사전 점검 목록 팝업의 입력. */
interface DictionaryLensListDialogProps {
  /** 열림 여부 */
  open: boolean;
  /** 열림 변경 */
  onOpenChange: (open: boolean) => void;
  /** 용어 단위 그룹(영향 컬럼이 많은 순) */
  groups: readonly DictionaryLensGroup[];
  /** 코드의 해당 컬럼 줄로 이동한다. 이동에 성공하면 true */
  onReveal: (issue: DictionaryLensIssue) => boolean;
  /** ERD 캔버스에서 해당 테이블로 이동한다 */
  onNavigateToTable?: (issue: DictionaryLensIssue) => void;
  /** 사전이 원인인 항목의 용어 물리명을 사전에서 고친다 */
  onFixTerm?: (issue: DictionaryLensIssue) => void;
}

/**
 * CSV 텍스트를 파일로 내려받는다.
 *
 * @param filename 파일 이름
 * @param text     CSV 텍스트(BOM 포함)
 */
function downloadCsv(filename: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  // 일부 브라우저는 즉시 해제하면 다운로드를 취소하므로 잠시 뒤에 해제한다.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 사전 점검 결과를 용어 단위로 보여 주는 목록 팝업.
 *
 * 사전을 한 번에 고치지 않고 용어 하나씩 영향을 확인하며 정리하기 위한 작업 목록이다. 읽기·이동·내보내기만 하고
 * 문서와 사전에는 아무것도 쓰지 않는다.
 *
 * @param props 열림 상태·그룹·이동 핸들러
 * @returns 점검 목록 팝업
 */
export default function DictionaryLensListDialog({
  open,
  onOpenChange,
  groups,
  onReveal,
  onNavigateToTable,
  onFixTerm,
}: DictionaryLensListDialogProps) {
  const { t } = useTranslation();
  /** 분류 필터 */
  const [category, setCategory] = useState<DictionaryLensCategoryFilter>('all');
  /** 검색어 */
  const [query, setQuery] = useState('');
  /** 펼친 그룹 키 */
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

  const counts = useMemo(() => countDictionaryLensCategories(groups), [groups]);
  const visible = useMemo(
    () => filterDictionaryLensGroups(groups, category, query),
    [groups, category, query],
  );
  const categoryLabel = (value: DictionaryLensCategory) =>
    t(`erd.dictionaryLens.list.category.${value}`);

  /** 닫힌 뒤에 이동할 항목. 팝업이 완전히 닫혀 포커스 트랩이 풀린 다음 에디터로 이동한다. */
  const pendingReveal = useRef<DictionaryLensIssue | null>(null);
  /** 코드 줄로 이동하려고 팝업을 닫는다. 이동은 닫힘 뒤 포커스 복귀 시점에 한다. */
  const reveal = (issue: DictionaryLensIssue) => {
    pendingReveal.current = issue;
    onOpenChange(false);
  };

  const toggle = (key: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const exportCsv = () => {
    const headers = [
      t('erd.dictionaryLens.list.csv.logical'),
      t('erd.dictionaryLens.list.csv.category'),
      t('erd.dictionaryLens.list.csv.current'),
      t('erd.dictionaryLens.list.csv.expected'),
      t('erd.dictionaryLens.list.csv.term'),
      t('erd.dictionaryLens.list.csv.columns'),
      t('erd.dictionaryLens.list.csv.tables'),
    ];
    downloadCsv('dictionary-check.csv', dictionaryLensGroupsToCsv(visible, headers, categoryLabel));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[85vh] max-w-3xl flex-col gap-3"
        data-testid="dsl-dictionary-lens-list"
        onCloseAutoFocus={(event) => {
          // 코드로 이동할 때만 포커스를 열었던 버튼으로 되돌리지 않는다(Esc·바깥 클릭은 기본 동작 유지).
          const issue = pendingReveal.current;
          if (!issue) return;
          pendingReveal.current = null;
          event.preventDefault();
          if (!onReveal(issue)) toast.error(t('erd.dictionaryLens.list.revealFailed'));
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('erd.dictionaryLens.list.title')}</DialogTitle>
          <DialogDescription>{t('erd.dictionaryLens.list.description')}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2">
          {FILTERS.map((value) => (
            <Button
              key={value}
              type="button"
              size="sm"
              variant={category === value ? 'default' : 'outline'}
              aria-pressed={category === value}
              data-testid={`dsl-dictionary-lens-filter-${value}`}
              onClick={() => setCategory(value)}
            >
              {t(`erd.dictionaryLens.list.filter.${value}`)} {counts[value]}
            </Button>
          ))}
          <div className="relative ml-auto min-w-[10rem] flex-1 sm:max-w-[16rem]">
            <Search className="pointer-events-none absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('erd.dictionaryLens.list.searchPlaceholder')}
              aria-label={t('erd.dictionaryLens.list.searchLabel')}
              className="pl-8"
              data-testid="dsl-dictionary-lens-search"
            />
          </div>
        </div>

        <ul
          className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-1"
          data-testid="dsl-dictionary-lens-groups"
        >
          {visible.length === 0 && (
            <li className="py-6 text-center text-sm text-muted-foreground">
              {t('erd.dictionaryLens.list.empty')}
            </li>
          )}
          {visible.map((group) => {
            const isOpen = expanded.has(group.key);
            return (
              <li
                key={group.key}
                className="rounded-md border"
                data-testid="dsl-dictionary-lens-group"
              >
                <div className="flex items-center gap-2 px-2 py-1.5">
                  <button
                    type="button"
                    className="rounded p-1 hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    aria-expanded={isOpen}
                    aria-label={t(
                      isOpen
                        ? 'erd.dictionaryLens.list.collapse'
                        : 'erd.dictionaryLens.list.expand',
                      { logical: group.logicalName },
                    )}
                    onClick={() => toggle(group.key)}
                  >
                    {isOpen ? (
                      <ChevronDown className="h-4 w-4" />
                    ) : (
                      <ChevronRight className="h-4 w-4" />
                    )}
                  </button>
                  <Badge
                    variant={group.category === 'dictionary' ? 'secondary' : 'outline'}
                    className={cn(
                      'shrink-0 text-2xs',
                      group.category !== 'dictionary' && 'text-erd-warning',
                    )}
                  >
                    {categoryLabel(group.category)}
                  </Badge>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{group.logicalName}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {group.category === 'unregistered'
                        ? t('erd.dictionaryLens.list.unregisteredLine')
                        : t('erd.dictionaryLens.list.valuesLine', {
                            current: group.current,
                            expected: group.expected,
                          })}
                      {group.termPhysicalName
                        ? ` · ${t('erd.dictionaryLens.list.termLine', { term: group.termPhysicalName })}`
                        : ''}
                    </p>
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {t('erd.dictionaryLens.list.impact', {
                      columns: group.columns,
                      tables: group.tables.length,
                    })}
                  </span>
                  {onFixTerm && group.category === 'dictionary' && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => onFixTerm(group.issues[0])}
                      aria-label={t('erd.dictionaryLens.list.fixTermFor', {
                        logical: group.logicalName,
                      })}
                      data-testid="dsl-dictionary-lens-fix-term"
                    >
                      {t('erd.dictionaryLens.list.fixTerm')}
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => reveal(group.issues[0])}
                    aria-label={t('erd.dictionaryLens.list.toCodeFor', {
                      logical: group.logicalName,
                    })}
                    data-testid="dsl-dictionary-lens-reveal"
                  >
                    {t('erd.dictionaryLens.list.toCode')}
                  </Button>
                </div>
                {isOpen && (
                  <ul className="space-y-0.5 border-t bg-muted/30 px-2 py-1.5">
                    {group.issues.map((issue) => (
                      <li
                        key={`${issue.tableId}:${issue.columnId}`}
                        className="flex items-center gap-2 text-xs"
                      >
                        <span className="min-w-0 flex-1 truncate">
                          {issue.tableLogicalName?.trim() ||
                            issue.tablePhysicalName ||
                            issue.tableId}
                          <span className="text-muted-foreground"> · {issue.name}</span>
                        </span>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-6 px-2"
                          onClick={() => reveal(issue)}
                        >
                          {t('erd.dictionaryLens.list.toCode')}
                        </Button>
                        {onNavigateToTable && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-6 px-2"
                            onClick={() => onNavigateToTable(issue)}
                          >
                            {t('erd.dictionaryLens.list.toErd')}
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>

        <div className="flex items-center justify-between gap-2 border-t pt-2">
          <p className="text-xs text-muted-foreground">
            {t('erd.dictionaryLens.list.footer', { count: visible.length })}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={exportCsv}
            disabled={visible.length === 0}
            data-testid="dsl-dictionary-lens-export"
          >
            <Download className="mr-1 h-4 w-4" />
            {t('erd.dictionaryLens.list.export')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
