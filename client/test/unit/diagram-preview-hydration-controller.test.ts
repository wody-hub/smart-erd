import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { DiagramPreviewHydrationController } from '../../src/collaboration/channel/diagram/diagram-preview-hydration-controller.js';
import { DiagramYjsDocumentAdapter } from '../../src/collaboration/yjs/diagram-yjs-document-adapter.js';
import useCanvasStore from '../../src/stores/useCanvasStore.js';
import { getTablesMap } from '../../src/collaboration/yjsBridge.js';
import { transitionCollaborationRuntimeState } from '../../src/collaboration/core/collaboration-session-machine.js';
import type {
  CollaborationRuntimeEvent,
  CollaborationRuntimeState,
} from '../../src/collaboration/core/collaboration-runtime-types.js';

/**
 * 실제 Y.Doc과 가짜 타이머로 preview hydration의 외부 효과를 관찰한다.
 */
function createHarness(context: TestContext) {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  context.mock.method(performance, 'now', () => Date.now());
  const timerFired = context.mock.fn();
  const scheduleTimeout = globalThis.setTimeout;
  context.mock.method(globalThis, 'setTimeout', (callback: () => void, delay?: number) =>
    scheduleTimeout(() => {
      timerFired();
      callback();
    }, delay),
  );
  const info = context.mock.method(console, 'info', () => {});
  const warn = context.mock.method(console, 'warn', () => {});
  const applyBootstrap = context.mock.method(
    DiagramYjsDocumentAdapter.prototype,
    'applyBootstrapToDoc',
  );
  const ydoc = new Y.Doc();
  const remoteDoc = new Y.Doc();
  useCanvasStore.getState().destroyYDoc();
  useCanvasStore.getState().initYDoc(ydoc);
  const tablesMap = getTablesMap(ydoc);
  const unobserve = context.mock.method(tablesMap, 'unobserveDeep');
  const updates = context.mock.fn();
  ydoc.on('update', updates);
  const events: CollaborationRuntimeEvent[] = [];
  const previewModes: boolean[] = [];
  let state: CollaborationRuntimeState = 'preview';
  const dispatchEvent = (event: CollaborationRuntimeEvent) => {
    events.push(event);
    state = transitionCollaborationRuntimeState(state, event);
  };
  const controller = new DiagramPreviewHydrationController({
    ydoc,
    bootstrap: {
      hasYdocSnapshot: true,
      contentRevision: '1',
      content: JSON.stringify({
        nodes: [{ id: 'table-1', position: { x: 0, y: 0 }, data: { label: 'seed', columns: [] } }],
        edges: [{ id: 'stale-edge', source: 'table-1', target: 'table-1' }],
        groups: [{ id: 'stale-group', name: 'seed', tableIds: ['table-1'] }],
      }),
    },
    previewEnabled: true,
    fallbackTimeoutMs: 5_000,
    handoffStartedAt: 0,
    handoffLogPrefix: '[test]',
    dispatchRuntimeEvent: dispatchEvent,
    updatePreviewMode: (next) => previewModes.push(next),
    loadPreview: useCanvasStore.getState().loadPreview,
    refreshPersistedCanvasFromYDoc: () =>
      useCanvasStore.getState().syncFromYDoc({ forceFull: true }),
    getConnectionStatus: () => 'connected',
  });
  context.after(() => {
    controller.dispose();
    useCanvasStore.getState().destroyYDoc();
    remoteDoc.destroy();
  });
  const applyRemoteSnapshot = () => {
    getTablesMap(remoteDoc).set('table-1', new Y.Map([['label', 'remote']]));
    Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(remoteDoc), 'remote');
  };
  controller.start();
  return {
    controller,
    remoteDoc,
    ydoc,
    tablesMap,
    updates,
    applyBootstrap,
    applyRemoteSnapshot,
    events,
    dispatchEvent,
    previewModes,
    info,
    warn,
    unobserve,
    timerFired,
    getState: () => state,
  };
}

