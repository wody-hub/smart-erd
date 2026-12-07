import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as Y from 'yjs';
import { YjsSharedDocumentEngine } from '../../src/collaboration/core/engines/yjs-shared-document-engine.js';
import { MarkdownYjsDocumentAdapter } from '../../src/collaboration/yjs/markdown-yjs-document-adapter.js';
import { ScreenSpecYjsDocumentAdapter } from '../../src/collaboration/yjs/screen-spec-yjs-document-adapter.js';
import * as screenDesignDocument from '../../src/pages/screendesign/screen-design-document.js';
import * as screenDesignConstants from '../../src/constants/screen-design.js';
import * as screenSpecPlugin from '../../src/collaboration/plugins/screen-spec/screen-spec-document-plugin.js';
import * as screenSpecApplier from '../../src/collaboration/plugins/screen-spec/screen-spec-document-mutation-applier.js';
import * as screenSpecPolicy from '../../src/collaboration/plugins/screen-spec/screen-spec-mutation-policy.js';
import * as screenSpecScopes from '../../src/collaboration/plugins/screen-spec/screen-spec-scope-resolver.js';
import * as screenPresets from '../../src/pages/screendesign/screen-design-frame-presets.js';
import * as markdown from '../../src/lib/markdown.js';
import * as queryKeys from '../../src/constants/query-keys.js';
import { sourceHookHarness } from '../helpers/source-hook-harness.js';

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function makeDocumentHarness(options?: {
  kind?: 'markdown' | 'screen';
  content?: string;
  role?: 'ADMIN' | 'MEMBER' | 'VIEWER' | null;
  roleError?: boolean;
  persist?: (...args: unknown[]) => Promise<boolean>;
  fetchBootstrap?: (options?: { signal?: AbortSignal }) => Promise<unknown>;
  fetchDetail?: (options?: { signal?: AbortSignal; timeout?: number }) => Promise<unknown>;
}) {
  const engine = new YjsSharedDocumentEngine();
  const isScreen = options?.kind === 'screen';
  const adapter = new MarkdownYjsDocumentAdapter();
  const screenAdapter = new ScreenSpecYjsDocumentAdapter();
  const content = options?.content ?? '# Original\n';
  const detail = { id: 'd1', content, contentRevision: '1', updatedAt: 'now' };
  const bootstrap = {
    pluginId: isScreen ? 'screen-spec' : 'markdown',
    engineId: 'yjs',
    pluginSchemaVersion: 1,
    snapshotFormatVersion: 1,
    artifactVersion: null,
    revision: '1',
    snapshotAvailable: false,
    artifactAvailable: true,
  };
  let roleRefetches = 0;
  let detailRefreshes = 0;
  let bootstrapRefreshes = 0;
  let persistCalls = 0;
  let mutationCalls = 0;
  let role = options && 'role' in options ? options.role : 'MEMBER';
  let saveCalls = 0;
  let capturedMutationFn: (() => Promise<unknown>) | undefined;
  let emittedCommands = 0;
  let serverSnapshot: Uint8Array | null = null;
  let persistSnapshot: Uint8Array | null = null;
  const providers: FakeProvider[] = [];
  const queryCache = new Map<string, unknown>();
  const queryClient = {
    setQueryData: (key: unknown, next: unknown) => {
      const normalizedKey = JSON.stringify(key);
      const current = queryCache.get(normalizedKey);
      queryCache.set(
        normalizedKey,
        typeof next === 'function' ? (next as (value: unknown) => unknown)(current) : next,
      );
    },
    invalidateQueries: async () => undefined,
  };

  class FakeProvider {
    onSyncStateChange: ((synced: boolean) => void) | null = null;
    onConnectionStatusChange: ((status: string) => void) | null = null;
    onConnectionIssueDetected: ((issue: unknown) => void) | null = null;
    onEmptyDocumentInitialized: (() => void) | null = null;
    onHandoffRecoveryRequired: (() => void) | null = null;
    onInitializationDelayed: (() => void) | null = null;
    destroyed = false;
    private synced = false;
    pending = false;
    constructor(
      readonly doc: Y.Doc,
      readonly options: { readOnly?: boolean; hasPendingLocalChanges?: boolean },
    ) {
      providers.push(this);
    }
    connectCount = 0;
    connect() {
      this.connectCount++;
    }
    retrySync() {
      this.connectCount++;
    }
    isSynced() {
      return this.synced;
    }
    isSocketOpen() {
      return !this.destroyed && this.synced;
    }
    hasUnsentLocalChanges() {
      return this.pending;
    }
    destroy() {
      this.destroyed = true;
    }
    sync(snapshot = serverSnapshot) {
      if (snapshot) Y.applyUpdate(this.doc, snapshot, 'remote');
      this.synced = true;
      this.onSyncStateChange?.(true);
    }
    disconnect() {
      this.synced = false;
      this.onSyncStateChange?.(false);
      this.onConnectionStatusChange?.('disconnected');
    }
  }

  const h = sourceHookHarness(
    isScreen
      ? 'src/pages/screendesign/use-screen-design-session.ts'
      : 'src/pages/document/use-markdown-document-session.ts',
    {
      react: undefined,
      '@tanstack/react-query': {
        useQueryClient: () => queryClient,
        useMutation: (config: { mutationFn: () => Promise<unknown> }) => {
          capturedMutationFn = config.mutationFn;
          return {
            isPending: false,
            mutate: () => {
              mutationCalls++;
              return config.mutationFn();
            },
          };
        },
      },
      sonner: { toast: { success: () => undefined, error: () => undefined } },
      'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
      diagramApi: {
        requestWsTicket: async () => ({}),
        saveDiagram: async () => {
          saveCalls++;
          return { updatedAt: 'later', contentRevision: '2', hasYdocSnapshot: true };
        },
        persistDiagramYdocSnapshot: async (...args: unknown[]) => {
          persistCalls++;
          persistSnapshot = args[4] as Uint8Array;
          return options?.persist ? options.persist(...args) : true;
        },
        fetchDiagramBootstrap: async (
          _teamId: string,
          _projectId: string,
          _diagramId: string,
          requestOptions?: { signal?: AbortSignal },
        ) => {
          bootstrapRefreshes++;
          return options?.fetchBootstrap ? options.fetchBootstrap(requestOptions) : bootstrap;
        },
        fetchDiagram: async (
          _teamId: string,
          _projectId: string,
          _diagramId: string,
          requestOptions?: { signal?: AbortSignal; timeout?: number },
        ) => {
          detailRefreshes++;
          return options?.fetchDetail ? options.fetchDetail(requestOptions) : detail;
        },
      },
      YjsProvider: { YjsProvider: FakeProvider },
      yjs: Y,
      'query-keys': queryKeys,
      'screen-design-document': screenDesignDocument,
      'screen-design-frame-presets': screenPresets,
      'screen-spec-document-mutation-applier': screenSpecApplier,
      'yjs-shared-document-engine': { YjsSharedDocumentEngine },
      'use-screen-design-runtime-bootstrap': {
        useScreenDesignRuntimeBootstrap: (currentDetail: typeof detail) => ({
          collaborationBootstrap: {
            content: currentDetail.content,
            hasYdocSnapshot: false,
            contentRevision: currentDetail.contentRevision,
          },
          resolvedSessionBootstrap: null,
          sharedDocumentEngine: engine,
          snapshotCodec: { encodeForPersistence: (snapshot: Uint8Array) => snapshot },
          documentAdapter: screenAdapter,
        }),
      },
      'use-screen-design-document-runtime': {
        useScreenDesignDocumentRuntime: () => ({
          documentMutationSession: null,
          documentCheckpointReader: null,
          projectionVersion: 0,
          lastDocumentChangeSummary: null,
        }),
      },
      'use-markdown-runtime-bootstrap': {
        useMarkdownRuntimeBootstrap: (currentDetail: typeof detail) => ({
          collaborationBootstrap: {
            content: currentDetail.content,
            hasYdocSnapshot: false,
            contentRevision: currentDetail.contentRevision,
          },
          resolvedSessionBootstrap: null,
          sharedDocumentEngine: engine,
          snapshotCodec: { encodeForPersistence: (snapshot: Uint8Array) => snapshot },
          documentAdapter: adapter,
        }),
      },
      'use-markdown-document-runtime': {
        useMarkdownDocumentRuntime: () => ({
          documentMutationSession: {
            enabled: true,
            emitCommand: () => {
              emittedCommands++;
              return 'applied';
            },
          },
          documentCheckpointReader: null,
          subscribeDocumentChanges: (onChange: (event: object) => void) => {
            const doc = engine.getDocument();
            const onUpdate = (_update: Uint8Array, origin: unknown) => {
              onChange({ origin: { source: origin }, affectedScopes: [] });
            };
            doc.on('update', onUpdate);
            return () => doc.off('update', onUpdate);
          },
          readSerializedBuffer: () => adapter.serializeBuffer(engine.getDocument()),
        }),
      },
      useTeamRole: {
        useTeamRole: () => ({
          role,
          canEdit: role === 'ADMIN' || role === 'MEMBER',
          isLoading: false,
          isError: options?.roleError ?? false,
          refetch: async () => {
            roleRefetches++;
            return { isError: options?.roleError ?? false };
          },
        }),
      },
      markdown,
      'markdown-section-projector': {
        buildSectionCommands: () => [{ key: 'change', payload: {} }],
      },
    },
    {},
    {
      'use-seeded-document-provider':
        'src/collaboration/channel/document/use-seeded-document-provider.ts',
    },
  );

  const hook = (
    isScreen ? h.exports.useScreenDesignSession : h.exports.useMarkdownDocumentSession
  ) as (params: unknown) => Record<string, unknown>;
  const params = {
    teamId: 't1',
    projectId: 'p1',
    diagramId: 'd1',
    documentDetail: detail,
    documentBootstrap: bootstrap,
  };
  const render = () =>
    h.render(() =>
      hook({
        ...params,
        documentBootstrap:
          queryCache.get(
            JSON.stringify(
              queryKeys.queryKeys.diagrams.bootstrap(
                params.teamId,
                params.projectId,
                params.diagramId,
              ),
            ),
          ) ?? params.documentBootstrap,
      }),
    );
  return {
    adapter,
    bootstrap,
    bootstrapRefreshes: () => bootstrapRefreshes,
    detailRefreshes: () => detailRefreshes,
    emittedCommands: () => emittedCommands,
    mutationCalls: () => mutationCalls,
    currentMutationFn: () => capturedMutationFn!,
    engine,
    h,
    params,
    persistCalls: () => persistCalls,
    persistSnapshot: () => persistSnapshot,
    providers,
    queryCache,
    render,
    roleRefetches: () => roleRefetches,
    screenAdapter,
    setRole: (next: typeof role) => {
      role = next;
    },
    saveCalls: () => saveCalls,
    setServerSnapshot: (snapshot: Uint8Array) => {
      serverSnapshot = snapshot;
    },
  };
}

