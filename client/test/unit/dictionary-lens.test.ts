import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  buildDictionaryLens,
  dictionaryLensMessage,
  dictionaryLensSeverity,
  type DictionaryLensDeps,
} from '../../src/lib/dictionary-lens.js';
import type { TableBlock } from '../../src/lib/dsl-block-contracts.js';
import type { LogicalNameResolution } from '../../src/lib/logical-name-resolution.js';
import { findTableNameToken, isColumnInsideToken } from '../../src/lib/dsl-table-name-token.js';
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
