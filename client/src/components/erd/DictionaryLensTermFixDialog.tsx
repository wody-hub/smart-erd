import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';
import { fetchTerm, updateTerm } from '@/api/termApi';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { invalidateDictionaryEntryQueries } from '@/lib/dictionary-query-invalidation';
import { getErrorMessage, undefinedIfNotFound } from '@/lib/api-error';
import type { DictionaryLensIssue } from '@/lib/dictionary-lens';
import {
  buildTermFixDraft,
  planTermFixSave,
  validateTermPhysicalName,
} from '@/lib/dictionary-lens-fix';
import { useErdDictionary } from './ErdDictionaryContext';

/** 저장 직전 최신 용어와 달라 저장을 중단했음을 알리는 오류. */
class TermFixConflictError extends Error {
  constructor(readonly reason: 'missing' | 'changed') {
    super(`term fix aborted: ${reason}`);
  }
}

/** 용어 물리명 수정 팝업의 입력. */
interface DictionaryLensTermFixDialogProps {
  /** 고칠 사전 점검 항목(null이면 닫힘). 항목이 바뀌면 호출자가 key로 다시 마운트한다. */
  issue: DictionaryLensIssue | null;
  /** 닫기 */
  onClose: () => void;
}

/**
 * 사전 점검에서 찾은 "용어 물리명 ≠ 단어 조합"을 사전에서 바로 고치는 팝업.
 *
 * 용어 하나의 물리명만 바꾼다(논리명·도메인·설명은 그대로). 저장하면 사전이 바뀌고, 사전 변경을 감지한 기존 재조정이
 * 열려 있는 문서의 해당 컬럼 이름을 자동으로 갱신하므로, 영향 범위를 보여 주고 확인 체크를 받은 뒤에만 저장한다.
 *
 * @param props 고칠 항목과 닫기 핸들러
 * @returns 용어 수정 팝업
 */
export default function DictionaryLensTermFixDialog({
  issue,
  onClose,
}: DictionaryLensTermFixDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { teamId, setId, terms } = useErdDictionary();
  const draft = useMemo(() => (issue ? buildTermFixDraft(issue, terms) : null), [issue, terms]);
  /** 새 물리명 입력값(처음에는 단어 조합 제안값) */
  const [physicalName, setPhysicalName] = useState(draft?.suggestedPhysicalName ?? '');
  /** 영향 확인 체크 */
  const [confirmed, setConfirmed] = useState(false);

  const problem = draft
    ? validateTermPhysicalName(physicalName, draft.currentPhysicalName)
    : 'empty';
  const differsFromSuggestion =
    !!draft && !!draft.suggestedPhysicalName && physicalName.trim() !== draft.suggestedPhysicalName;

  const saveMutation = useMutation({
    mutationFn: async () => {
      // 서버의 용어 수정은 전체 교체라서, 캐시된 값이 아니라 저장 직전의 최신 용어를 기준으로 본문을 만든다.
      // 전체 목록(페이지 상한 대상) 대신 용어 상세 API로 읽는다. 삭제됐으면(404) undefined로 충돌 처리된다.
      const latest = await undefinedIfNotFound(fetchTerm(teamId, setId, draft!.termId));
      const plan = planTermFixSave(draft!, latest, physicalName);
      if (!plan.ok) throw new TermFixConflictError(plan.reason);
      return updateTerm(teamId, setId, draft!.termId, plan.payload);
    },
    onSuccess: () => {
      invalidateDictionaryEntryQueries(queryClient, teamId, setId, 'terms');
      toast.success(
        t('erd.dictionaryLens.fix.saved', {
          logical: draft?.logicalName ?? '',
          physical: physicalName.trim(),
        }),
      );
      onClose();
    },
    onError: (err) => {
      if (err instanceof TermFixConflictError) {
        // 낡은 점검 결과로 덮어쓰지 않고 사전을 다시 읽어 목록을 새로 만든다.
        invalidateDictionaryEntryQueries(queryClient, teamId, setId, 'terms');
        toast.error(t(`erd.dictionaryLens.fix.conflict.${err.reason}`));
        onClose();
        return;
      }
      toast.error(getErrorMessage(err, t('erd.dictionaryLens.fix.failed')));
    },
  });

  return (
    <Dialog open={issue !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-testid="dsl-dictionary-lens-fix">
        <DialogHeader>
          <DialogTitle>
            {t('erd.dictionaryLens.fix.title', { logical: issue?.logicalName ?? '' })}
          </DialogTitle>
          <DialogDescription>{t('erd.dictionaryLens.fix.intro')}</DialogDescription>
        </DialogHeader>

        {!draft ? (
          <p
            className="text-sm text-muted-foreground"
            data-testid="dsl-dictionary-lens-fix-missing"
          >
            {t('erd.dictionaryLens.fix.notFound')}
          </p>
        ) : (
          <div className="space-y-3">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
              <dt className="text-muted-foreground">{t('erd.dictionaryLens.fix.current')}</dt>
              <dd className="font-mono">{draft.currentPhysicalName}</dd>
              <dt className="text-muted-foreground">{t('erd.dictionaryLens.fix.suggested')}</dt>
              <dd className="font-mono">{draft.suggestedPhysicalName || '-'}</dd>
              <dt className="text-muted-foreground">{t('erd.dictionaryLens.fix.impact')}</dt>
              <dd>{t('erd.dictionaryLens.fix.impactValue', { count: draft.documentColumns })}</dd>
            </dl>

            <div className="space-y-1">
              <Label htmlFor="lens-fix-physical">{t('erd.dictionaryLens.fix.input')}</Label>
              <Input
                id="lens-fix-physical"
                value={physicalName}
                onChange={(event) => setPhysicalName(event.target.value)}
                className="font-mono"
                data-testid="dsl-dictionary-lens-fix-input"
              />
              {problem && problem !== 'empty' && (
                <p className="text-xs text-destructive" role="alert">
                  {t(`erd.dictionaryLens.fix.problem.${problem}`)}
                </p>
              )}
              {!problem && differsFromSuggestion && (
                <p className="text-xs text-erd-warning">
                  {t('erd.dictionaryLens.fix.notSuggested', {
                    suggested: draft.suggestedPhysicalName,
                  })}
                </p>
              )}
            </div>

            <div className="flex gap-2 rounded-md border border-border bg-muted/40 p-3 text-xs">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-erd-warning" />
              <p>{t('erd.dictionaryLens.fix.warning', { count: draft.documentColumns })}</p>
            </div>

            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1 h-4 w-4"
                checked={confirmed}
                onChange={(event) => setConfirmed(event.target.checked)}
                data-testid="dsl-dictionary-lens-fix-confirm"
              />
              <span>{t('erd.dictionaryLens.fix.confirm')}</span>
            </label>
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t('erd.dictionaryLens.fix.cancel')}
          </Button>
          <Button
            type="button"
            onClick={() => saveMutation.mutate()}
            disabled={!draft || problem !== null || !confirmed || saveMutation.isPending}
            data-testid="dsl-dictionary-lens-fix-save"
          >
            {t('erd.dictionaryLens.fix.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