test('Markdown first-open seed stays detached and gates edits and saves until server sync', async () => {
  const pendingSeed = deferred<boolean>();
  const session = makeDocumentHarness({ persist: () => pendingSeed.promise });
  const actions = session.render();

  session.h.runEffects();

  assert.equal(session.persistCalls(), 1);
  assert.equal(session.providers.length, 0, 'provider must wait for the seed decision');
  assert.equal(
    session.adapter.readBody(session.engine.getDocument()),
    '',
    'live Y.Doc stays empty',
  );
  (actions.setEditorBuffer as (buffer: string) => void)('# Original\nlocal text');
  (actions.handleSave as () => void)();
  assert.equal(session.emittedCommands(), 0, 'input must not mutate while seed is pending');
  assert.equal(session.saveCalls(), 0, 'manual save must be blocked while seed is pending');

  pendingSeed.resolve(true);
  await pendingSeed.promise;
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(session.providers.length, 1);
  session.setServerSnapshot(session.persistSnapshot()!);
  session.providers[0]!.sync();
  const ready = session.render();
  assert.equal(ready.collaborationReady, true);
  assert.equal(ready.buffer, '# Original\n');

  (ready.setEditorBuffer as (buffer: string) => void)('# Original\nlocal text');
  assert.equal(session.emittedCommands(), 1);
  (ready.handleSave as () => void)();
  assert.equal(session.saveCalls(), 1);
  session.h.cleanup();
  session.engine.getDocument().destroy();
});

