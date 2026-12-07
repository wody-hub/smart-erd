import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as Y from 'yjs';
import * as ws from '../../src/constants/ws.js';
import * as protocolConstants from '../../src/constants/collaboration-protocol.js';
import { ClientProtocolGate, isProtocolTooOldError } from '../../src/lib/collaboration-protocol.js';
import { isDiagramDocumentReady } from '../../src/collaboration/channel/diagram/diagram-document-mutation-session.js';
import { sourceHookHarness } from '../helpers/source-hook-harness.js';

type Lifecycle = {
  onProviderReady: (provider: unknown) => void;
  onConnectionStatusChange: (status: string) => void;
  onSyncStateChange: (synced: boolean) => void;
  onEmptyDocumentInitialized: () => void;
  updatePreviewMode: (preview: boolean) => void;
};
for (const room of ['empty', 'snapshot-null-content', 'populated']) {
  test(`${room}: explicit server confirmation initializes only an empty room per connection`, async () => {
    const doc = new Y.Doc();
    let connectionStatus = 'disconnected';
    let ready = () => false;
    const sockets: FakeSocket[] = [];
    class FakeSocket {
      static OPEN = 1;
      static CONNECTING = 0;
      readyState = 0;
      onopen = () => {};
      onclose = (_event: unknown) => {};
      onmessage = (_event: { data: ArrayBuffer }) => {};
      sent: Uint8Array[] = [];
      constructor(readonly url: string) {
        sockets.push(this);
      }
      send(bytes: Uint8Array) {
        this.sent.push(bytes);
      }
      close() {
        this.readyState = 3;
        this.onclose({ code: 1000, reason: '' });
      }
      receive(bytes: Uint8Array) {
        this.onmessage({ data: bytes.buffer as ArrayBuffer });
      }
      open() {
        this.readyState = 1;
        this.onopen();
      }
    }
    const clock = testClock();
    const ph = sourceHookHarness(
      'src/collaboration/YjsProvider.ts',
      {
        yjs: Y,
        'collaboration-protocol': {
          ...protocolConstants,
          collaborationProtocolGate: new ClientProtocolGate(),
          isProtocolTooOldError,
        },
        ws,
        platform: { getWsBaseUrl: () => 'ws://local' },
      },
      { WebSocket: FakeSocket, TextEncoder, ArrayBuffer, ...clock.globals },
    );
    const Provider = ph.exports.YjsProvider as new (...args: unknown[]) => {
      connect: () => void;
      destroy: () => void;
      isSynced: () => boolean;
      onConnectionStatusChange: unknown;
      onSyncStateChange: unknown;
      onEmptyDocumentInitialized: unknown;
    };
    const h = sourceHookHarness(
      'src/collaboration/channel/diagram/use-diagram-collaboration-runtime.ts',
      {
        useCollaborationStore: {
          __esModule: true,
          default: Object.assign(() => connectionStatus, {
            getState: () => ({ connectionStatus }),
          }),
        },
        useCanvasStore: { __esModule: true, default: () => () => {} },
        'diagram-document-mutation-session': { isDiagramDocumentReady },
        'use-diagram-collaboration-store-bridge': {
          useDiagramCollaborationStoreBridge: () => ({}),
        },
        'use-diagram-runtime-bootstrap': {
          useDiagramRuntimeBootstrap: () => ({
            collaborationBootstrap: {
              hasYdocSnapshot: room === 'snapshot-null-content',
              content: room === 'populated' ? '{}' : null,
              contentRevision: '1',
            },
            previewEnabled: room === 'populated',
            sharedDocumentEngine: { exportSnapshot: () => Y.encodeStateAsUpdate(doc) },
            snapshotCodec: {},
            contentOnlySnapshotSeeder: {},
          }),
        },
        'use-collaboration-session': { useCollaborationSession: () => ({ runtimeState: 'live' }) },
        'collaboration-preview-sync-status': { toPreviewSyncStatus: () => 'live' },
        'use-diagram-document-runtime': {
          useDiagramDocumentRuntime: (params: { isCommandReady: () => boolean }) => {
            ready = params.isCommandReady;
            return {};
          },
        },
        'create-diagram-collaboration-provider-lifecycle': {
          createDiagramCollaborationProviderLifecycle: (options: unknown) => options,
        },
      },
    );
    const hook = h.exports.useDiagramCollaborationRuntime as (...args: unknown[]) => {
      createProviderLifecycle: (params: unknown) => Lifecycle;
      getHydratedSnapshot: () => Uint8Array | null;
      getHydratedContentRevision: () => string | null;
      getRemoteHydrationGeneration: () => number;
    };
    const runtime = h.render(() => hook(undefined, undefined, 0, true));
    const lifecycle = runtime.createProviderLifecycle({
      diagramId: 'd',
      updatePreviewMode: () => {},
      onProviderReady: () => {},
      onProviderDisposed: () => {},
    });
    const provider = new Provider(doc, {
      diagramId: 'd',
      getTicket: async () => ({ ticket: '', userId: 'u' }),
    });
    provider.onConnectionStatusChange = (status: string) => {
      connectionStatus = status;
      lifecycle.onConnectionStatusChange(status);
    };
    provider.onSyncStateChange = lifecycle.onSyncStateChange;
    provider.onEmptyDocumentInitialized = lifecycle.onEmptyDocumentInitialized;
    lifecycle.onProviderReady(provider);
    provider.connect();
    await new Promise<void>((resolve) => setImmediate(resolve));
    sockets[0].open();
    // 요청 4 세션은 서버 capability로 협상이 확정돼야 빈 문서 확인을 받아들인다.
    sockets[0].receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
    assert.equal(ready(), false, '첫 연결도 서버 확인 전에는 편집할 수 없다');
    clock.advance(5_000);
    assert.equal(ready(), false, '5초 동안 확인이 없으면 계속 편집을 차단한다');
    assert.match(sockets[0].url, /protocolVersion=4/);
    sockets[0].receive(new Uint8Array([0x0f]));
    assert.equal(ready(), room === 'empty');
    assert.equal(provider.isSynced(), false, '빈 문서 확인은 실제 sync가 아니다');
    assert.equal(runtime.getHydratedSnapshot(), null, '빈 문서는 저장 기준이 아니다');
    assert.equal(doc.store.clients.size, 0, '확인 응답으로 내용을 시딩하지 않는다');
    sockets[0].close();
    clock.advance(1_000);
    await new Promise<void>((resolve) => setImmediate(resolve));
    sockets[1].open();
    // 재연결도 요청과 같은 capability(4)로 확정돼야 한다(낮으면 강등 종결).
    sockets[1].receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
    sockets[1].receive(new Uint8Array([ws.WS_MSG_TYPE.SYNC_STEP2, 0, 0]));
    assert.equal(ready(), false, 'peer의 빈 STEP2는 편집이나 전체 저장을 허용하지 않는다');
    assert.equal(runtime.getHydratedSnapshot(), null);
    sockets[0].receive(new Uint8Array([0x0f]));
    sockets[0].receive(new Uint8Array([ws.WS_MSG_TYPE.SYNC_STEP2, 0, 0]));
    sockets[0].onclose({ code: 1000, reason: '' });
    assert.equal(ready(), false, '이전 연결의 지연 확인과 sync는 새 세대를 초기화하지 않는다');
    assert.equal(provider.isSynced(), false);
    clock.advance(5_000);
    assert.equal(ready(), false, '재연결도 시간 경과만으로 초기화하지 않는다');
    sockets[1].receive(new Uint8Array([0x0f]));
    assert.equal(ready(), room === 'empty', '재연결에는 새 서버 확인이 필요하다');
    assert.equal(runtime.getRemoteHydrationGeneration(), 0, '빈 확인은 원격 수화가 아니다');
    if (room === 'empty') {
      doc.getMap('tables').set('first-local-edit', 'a');
      assert.ok(runtime.getHydratedSnapshot(), '첫 편집 이후에는 빈 초기 기준으로 저장한다');
      assert.equal(runtime.getHydratedContentRevision(), '1');
    } else {
      sockets[1].receive(new Uint8Array([ws.WS_MSG_TYPE.SNAPSHOT_RESPONSE, 0, 0]));
      assert.equal(provider.isSynced(), true);
      assert.equal(ready(), room === 'snapshot-null-content');
      lifecycle.updatePreviewMode(false);
      assert.equal(ready(), true, '실제 sync와 preview 해제 후 편집할 수 있다');
      assert.equal(runtime.getRemoteHydrationGeneration(), 1);
    }
    provider.destroy();
    doc.destroy();
  });
}

