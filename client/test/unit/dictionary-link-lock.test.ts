import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { getColumnFieldLock, getTableFieldLock } from '../../src/lib/dictionary-link-lock.js';
import {
  buildColumnUnlinkUpdates,
  buildTableUnlinkUpdates,
  isLockedColumnUpdate,
} from '../../src/collaboration/plugins/erd/erd-dictionary-writer.js';
import {
  createDictionaryProjectionSource,
  projectColumn,
  projectTableData,
  projectTableDataPending,
} from '../../src/lib/dictionary-projection.js';
import type { Term, Domain, Word } from '../../src/types/dictionary.js';
import type { Column } from '../../src/types/erd.js';

const TERM: Term = {
  id: 20,
  logicalName: '등록 일시',
  physicalName: 'reg_dt',
  domainId: 11,
  description: null,
  teamId: 1,
  dictionarySetId: 7,
  domainLogicalName: null,
  createdAt: '',
  updatedAt: '',
};
const DOMAIN: Domain = {
  id: 11,
  logicalName: '일시',
  domainGroup: null,
  domainClassification: null,
  dataType: null,
  dataLength: null,
  dataScale: null,
  physicalType: 'TIMESTAMP',
  description: null,
  teamId: 1,
  dictionarySetId: 7,
  createdAt: '',
  updatedAt: '',
};
const WORDS: Word[] = [
  {
    id: 1,
    logicalName: '등록',
    physicalName: 'reg',
    description: null,
    teamId: 1,
    dictionarySetId: 7,
    createdAt: '',
    updatedAt: '',
  },
  {
    id: 2,
    logicalName: '일시',
    physicalName: 'dt',
    description: null,
    teamId: 1,
    dictionarySetId: 7,
    createdAt: '',
    updatedAt: '',
  },
];
const SOURCE = createDictionaryProjectionSource({
  terms: [TERM],
  domains: [DOMAIN],
  words: WORDS,
  retiredTerms: [],
});

/**
 * 저장 컬럼을 투영한다.
 *
 * @param column 저장 컬럼
 * @returns 투영 컬럼
 */
function view(column: Column) {
  return projectColumn(column, SOURCE);
}

test('C2: 명시 연결 컬럼은 물리명·논리명·type·도메인 모두 잠기고 연결 해제를 제공한다', () => {
  const lock = getColumnFieldLock(
    view({ id: 'c', name: 'old', type: 'INT', logicalName: '등록 일시', termId: 20 }),
  );
  assert.deepEqual(lock, {
    name: true,
    logicalName: true,
    type: true,
    domain: true,
    canUnlink: true,
  });
});

test('C2: 읽기 시 자동 연결(inferred) 컬럼도 사전 소유값이므로 잠긴다', () => {
  const column = view({ id: 'c', name: 'x', type: 'DATE', logicalName: '등록 일시' });
  assert.equal(column.link, 'inferred');
  assert.equal(getColumnFieldLock(column).name, true);
  assert.equal(getColumnFieldLock(column).canUnlink, true);
});

test('C2: 도메인만 지정한 비연결 컬럼은 type만 잠긴다 (도메인 선택은 사용자 몫)', () => {
  const lock = getColumnFieldLock(view({ id: 'c', name: 'amt', type: 'INT', domainId: 11 }));
  assert.deepEqual(lock, {
    name: false,
    logicalName: false,
    type: true,
    domain: false,
    canUnlink: false,
  });
});

test('C2: 비연결·도메인 없음 컬럼은 잠기지 않는다', () => {
  const lock = getColumnFieldLock(
    view({ id: 'c', name: 'memo', type: 'TEXT', logicalName: '비고' }),
  );
  assert.deepEqual(lock, {
    name: false,
    logicalName: false,
    type: false,
    domain: false,
    canUnlink: false,
  });
});

test('C2: 연결 해제는 보이는 값을 사용자 값으로 고정하고 termId를 지우며 해제 표식을 남긴다 (쓰기 1회)', () => {
  const linked = view({
    id: 'c',
    name: 'stale',
    type: 'INT',
    logicalName: '등록 일시',
    termId: 20,
  });
  const updates = buildColumnUnlinkUpdates(linked, SOURCE.findDomainById);
  assert.deepEqual(updates, {
    termId: undefined,
    termUnlinked: true,
    name: 'reg_dt',
    logicalName: '등록 일시',
    type: 'TIMESTAMP',
    domainId: 11,
  });
  // 해제 후 투영: 같은 값을 보이며 자동 연결로 되살아나지 않는다
  const stored: Column = {
    id: 'c',
    name: 'stale',
    type: 'INT',
    logicalName: '등록 일시',
    termId: 20,
  };
  const after = view({ ...stored, ...updates });
  assert.equal(after.link, 'none');
  assert.equal(after.name, 'reg_dt');
  assert.equal(after.type, 'TIMESTAMP');
  assert.equal(getColumnFieldLock(after).name, false);
});

