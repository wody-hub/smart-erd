import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { persistDiagramYdocSnapshot, saveDiagram } from '@/api/diagramApi';
import { useSeededDocumentProvider } from '@/collaboration/channel/document/use-seeded-document-provider';
import { useMarkdownDocumentRuntime } from '@/collaboration/channel/document/use-markdown-document-runtime';
import { useMarkdownRuntimeBootstrap } from '@/collaboration/channel/document/use-markdown-runtime-bootstrap';
import type { DocumentMutationSession } from '@/collaboration/core/session/document-mutation-session';
import { queryKeys } from '@/constants/query-keys';
import { parseMarkdownBuffer } from '@/lib/markdown';
import { buildSectionCommands } from '@/collaboration/plugins/markdown/markdown-section-projector';
import type { RemoteMutationInfo } from '@/components/collaboration/RemotePendingBanner';
import type { DiagramDetail } from '@/types/diagram';
import type { DocumentBootstrapPayload, DocumentRecoveryCopy } from '@/types/document';

interface UseMarkdownDocumentSessionParams {
  teamId: string;
  projectId: string;
  diagramId: string;
  documentDetail: DiagramDetail | undefined;
  documentBootstrap: DocumentBootstrapPayload | undefined;
}

interface UseMarkdownDocumentSessionResult {
  buffer: string;
  setEditorBuffer: (nextBuffer: string) => void;
  dirty: boolean;
  lastSavedAt: string | null;
  savePending: boolean;
  collaborationReady: boolean;
  hasLiveDocument: boolean;
  canEdit: boolean;
  collaborationError: boolean;
  recoveryRequired: boolean;
  recoveryCopy: DocumentRecoveryCopy | null;
  retryRecoveryCopy: () => void;
  handleSave: () => void;
  retryCollaborationSetup: () => void;
  documentMutationSession: DocumentMutationSession | null;
  /** 현재 편집 중인 section ID (마지막 section-update 커맨드 기준) */
  activeSectionId: string | undefined;
  /** 원격 pending mutation 정보 (null이면 배너 미표시) */
  remoteMutation: RemoteMutationInfo | null;
  /** 원격 pending mutation 수락 콜백 */
  onAcceptRemote: () => void;
  /** 원격 pending mutation 거절 콜백 */
  onRejectRemote: () => void;
}

/**
 * markdown 편집 버퍼와 Yjs collaboration runtime을 조합한다.
 */