/**
 * 지정한 시간만큼 provider 타이머를 실행하는 테스트 시계를 만든다.
 *
 * @returns 타이머 전역 함수와 시간 진행 함수
 */
function testClock() {
  let now = 0;
  let nextId = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  return {
    globals: {
      setTimeout: (run: () => void, delay: number) => {
        timers.set(++nextId, { at: now + delay, run });
        return nextId;
      },
      clearTimeout: (id: number) => timers.delete(id),
    },
    advance: (ms: number) => {
      const target = now + ms;
      while (true) {
        const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > target) break;
        now = next[1].at;
        timers.delete(next[0]);
        next[1].run();
      }
      now = target;
    },
  };
}

for (const negotiated of [undefined, 1, 2, 3, 4]) {
  test(`프로토콜 ${negotiated ?? '구 서버'}: peer STEP2와 서버 handoff의 준비 상태를 구분한다`, async () => {
    const doc = new Y.Doc();
    const clock = testClock();
    class Socket {
      static OPEN = 1;
      static CONNECTING = 0;
      static current: Socket;
      readyState = 0;
      sent: Uint8Array[] = [];
      onopen = () => {};
      onmessage = (_event: { data: ArrayBuffer }) => {};
      constructor() {
        Socket.current = this;
      }
      send(bytes: Uint8Array) {
        this.sent.push(bytes);
      }
      close() {
        this.readyState = 3;
      }
      receive(bytes: Uint8Array) {
        this.onmessage({ data: bytes.buffer as ArrayBuffer });
      }
    }
    const h = sourceHookHarness(
      'src/collaboration/YjsProvider.ts',
      {
        yjs: Y,
        'collaboration-protocol': {
          ...protocolConstants,
          collaborationProtocolGate: new ClientProtocolGate(),
          isProtocolTooOldError,
        },
        ws,
        platform: { getWsBaseUrl: () => 'ws://local' },
      },
      { WebSocket: Socket, TextEncoder, ArrayBuffer, ...clock.globals },
    );
    const Provider = h.exports.YjsProvider as new (...args: unknown[]) => {
      connect: () => void;
      destroy: () => void;
      isSynced: () => boolean;
      onInitializationDelayed: (() => void) | null;
      onSyncStateChange: ((next: boolean) => void) | null;
    };
    // 명시적 v1/v2 요청은 기존 STEP2 규칙을 쓴다. 요청과 같은 capability만 확정이다(낮으면 강등).
    const provider = new Provider(doc, {
      diagramId: 'd',
      getTicket: async () => ({ ticket: '' }),
      ...(negotiated === 1 || negotiated === 2 || negotiated === 3
        ? { protocolVersion: negotiated }
        : {}),
    });
    let delayed = 0;
    let hydratedBaseline: Uint8Array | null = null;
    provider.onInitializationDelayed = () => delayed++;
    provider.onSyncStateChange = (next) => {
      hydratedBaseline = next ? Y.encodeStateAsUpdate(doc) : null;
    };
    provider.connect();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const socket = Socket.current;
    socket.readyState = 1;
    socket.onopen();
    if (negotiated !== undefined)
      socket.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, negotiated]));
    socket.receive(new Uint8Array([ws.WS_MSG_TYPE.SYNC_STEP2, 0, 0]));
    // capability 없는 구 서버에 기본 요청(4)을 보내면 handoff 없이는 준비되지 않는다(명시 v1/v2만 기존 규칙).
    const handoffOnly = negotiated === undefined || negotiated === 3 || negotiated === 4;
    assert.equal(provider.isSynced(), !handoffOnly);
    if (handoffOnly) {
      assert.equal(hydratedBaseline, null);
      clock.advance(60_000);
      assert.equal(provider.isSynced(), false, '시간 경과는 편집/저장 게이트를 열지 않는다');
      assert.equal(delayed, 1);
      assert.equal(
        socket.sent.filter((m) => m[0] === ws.WS_MSG_TYPE.SNAPSHOT_REQUEST_V2).length,
        4,
      );
      if (negotiated === undefined) {
        // capability가 끝내 오지 않으면 handoff가 와도 문서 송신은 열지 않는다(협상 미확정).
        doc.getMap('tables').set('local', 'edit');
        assert.equal(socket.sent.filter((m) => m[0] === ws.WS_MSG_TYPE.YJS_UPDATE).length, 0);
      }
      const remote = new Y.Doc();
      remote.getMap('tables').set('server', 'hydrated');
      const update = Y.encodeStateAsUpdate(remote);
      socket.receive(new Uint8Array([ws.WS_MSG_TYPE.SNAPSHOT_RESPONSE_V2, ...update]));
      assert.equal(doc.getMap('tables').get('server'), 'hydrated', '읽기용 문서 적용은 계속한다');
      if (negotiated === undefined) {
        // capability가 없으면 협상이 확정되지 않은 것이므로 handoff로도 ready를 열지 않는다.
        assert.equal(provider.isSynced(), false);
        assert.equal(hydratedBaseline, null);
      } else {
        assert.equal(provider.isSynced(), true);
        assert.ok(hydratedBaseline);
      }
      remote.destroy();
    }
    provider.destroy();
    const count = socket.sent.length;
    clock.advance(60_000);
    assert.equal(socket.sent.length, count);
    doc.destroy();
  });
}

