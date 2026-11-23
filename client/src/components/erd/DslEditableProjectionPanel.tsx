import useAuthStore from '@/stores/useAuthStore';
import { duplicateColumnNames } from '@/lib/code-block-names';
import '@/lib/monaco-setup';
import { useId, useMemo, useState } from 'react';
import Editor from '@monaco-editor/react';
import { useTranslation } from 'react-i18next';
import {
  useDiagramCodeProjection,
  type DiagramCodeProjectionRuntime,
} from '@/collaboration/channel/diagram/use-diagram-code-projection';
import { useDiagramCodeBlockEditing } from '@/collaboration/channel/diagram/use-diagram-code-block-editing';
import { useDiagramUnappliedSharedDraft } from '@/collaboration/channel/diagram/use-diagram-unapplied-shared-draft';
import { useErdDictionary } from '@/components/erd/ErdDictionaryContext';
import Spinner from '@/components/ui/spinner';
import { Button } from '@/components/ui/button';
import { useDarkMode } from '@/hooks/useDarkMode';
import { termLinkDiagnostics, unknownTermDiagnostics } from '@/lib/code-block-commit';
import type { BlockCommitFailure } from '@/lib/code-block-commit';
import { DSL_LANGUAGE_ID, registerDslLanguage } from '@/lib/monaco-dsl-language';
import {
  buildDictionaryLens,
  summarizeDictionaryLens,
  type DictionaryLensIssue,
} from '@/lib/dictionary-lens';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import QuickTermDialog from '@/components/erd/QuickTermDialog';
import DictionaryLensListDialog from '@/components/erd/DictionaryLensListDialog';
import DictionaryLensTermFixDialog from '@/components/erd/DictionaryLensTermFixDialog';
import { groupDictionaryLens } from '@/lib/dictionary-lens-groups';
import { buildTableFocusRequest } from '@/lib/dsl-table-focus-request';
import QuickDomainDialog from '@/components/erd/QuickDomainDialog';
import type { CodeEditorTableFocusRequest } from '@/lib/code-editor-table-navigation';

/** 내부 플래그의 편집 전용 패널 입력. */
interface DslEditableProjectionPanelProps {
  /** 다이어그램 ID. */
  diagramId: string;
  /** authoritative 투영 런타임. */
  runtime: DiagramCodeProjectionRuntime;
  /** 세션과 권한을 합친 편집 가능 여부. */
  ready: boolean;
  /** dispatch 직전에도 검사할 준비 함수. */
  isReady: () => boolean;
  /** 테이블 이름을 더블클릭하면 호출한다. ERD 캔버스가 해당 테이블로 이동한다. */
  onNavigateToTable?: (request: CodeEditorTableFocusRequest) => void;
}

/** 이름 때문에 보류된 블록의 안내 종류와 보류 대상 이름. */
interface NameHold {
  /** 안내 문구 종류(i18n 키 접미사). */
  kind: 'unknownTerm' | 'termLink';
  /** 안내에 표시할 이름 목록(중복 제거). */
  names: string;
}

/**
 * 커밋 거절이 이름 때문의 보류(미등록 이름·등록 용어 연결)인지 가려 안내 정보를 만든다.
 * @param failure 블록의 커밋 거절 결과
 * @returns 이름 보류면 안내 종류와 이름, 아니면 undefined
 */
function nameHoldOf(failure: BlockCommitFailure | undefined): NameHold | undefined {
  if (!failure) return undefined;
  const linked = termLinkDiagnostics(failure);
  const diagnostics = linked.length ? linked : unknownTermDiagnostics(failure);
  if (!diagnostics.length) return undefined;
  return {
    kind: linked.length ? 'termLink' : 'unknownTerm',
    names: [...new Set(diagnostics.map((diagnostic) => diagnostic.messageArgs?.name ?? ''))].join(
      ', ',
    ),
  };
}

/**
 * 읽기 모델과 독립된 마운트별 모델에서 기존 필드만 편집한다.
 * @param props 다이어그램·읽기 런타임·쓰기 준비 신호
 * @returns 편집 전용 통합 DSL 패널
 */
