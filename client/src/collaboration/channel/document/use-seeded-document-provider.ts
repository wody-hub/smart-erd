import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import { useQueryClient } from '@tanstack/react-query';
import {
  fetchDiagram,
  fetchDiagramBootstrap,
  persistDiagramYdocSnapshot,
  requestWsTicket,
} from '@/api/diagramApi';
import { YjsProvider } from '@/collaboration/YjsProvider';
import type { YjsSharedDocumentEngine } from '@/collaboration/core/engines/yjs-shared-document-engine';
import type { DocumentSnapshotCodec } from '@/collaboration/core/contracts/document-snapshot-codec';
import type { YjsDocumentAdapter } from '@/collaboration/yjs/yjs-document-adapter';
import { queryKeys } from '@/constants/query-keys';
import { useTeamRole } from '@/hooks/useTeamRole';
import type { DocumentBootstrapPayload, DocumentRecoveryCopy } from '@/types/document';

const SEED_REQUEST_TIMEOUT_MS = 15_000;
// Supported content-only saves advance the content revision when clearing the snapshot.
const INITIAL_CONTENT_REVISION = '1';
const VIEWER_SNAPSHOT_CHECK_INITIAL_MS = 5_000;
const VIEWER_SNAPSHOT_CHECK_MAX_MS = 30_000;
const BOOTSTRAP_REQUEST_TIMEOUT_MS = 5_000;
const RECOVERY_COPY_TIMEOUT_MS = 5_000;

interface SeededDocumentProviderOptions<TBootstrap> {
  teamId: string;
  projectId: string;
  diagramId: string;
  bootstrap: DocumentBootstrapPayload | undefined;
  contentBootstrap: TBootstrap | null;
  sharedDocumentEngine: YjsSharedDocumentEngine | null;
  snapshotCodec: DocumentSnapshotCodec | null;
  documentAdapter: YjsDocumentAdapter<TBootstrap>;
  initializeSeed?: (doc: Y.Doc) => void;
  onInitialSync?: () => void;
}

interface SeedAttempt {
  key: string;
  engine: YjsSharedDocumentEngine;
  activity: { current: boolean };
  result: Promise<Awaited<ReturnType<typeof refreshDocument>> | null>;
}

interface ConnectionScope {
  key: string;
  engine: YjsSharedDocumentEngine;
}

/**
 * Refresh the snapshot decision and its source content together.
 *
 * @param teamId Team identifier
 * @param projectId Project identifier
 * @param diagramId Document identifier
 * @returns Current bootstrap and document detail
 */
function refreshDocument(teamId: string, projectId: string, diagramId: string) {
  return Promise.all([
    fetchDiagramBootstrap(teamId, projectId, diagramId),
    fetchDiagram(teamId, projectId, diagramId),
  ]);
}

/**
 * Resolve the seed election before connecting the live document. Only the server
 * handoff establishes the CRDT history that editors may use.
 *
 * @param options Document identifiers and collaboration runtime
 * @returns Collaboration readiness, edit access, and retry action
 */