test('요청 4를 서버가 1로 강등하면 peer STEP2도 서버 snapshot도 편집·저장 게이트를 열지 않는다', async () => {
  const doc = new Y.Doc();
  const clock = testClock();
  class Socket {
    static OPEN = 1;
    static CONNECTING = 0;
    static current: Socket;
    readyState = 0;
    sent: Uint8Array[] = [];
    onopen = () => {};
    onmessage = (_event: { data: ArrayBuffer }) => {};
    constructor() {
      Socket.current = this;
    }
    send(bytes: Uint8Array) {
      this.sent.push(bytes);
    }
    close() {
      this.readyState = 3;
    }
    receive(bytes: Uint8Array) {
      this.onmessage({ data: bytes.buffer as ArrayBuffer });
    }
  }
  const h = sourceHookHarness(
    'src/collaboration/YjsProvider.ts',
    {
      yjs: Y,
      'collaboration-protocol': {
        ...protocolConstants,
        collaborationProtocolGate: new ClientProtocolGate(),
        isProtocolTooOldError,
      },
      ws,
      platform: { getWsBaseUrl: () => 'ws://local' },
    },
    { WebSocket: Socket, TextEncoder, ArrayBuffer, ...clock.globals },
  );
  const Provider = h.exports.YjsProvider as new (...args: unknown[]) => {
    connect: () => void;
    destroy: () => void;
    isSynced: () => boolean;
    onConnectionIssueDetected: ((issue: string | null) => void) | null;
  };
  const provider = new Provider(doc, { diagramId: 'd', getTicket: async () => ({ ticket: '' }) });
  const issues: (string | null)[] = [];
  provider.onConnectionIssueDetected = (issue) => issues.push(issue);
  provider.connect();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const socket = Socket.current;
  socket.readyState = 1;
  socket.onopen();
  socket.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 1]));
  assert.equal(issues.at(-1), 'server-protocol-unsupported', '강등은 사용자에게 보이는 연결 문제다');
  assert.equal(socket.readyState, 3, '강등은 종결이라 소켓을 닫는다');
  socket.receive(new Uint8Array([ws.WS_MSG_TYPE.SYNC_STEP2, 0, 0]));
  assert.equal(provider.isSynced(), false, '강등된 연결의 peer STEP2는 편집을 열지 않는다');
  const remote = new Y.Doc();
  remote.getMap('tables').set('server', 'hydrated');
  socket.receive(
    new Uint8Array([ws.WS_MSG_TYPE.SNAPSHOT_RESPONSE_V2, ...Y.encodeStateAsUpdate(remote)]),
  );
  assert.equal(provider.isSynced(), false, '강등된 연결의 서버 snapshot도 편집을 열지 않는다');
  remote.destroy();
  provider.destroy();
  doc.destroy();
});

test('Astra ⑤ 규칙: 요청 4 세션은 capability 확정 전 문서 송신(0x03)을 대기시키고 확정 후 보낸다', async () => {
  const doc = new Y.Doc();
  const clock = testClock();
  class Socket {
    static OPEN = 1;
    static CONNECTING = 0;
    static current: Socket;
    readyState = 0;
    sent: Uint8Array[] = [];
    onopen = () => {};
    onmessage = (_event: { data: ArrayBuffer }) => {};
    constructor() {
      Socket.current = this;
    }
    send(bytes: Uint8Array) {
      this.sent.push(bytes);
    }
    close() {
      this.readyState = 3;
    }
    receive(bytes: Uint8Array) {
      this.onmessage({ data: bytes.buffer as ArrayBuffer });
    }
  }
  const h = sourceHookHarness(
    'src/collaboration/YjsProvider.ts',
    {
      yjs: Y,
      'collaboration-protocol': { ...protocolConstants, collaborationProtocolGate: new ClientProtocolGate(), isProtocolTooOldError },
      ws,
      platform: { getWsBaseUrl: () => 'ws://local' },
    },
    { WebSocket: Socket, TextEncoder, ArrayBuffer, ...clock.globals },
  );
  const Provider = h.exports.YjsProvider as new (...args: unknown[]) => { connect: () => void; destroy: () => void };
  const provider = new Provider(doc, { diagramId: 'd', getTicket: async () => ({ ticket: '' }) });
  provider.connect();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const socket = Socket.current;
  socket.readyState = 1;
  socket.onopen();
  const updates = () => socket.sent.filter((m) => m[0] === ws.WS_MSG_TYPE.YJS_UPDATE).length;
  const step2 = () => socket.sent.filter((m) => m[0] === ws.WS_MSG_TYPE.SYNC_STEP2).length;
  doc.getMap('tables').set('before', 'capability');
  socket.receive(new Uint8Array([ws.WS_MSG_TYPE.SYNC_STEP1, ...Y.encodeStateVector(new Y.Doc())]));
  assert.equal(updates(), 0, '협상 전 로컬 변경은 송신하지 않는다');
  assert.equal(step2(), 0, '협상 전 peer STEP1에 응답하지 않는다');
  socket.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
  assert.equal(updates(), 1, '협상 확정 후 대기 변경을 보낸다');
  const remote = new Y.Doc();
  Y.applyUpdate(remote, socket.sent.filter((m) => m[0] === ws.WS_MSG_TYPE.YJS_UPDATE)[0].subarray(1));
  assert.equal(remote.getMap('tables').get('before'), 'capability');
  remote.destroy();
  provider.destroy();
  doc.destroy();
});

test('Astra ⑤ 규칙: 4→1 강등은 종결 — 소켓을 닫고 이후 0x02/0x03을 보내지 않으며 자동 재연결하지 않는다', async () => {
  const doc = new Y.Doc();
  const clock = testClock();
  const sockets: Socket[] = [];
  class Socket {
    static OPEN = 1;
    static CONNECTING = 0;
    readyState = 0;
    sent: Uint8Array[] = [];
    closed = false;
    onopen = () => {};
    onclose = (_event: unknown) => {};
    onmessage = (_event: { data: ArrayBuffer }) => {};
    constructor() {
      sockets.push(this);
    }
    send(bytes: Uint8Array) {
      this.sent.push(bytes);
    }
    close() {
      this.closed = true;
      this.readyState = 3;
      this.onclose({ code: 1000, reason: '' });
    }
    receive(bytes: Uint8Array) {
      this.onmessage({ data: bytes.buffer as ArrayBuffer });
    }
  }
  const h = sourceHookHarness(
    'src/collaboration/YjsProvider.ts',
    {
      yjs: Y,
      'collaboration-protocol': { ...protocolConstants, collaborationProtocolGate: new ClientProtocolGate(), isProtocolTooOldError },
      ws,
      platform: { getWsBaseUrl: () => 'ws://local' },
    },
    { WebSocket: Socket, TextEncoder, ArrayBuffer, ...clock.globals },
  );
  const Provider = h.exports.YjsProvider as new (...args: unknown[]) => {
    connect: () => void;
    destroy: () => void;
    isSynced: () => boolean;
    onConnectionStatusChange: ((status: string) => void) | null;
    onConnectionIssueDetected: ((issue: string | null) => void) | null;
  };
  const provider = new Provider(doc, { diagramId: 'd', getTicket: async () => ({ ticket: '' }) });
  const statuses: string[] = [];
  const issues: (string | null)[] = [];
  provider.onConnectionStatusChange = (status) => statuses.push(status);
  provider.onConnectionIssueDetected = (issue) => issues.push(issue);
  provider.connect();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const socket = sockets[0];
  socket.readyState = 1;
  socket.onopen();
  socket.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 1]));
  assert.equal(socket.closed, true, '강등된 연결은 닫는다');
  assert.equal(statuses.at(-1), 'disconnected');
  assert.equal(issues.at(-1), 'server-protocol-unsupported');
  doc.getMap('tables').set('after', 'downgrade');
  assert.equal(socket.sent.filter((m) => m[0] === ws.WS_MSG_TYPE.YJS_UPDATE).length, 0);
  assert.equal(socket.sent.filter((m) => m[0] === ws.WS_MSG_TYPE.SYNC_STEP2).length, 0);
  clock.advance(120_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(sockets.length, 1, '강등은 자동 재연결 대상이 아니다');
  assert.equal(provider.isSynced(), false);
  provider.destroy();
  doc.destroy();
});