test('C2: 잠긴 필드를 바꾸는 갱신은 거절 대상, 연결 조작(termId·해제 표식)과 PK 등은 허용', () => {
  const linked = view({
    id: 'c',
    name: 'reg_dt',
    type: 'TIMESTAMP',
    logicalName: '등록 일시',
    termId: 20,
  });
  assert.equal(isLockedColumnUpdate(linked, { name: 'hand_typed' }), true);
  assert.equal(isLockedColumnUpdate(linked, { type: 'VARCHAR(1)' }), true);
  assert.equal(isLockedColumnUpdate(linked, { domainId: 12 }), true);
  assert.equal(isLockedColumnUpdate(linked, { logicalName: '다른 이름', termId: undefined }), true);
  assert.equal(
    isLockedColumnUpdate(linked, { logicalName: '회원 번호', name: 'mbr_no', termId: 21 }),
    false,
  );
  assert.equal(
    isLockedColumnUpdate(linked, buildColumnUnlinkUpdates(linked, SOURCE.findDomainById)),
    false,
  );
  assert.equal(isLockedColumnUpdate(linked, { pk: true, nullable: false }), false);
  const domainOnly = view({ id: 'c', name: 'amt', type: 'INT', domainId: 11 });
  assert.equal(isLockedColumnUpdate(domainOnly, { type: 'BIGINT' }), true);
  assert.equal(isLockedColumnUpdate(domainOnly, { domainId: undefined }), false);
  assert.equal(isLockedColumnUpdate(domainOnly, { name: 'amount' }), false);
  // 논리명 입력 흐름은 도메인을 지우며 타입을 되돌린다 (기존 동작 유지)
  assert.equal(
    isLockedColumnUpdate(domainOnly, {
      logicalName: '금액',
      termId: undefined,
      domainId: undefined,
      type: 'VARCHAR(255)',
    }),
    false,
  );
  assert.equal(isLockedColumnUpdate(domainOnly, { domainId: 12, type: 'BIGINT' }), false);
  assert.equal(isLockedColumnUpdate(linked, { domainId: undefined, type: 'TEXT' }), true);
});

test('C2: 연결 테이블은 물리명·논리명이 잠기고 해제는 보이는 값을 고정한다', () => {
  const table = projectTableData(
    { label: 'old', logicalTableName: '등록 일시', tableTermId: 20, columns: [] },
    SOURCE,
  );
  assert.deepEqual(getTableFieldLock(table), {
    label: true,
    logicalTableName: true,
    canUnlink: true,
  });
  assert.deepEqual(buildTableUnlinkUpdates(table), {
    tableTermId: undefined,
    tableTermUnlinked: true,
    label: 'reg_dt',
    logicalTableName: '등록 일시',
  });
  const free = projectTableData({ label: 't', logicalTableName: '비고', columns: [] }, SOURCE);
  assert.deepEqual(getTableFieldLock(free), {
    label: false,
    logicalTableName: false,
    canUnlink: false,
  });
});

test('B: 첫 스냅샷 전에는 저장된 명시 termId만으로 잠그고 연결 해제는 막는다', () => {
  const pending = projectTableDataPending({
    label: 't',
    tableTermId: 30,
    columns: [
      { id: 'c1', name: 'reg_dt', type: 'DATE', logicalName: '등록 일시', termId: 20 },
      {
        id: 'c2',
        name: 'x',
        type: 'DATE',
        logicalName: '등록 일시',
        termId: 20,
        termUnlinked: true,
      },
      { id: 'c3', name: 'amt', type: 'INT', domainId: 11 },
      { id: 'c4', name: 'memo', type: 'TEXT' },
    ],
  });
  const [linked, unlinked, domainOnly, free] = pending.columns.map((column) =>
    getColumnFieldLock(column, false),
  );
  assert.deepEqual(linked, {
    name: true,
    logicalName: true,
    type: true,
    domain: true,
    canUnlink: false,
  });
  assert.equal(unlinked.name, false);
  assert.equal(domainOnly.type, true);
  assert.deepEqual(free, {
    name: false,
    logicalName: false,
    type: false,
    domain: false,
    canUnlink: false,
  });
  assert.deepEqual(getTableFieldLock(pending, false), {
    label: true,
    logicalTableName: true,
    canUnlink: false,
  });
  assert.equal(pending.columns[0].name, 'reg_dt', '캐시가 없으면 저장값을 그대로 보인다');
});