export function useSeededDocumentProvider<TBootstrap extends { contentRevision: string }>(
  options: SeededDocumentProviderOptions<TBootstrap>,
) {
  const { teamId, projectId, diagramId, sharedDocumentEngine, snapshotCodec } = options;
  const {
    role,
    canEdit: hasWriteAccess,
    isError: roleError,
    refetch: refetchRole,
  } = useTeamRole(teamId);
  const queryClient = useQueryClient();
  const [retryCount, setRetryCount] = useState(0);
  const key = JSON.stringify([teamId, projectId, diagramId, retryCount, role]);
  const documentKey = JSON.stringify([teamId, projectId, diagramId]);
  const [recoveryCopyAttempt, setRecoveryCopyAttempt] = useState(0);
  const [recoveryRead, setRecoveryRead] = useState<
    (ConnectionScope & { attempt: number; copy: DocumentRecoveryCopy }) | null
  >(null);
  const [initializedEngine, setInitializedEngine] = useState<YjsSharedDocumentEngine | null>(null);
  const [connection, setConnection] = useState<
    (ConnectionScope & { status: 'syncing' | 'synced' | 'error' }) | null
  >(null);
  const seedAttempt = useRef<SeedAttempt | null>(null);
  const initializedEngineRef = useRef<YjsSharedDocumentEngine | null>(null);
  const observedSnapshotEngine = useRef<YjsSharedDocumentEngine | null>(null);
  const recoveryEngineRef = useRef<YjsSharedDocumentEngine | null>(null);
  const [recoveryEngine, setRecoveryEngine] = useState<YjsSharedDocumentEngine | null>(null);
  const providerRef = useRef<(ConnectionScope & { provider: YjsProvider }) | null>(null);
  const writeScopeRef = useRef<ConnectionScope | null>(null);
  const pendingEngines = useRef(new WeakSet<YjsSharedDocumentEngine>());
  const optionsRef = useRef(options);
  const hasLiveDocument = !!sharedDocumentEngine && initializedEngine === sharedDocumentEngine;
  const snapshotMissingAfterSave =
    !!sharedDocumentEngine &&
    options.bootstrap?.snapshotAvailable === false &&
    (options.bootstrap.revision !== INITIAL_CONTENT_REVISION ||
      (!!options.contentBootstrap &&
        options.contentBootstrap.contentRevision !== INITIAL_CONTENT_REVISION) ||
      observedSnapshotEngine.current === sharedDocumentEngine);
  const recoveryRequired =
    !!sharedDocumentEngine && (recoveryEngine === sharedDocumentEngine || snapshotMissingAfterSave);
  const recoveryCopy: DocumentRecoveryCopy | null = !recoveryRequired
    ? null
    : recoveryRead?.key === documentKey &&
        recoveryRead.engine === sharedDocumentEngine &&
        recoveryRead.attempt === recoveryCopyAttempt
      ? recoveryRead.copy
      : { status: 'loading' };
  const viewerPreview =
    role === 'VIEWER' &&
    options.bootstrap?.snapshotAvailable === false &&
    !!options.contentBootstrap &&
    !hasLiveDocument &&
    !recoveryRequired;
  const hasBootstrap = !!options.bootstrap && !!options.contentBootstrap;

  useLayoutEffect(() => {
    if (!sharedDocumentEngine || !hasWriteAccess || recoveryRequired || roleError) return;
    writeScopeRef.current = { key, engine: sharedDocumentEngine };
    return () => {
      writeScopeRef.current = null;
    };
  }, [hasWriteAccess, key, recoveryRequired, roleError, sharedDocumentEngine]);

  const canWriteNow = useCallback(() => {
    const scope = writeScopeRef.current;
    const active = providerRef.current;
    return (
      !!scope &&
      scope.key === key &&
      scope.engine === sharedDocumentEngine &&
      recoveryEngineRef.current !== scope.engine &&
      active?.key === scope.key &&
      active.engine === scope.engine &&
      active.provider.isSocketOpen() &&
      active.provider.isSynced()
    );
  }, [key, sharedDocumentEngine]);

  useEffect(() => {
    optionsRef.current = options;
  }, [options]);

  const requireManualRecovery = useCallback((engine: YjsSharedDocumentEngine) => {
    recoveryEngineRef.current = engine;
    setRecoveryEngine(engine);
  }, []);

  useEffect(() => {
    if (!sharedDocumentEngine) return;
    if (options.bootstrap?.snapshotAvailable) observedSnapshotEngine.current = sharedDocumentEngine;
    if (snapshotMissingAfterSave) requireManualRecovery(sharedDocumentEngine);
  }, [
    options.bootstrap?.snapshotAvailable,
    requireManualRecovery,
    sharedDocumentEngine,
    snapshotMissingAfterSave,
  ]);

  useEffect(() => {
    if (!recoveryRequired || !sharedDocumentEngine || !teamId || !projectId || !diagramId) {
      return;
    }

    const controller = new AbortController();
    const scope = { key: documentKey, engine: sharedDocumentEngine, attempt: recoveryCopyAttempt };
    /** Keep the recovery read separate from the live engine and the existing detail query. */
    const publish = (copy: DocumentRecoveryCopy) => setRecoveryRead({ ...scope, copy });
    const timeout = setTimeout(() => {
      controller.abort();
      publish({ status: 'error' });
    }, RECOVERY_COPY_TIMEOUT_MS);
    void fetchDiagram(teamId, projectId, diagramId, {
      signal: controller.signal,
      timeout: RECOVERY_COPY_TIMEOUT_MS,
    })
      .then(
        (detail) => {
          if (!controller.signal.aborted) {
            publish({ status: 'ready', content: detail.content, checkedAt: Date.now() });
          }
        },
        () => {
          if (!controller.signal.aborted) publish({ status: 'error' });
        },
      )
      .finally(() => clearTimeout(timeout));
    return () => {
      controller.abort();
      clearTimeout(timeout);
    };
  }, [
    diagramId,
    documentKey,
    projectId,
    recoveryCopyAttempt,
    recoveryRequired,
    sharedDocumentEngine,
    teamId,
  ]);

  useEffect(() => {
    if (!viewerPreview || roleError || !teamId || !projectId || !diagramId) return;

    const controller = new AbortController();
    let delay = VIEWER_SNAPSHOT_CHECK_INITIAL_MS;
    /** Check only the bootstrap metadata while waiting for an editor to seed. */
    const check = async () => {
      try {
        const latest = await fetchDiagramBootstrap(teamId, projectId, diagramId, {
          signal: controller.signal,
          timeout: BOOTSTRAP_REQUEST_TIMEOUT_MS,
        });
        if (controller.signal.aborted) return;
        if (latest.snapshotAvailable || latest.revision !== INITIAL_CONTENT_REVISION) {
          queryClient.setQueryData(
            queryKeys.diagrams.bootstrap(teamId, projectId, diagramId),
            latest,
          );
          return;
        }
      } catch {
        // Keep the local preview through transient read failures.
      }
      if (controller.signal.aborted) return;
      delay = Math.min(delay * 2, VIEWER_SNAPSHOT_CHECK_MAX_MS);
      timer = setTimeout(check, delay);
    };
    let timer = setTimeout(check, delay);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [diagramId, projectId, queryClient, roleError, teamId, viewerPreview]);

  useEffect(() => {
    if (
      !teamId ||
      !projectId ||
      !diagramId ||
      !role ||
      roleError ||
      !hasBootstrap ||
      !sharedDocumentEngine ||
      !snapshotCodec ||
      recoveryRequired ||
      viewerPreview
    ) {
      return;
    }

    const { bootstrap, contentBootstrap, documentAdapter, initializeSeed } = optionsRef.current;
    if (!bootstrap || !contentBootstrap) return;

    let cancelled = false;
    let provider: YjsProvider | null = null;
    const scope = { key, engine: sharedDocumentEngine };
    const enginesWithPendingChanges = pendingEngines.current;
    /** Stop automatic collaboration recovery for this document, including across local role changes. */
    const markRecovery = () => {
      if (!cancelled) requireManualRecovery(sharedDocumentEngine);
    };
    setConnection({ ...scope, status: 'syncing' });
    /** Apply a state transition only while this effect owns the document connection. */
    const updateConnection = (status: 'syncing' | 'synced' | 'error') => {
      if (!cancelled) setConnection({ ...scope, status });
    };

    /** Connect a provider to the already selected live document. */
    const connect = () => {
      if (cancelled || recoveryEngineRef.current === sharedDocumentEngine) return;

      provider = new YjsProvider(sharedDocumentEngine.getDocument(), {
        diagramId,
        getTicket: () => requestWsTicket(diagramId),
        readOnly: !hasWriteAccess,
        requiresSnapshot: true,
        checkStoredSnapshot: async (signal) => {
          const latest = await fetchDiagramBootstrap(teamId, projectId, diagramId, {
            signal,
            timeout: BOOTSTRAP_REQUEST_TIMEOUT_MS,
          });
          return latest.snapshotAvailable;
        },
        hasPendingLocalChanges:
          hasWriteAccess && enginesWithPendingChanges.has(sharedDocumentEngine),
      });
      if (hasWriteAccess) enginesWithPendingChanges.delete(sharedDocumentEngine);
      providerRef.current = { ...scope, provider };
      provider.onHandoffRecoveryRequired = markRecovery;
      provider.onSyncStateChange = (synced) => {
        if (cancelled || recoveryEngineRef.current === sharedDocumentEngine) return;
        if (synced && initializedEngineRef.current !== sharedDocumentEngine) {
          initializedEngineRef.current = sharedDocumentEngine;
          optionsRef.current.onInitialSync?.();
          setInitializedEngine(sharedDocumentEngine);
        }
        updateConnection(synced ? 'synced' : 'syncing');
      };
      provider.onInitializationDelayed = () => updateConnection('error');
      provider.onConnectionStatusChange = (status) => {
        if (status === 'disconnected') updateConnection('error');
      };
      provider.onConnectionIssueDetected = (issue) => {
        updateConnection(issue ? 'error' : 'syncing');
      };
      provider.connect();
    };

    /**
     * Resolve a seed attempt against current server metadata.
     *
     * @param activity Whether an effect still owns this attempt
     * @returns Fresh query values when recovery required another read
     */
    const prepare = async (activity: SeedAttempt['activity']) => {
      if (!hasWriteAccess || initializedEngineRef.current === sharedDocumentEngine) return null;
      const refreshed = retryCount > 0 ? await refreshDocument(teamId, projectId, diagramId) : null;
      if (
        !activity.current ||
        writeScopeRef.current?.key !== key ||
        recoveryEngineRef.current === sharedDocumentEngine
      ) {
        throw new Error('Snapshot setup cancelled');
      }
      if (refreshed?.[0].snapshotAvailable ?? bootstrap.snapshotAvailable) return refreshed;

      const seedBootstrap = refreshed
        ? {
            ...contentBootstrap,
            content: refreshed[1].content,
            contentRevision: refreshed[1].contentRevision,
          }
        : contentBootstrap;
      if (
        (refreshed?.[0] ?? bootstrap).revision !== INITIAL_CONTENT_REVISION ||
        seedBootstrap.contentRevision !== INITIAL_CONTENT_REVISION
      ) {
        return refreshed;
      }
      const seedDoc = new Y.Doc();
      let seedSnapshot: Uint8Array;
      try {
        documentAdapter.applyBootstrapToDoc(seedDoc, seedBootstrap, 'bootstrap');
        initializeSeed?.(seedDoc);
        seedSnapshot = snapshotCodec.encodeForPersistence(
          documentAdapter.extractFullStateUpdate(seedDoc),
        );
      } finally {
        seedDoc.destroy();
      }

      try {
        const persisted = await persistDiagramYdocSnapshot(
          teamId,
          projectId,
          diagramId,
          seedBootstrap.contentRevision,
          seedSnapshot,
          { persistOnlyIfMissing: true, timeout: SEED_REQUEST_TIMEOUT_MS },
        );
        if (persisted) return refreshed;
      } catch {
        // A lost response can follow a successful commit. Confirm via a fresh read.
      }

      if (!activity.current) throw new Error('Snapshot setup cancelled');
      const winner = await refreshDocument(teamId, projectId, diagramId);
      if (!winner[0].snapshotAvailable) {
        if (
          winner[0].revision !== INITIAL_CONTENT_REVISION ||
          winner[1].contentRevision !== INITIAL_CONTENT_REVISION
        ) {
          return winner;
        }
        throw new Error('Snapshot initialization did not persist');
      }
      return winner;
    };

    let attempt = seedAttempt.current;
    if (attempt?.key !== key || attempt.engine !== sharedDocumentEngine) {
      const activity = { current: true };
      attempt = { key, engine: sharedDocumentEngine, activity, result: prepare(activity) };
    }
    attempt.activity.current = true;
    seedAttempt.current = attempt;
    const { activity, result } = attempt;
    void result
      .then((refreshed) => {
        if (cancelled) return;
        if (refreshed) {
          if (
            !refreshed[0].snapshotAvailable &&
            (refreshed[0].revision !== INITIAL_CONTENT_REVISION ||
              refreshed[1].contentRevision !== INITIAL_CONTENT_REVISION)
          ) {
            markRecovery();
          }
          queryClient.setQueryData(
            queryKeys.diagrams.bootstrap(teamId, projectId, diagramId),
            refreshed[0],
          );
          queryClient.setQueryData(
            queryKeys.diagrams.detail(teamId, projectId, diagramId),
            refreshed[1],
          );
        }
        connect();
      })
      .catch(() => {
        updateConnection('error');
      });

    return () => {
      cancelled = true;
      activity.current = false;
      if (providerRef.current?.provider === provider) providerRef.current = null;
      if (provider?.hasUnsentLocalChanges()) enginesWithPendingChanges.add(sharedDocumentEngine);
      provider?.destroy();
    };
  }, [
    diagramId,
    hasBootstrap,
    hasWriteAccess,
    key,
    projectId,
    queryClient,
    recoveryRequired,
    requireManualRecovery,
    retryCount,
    role,
    roleError,
    sharedDocumentEngine,
    snapshotCodec,
    teamId,
    viewerPreview,
  ]);

  const currentStatus =
    connection?.key === key && connection.engine === sharedDocumentEngine
      ? connection.status
      : null;
  const collaborationReady = !recoveryRequired && (viewerPreview || currentStatus === 'synced');
  const collaborationError = currentStatus === 'error' || roleError;
  const retryCollaborationSetup = useCallback(() => {
    if (
      recoveryRequired ||
      (sharedDocumentEngine && recoveryEngineRef.current === sharedDocumentEngine)
    ) {
      return;
    }
    const active = providerRef.current;
    if (roleError) {
      void refetchRole();
    } else if (active?.key === key && active.engine === sharedDocumentEngine) {
      if (active.provider.isSynced()) return;
      setConnection({ key, engine: active.engine, status: 'syncing' });
      active.provider.retrySync();
    } else {
      setRetryCount((count) => count + 1);
    }
  }, [key, recoveryRequired, refetchRole, roleError, sharedDocumentEngine]);
  const retryRecoveryCopy = useCallback(() => {
    if (recoveryRequired) setRecoveryCopyAttempt((attempt) => attempt + 1);
  }, [recoveryRequired]);

  return {
    collaborationReady,
    collaborationError,
    canEdit: collaborationReady && hasWriteAccess && !collaborationError,
    canWriteNow,
    hasLiveDocument,
    recoveryRequired,
    recoveryCopy,
    retryRecoveryCopy,
    viewerPreview,
    retryCollaborationSetup,
  };
}
