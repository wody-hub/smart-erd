import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  buildDictionaryLens,
  summarizeDictionaryLens,
  dictionaryLensMessage,
  dictionaryLensSeverity,
  type DictionaryLensDeps,
} from '../../src/lib/dictionary-lens.js';
import type { TableBlock } from '../../src/lib/dsl-block-contracts.js';
import type { LogicalNameResolution } from '../../src/lib/logical-name-resolution.js';
import {
  findColumnNameToken,
  findTableNameToken,
  isColumnInsideToken,
} from '../../src/lib/dsl-table-name-token.js';
import { blockPhysicalNameHintTargets } from '../../src/lib/block-physical-name-hints.js';
import { buildBlockMarkerSpecs } from '../../src/lib/code-block-diagnostic-markers.js';
import {
  buildTableFocusRequest,
  nextTableFocusRequestId,
  TABLE_FOCUS_REQUEST_TTL_MS,
} from '../../src/lib/dsl-table-focus-request.js';
import { buildTableLockKey } from '../../src/lib/table-lock-key.js';
import {
  findPersistedTableNodeForFocus,
  isTableFocusRequestExpired,
} from '../../src/lib/diagram-table-focus.js';
import type { TableNode } from '../../src/types/erd.js';

/** 등록 용어 '등록 일시'(create_datetime, TIMESTAMP)와 '금액'(amount, 도메인 없음)만 있는 해석기. */
function resolver(query: string): LogicalNameResolution {
  const registered: Record<string, Partial<LogicalNameResolution>> = {
    '등록 일시': { physicalName: 'create_datetime', physicalType: 'TIMESTAMP', domainId: 1 },
    금액: { physicalName: 'amount', domainId: null },
  };
  const hit = registered[query];
  return {
    input: query,
    query,
    isRegisteredTerm: !!hit,
    isWordCompleteMatch: !!hit,
    physicalName: hit?.physicalName ?? '',
    physicalType: hit?.physicalType,
    domainId: hit?.domainId ?? null,
  } as LogicalNameResolution;
}
const deps: DictionaryLensDeps = {
  findTermById: () => undefined,
  findDomainById: () => undefined,
  resolveLogicalName: resolver,
};
/** 컬럼만 채운 최소 블록. */
function block(
  tableId: string,
  columns: { id: string; logicalName?: string; name: string; type: string }[],
): TableBlock {
  return {
    tableId,
    metadata: { tableId, tablePhysicalName: tableId, columns, columnIds: columns.map((c) => c.id) },
  } as unknown as TableBlock;
}

test('정상·논리명 없음은 건너뛰고 물리명/타입 불일치와 미등록만 모은다', () => {
  const issues = buildDictionaryLens(
    [
      block('t1', [
        { id: 'a', logicalName: '등록 일시', name: 'create_datetime', type: 'TIMESTAMP' },
        { id: 'b', logicalName: '등록 일시', name: 'reg_dt', type: 'TIMESTAMP' },
        { id: 'c', logicalName: '등록 일시', name: 'create_datetime', type: 'VARCHAR(10)' },
        { id: 'd', name: 'no_logical', type: 'INT' },
        { id: 'e', logicalName: '없는이름', name: 'x', type: 'INT' },
      ]),
    ],
    deps,
  );
  assert.deepEqual(
    issues.map((i) => [i.columnIndex, i.status]),
    [
      [1, 'name-mismatch'],
      [2, 'type-mismatch'],
      [4, 'unregistered'],
    ],
  );
  assert.equal(issues[0].expectedName, 'create_datetime');
  assert.equal(issues[1].expectedType, 'TIMESTAMP');
  assert.equal(issues[1].actualType, 'VARCHAR(10)');
});

test('심각도: 불일치는 경고, 미등록은 안내. 메시지 키와 값이 채워진다', () => {
  assert.equal(dictionaryLensSeverity('name-mismatch'), 'warning');
  assert.equal(dictionaryLensSeverity('type-mismatch'), 'warning');
  assert.equal(dictionaryLensSeverity('unregistered'), 'info');
  const [issue] = buildDictionaryLens(
    [block('t', [{ id: 'b', logicalName: '등록 일시', name: 'reg_dt', type: 'TIMESTAMP' }])],
    deps,
  );
  assert.deepEqual(dictionaryLensMessage(issue), {
    key: 'erd.dictionaryLens.nameMismatch',
    args: { logical: '등록 일시', name: 'reg_dt', expected: 'create_datetime' },
  });
});

