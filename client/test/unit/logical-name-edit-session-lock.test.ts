/**
 * [R2] 논리명 입력은 조합(IME)·편집 확정 후에만 잠근다.
 * `회원 번호`를 입력하다 `회원`(등록 용어)에서 쉬어 중간값이 반영되면 읽기 시 자동 연결이 생긴다.
 * 그래도 같은 편집 세션의 다음 입력은 편집 시작 시점의 잠금 기준으로 판정해 끝까지 입력할 수 있어야 한다.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { sourceHookHarness } from '../helpers/source-hook-harness.js';
import * as linkLock from '../../src/lib/dictionary-link-lock.js';
import * as erdDictionaryWriter from '../../src/collaboration/plugins/erd/erd-dictionary-writer.js';
import {
  createDictionaryProjectionSource,
  projectTableData,
} from '../../src/lib/dictionary-projection.js';
import type { Term, Word } from '../../src/types/dictionary.js';
import type { Column, TableNodeData } from '../../src/types/erd.js';

/** 테스트 용어. @param id ID @param logicalName 논리명 @param physicalName 물리명 @returns 용어 */
function term(id: number, logicalName: string, physicalName: string): Term {
  return {
    id,
    logicalName,
    physicalName,
    domainId: null,
    description: null,
    teamId: 1,
    dictionarySetId: 7,
    domainLogicalName: null,
    createdAt: '',
    updatedAt: '',
  };
}
const WORDS: Word[] = [
  ['회원', 'mbr'],
  ['번호', 'no'],
].map(([logicalName, physicalName], index) => ({
  id: index + 1,
  logicalName,
  physicalName,
  description: null,
  teamId: 1,
  dictionarySetId: 7,
  createdAt: '',
  updatedAt: '',
}));
const SOURCE = createDictionaryProjectionSource({
  terms: [term(30, '회원', 'mbr'), term(21, '회원 번호', 'mbr_no')],
  domains: [],
  words: WORDS,
  retiredTerms: [],
});

/** 중간값 `회원`이 이미 반영돼 읽기 시 자동 연결(inferred)이 된 상태 */
const AFTER_PREFIX: TableNodeData = {
  label: 'orders',
  logicalTableName: '회원',
  columns: [{ id: 'c', name: 'mbr', type: 'VARCHAR(255)', logicalName: '회원' }] satisfies Column[],
};

test('R2 작성기: 편집 시작 시 잠기지 않았던 세션은 중간값의 자동 연결로 막히지 않는다', () => {
  const view = projectTableData(AFTER_PREFIX, SOURCE);
  assert.equal(view.columns[0].link, 'inferred');
  const updates = { logicalName: '회원 번호' };
  assert.equal(
    erdDictionaryWriter.writeLogicalNameEdit(undefined, view.columns[0], updates, true).status,
    'reject',
    '세션 기준이 없으면(편집 시작부터 연결) 잠금',
  );
  assert.equal(
    erdDictionaryWriter.writeLogicalNameEdit({ link: 'none' }, view.columns[0], updates, true)
      .status,
    'write',
  );
  assert.equal(
    erdDictionaryWriter.writeLogicalNameEdit({ link: 'explicit' }, view.columns[0], updates, true)
      .status,
    'reject',
    '잠긴 상태에서 시작한 세션 기준은 받지 않는다',
  );
  assert.equal(
    erdDictionaryWriter.writeTableLogicalNameEdit(
      { tableLink: 'none' },
      view,
      { logicalTableName: '회원 번호' },
      true,
    ).status,
    'write',
  );
  assert.equal(
    erdDictionaryWriter.writeTableLogicalNameEdit(
      undefined,
      view,
      { logicalTableName: '회원 번호' },
      true,
    ).status,
    'reject',
  );
});

test('R2 훅: 같은 편집 세션의 다음 입력은 문서에 쓰인다 (컬럼·테이블)', () => {
  const columnWrites: Partial<Column>[] = [];
  const tableWrites: Record<string, unknown>[] = [];
  const crud = {
    updateColumn: (_nodeId: string, _colId: string, updates: Partial<Column>) => {
      columnWrites.push(updates);
      return 'applied';
    },
    updateTableMeta: (_nodeId: string, updates: Record<string, unknown>) => {
      tableWrites.push(updates);
      return 'applied';
    },
  };
  const harness = sourceHookHarness('src/components/erd/useTableNodeInteractions.ts', {
    'use-diagram-erd-crud-actions': { useDiagramErdCrudActions: () => crud },
    'use-diagram-erd-edge-actions': { useDiagramErdEdgeActions: () => ({}) },
    'dictionary-link-lock': linkLock,
    'erd-dictionary-writer': erdDictionaryWriter,
    erdDictionaryData: { revertDomainTypeIfNeeded: () => undefined },
  });
  const useTableNodeInteractions = harness.exports.useTableNodeInteractions as (
    options: Record<string, unknown>,
  ) => Record<string, (...args: unknown[]) => unknown>;
  const hook = harness.render(() =>
    useTableNodeInteractions({
      nodeId: 't',
      label: AFTER_PREFIX.label,
      logicalTableName: AFTER_PREFIX.logicalTableName,
      columns: AFTER_PREFIX.columns,
      view: projectTableData(AFTER_PREFIX, SOURCE),
      dictionaryVerified: true,
      resolveLogicalName: SOURCE.resolveLogicalName,
      findDomainById: SOURCE.findDomainById,
      canNavigateToCode: false,
    }),
  );
  assert.equal(hook.handleLogicalNameChange('c', '회원 번호'), 'rejected', '세션 밖 입력은 잠금');
  assert.equal(hook.handleLogicalNameChange('c', '회원 번호', { link: 'none' }), 'applied');
  assert.equal(columnWrites.at(-1)?.logicalName, '회원 번호');
  assert.equal(hook.handleTableLogicalNameChange('회원 번호', { tableLink: 'none' }), 'applied');
  assert.equal(tableWrites.at(-1)?.logicalTableName, '회원 번호');
});

test('R2 화면: 편집 중에는 잠금으로 입력기를 바꾸지 않고, 편집 세션 기준을 쓰기에 넘긴다', () => {
  const row = readFileSync('src/components/erd/EditableColumnRow.tsx', 'utf8');
  assert.match(row, /canEdit && \(!lock\.logicalName \|\| logicalEditBasis\)/);
  assert.match(row, /onLogicalNameChange\(col\.id, newValue, logicalEditBasis \?\? undefined\)/);
  const header = readFileSync('src/components/erd/TableNodeHeader.tsx', 'utf8');
  assert.match(header, /isEditing && \(!linkLocked \|\| logicalEditStartedUnlocked\)/);
});
