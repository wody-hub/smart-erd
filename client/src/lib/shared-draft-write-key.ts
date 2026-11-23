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
