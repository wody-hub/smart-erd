import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as Y from 'yjs';
import useCanvasStore from '../../src/stores/erd/useCanvasStore.js';
import { ErdDocumentMutationApplier } from '../../src/collaboration/plugins/erd/erd-document-mutation-applier.js';
import { YjsSharedDocumentEngine } from '../../src/collaboration/core/engines/yjs-shared-document-engine.js';
import { createTableYMap, getTablesMap } from '../../src/collaboration/yjsBridge.js';
import {
  buildColumnUnlinkUpdates,
  buildTableUnlinkUpdates,
} from '../../src/collaboration/plugins/erd/erd-dictionary-writer.js';
import {
  createDictionaryProjectionSource,
  projectColumn,
  projectTableData,
} from '../../src/lib/dictionary-projection.js';
import type { Domain, RetiredTerm, Term, Word } from '../../src/types/dictionary.js';
import type { Column } from '../../src/types/erd.js';

const DOMAIN_11: Domain = {
  id: 11,
  logicalName: '번호',
  domainGroup: null,
  domainClassification: null,
  dataType: null,
  dataLength: null,
  dataScale: null,
  physicalType: 'BIGINT',
  description: null,
  teamId: 1,
  dictionarySetId: 7,
  createdAt: '',
  updatedAt: '',
};
const RETIRED: RetiredTerm = {
  id: 40,
  logicalName: '옛 번호',
  physicalName: 'old_no',
  domainId: 11,
  domainLogicalName: '번호',
  physicalType: 'INT',
  description: null,
  retiredAt: '',
  retiredSetVersion: 3,
};
const TERM: Term = {
  id: 30,
  logicalName: '회원',
  physicalName: 'mbr',
  domainId: null,
  description: null,
  teamId: 1,
  dictionarySetId: 7,
  domainLogicalName: null,
  createdAt: '',
  updatedAt: '',
};
const WORDS: Word[] = [
  {
    id: 1,
    logicalName: '회원',
    physicalName: 'mbr',
    description: null,
    teamId: 1,
    dictionarySetId: 7,
    createdAt: '',
    updatedAt: '',
  },
];
const SOURCE = createDictionaryProjectionSource({
  terms: [TERM],
  domains: [DOMAIN_11],
  words: WORDS,
  retiredTerms: [RETIRED],
});

test('F: 폐기 용어의 동결 타입(INT)이 지금 도메인 타입(BIGINT)과 달라도 해제 직후 화면값은 그대로다', () => {
  const stored: Column = { id: 'c', name: 'x', type: 'VARCHAR(1)', termId: 40 };
  const before = projectColumn(stored, SOURCE);
  assert.equal(before.type, 'INT');
  const after = projectColumn(
    { ...stored, ...buildColumnUnlinkUpdates(before, SOURCE.findDomainById) },
    SOURCE,
  );
  assert.deepEqual(
    { name: after.name, type: after.type, logicalName: after.logicalName },
    { name: before.name, type: before.type, logicalName: before.logicalName },
  );
  assert.equal(after.link, 'none');
});

test('F: 테이블 해제는 보이는 이름을 그대로 남긴다 (다른 테이블과 이름이 겹쳐도 _1을 붙이지 않는다)', () => {
  const doc = new Y.Doc();
  const tables = getTablesMap(doc);
  tables.set('other', createTableYMap('mbr', { x: 0, y: 0 }, []));
  tables.set('t', createTableYMap('member_tbl', { x: 0, y: 0 }, [], { logicalTableName: '회원' }));
  const view = projectTableData(
    { label: 'member_tbl', logicalTableName: '회원', columns: [] },
    SOURCE,
  );
  assert.equal(view.label, 'mbr');
  const applier = new ErdDocumentMutationApplier(new YjsSharedDocumentEngine(doc));
  const result = applier.apply({
    key: 'table:update-meta',
    payload: { tableId: 't', ...buildTableUnlinkUpdates(view) },
    affectedScopes: [],
  });
  assert.equal(result.applied, true);
  assert.equal(tables.get('t')!.get('label'), 'mbr');
  assert.equal(tables.get('t')!.get('tableTermUnlinked'), true);
  // 일반 이름 변경은 여전히 충돌을 피한다
  applier.apply({
    key: 'table:update-meta',
    payload: { tableId: 'other', label: 'mbr' },
    affectedScopes: [],
  });
  assert.equal(tables.get('other')!.get('label'), 'mbr_1');
});

test('F: 테이블·컬럼 연결 해제는 undo 한 번으로 되돌아가고 redo로 다시 적용된다', () => {
  useCanvasStore.getState().destroyYDoc();
  const doc = new Y.Doc();
  getTablesMap(doc).set(
    't',
    createTableYMap(
      'member_tbl',
      { x: 0, y: 0 },
      [{ id: 'c', name: 'x', type: 'VARCHAR(1)', termId: 40 }],
      {
        logicalTableName: '회원',
      },
    ),
  );
  try {
    useCanvasStore.getState().initYDoc(doc);
    const applier = new ErdDocumentMutationApplier(new YjsSharedDocumentEngine(doc));
    const stored = useCanvasStore.getState().nodes[0].data;
    const view = projectTableData(stored, SOURCE);
    applier.apply({
      key: 'table:update-meta',
      payload: { tableId: 't', ...buildTableUnlinkUpdates(view) },
      affectedScopes: [],
    });
    useCanvasStore.getState().stopHistoryCapture();
    const table = getTablesMap(doc).get('t')!;
    assert.equal(table.get('label'), 'mbr');
    assert.equal(table.get('tableTermUnlinked'), true);

    const ready = () => true;
    const noop = () => undefined;
    useCanvasStore.getState().undo(ready, noop);
    assert.equal(table.get('label'), 'member_tbl');
    assert.equal(table.has('tableTermUnlinked'), false);
    useCanvasStore.getState().redo(ready, noop);
    assert.equal(table.get('label'), 'mbr');
    assert.equal(table.get('tableTermUnlinked'), true);
  } finally {
    useCanvasStore.getState().destroyYDoc();
  }
});
