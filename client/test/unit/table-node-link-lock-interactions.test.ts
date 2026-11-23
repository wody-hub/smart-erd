import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { sourceHookHarness } from '../helpers/source-hook-harness.js';
import * as linkLock from '../../src/lib/dictionary-link-lock.js';
import {
  createDictionaryProjectionSource,
  projectTableData,
} from '../../src/lib/dictionary-projection.js';
import type { Domain, Term, Word } from '../../src/types/dictionary.js';
import type { Column, TableNodeData } from '../../src/types/erd.js';

const TERMS: Term[] = [
  {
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
  },
];
const DOMAINS: Domain[] = [
  {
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
  },
];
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
  terms: TERMS,
  domains: DOMAINS,
  words: WORDS,
  retiredTerms: [],
});

/** 저장 테이블: 명시 연결 컬럼(낡은 저장값) + 비연결 컬럼 */
const STORED: TableNodeData = {
  label: 'reg_tbl',
  logicalTableName: '등록 일시',
  tableTermId: 20,
  columns: [
    {
      id: 'c1',
      name: 'stale_name',
      type: 'INT',
      logicalName: '등록 일시',
      termId: 20,
      domainId: 11,
    },
    { id: 'c2', name: 'memo', type: 'TEXT', logicalName: '비고' },
  ] satisfies Column[],
};

/**
 * useTableNodeInteractions를 DOM 없이 실행하고 문서 쓰기 호출을 기록한다.
 *
 * @returns 훅 반환값과 쓰기 기록
 */
function renderInteractions() {
  const columnWrites: Array<{ colId: string; updates: Partial<Column> }> = [];
  const tableWrites: Array<Record<string, unknown>> = [];
  const renames: string[] = [];
  const crud = {
    updateColumn: (_nodeId: string, colId: string, updates: Partial<Column>) => {
      columnWrites.push({ colId, updates });
      return 'applied';
    },
    updateTableMeta: (_nodeId: string, updates: Record<string, unknown>) => {
      tableWrites.push(updates);
      return 'applied';
    },
    renameTable: (_nodeId: string, label: string) => {
      renames.push(label);
      return 'applied';
    },
  };
  const harness = sourceHookHarness('src/components/erd/useTableNodeInteractions.ts', {
    'use-diagram-erd-crud-actions': { useDiagramErdCrudActions: () => crud },
    'use-diagram-erd-edge-actions': { useDiagramErdEdgeActions: () => ({}) },
    'dictionary-link-lock': linkLock,
    erdDictionaryData: { revertDomainTypeIfNeeded: () => undefined },
  });
  const useTableNodeInteractions = harness.exports.useTableNodeInteractions as (
    options: Record<string, unknown>,
  ) => Record<string, (...args: unknown[]) => unknown>;
  const view = projectTableData(STORED, SOURCE);
  const hook = harness.render(() =>
    useTableNodeInteractions({
      nodeId: 't1',
      label: STORED.label,
      logicalTableName: STORED.logicalTableName,
      columns: STORED.columns,
      view,
      resolveLogicalName: SOURCE.resolveLogicalName,
      findDomainById: SOURCE.findDomainById,
      canNavigateToCode: false,
    }),
  );
  return { hook, columnWrites, tableWrites, renames };
}

test('C2: 연결 컬럼의 물리명·타입·도메인 직접 편집은 문서에 쓰지 않고 거절한다', () => {
  const { hook, columnWrites } = renderInteractions();
  assert.equal(hook.applyColumnUpdates('c1', { name: 'typed' }), 'rejected');
  assert.equal(hook.applyColumnUpdates('c1', { type: 'VARCHAR(1)' }), 'rejected');
  assert.equal(hook.handleDomainChange('c1', null), 'rejected');
  assert.equal(hook.handleLogicalNameChange('c1', '다른 이름'), 'rejected');
  assert.deepEqual(columnWrites, []);
  // 비연결 컬럼·잠기지 않은 필드는 그대로 쓴다
  assert.equal(hook.applyColumnUpdates('c2', { name: 'note' }), 'applied');
  assert.equal(hook.applyColumnUpdates('c1', { pk: true }), 'applied');
  assert.equal(columnWrites.length, 2);
});

test('C2: 연결 해제는 보이는 값(용어 값)을 고정하는 쓰기 1회다', () => {
  const { hook, columnWrites } = renderInteractions();
  assert.equal(hook.handleUnlinkColumn('c1'), 'applied');
  assert.deepEqual(columnWrites, [
    {
      colId: 'c1',
      updates: {
        termId: undefined,
        termUnlinked: true,
        name: 'reg_dt',
        logicalName: '등록 일시',
        type: 'TIMESTAMP',
        domainId: 11,
      },
    },
  ]);
  assert.equal(hook.handleUnlinkColumn('c2'), 'rejected', '비연결 컬럼은 해제할 것이 없다');
  assert.equal(columnWrites.length, 1);
});

test('C2: 용어를 명시 선택하면 연결 해제 표식을 지운다', () => {
  const { hook, columnWrites } = renderInteractions();
  hook.handleSelectTerm('c2', {
    logicalName: '등록 일시',
    name: 'reg_dt',
    termId: 20,
    domainId: 11,
    type: 'TIMESTAMP',
  });
  assert.equal(columnWrites.length, 1);
  assert.equal(columnWrites[0].updates.termId, 20);
  assert.ok('termUnlinked' in columnWrites[0].updates);
  assert.equal(columnWrites[0].updates.termUnlinked, undefined);
});

test('C2: 연결 테이블의 이름·논리명 편집은 거절, 연결 해제는 보이는 값을 고정한다', () => {
  const { hook, tableWrites, renames } = renderInteractions();
  hook.handleRename('typed_tbl');
  assert.deepEqual(renames, []);
  assert.equal(hook.handleTableLogicalNameChange('다른 테이블'), 'rejected');
  assert.equal(hook.handleUnlinkTable(), 'applied');
  assert.deepEqual(tableWrites, [
    {
      tableTermId: undefined,
      tableTermUnlinked: true,
      label: 'reg_dt',
      logicalTableName: '등록 일시',
    },
  ]);
});