for (const { name, connected, waitMs } of [
  { name: 'connected grace', connected: true, waitMs: 1_000 },
  { name: 'total timeout', connected: false, waitMs: 5_000 },
]) {
  test(`${name} keeps empty live doc untouched and degrades only once`, (context) => {
    const h = createHarness(context);
    const initialState = Y.encodeStateAsUpdate(h.ydoc);
    if (connected) h.controller.onConnected(0);

    context.mock.timers.tick(waitMs);

    assert.equal(h.applyBootstrap.mock.callCount(), 0);
    assert.deepEqual(Y.encodeStateAsUpdate(h.ydoc), initialState);
    assert.equal(h.tablesMap.size, 0);
    assert.equal(h.updates.mock.callCount(), 0);
    assert.equal(h.timerFired.mock.callCount(), 1);
    assert.deepEqual(h.previewModes, [true]);
    assert.deepEqual(h.events, ['bootstrap-loaded', 'fallback-timeout']);
    assert.equal(h.getState(), 'degraded');
    assert.equal(h.warn.mock.callCount(), 1);
    assert.equal(h.unobserve.mock.callCount(), 0);

    h.controller.onConnected(waitMs);
    context.mock.timers.tick(10_000);
    assert.deepEqual(h.events, ['bootstrap-loaded', 'fallback-timeout']);
    assert.equal(h.warn.mock.callCount(), 1);
    assert.equal(h.applyBootstrap.mock.callCount(), 0);
    assert.equal(h.updates.mock.callCount(), 0);
    assert.equal(h.timerFired.mock.callCount(), 1);
  });

  test(`remote snapshot after ${name} still unlocks degraded preview`, (context) => {
    const h = createHarness(context);
    if (connected) h.controller.onConnected(0);
    context.mock.timers.tick(waitMs);

    h.applyRemoteSnapshot();

    assert.deepEqual(h.events, ['bootstrap-loaded', 'fallback-timeout', 'remote-snapshot-applied']);
    assert.deepEqual(h.previewModes, [true, false]);
    assert.equal(h.tablesMap.get('table-1')?.get('label'), 'remote');
    assert.equal(h.getState(), 'live');
    assert.equal(h.info.mock.calls[h.info.mock.calls.length - 1]?.arguments[2], 'remote');
    assert.equal(h.unobserve.mock.callCount(), 1);
    context.mock.timers.tick(10_000);
    assert.equal(h.events.length, 3);
    assert.equal(h.warn.mock.callCount(), 1);
    assert.equal(h.applyBootstrap.mock.callCount(), 0);
    assert.equal(h.timerFired.mock.callCount(), 1);
  });
}

test('remote snapshot before timeout unlocks preview and cancels both timers', (context) => {
  const h = createHarness(context);
  h.controller.onConnected(0);
  context.mock.timers.tick(500);

  h.applyRemoteSnapshot();

  assert.deepEqual(h.events, ['bootstrap-loaded', 'remote-snapshot-applied']);
  assert.deepEqual(h.previewModes, [true, false]);
  assert.equal(h.info.mock.calls[h.info.mock.calls.length - 1]?.arguments[2], 'remote');
  assert.equal(h.unobserve.mock.callCount(), 1);
  context.mock.timers.tick(10_000);
  assert.deepEqual(h.events, ['bootstrap-loaded', 'remote-snapshot-applied']);
  assert.equal(h.warn.mock.callCount(), 0);
  assert.equal(h.applyBootstrap.mock.callCount(), 0);
  assert.equal(h.timerFired.mock.callCount(), 0);
});

for (const degraded of [false, true]) {
  test(`dispose clears timers and observer (${degraded ? 'degraded' : 'waiting'})`, (context) => {
    const h = createHarness(context);
    h.controller.onConnected(0);
    if (degraded) context.mock.timers.tick(1_000);
    h.controller.dispose();
    const events = [...h.events];
    const warningCount = h.warn.mock.callCount();

    context.mock.timers.tick(10_000);
    h.applyRemoteSnapshot();

    assert.deepEqual(h.events, events);
    assert.deepEqual(h.previewModes, [true, false]);
    assert.equal(h.unobserve.mock.callCount(), 1);
    assert.equal(h.warn.mock.callCount(), warningCount);
    assert.equal(h.applyBootstrap.mock.callCount(), 0);
    assert.equal(h.timerFired.mock.callCount(), degraded ? 1 : 0);
  });
}

for (const scenario of ['empty', 'deleted', 'reconnect', 'late'] as const) {
  test(`${scenario} remote empty snapshot clears stale preview and unlocks without seeding`, (context) => {
    const h = createHarness(context);
    assert.equal(useCanvasStore.getState().nodes.length, 1);
    h.controller.onConnected(0);
    if (scenario === 'deleted') {
      const remoteTables = getTablesMap(h.remoteDoc);
      remoteTables.set('deleted-table', new Y.Map([['label', 'deleted']]));
      remoteTables.delete('deleted-table');
    }
    if (scenario === 'reconnect') {
      for (const event of ['disconnect', 'reconnect-start', 'ws-connected'] as const) {
        h.dispatchEvent(event);
      }
      h.controller.onSyncStateChange(false);
      h.controller.onConnected(100);
    }
    if (scenario === 'late') {
      context.mock.timers.tick(5_000);
      assert.equal(h.getState(), 'degraded');
    }
    Y.applyUpdate(h.ydoc, Y.encodeStateAsUpdate(h.remoteDoc), 'remote');
    const snapshotState = Y.encodeStateAsUpdate(h.ydoc);
    const updateCount = h.updates.mock.callCount();
    h.controller.onSyncStateChange(true);
    h.controller.onSyncStateChange(true);

    assert.equal(h.getState(), 'live');
    assert.deepEqual(h.previewModes, [true, false]);
    assert.deepEqual(useCanvasStore.getState().nodes, []);
    assert.deepEqual(useCanvasStore.getState().edges, []);
    assert.deepEqual(useCanvasStore.getState().groups, []);
    assert.equal(h.tablesMap.size, 0);
    assert.deepEqual(Y.encodeStateAsUpdate(h.ydoc), snapshotState);
    assert.equal(h.updates.mock.callCount(), updateCount);
    assert.equal(h.applyBootstrap.mock.callCount(), 0);
    assert.equal(h.unobserve.mock.callCount(), 1);
    assert.equal(h.events.filter((event) => event === 'remote-snapshot-applied').length, 1);
    context.mock.timers.tick(10_000);
    assert.equal(h.warn.mock.callCount(), scenario === 'late' ? 1 : 0);
  });
}