test('E (Sol ⑤): 오프라인 변경은 onopen에서도 capability 확정 전엔 보내지 않고, capability 없는 0x0F로 편집을 열지 않는다', async () => {
  const doc = new Y.Doc();
  const clock = testClock();
  class Socket {
    static OPEN = 1;
    static CONNECTING = 0;
    static current: Socket;
    readyState = 0;
    sent: Uint8Array[] = [];
    onopen = () => {};
    onmessage = (_event: { data: ArrayBuffer }) => {};
    constructor() {
      Socket.current = this;
    }
    send(bytes: Uint8Array) {
      this.sent.push(bytes);
    }
    close() {
      this.readyState = 3;
    }
    receive(bytes: Uint8Array) {
      this.onmessage({ data: bytes.buffer as ArrayBuffer });
    }
  }
  const h = sourceHookHarness(
    'src/collaboration/YjsProvider.ts',
    {
      yjs: Y,
      'collaboration-protocol': { ...protocolConstants, collaborationProtocolGate: new ClientProtocolGate(), isProtocolTooOldError },
      ws,
      platform: { getWsBaseUrl: () => 'ws://local' },
    },
    { WebSocket: Socket, TextEncoder, ArrayBuffer, ...clock.globals },
  );
  const Provider = h.exports.YjsProvider as new (...args: unknown[]) => {
    connect: () => void;
    destroy: () => void;
    isSynced: () => boolean;
    hasUnsentLocalChanges: () => boolean;
    onEmptyDocumentInitialized: (() => void) | null;
  };
  const provider = new Provider(doc, { diagramId: 'd', getTicket: async () => ({ ticket: '' }) });
  let emptyConfirmed = 0;
  provider.onEmptyDocumentInitialized = () => emptyConfirmed++;
  // 오프라인(소켓 전) 편집
  doc.getMap('tables').set('offline', 'edit');
  assert.equal(provider.hasUnsentLocalChanges(), true);
  provider.connect();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const socket = Socket.current;
  socket.readyState = 1;
  socket.onopen();
  const updates = () => socket.sent.filter((m) => m[0] === ws.WS_MSG_TYPE.YJS_UPDATE).length;
  assert.equal(updates(), 0, 'onopen의 대기 flush도 협상 전엔 보내지 않는다');
  socket.receive(new Uint8Array([0x0f]));
  assert.equal(emptyConfirmed, 0, 'capability 없는 빈 문서 확인은 편집을 열지 않는다');
  socket.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
  assert.equal(updates(), 1, '협상 확정 후 오프라인 편집을 보낸다');
  assert.equal(provider.hasUnsentLocalChanges(), false);
  socket.receive(new Uint8Array([0x0f]));
  assert.equal(emptyConfirmed, 1);
  provider.destroy();
  doc.destroy();
});


/** 가짜 소켓 provider 하네스. @returns 하네스 */
function providerHarness() {
  const clock = testClock();
  const sockets: Array<{
    readyState: number;
    sent: Uint8Array[];
    closed: boolean;
    onopen: () => void;
    onclose: (event: unknown) => void;
    onmessage: (event: { data: ArrayBuffer }) => void;
    receive: (bytes: Uint8Array) => void;
    open: () => void;
    close: () => void;
  }> = [];
  class Socket {
    static OPEN = 1;
    static CONNECTING = 0;
    readyState = 0;
    sent: Uint8Array[] = [];
    closed = false;
    onopen = () => {};
    onclose = (_event: unknown) => {};
    onmessage = (_event: { data: ArrayBuffer }) => {};
    constructor() {
      sockets.push(this);
    }
    send(bytes: Uint8Array) {
      this.sent.push(bytes);
    }
    close() {
      this.closed = true;
      this.readyState = 3;
      this.onclose({ code: 1000, reason: '' });
    }
    receive(bytes: Uint8Array) {
      this.onmessage({ data: bytes.buffer as ArrayBuffer });
    }
    open() {
      this.readyState = 1;
      this.onopen();
    }
  }
  const h = sourceHookHarness(
    'src/collaboration/YjsProvider.ts',
    {
      yjs: Y,
      'collaboration-protocol': {
        ...protocolConstants,
        collaborationProtocolGate: new ClientProtocolGate(),
        isProtocolTooOldError,
      },
      ws,
      platform: { getWsBaseUrl: () => 'ws://local' },
    },
    { WebSocket: Socket, TextEncoder, ArrayBuffer, AbortController, ...clock.globals },
  );
  const Provider = h.exports.YjsProvider as new (...args: unknown[]) => {
    connect: () => void;
    retrySync: () => void;
    destroy: () => void;
    isSynced: () => boolean;
    hasUnsentLocalChanges: () => boolean;
    onConnectionIssueDetected: ((issue: string | null) => void) | null;
    onInitializationDelayed: (() => void) | null;
  };
  const updates = (socket: { sent: Uint8Array[] }) =>
    socket.sent.filter((m) => m[0] === ws.WS_MSG_TYPE.YJS_UPDATE);
  return { clock, sockets, Provider, updates, settle: () => new Promise<void>((r) => setImmediate(r)) };
}

test('retry replaces a socket missing its capability and preserves the queued Y.Doc edits', async () => {
  const { clock, sockets, Provider, updates, settle } = providerHarness();
  let tickets = 0;
  let delayed = 0;
  const doc = new Y.Doc();
  const remote = new Y.Doc();
  const provider = new Provider(doc, {
    diagramId: 'd',
    getTicket: async () => ({ ticket: String(++tickets) }),
    requiresSnapshot: true,
  });
  try {
    provider.onInitializationDelayed = () => delayed++;
    doc.getText('body').insert(0, 'Queued edit');
    provider.connect();
    await settle();
    sockets[0]!.open();
    clock.advance(8_000);
    assert.equal(delayed, 1);
    assert.equal(provider.hasUnsentLocalChanges(), true);
    assert.equal(updates(sockets[0]!).length, 0);

    provider.retrySync();
    await settle();
    assert.equal(tickets, 2, 'missing capability requires a new ticket');
    assert.equal(sockets.length, 2);
    assert.equal(sockets[0]!.closed, true);
    assert.equal(provider.hasUnsentLocalChanges(), true);

    sockets[1]!.open();
    sockets[0]!.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
    assert.equal(updates(sockets[1]!).length, 0, 'old socket capability cannot unlock writes');
    sockets[1]!.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
    assert.equal(updates(sockets[1]!).length, 0);
    assert.equal(provider.isSynced(), false);
    remote.getMap('metadata').set('origin', 'server');
    sockets[1]!.receive(
      new Uint8Array([ws.WS_MSG_TYPE.SNAPSHOT_RESPONSE_V2, ...Y.encodeStateAsUpdate(remote)]),
    );
    assert.equal(provider.isSynced(), true);
    assert.equal(updates(sockets[1]!).length, 1);
    Y.applyUpdate(remote, updates(sockets[1]!)[0]!.subarray(1));
    assert.equal(remote.getText('body').toString(), 'Queued edit');
    assert.equal(doc.getText('body').toString(), 'Queued edit');
  } finally {
    provider.destroy();
    doc.destroy();
    remote.destroy();
  }
});

