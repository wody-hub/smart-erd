/** DSL 테이블 머리 줄에서 테이블 이름 토큰이 차지하는 위치(1-기반 컬럼, 끝은 배타). */
export interface TableNameToken {
  /** 따옴표를 제외한 이름 */
  name: string;
  /** 토큰 시작 컬럼 */
  startColumn: number;
  /** 토큰 끝 컬럼(배타) */
  endColumn: number;
}

/**
 * `Table 이름 {` 머리 줄에서 테이블 이름 토큰을 찾는다. 이름이 따옴표(')로 감싸여 있으면 따옴표까지 토큰에 포함한다.
 *
 * @param lineContent 한 줄의 텍스트
 * @returns 이름 토큰 또는 머리 줄이 아니면 null
 */
export function findTableNameToken(lineContent: string): TableNameToken | null {
  const match = /^(\s*Table\s+)('(?:[^'\\]|\\.)*'|\S+)/i.exec(lineContent);
  if (!match) return null;
  const raw = match[2];
  const quoted = raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2;
  const startColumn = match[1].length + 1;
  return {
    name: quoted ? raw.slice(1, -1) : raw,
    startColumn,
    endColumn: startColumn + raw.length,
  };
}

/**
 * 클릭한 컬럼이 이름 토큰 위(양 끝 포함)인지 판정한다.
 *
 * @param token  이름 토큰
 * @param column 클릭한 1-기반 컬럼(문자 사이의 경계 위치)
 * @returns 토큰 위이면 true
 */
export function isColumnInsideToken(token: TableNameToken, column: number): boolean {
  return column >= token.startColumn && column <= token.endColumn;
}

/**
 * 컬럼 줄 맨 앞의 이름 토큰을 찾는다. 따옴표(')로 감싼 이름은 따옴표까지 토큰에 포함한다.
 * 도메인(`:`)·타입(`::`)·옵션(`[`)·관계(`>`)는 이름이 아니다.
 *
 * @param lineContent 한 줄의 텍스트
 * @returns 이름 토큰 또는 이름이 없는 줄이면 null
 */
export function findColumnNameToken(lineContent: string): TableNameToken | null {
  const match = /^(\s*)('(?:[^'\\]|\\.)*'|[^\s:[>{}]+)/.exec(lineContent);
  if (!match) return null;
  const raw = match[2];
  const quoted = raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2;
  const startColumn = match[1].length + 1;
  return {
    name: quoted ? raw.slice(1, -1) : raw,
    startColumn,
    endColumn: startColumn + raw.length,
  };
}