/**
 * 미리보기 없이(bootstrap content 없음, 테이블 0개) 열린 문서의 컨트롤러를 만든다.
 */
function createNoPreviewHarness(context: TestContext) {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  context.mock.method(performance, 'now', () => Date.now());
  context.mock.method(console, 'info', () => {});
  context.mock.method(console, 'warn', () => {});
  const events: CollaborationRuntimeEvent[] = [];
  const controller = new DiagramPreviewHydrationController({
    ydoc: new Y.Doc(),
    bootstrap: { hasYdocSnapshot: true, contentRevision: '1', content: null } as never,
    previewEnabled: false,
    fallbackTimeoutMs: 5_000,
    handoffStartedAt: 0,
    handoffLogPrefix: '[test]',
    dispatchRuntimeEvent: (event) => events.push(event),
    updatePreviewMode: () => {},
    loadPreview: () => {},
    refreshPersistedCanvasFromYDoc: () => {},
    getConnectionStatus: () => 'connected',
  });
  context.after(() => controller.dispose());
  return { controller, events };
}

test('no-preview doc: remote sync cancels the connected grace timer so it cannot degrade later', (context) => {
  const h = createNoPreviewHarness(context);
  h.controller.onConnected(0);
  h.controller.onSyncStateChange(true);

  context.mock.timers.tick(10_000);

  assert.equal(h.events.includes('fallback-timeout'), false);
});

test('no-preview doc: connected after sync does not start a grace timer', (context) => {
  const h = createNoPreviewHarness(context);
  h.controller.onSyncStateChange(true);
  h.controller.onConnected(0);

  context.mock.timers.tick(10_000);

  assert.equal(h.events.includes('fallback-timeout'), false);
});

test('no-preview doc: without remote sync the grace timer still degrades', (context) => {
  const h = createNoPreviewHarness(context);
  h.controller.onConnected(0);

  context.mock.timers.tick(1_000);

  assert.equal(h.events.filter((event) => event === 'fallback-timeout').length, 1);
});

test('빈 문서 확인은 원격 sync와 같이 연결 유예 타이머를 끄므로 1초 뒤 degraded로 고착되지 않는다 (QA B1)', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  context.mock.method(performance, 'now', () => Date.now());
  context.mock.method(console, 'info', () => {});
  context.mock.method(console, 'warn', () => {});
  const ydoc = new Y.Doc();
  const events: CollaborationRuntimeEvent[] = [];
  let state: CollaborationRuntimeState = 'preview';
  const dispatchEvent = (event: CollaborationRuntimeEvent) => {
    events.push(event);
    state = transitionCollaborationRuntimeState(state, event);
  };
  const controller = new DiagramPreviewHydrationController({
    ydoc,
    bootstrap: { hasYdocSnapshot: false, contentRevision: '1', content: null },
    previewEnabled: false,
    fallbackTimeoutMs: 5_000,
    handoffStartedAt: 0,
    handoffLogPrefix: '[test]',
    dispatchRuntimeEvent: dispatchEvent,
    updatePreviewMode: () => {},
    loadPreview: () => {},
    refreshPersistedCanvasFromYDoc: () => {},
    getConnectionStatus: () => 'connected',
  });
  context.after(() => {
    controller.dispose();
    ydoc.destroy();
  });
  controller.start();
  dispatchEvent('ws-connected');
  controller.onConnected(0);
  // 서버의 빈 문서 확인(0x0F)을 lifecycle이 전달한다.
  controller.onEmptyDocumentConfirmed();
  dispatchEvent('remote-snapshot-applied');
  assert.equal(state, 'live');
  context.mock.timers.tick(5_000);
  assert.equal(events.includes('fallback-timeout'), false, '늦은 유예 타이머가 degraded로 되돌리면 안 된다');
  assert.equal(state, 'live');
});