export function useMarkdownDocumentSession({
  teamId,
  projectId,
  diagramId,
  documentDetail,
  documentBootstrap,
}: UseMarkdownDocumentSessionParams): UseMarkdownDocumentSessionResult {
  const queryClient = useQueryClient();
  const { t } = useTranslation();

  /** 현재 editor buffer */
  const [buffer, setBuffer] = useState('');
  /** 마지막 저장 완료 기준 buffer */
  const [lastSavedBuffer, setLastSavedBuffer] = useState('');
  /** 마지막 저장 시각 */
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  /** malformed snapshot 복구를 content revision별로 1회만 수행한다 */
  const repairedSnapshotSignatureRef = useRef<string | null>(null);
  /** 이전 body 텍스트 — section-aware 커맨드 발행용 (render 유발 방지를 위해 ref 사용) */
  const prevBodyRef = useRef<string>('');
  /** collaborationReady의 ref 미러 — useEffect 클로저 내에서 최신 값 참조용 */
  const collaborationReadyRef = useRef(false);
  /** 현재 편집 중인 section ID (마지막 section-update 커맨드 기준) */
  const [activeSectionId, setActiveSectionId] = useState<string | undefined>(undefined);
  /** 원격 pending mutation 정보 */
  const [remoteMutation, setRemoteMutation] = useState<RemoteMutationInfo | null>(null);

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
  } = useMarkdownRuntimeBootstrap(
    documentDetail,
    documentBootstrap,
    JSON.stringify([teamId, projectId, diagramId]),
  );

  const dirty = buffer !== lastSavedBuffer;

  const {
    collaborationReady,
    collaborationError,
    canEdit,
    canWriteNow,
    hasLiveDocument,
    recoveryRequired,
    recoveryCopy,
    retryRecoveryCopy,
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
    onInitialSync: () => {
      if (!sharedDocumentEngine) return;
      const syncedBuffer = documentAdapter.serializeBuffer(sharedDocumentEngine.getDocument());
      prevBodyRef.current = parseMarkdownBuffer(syncedBuffer).body.replace(/\r\n/g, '\n');
      collaborationReadyRef.current = true;
      setBuffer(syncedBuffer);
    },
  });
  const {
    documentMutationSession,
    documentCheckpointReader,
    subscribeDocumentChanges,
    readSerializedBuffer,
  } = useMarkdownDocumentRuntime({
    documentDetail,
    resolvedSessionBootstrap,
    sharedDocumentEngine,
    snapshotCodec,
    documentAdapter,
    canWriteNow,
  });

  useEffect(() => {
    if (!documentDetail) {
      return;
    }
    if (buffer !== lastSavedBuffer) {
      return;
    }
    const nextBuffer = documentDetail.content ?? '';
    setBuffer(nextBuffer);
    setLastSavedBuffer(nextBuffer);
    setLastSavedAt(documentDetail.updatedAt ?? null);
  }, [buffer, documentDetail, lastSavedBuffer]);

  useEffect(() => {
    if (!subscribeDocumentChanges) {
      return;
    }
    return subscribeDocumentChanges((event) => {
      const serialized = readSerializedBuffer();
      prevBodyRef.current = parseMarkdownBuffer(serialized).body.replace(/\r\n/g, '\n');
      setBuffer(serialized);

      // 원격 변경 감지 시 remoteMutation 설정 (D-07/D-08 배너 연동)
      // 초기 sync (Y.Doc handoff)의 remote event는 무시 — collaborationReady 이전의 remote는 초기 데이터 로드
      if (event.origin.source === 'remote' && collaborationReadyRef.current) {
        const scope = event.affectedScopes[0];
        const sectionId = scope?.id !== 'root' ? scope?.id : undefined;
        setRemoteMutation({
          key: sectionId ? 'markdown:section-update' : 'markdown:body-replace',
          payload: sectionId ? { sectionId } : undefined,
        });
      }
    });
  }, [readSerializedBuffer, subscribeDocumentChanges]);

  useEffect(() => {
    if (
      !teamId ||
      !projectId ||
      !diagramId ||
      !documentDetail ||
      !documentBootstrap?.snapshotAvailable ||
      !sharedDocumentEngine ||
      !snapshotCodec ||
      !canEdit ||
      !canWriteNow()
    ) {
      return;
    }

    const repairSignature = `${diagramId}:${documentDetail.contentRevision}`;
    if (repairedSnapshotSignatureRef.current === repairSignature) {
      return;
    }

    const persistedFrontmatter = parseMarkdownBuffer(documentDetail.content ?? '').frontmatter;
    const currentFrontmatter = documentAdapter.readFrontmatter(sharedDocumentEngine.getDocument());
    const currentHasMalformedPlaceholder = hasMalformedFrontmatterPlaceholder(currentFrontmatter);
    const persistedHasMalformedPlaceholder =
      hasMalformedFrontmatterPlaceholder(persistedFrontmatter);
    if (!currentHasMalformedPlaceholder || persistedHasMalformedPlaceholder) {
      return;
    }

    repairedSnapshotSignatureRef.current = repairSignature;
    documentAdapter.replaceBuffer(
      sharedDocumentEngine.getDocument(),
      documentDetail.content ?? '',
      'bootstrap-repair',
    );
    setBuffer(readSerializedBuffer());
    if (!canWriteNow()) return;
    void persistDiagramYdocSnapshot(
      teamId,
      projectId,
      diagramId,
      documentDetail.contentRevision,
      snapshotCodec.encodeForPersistence(sharedDocumentEngine.exportSnapshot()),
    ).catch((error) => {
      console.warn('[useMarkdownDocumentSession] markdown snapshot repair failed', error);
    });
  }, [
    canEdit,
    canWriteNow,
    diagramId,
    documentAdapter,
    documentBootstrap?.snapshotAvailable,
    documentDetail,
    projectId,
    readSerializedBuffer,
    sharedDocumentEngine,
    snapshotCodec,
    teamId,
  ]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!canEdit || !canWriteNow()) throw new Error(t('markdown.toast.saveFailed'));
      // editor buffer를 content artifact로 직접 사용한다.
      // frontmatter가 YAML invalid 상태일 때 Y.Doc serialization은 이전 frontmatter를 복원하므로,
      // 사용자 편집 내용을 보존하기 위해 항상 editor buffer를 우선한다.
      const contentToPersist = buffer;
      const latestCheckpoint = documentCheckpointReader?.getLatestCheckpoint() ?? null;
      if (!canWriteNow()) throw new Error(t('markdown.toast.saveFailed'));
      return {
        contentToPersist,
        result: await saveDiagram(
          teamId,
          projectId,
          diagramId,
          contentToPersist,
          latestCheckpoint?.snapshot ?? null,
        ),
      };
    },
    onSuccess: ({ contentToPersist, result }) => {
      queryClient.setQueryData<DiagramDetail | undefined>(
        queryKeys.diagrams.detail(teamId, projectId, diagramId),
        (current) =>
          current
            ? {
                ...current,
                content: contentToPersist,
                updatedAt: result.updatedAt,
                contentRevision: result.contentRevision,
                hasYdocSnapshot: result.hasYdocSnapshot,
                snapshotRevision: result.snapshotRevision,
                snapshotUpdatedAt: result.snapshotUpdatedAt,
              }
            : current,
      );
      queryClient.setQueryData<DocumentBootstrapPayload | undefined>(
        bootstrapQueryKey,
        (currentBootstrap) =>
          currentBootstrap
            ? {
                ...currentBootstrap,
                revision: result.snapshotRevision ?? result.contentRevision,
                snapshotAvailable: result.hasYdocSnapshot,
              }
            : currentBootstrap,
      );
      void queryClient.invalidateQueries({
        queryKey: queryKeys.diagrams.byProject(teamId, projectId),
      });
      void queryClient.invalidateQueries({
        queryKey: bootstrapQueryKey,
        exact: true,
      });
      setLastSavedBuffer(contentToPersist);
      setLastSavedAt(result.updatedAt);
      toast.success(t('markdown.toast.saved'));
    },
    onError: () => toast.error(t('markdown.toast.saveFailed')),
  });

  const setEditorBuffer = useCallback(
    (nextBuffer: string) => {
      if (!documentMutationSession?.enabled || !canEdit || !canWriteNow()) {
        return;
      }
      const prevBody = prevBodyRef.current;
      const nextBody = parseMarkdownBuffer(nextBuffer).body.replace(/\r\n/g, '\n');
      const commands = buildSectionCommands(prevBody, nextBody, nextBuffer);
      prevBodyRef.current = nextBody;

      // activeSectionId 추적: 마지막 section-update 커맨드의 sectionId
      const lastCommand = commands[commands.length - 1];
      if (lastCommand?.key === 'markdown:section-update') {
        setActiveSectionId(lastCommand.payload.sectionId);
      } else if (lastCommand?.key === 'markdown:body-replace') {
        setActiveSectionId(undefined);
      }

      for (const command of commands) {
        documentMutationSession.emitCommand(command, {
          origin: {
            source: 'local',
          },
        });
      }
    },
    [canEdit, canWriteNow, documentMutationSession],
  );

  /** 원격 pending mutation 수락 — Yjs가 이미 자동 병합하므로 배너 닫기만 수행 */
  const onAcceptRemote = useCallback(() => {
    setRemoteMutation(null);
  }, []);

  /** 원격 pending mutation 거절 — Yjs CRDT 특성상 undo 불가, 배너 닫기만 수행 */
  const onRejectRemote = useCallback(() => {
    setRemoteMutation(null);
  }, []);

  const savedRecoveryContent = recoveryCopy?.status === 'ready' ? recoveryCopy.content : null;
  const displayedBuffer =
    recoveryRequired && !hasLiveDocument
      ? (savedRecoveryContent ?? documentDetail?.content ?? '')
      : buffer;

  return {
    buffer: displayedBuffer,
    setEditorBuffer,
    dirty,
    lastSavedAt,
    savePending: saveMutation.isPending,
    collaborationReady,
    hasLiveDocument,
    canEdit,
    collaborationError,
    recoveryRequired,
    recoveryCopy,
    retryRecoveryCopy,
    handleSave: () => {
      if (canEdit && canWriteNow()) saveMutation.mutate();
    },
    retryCollaborationSetup,
    documentMutationSession: canEdit ? documentMutationSession : null,
    activeSectionId,
    remoteMutation,
    onAcceptRemote,
    onRejectRemote,
  };
}

function hasMalformedFrontmatterPlaceholder(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some((entryValue) => hasMalformedFrontmatterPlaceholder(entryValue));
  }
  if (!value || typeof value !== 'object') {
    return false;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  return entries.some(([, entryValue]) => hasMalformedFrontmatterPlaceholder(entryValue));
}
