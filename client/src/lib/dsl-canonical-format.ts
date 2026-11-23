import type { ParsedTableRange } from './ddl-parser.js';

/** 따옴표 식별자(`'…'`·`"…"`, `''` 이스케이프 포함) 또는 공백 연속 */
const QUOTED_OR_WHITESPACE = /'(?:''|[^'])*'|"[^"]*"|\s+/g;

/**
 * 따옴표 밖의 연속 공백만 하나로 줄인다.
 *
 * @param value 한 줄
 * @returns 정리된 줄
 */
function collapseUnquotedWhitespace(value: string): string {
  return value.replace(QUOTED_OR_WHITESPACE, (token) => (/^\s/.test(token) ? ' ' : token));
}

/**
 * 원문을 보존하는 DSL 정리 (순수 함수). 테이블 블록 안의 줄은 공백·들여쓰기만 정리하고(빈 줄 제거, 2칸 들여쓰기),
 * 토큰(`:도메인`, `::타입`, FK, 옵션, 주석)은 사용자가 쓴 그대로 둔다. 블록 밖의 줄(주석 등)은 trim만 한다.
 * 원문에 명시되지 않은 타입·도메인을 만들어 넣지 않으므로 자동 연결 컬럼이 재적용에서 거절되지 않는다.
 * 멱등이다.
 *
 * @param text        사용자의 원문
 * @param tableRanges 파서가 알려 준 테이블 줄 범위 (헤더 줄 ~ 닫는 괄호 줄, 1부터)
 * @returns 정리된 원문
 */
export function formatDslPreservingSource(
  text: string,
  tableRanges: readonly ParsedTableRange[],
): string {
  const lines = text.split('\n');
  const ranges = [...tableRanges].sort((a, b) => a.startLine - b.startLine);
  const out: string[] = [];
  let line = 1;
  const pushOutside = (upTo: number) => {
    for (; line < upTo; line++) {
      const value = lines[line - 1];
      if (value === undefined) return;
      out.push(value.trim());
    }
  };
  for (const range of ranges) {
    pushOutside(range.startLine);
    const header = lines[range.startLine - 1]?.trim();
    if (header === undefined) break;
    // 헤더의 토큰 사이 공백만 하나로 정리한다 (`Table   고객명   {` → `Table 고객명 {`).
    // 따옴표 식별자 안의 공백은 식별자의 일부이므로 그대로 둔다(R4 — 정리가 R1 논리 키를 바꾸지 않게).
    out.push(collapseUnquotedWhitespace(header));
    for (let current = range.startLine + 1; current < range.endLine; current++) {
      const value = lines[current - 1]?.trim();
      if (value) out.push(`  ${value}`);
    }
    const closing = lines[range.endLine - 1]?.trim();
    if (range.endLine > range.startLine && closing !== undefined) {
      // 닫는 줄은 그대로 둔다(`} // 끝`처럼 주석이 붙어도 괄호를 더 만들지 않는다). 파서가 괄호 줄로 인식한
      // 줄이므로 유효한 원문은 유효한 채로 남는다.
      out.push(closing);
    }
    line = range.endLine + 1;
  }
  pushOutside(lines.length + 1);
  // 블록 밖 연속 빈 줄은 하나로, 끝은 줄바꿈 하나로 정리한다.
  const collapsed = out.filter((value, index) => value !== '' || out[index - 1] !== '');
  while (collapsed.length && collapsed[collapsed.length - 1] === '') collapsed.pop();
  return collapsed.join('\n') + '\n';
}
