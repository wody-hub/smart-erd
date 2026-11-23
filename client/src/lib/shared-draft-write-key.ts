/**
 * 공유 초안 쓰기 직전 비교 키 (순수 함수). 해시가 아니라 **문자열 전체**다: 원문과 dev가 초안에 함께 쓰는
 * 사용자 입력 필드(기준 revision·위치·공백 플래그)만 담고, 파생값(테이블·관계·스키마 해시)은 담지 않는다.
 * 사전 변경으로 재파싱만 일어나면 키가 같아 쓰기가 0이다(I1).
 *
 * @param text     쓰려는 원문
 * @param snapshot 초안 필드
 * @returns 비교 키
 */
export function buildSharedDraftWriteKey(
  text: string,
  snapshot: {
    baselineRevision: string | null;
    positions: Record<string, { x: number; y: number }>;
    isIntentionalBlank: boolean;
    isConfirmedBlank: boolean;
  },
): string {
  return JSON.stringify({
    text,
    baselineRevision: snapshot.baselineRevision,
    positions: snapshot.positions,
    isIntentionalBlank: snapshot.isIntentionalBlank,
    isConfirmedBlank: snapshot.isConfirmedBlank,
  });
}

/** 공유 초안 쓰기 판정 */
export type SharedDraftWriteDecision =
  /** 새 사용자 입력이 스냅샷으로 준비됨 — 쓴다 */
  | 'write'
  /** 마지막으로 소모한 입력과 같다 — 사전 변경·재파싱만 일어났으므로 쓰지 않는다 (I1) */
  | 'no-new-input'
  /** 입력 원문의 파싱이 아직 끝나지 않았다 — 예약을 유지한다 */
  | 'wait-parse'
  /** 입력이 오류로 막혔다 — 예약을 소모한다(이후 사전 등록만으로는 쓰지 않는다) */
  | 'blocked';

/**
 * 공유 초안 쓰기를 사용자 입력에 연결한다 (C2, I1).
 *
 * 쓰기 예약은 사용자 입력(원문·위치·공백 플래그가 마지막으로 소모한 입력과 다름)이 있을 때만 생긴다.
 * 파싱 대기는 예약을 유지하고, 오류로 막힌 입력은 예약을 소모한다 — 같은 원문이 다른 탭의 사전 등록으로
 * 오류가 풀려도 쓰지 않는다. 다음 사용자 입력이 새 예약을 만든다.
 *
 * @param params.inputKey             현재 입력 키 (`buildSharedDraftWriteKey`)
 * @param params.lastConsumedInputKey 마지막으로 소모한 입력 키 (복원 직후에는 복원한 입력)
 * @param params.parsePending         현재 원문의 파싱이 끝나지 않았는지
 * @param params.snapshotReady        쓸 스냅샷이 준비됐는지 (오류가 있으면 false)
 * @returns 판정과 다음 소모 키
 */
export function decideSharedDraftWrite(params: {
  inputKey: string;
  lastConsumedInputKey: string | null;
  parsePending: boolean;
  snapshotReady: boolean;
}): { decision: SharedDraftWriteDecision; consumedInputKey: string | null } {
  const { inputKey, lastConsumedInputKey, parsePending, snapshotReady } = params;
  if (inputKey === lastConsumedInputKey) {
    return { decision: 'no-new-input', consumedInputKey: lastConsumedInputKey };
  }
  if (parsePending) {
    return { decision: 'wait-parse', consumedInputKey: lastConsumedInputKey };
  }
  return { decision: snapshotReady ? 'write' : 'blocked', consumedInputKey: inputKey };
}

/**
 * 사용자 입력 키를 만든다 (원문 + 기준 revision + 위치 + 공백 플래그). 공유 초안 복원 직후에는 복원한 입력을,
 * 편집 중에는 현재 입력을 넣는다. 같은 키면 사용자 입력이 없었던 것이다.
 *
 * @param text             원문
 * @param fields.baselineRevision 기준 revision
 * @param fields.positions        미리보기 위치
 * @param fields.confirmedBlank   사용자가 비운 것이 확인됐는지
 * @returns 입력 키
 */
export function buildSharedDraftInputKey(
  text: string,
  fields: {
    baselineRevision: string | null;
    positions: Record<string, { x: number; y: number }>;
    confirmedBlank: boolean;
  },
): string {
  const blank = text.trim().length === 0;
  return buildSharedDraftWriteKey(text, {
    baselineRevision: fields.baselineRevision,
    positions: fields.positions,
    isIntentionalBlank: blank,
    isConfirmedBlank: blank && fields.confirmedBlank,
  });
}

/**
 * 공유 초안 복원 뒤 원문의 "저장됨" 키를 정한다. 공유 원문(Y.Text)이 지금 복원한 원문과 같을 때만 저장된 것으로
 * 본다. 승격이 원문을 이미 비웠다면(복원·승격 순서 무관) null을 돌려 다음 저장이 원문을 다시 기록하게 한다(주석 보존).
 *
 * @param liveText     지금 공유 원문
 * @param restoredText 복원한 원문
 * @param key          복원 입력 키
 * @returns 소모할 원문 키 (다시 기록해야 하면 null)
 */
export function resolveRestoredTextKey(
  liveText: string,
  restoredText: string,
  key: string | null,
): string | null {
  return liveText === restoredText ? key : null;
}
