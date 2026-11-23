import { DiagramCollaborationProviderBinding } from './diagram-collaboration-provider-binding.js';
import { DiagramPreviewHydrationController } from './diagram-preview-hydration-controller.js';
import { DiagramCollaborationProviderEvents } from './diagram-collaboration-provider-events.js';
import { DiagramCollaborationProviderConnection } from './diagram-collaboration-provider-connection.js';
import { YjsProvider } from '@/collaboration/YjsProvider';
import type {
  ConnectionStatus,
  WsTicketIssueResponse,
  YjsProviderOptions,
} from '@/types/collaboration';
import {
  DiagramCollaborationProviderLifecycle,
  type DiagramCollaborationProviderLifecycleOptions,
} from './diagram-collaboration-provider-lifecycle.js';
import type { CollaborationRuntimeEvent } from '../../core/collaboration-runtime-types.js';
import type { DiagramCollaborationStoreBridge } from './diagram-collaboration-store-bridge.js';
import type { DiagramCollaborationTransport } from './diagram-collaboration-transport.js';
import type { DiagramContentOnlySnapshotSeeder } from './diagram-content-only-snapshot-seeder.js';

export interface CreateDiagramCollaborationProviderLifecycleOptions extends DiagramCollaborationProviderLifecycleOptions {
  previewEnabled: boolean;
  fallbackTimeoutMs: number;
  dispatchRuntimeEvent: (event: CollaborationRuntimeEvent) => void;
  updatePreviewMode: (next: boolean) => void;
  storeBridge: DiagramCollaborationStoreBridge;
  onProviderReady: (provider: YjsProvider) => void;
  onProviderDisposed: () => void;
  /** 현재 연결에서 받은 서버의 빈 문서 초기화 확인 콜백 */
  onEmptyDocumentInitialized?: () => void;
  onSyncStateChange?: (synced: boolean) => void;
  onConnectionStatusChange?: (status: ConnectionStatus) => void;
}

interface CreateDiagramCollaborationProviderLifecycleDependencies {
  transport: DiagramCollaborationTransport;
  contentOnlySnapshotSeeder: DiagramContentOnlySnapshotSeeder;
}

/**
 * 다이어그램 채널 provider lifecycle collaborator를 조립하고 lifecycle 인스턴스를 생성한다.
 */
export function createDiagramCollaborationProviderLifecycle(
  options: CreateDiagramCollaborationProviderLifecycleOptions,
  dependencies: CreateDiagramCollaborationProviderLifecycleDependencies,
): DiagramCollaborationProviderLifecycle {
  const providerEvents = new DiagramCollaborationProviderEvents({
    storeBridge: options.storeBridge,
    dispatchRuntimeEvent: options.dispatchRuntimeEvent,
    handoffLogPrefix: options.handoffLogPrefix,
    handoffStartedAt: options.handoffStartedAt,
  });
  const previewHydrationController = new DiagramPreviewHydrationController({
    ydoc: options.ydoc,
    bootstrap: options.bootstrap,
    previewEnabled: options.previewEnabled,
    fallbackTimeoutMs: options.fallbackTimeoutMs,
    handoffStartedAt: options.handoffStartedAt,
    handoffLogPrefix: options.handoffLogPrefix,
    dispatchRuntimeEvent: options.dispatchRuntimeEvent,
    updatePreviewMode: options.updatePreviewMode,
    loadPreview: options.storeBridge.loadPreview,
    refreshPersistedCanvasFromYDoc: () =>
      options.storeBridge.refreshPersistedCanvasFromYDoc({ forceFull: true }),
    getConnectionStatus: providerEvents.getConnectionStatus,
  });
  const callbacks = providerEvents.createBindingCallbacks(
    (wsConnectedAt) => previewHydrationController.onConnected(wsConnectedAt),
    (synced) => {
      previewHydrationController.onSyncStateChange(synced);
      options.onSyncStateChange?.(synced);
      if (synced) options.dispatchRuntimeEvent('remote-snapshot-applied');
    },
  );
  const providerBinding = new DiagramCollaborationProviderBinding({
    ...callbacks,
    onInitializationDelayed: () => options.dispatchRuntimeEvent('fallback-timeout'),
    onEmptyDocumentInitialized: () => {
      options.onEmptyDocumentInitialized?.();
      const confirmsEmptyRoom = !(
        options.bootstrap.hasYdocSnapshot ||
        options.bootstrap.content ||
        options.previewEnabled
      );
      if (confirmsEmptyRoom) previewHydrationController.onEmptyDocumentConfirmed();
      options.dispatchRuntimeEvent(
        confirmsEmptyRoom ? 'remote-snapshot-applied' : 'fallback-timeout',
      );
    },
    onConnectionStatusChange: (status) => {
      options.onConnectionStatusChange?.(status);
      callbacks.onConnectionStatusChange(status);
    },
  });
  const providerConnection = new DiagramCollaborationProviderConnection<
    YjsProvider,
    WsTicketIssueResponse
  >(
    {
      ydoc: options.ydoc,
      diagramId: options.diagramId,
      onProviderReady: options.onProviderReady,
      onProviderDisposed: options.onProviderDisposed,
    },
    {
      transport: dependencies.transport,
      providerBinding,
      providerEvents,
      createProvider: (doc, providerOptions) =>
        new YjsProvider(doc, providerOptions as YjsProviderOptions),
    },
  );

  return new DiagramCollaborationProviderLifecycle(options, {
    ...dependencies,
    previewHydrationController,
    providerConnection,
  });
}