test('테이블 이름 토큰: 따옴표·공백 이름과 머리 줄이 아닌 줄', () => {
  const quoted = findTableNameToken("Table '공종 작업 종류' {");
  assert.deepEqual(quoted, { name: '공종 작업 종류', startColumn: 7, endColumn: 17 });
  assert.equal(findTableNameToken('Table plain_name {')?.name, 'plain_name');
  assert.equal(findTableNameToken("  '컬럼' ::INT"), null);
  assert.equal(findTableNameToken('}'), null);
  assert.ok(isColumnInsideToken(quoted!, 7), '시작 경계 포함');
  assert.ok(isColumnInsideToken(quoted!, 17), '끝 경계 포함');
  assert.ok(!isColumnInsideToken(quoted!, 6));
  assert.ok(!isColumnInsideToken(quoted!, 19), '중괄호 위는 제외');
});

test('포커스 요청: 캔버스 노드 매칭 규칙으로 실제 노드를 찾고, 요청 ID는 단조 증가한다', () => {
  const request = buildTableFocusRequest(
    { tablePhysicalName: 'construction_master', tableLogicalName: '공종 마스터' },
    3,
    9,
  );
  assert.equal(
    request.tableKey,
    buildTableLockKey({
      physicalName: 'construction_master',
      logicalName: '공종 마스터',
      columns: [],
    }),
  );
  const node = {
    id: 'n1',
    type: 'table',
    position: { x: 0, y: 0 },
    data: { label: 'construction_master', logicalTableName: '공종 마스터', columns: [] },
  } as unknown as TableNode;
  const other = {
    ...node,
    id: 'n2',
    data: { ...node.data, label: 'other', logicalTableName: '다른' },
  };
  assert.equal(findPersistedTableNodeForFocus([other, node], request)?.id, 'n1');
  const a = nextTableFocusRequestId();
  assert.ok(nextTableFocusRequestId() > a);
});

test('포커스 요청은 만료 시각이 지나면 버려지고, 만료 시각이 없으면 유지된다', () => {
  const request = buildTableFocusRequest(
    { tablePhysicalName: 't', tableLogicalName: undefined },
    1,
    2,
  );
  assert.ok(request.expiresAt !== undefined);
  assert.equal(isTableFocusRequestExpired(request, request.expiresAt! - 1), false);
  assert.equal(isTableFocusRequestExpired(request, request.expiresAt! + 1), true);
  assert.ok(request.expiresAt! - Date.now() <= TABLE_FOCUS_REQUEST_TTL_MS);
  assert.equal(isTableFocusRequestExpired({}, Date.now() + 1e12), false, '코드 모드 요청은 그대로');
});

test('컬럼 이름 토큰: 따옴표·베어 이름 뒤의 도메인·타입·옵션은 이름이 아니다', () => {
  assert.deepEqual(findColumnNameToken("  '작업 종류' ::VARCHAR(50) [PK]"), {
    name: '작업 종류',
    startColumn: 3,
    endColumn: 10,
  });
  assert.deepEqual(findColumnNameToken('  설명 :내용_V500'), {
    name: '설명',
    startColumn: 3,
    endColumn: 5,
  });
  assert.equal(findColumnNameToken('}'), null);
  assert.equal(findColumnNameToken(''), null);
});

test('물리명 힌트 대상: 논리명과 물리명이 모두 있는 테이블·컬럼만, 테이블이 먼저', () => {
  const targets = blockPhysicalNameHintTargets({
    tableLogicalName: '공종',
    tablePhysicalName: 'construction',
    columns: [
      { id: 'a', logicalName: '이름', name: 'name', type: 'INT' },
      { id: 'b', name: 'only_physical', type: 'INT' },
      { id: 'c', logicalName: ' ', name: 'blank_logical', type: 'INT' },
      { id: 'd', logicalName: '코드', name: 'code', type: 'INT' },
    ],
  } as never);
  assert.deepEqual(
    targets.map((t) => [t.index, t.physicalName]),
    [
      [0, 'construction'],
      [1, 'name'],
      [4, 'code'],
    ],
  );
  assert.deepEqual(
    blockPhysicalNameHintTargets({ tablePhysicalName: 'x', columns: [] } as never),
    [],
    '논리명이 없는 테이블에는 힌트가 없다',
  );
});

