/** REST 헤더와 WebSocket 협상이 공유하는 편집 프로토콜 버전. */
export const CLIENT_PROTOCOL_VERSION = 4;
/**
 * 편집·저장 준비를 서버 handoff(snapshot 또는 빈 문서 확인)로만 여는 최소 협상 버전.
 * 이 버전 이상을 요청했는데 서버가 더 낮은 버전으로 강등하면 편집을 열지 않는다(혼합 배포 방어).
 */
export const MIN_HANDOFF_PROTOCOL_VERSION = 3;
/** 서버가 클라이언트 요청 버전을 handoff 미만으로 강등했을 때의 연결 문제 사유. */
export const SERVER_PROTOCOL_UNSUPPORTED = 'server-protocol-unsupported';
/** REST 클라이언트 프로토콜 헤더 이름. */
export const CLIENT_PROTOCOL_HEADER = 'X-Smart-Erd-Client-Protocol';
/** 프로토콜 정책 거부 사유. */
export const PROTOCOL_TOO_OLD = 'protocol-too-old';
/** 편집 프로토콜 업그레이드 필요 HTTP 상태. */
export const PROTOCOL_UPGRADE_REQUIRED = 426;