for (const kind of ['markdown', 'screen'] as const) {
  test(`${kind} blocks stale save and mutation callbacks synchronously when recovery starts`, async () => {
    const session = makeDocumentHarness({ kind });
    session.bootstrap.snapshotAvailable = true;
    session.render();
    session.h.runEffects();
    await new Promise((resolve) => setImmediate(resolve));
    const provider = session.providers[0]!;
    provider.sync();
    const ready = session.render();
    const mutateFromEarlierRender = session.currentMutationFn();
    assert.equal(ready.canEdit, true);

    provider.onHandoffRecoveryRequired?.();
    (ready.handleSave as () => void)();
    if (kind === 'markdown') {
      (ready.setEditorBuffer as (value: string) => void)('This should not become a command');
    }
    await assert.rejects(mutateFromEarlierRender());
    assert.equal(session.mutationCalls(), 0);
    assert.equal(session.emittedCommands(), 0);
    assert.equal(session.saveCalls(), 0);
    assert.equal(session.persistCalls(), 0);
    session.h.cleanup();
    provider.doc.destroy();
  });
}

test('Markdown CAS loss refreshes bootstrap and detail, then uses the winning room snapshot', async () => {
  const winningDoc = new Y.Doc();
  new MarkdownYjsDocumentAdapter().applyBootstrapToDoc(
    winningDoc,
    { content: '# Winner\n', contentRevision: '2', hasYdocSnapshot: true },
    'bootstrap',
  );
  const session = makeDocumentHarness({
    persist: async () => false,
    fetchBootstrap: async () => ({ snapshotAvailable: true, revision: '2' }),
    fetchDetail: async () => ({ id: 'd1', content: '# Winner\n', contentRevision: '2' }),
  });
  session.render();
  session.h.runEffects();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(session.persistCalls(), 1);
  assert.equal(session.bootstrapRefreshes(), 1);
  assert.equal(session.detailRefreshes(), 1);
  assert.equal(session.providers.length, 1);
  assert.equal(
    session.adapter.readBody(session.engine.getDocument()),
    '',
    'losing seed must not touch live doc',
  );
  session.setServerSnapshot(Y.encodeStateAsUpdate(winningDoc));
  session.providers[0]!.sync();

  const ready = session.render();
  assert.equal(ready.collaborationReady, true);
  assert.equal(ready.buffer, '# Winner\n');
  assert.notEqual(ready.buffer, '# Original\n');
  session.h.cleanup();
  session.engine.getDocument().destroy();
  winningDoc.destroy();
});

test('Markdown timed-out seed is confirmed from a fresh bootstrap before connecting', async () => {
  const winningDoc = new Y.Doc();
  new MarkdownYjsDocumentAdapter().applyBootstrapToDoc(
    winningDoc,
    { content: '# Committed\n', contentRevision: '1', hasYdocSnapshot: true },
    'bootstrap',
  );
  let timeout: unknown;
  const session = makeDocumentHarness({
    persist: async (...args) => {
      timeout = (args[5] as { timeout: number }).timeout;
      throw new Error('request timed out after commit');
    },
    fetchBootstrap: async () => ({ snapshotAvailable: true, revision: '1' }),
    fetchDetail: async () => ({ id: 'd1', content: '# Original\n', contentRevision: '1' }),
  });
  const actions = session.render();
  session.h.runEffects();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(session.providers.length, 1);
  assert.equal(session.adapter.readBody(session.engine.getDocument()), '');
  session.setServerSnapshot(Y.encodeStateAsUpdate(winningDoc));
  session.providers[0]!.sync();
  const ready = session.render();
  assert.equal(ready.collaborationReady, true);
  assert.equal(ready.buffer, '# Committed\n');
  assert.equal(timeout, 15_000);
  assert.equal(actions.collaborationError, false);
  session.h.cleanup();
  session.engine.getDocument().destroy();
  winningDoc.destroy();
});

