/** 사전 스냅샷 조회 정책 상수 (결정 ①: 열린 문서는 저장 후 3~5초 안에 반영). */
export const DICTIONARY_SNAPSHOT_POLICY = {
  /** 열린 문서의 조건부 폴링 간격 (ms). 변경이 없으면 서버는 304만 돌려준다. */
  POLL_INTERVAL_MS: 4_000,
} as const;