test('마커 명세: 미등록 이름은 용어, 미등록 도메인은 도메인 등록 Quick Fix를 가진다', () => {
  const term = buildBlockMarkerSpecs({
    status: 'invalid',
    reasons: ['unknown-term'],
    diagnostics: [
      {
        messageKey: 'erd.dsl.error.unknownTerm',
        messageArgs: { name: '없는단어' },
        severity: 'error',
        line: 2,
        startColumn: 3,
        endColumn: 8,
      },
    ],
  });
  assert.deepEqual(term[0].quickFix, { kind: 'term', name: '없는단어' });
  const domain = buildBlockMarkerSpecs({
    status: 'invalid',
    reasons: ['syntax'],
    blocking: [
      {
        messageKey: 'erd.dsl.error.unknownDomain',
        messageArgs: { name: '없는도메인' },
        severity: 'error',
        line: 2,
        startColumn: 10,
        endColumn: 16,
      },
    ],
    diagnostics: [],
  });
  assert.deepEqual(domain[0].quickFix, { kind: 'domain', name: '없는도메인' });
  const link = buildBlockMarkerSpecs({
    status: 'unsupported',
    reasons: ['term-link-unsupported'],
    diagnostics: [
      {
        messageKey: 'erd.dsl.error.unknownTerm',
        messageArgs: { name: '등록됨' },
        severity: 'error',
        line: 2,
        startColumn: 3,
        endColumn: 6,
      },
    ],
  });
  assert.equal(link[0]?.quickFix, undefined, '이미 등록된 용어 연결 보류는 등록 대상이 아니다');
});

/** 용어 '상태'(status)는 단어 조합(state)과 다르고, 컬럼은 용어를 따른다. */
function inconsistentResolver(query: string): LogicalNameResolution {
  const composed: Record<string, string> = { 상태: 'state', '등록 일시': 'create_datetime' };
  const termPhysical: Record<string, string> = { 상태: 'status', '등록 일시': 'create_datetime' };
  const physicalName = composed[query];
  return {
    input: query,
    query,
    isRegisteredTerm: !!physicalName,
    isWordCompleteMatch: !!physicalName,
    physicalName: physicalName ?? '',
    domainId: null,
    term: termPhysical[query] ? { physicalName: termPhysical[query] } : undefined,
  } as unknown as LogicalNameResolution;
}

test('원인 분류: 컬럼이 용어를 따르는데 단어 조합과 다르면 사전 문제, 컬럼이 용어와 다르면 문서 문제', () => {
  const issues = buildDictionaryLens(
    [
      block('t1', [
        { id: 'a', logicalName: '상태', name: 'status', type: 'VARCHAR(10)' },
        { id: 'b', logicalName: '등록 일시', name: 'reg_dt', type: 'TIMESTAMP' },
      ]),
      block('t2', [{ id: 'c', logicalName: '상태', name: 'status', type: 'VARCHAR(10)' }]),
    ],
    { ...deps, resolveLogicalName: inconsistentResolver },
  );
  const byCol = new Map(issues.map((i) => [i.columnId, i]));
  assert.equal(byCol.get('a')?.cause, 'dictionary');
  assert.equal(byCol.get('a')?.termPhysicalName, 'status');
  assert.equal(byCol.get('a')?.expectedName, 'state');
  assert.equal(byCol.get('a')?.sameNameColumns, 2, '같은 용어를 쓰는 컬럼 수(영향 범위)');
  assert.equal(
    byCol.get('b')?.cause,
    'document',
    '컬럼이 용어(create_datetime)와 달라 문서에서 고칠 일',
  );
  assert.equal(
    dictionaryLensMessage(byCol.get('a')!).key,
    'erd.dictionaryLens.dictionaryInconsistent',
  );
  assert.deepEqual(dictionaryLensMessage(byCol.get('a')!).args, {
    logical: '상태',
    term: 'status',
    composed: 'state',
    count: '2',
  });
  assert.equal(dictionaryLensMessage(byCol.get('b')!).key, 'erd.dictionaryLens.nameMismatch');
  assert.equal(dictionaryLensSeverity('name-mismatch'), 'warning', '사전 문제도 경고로 표시한다');
});

test('건수 요약: 컬럼 수와 별도로 서로 다른 용어 수를 센다', () => {
  const issues = buildDictionaryLens(
    [
      block('t1', [{ id: 'a', logicalName: '상태', name: 'status', type: 'X' }]),
      block('t2', [{ id: 'c', logicalName: '상태', name: 'status', type: 'X' }]),
      block('t3', [{ id: 'd', logicalName: '등록 일시', name: 'reg_dt', type: 'X' }]),
    ],
    { ...deps, resolveLogicalName: inconsistentResolver },
  );
  assert.deepEqual(summarizeDictionaryLens(issues), { terms: 2, columns: 3 });
  assert.deepEqual(summarizeDictionaryLens([]), { terms: 0, columns: 0 });
});