test('a seedless VIEWER gets a local read-only preview without seeding or connecting', () => {
  const session = makeDocumentHarness({ role: 'VIEWER' });
  session.render();
  session.h.runEffects();

  const ready = session.render();
  assert.equal(session.persistCalls(), 0);
  assert.equal(session.providers.length, 0);
  assert.equal(session.adapter.readBody(session.engine.getDocument()), '');
  assert.equal(ready.buffer, '# Original\n');
  assert.equal(ready.canEdit, false);
  (ready.setEditorBuffer as (buffer: string) => void)('forbidden');
  (ready.handleSave as () => void)();
  assert.equal(session.emittedCommands(), 0);
  assert.equal(session.saveCalls(), 0);
  session.h.cleanup();
  session.engine.getDocument().destroy();
});

test('an early snapshot refresh and StrictMode effect replay cannot publish an undecided seed', async () => {
  const pendingSeed = deferred<boolean>();
  const session = makeDocumentHarness({ persist: () => pendingSeed.promise });
  session.render();
  session.h.runEffects();
  session.h.cleanup();

  session.bootstrap.snapshotAvailable = true;
  session.render();
  session.h.runEffects();
  assert.equal(session.persistCalls(), 1, 'replay observes the existing request');
  assert.equal(session.providers.length, 0);
  assert.equal(session.adapter.readBody(session.engine.getDocument()), '');

  pendingSeed.resolve(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.providers.length, 1, 'only the live continuation connects');
  assert.equal(session.providers[0]!.doc, session.engine.getDocument());

  session.h.cleanup();
  session.engine.getDocument().destroy();
});

test('a stale first-open result cannot attach a provider after leaving the document', async () => {
  const pendingSeed = deferred<boolean>();
  const session = makeDocumentHarness({ persist: () => pendingSeed.promise });
  session.render();
  session.h.runEffects();
  session.h.cleanup();

  pendingSeed.resolve(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.providers.length, 0);
  assert.equal(session.queryCache.size, 0);
  session.engine.getDocument().destroy();
});

test('a failed seed opens an explicit retry which refreshes canonical content before reattempting at the initial revision', async () => {
  let posts = 0;
  let seedRevision: unknown;
  const session = makeDocumentHarness({
    persist: async (...args) => {
      seedRevision = args[3];
      if (++posts === 1) throw new Error('transient');
      return true;
    },
    fetchBootstrap: async () => ({ snapshotAvailable: false, revision: '1' }),
    fetchDetail: async () => ({ id: 'd1', content: '# Fresh\n', contentRevision: '1' }),
  });

  session.render();
  session.h.runEffects();
  await new Promise((resolve) => setImmediate(resolve));
  const failed = session.render();
  assert.equal(failed.collaborationReady, false);
  assert.equal(failed.collaborationError, true);
  assert.equal(session.providers.length, 0);

  (failed.retryCollaborationSetup as () => void)();
  session.h.cleanup();
  session.render();
  session.h.runEffects();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.persistCalls(), 2);
  assert.equal(seedRevision, '1');
  assert.equal(session.bootstrapRefreshes(), 2);
  assert.equal(session.detailRefreshes(), 2);

  session.setServerSnapshot(session.persistSnapshot()!);
  session.providers[0]!.sync();
  assert.equal(session.render().buffer, '# Fresh\n');
  session.h.cleanup();
  session.engine.getDocument().destroy();
});

test('leaving during a retry refresh prevents a second seed request', async () => {
  const pendingRefresh = deferred<unknown>();
  let refreshCount = 0;
  const session = makeDocumentHarness({
    persist: async () => false,
    fetchBootstrap: async () =>
      ++refreshCount === 1 ? { snapshotAvailable: false, revision: '1' } : pendingRefresh.promise,
  });
  session.render();
  session.h.runEffects();
  await new Promise((resolve) => setImmediate(resolve));
  const failed = session.render();
  assert.equal(failed.collaborationError, true);

  (failed.retryCollaborationSetup as () => void)();
  session.h.cleanup();
  session.render();
  session.h.runEffects();
  session.h.cleanup();
  pendingRefresh.resolve({ snapshotAvailable: false, revision: '1' });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.persistCalls(), 1);
  assert.equal(session.providers.length, 0);
  session.engine.getDocument().destroy();
});

test('each Markdown connection gates editing and saving until its own handoff', async () => {
  const session = makeDocumentHarness();
  session.render();
  session.h.runEffects();
  await new Promise((resolve) => setImmediate(resolve));
  const provider = session.providers[0]!;
  session.setServerSnapshot(session.persistSnapshot()!);
  provider.sync();

  const text = provider.doc.getText('body');
  text.insert(text.length, 'pending edit');
  provider.disconnect();
  const reconnecting = session.render();
  assert.equal(reconnecting.collaborationReady, false);
  assert.equal(reconnecting.canEdit, false);
  (reconnecting.setEditorBuffer as (buffer: string) => void)('blocked');
  (reconnecting.handleSave as () => void)();
  assert.equal(session.emittedCommands(), 0);
  assert.equal(session.saveCalls(), 0);

  provider.onInitializationDelayed?.();
  const delayed = session.render();
  assert.equal(delayed.collaborationError, true);
  (delayed.retryCollaborationSetup as () => void)();
  assert.equal(session.render().collaborationError, false);
  assert.equal(session.render().canEdit, false);
  assert.equal(session.providers.length, 1);
  assert.equal(provider.connectCount, 2);
  assert.equal(session.persistCalls(), 1);
  assert.equal(session.bootstrapRefreshes(), 0, 'a previously initialized document never reseeds');

  provider.sync();
  assert.equal(text.toString(), '# Original\npending edit');
  assert.equal(session.render().canEdit, true);
  assert.equal(session.render().collaborationError, false);

  session.h.cleanup();
  session.engine.getDocument().destroy();
});

