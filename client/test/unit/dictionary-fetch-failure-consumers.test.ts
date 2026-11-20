import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AxiosError, type AxiosResponse } from 'axios';
import { undefinedIfNotFound } from '../../src/lib/api-error.js';
import { buildWordMatchIndex } from '../../src/lib/word-composition.js';
import { parseDsl } from '../../src/lib/dsl-parser.js';
import type { Domain, Term } from '../../src/types/dictionary.js';

test('DSL→ERD 동기화: 사전 조회가 실패해 빈 사전이면 등록 용어 컬럼이 모두 error 진단이 되어 적용이 막힌다', () => {
  // 실패한 조회는 빈 사전으로 파싱된다. 이때 termId는 undefined가 되지만,
  // unknownTerm이 error 심각도라서 errorCount>0 -> hasBlockingErrors로 code→ERD 적용이 차단된다.
  const parsed = parseDsl('Table 주문 {\n  주문번호\n  고객명\n}', {
    termByName: new Map<string, Term>(),
    domainByName: new Map<string, Domain>(),
    domainById: new Map<number, Domain>(),
    wordMatchIndex: buildWordMatchIndex([]),
  });
  const columns = parsed.result.tables[0]?.columns ?? [];
  assert.ok(columns.length > 0);
  assert.ok(columns.every((column) => column.termId === undefined));
  const unknown = parsed.diagnostics.filter(
    (diagnostic) => diagnostic.messageKey === 'erd.dsl.error.unknownTerm',
  );
  assert.ok(unknown.length >= 3, '테이블과 두 컬럼 모두 미등록 용어 진단');
  assert.ok(unknown.every((diagnostic) => diagnostic.severity === 'error'));
});

test('DSL 패널의 code→ERD 적용 게이트는 파싱 오류가 있으면 적용하지 않는다', () => {
  const sync = readFileSync('src/hooks/useBidirectionalCodeSync.ts', 'utf8');
  assert.match(sync, /if \(parsing \|\| hasBlockingErrors \|\| !hasParsedTables\) \{/);
  const panel = readFileSync('src/components/erd/DslCodeEditorPanel.tsx', 'utf8');
  assert.match(panel, /hasBlockingErrors: errorCount > 0,/);
  assert.match(panel, /hasParsedTables: parseResult != null && errorCount === 0,/);
});

test('L1 용어 수정의 최신 재조회는 전체 목록(페이지 상한 대상)이 아니라 용어 상세 API를 쓴다', () => {
  const dialog = readFileSync('src/components/erd/DictionaryLensTermFixDialog.tsx', 'utf8');
  assert.doesNotMatch(dialog, /fetchTerms\b/);
  assert.match(dialog, /undefinedIfNotFound\(fetchTerm\(/);
});

test('undefinedIfNotFound는 404만 undefined로 바꾸고 나머지 실패는 전파한다 (L1 저장 중단 전용)', async () => {
  const failed = (status: number) =>
    Promise.reject(
      new AxiosError('x', 'ERR_BAD_REQUEST', undefined, undefined, {
        status,
      } as AxiosResponse),
    );
  assert.equal(await undefinedIfNotFound(Promise.resolve(1)), 1);
  assert.equal(await undefinedIfNotFound(failed(404)), undefined);
  await assert.rejects(undefinedIfNotFound(failed(500)));
  await assert.rejects(undefinedIfNotFound(Promise.reject(new Error('network'))));
});
