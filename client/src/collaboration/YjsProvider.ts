import {
  CLIENT_PROTOCOL_VERSION,
  MIN_HANDOFF_PROTOCOL_VERSION,
  PROTOCOL_TOO_OLD,
  SERVER_PROTOCOL_UNSUPPORTED,
} from '@/constants/collaboration-protocol';
import { collaborationProtocolGate, isProtocolTooOldError } from '@/lib/collaboration-protocol';
import * as Y from 'yjs';
import { CANVAS_HISTORY_ORIGIN, DRAG_TRANSACTION_ORIGIN } from '@/constants/canvas-history';
import { getWsBaseUrl } from '@/lib/platform';
import {
  probeBegin,
  probeEnd,
  probeMark,
  probeRemoteSnapshotApplied,
  probeSetConnectionStatus,
  probeSetSynced,
} from '@/lib/erd-performance-probe';
import { WS_MSG_TYPE, WS_PRESENCE, WS_RECONNECT } from '@/constants/ws';
import type {
  AwarenessState,
  ConnectionIssueKind,
  ConnectionStatus,
  PresenceMode,
  PresencePeerJoinedPayload,
  PresencePeerLeftPayload,
  PresenceSnapshotPayload,
  YjsProviderOptions,
} from '@/types/collaboration';

/** snapshot 재요청 rate limit (분당 최대 횟수) */
const MAX_SNAPSHOT_REQUESTS_PER_MINUTE = 6;
/** 초기 snapshot 재요청 간격과 최대 횟수 */
const INITIALIZATION_RETRY_MS = 2_000;
const MAX_INITIALIZATION_RETRIES = 3;
const MAX_DEFERRED_HANDOFF_BYTES = 10 * 1024 * 1024;

// Keep the observed remote history with the open document across socket and provider replacements.
const documentRemoteHistory = new WeakMap<Y.Doc, Y.Doc>();

/** A handoff must resolve its own structures and delete ranges without the open document. */
function isCompleteHistory(doc: Y.Doc): boolean {
  return !doc.store.pendingStructs && !doc.store.pendingDs;
}

/**
 * Check that the candidate absorbs the previous remote state, including deletes and item content.
 * Replaying into fresh docs normalizes standard Yjs garbage collection and update encodings.
 */
function continuesRemoteHistory(previous: Y.Doc, candidate: Y.Doc, snapshot: Uint8Array): boolean {
  // A previously unresolved dependency can hide a conflict when replayed after the candidate.
  if (!isCompleteHistory(previous)) return false;
  const replay = new Y.Doc();
  try {
    Y.applyUpdate(replay, Y.encodeStateAsUpdate(previous));
    Y.applyUpdate(replay, snapshot);
    if (!isCompleteHistory(replay)) return false;
    const expected = Y.encodeStateAsUpdate(candidate);
    const actual = Y.encodeStateAsUpdate(replay);
    return (
      expected.length === actual.length && expected.every((byte, index) => byte === actual[index])
    );
  } finally {
    replay.destroy();
  }
}

/**
 * WebSocket 종료 코드와 reason을 사용자 노출용 연결 이슈로 매핑한다.
 *
 * @param code WebSocket close code
 * @param reason WebSocket close reason
 * @returns 알려진 연결 이슈면 해당 kind, 아니면 null
 */
export function mapCloseEventToConnectionIssue(
  code: number,
  reason: string,
): ConnectionIssueKind | null {
  if (code === 4408) {
    return 'connection-limit-exceeded';
  }
  if (code === 4409) {
    return 'room-capacity-exceeded';
  }
  if (code !== 1008) {
    return null;
  }
  if (reason === PROTOCOL_TOO_OLD) return PROTOCOL_TOO_OLD;
  if (reason === 'connection-limit-exceeded') {
    return 'connection-limit-exceeded';
  }
  if (reason === 'room-capacity-exceeded') {
    return 'room-capacity-exceeded';
  }
  return 'policy-violation';
}

/**
 * 주어진 Yjs update origin을 원격으로 브로드캐스트해야 하는지 판별한다.
 *
 * @param origin Yjs transaction origin
 * @returns 브로드캐스트 대상이면 true
 */
function shouldSendLocalUpdate(origin: unknown): boolean {
  return !(origin === 'remote' || origin === 'bootstrap');
}

/**
 * 소켓 연결 전 발생한 로컬 상태를 연결 직후 다시 밀어야 하는지 판별한다.
 *
 * @param origin Yjs transaction origin
 * @returns pending push로 보관해야 하면 true
 */
function shouldQueuePendingLocalStatePush(origin: unknown): boolean {
  return !(
    origin === 'remote' ||
    origin === 'bootstrap' ||
    origin === CANVAS_HISTORY_ORIGIN.SYSTEM_DICTIONARY_RECONCILE
  );
}

/**
 * Raw WebSocket 기반 Yjs sync provider.
 *
 * 서버와 바이너리 프로토콜로 Y.Doc update를 주고받는다.
 * 서버는 relay만 담당하며, 클라이언트 간 sync protocol로 상태를 동기화한다.
 * Awareness(커서/선택 상태) 메시지도 같은 연결로 전송한다.
 */
export class YjsProvider {
  /** 탭 전체 프로토콜 차단 구독 해제 함수. */
  private unsubscribeProtocolGate: (() => void) | null = null;

  /** Yjs 문서 */
  readonly doc: Y.Doc;

  /** WebSocket 인스턴스 */
  private ws: WebSocket | null = null;

  /** ticket 발급 + socket 생성 진행 중 여부 */
  private socketCreationInFlight = false;

  /** 연결 옵션 */
  private readonly options: YjsProviderOptions;

  /** 재연결 타이머 */
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  /** presence bootstrap 타이머 */
  private presenceBootstrapTimer: ReturnType<typeof setTimeout> | null = null;

  /** 현재 재연결 대기 시간 */
  private reconnectDelay: number = WS_RECONNECT.INITIAL_DELAY;

  /** 수동으로 연결을 끊었는지 여부 */
  private intentionalClose = false;
  /** destroy 이후 인스턴스 재사용 차단 플래그 */
  private destroyed = false;

