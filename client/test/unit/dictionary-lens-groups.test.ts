import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import type { DictionaryLensIssue } from '../../src/lib/dictionary-lens.js';
import {
  countDictionaryLensCategories,
  csvCell,
  dictionaryLensCategory,
  dictionaryLensGroupsToCsv,
  filterDictionaryLensGroups,
  groupDictionaryLens,
} from '../../src/lib/dictionary-lens-groups.js';

/** 테스트용 불일치. */
function issue(over: Partial<DictionaryLensIssue>): DictionaryLensIssue {
  return {
    tableId: 't1',
    columnIndex: 0,
    columnId: 'c',
    status: 'name-mismatch',
    logicalName: '상태',
    name: 'status',
    expectedName: 'state',
    cause: 'dictionary',
    termPhysicalName: 'status',
    sameNameColumns: 1,
    tablePhysicalName: 'tbl_a',
    tableLogicalName: '테이블 A',
    ...over,
  };
}

test('분류: 사전 정리 / 문서 불일치 / 타입 / 미등록', () => {
  assert.equal(dictionaryLensCategory(issue({})), 'dictionary');
  assert.equal(dictionaryLensCategory(issue({ cause: 'document' })), 'document');
  assert.equal(dictionaryLensCategory(issue({ status: 'type-mismatch' })), 'type');
  assert.equal(dictionaryLensCategory(issue({ status: 'unregistered' })), 'unregistered');
});

test('그룹화: 같은 용어·분류·값은 한 행으로 묶고 영향 컬럼이 많은 순으로 정렬한다', () => {
  const groups = groupDictionaryLens([
    issue({ columnId: 'a', tableId: 't1' }),
    issue({
      columnId: 'b',
      tableId: 't2',
      tableLogicalName: '테이블 B',
      tablePhysicalName: 'tbl_b',
    }),
    issue({
      columnId: 'c',
      tableId: 't3',
      logicalName: '등록 일시',
      name: 'create_date',
      expectedName: 'create_datetime',
      termPhysicalName: 'create_date',
    }),
    issue({ columnId: 'd', tableId: 't1', columnIndex: 3 }),
  ]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].logicalName, '상태');
  assert.equal(groups[0].columns, 3, '같은 용어의 컬럼 3개');
  assert.deepEqual(groups[0].tables, ['테이블 A', '테이블 B'], '테이블은 중복 없이 등장 순서');
  assert.equal(groups[0].current, 'status');
  assert.equal(groups[0].expected, 'state');
  assert.equal(groups[1].logicalName, '등록 일시');
  assert.deepEqual(
    groups[0].issues.map((i) => i.columnId),
    ['a', 'b', 'd'],
    '발생 위치는 문서 순서',
  );
});

test('같은 용어라도 분류나 값이 다르면 다른 행이다(사전 문제와 문서 문제를 섞지 않는다)', () => {
  const groups = groupDictionaryLens([
    issue({ columnId: 'a' }),
    issue({ columnId: 'b', cause: 'document', name: 'stat', termPhysicalName: undefined }),
  ]);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g) => g.category).sort(), ['dictionary', 'document']);
});

test('같은 영향이면 논리명 가나다 순이다', () => {
  const groups = groupDictionaryLens([
    issue({ columnId: 'x', logicalName: '하', name: 'h', expectedName: 'hh' }),
    issue({ columnId: 'y', logicalName: '가', name: 'g', expectedName: 'gg' }),
  ]);
  assert.deepEqual(
    groups.map((g) => g.logicalName),
    ['가', '하'],
  );
});

test('필터: 분류와 검색어(논리명·값·용어 물리명·테이블, 대소문자 무시)', () => {
  const groups = groupDictionaryLens([
    issue({ columnId: 'a' }),
    issue({
      columnId: 'b',
      logicalName: '코드',
      status: 'unregistered',
      name: 'code',
      expectedName: undefined,
      cause: 'document',
      tableLogicalName: '공종',
    }),
  ]);
  assert.equal(filterDictionaryLensGroups(groups, 'all', '').length, 2);
  assert.deepEqual(
    filterDictionaryLensGroups(groups, 'unregistered', '').map((g) => g.logicalName),
    ['코드'],
  );
  assert.equal(filterDictionaryLensGroups(groups, 'all', 'STATE').length, 1, '기대 값 검색');
  assert.equal(filterDictionaryLensGroups(groups, 'all', '공종').length, 1, '테이블 검색');
  assert.equal(
    filterDictionaryLensGroups(groups, 'dictionary', '공종').length,
    0,
    '필터와 검색은 AND',
  );
  assert.deepEqual(countDictionaryLensCategories(groups), {
    all: 2,
    dictionary: 1,
    document: 0,
    type: 0,
    unregistered: 1,
  });
});

test('CSV: BOM, CRLF, 쉼표·따옴표 이스케이프, 수식 시작 문자 무력화', () => {
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('=SUM(A1)'), "'=SUM(A1)", '스프레드시트 수식 주입 방지');
  assert.equal(csvCell(3), '3');
  assert.equal(csvCell('\t=1+1'), "'\t=1+1", '앞의 탭 뒤 수식도 막는다');
  assert.equal(csvCell('\r=1+1'), '"\'\r=1+1"', '앞의 CR 뒤 수식도 막고 따옴표로 감싼다');
  const csv = dictionaryLensGroupsToCsv(
    groupDictionaryLens([
      issue({ columnId: 'a' }),
      issue({ columnId: 'b', tableId: 't2', tableLogicalName: '테이블 B' }),
    ]),
    ['논리명', '분류', '현재', '사전', '용어', '컬럼', '테이블'],
    (category) => `분류:${category}`,
  );
  assert.ok(csv.startsWith('﻿논리명,분류,현재,사전,용어,컬럼,테이블\r\n'));
  assert.equal(
    csv.split('\r\n')[1],
    '상태,분류:dictionary,status,state,status,2,테이블 A | 테이블 B',
  );
  assert.ok(csv.endsWith('\r\n'));
});

test('테이블 수는 이름이 아니라 테이블 ID 기준이다(이름이 같은 다른 테이블도 따로 센다)', () => {
  const [group] = groupDictionaryLens([
    issue({ columnId: 'a', tableId: 't1', tableLogicalName: '같은 이름' }),
    issue({ columnId: 'b', tableId: 't2', tableLogicalName: '같은 이름' }),
    issue({ columnId: 'c', tableId: 't2', tableLogicalName: '같은 이름', columnIndex: 2 }),
  ]);
  assert.equal(group.tables.length, 2, '서로 다른 테이블 2개');
  assert.equal(group.columns, 3);
});
