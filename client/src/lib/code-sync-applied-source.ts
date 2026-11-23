import type { DdlParseResult } from '@/lib/ddl-parser';

/**
 * 수동 적용한 파싱 결과를 만든 원문을 찾는다. 같은 객체인 후보의 원문만 쓴다 — 최신 편집기 텍스트를
 * 추측해 쓰지 않는다(파싱 전에 승인하면 이전 결과가 적용되므로). 모르면 null(기준선을 비운다).
 *
 * @param applied    실제로 적용한 파싱 결과
 * @param candidates [파싱 결과, 그 결과를 만든 원문] 후보
 * @returns 원문 또는 null
 */
export function resolveAppliedSourceText(
  applied: DdlParseResult | null,
  candidates: ReadonlyArray<
    readonly [DdlParseResult | null | undefined, string | null | undefined]
  >,
): string | null {
  if (!applied) return null;
  const match = candidates.find(([result]) => result === applied);
  return match?.[1] ?? null;
}