test('Astra 공백 1: 4→3 capability는 강등으로 종결된다 — 대기 0x03 0건, 스냅샷 뒤에도 편집 잠김, 자동 재연결 없음', async () => {
  const { clock, sockets, Provider, updates, settle } = providerHarness();
  const doc = new Y.Doc();
  doc.getMap('tables').set('offline', 'edit');
  const provider = new Provider(doc, { diagramId: 'd', getTicket: async () => ({ ticket: '' }) });
  const issues: (string | null)[] = [];
  provider.onConnectionIssueDetected = (issue) => issues.push(issue);
  provider.connect();
  await settle();
  sockets[0].open();
  sockets[0].receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 3]));
  assert.equal(sockets[0].closed, true);
  assert.equal(issues.at(-1), 'server-protocol-unsupported');
  assert.equal(updates(sockets[0]).length, 0, '4→3에서도 대기 변경을 보내지 않는다');
  const remote = new Y.Doc();
  remote.getMap('tables').set('server', 'x');
  sockets[0].receive(new Uint8Array([ws.WS_MSG_TYPE.SNAPSHOT_RESPONSE_V2, ...Y.encodeStateAsUpdate(remote)]));
  assert.equal(provider.isSynced(), false);
  clock.advance(120_000);
  await settle();
  assert.equal(sockets.length, 1);
  assert.equal(doc.getMap('tables').get('offline'), 'edit', '미송신 편집은 문서에 남아 있다(폐기·되살리기 없음)');
  remote.destroy();
  provider.destroy();
  doc.destroy();
});

test('Astra 공백 1: 연속 재연결 — 오프라인 편집은 협상 확정된 첫 연결에서 한 번 보내 상대 Y.Doc에 닿고, 재연결에서 다시 보내지 않는다', async () => {
  const { clock, sockets, Provider, updates, settle } = providerHarness();
  const doc = new Y.Doc();
  const provider = new Provider(doc, { diagramId: 'd', getTicket: async () => ({ ticket: '' }) });
  // 오프라인(소켓 전) 편집은 provider의 대기 로컬 상태로 큐에 남는다.
  doc.getMap('tables').set('offline', 'edit');
  provider.connect();
  await settle();
  sockets[0].open();
  assert.equal(updates(sockets[0]).length, 0);
  sockets[0].receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
  assert.equal(updates(sockets[0]).length, 1);
  const peer = new Y.Doc();
  Y.applyUpdate(peer, updates(sockets[0])[0].subarray(1));
  assert.equal(peer.getMap('tables').get('offline'), 'edit', '상대 Y.Doc에 닿는다');
  assert.equal(provider.hasUnsentLocalChanges(), false);
  // 연결이 끊기고 재연결
  sockets[0].close();
  clock.advance(5_000);
  await settle();
  assert.equal(sockets.length, 2, '비정상 종료는 재연결한다');
  sockets[1].open();
  sockets[1].receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
  assert.equal(updates(sockets[1]).length, 0, '이미 보낸 편집은 다시 보내지 않는다');
  doc.getMap('tables').set('after', 'reconnect');
  assert.equal(updates(sockets[1]).length, 1, '새 편집은 즉시 보낸다');
  peer.destroy();
  provider.destroy();
  doc.destroy();
});

test('Astra 공백 1: 문서 전환(A→B)에서 세션은 되살리기를 하지 않으므로 A 상태가 B로 새지 않는다', async () => {
  const { DiagramCollaborationProviderSession } = await import(
    '../../src/collaboration/channel/diagram/diagram-collaboration-provider-session.js'
  );
  const makeSession = (doc: Y.Doc, id: string) =>
    new DiagramCollaborationProviderSession({
      collaborationBootstrap: { content: null, hasYdocSnapshot: false, contentRevision: '1' },
      sharedDocumentEngine: { getDocument: () => doc } as never,
      snapshotCodec: {} as never,
      diagramId: id,
      teamId: 't',
      projectId: 'p',
      initYDoc: () => {},
      destroyYDoc: () => {},
      resetCollaboration: () => {},
      resetRuntimeState: () => {},
      createProviderLifecycle: (() => ({ setup: async () => {}, dispose: () => {} })) as never,
      updatePreviewMode: () => {},
      onProviderReady: () => {},
      onProviderDisposed: () => {},
    });
  const a = new Y.Doc();
  a.getMap('tables').set('unsent-in-a', 'edit');
  const sessionA = makeSession(a, 'A');
  await sessionA.setup();
  sessionA.dispose();
  const b = new Y.Doc();
  const sessionB = makeSession(b, 'B');
  await sessionB.setup();
  assert.equal(b.getMap('tables').size, 0, 'B 문서는 비어 있다');
  sessionB.dispose();
  a.destroy();
  b.destroy();
});

test('seeded documents retry a delayed handoff on the negotiated socket and preserve early live updates', async () => {
  const { clock, sockets, Provider, updates, settle } = providerHarness();
  const doc = new Y.Doc();
  const provider = new Provider(doc, {
    diagramId: 'd',
    getTicket: async () => ({ ticket: '' }),
    requiresSnapshot: true,
  });
  let delayed = 0;
  provider.onInitializationDelayed = () => delayed++;

  doc.getText('body').insert(0, 'pending text');
  provider.connect();
  await settle();
  const socket = sockets[0]!;
  socket.open();
  const snapshotRequests = () =>
    socket.sent.filter((frame) => frame[0] === ws.WS_MSG_TYPE.SNAPSHOT_REQUEST_V2).length;
  assert.equal(snapshotRequests(), 1);
  socket.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
  const serverDoc = new Y.Doc();
  try {
    assert.equal(updates(socket).length, 0);
    serverDoc.getMap('metadata').set('origin', 'server');
    const snapshot = Y.encodeStateAsUpdate(serverDoc);
    const stateVector = Y.encodeStateVector(serverDoc);
    serverDoc.getMap('metadata').set('raced', true);
    socket.receive(new Uint8Array([
      ws.WS_MSG_TYPE.YJS_UPDATE,
      ...Y.encodeStateAsUpdate(serverDoc, stateVector),
    ]));
    assert.equal(doc.getMap('metadata').has('raced'), false);
    assert.equal(provider.isSynced(), false);
    clock.advance(8_000);
    assert.equal(snapshotRequests(), 4);
    assert.equal(delayed, 1);

    const retryable = provider as typeof provider & { retrySync: () => void };
    retryable.retrySync();
    assert.equal(snapshotRequests(), 5);
    assert.equal(sockets.length, 1);
    assert.equal(provider.isSynced(), false);
    socket.receive(new Uint8Array([ws.WS_MSG_TYPE.SNAPSHOT_RESPONSE_V2, ...snapshot]));
    assert.equal(provider.isSynced(), true);
    assert.deepEqual(doc.getMap('metadata').toJSON(), { origin: 'server', raced: true });
    assert.equal(doc.getText('body').toString(), 'pending text');
    assert.equal(updates(socket).length, 1);
  } finally {
    provider.destroy();
    doc.destroy();
    serverDoc.destroy();
  }
});