export default function DslEditableProjectionPanel({
  diagramId,
  runtime,
  ready: commandReady,
  isReady,
  onNavigateToTable,
}: DslEditableProjectionPanelProps) {
  const { t } = useTranslation();
  const accountId = useAuthStore((state) => state.loginId);
  const {
    terms,
    domains,
    words,
    retiredTerms,
    dictionaryRevision,
    isDictionaryComplete,
    findTermById,
    findDomainById,
    resolveLogicalName,
  } = useErdDictionary();
  // 지문은 투영 텍스트에 영향을 주는 용어·도메인만 담는다. 단어는 미등록 이름 판정용이라
  // 등록되어도 편집 중 블록이 사전 변경으로 거절되지 않고, 버전 변경으로만 재검증된다.
  const dictionary = useMemo(
    () => ({
      version: dictionaryRevision,
      fingerprint: JSON.stringify({ terms, domains, retiredTerms, verified: isDictionaryComplete }),
      dictionary: { terms, domains, words, retiredTerms, verified: isDictionaryComplete },
    }),
    [dictionaryRevision, terms, domains, words, retiredTerms, isDictionaryComplete],
  );
  const projection = useDiagramCodeProjection(true, runtime, dictionary);
  const hasUnappliedSharedDraft = useDiagramUnappliedSharedDraft(runtime);
  // 블록 커밋은 사전 소유 필드(이름·논리명·타입)에 닿을 수 있으므로 쓰기용으로 확인된 사전에서만 연다(I3).
  const ready =
    commandReady && runtime.ready && projection.status === 'ready' && isDictionaryComplete;
  // 저장된 ERD 컬럼과 사전(용어·도메인·단어)의 불일치. 문서나 사전이 바뀔 때만 다시 계산한다.
  const lens = useMemo(
    () =>
      buildDictionaryLens(projection.blocks, { findTermById, findDomainById, resolveLogicalName }),
    [projection.blocks, findTermById, findDomainById, resolveLogicalName],
  );
  /** Quick Fix로 새로 등록하려는 용어 논리명(null이면 닫힘). 등록하면 사전이 바뀌어 보류가 자동 재검증된다. */
  const [quickTerm, setQuickTerm] = useState<string | null>(null);
  /** Quick Fix로 새로 등록하려는 도메인 논리명(null이면 닫힘). */
  const [quickDomain, setQuickDomain] = useState<string | null>(null);
  /** 사전 점검 경고의 원인·영향 설명을 보여 줄 항목(null이면 닫힘). */
  const [lensDetail, setLensDetail] = useState<DictionaryLensIssue | null>(null);
  /** 사전 점검 목록 팝업 열림 여부. */
  const [lensListOpen, setLensListOpen] = useState(false);
  /** 사전에서 용어 물리명을 고칠 항목(null이면 닫힘). */
  const [fixIssue, setFixIssue] = useState<DictionaryLensIssue | null>(null);
  const editing = useDiagramCodeBlockEditing({
    accountId,
    diagramId,
    projection,
    dictionary,
    ready,
    isReady: () => ready && isReady() && (runtime.source?.isReady() ?? false),
    t,
    lens,
    onNavigateToTable,
    onRegisterTerm: setQuickTerm,
    onRegisterDomain: setQuickDomain,
    onShowLensDetail: setLensDetail,
    // 편집할 수 없는 사용자(읽기 전용·세션 준비 전)에게는 사전 수정을 제안하지 않는다.
    onFixTerm: ready ? setFixIssue : undefined,
  });
  const lensSummary = useMemo(() => summarizeDictionaryLens(lens), [lens]);
  // 목록을 열었을 때만 용어 단위로 묶는다.
  const lensGroups = useMemo(
    () => (lensListOpen ? groupDictionaryLens(lens) : []),
    [lens, lensListOpen],
  );
  const duplicates = useMemo(
    () =>
      projection.blocks.flatMap((block) =>
        duplicateColumnNames(block.metadata.columns).map((issue) => ({
          ...issue,
          table: block.metadata.tableLogicalName || block.metadata.tablePhysicalName,
        })),
      ),
    [projection.blocks],
  );
  const instanceId = useId();
  const isDark = useDarkMode();
  const uri = `erd-unified-edit://${encodeURIComponent(diagramId)}/${encodeURIComponent(instanceId)}.dsl`;
  const changedBlocks = editing.blocks.filter(
    (block) => block.state.status !== 'CLEAN' || block.remotePending,
  );
  return (
    <section
      aria-label={t('erd.liveProjection.title')}
      data-testid="dsl-live-projection"
      data-editable={ready}
      data-status={projection.status}
      data-revision={projection.revision}
      className="flex h-full min-h-0 min-w-0 flex-col border-l bg-card text-foreground"
    >
      <div className="editor-meta-strip" role="status" aria-live="polite">
        <span>{t('erd.liveProjection.title')}</span>
        <span className="text-muted-foreground">
          {t(ready ? 'erd.unifiedEditing.editable' : 'erd.unifiedEditing.BLOCKED')}
        </span>
        {!changedBlocks.length && <span>{t('erd.unifiedEditing.CLEAN')}</span>}
        {lensSummary.columns > 0 && (
          <button
            type="button"
            className="rounded px-1 text-muted-foreground underline-offset-2 hover:bg-accent hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            data-testid="dsl-dictionary-lens-count"
            title={t('erd.dictionaryLens.summaryHint')}
            aria-label={t('erd.dictionaryLens.openList')}
            onClick={() => setLensListOpen(true)}
          >
            {t('erd.dictionaryLens.summary', {
              terms: lensSummary.terms,
              count: lensSummary.columns,
            })}
          </button>
        )}
      </div>
      {editing.recoveredCount > 0 && (
        <div
          role="status"
          data-testid="dsl-recovery-banner"
          className="banner-warm-surface flex items-center justify-between gap-2 border-b px-4 py-2 text-xs text-ink-secondary"
        >
          <span>{t('erd.unifiedEditing.recovered', { count: editing.recoveredCount })}</span>
          <Button size="sm" variant="outline" onClick={editing.discardRecovered}>
            {t('erd.unifiedEditing.discardRecovered')}
          </Button>
        </div>
      )}
      {duplicates.length > 0 && (
        <div
          role="note"
          className="banner-warm-surface border-b px-4 py-2 text-xs text-ink-secondary"
        >
          {t('erd.unifiedEditing.duplicateColumnNames', {
            count: duplicates.reduce((count, issue) => count + issue.columnIds.length, 0),
            names: duplicates.map((issue) => `${issue.table}: ${issue.name}`).join(', '),
          })}
        </div>
      )}
      {hasUnappliedSharedDraft && (
        <div
          role="note"
          className="banner-warm-surface border-b px-4 py-2 text-xs text-ink-secondary"
        >
          {t('erd.liveProjection.unappliedDraft')}
        </div>
      )}
      {projection.unsupportedNotices > 0 && (
        <div
          role="note"
          className="banner-warm-surface border-b px-4 py-2 text-xs text-ink-secondary"
        >
          {t('erd.liveProjection.unsupportedRelations', { count: projection.unsupportedNotices })}
        </div>
      )}
      <div className="max-h-40 shrink-0 overflow-y-auto" aria-live="polite">
        {changedBlocks.map((block) => {
          const hold = nameHoldOf(block.failure);
          return (
            <div
              key={block.base.tableId}
              data-testid="dsl-block-status"
              data-table-id={block.base.tableId}
              data-state={block.state.status}
              className="border-b px-4 py-2 text-xs text-muted-foreground"
            >
              <div className="flex flex-wrap items-center gap-2" role="status">
                <span>
                  {block.base.metadata.tableLogicalName || block.base.metadata.tablePhysicalName}
                </span>
                <span>
                  {t(
                    hold
                      ? `erd.unifiedEditing.${hold.kind}Status`
                      : `erd.unifiedEditing.${block.state.status}`,
                  )}
                </span>
                {block.remotePending && <span>{t('erd.unifiedEditing.remotePending')}</span>}
              </div>
              {block.state.blockedReason === 'entity-removed' && (
                <p role="note">{t('erd.unifiedEditing.entityRemoved')}</p>
              )}
              {hold && block.state.status !== 'CONFLICT' && (
                // 단어 등록 인라인 액션(P2)은 이 안내 옆에 둔다. 진입점은 useDslEditorCompletion의 기존 단어 등록 흐름.
                <p
                  role="note"
                  data-testid={
                    hold.kind === 'termLink' ? 'dsl-block-term-link' : 'dsl-block-unknown-term'
                  }
                >
                  {t(`erd.unifiedEditing.${hold.kind}Hold`, { names: hold.names })}
                </p>
              )}
              {block.failure &&
                !hold &&
                block.state.status !== 'CONFLICT' &&
                block.state.blockedReason !== 'entity-removed' && (
                  <p role="note">
                    {t(
                      block.failure.reasons.includes('not-ready')
                        ? 'erd.unifiedEditing.notReady'
                        : block.failure.reasons.includes('dictionary-linked')
                          ? 'erd.unifiedEditing.dictionaryLinked'
                          : block.failure.reasons.includes('dictionary-changed')
                            ? 'erd.unifiedEditing.dictionaryChanged'
                            : block.failure.status === 'invalid'
                              ? 'erd.unifiedEditing.invalid'
                              : 'erd.unifiedEditing.unsupported',
                    )}
                  </p>
                )}
              {block.state.status === 'CONFLICT' && (
                <div
                  role="group"
                  aria-label={t('erd.unifiedEditing.conflictTitle')}
                  data-testid="dsl-block-conflict"
                  className="mt-2 flex flex-col gap-2 text-foreground"
                >
                  <span>{t('erd.unifiedEditing.conflictTitle')}</span>
                  <ul className="list-inside list-disc">
                    {block.conflicts.map((conflict, index) => (
                      <li key={`${conflict.field}-${index}`}>
                        {t(`erd.unifiedEditing.fields.${conflict.field}`)}:{' '}
                        {String(conflict.localValue ?? '')} / {String(conflict.currentValue ?? '')}
                      </li>
                    ))}
                  </ul>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!ready}
                      aria-label={t('erd.unifiedEditing.applyMineFor', {
                        table: block.base.metadata.tablePhysicalName,
                      })}
                      onClick={() => editing.resolve(block.base.tableId, 'mine')}
                    >
                      {t('erd.unifiedEditing.applyMine')}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!ready}
                      aria-label={t('erd.unifiedEditing.keepRemoteFor', {
                        table: block.base.metadata.tablePhysicalName,
                      })}
                      onClick={() => editing.resolve(block.base.tableId, 'remote')}
                    >
                      {t('erd.unifiedEditing.keepRemote')}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="min-h-0 flex-1">
        <Editor
          path={uri}
          defaultLanguage={DSL_LANGUAGE_ID}
          beforeMount={registerDslLanguage}
          onMount={editing.onMount}
          theme={isDark ? 'vs-dark' : 'vs'}
          loading={<Spinner text={t('erd.liveProjection.hydrating')} />}
          options={{
            readOnly: !ready,
            domReadOnly: !ready,
            ariaLabel: t('erd.liveProjection.title'),
            fontFamily: 'IBM Plex Mono, monospace',
            automaticLayout: true,
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            wordWrap: 'off',
            contextmenu: false,
          }}
        />
      </div>
      <DictionaryLensListDialog
        open={lensListOpen}
        onOpenChange={setLensListOpen}
        groups={lensGroups}
        onFixTerm={
          ready
            ? (issue) => {
                setLensListOpen(false);
                setFixIssue(issue);
              }
            : undefined
        }
        onReveal={(issue) => editing.reveal(issue.tableId, issue.columnId)}
        onNavigateToTable={
          onNavigateToTable
            ? (issue) =>
                onNavigateToTable(
                  buildTableFocusRequest(
                    {
                      tablePhysicalName: issue.tablePhysicalName ?? '',
                      tableLogicalName: issue.tableLogicalName,
                    },
                    0,
                    0,
                  ),
                )
            : undefined
        }
      />
      <DictionaryLensTermFixDialog
        key={
          fixIssue ? `${fixIssue.logicalName}:${fixIssue.tableId}:${fixIssue.columnId}` : 'closed'
        }
        issue={fixIssue}
        onClose={() => setFixIssue(null)}
      />
      <Dialog open={lensDetail !== null} onOpenChange={(open) => !open && setLensDetail(null)}>
        <DialogContent data-testid="dsl-dictionary-lens-detail">
          <DialogHeader>
            <DialogTitle>
              {t('erd.dictionaryLens.detail.title', { logical: lensDetail?.logicalName ?? '' })}
            </DialogTitle>
            <DialogDescription>
              {lensDetail?.cause === 'dictionary'
                ? t('erd.dictionaryLens.detail.dictionary', {
                    logical: lensDetail.logicalName,
                    term: lensDetail.termPhysicalName ?? '',
                    composed: lensDetail.expectedName ?? '',
                    count: lensDetail.sameNameColumns,
                  })
                : lensDetail
                  ? t(
                      lensDetail.status === 'type-mismatch'
                        ? 'erd.dictionaryLens.detail.type'
                        : 'erd.dictionaryLens.detail.name',
                      {
                        logical: lensDetail.logicalName,
                        name: lensDetail.name,
                        expected: lensDetail.expectedName ?? '',
                        actual: lensDetail.actualType ?? '',
                        expectedType: lensDetail.expectedType ?? '',
                      },
                    )
                  : ''}
            </DialogDescription>
          </DialogHeader>
          {lensDetail?.cause === 'dictionary' && (
            <>
              <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                <li>{t('erd.dictionaryLens.detail.stepFix')}</li>
                <li>{t('erd.dictionaryLens.detail.stepImpact')}</li>
              </ul>
              {ready && (
                <div className="flex justify-end">
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      setFixIssue(lensDetail);
                      setLensDetail(null);
                    }}
                    data-testid="dsl-dictionary-lens-detail-fix"
                  >
                    {t('erd.dictionaryLens.detail.fix')}
                  </Button>
                </div>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>
      <QuickTermDialog
        open={quickTerm !== null}
        onOpenChange={(open) => {
          if (!open) setQuickTerm(null);
        }}
        initialLogicalName={quickTerm ?? ''}
        onApply={() => setQuickTerm(null)}
      />
      <QuickDomainDialog
        open={quickDomain !== null}
        onOpenChange={(open) => {
          if (!open) setQuickDomain(null);
        }}
        onCreated={() => setQuickDomain(null)}
        initialLogicalName={quickDomain ?? ''}
      />
    </section>
  );
}
