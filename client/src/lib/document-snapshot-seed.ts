/**
 * snapshot 없는 문서(Markdown·화면기획)의 최초 snapshot 시드 정책 — 페이지 훅이 공유한다.
 *
 * 두 세션이 동시에 snapshot 없는 문서를 열면 각자 자기 초기 문서(자기 clientID의 struct)를 만들고 최초 저장을
 * 경쟁한다. 서버는 `persistOnlyIfMissing`으로 첫 저장만 받아들이고 나머지는 병합하지 않는다. 경쟁에서 진 세션이
 * 자기 초기 문서를 계속 쓰면 이후 저장·동기화에서 본문이 두 벌(`회의록회의록`)이 되므로, 진 세션은 자기 문서를
 * 버리고 영속본으로 다시 초기화해야 한다(리뷰 21). 그동안 provider를 연결하지 않아 자기 시드가 서버·동료에게
 * 새어 나가지 않게 한다(ERD의 content-only 시드와 같은 순서).
 */

/** 최초 시드 저장 결과에 따른 다음 행동 */
export type DocumentSeedAction = 'connect' | 'reinitialize';

/**
 * 최초 시드 저장 결과로 다음 행동을 정한다.
 *
 * @param persisted 서버가 이 세션의 시드를 최초 snapshot으로 받아들였는지
 * @returns 받아들였으면 provider 연결, 아니면(경쟁에서 짐) 영속본으로 재초기화
 */
export function resolveDocumentSeedAction(persisted: boolean): DocumentSeedAction {
  return persisted ? 'connect' : 'reinitialize';
}

/** provider 연결 가능 여부 판정 입력 */
export interface DocumentProviderGateParams {
  /** 서버에 persisted snapshot이 있는지 (있으면 시드 없이 handoff로 복원) */
  snapshotAvailable: boolean;
  /** 이 세션의 시드가 최초 snapshot으로 받아들여진 setup attempt (없으면 null) */
  seededAttempt: number | null;
  /** 현재 setup attempt */
  setupAttempt: number;
}

/**
 * provider를 연결해도 되는지 판정한다. snapshot이 없으면 이 attempt의 시드가 받아들여진 뒤에만 연결한다.
 *
 * @param params 판정 입력
 * @returns 연결 가능하면 true
 */
export function canConnectDocumentProvider(params: DocumentProviderGateParams): boolean {
  return params.snapshotAvailable || params.seededAttempt === params.setupAttempt;
}