test('read-only document providers request and receive handoff and updates without sending document writes', async () => {
  const { sockets, Provider, updates, settle } = providerHarness();
  const doc = new Y.Doc();
  const peer = new Y.Doc();
  const provider = new Provider(doc, {
    diagramId: 'd',
    getTicket: async () => ({ ticket: '' }),
    requiresSnapshot: true,
    readOnly: true,
  });
  doc.getText('body').insert(0, 'retained local edit');
  provider.connect();
  await settle();
  const socket = sockets[0]!;
  socket.open();
  socket.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
  assert.equal(updates(socket).length, 0);
  peer.getText('body').insert(0, 'seed');
  socket.receive(new Uint8Array([ws.WS_MSG_TYPE.SNAPSHOT_RESPONSE_V2, ...Y.encodeStateAsUpdate(peer)]));
  assert.equal(provider.isSynced(), true);
  socket.receive(new Uint8Array([ws.WS_MSG_TYPE.SYNC_STEP1, ...Y.encodeStateVector(peer)]));
  assert.equal(socket.sent.some((frame) => frame[0] === ws.WS_MSG_TYPE.SYNC_STEP2), false);
  peer.getText('body').insert(4, ' and ensuing edit');
  socket.receive(new Uint8Array([ws.WS_MSG_TYPE.YJS_UPDATE, ...Y.encodeStateAsUpdate(peer)]));
  assert.match(doc.getText('body').toString(), /seed and ensuing edit/);
  provider.destroy();
  doc.destroy();
  peer.destroy();
});

test('required-snapshot sessions with an empty handoff isolate prior peer history and pending writes', async () => {
  const { sockets, Provider, updates, settle } = providerHarness();
  const doc = new Y.Doc();
  const peer = new Y.Doc();
  const provider = new Provider(doc, {
    diagramId: 'd',
    getTicket: async () => ({ ticket: '' }),
    requiresSnapshot: true,
  });
  let recoveryNeeded = 0;
  Object.assign(provider, { onHandoffRecoveryRequired: () => recoveryNeeded++ });
  try {
    doc.getText('body').insert(0, 'Local pending');
    provider.connect();
    await settle();
    const socket = sockets[0]!;
    socket.open();
    socket.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
    assert.equal(updates(socket).length, 0, 'document pending state waits for the server handoff');
    peer.getText('body').insert(0, 'Old peer history');
    const old = Y.encodeStateAsUpdate(peer);
    socket.receive(new Uint8Array([ws.WS_MSG_TYPE.SYNC_STEP2, ...old]));
    socket.receive(new Uint8Array([ws.WS_MSG_TYPE.YJS_UPDATE, ...old]));
    assert.equal(doc.getText('body').toString(), 'Local pending');

    socket.receive(new Uint8Array([ws.WS_MSG_TYPE.EMPTY_DOCUMENT_INITIALIZED]));
    assert.equal(recoveryNeeded, 1);
    provider.retrySync();
    socket.receive(new Uint8Array([ws.WS_MSG_TYPE.SNAPSHOT_RESPONSE_V2, ...old]));
    assert.equal(sockets.length, 1);
    assert.equal(provider.isSynced(), false);
    assert.equal(provider.hasUnsentLocalChanges(), true);
    assert.equal(doc.getText('body').toString(), 'Local pending');
  } finally {
    provider.destroy();
    doc.destroy();
    peer.destroy();
  }
});

test('a nonempty handoff cannot unlock a document after the stored snapshot disappears', async () => {
  const { sockets, Provider, updates, settle } = providerHarness();
  const doc = new Y.Doc();
  const peer = new Y.Doc();
  peer.getText('body').insert(0, 'Prior room history');
  let resolveStoredSnapshot!: (available: boolean) => void;
  const snapshotAvailability = new Promise<boolean>((resolve) => {
    resolveStoredSnapshot = resolve;
  });
  const provider = new Provider(doc, {
    diagramId: 'd',
    getTicket: async () => ({ ticket: '' }),
    requiresSnapshot: true,
    checkStoredSnapshot: () => snapshotAvailability,
  });
  let recoveryNeeded = 0;
  Object.assign(provider, { onHandoffRecoveryRequired: () => recoveryNeeded++ });

  try {
    doc.getText('body').insert(0, 'Pending text');
    provider.connect();
    await settle();
    const socket = sockets[0]!;
    socket.open();
    socket.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
    socket.receive(new Uint8Array([ws.WS_MSG_TYPE.SNAPSHOT_RESPONSE_V2, ...Y.encodeStateAsUpdate(peer)]));
    assert.equal(provider.isSynced(), false);
    assert.equal(doc.getText('body').toString(), 'Pending text');
    resolveStoredSnapshot(false);
    await settle();
    assert.equal(recoveryNeeded, 1);
    assert.equal(updates(socket).length, 0);
    assert.equal(provider.hasUnsentLocalChanges(), true);
    assert.equal(doc.getText('body').toString(), 'Pending text');
  } finally {
    provider.destroy();
    doc.destroy();
    peer.destroy();
  }
});

for (const invalid of ['independent', 'omitted-deletion', 'conflicting-client-id'] as const) {
  test(`document reconnect rejects ${invalid} before modifying the open Y.Doc or sending pending edits`, async () => {
    const { sockets, Provider, updates, settle } = providerHarness();
    const doc = new Y.Doc();
    const prior = new Y.Doc({ gc: false });
    const replacement = new Y.Doc();
    prior.getText('body').insert(0, 'Prior content');
    if (invalid === 'omitted-deletion') {
      Y.applyUpdate(replacement, Y.encodeStateAsUpdate(prior));
    } else {
      if (invalid === 'conflicting-client-id') replacement.clientID = prior.clientID;
      replacement.getText('body').insert(0, 'Replacement!!');
      if (invalid === 'conflicting-client-id') {
        assert.deepEqual(Y.encodeStateVector(prior), Y.encodeStateVector(replacement));
      }
    }
    const options = {
      diagramId: 'd',
      getTicket: async () => ({ ticket: '' }),
      requiresSnapshot: true,
      checkStoredSnapshot: async () => true,
    };
    let provider = new Provider(doc, options);
    let recoveries = 0;
    Object.assign(provider, { onHandoffRecoveryRequired: () => recoveries++ });
    try {
      provider.connect();
      await settle();
      const first = sockets[0]!;
      first.open();
      first.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
      first.receive(
        new Uint8Array([ws.WS_MSG_TYPE.SNAPSHOT_RESPONSE_V2, ...Y.encodeStateAsUpdate(prior)]),
      );
      await settle();
      assert.equal(provider.isSynced(), true);

      if (invalid === 'omitted-deletion') {
        prior.getText('body').delete(0, 'Prior '.length);
        assert.deepEqual(Y.encodeStateVector(prior), Y.encodeStateVector(replacement));
        first.receive(
          new Uint8Array([
            ws.WS_MSG_TYPE.YJS_UPDATE,
            ...Y.encodeStateAsUpdate(prior, Y.encodeStateVector(replacement)),
          ]),
        );
        assert.equal(doc.getText('body').toString(), 'content');
      }
      first.close();
      doc.getText('body').insert(0, 'Local pending ');
      const beforeAttempt = Y.encodeStateAsUpdate(doc);
      if (invalid === 'independent') {
        provider.destroy();
        provider = new Provider(doc, { ...options, hasPendingLocalChanges: true });
        Object.assign(provider, { onHandoffRecoveryRequired: () => recoveries++ });
      }
      provider.retrySync();
      await settle();
      const second = sockets[1]!;
      second.open();
      second.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
      second.receive(
        new Uint8Array([
          ws.WS_MSG_TYPE.SNAPSHOT_RESPONSE_V2,
          ...Y.encodeStateAsUpdate(replacement),
        ]),
      );
      await settle();

      assert.equal(recoveries, 1);
      assert.equal(provider.isSynced(), false);
      assert.equal(updates(second).length, 0);
      assert.equal(provider.hasUnsentLocalChanges(), true);
      assert.deepEqual(Y.encodeStateAsUpdate(doc), beforeAttempt);
    } finally {
      provider.destroy();
      doc.destroy();
      prior.destroy();
      replacement.destroy();
    }
  });
}

