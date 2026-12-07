import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { DocumentRecoveryCopy } from '@/types/document';

interface DocumentRecoveryNoticeProps {
  className?: string;
  mode: 'markdown' | 'screen-spec';
  hasLiveDocument: boolean;
  hasPreviewCopy: boolean;
  serverCopy: DocumentRecoveryCopy | null;
  onDownloadPreview: () => void;
  onDownloadServerCopy: (content: string) => void;
  onRetryServerCopy: () => void;
}

export function DocumentRecoveryNotice({
  className,
  mode,
  hasLiveDocument,
  hasPreviewCopy,
  serverCopy,
  onDownloadPreview,
  onDownloadServerCopy,
  onRetryServerCopy,
}: DocumentRecoveryNoticeProps) {
  const { t, i18n } = useTranslation();
  const screenSpec = mode === 'screen-spec';
  const checkedCopy = serverCopy?.status === 'ready' ? serverCopy : null;
  const serverContent = checkedCopy?.content;
  const hasServerCopy = typeof serverContent === 'string';
  const serverReadFailed = serverCopy?.status === 'error';
  const canDownloadPreview = hasPreviewCopy && (hasLiveDocument || !hasServerCopy);

  const previewLabel = hasServerCopy
    ? 'documentRecovery.previewFromServer'
    : hasPreviewCopy
      ? 'documentRecovery.previewFromEarlierLoad'
      : 'documentRecovery.previewUnavailable';
  const previewDownloadLabel = screenSpec
    ? hasLiveDocument
      ? 'documentRecovery.downloadTabProjection'
      : 'documentRecovery.downloadEarlierProjection'
    : hasLiveDocument
      ? 'documentRecovery.downloadTabCopy'
      : 'documentRecovery.downloadEarlierCopy';

  return (
    <aside
      className={cn('space-y-2 rounded-md border border-border bg-card p-3 text-sm', className)}
      role="alert"
    >
      <p className="font-semibold">{t('documentRecovery.title')}</p>
      <p>{t('documentRecovery.instructions')}</p>
      {hasLiveDocument ? (
        <p>
          {t(screenSpec ? 'documentRecovery.projectionWarning' : 'documentRecovery.unsavedWarning')}
        </p>
      ) : (
        <p>{t(previewLabel)}</p>
      )}
      <p role="status">
        {checkedCopy
          ? t(
              hasServerCopy
                ? 'documentRecovery.serverReadAt'
                : 'documentRecovery.serverCopyMissingAt',
              {
                time: new Date(checkedCopy.checkedAt).toLocaleString(i18n.resolvedLanguage),
              },
            )
          : t(
              serverReadFailed
                ? 'documentRecovery.serverReadFailed'
                : 'documentRecovery.serverReading',
            )}
      </p>
      {screenSpec && canDownloadPreview && <p>{t('documentRecovery.projectionDescription')}</p>}
      <div className="flex flex-wrap gap-2">
        {canDownloadPreview && (
          <Button variant="outline" size="sm" onClick={onDownloadPreview}>
            {t(previewDownloadLabel)}
          </Button>
        )}
        {hasServerCopy && (
          <Button variant="outline" size="sm" onClick={() => onDownloadServerCopy(serverContent)}>
            {t('documentRecovery.downloadServerCopy')}
          </Button>
        )}
        {serverReadFailed && (
          <Button variant="outline" size="sm" onClick={onRetryServerCopy}>
            {t('documentRecovery.retryServerRead')}
          </Button>
        )}
      </div>
    </aside>
  );
}
