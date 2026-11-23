import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { getColumnFieldLock, getTableFieldLock } from '../../src/lib/dictionary-link-lock.js';
import { isLockedColumnUpdate } from '../../src/collaboration/plugins/erd/erd-dictionary-writer.js';
import {
  createDictionaryProjectionSource,
  projectColumn,
  projectTableData,
  projectTableDataPending,
} from '../../src/lib/dictionary-projection.js';
import { sourceHookHarness } from '../helpers/source-hook-harness.js';
import * as linkLock from '../../src/lib/dictionary-link-lock.js';
import * as erdDictionaryWriter from '../../src/collaboration/plugins/erd/erd-dictionary-writer.js';
import type { Term, Domain, Word } from '../../src/types/dictionary.js';
import type { Column, TableNodeData } from '../../src/types/erd.js';

const TERM_20: Term = {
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
const DOMAIN_11: Domain = {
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
/**
 * 테스트 단어를 만든다 (엄격 단어 조합: 모든 단어가 등록돼야 용어로 해석된다).
 *
 * @param id           단어 ID
 * @param logicalName  논리명
 * @param physicalName 물리명
 * @returns 단어
 */
function word(id: number, logicalName: string, physicalName: string): Word {
  return {
    id,
    logicalName,
    physicalName,
    description: null,
    teamId: 1,
    dictionarySetId: 7,
    createdAt: '',
    updatedAt: '',
  };
}
/** 이전 세션 캐시 v1: 용어 88이 아직 없다 (서버에는 있다). */
const STALE_SOURCE = createDictionaryProjectionSource({
  terms: [TERM_20],
  domains: [DOMAIN_11],
  words: [word(1, '등록', 'reg'), word(2, '일시', 'dt')],
  retiredTerms: [],
});
/** 문서에 저장된 유효 참조 88 (최신 사전에만 있음). */
const LINKED_88: Column = {
  id: 'c88',
  name: 'cust_no',
  type: 'BIGINT',
  logicalName: '고객 번호',
  termId: 88,
};

test('P1-1: 확인되지 않은 사전에서 못 찾은 명시 참조는 unverified로 잠기고 해제·재연결도 막힌다', () => {
  const view = projectColumn(LINKED_88, STALE_SOURCE, { verified: false });
  assert.equal(view.link, 'unverified');
  assert.equal(view.termId, 88, '저장 참조는 그대로 보인다');
  assert.equal(view.name, 'cust_no');
  const lock = getColumnFieldLock(view, false);
  assert.deepEqual(lock, { name: true, logicalName: true, type: true, domain: true, canUnlink: false });
  assert.equal(isLockedColumnUpdate(view, { logicalName: '고객 번호2', termId: undefined }), true);
  assert.equal(isLockedColumnUpdate(view, { termId: 20 }), true, '미확인 사전으로는 참조를 바꾸지 않는다');
  assert.equal(isLockedColumnUpdate(view, { termUnlinked: true }), true);
  assert.equal(isLockedColumnUpdate(view, { pk: true }), false, '사전과 무관한 필드는 바꿀 수 있다');
});

test('P1-1: 확인된 사전에서 못 찾은 명시 참조는 참조 없음이며 논리명 추론을 허용한다 (2026-11-23 계약)', () => {
  const view = projectColumn(LINKED_88, STALE_SOURCE, { verified: true });
  assert.equal(view.link, 'none');
  assert.equal(view.termId, undefined);
  const inferred = projectColumn({ ...LINKED_88, logicalName: '등록 일시' }, STALE_SOURCE, {
    verified: true,
  });
  assert.equal(inferred.link, 'inferred');
  assert.equal(inferred.termId, 20);
});

test('P1-1: 캐시에서 찾은 연결도 사전이 확인되기 전에는 해제·고정을 제공하지 않는다', () => {
  const view = projectColumn({ ...LINKED_88, termId: 20 }, STALE_SOURCE, { verified: false });
  assert.equal(view.link, 'explicit');
  assert.equal(getColumnFieldLock(view, false).canUnlink, false);
  assert.equal(getColumnFieldLock(view, true).canUnlink, true);
});

test('P1-1: 첫 스냅샷 전(pending)의 명시 참조는 unverified이고 테이블도 같은 규칙이다', () => {
  const data: TableNodeData = {
    label: 'customer',
    logicalTableName: '고객',
    tableTermId: 77,
    columns: [LINKED_88, { id: 'c2', name: 'memo', type: 'TEXT' }],
  };
  const pending = projectTableDataPending(data);
  assert.equal(pending.tableLink, 'unverified');
  assert.equal(pending.columns[0].link, 'unverified');
  assert.equal(pending.columns[1].link, 'none');
  assert.deepEqual(getTableFieldLock(pending, false), {
    label: true,
    logicalTableName: true,
    canUnlink: false,
  });
  const stale = projectTableData(data, STALE_SOURCE, { verified: false });
  assert.equal(stale.tableLink, 'unverified');
  assert.equal(getTableFieldLock(stale, false).canUnlink, false);
  const verified = projectTableData(data, STALE_SOURCE, { verified: true });
  assert.equal(verified.tableLink, 'none');
});

/**
 * 실제 캔버스 상호작용 훅으로 오래된 캐시에서 기존 ID가 보존되는지 검사한다 (Astra 공백 2).
 *
 * @param verified 사전 확인 여부
 * @returns 적용된 갱신 기록과 핸들러
 */
function interactionHarness(verified: boolean) {
  const applied: Array<{ colId: string; updates: Partial<Column> }> = [];
  const tableUpdates: Array<Record<string, unknown>> = [];
  const h = sourceHookHarness('src/components/erd/useTableNodeInteractions.ts', {
    core: {
      useSensor: () => ({}),
      useSensors: () => [],
      PointerSensor: class {},
      KeyboardSensor: class {},
    },
    sortable: { sortableKeyboardCoordinates: () => ({}) },
    'use-diagram-erd-crud-actions': {
      useDiagramErdCrudActions: () => ({
        updateColumn: (_nodeId: string, colId: string, updates: Partial<Column>) => {
          applied.push({ colId, updates });
          return 'applied';
        },
        updateTableMeta: (_nodeId: string, updates: Record<string, unknown>) => {
          tableUpdates.push(updates);
          return 'applied';
        },
        renameTable: (_nodeId: string, label: string) => {
          tableUpdates.push({ label });
          return 'applied';
        },
      }),
    },
    'use-diagram-erd-edge-actions': { useDiagramErdEdgeActions: () => ({}) },
    'dictionary-link-lock': linkLock,
    'erd-dictionary-writer': erdDictionaryWriter,
    // 실제 모듈은 API·i18n까지 끌어온다. 이 테스트의 컬럼은 도메인이 없어 되돌릴 타입이 없다.
    erdDictionaryData: { revertDomainTypeIfNeeded: () => undefined },
  });
  const hook = h.exports.useTableNodeInteractions as (options: unknown) => {
    handleLogicalNameChange: (colId: string, value: string) => string | undefined;
    handleSelectTerm: (colId: string, result: unknown) => string | undefined;
    handleUnlinkColumn: (colId: string) => string;
    handleRename: (value: string) => string | undefined;
    handleTableLogicalNameChange: (value: string) => string | undefined;
  };
  const data: TableNodeData = {
    label: 'customer',
    logicalTableName: '고객',
    tableTermId: 77,
    columns: [LINKED_88],
  };
  const view = projectTableData(data, STALE_SOURCE, { verified });
  const result = h.render(() =>
    hook({
      nodeId: 'n1',
      label: data.label,
      logicalTableName: data.logicalTableName,
      columns: data.columns,
      view,
      dictionaryVerified: verified,
      resolveLogicalName: STALE_SOURCE.resolveLogicalName,
      findDomainById: () => undefined,
      canNavigateToCode: false,
    }),
  );
  return { applied, tableUpdates, result };
}

test('Astra 공백 2: 오래된 캐시에서 캔버스 논리명·용어 선택·해제·테이블 이름 변경은 기존 ID를 지우지 않는다', () => {
  const { applied, tableUpdates, result } = interactionHarness(false);
  assert.equal(result.handleLogicalNameChange('c88', '고객 번호2'), 'rejected');
  assert.equal(result.handleSelectTerm('c88', { logicalName: '등록 일시', name: 'reg_dt', termId: 20 }), 'rejected');
  assert.equal(result.handleUnlinkColumn('c88'), 'rejected');
  assert.equal(result.handleRename('customer2'), undefined);
  assert.equal(result.handleTableLogicalNameChange('고객2'), 'rejected');
  assert.deepEqual(applied, [], '컬럼 쓰기 0건');
  assert.deepEqual(tableUpdates, [], '테이블 쓰기 0건');
});

test('Astra 공백 2: 확인된 사전에서 못 찾은 참조는 일반 논리명 입력으로 정리된다', () => {
  const { applied, result } = interactionHarness(true);
  assert.equal(result.handleLogicalNameChange('c88', '고객 번호2'), 'applied');
  assert.equal(applied.length, 1);
  assert.equal(applied[0].updates.termId, undefined);
});

test('통합 모드 블록 편집은 사전이 쓰기용으로 확인된 뒤에만 열린다 (P1-4 오래된 빈 캐시)', async () => {
  const { readFileSync } = await import('node:fs');
  const panel = readFileSync('src/components/erd/DslEditableProjectionPanel.tsx', 'utf8');
  assert.match(panel, /const ready =\s*commandReady && runtime\.ready && projection\.status === 'ready' && isDictionaryComplete;/);
});

test('C (Sol ③): 미확인 사전에서는 캐시 유무와 무관하게 저장 domainId를 지우거나 바꿀 수 없고, 이름·논리명은 편집할 수 있다', () => {
  for (const domainId of [11, 91]) {
    const stored: Column = { id: 'd1', name: 'amt', type: 'DECIMAL', logicalName: '금액', domainId };
    const view = projectColumn(stored, STALE_SOURCE, { verified: false });
    assert.equal(view.link, 'none');
    assert.equal(view.domainId, domainId, `캐시에 ${domainId === 11 ? '있는' : '없는'} 도메인도 저장값 유지`);
    const lock = getColumnFieldLock(view, false);
    assert.deepEqual([lock.name, lock.logicalName, lock.domain, lock.type], [false, false, true, true]);
    assert.equal(isLockedColumnUpdate(view, { domainId: undefined }, false), true);
    assert.equal(isLockedColumnUpdate(view, { domainId: 12 }, false), true);
    assert.equal(isLockedColumnUpdate(view, { logicalName: '금액2', name: 'amt2' }, false), false);
    assert.equal(isLockedColumnUpdate(view, { logicalName: '금액2', domainId: undefined }, true), false, '확인되면 기존 규칙');
  }
});

test('C: 미확인 사전에서 캐시에 있는 도메인 컬럼의 논리명을 바꿔도 핸들러는 domainId·type을 보내지 않는다', () => {
  const applied: Array<{ colId: string; updates: Partial<Column> }> = [];
  const h = sourceHookHarness('src/components/erd/useTableNodeInteractions.ts', {
    core: { useSensor: () => ({}), useSensors: () => [], PointerSensor: class {}, KeyboardSensor: class {} },
    sortable: { sortableKeyboardCoordinates: () => ({}) },
    'use-diagram-erd-crud-actions': {
      useDiagramErdCrudActions: () => ({
        updateColumn: (_n: string, colId: string, updates: Partial<Column>) => {
          applied.push({ colId, updates });
          return 'applied';
        },
      }),
    },
    'use-diagram-erd-edge-actions': { useDiagramErdEdgeActions: () => ({}) },
    'dictionary-link-lock': linkLock,
    'erd-dictionary-writer': erdDictionaryWriter,
    erdDictionaryData: { revertDomainTypeIfNeeded: () => 'VARCHAR(255)' },
  });
  const hook = h.exports.useTableNodeInteractions as (options: unknown) => {
    handleLogicalNameChange: (colId: string, value: string) => string | undefined;
  };
  const data: TableNodeData = { label: 't', columns: [{ id: 'd1', name: 'amt', type: 'TIMESTAMP', logicalName: '금액', domainId: 11 }] };
  const view = projectTableData(data, STALE_SOURCE, { verified: false });
  const result = h.render(() => hook({ nodeId: 'n', label: 't', columns: data.columns, view, dictionaryVerified: false, resolveLogicalName: STALE_SOURCE.resolveLogicalName, findDomainById: () => DOMAIN_11, canNavigateToCode: false }));
  assert.equal(result.handleLogicalNameChange('d1', '금액2'), 'applied');
  assert.deepEqual(Object.keys(applied[0].updates).sort(), ['logicalName']);
});

test('QA F 규칙: 미확인 사전에서 저장 참조가 없는 행(자동 연결 후보 포함)은 편집할 수 있고 추론 결과를 쓰지 않는다', () => {
  const applied: Array<{ colId: string; updates: Partial<Column> }> = [];
  const h = sourceHookHarness('src/components/erd/useTableNodeInteractions.ts', {
    core: { useSensor: () => ({}), useSensors: () => [], PointerSensor: class {}, KeyboardSensor: class {} },
    sortable: { sortableKeyboardCoordinates: () => ({}) },
    'use-diagram-erd-crud-actions': {
      useDiagramErdCrudActions: () => ({
        updateColumn: (_n: string, colId: string, updates: Partial<Column>) => {
          applied.push({ colId, updates });
          return 'applied';
        },
      }),
    },
    'use-diagram-erd-edge-actions': { useDiagramErdEdgeActions: () => ({}) },
    'dictionary-link-lock': linkLock,
    'erd-dictionary-writer': erdDictionaryWriter,
    erdDictionaryData: { revertDomainTypeIfNeeded: () => undefined },
  });
  const hook = h.exports.useTableNodeInteractions as (options: unknown) => {
    handleLogicalNameChange: (colId: string, value: string) => string | undefined;
  };
  const data: TableNodeData = { label: 't', columns: [{ id: 'i1', name: 'reg_dt', type: 'DATE', logicalName: '등록 일시' }] };
  // 스냅샷 abort: 캐시 없음 → pending 투영 (추론 불가)
  const view = projectTableDataPending(data);
  assert.equal(view.columns[0].link, 'none');
  const result = h.render(() => hook({ nodeId: 'n', label: 't', columns: data.columns, view, dictionaryVerified: false, resolveLogicalName: STALE_SOURCE.resolveLogicalName, findDomainById: () => undefined, canNavigateToCode: false }));
  assert.equal(result.handleLogicalNameChange('i1', '등록 일시 2'), 'applied');
  assert.equal(applied[0].updates.termId, undefined, '추론 결과(termId)를 쓰지 않는다');
  assert.equal('termId' in applied[0].updates, false, '미확인에서는 참조 키를 아예 보내지 않는다');
});