function snapshotEnvelope(...updates: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(4 + updates.reduce((sum, bytes) => sum + bytes.length + 4, 0));
  result.set([0x59, 0x4c, 0x50, 0x46]);
  const view = new DataView(result.buffer);
  let offset = 4;
  for (const bytes of updates) {
    view.setInt32(offset, bytes.length, false);
    result.set(bytes, offset + 4);
    offset += bytes.length + 4;
  }
  return result;
}

for (const format of ['legacy', 'compacted', 'length-prefixed'] as const) {
  test(`same-lineage ${format} handoff preserves remote deletion and unsent local edits`, async () => {
    const { sockets, Provider, updates, settle } = providerHarness();
    const doc = new Y.Doc();
    const server = new Y.Doc({ gc: false });
    const persisted = new Y.Doc();
    let provider = new Provider(doc, {
      diagramId: 'd',
      getTicket: async () => ({ ticket: '' }),
      requiresSnapshot: true,
    });

    const body = server.getText('body');
    body.insert(0, 'Remove keep');
    server.getMap('nested').set('to-delete', new Y.Text('nested contents'));
    const initial = Y.encodeStateAsUpdate(server);
    try {
      provider.connect();
      await settle();
      const first = sockets[0]!;
      first.open();
      first.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
      first.receive(new Uint8Array([ws.WS_MSG_TYPE.SNAPSHOT_RESPONSE_V2, ...initial]));
      assert.equal(provider.isSynced(), true);

      const initialVector = Y.encodeStateVector(server);
      body.insert(body.length, ' live');
      first.receive(
        new Uint8Array([
          ws.WS_MSG_TYPE.YJS_UPDATE,
          ...Y.encodeStateAsUpdate(server, initialVector),
        ]),
      );
      assert.equal(doc.getText('body').toString(), 'Remove keep live');

      first.close();
      doc.getMap('local').set('pending', true);
      body.delete(0, 'Remove '.length);
      server.getMap('nested').delete('to-delete');
      const current = Y.encodeStateAsUpdate(server);
      Y.applyUpdate(persisted, current);
      const handoff =
        format === 'compacted'
          ? Y.encodeStateAsUpdate(persisted)
          : format === 'length-prefixed'
            ? snapshotEnvelope(initial, Y.encodeStateAsUpdate(server, initialVector))
            : current;
      if (format === 'compacted') {
        // A provider replacement (for example a role change) still uses the open document's proof.
        provider.destroy();
        provider = new Provider(doc, {
          diagramId: 'd',
          getTicket: async () => ({ ticket: '' }),
          requiresSnapshot: true,
          hasPendingLocalChanges: true,
        });
      }
      provider.retrySync();
      await settle();
      const second = sockets[1]!;
      second.open();
      second.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
      assert.equal(updates(second).length, 0);
      const message =
        format === 'legacy'
          ? ws.WS_MSG_TYPE.SNAPSHOT_RESPONSE
          : ws.WS_MSG_TYPE.SNAPSHOT_RESPONSE_V2;
      second.receive(new Uint8Array([message, ...handoff]));
      assert.equal(provider.isSynced(), true);
      assert.equal(doc.getText('body').toString(), 'keep live');
      assert.equal(doc.getMap('nested').has('to-delete'), false);
      assert.equal(doc.getMap('local').get('pending'), true);
      assert.equal(updates(second).length, 1);
      Y.applyUpdate(persisted, updates(second)[0]!.subarray(1));
      assert.equal(persisted.getText('body').toString(), 'keep live');
      assert.equal(persisted.getMap('local').get('pending'), true);
    } finally {
      provider.destroy();
      doc.destroy();
      server.destroy();
      persisted.destroy();
    }
  });
}

for (const missing of ['candidate dependency', 'observed dependency', 'envelope tail'] as const) {
  test(`handoff fails closed when it cannot prove continuity because of a missing ${missing}`, async () => {
    const { sockets, Provider, updates, settle } = providerHarness();
    const doc = new Y.Doc();
    const server = new Y.Doc();
    const provider = new Provider(doc, {
      diagramId: 'd',
      getTicket: async () => ({ ticket: '' }),
      requiresSnapshot: true,
    });
    let recoveries = 0;
    Object.assign(provider, { onHandoffRecoveryRequired: () => recoveries++ });

    const body = server.getText('body');
    body.insert(0, 'base');
    const initial = Y.encodeStateAsUpdate(server);
    try {
      provider.connect();
      await settle();
      const first = sockets[0]!;
      first.open();
      first.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
      first.receive(new Uint8Array([ws.WS_MSG_TYPE.SNAPSHOT_RESPONSE_V2, ...initial]));
      assert.equal(provider.isSynced(), true);
      body.insert(body.length, ' missing');
      const vectorWithDependency = Y.encodeStateVector(server);
      body.insert(body.length, ' dependent');
      const partial = Y.encodeStateAsUpdate(server, vectorWithDependency);
      if (missing === 'observed dependency') {
        first.receive(new Uint8Array([ws.WS_MSG_TYPE.YJS_UPDATE, ...partial]));
      }

      first.close();
      doc.getMap('local').set('pending', true);
      const before = Y.encodeStateAsUpdate(doc);
      provider.retrySync();
      await settle();
      const second = sockets[1]!;
      second.open();
      second.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
      const candidate =
        missing === 'envelope tail'
          ? new Uint8Array([...snapshotEnvelope(initial), 0, 0, 0, 4])
          : missing === 'observed dependency'
            ? Y.encodeStateAsUpdate(server)
            : partial;
      second.receive(new Uint8Array([ws.WS_MSG_TYPE.SNAPSHOT_RESPONSE_V2, ...candidate]));
      assert.equal(recoveries, 1);
      assert.equal(provider.isSynced(), false);
      assert.equal(updates(second).length, 0);
      assert.deepEqual(Y.encodeStateAsUpdate(doc), before);
    } finally {
      provider.destroy();
      doc.destroy();
      server.destroy();
    }
  });
}

