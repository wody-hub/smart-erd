import { useMemo } from 'react';
import * as Y from 'yjs';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { persistDiagramYdocSnapshot } from '@/api/diagramApi';
import { useSeededDocumentProvider } from '@/collaboration/channel/document/use-seeded-document-provider';
import { ScreenSpecDocumentMutationApplier } from '@/collaboration/plugins/screen-spec/screen-spec-document-mutation-applier';
import { useScreenDesignDocumentRuntime } from '@/collaboration/channel/document/use-screen-design-document-runtime';
import { useScreenDesignRuntimeBootstrap } from '@/collaboration/channel/document/use-screen-design-runtime-bootstrap';
import type { DocumentCheckpointReader } from '@/collaboration/core/contracts/document-checkpoint';
import type { DocumentMutationSession } from '@/collaboration/core/session/document-mutation-session';
import { YjsSharedDocumentEngine } from '@/collaboration/core/engines/yjs-shared-document-engine';
import { queryKeys } from '@/constants/query-keys';
import { getErrorMessage } from '@/lib/api-error';
import type { DiagramDetail } from '@/types/diagram';
import type { DocumentChangeSummary } from '@/types/collaboration';
import type { DocumentBootstrapPayload, DocumentRecoveryCopy } from '@/types/document';
import {
  readScreenDesignDocument,
  SCREEN_DESIGN_INITIAL_SCREEN_ID,
  type ScreenDesignDocumentSnapshot,
} from './screen-design-document';
import { resolveScreenDesignFramePreset } from './screen-design-frame-presets';

interface UseScreenDesignSessionParams {
  teamId: string;
  projectId: string;
  diagramId: string;
  documentDetail: DiagramDetail | undefined;
  documentBootstrap: DocumentBootstrapPayload | undefined;
}

interface UseScreenDesignSessionResult {
  collaborationReady: boolean;
  canEdit: boolean;
  canWriteNow: () => boolean;
  previewDocument: ScreenDesignDocumentSnapshot | null;
  collaborationError: boolean;
  recoveryRequired: boolean;
  recoveryCopy: DocumentRecoveryCopy | null;
  retryRecoveryCopy: () => void;
  hasLiveDocument: boolean;
  retryCollaborationSetup: () => void;
  savePending: boolean;
  handleSave: () => void;
  sharedDocumentEngine: YjsSharedDocumentEngine | null;
  documentMutationSession: DocumentMutationSession | null;
  documentCheckpointReader: DocumentCheckpointReader | null;
  projectionVersion: number;
  lastDocumentChangeSummary: DocumentChangeSummary | null;
}

/**
 * 화면기획 문서의 최소 협업 세션을 조립한다.
 *
 * @param params 화면기획 협업 세션 파라미터
 * @returns 협업 준비 상태와 runtime 의존성
 */
