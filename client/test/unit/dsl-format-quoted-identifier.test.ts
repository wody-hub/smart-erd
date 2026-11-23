/**
 * [R4] 정렬은 따옴표 안의 식별자를 바꾸지 않는다 (R1 논리 키 보존).
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { formatDslPreservingSource } from '../../src/lib/dsl-canonical-format.js';

const RANGE = [{ tableKey: 't', startLine: 1, endLine: 3 }];

/**
 * 한 테이블 블록 원문을 정렬한다.
 *
 * @param header 헤더 줄
 * @returns 정렬된 헤더 줄
 */
function formatHeader(header: string): string {
  return formatDslPreservingSource(`${header}\n  이름\n}`, RANGE).split('\n')[0];
}

test("R4: 작은따옴표 식별자 안의 연속 공백을 보존한다 (`Table '회원  번호'`)", () => {
  assert.equal(formatHeader("Table   '회원  번호'   {"), "Table '회원  번호' {");
});

test('R4: 큰따옴표 식별자와 이스케이프된 작은따옴표도 그대로 둔다', () => {
  assert.equal(formatHeader('Table  "회원\'s   목록"  {'), 'Table "회원\'s   목록" {');
  assert.equal(formatHeader("Table  'a''  b'  {"), "Table 'a''  b' {");
});

test('R4: 따옴표 밖 공백 정리와 멱등성은 유지한다', () => {
  const once = formatDslPreservingSource("Table   '회원  번호'   {\n    이름\n}\n", RANGE);
  assert.equal(once, "Table '회원  번호' {\n  이름\n}\n");
  assert.equal(formatDslPreservingSource(once, RANGE), once);
});