test('an update sent before transport failure stays local when the server handoff never saw it', async () => {
  const { sockets, Provider, updates, settle } = providerHarness();
  const doc = new Y.Doc();
  const server = new Y.Doc();
  const peer = new Y.Doc();
  const provider = new Provider(doc, {
    diagramId: 'd',
    getTicket: async () => ({ ticket: '' }),
    requiresSnapshot: true,
    checkStoredSnapshot: async () => true,
  });
  try {
    server.getText('body').insert(0, 'Previously saved');
    const snapshot = Y.encodeStateAsUpdate(server);
    provider.connect();
    await settle();
    const first = sockets[0]!;
    first.open();
    first.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
    first.receive(new Uint8Array([ws.WS_MSG_TYPE.SNAPSHOT_RESPONSE_V2, ...snapshot]));
    await settle();
    assert.equal(provider.isSynced(), true);

    doc.getText('body').delete(0, 'Previously '.length);
    assert.equal(updates(first).length, 1);
    assert.equal(provider.hasUnsentLocalChanges(), false);
    // The socket accepted the frame locally, but it never reached the server.
    first.close();
    provider.retrySync();
    await settle();
    const second = sockets[1]!;
    second.open();
    second.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
    second.receive(new Uint8Array([ws.WS_MSG_TYPE.SNAPSHOT_RESPONSE_V2, ...snapshot]));
    await settle();
    assert.equal(provider.isSynced(), true);
    assert.equal(updates(second).length, 0);
    assert.equal(doc.getText('body').toString(), 'saved');
    Y.applyUpdate(peer, snapshot);
    assert.equal(peer.getText('body').toString(), 'Previously saved');

    // The very same protocol evidence would carry a deletion the server had refused.
    assert.deepEqual(Y.encodeStateVector(doc), Y.encodeStateVector(server));
    const hypotheticalReplay = Y.encodeStateAsUpdate(doc, Y.encodeStateVector(server));
    Y.applyUpdate(peer, hypotheticalReplay);
    assert.equal(peer.getText('body').toString(), 'saved');
    assert.equal(server.getText('body').toString(), 'Previously saved');
  } finally {
    provider.destroy();
    doc.destroy();
    server.destroy();
    peer.destroy();
  }
});

test('a handoff backlog over 10 MiB allows a fresh retry without permanently locking the document', async () => {
  const { clock, sockets, Provider, updates, settle } = providerHarness();
  const doc = new Y.Doc();
  const canonical = new Y.Doc();
  const writer = new Y.Doc();
  const provider = new Provider(doc, {
    diagramId: 'd',
    getTicket: async () => ({ ticket: '' }),
    requiresSnapshot: true,
  });
  let recoveries = 0;
  Object.assign(provider, { onHandoffRecoveryRequired: () => recoveries++ });
  try {
    canonical.getText('body').insert(0, 'Known server copy');
    const snapshot = Y.encodeStateAsUpdate(canonical);
    provider.connect();
    await settle();
    const first = sockets[0]!;
    first.open();
    first.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
    first.receive(new Uint8Array([ws.WS_MSG_TYPE.SNAPSHOT_RESPONSE_V2, ...snapshot]));
    assert.equal(provider.isSynced(), true);

    first.close();
    doc.getMap('local').set('pending', true);
    provider.retrySync();
    await settle();
    const backlogged = sockets[1]!;
    backlogged.open();
    backlogged.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
    writer.getText('body').insert(0, 'x'.repeat(950 * 1024));
    const remoteUpdate = Y.encodeStateAsUpdate(writer);
    const frame = new Uint8Array(remoteUpdate.length + 1);
    frame[0] = ws.WS_MSG_TYPE.YJS_UPDATE;
    frame.set(remoteUpdate, 1);
    assert.ok(frame.byteLength < 1024 * 1024);
    for (let i = 0; i < 11; i++) backlogged.receive(frame);
    assert.ok(frame.byteLength * 11 > 10 * 1024 * 1024);
    assert.equal(recoveries, 0, 'transport backlog alone does not establish lineage failure');
    assert.equal(backlogged.closed, true);
    assert.equal(provider.isSynced(), false);
    assert.equal(provider.hasUnsentLocalChanges(), true);
    assert.equal(updates(backlogged).length, 0);
    assert.equal(doc.getText('body').toString(), 'Known server copy');

    clock.advance(8_000);
    await settle();
    assert.equal(sockets.length, 2, 'sustained overflow waits for explicit retry');
    provider.retrySync();
    await settle();
    const retried = sockets[2]!;
    retried.open();
    retried.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
    retried.receive(new Uint8Array([ws.WS_MSG_TYPE.SNAPSHOT_RESPONSE_V2, ...snapshot]));
    assert.equal(provider.isSynced(), true);
    assert.equal(updates(retried).length, 1);
    assert.equal(doc.getMap('local').get('pending'), true);
  } finally {
    provider.destroy();
    doc.destroy();
    canonical.destroy();
    writer.destroy();
  }
});

test('a genuine peer update based on a sender-only local edit can leave the remote proof incomplete', async () => {
  const { sockets, Provider, updates, settle } = providerHarness();
  const doc = new Y.Doc();
  const server = new Y.Doc();
  const peer = new Y.Doc();
  const provider = new Provider(doc, {
    diagramId: 'd',
    getTicket: async () => ({ ticket: '' }),
    requiresSnapshot: true,
  });
  let recoveries = 0;
  Object.assign(provider, { onHandoffRecoveryRequired: () => recoveries++ });
  try {
    server.getText('body').insert(0, 'original');
    const initial = Y.encodeStateAsUpdate(server);
    provider.connect();
    await settle();
    const first = sockets[0]!;
    first.open();
    first.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
    first.receive(new Uint8Array([ws.WS_MSG_TYPE.SNAPSHOT_RESPONSE_V2, ...initial]));
    assert.equal(provider.isSynced(), true);

    doc.getText('body').insert(8, ' local');
    const outbound = updates(first)[0]!.subarray(1);
    Y.applyUpdate(server, outbound);
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(server));
    const beforePeerEdit = Y.encodeStateVector(peer);
    peer.getText('body').insert(peer.getText('body').length, ' peer');
    const peerUpdate = Y.encodeStateAsUpdate(peer, beforePeerEdit);
    Y.applyUpdate(server, peerUpdate);
    // Just like the server, the socket relays the peer's update without echoing our own.
    first.receive(new Uint8Array([ws.WS_MSG_TYPE.YJS_UPDATE, ...peerUpdate]));
    assert.equal(doc.getText('body').toString(), 'original local peer');
    assert.equal(server.getText('body').toString(), 'original local peer');

    first.close();
    provider.retrySync();
    await settle();
    const second = sockets[1]!;
    second.open();
    second.receive(new Uint8Array([ws.WS_MSG_TYPE.PROTOCOL_CAPABILITY, 4]));
    second.receive(
      new Uint8Array([ws.WS_MSG_TYPE.SNAPSHOT_RESPONSE_V2, ...Y.encodeStateAsUpdate(server)]),
    );
    assert.equal(recoveries, 1);
    assert.equal(provider.isSynced(), false);
    assert.equal(doc.getText('body').toString(), 'original local peer');
    assert.equal(updates(second).length, 0);
  } finally {
    provider.destroy();
    doc.destroy();
    server.destroy();
    peer.destroy();
  }
});