  /** Y.Doc update 핸들러 참조 (cleanup용) */
  private readonly updateHandler: (update: Uint8Array, origin: unknown) => void;

  /** 연결 상태 변경 콜백 */
  onConnectionStatusChange: ((status: ConnectionStatus) => void) | null = null;

  /** 초기 sync 완료 여부 변경 콜백 */
  onSyncStateChange: ((synced: boolean) => void) | null = null;

  /** 현재 연결에서 서버가 빈 문서를 확인했음을 알리는 콜백 (실제 sync와 구분) */
  onEmptyDocumentInitialized: (() => void) | null = null;

  /** A document that requires a snapshot must remain read-only until manually recovered. */
  onHandoffRecoveryRequired: (() => void) | null = null;

  /** 초기화 재시도 소진 시 기존 동기화 배너를 표시하는 콜백 */
  onInitializationDelayed: (() => void) | null = null;

  /** 연결 거부/종료 사유 콜백 */
  onConnectionIssueDetected: ((issue: ConnectionIssueKind | null) => void) | null = null;

  /** presence 모드 변경 콜백 */
  onPresenceModeChange: ((mode: PresenceMode) => void) | null = null;

  /** ticket 해석 후 현재 사용자 userId 확정 콜백 */
  onIdentityResolved: ((userId: string) => void) | null = null;

  /** 개별 Awareness 수신 콜백 (clientId + state, state null이면 해당 클라이언트 제거) */
  onAwarenessReceived: ((clientId: number, state: AwarenessState | null) => void) | null = null;

  /** legacy peer-left 콜백 (loginId 기반) */
  onPeerLeft: ((loginId: string) => void) | null = null;

  /** presence snapshot 수신 콜백 */
  onPresenceSnapshot: ((payload: PresenceSnapshotPayload) => void) | null = null;

  /** presence peer joined 수신 콜백 */
  onPresencePeerJoined: ((payload: PresencePeerJoinedPayload) => void) | null = null;

  /** presence peer left 수신 콜백 */
  onPresencePeerLeft: ((payload: PresencePeerLeftPayload) => void) | null = null;

  /** 로컬 Awareness 상태 */
  private localAwareness: AwarenessState | null = null;

  /** 사용자 ID (불변 식별자) */
  private selfUserId: string | null = null;

  /** presence 프로토콜 버전 (0이면 미지원) */
  private presenceProtocolVersion = 0;

  /** 마지막 room epoch */
  private lastRoomEpoch: string | null = null;

  /** 마지막 presence version */
  private lastPresenceVersion = 0;

  /** snapshot 재요청 타임스탬프 (ms) */
  private snapshotRequestTimestamps: number[] = [];

  /** 고유 클라이언트 ID */
  readonly clientId: number;

  /** 초기 sync 완료 여부 */
  private synced = false;

  /** WS가 열리기 전에 발생한 로컬 상태 업로드 필요 여부 */
  private hasPendingLocalStatePush = false;

  /** 현재 presence 모드 */
  private presenceMode: PresenceMode = 'active';

  /** 현재 연결에서 서버의 빈 문서 초기화 확인을 받았는지 여부 */
  private emptyDocumentInitialized = false;
  private handoffRecoveryRequired = false;
  private deferredHandoffUpdates: Uint8Array[] = [];
  private deferredHandoffBytes = 0;
  private storedSnapshotCheck: AbortController | null = null;

  /** 서버가 이번 연결에서 수락한 버전. 응답이 없는 구 서버는 기존 STEP2 규칙을 유지한다. */
  private negotiatedProtocolVersion: number | null = null;

  /**
   * handoff 기반 버전(3 이상)을 요청했는데 서버가 그 미만으로 강등한 연결. 문서 적용은 계속하되
   * 편집·저장 게이트(synced)는 열지 않는다(구형 인스턴스 혼합 배포에서 v3 미만 writer가 되지 않게).
   */
  private protocolDowngraded = false;

  /** 현재 연결의 snapshot 재요청 횟수 */
  private initializationRetryCount = 0;

  /** initial sync 재시도 타이머 */
  private syncRetryTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * YjsProvider를 생성한다.
   *
   * @param doc     동기화할 Y.Doc
   * @param options 연결 옵션 (diagramId, getTicket)
   */
  constructor(doc: Y.Doc, options: YjsProviderOptions) {
    this.doc = doc;
    this.options = options;
    this.clientId = doc.clientID;
    this.hasPendingLocalStatePush = !options.readOnly && !!options.hasPendingLocalChanges;

    // Y.Doc update 이벤트 -> 'remote' origin이 아닌 경우만 WebSocket 전송
    this.updateHandler = (update: Uint8Array, origin: unknown) => {
      if (options.readOnly || !shouldSendLocalUpdate(origin)) {
        return;
      }
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        if (shouldQueuePendingLocalStatePush(origin)) {
          this.hasPendingLocalStatePush = true;
        }
        return;
      }
      if (!this.canSendDocument() || (options.requiresSnapshot && !this.synced)) {
        // 협상 확정 전(또는 강등)에는 문서를 보내지 않는다. 확정되면 전체 상태를 한 번에 보낸다.
        this.hasPendingLocalStatePush = true;
        return;
      }
      const outboundUpdate =
        origin === DRAG_TRANSACTION_ORIGIN ? Y.encodeStateAsUpdate(this.doc) : update;
      this.sendMessage(WS_MSG_TYPE.YJS_UPDATE, outboundUpdate);
    };

