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
    { WebSocket: Socket, TextEncoder, ArrayBuffer, ...clock.globals },
  );
  const Provider = h.exports.YjsProvider as new (...args: unknown[]) => {
    connect: () => void;
    destroy: () => void;
    isSynced: () => boolean;
    hasUnsentLocalChanges: () => boolean;
    onConnectionIssueDetected: ((issue: string | null) => void) | null;
  };
  const updates = (socket: { sent: Uint8Array[] }) =>
    socket.sent.filter((m) => m[0] === ws.WS_MSG_TYPE.YJS_UPDATE);
  return { clock, sockets, Provider, updates, settle: () => new Promise<void>((r) => setImmediate(r)) };
}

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