for (const kind of ['markdown', 'screen'] as const) {
  test(`a seedless ${kind} viewer discovers another user's seed and subsequent edits`, async () => {
    let snapshotAvailable = false;
    const session = makeDocumentHarness({
      kind,
      role: null,
      content: kind === 'screen' ? screenContent('Preview') : undefined,
      fetchBootstrap: async () => ({ ...session.bootstrap, snapshotAvailable }),
    });
    session.render();
    session.h.runEffects();
    session.h.flush();
    assert.equal(session.bootstrapRefreshes(), 0, 'unresolved role must not start discovery');
    assert.equal(session.persistCalls(), 0);
    session.h.cleanup();

    session.setRole('VIEWER');
    const preview = session.render();
    session.h.runEffects();
    assert.equal(preview.collaborationReady, true);
    assert.equal(preview.canEdit, false);
    assert.equal(session.providers.length, 0);
    session.h.flush();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(session.bootstrapRefreshes(), 1);
    assert.equal(session.providers.length, 0);

    const winner = new Y.Doc();
    if (kind === 'screen') {
      session.screenAdapter.applyBootstrapToDoc(
        winner,
        { content: screenContent('Winner'), contentRevision: '1', hasYdocSnapshot: true },
        'bootstrap',
      );
    } else {
      winner.getText('body').insert(0, '# Canonical\n');
    }
    snapshotAvailable = true;
    session.h.flush();
    await new Promise((resolve) => setImmediate(resolve));
    session.h.cleanup();
    session.render();
    session.h.runEffects();
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(session.providers.length, 1);
    assert.equal(session.providers[0]!.options.readOnly, true);
    assert.deepEqual(session.engine.exportSnapshot(), new Uint8Array([0, 0]));
    session.providers[0]!.sync(Y.encodeStateAsUpdate(winner));
    const ready = session.render();
    assert.equal(ready.collaborationReady, true);
    assert.equal(ready.canEdit, false);
    if (kind === 'screen') {
      assert.equal(ready.previewDocument, null);
      assert.equal(
        screenDesignDocument.readScreenDesignDocument(session.providers[0]!.doc).screens[0]?.name,
        'Winner',
      );
    } else {
      assert.equal(ready.buffer, '# Canonical\n');
    }

    if (kind === 'screen') {
      const root = winner.getMap(screenDesignConstants.SCREEN_SPEC_ROOT_KEY);
      const screens = root.get(screenDesignConstants.SCREEN_SPEC_SCREENS_KEY) as Y.Map<
        Y.Map<unknown>
      >;
      screens.get('screen-1')!.set('name', 'Peer change');
    } else {
      winner.getText('body').insert(0, 'Peer change\n');
    }
    Y.applyUpdate(session.providers[0]!.doc, Y.encodeStateAsUpdate(winner), 'remote');
    if (kind === 'screen') {
      assert.equal(
        screenDesignDocument.readScreenDesignDocument(session.providers[0]!.doc).screens[0]?.name,
        'Peer change',
      );
    } else {
      assert.match(session.render().buffer as string, /^Peer change/);
    }
    (ready.handleSave as () => void)();
    assert.equal(session.persistCalls(), 0);
    assert.equal(session.mutationCalls(), 0);
    assert.equal(session.detailRefreshes(), 0, 'waiting for a seed requires only metadata');
    session.h.flush();
    assert.equal(
      session.bootstrapRefreshes(),
      2,
      'metadata polling stops once the snapshot exists',
    );

    session.h.cleanup();
    session.engine.getDocument().destroy();
    winner.destroy();
  });
}

test('leaving a viewer preview cancels discovery and discards an in-flight result', async () => {
  const response = deferred<unknown>();
  let signal: AbortSignal | undefined;
  const session = makeDocumentHarness({
    role: 'VIEWER',
    fetchBootstrap: (options) => {
      signal = options?.signal;
      return response.promise;
    },
  });
  session.render();
  session.h.runEffects();
  session.h.flush();
  assert.equal(session.bootstrapRefreshes(), 1);
  session.h.cleanup();
  assert.equal(signal?.aborted, true);
  response.resolve({ snapshotAvailable: true });
  await new Promise((resolve) => setImmediate(resolve));
  session.h.flush();
  assert.equal(session.bootstrapRefreshes(), 1);
  assert.equal(session.queryCache.size, 0);
  assert.equal(session.providers.length, 0);
  session.engine.getDocument().destroy();
});

test('role changes preserve queued edits without giving a viewer permission to flush them', async () => {
  const session = makeDocumentHarness();
  session.render();
  session.h.runEffects();
  await new Promise((resolve) => setImmediate(resolve));
  session.providers[0]!.sync(session.persistSnapshot());
  session.providers[0]!.pending = true;
  const doc = session.engine.getDocument();
  doc.getText('body').insert(0, 'Pending\n');

  session.h.cleanup();
  session.setRole('VIEWER');
  assert.equal(session.render().canEdit, false);
  session.h.runEffects();
  await new Promise((resolve) => setImmediate(resolve));
  const viewer = session.providers[1]!;
  assert.equal(viewer.options.readOnly, true);
  assert.equal(viewer.options.hasPendingLocalChanges, false);
  assert.equal(viewer.doc, doc);

  session.h.cleanup();
  session.setRole('MEMBER');
  assert.equal(session.render().canEdit, false, 'the new writer must wait for its handoff');
  session.h.runEffects();
  await new Promise((resolve) => setImmediate(resolve));
  const writer = session.providers[2]!;
  assert.equal(writer.options.hasPendingLocalChanges, true);
  assert.equal(writer.doc, doc);
  assert.match(doc.getText('body').toString(), /^Pending/);
  assert.equal(session.persistCalls(), 1);

  session.h.cleanup();
  doc.destroy();
});