export function useScreenDesignSession({
  teamId,
  projectId,
  diagramId,
  documentDetail,
  documentBootstrap,
}: UseScreenDesignSessionParams): UseScreenDesignSessionResult {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const bootstrapQueryKey = useMemo(
    () => queryKeys.diagrams.bootstrap(teamId, projectId, diagramId),
    [diagramId, projectId, teamId],
  );
  const {
    collaborationBootstrap,
    resolvedSessionBootstrap,
    sharedDocumentEngine,
    snapshotCodec,
    documentAdapter,
  } = useScreenDesignRuntimeBootstrap(
    documentDetail,
    documentBootstrap,
    JSON.stringify([teamId, projectId, diagramId]),
  );

  const {
    collaborationReady,
    collaborationError,
    canEdit,
    canWriteNow,
    hasLiveDocument,
    recoveryRequired,
    recoveryCopy,
    retryRecoveryCopy,
    viewerPreview,
    retryCollaborationSetup,
  } = useSeededDocumentProvider({
    teamId,
    projectId,
    diagramId,
    bootstrap: documentBootstrap,
    contentBootstrap: collaborationBootstrap,
    sharedDocumentEngine,
    snapshotCodec,
    documentAdapter,
    initializeSeed: (doc) => {
      const { screens } = readScreenDesignDocument(doc, { ensureStructure: false });
      if (screens.length > 0) return;

      const { width, height } = resolveScreenDesignFramePreset('desktop');
      const applier = new ScreenSpecDocumentMutationApplier(new YjsSharedDocumentEngine(doc));
      applier.apply({
        key: 'screen:add',
        payload: {
          screenId: SCREEN_DESIGN_INITIAL_SCREEN_ID,
          name: t('screenSpec.screen.defaultName', { index: 1 }),
          width,
          height,
        },
        affectedScopes: [],
      });
    },
  });
  const {
    documentMutationSession,
    documentCheckpointReader,
    projectionVersion,
    lastDocumentChangeSummary,
  } = useScreenDesignDocumentRuntime({
    documentDetail,
    resolvedSessionBootstrap,
    sharedDocumentEngine,
    snapshotCodec,
    documentAdapter,
    canWriteNow,
  });
  const showStoredPreview = viewerPreview || (recoveryRequired && !hasLiveDocument);
  const serverRecoveryContent =
    recoveryCopy?.status === 'ready' ? (recoveryCopy.content ?? undefined) : undefined;
  const previewDocument = useMemo(() => {
    if (!showStoredPreview || !collaborationBootstrap) return null;

    const doc = new Y.Doc();
    try {
      const previewBootstrap =
        serverRecoveryContent === undefined
          ? collaborationBootstrap
          : { ...collaborationBootstrap, content: serverRecoveryContent };
      documentAdapter.applyBootstrapToDoc(doc, previewBootstrap, 'bootstrap');
      return readScreenDesignDocument(doc, { ensureStructure: false });
    } finally {
      doc.destroy();
    }
  }, [collaborationBootstrap, documentAdapter, serverRecoveryContent, showStoredPreview]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (
        !canEdit ||
        !canWriteNow() ||
        !documentDetail ||
        !sharedDocumentEngine ||
        !snapshotCodec
      ) {
        throw new Error(t('screenSpec.toast.saveUnavailable'));
      }
      const snapshot =
        documentCheckpointReader?.getLatestCheckpoint().snapshot ??
        snapshotCodec.encodeForPersistence(sharedDocumentEngine.exportSnapshot());
      if (!canWriteNow()) throw new Error(t('screenSpec.toast.saveUnavailable'));
      await persistDiagramYdocSnapshot(
        teamId,
        projectId,
        diagramId,
        documentDetail.contentRevision,
        snapshot,
      );
    },
    onSuccess: () => {
      queryClient.setQueryData<DiagramDetail | undefined>(
        queryKeys.diagrams.detail(teamId, projectId, diagramId),
        (current) =>
          current
            ? {
                ...current,
                hasYdocSnapshot: true,
              }
            : current,
      );
      queryClient.setQueryData<DocumentBootstrapPayload | undefined>(
        bootstrapQueryKey,
        (currentBootstrap) =>
          currentBootstrap
            ? {
                ...currentBootstrap,
                snapshotAvailable: true,
              }
            : currentBootstrap,
      );
      void queryClient.invalidateQueries({
        queryKey: queryKeys.diagrams.detail(teamId, projectId, diagramId),
        exact: true,
      });
      void queryClient.invalidateQueries({
        queryKey: bootstrapQueryKey,
        exact: true,
      });
      toast.success(t('screenSpec.toast.saved'));
    },
    onError: (error) => {
      toast.error(getErrorMessage(error, t('screenSpec.toast.saveFailed')));
    },
  });

  return {
    collaborationReady,
    collaborationError,
    recoveryRequired,
    recoveryCopy,
    retryRecoveryCopy,
    hasLiveDocument,
    canEdit,
    canWriteNow,
    previewDocument,
    retryCollaborationSetup,
    savePending: saveMutation.isPending,
    handleSave: () => {
      if (canEdit && canWriteNow()) saveMutation.mutate();
    },
    sharedDocumentEngine,
    documentMutationSession: canEdit ? documentMutationSession : null,
    documentCheckpointReader,
    projectionVersion,
    lastDocumentChangeSummary,
  };
}