    this.doc.on('update', this.updateHandler);
  }

  /** 사용자 ID를 반환한다. */
  get userId(): string | null {
    return this.selfUserId;
  }

  /**
   * WebSocket 연결을 시작한다.
   */
  connect(): void {
    if (this.destroyed || this.handoffRecoveryRequired) {
      return;
    }
    this.unsubscribeProtocolGate ??= collaborationProtocolGate.subscribe(() =>
      this.blockForProtocolUpgrade(),
    );
    if (collaborationProtocolGate.isBlocked()) {
      this.blockForProtocolUpgrade();
      return;
    }
    if (this.socketCreationInFlight) {
      return;
    }
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.CONNECTING || this.ws.readyState === WebSocket.OPEN)
    ) {
      return;
    }
    this.intentionalClose = false;
    this.clearReconnectTimer();
    void this.createWebSocket();
  }

  /**
   * Retry the handoff on a negotiated socket. A fresh join is needed to receive capability again.
   */
  retrySync(): void {
    if (this.handoffRecoveryRequired) return;
    const socket = this.ws;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      this.connect();
      return;
    }
    if (this.synced) return;
    if (!this.canSendDocument()) {
      // Detach before close so the discarded socket cannot schedule a second reconnect.
      this.ws = null;
      this.clearPresenceBootstrapTimer();
      this.clearSyncRetryTimer();
      this.cancelStoredSnapshotCheck();
      socket.close();
      this.connect();
      return;
    }

    this.initializationRetryCount = 0;
    this.emptyDocumentInitialized = false;
    this.requestSnapshot();
    this.requestSync();
    this.scheduleSyncRetry();
  }

  /**
   * WebSocket 연결을 종료하고 리소스를 정리한다.
   */
  destroy(): void {
    this.intentionalClose = true;
    this.destroyed = true;
    this.unsubscribeProtocolGate?.();
    this.unsubscribeProtocolGate = null;
    this.doc.off('update', this.updateHandler);
    this.cancelStoredSnapshotCheck();
    this.clearDeferredHandoffUpdates();
    this.clearReconnectTimer();
    this.clearPresenceBootstrapTimer();
    this.clearSyncRetryTimer();

    try {
      // WS 닫기 전 Awareness null 전송 (정상 종료 시 고스트 커서 방지)
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        const json = JSON.stringify({ clientId: this.clientId, state: null });
        const encoder = new TextEncoder();
        this.sendMessage(WS_MSG_TYPE.AWARENESS, encoder.encode(json));
        this.ws.close();
        this.ws = null;
      } else if (this.ws) {
        this.ws.close();
        this.ws = null;
      }
    } finally {
      this.emitConnectionStatus('disconnected');
      this.emitPresenceMode('active');
    }
  }

  /**
   * 로컬 Awareness 상태를 설정하고 서버로 전송한다.
   *
   * @param state Awareness 상태
   */
  setLocalAwareness(state: AwarenessState): void {
    const mergedUser = {
      ...state.user,
      userId: state.user.userId ?? this.selfUserId,
    };
    this.localAwareness = {
      ...state,
      user: mergedUser,
    };
    this.sendAwareness();
  }

  /** 프로토콜 거부 후 재연결, 송신, 편집 준비 상태를 새로고침까지 차단한다. */
  private blockForProtocolUpgrade(): void {
    this.cancelStoredSnapshotCheck();
    this.intentionalClose = true;
    this.clearReconnectTimer();
    this.clearPresenceBootstrapTimer();
    this.clearSyncRetryTimer();
    const socket = this.ws;
    this.ws = null;
    socket?.close();
    this.emitSyncState(false);
    this.emitConnectionStatus('disconnected');
    this.onConnectionIssueDetected?.(PROTOCOL_TOO_OLD);
  }

  /**
   * WebSocket 인스턴스를 생성하고 이벤트를 바인딩한다.
   *
   * @returns 없음
   */
  private async createWebSocket(): Promise<void> {
    if (this.destroyed || this.intentionalClose || collaborationProtocolGate.isBlocked()) {
      return;
    }
    if (this.socketCreationInFlight) {
      return;
    }
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.CONNECTING || this.ws.readyState === WebSocket.OPEN)
    ) {
      return;
    }
    this.socketCreationInFlight = true;

    try {
      let ticketData;
      try {
        ticketData = await this.options.getTicket();
      } catch (e) {
        if (this.destroyed || this.intentionalClose || collaborationProtocolGate.isBlocked()) {
          return;
        }
        if (isProtocolTooOldError(e)) {
          collaborationProtocolGate.block();
          return;
        }
        console.error('[YjsProvider] ticket 발급 실패:', e);
        this.emitConnectionStatus('disconnected');
        this.scheduleReconnect();
        return;
      }

      if (this.destroyed || this.intentionalClose || collaborationProtocolGate.isBlocked()) {
        return;
      }
      if (
        this.ws &&
        (this.ws.readyState === WebSocket.CONNECTING || this.ws.readyState === WebSocket.OPEN)
      ) {
        return;
      }

      this.selfUserId = ticketData.userId;
      this.presenceProtocolVersion = ticketData.presenceProtocolVersion ?? 0;
      this.onIdentityResolved?.(ticketData.userId);

      // 티켓 응답 수신 후 userId를 알게 되므로, 기존 로컬 awareness에 병합한다.
      if (this.localAwareness && !this.localAwareness.user.userId) {
        this.localAwareness = {
          ...this.localAwareness,
          user: {
            ...this.localAwareness.user,
            userId: this.selfUserId,
          },
        };
      }

      const serverUrl = this.buildWsUrl(ticketData.ticket);
      this.emitConnectionStatus('connecting');

      const socket = new WebSocket(serverUrl);
      this.ws = socket;
      socket.binaryType = 'arraybuffer';

      socket.onopen = () => {
        if (this.ws !== socket) return;
        if (this.destroyed || this.intentionalClose || collaborationProtocolGate.isBlocked()) {
          this.ws?.close();
          this.ws = null;
          return;
        }
        this.clearReconnectTimer();
        this.clearSyncRetryTimer();
        this.cancelStoredSnapshotCheck();
        this.clearDeferredHandoffUpdates();
        this.emptyDocumentInitialized = false;
        this.negotiatedProtocolVersion = null;
        this.protocolDowngraded = false;
        this.initializationRetryCount = 0;
        this.emitSyncState(false);
        this.reconnectDelay = WS_RECONNECT.INITIAL_DELAY;
        this.lastRoomEpoch = null;
        this.lastPresenceVersion = 0;
        this.snapshotRequestTimestamps = [];
        this.onConnectionIssueDetected?.(null);
        probeMark('ws-open');
        this.emitConnectionStatus('connected');

        if (this.presenceProtocolVersion >= 1) {
          this.startPresenceBootstrapTimer();
        } else {
          this.emitPresenceMode('degraded');
        }

        this.requestSnapshot();
        this.requestSync();
        this.scheduleSyncRetry();
        this.flushPendingLocalState();
      };

      socket.onmessage = (event: MessageEvent) => {
        // 소켓 인스턴스를 연결 세대로 사용해 이전 연결의 지연 응답을 차단한다.
        if (this.ws !== socket || socket.readyState !== WebSocket.OPEN || this.destroyed) return;
        if (event.data instanceof ArrayBuffer) {
          this.handleMessage(new Uint8Array(event.data));
        }
      };

      socket.onclose = (event) => {
        if (this.ws !== socket) return;
        this.ws = null;
        this.emptyDocumentInitialized = false;
        this.emitSyncState(false);
        this.clearPresenceBootstrapTimer();
        this.clearSyncRetryTimer();
        this.cancelStoredSnapshotCheck();
        this.clearDeferredHandoffUpdates();
        const connectionIssue = this.intentionalClose
          ? null
          : mapCloseEventToConnectionIssue(event.code, event.reason);
        if (connectionIssue === PROTOCOL_TOO_OLD) {
          collaborationProtocolGate.block();
        }
        if (connectionIssue) {
          this.onConnectionIssueDetected?.(connectionIssue);
        }
        this.emitConnectionStatus('disconnected');
        if (!this.intentionalClose && !connectionIssue) {
          this.scheduleReconnect();
        }
      };

      socket.onerror = () => {
        // onclose가 자동으로 뒤따르므로 여기서는 별도 처리 불필요
      };
    } finally {
      this.socketCreationInFlight = false;
    }
  }

  /**
   * 수신된 바이너리 메시지를 타입별로 처리한다.
   *
   * @param data 수신 데이터
   */
  private handleMessage(data: Uint8Array): void {
    if (data.length === 0 || this.handoffRecoveryRequired) return;

    const messageType = data[0];
    const payload = data.subarray(1);
    probeMark('ws-frame', { messageType, bytes: data.byteLength });

    switch (messageType) {
      case WS_MSG_TYPE.PROTOCOL_CAPABILITY: {
        if (payload.length === 1 && payload[0] >= 1 && payload[0] <= CLIENT_PROTOCOL_VERSION) {
          const requestedVersion = this.requestedProtocolVersion();
          this.negotiatedProtocolVersion = payload[0];
          // 요청보다 낮은 capability는 모두 강등(4→3 포함): 이 세션의 투영·handoff 계약을 보장할 수 없다.
          this.protocolDowngraded =
            requestedVersion >= MIN_HANDOFF_PROTOCOL_VERSION && payload[0] < requestedVersion;
          probeMark('ws-protocol-negotiated', {
            requestedVersion,
            negotiatedVersion: payload[0],
          });
          if (this.protocolDowngraded) {
            this.blockForServerProtocol();
            return;
          }
          // 협상이 확정됐으니 대기 중인 로컬 변경을 보낸다.
          this.flushPendingLocalState();
        }
        break;
      }
      case WS_MSG_TYPE.SYNC_STEP1: {
        // 상대방의 state vector 수신 -> diff를 SYNC_STEP2로 응답 (협상 확정 전에는 응답하지 않는다)
        if (this.options.readOnly || this.options.requiresSnapshot || !this.canSendDocument()) break;
        const stateVector = payload;
        const diff = Y.encodeStateAsUpdate(this.doc, stateVector);
        this.sendMessage(WS_MSG_TYPE.SYNC_STEP2, diff);
        break;
      }
      case WS_MSG_TYPE.SYNC_STEP2:
      case WS_MSG_TYPE.YJS_UPDATE: {
        if (this.options.requiresSnapshot) {
          // Seeded documents start from the server handoff, never a peer state vector response.
          if (messageType === WS_MSG_TYPE.SYNC_STEP2) break;
          if (!this.synced) {
            this.deferredHandoffBytes += data.byteLength;
            if (this.deferredHandoffBytes > MAX_DEFERRED_HANDOFF_BYTES) {
              // Retry from a new snapshot instead of keeping an unbounded or incomplete backlog.
              this.reconnectAfterError(false);
            } else {
              this.deferredHandoffUpdates.push(payload);
            }
            break;
          }
        }
        // diff 또는 update 수신 -> Y.Doc에 적용
        probeMark('snapshot-message', {
          messageType,
          bytes: payload.byteLength,
          kind: messageType === WS_MSG_TYPE.SYNC_STEP2 ? 'sync-step-2' : 'update',
        });
        const applyStartedAt = probeBegin('ydoc-apply', {
          messageType,
          bytes: payload.byteLength,
          kind: messageType === WS_MSG_TYPE.SYNC_STEP2 ? 'sync-step-2' : 'update',
        });
        try {
          const reference = this.options.requiresSnapshot
            ? documentRemoteHistory.get(this.doc)
            : undefined;
          if (reference) Y.applyUpdate(reference, payload);
          Y.applyUpdate(this.doc, payload, 'remote');
          probeEnd('ydoc-apply', applyStartedAt, { messageType });
        } catch (e) {
          probeEnd('ydoc-apply', applyStartedAt, { failed: true, messageType });
          probeMark('ydoc-apply-error', { messageType });
          console.error('[YjsProvider] Y.applyUpdate 실패 (sync/update):', e);
          this.reconnectAfterError();
          return;
        }
        // 명시적 v1/v2 요청만 peer STEP2로 준비 상태를 연다. handoff 버전(3 이상)을 요청한 세션은
        // 서버 capability로 협상이 확정되고 서버 handoff가 와야 열린다(capability 없는 구 서버 포함).
        if (
          messageType === WS_MSG_TYPE.SYNC_STEP2 &&
          this.requestedProtocolVersion() < MIN_HANDOFF_PROTOCOL_VERSION &&
          (this.negotiatedProtocolVersion ?? 1) < MIN_HANDOFF_PROTOCOL_VERSION
        ) {
          this.emitSyncState(true);
          this.clearSyncRetryTimer();
        }
        break;
      }
      case WS_MSG_TYPE.EMPTY_DOCUMENT_INITIALIZED: {
        // 협상이 확정되지 않은 연결(capability 없음·강등)의 빈 문서 확인으로는 편집을 열지 않는다.
        if (!this.canSendDocument()) break;
        if (this.options.requiresSnapshot) {
          if (payload.length === 0) this.requireHandoffRecovery();
          break;
        }
        if (!this.synced && !this.emptyDocumentInitialized) {
          this.emptyDocumentInitialized = true;
          this.clearSyncRetryTimer();
          this.onEmptyDocumentInitialized?.();
        }
        break;
      }
      case WS_MSG_TYPE.AWARENESS: {
        this.handleAwarenessMessage(payload);
        break;
      }
      case WS_MSG_TYPE.SNAPSHOT_RESPONSE:
      case WS_MSG_TYPE.SNAPSHOT_RESPONSE_V2: {
        this.acceptHandoffSnapshot(messageType, payload);
        break;
      }
      case WS_MSG_TYPE.PRESENCE_SNAPSHOT: {
        this.handlePresenceSnapshot(payload);
        break;
      }
      case WS_MSG_TYPE.PEER_JOINED: {
        this.handlePresencePeerJoined(payload);
        break;
      }
      case WS_MSG_TYPE.PEER_LEFT: {
        this.handlePresencePeerLeft(payload);
        break;
      }
      case WS_MSG_TYPE.PEER_LEFT_LEGACY: {
        this.handleLegacyPeerLeftMessage(payload);
        break;
      }
    }
  }

  /**
   * 서버에 저장된 Y.Doc 스냅샷을 요청한다.
   * WebSocket 연결 시 sync 전에 호출하여 기존 상태를 복원한다.
   */
  private requestSnapshot(): void {
    this.sendMessage(WS_MSG_TYPE.SNAPSHOT_REQUEST_V2, new Uint8Array(0));
  }

  /**
   * 초기 sync를 시작한다.
   * 자신의 state vector를 SYNC_STEP1로 전송하여 상대방에게 diff를 요청한다.
   */
  private requestSync(): void {
    if (!this.options.requiresSnapshot) {
      this.sendMessage(WS_MSG_TYPE.SYNC_STEP1, Y.encodeStateVector(this.doc));
    }

    // Awareness 상태도 전송
    if (this.localAwareness) {
      this.sendAwareness();
    }
  }

  /**
   * 초기화 전 snapshot과 peer sync를 제한된 횟수로 재요청한다.
   * 소진 후에도 편집은 차단하며 사용자가 배너에서 연결을 재시도할 수 있다.
   */
  private scheduleSyncRetry(): void {
    if (this.synced || this.emptyDocumentInitialized || this.destroyed || this.intentionalClose) {
      return;
    }
    this.clearSyncRetryTimer();
    this.syncRetryTimer = setTimeout(() => {
      this.syncRetryTimer = null;
      if (this.synced || this.emptyDocumentInitialized || this.destroyed || this.intentionalClose) {
        return;
      }
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        return;
      }
      if (this.initializationRetryCount >= MAX_INITIALIZATION_RETRIES) {
        this.onInitializationDelayed?.();
        return;
      }
      this.initializationRetryCount += 1;
      this.requestSnapshot();
      this.requestSync();
      this.scheduleSyncRetry();
    }, INITIALIZATION_RETRY_MS);
  }

  /**
   * sync 재시도 타이머를 해제한다.
   */
  private clearSyncRetryTimer(): void {
    if (this.syncRetryTimer) {
      clearTimeout(this.syncRetryTimer);
      this.syncRetryTimer = null;
    }
  }

  /**
   * 바이너리 메시지를 WebSocket으로 전송한다.
   *
   * @param type    메시지 타입 코드
   * @param payload 페이로드 데이터
   */
  private sendMessage(type: number, payload: Uint8Array): void {
    if (collaborationProtocolGate.isBlocked()) return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    const message = new Uint8Array(payload.length + 1);
    message[0] = type;
    message.set(payload, 1);

    this.ws.send(message);
  }

  /**
   * 연결 전/재연결 대기 중 누적된 로컬 상태를 전체 state update로 밀어 넣는다.
   *
   * Yjs update는 merge 가능하므로, 세부 diff를 보관하기보다 현재 문서 전체 상태를
   * 한 번 전송하는 편이 초기 연결/재연결 경계에서 더 안전하다.
   */
  private flushPendingLocalState(): void {
    if (
      !this.hasPendingLocalStatePush ||
      !this.canSendDocument() ||
      (this.options.requiresSnapshot && !this.synced)
    ) {
      return;
    }
    this.hasPendingLocalStatePush = false;
    this.sendMessage(WS_MSG_TYPE.YJS_UPDATE, Y.encodeStateAsUpdate(this.doc));
  }

  /**
   * 아직 서버에 보내지 못한 로컬 편집이 있는지 (연결 전·협상 전·강등 종결 후 대기분).
   * 세션이 문서를 폐기하기 전에 이 값을 보고 대기 편집을 보존한다.
   *
   * @returns 미송신 편집이 있으면 true
   */
  hasUnsentLocalChanges(): boolean {
    return this.hasPendingLocalStatePush;
  }

  /**
   * raw snapshot blob(v2)을 단일 update로 병합한다.
   *
   * length-prefixed 포맷은 개별 update들을 파싱해 `Y.mergeUpdates()`로 합치고,
   * 레거시 raw update 포맷은 그대로 반환한다.
   *
   * @param payload 서버가 전달한 raw snapshot blob
   * @returns 단일 Yjs update
   */
  private mergeSnapshotPayload(payload: Uint8Array): Uint8Array {
    const updates = this.decodeSnapshotPayload(payload);
    if (updates.length <= 1) {
      return updates[0] ?? payload;
    }
    return Y.mergeUpdates(updates);
  }

  /**
   * raw snapshot blob을 update 배열로 디코딩한다.
   *
   * 서버 저장 포맷은 `YLPF` magic header 기반 length-prefixed 형식이며,
   * 레거시 포맷은 단일 raw update를 그대로 사용한다.
   *
   * @param payload 서버가 전달한 raw snapshot blob
   * @returns update 배열
   */
  private decodeSnapshotPayload(payload: Uint8Array): Uint8Array[] {
    if (payload.length === 0) {
      return [];
    }

    const magic = [0x59, 0x4c, 0x50, 0x46];
    const hasMagic =
      payload.length >= magic.length && magic.every((value, index) => payload[index] === value);
    if (!hasMagic) {
      return [payload];
    }

    const updates: Uint8Array[] = [];
    const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    let offset = magic.length;
    while (offset + 4 <= payload.length) {
      const length = view.getInt32(offset, false);
      offset += 4;
      if (length <= 0 || offset + length > payload.length) {
        if (this.options.requiresSnapshot) throw new Error('Incomplete document snapshot update');
        break;
      }
      updates.push(payload.slice(offset, offset + length));
      offset += length;
    }
    if (this.options.requiresSnapshot && (offset !== payload.length || !updates.length)) {
      throw new Error('Incomplete document snapshot envelope');
    }
    return updates;
  }

  /**
   * Presence snapshot 재요청을 전송한다.
   * capability 미지원 또는 요청 rate limit 초과 시 전송하지 않는다.
   */
  private requestPresenceSnapshot(): void {
    if (this.presenceProtocolVersion < 1) {
      return;
    }

    const now = Date.now();
    this.snapshotRequestTimestamps = this.snapshotRequestTimestamps.filter(
      (ts) => now - ts < 60000,
    );
    if (this.snapshotRequestTimestamps.length >= MAX_SNAPSHOT_REQUESTS_PER_MINUTE) {
      return;
    }

    this.snapshotRequestTimestamps.push(now);
    this.sendMessage(WS_MSG_TYPE.PRESENCE_SNAPSHOT_REQUEST, new Uint8Array(0));
  }

  /**
   * Awareness 상태를 서버로 전송한다.
   */
  private sendAwareness(): void {
    if (!this.localAwareness) return;

    const json = JSON.stringify({
      clientId: this.clientId,
      state: this.localAwareness,
    });
    const encoder = new TextEncoder();
    this.sendMessage(WS_MSG_TYPE.AWARENESS, encoder.encode(json));
  }

  /**
   * 수신된 Awareness 메시지를 파싱하여 콜백으로 전달한다.
   *
   * @param payload Awareness JSON 페이로드
   */
  private handleAwarenessMessage(payload: Uint8Array): void {
    try {
      const decoder = new TextDecoder();
      const json = JSON.parse(decoder.decode(payload)) as {
        clientId: number;
        state: AwarenessState | null;
      };

      if (json.clientId === this.clientId) return;

      this.onAwarenessReceived?.(json.clientId, json.state);
    } catch (e) {
      console.debug('[YjsProvider] Awareness 메시지 파싱 실패:', e);
    }
  }

  /**
   * Presence snapshot 메시지를 처리한다.
   *
   * @param payload Presence snapshot 바이너리 payload
   */
  private handlePresenceSnapshot(payload: Uint8Array): void {
    try {
      const decoder = new TextDecoder();
      const json = JSON.parse(decoder.decode(payload)) as PresenceSnapshotPayload;

      const epochChanged = this.lastRoomEpoch !== json.roomEpoch;
      if (epochChanged || json.presenceVersion > this.lastPresenceVersion) {
        this.lastRoomEpoch = json.roomEpoch;
        this.lastPresenceVersion = json.presenceVersion;
        this.onPresenceSnapshot?.(json);
      }

      this.clearPresenceBootstrapTimer();
      this.emitPresenceMode('active');
    } catch (e) {
      console.debug('[YjsProvider] Presence snapshot 파싱 실패:', e);
    }
  }

  /**
   * Presence peer joined 메시지를 처리한다.
   *
   * @param payload Presence peer joined 바이너리 payload
   */
  private handlePresencePeerJoined(payload: Uint8Array): void {
    try {
      const decoder = new TextDecoder();
      const json = JSON.parse(decoder.decode(payload)) as PresencePeerJoinedPayload;

      if (!this.lastRoomEpoch) {
        this.requestPresenceSnapshot();
        return;
      }
      if (json.roomEpoch !== this.lastRoomEpoch) {
        return;
      }
      if (json.presenceVersion <= this.lastPresenceVersion) {
        return;
      }
      if (json.presenceVersion > this.lastPresenceVersion + 1) {
        this.requestPresenceSnapshot();
        return;
      }

      this.lastPresenceVersion = json.presenceVersion;
      this.onPresencePeerJoined?.(json);
    } catch (e) {
      console.debug('[YjsProvider] Presence peer joined 파싱 실패:', e);
    }
  }

  /**
   * Presence peer left 메시지를 처리한다.
   *
   * @param payload Presence peer left 바이너리 payload
   */
  private handlePresencePeerLeft(payload: Uint8Array): void {
    try {
      const decoder = new TextDecoder();
      const json = JSON.parse(decoder.decode(payload)) as PresencePeerLeftPayload;

      if (!this.lastRoomEpoch) {
        this.requestPresenceSnapshot();
        return;
      }
      if (json.roomEpoch !== this.lastRoomEpoch) {
        return;
      }
      if (json.presenceVersion <= this.lastPresenceVersion) {
        return;
      }
      if (json.presenceVersion > this.lastPresenceVersion + 1) {
        this.requestPresenceSnapshot();
        return;
      }

      this.lastPresenceVersion = json.presenceVersion;
      this.onPresencePeerLeft?.(json);
    } catch (e) {
      console.debug('[YjsProvider] Presence peer left 파싱 실패:', e);
    }
  }

  /**
   * 수신된 Legacy peer-left 메시지를 처리한다.
   *
   * @param payload Legacy peer-left JSON 페이로드
   */
  private handleLegacyPeerLeftMessage(payload: Uint8Array): void {
    try {
      const decoder = new TextDecoder();
      const json = JSON.parse(decoder.decode(payload)) as { loginId: string };
      this.onPeerLeft?.(json.loginId);
    } catch (e) {
      console.debug('[YjsProvider] Legacy peer left 메시지 파싱 실패:', e);
    }
  }

  /**
   * presence bootstrap 타이머를 시작한다.
   */
  private startPresenceBootstrapTimer(): void {
    this.clearPresenceBootstrapTimer();
    this.presenceBootstrapTimer = setTimeout(() => {
      this.emitPresenceMode('degraded');
    }, WS_PRESENCE.BOOTSTRAP_TIMEOUT_MS);
  }

  /** presence bootstrap 타이머를 해제한다. */
  private clearPresenceBootstrapTimer(): void {
    if (this.presenceBootstrapTimer) {
      clearTimeout(this.presenceBootstrapTimer);
      this.presenceBootstrapTimer = null;
    }
  }

  /**
   * Y.applyUpdate 실패 등 심각한 오류 시 WebSocket을 닫고 재연결을 시도한다.
   *
   * @param retryAutomatically 자동 재연결을 예약할지 여부
   */
  private reconnectAfterError(retryAutomatically = true): void {
    this.cancelStoredSnapshotCheck();
    const socket = this.ws;
    this.ws = null;
    socket?.close();
    this.emitSyncState(false);
    this.clearPresenceBootstrapTimer();
    this.clearSyncRetryTimer();
    this.clearDeferredHandoffUpdates();
    this.emitConnectionStatus('disconnected');
    if (retryAutomatically) this.scheduleReconnect();
    else this.clearReconnectTimer();
  }

  /**
   * 지수 백오프로 재연결을 예약한다.
   */
  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    if (collaborationProtocolGate.isBlocked()) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.createWebSocket();
    }, this.reconnectDelay);

    this.reconnectDelay = Math.min(
      this.reconnectDelay * WS_RECONNECT.MULTIPLIER,
      WS_RECONNECT.MAX_DELAY,
    );
  }

  /**
   * 재연결 타이머를 해제한다.
   */
  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  /**
   * 현재 환경에 맞는 WebSocket URL을 생성한다.
   *
   * @param ticket 일회용 WebSocket ticket
   * @returns WebSocket URL
   */
  private buildWsUrl(ticket: string): string {
    const websocketPath = this.options.websocketPath ?? `/ws/diagram/${this.options.diagramId}`;
    return `${getWsBaseUrl()}${websocketPath}?ticket=${encodeURIComponent(ticket)}&protocolVersion=${this.options.protocolVersion ?? CLIENT_PROTOCOL_VERSION}`;
  }

  /**
   * 이번 연결이 요청한 프로토콜 버전.
   *
   * @returns 요청 버전
   */
  private requestedProtocolVersion(): number {
    return this.options.protocolVersion ?? CLIENT_PROTOCOL_VERSION;
  }

  /**
   * 서버 handoff(snapshot 응답)로 편집·저장 게이트를 연다. 협상이 확정되지 않았거나 강등된 연결은
   * 문서만 읽고 게이트는 닫아 둔다(요청 3 이상은 capability가 와야 확정).
   */
  private openSyncFromServerHandoff(): void {
    if (!this.canSendDocument()) {
      return;
    }
    this.emitSyncState(true);
    this.clearSyncRetryTimer();
    if (this.options.requiresSnapshot) this.flushPendingLocalState();
  }

  /** Check storage independently of the handoff, which may come from a still-active room. */
  private acceptHandoffSnapshot(messageType: number, payload: Uint8Array): void {
    if (
      this.options.requiresSnapshot &&
      (!this.canSendDocument() || this.synced || this.storedSnapshotCheck)
    ) {
      return;
    }
    const check = this.options.checkStoredSnapshot;
    if (!this.options.requiresSnapshot || !check) {
      this.applyHandoff(messageType, payload);
      return;
    }

    const controller = new AbortController();
    this.storedSnapshotCheck = controller;
    void check(controller.signal).then(
      (available) => {
        if (controller.signal.aborted) return;
        this.storedSnapshotCheck = null;
        if (this.ws?.readyState !== WebSocket.OPEN) return;
        if (!available) {
          this.requireHandoffRecovery();
          return;
        }
        this.applyHandoff(messageType, payload);
      },
      () => {
        if (!controller.signal.aborted) this.storedSnapshotCheck = null;
        // Keep the edit gate closed. The regular handoff retry also retries this check.
      },
    );
  }

  /** Release the snapshot check when its socket or handoff is discarded. */
  private cancelStoredSnapshotCheck(): void {
    this.storedSnapshotCheck?.abort();
    this.storedSnapshotCheck = null;
  }

  /** Decode and apply the requested handoff format after its connection is ready. */
  private applyHandoff(messageType: number, payload: Uint8Array): void {
    if (messageType === WS_MSG_TYPE.SNAPSHOT_RESPONSE) {
      probeMark('snapshot-message', {
        messageType,
        bytes: payload.byteLength,
        kind: 'snapshot',
      });
      const applyStartedAt = probeBegin('ydoc-apply', {
        messageType,
        bytes: payload.byteLength,
        kind: 'snapshot',
      });
      try {
        if (!this.applyHandoffSnapshot(payload)) {
          probeEnd('ydoc-apply', applyStartedAt, { recoveryRequired: true, messageType });
          return;
        }
        probeEnd('ydoc-apply', applyStartedAt, { messageType });
        probeRemoteSnapshotApplied();
      } catch (e) {
        probeEnd('ydoc-apply', applyStartedAt, { failed: true, messageType });
        probeMark('ydoc-apply-error', { messageType });
        console.error('[YjsProvider] Y.applyUpdate 실패 (snapshot):', e);
        if (this.options.requiresSnapshot) this.requireHandoffRecovery();
        else this.reconnectAfterError();
        return;
      }
      this.openSyncFromServerHandoff();
      return;
    }

    probeMark('snapshot-message', {
      messageType,
      bytes: payload.byteLength,
      kind: 'snapshot-v2',
    });
    const mergeStartedAt = probeBegin('snapshot-merge', { bytes: payload.byteLength });
    let mergedPayload: Uint8Array;
    try {
      mergedPayload = this.mergeSnapshotPayload(payload);
      probeEnd('snapshot-merge', mergeStartedAt, { mergedBytes: mergedPayload.byteLength });
    } catch (e) {
      probeEnd('snapshot-merge', mergeStartedAt, { failed: true });
      probeMark('ydoc-apply-error', { messageType });
      console.error('[YjsProvider] Y.applyUpdate 실패 (snapshot v2):', e);
      if (this.options.requiresSnapshot) this.requireHandoffRecovery();
      else this.reconnectAfterError();
      return;
    }
    const applyStartedAt = probeBegin('ydoc-apply', {
      messageType,
      bytes: mergedPayload.byteLength,
      kind: 'snapshot-v2',
    });
    try {
      if (!this.applyHandoffSnapshot(mergedPayload)) {
        probeEnd('ydoc-apply', applyStartedAt, { recoveryRequired: true, messageType });
        return;
      }
      probeEnd('ydoc-apply', applyStartedAt, { messageType });
      probeRemoteSnapshotApplied();
    } catch (e) {
      probeEnd('ydoc-apply', applyStartedAt, { failed: true, messageType });
      probeMark('ydoc-apply-error', { messageType });
      console.error('[YjsProvider] Y.applyUpdate 실패 (snapshot v2):', e);
      if (this.options.requiresSnapshot) this.requireHandoffRecovery();
      else this.reconnectAfterError();
      return;
    }
    this.openSyncFromServerHandoff();
  }

  /** Verify a document handoff without exposing unverified bytes to the open Y.Doc. */
  private applyHandoffSnapshot(snapshot: Uint8Array): boolean {
    const deferred = this.deferredHandoffUpdates;
    this.clearDeferredHandoffUpdates();
    if (!this.options.requiresSnapshot) {
      Y.applyUpdate(this.doc, snapshot, 'remote');
      return true;
    }

    const previous = documentRemoteHistory.get(this.doc);
    const candidate = new Y.Doc();
    let accepted = false;
    try {
      Y.applyUpdate(candidate, snapshot);
      if (
        !isCompleteHistory(candidate) ||
        (previous &&
          ((!previous.store.clients.size &&
            (this.doc.store.clients.size > 0 || !isCompleteHistory(this.doc))) ||
            !continuesRemoteHistory(previous, candidate, snapshot)))
      ) {
        this.requireHandoffRecovery();
        return false;
      }

      // The snapshot alone must establish continuity before applying concurrent broadcasts.
      const update = deferred.length ? Y.mergeUpdates([snapshot, ...deferred]) : snapshot;
      for (const remote of deferred) Y.applyUpdate(candidate, remote);
      Y.applyUpdate(this.doc, update, 'remote');
      documentRemoteHistory.set(this.doc, candidate);
      accepted = true;
      previous?.destroy();
      return true;
    } finally {
      if (!accepted) candidate.destroy();
    }
  }

  /** Abandon updates from the socket whose handoff is no longer pending. */
  private clearDeferredHandoffUpdates(): void {
    this.deferredHandoffUpdates = [];
    this.deferredHandoffBytes = 0;
  }

  /** Stop this provider from applying or sending document state after an unverified handoff. */
  private requireHandoffRecovery(): void {
    this.handoffRecoveryRequired = true;
    this.cancelStoredSnapshotCheck();
    this.clearSyncRetryTimer();
    this.clearDeferredHandoffUpdates();
    this.emitSyncState(false);
    this.onHandoffRecoveryRequired?.();
  }

  /**
   * 이 연결에서 문서 프레임(0x02 peer 응답, 0x03 로컬 변경)을 보내도 되는지.
   * 요청 3 미만(명시적 v1/v2)은 기존 규칙, 그 이상은 서버 capability로 협상이 확정되고 강등이 아닐 때만.
   *
   * @returns 송신 가능 여부
   */
  private canSendDocument(): boolean {
    if (this.handoffRecoveryRequired) return false;
    if (this.requestedProtocolVersion() < MIN_HANDOFF_PROTOCOL_VERSION) return true;
    return this.negotiatedProtocolVersion !== null && !this.protocolDowngraded;
  }

  /**
   * 서버가 요청 버전을 handoff 미만으로 강등했다. 종결 상태다: 소켓을 닫고 자동 재연결하지 않으며
   * 사용자가 "다시 연결"을 눌러 새 provider로만 다시 시도한다.
   */
  private blockForServerProtocol(): void {
    this.cancelStoredSnapshotCheck();
    this.intentionalClose = true;
    this.clearReconnectTimer();
    this.clearPresenceBootstrapTimer();
    this.clearSyncRetryTimer();
    const socket = this.ws;
    this.ws = null;
    socket?.close();
    this.emitSyncState(false);
    this.emitConnectionStatus('disconnected');
    this.onConnectionIssueDetected?.(SERVER_PROTOCOL_UNSUPPORTED);
  }

  /**
   * 연결 상태 변경을 콜백으로 알린다.
   *
   * @param status 연결 상태
   */
  private emitConnectionStatus(status: ConnectionStatus): void {
    probeSetConnectionStatus(status);
    this.onConnectionStatusChange?.(status);
  }

  /**
   * sync 상태 변경을 콜백으로 알린다.
   *
   * @param synced sync 완료 여부
   */
  private emitSyncState(synced: boolean): void {
    if (this.synced === synced) {
      return;
    }
    this.synced = synced;
    probeSetSynced(synced);
    this.onSyncStateChange?.(synced);
  }

  /**
   * presence 모드 변경을 콜백으로 알린다.
   *
   * @param mode presence 모드
   */
  private emitPresenceMode(mode: PresenceMode): void {
    if (this.presenceMode === mode) {
      return;
    }
    this.presenceMode = mode;
    this.onPresenceModeChange?.(mode);
  }

  /**
   * 사전 인코딩된 Y.Doc 전체 상태를 서버에 컴팩션 요청으로 전송한다.
   *
   * @param encodedState Y.encodeStateAsUpdate()로 사전 인코딩된 바이트 배열
   */
  requestCompaction(encodedState: Uint8Array): void {
    if (this.options.requiresSnapshot && (!this.synced || this.options.readOnly)) return;
    this.sendMessage(WS_MSG_TYPE.COMPACTED_SNAPSHOT, encodedState);
  }

  /**
   * 현재 sync 완료 여부를 반환한다.
   *
   * @returns sync 완료 여부
   */
  isSynced(): boolean {
    return this.synced;
  }

  /**
   * 소켓이 실제로 열려 있는지 (CLOSING 포함 종료 중이면 false). 명령 직전 준비 판정에 쓴다.
   *
   * @returns OPEN이면 true
   */
  isSocketOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }
}
