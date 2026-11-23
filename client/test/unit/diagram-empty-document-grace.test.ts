import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as Y from 'yjs';
import { sourceHookHarness } from '../helpers/source-hook-harness.js';
import * as hydrationController from '../../src/collaboration/channel/diagram/diagram-preview-hydration-controller.js';
import * as providerEvents from '../../src/collaboration/channel/diagram/diagram-collaboration-provider-events.js';
import * as yjsBridge from '../../src/collaboration/yjsBridge.js';
import * as probe from '../../src/lib/erd-performance-probe.js';
import { transitionCollaborationRuntimeState } from '../../src/collaboration/core/collaboration-session-machine.js';
import type { CollaborationRuntimeEvent } from '../../src/collaboration/core/collaboration-runtime-types.js';

/**
 * provider lifecycle 조립이 빈 문서 확인을 hydration 컨트롤러에 전달해, 연결 1초 뒤의
 * 유예 타이머가 live 상태를 degraded(편집 잠김)로 되돌리지 못하게 하는지 검사한다 (QA B1).
 */
test('lifecycle: 빈 문서 확인 뒤 연결 유예 타이머가 만료돼도 편집 잠김(degraded)으로 가지 않는다', async () => {
  const timers = new Map<number, { at: number; run: () => void }>();
  let now = 0;
  let nextId = 0;
  const globals = {
    setTimeout: (run: () => void, delay: number) => {
      timers.set(++nextId, { at: now + delay, run });
      return nextId;
    },
    clearTimeout: (id: number) => timers.delete(id),
    performance: { now: () => now },
  };
  const advance = (ms: number) => {
    const target = now + ms;
    for (;;) {
      const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > target) break;
      now = next[1].at;
      timers.delete(next[0]);
      next[1].run();
    }
    now = target;
  };
  let callbacks: Record<string, (...args: unknown[]) => void> = {};
  class FakeBinding {
    constructor(value: Record<string, (...args: unknown[]) => void>) {
      callbacks = value;
    }
  }
  class FakeConnection {}
  class FakeLifecycle {}
  // 컨트롤러·이벤트 모듈은 실제 구현을 쓰되, 같은 가짜 타이머·시계를 쓰도록 하네스로 다시 읽는다.
  const controllerModule = sourceHookHarness(
    'src/collaboration/channel/diagram/diagram-preview-hydration-controller.ts',
    { yjs: Y, yjsBridge, 'erd-performance-probe': probe },
    globals,
  ).exports;
  const h = sourceHookHarness(
    'src/collaboration/channel/diagram/create-diagram-collaboration-provider-lifecycle.ts',
    {
      'diagram-collaboration-provider-binding': { DiagramCollaborationProviderBinding: FakeBinding },
      'diagram-preview-hydration-controller': controllerModule,
      'diagram-collaboration-provider-events': providerEvents,
      'diagram-collaboration-provider-connection': {
        DiagramCollaborationProviderConnection: FakeConnection,
      },
      'diagram-collaboration-provider-lifecycle': {
        DiagramCollaborationProviderLifecycle: FakeLifecycle,
      },
      YjsProvider: { YjsProvider: class {} },
    },
    globals,
  );
  const create = h.exports.createDiagramCollaborationProviderLifecycle as (
    options: unknown,
    dependencies: unknown,
  ) => unknown;
  const events: CollaborationRuntimeEvent[] = [];
  let state = transitionCollaborationRuntimeState('preview', 'destroy');
  const doc = new Y.Doc();
  create(
    {
      ydoc: doc,
      sharedDocumentEngine: {},
      snapshotCodec: {},
      bootstrap: { content: null, hasYdocSnapshot: false, contentRevision: '1' },
      previewEnabled: false,
      fallbackTimeoutMs: 5_000,
      handoffStartedAt: 0,
      handoffLogPrefix: '[test]',
      dispatchRuntimeEvent: (event: CollaborationRuntimeEvent) => {
        events.push(event);
        state = transitionCollaborationRuntimeState(state, event);
      },
      updatePreviewMode: () => {},
      storeBridge: {
        setConnectionStatus: () => {},
        setConnectionIssue: () => {},
        loadPreview: () => {},
        refreshPersistedCanvasFromYDoc: () => {},
      },
      diagramId: 'd',
      teamId: 't',
      projectId: 'p',
      onProviderReady: () => {},
      onProviderDisposed: () => {},
      onEmptyDocumentInitialized: () => {},
    },
    { transport: {}, contentOnlySnapshotSeeder: {} },
  );
  assert.ok(hydrationController.DiagramPreviewHydrationController, '실제 컨트롤러 모듈을 쓴다');
  callbacks.onConnectionStatusChange('connected');
  callbacks.onEmptyDocumentInitialized();
  assert.equal(state, 'live');
  advance(5_000);
  assert.equal(events.includes('fallback-timeout'), false);
  assert.equal(state, 'live', '빈 문서 확인 뒤 유예 타이머는 편집을 잠그지 않는다');
  doc.destroy();
});