function screenContent(name: string) {
  return JSON.stringify({ screens: [{ id: 'screen-1', name, width: 1280, height: 900 }] });
}

test('screen-design seed loss cannot save early and its handoff uses only the winning screen', async () => {
  const pendingSeed = deferred<boolean>();
  const session = makeDocumentHarness({
    kind: 'screen',
    content: screenContent('Local seed'),
    persist: () => pendingSeed.promise,
    fetchBootstrap: async () => ({ snapshotAvailable: true, revision: '1' }),
    fetchDetail: async () => ({
      id: 'd1',
      content: screenContent('Winner'),
      contentRevision: '1',
    }),
  });
  const initial = session.render();
  session.h.runEffects();
  assert.equal(session.providers.length, 0);
  assert.deepEqual(session.engine.exportSnapshot(), new Uint8Array([0, 0]));
  const candidate = new Y.Doc();
  Y.applyUpdate(candidate, session.persistSnapshot()!);
  assert.deepEqual(
    screenDesignDocument.readScreenDesignDocument(candidate).screens.map(({ name }) => name),
    ['Local seed'],
  );
  candidate.destroy();
  (initial.handleSave as () => void)();
  assert.equal(session.mutationCalls(), 0);

  pendingSeed.resolve(false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.providers.length, 1);
  assert.deepEqual(session.engine.exportSnapshot(), new Uint8Array([0, 0]));
  const winningDoc = new Y.Doc();
  session.screenAdapter.applyBootstrapToDoc(
    winningDoc,
    { content: screenContent('Winner'), contentRevision: '1', hasYdocSnapshot: true },
    'bootstrap',
  );
  session.providers[0]!.sync(Y.encodeStateAsUpdate(winningDoc));

  const ready = session.render();
  assert.equal(ready.collaborationReady, true);
  assert.equal(ready.canEdit, true);
  const live = screenDesignDocument.readScreenDesignDocument(session.engine.getDocument(), {
    ensureStructure: false,
  });
  assert.deepEqual(
    live.screens.map(({ name }) => name),
    ['Winner'],
  );
  (ready.handleSave as () => void)();
  assert.equal(session.mutationCalls(), 1);
  session.h.cleanup();
  session.engine.getDocument().destroy();
  winningDoc.destroy();
});

test('an empty screen-design document includes its one default screen in the canonical seed', async () => {
  const winner = makeDocumentHarness({ kind: 'screen', content: '' });
  const loser = makeDocumentHarness({
    kind: 'screen',
    content: '',
    persist: async () => false,
    fetchBootstrap: async () => ({ snapshotAvailable: true, revision: '1' }),
  });

  for (const session of [winner, loser]) {
    session.render();
    session.h.runEffects();
    assert.deepEqual(session.engine.exportSnapshot(), new Uint8Array([0, 0]));
  }
  await new Promise((resolve) => setImmediate(resolve));

  const root = winner.engine.getDocument().getMap(screenDesignConstants.SCREEN_SPEC_ROOT_KEY);
  const undo = new Y.UndoManager(root);
  const canonical = winner.persistSnapshot()!;
  for (const session of [winner, loser]) {
    const provider = session.providers[0]!;
    provider.sync(canonical);
    const live = screenDesignDocument.readScreenDesignDocument(provider.doc, {
      ensureStructure: false,
    });
    assert.deepEqual(
      live.screens.map(({ id }) => id),
      [screenDesignDocument.SCREEN_DESIGN_INITIAL_SCREEN_ID],
    );
    assert.equal(session.render().canEdit, true);
  }
  assert.deepEqual(winner.engine.exportSnapshot(), loser.engine.exportSnapshot());
  assert.equal(undo.canUndo(), false, 'canonical default is common history');

  const screens = root.get(screenDesignConstants.SCREEN_SPEC_SCREENS_KEY) as Y.Map<Y.Map<unknown>>;
  const initial = screens.get(screenDesignDocument.SCREEN_DESIGN_INITIAL_SCREEN_ID)!;
  const initialName = initial.get('name');
  initial.set('name', 'Edited');
  assert.equal(undo.canUndo(), true);
  undo.undo();
  assert.equal(initial.get('name'), initialName);
  undo.destroy();

  for (const session of [winner, loser]) {
    session.h.cleanup();
    session.engine.getDocument().destroy();
  }
});

test('screen-design viewer preview never enters live Yjs and fallback commands require write readiness', () => {
  const session = makeDocumentHarness({
    kind: 'screen',
    role: 'VIEWER',
    content: screenContent('Read-only screen'),
  });
  const state = session.render();
  assert.deepEqual(session.engine.exportSnapshot(), new Uint8Array([0, 0]));
  assert.equal(state.canEdit, false);
  const preview = state.previewDocument as screenDesignDocument.ScreenDesignDocumentSnapshot;
  assert.equal(preview.screens[0]?.name, 'Read-only screen');
  session.h.runEffects();
  assert.equal(session.persistCalls(), 0);
  assert.equal(session.providers.length, 0);

  const h = sourceHookHarness('src/pages/screendesign/use-screen-design-document.ts', {
    'screen-design-document': screenDesignDocument,
    'screen-design': screenDesignConstants,
    'screen-spec-document-plugin': screenSpecPlugin,
    'screen-spec-document-mutation-applier': screenSpecApplier,
    'screen-spec-mutation-policy': screenSpecPolicy,
    'screen-spec-scope-resolver': screenSpecScopes,
    'screen-design-frame-presets': screenPresets,
  });
  const useDocument = h.exports.useScreenDesignDocument as (params: unknown) => {
    addScreen(name: string, preset: string, id: string): string | null;
  };
  const commands = h.render(() =>
    useDocument({
      sharedDocumentEngine: session.engine,
      documentMutationSession: null,
      canEdit: false,
      previewDocument: preview,
    }),
  );
  assert.equal(commands.addScreen('forbidden', 'desktop', 'local'), null);
  assert.deepEqual(session.engine.exportSnapshot(), new Uint8Array([0, 0]));

  session.h.cleanup();
  session.engine.getDocument().destroy();
});

