import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as Y from 'yjs';
import { getTablesMap, migrateJsonToYDoc, yDocToJson } from '../../src/collaboration/yjsBridge.js';
import { getColumnYMap } from '../../src/collaboration/yjs-columns.js';
import {
  createDictionaryProjectionSource,
  projectTableData,
} from '../../src/lib/dictionary-projection.js';
import type { Term, Word } from '../../src/types/dictionary.js';
import type { TableNodeData } from '../../src/types/erd.js';

const TERM: Term = {
  id: 20,
  logicalName: '등록 일시',
  physicalName: 'reg_dt',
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
  domains: [],
  words: WORDS,
  retiredTerms: [],
});

/**
 * 첫 노드의 저장 데이터를 읽는다.
 *
 * @param doc 문서
 * @returns 테이블 데이터
 */
function firstTable(doc: Y.Doc): TableNodeData {
  return (JSON.parse(yDocToJson(doc)) as { nodes: Array<{ data: TableNodeData }> }).nodes[0].data;
}

test('P1-3: A의 연결 해제와 B의 termId 쓰기가 병합돼도 두 복제본 모두 해제로 투영된다', () => {
  const seed = JSON.stringify({
    nodes: [
      {
        id: 't1',
        type: 'table',
        position: { x: 0, y: 0 },
        data: {
          label: 'reg_tbl',
          logicalTableName: '등록 일시',
          columns: [{ id: 'c1', name: 'reg_dt', type: 'DATE', logicalName: '등록 일시' }],
        },
      },
    ],
    edges: [],
    groups: [],
  });
  const a = new Y.Doc();
  a.clientID = 101;
  migrateJsonToYDoc(a, seed, 'seed');
  const b = new Y.Doc();
  b.clientID = 303;
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));

  // A: 해제 (보이는 값 고정 + 표식)
  a.transact(() => {
    const table = getTablesMap(a).get('t1')!;
    table.set('tableTermUnlinked', true);
    const column = getColumnYMap(table, 'c1')!;
    column.set('termUnlinked', true);
    column.set('name', 'reg_dt');
  });
  // B: 동시에 같은 컬럼·테이블에 termId를 쓴다 (구형 재조정·명시 선택 경합)
  b.transact(() => {
    const table = getTablesMap(b).get('t1')!;
    table.set('tableTermId', 20);
    getColumnYMap(table, 'c1')!.set('termId', 20);
  });
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));

  for (const doc of [a, b]) {
    const stored = firstTable(doc);
    assert.equal(stored.tableTermId, 20);
    assert.equal(stored.columns[0].termId, 20);
    const view = projectTableData(stored, SOURCE);
    assert.equal(view.tableLink, 'none');
    assert.equal(view.columns[0].link, 'none');
    assert.equal(view.columns[0].termId, undefined);
  }
  assert.equal(yDocToJson(a), yDocToJson(b));
});