test('a document saved beyond its initial revision without a snapshot enters read-only recovery', async () => {
  const session = makeDocumentHarness({ kind: 'screen', content: screenContent('Recovery copy') });
  session.params.documentDetail.contentRevision = '2';
  session.bootstrap.revision = '2';
  session.render();
  session.h.runEffects();
  await new Promise((resolve) => setImmediate(resolve));

  const recovery = session.render();
  assert.equal(recovery.recoveryRequired, true);
  assert.equal(recovery.canEdit, false);
  const preview = recovery.previewDocument as screenDesignDocument.ScreenDesignDocumentSnapshot;
  assert.equal(preview.screens[0]?.name, 'Recovery copy');
  assert.equal(session.persistCalls(), 0);
  assert.equal(session.providers.length, 0);
  (recovery.retryCollaborationSetup as () => void)();
  (recovery.handleSave as () => void)();
  assert.equal(session.mutationCalls(), 0);
  session.h.cleanup();
  session.engine.getDocument().destroy();
});

test('a content-only reset discovered by a seed attempt blocks retries against the new revision', async () => {
  const session = makeDocumentHarness({
    persist: async () => false,
    fetchBootstrap: async () => ({ snapshotAvailable: false, revision: '2' }),
    fetchDetail: async () => ({ id: 'd1', content: '# Reset\n', contentRevision: '2' }),
  });
  session.render();
  session.h.runEffects();
  await new Promise((resolve) => setImmediate(resolve));

  const recovery = session.render();
  assert.equal(recovery.recoveryRequired, true);
  assert.equal(recovery.canEdit, false);
  (recovery.retryCollaborationSetup as () => void)();
  (recovery.handleSave as () => void)();
  session.h.runEffects();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.persistCalls(), 1, 'only the stale revision 1 CAS was attempted');
  assert.equal(session.providers.length, 0);
  assert.equal(session.saveCalls(), 0);
  session.h.cleanup();
  session.engine.getDocument().destroy();
});

test('unexpected empty handoff stays in recovery after a later snapshot or permission change', async () => {
  const session = makeDocumentHarness();
  session.bootstrap.snapshotAvailable = true;
  session.render();
  session.h.runEffects();
  await new Promise((resolve) => setImmediate(resolve));
  const originalProvider = session.providers[0]!;
  originalProvider.onHandoffRecoveryRequired?.();
  assert.equal(session.render().recoveryRequired, true);

  const stale = new Y.Doc();
  stale.getText('body').insert(0, 'Old peer history');
  originalProvider.sync(Y.encodeStateAsUpdate(stale));
  const recovery = session.render();
  assert.equal(recovery.canEdit, false);
  assert.equal(recovery.buffer, '# Original\n');
  (recovery.retryCollaborationSetup as () => void)();
  (recovery.handleSave as () => void)();
  assert.equal(originalProvider.connectCount, 1);
  assert.equal(session.persistCalls(), 0);
  assert.equal(session.saveCalls(), 0);

  session.h.cleanup();
  session.setRole('VIEWER');
  assert.equal(session.render().recoveryRequired, true);
  session.h.runEffects();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.providers.length, 1);
  session.h.cleanup();
  originalProvider.doc.destroy();
  stale.destroy();
});

test('losing a previously available snapshot preserves a live Markdown recovery copy and pending Y.Doc', async () => {
  const session = makeDocumentHarness({
    fetchDetail: async () => ({
      content: '# Saved separately',
      contentRevision: '3',
    }),
  });
  session.bootstrap.snapshotAvailable = true;
  session.render();
  session.h.runEffects();
  await new Promise((resolve) => setImmediate(resolve));
  const provider = session.providers[0]!;
  provider.sync();
  assert.equal(session.render().canEdit, true);

  provider.disconnect();
  provider.doc.getText('body').insert(0, 'Local pending');
  provider.pending = true;
  session.bootstrap.snapshotAvailable = false;
  session.params.documentDetail.contentRevision = '2';
  const recovery = session.render();
  assert.equal(recovery.recoveryRequired, true);
  assert.equal(recovery.canEdit, false);
  assert.equal(recovery.buffer, 'Local pending');
  (recovery.handleSave as () => void)();
  session.h.cleanup();
  assert.equal(provider.destroyed, true);
  session.h.runEffects();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.render().buffer, 'Local pending');
  assert.equal(recoveryCopyContent(session.render()), '# Saved separately');
  assert.equal(session.queryCache.size, 0);
  assert.equal(provider.doc, session.engine.getDocument());
  assert.equal(provider.doc.getText('body').toString(), 'Local pending');
  assert.equal(session.persistCalls(), 0);
  assert.equal(session.saveCalls(), 0);
  session.h.cleanup();
  provider.doc.destroy();
});

function recoveryCopyContent(state: Record<string, unknown>) {
  return (state.recoveryCopy as { content?: string } | undefined)?.content;
}

test('reset after the Markdown detail read fetches a new saved copy before initial handoff', async () => {
  const session = makeDocumentHarness({
    fetchDetail: async () => ({ content: '# Reset while joining', contentRevision: '2' }),
  });
  session.bootstrap.snapshotAvailable = true;
  session.render();
  session.h.runEffects();
  await new Promise((resolve) => setImmediate(resolve));
  session.providers[0]!.onHandoffRecoveryRequired?.();
  assert.equal(session.render().buffer, '# Original\n');
  session.h.cleanup();
  session.h.runEffects();
  await new Promise((resolve) => setImmediate(resolve));

  const recovery = session.render();
  assert.equal(session.detailRefreshes(), 1);
  assert.equal(recoveryCopyContent(recovery), '# Reset while joining');
  assert.equal(recovery.buffer, '# Reset while joining');
  assert.equal(recovery.canEdit, false);
  (recovery.handleSave as () => void)();
  assert.equal(session.persistCalls(), 0);
  assert.equal(session.mutationCalls(), 0);
  assert.deepEqual([...session.engine.exportSnapshot()], [0, 0]);
  session.h.cleanup();
  session.engine.getDocument().destroy();
});

test('a waiting screen viewer fetches saved content when discovery finds a reset', async () => {
  const refreshed = screenContent('Reset screen');
  const session = makeDocumentHarness({
    kind: 'screen',
    role: 'VIEWER',
    content: screenContent('Earlier screen'),
    fetchBootstrap: async () => ({ snapshotAvailable: false, revision: '2' }),
    fetchDetail: async () => ({ content: refreshed, contentRevision: '2' }),
  });
  session.render();
  session.h.runEffects();
  session.h.flush();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.render().recoveryRequired, true);
  session.h.cleanup();
  session.h.runEffects();
  await new Promise((resolve) => setImmediate(resolve));

  const recovery = session.render();
  assert.equal(recoveryCopyContent(recovery), refreshed);
  const projection = recovery.previewDocument as screenDesignDocument.ScreenDesignDocumentSnapshot;
  assert.equal(projection.screens[0]?.name, 'Reset screen');
  assert.equal(session.bootstrapRefreshes(), 1);
  assert.equal(session.detailRefreshes(), 1);
  assert.equal(session.providers.length, 0);
  assert.equal(session.persistCalls(), 0);
  assert.deepEqual([...session.engine.exportSnapshot()], [0, 0]);
  session.h.cleanup();
  session.engine.getDocument().destroy();
});

test('a recovery-copy timeout leaves the earlier content available and aborts late responses', async () => {
  const late = deferred<unknown>();
  let requests = 0;
  let signal: AbortSignal | undefined;
  const session = makeDocumentHarness({
    fetchDetail: (options) => {
      signal = options?.signal;
      return ++requests === 1
        ? late.promise
        : Promise.resolve({ content: '# Confirmed on retry', contentRevision: '3' });
    },
  });
  session.bootstrap.revision = '2';
  session.render();
  session.h.runEffects();
  assert.equal((session.render().recoveryCopy as { status?: string })?.status, 'loading');
  session.h.flush();
  assert.equal(signal?.aborted, true);
  late.resolve({ content: '# Response after timeout', contentRevision: '3' });
  await new Promise((resolve) => setImmediate(resolve));

  const recovery = session.render();
  assert.equal((recovery.recoveryCopy as { status?: string })?.status, 'error');
  assert.equal(recovery.buffer, '# Original\n');
  assert.equal(session.persistCalls(), 0);
  session.h.cleanup();
  (recovery.retryRecoveryCopy as () => void)();
  assert.equal((session.render().recoveryCopy as { status?: string })?.status, 'loading');
  session.h.runEffects();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(recoveryCopyContent(session.render()), '# Confirmed on retry');
  assert.equal(session.render().canEdit, false);
  assert.equal(session.persistCalls(), 0);
  assert.equal(session.providers.length, 0);
  session.h.cleanup();
  session.engine.getDocument().destroy();
});

test('changing documents cancels the old recovery read without publishing its content', async () => {
  const previous = deferred<unknown>();
  let signal: AbortSignal | undefined;
  const session = makeDocumentHarness({
    fetchDetail: (options) => {
      signal = options?.signal;
      return previous.promise;
    },
  });
  session.bootstrap.revision = '2';
  session.render();
  session.h.runEffects();
  session.h.cleanup();
  assert.equal(signal?.aborted, true);
  session.params.diagramId = 'd2';
  session.params.documentDetail.content = '# Different document';
  previous.resolve({ content: '# Earlier document refreshed', contentRevision: '2' });
  await new Promise((resolve) => setImmediate(resolve));
  const state = session.render();
  assert.equal(recoveryCopyContent(state), undefined);
  assert.equal(state.buffer, '# Different document');
  session.engine.getDocument().destroy();
});

test('a missing screen server artifact leaves the earlier screen projection available', async () => {
  const session = makeDocumentHarness({
    kind: 'screen',
    content: screenContent('Earlier screen'),
    fetchDetail: async () => ({ content: null, contentRevision: '2' }),
  });
  session.bootstrap.revision = '2';
  session.render();
  session.h.runEffects();
  await new Promise((resolve) => setImmediate(resolve));

  const recovery = session.render();
  const projection = recovery.previewDocument as screenDesignDocument.ScreenDesignDocumentSnapshot;
  assert.equal(projection.screens[0]?.name, 'Earlier screen');
  assert.equal(recovery.canEdit, false);
  assert.equal(session.persistCalls(), 0);
  session.h.cleanup();
  session.engine.getDocument().destroy();
});
