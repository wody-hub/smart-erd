import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as Y from 'yjs';
import useCanvasStore from '../../src/stores/erd/useCanvasStore.js';
import {
  getTablesMap,
  migrateJsonToYDoc,
  setTableYMapPosition,
  yDocToJson,
} from '../../src/collaboration/yjsBridge.js';
import {
  createDictionaryProjectionSource,
  projectTableData,
  type DictionaryProjectionSource,
} from '../../src/lib/dictionary-projection.js';
import { CANVAS_HISTORY_ORIGIN } from '../../src/constants/canvas-history.js';
import type { Domain, RetiredTerm, Term, Word } from '../../src/types/dictionary.js';
import type { Column, ProjectedTableData } from '../../src/types/erd.js';

/** 사전에서 파생되는 저장 필드 (사전 변경으로 바뀌면 안 된다) */
const DICTIONARY_FIELDS = ['name', 'type', 'domainId', 'termId', 'logicalName'] as const;

/**
 * 테스트 용어를 만든다.
 *
 * @param id           용어 ID
 * @param logicalName  논리명
 * @param physicalName 물리명
 * @param domainId     도메인 ID
 * @returns 용어
 */
function term(
  id: number,
  logicalName: string,
  physicalName: string,
  domainId: number | null,
): Term {
  return {
    id,
    logicalName,
    physicalName,
    domainId,
    description: null,
    teamId: 1,
    dictionarySetId: 7,
    domainLogicalName: null,
    createdAt: '',
    updatedAt: '',
  };
}

/**
 * 테스트 도메인을 만든다.
 *
 * @param id           도메인 ID
 * @param physicalType 물리 타입
 * @returns 도메인
 */
function domain(id: number, physicalType: string): Domain {
  return {
    id,
    logicalName: `d${id}`,
    domainGroup: null,
    domainClassification: null,
    dataType: null,
    dataLength: null,
    dataScale: null,
    physicalType,
    description: null,
    teamId: 1,
    dictionarySetId: 7,
    createdAt: '',
    updatedAt: '',
  };
}

/**
 * 테스트 단어를 만든다.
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

const WORDS = [
  word(1, '등록', 'reg'),
  word(2, '일시', 'dt'),
  word(3, '회원', 'mbr'),
  word(4, '번호', 'no'),
];

/** 스냅샷 v1: 용어 20(등록 일시), 21(회원 번호 — 아직 없음) */
const SNAPSHOT_V1 = createDictionaryProjectionSource({
  terms: [term(20, '등록 일시', 'reg_dt', 11), term(40, '삭제 일시', 'del_dt', 11)],
  domains: [domain(11, 'TIMESTAMP')],
  words: WORDS,
  retiredTerms: [],
});

const RETIRED_40: RetiredTerm = {
  id: 40,
  logicalName: '삭제 일시',
  physicalName: 'del_dt',
  domainId: 11,
  domainLogicalName: null,
  physicalType: 'TIMESTAMP',
  description: null,
  retiredAt: '',
  retiredSetVersion: 2,
};

/** 스냅샷 v2: 20 물리명·도메인 타입 변경, 40 폐기, 21 신규(자동 연결 후보 생김) */
const SNAPSHOT_V2 = createDictionaryProjectionSource({
  terms: [term(20, '등록 일시', 'reg_dt_v2', 12), term(21, '회원 번호', 'mbr_no', 13)],
  domains: [domain(11, 'TIMESTAMP'), domain(12, 'TIMESTAMPTZ'), domain(13, 'BIGINT')],
  words: WORDS,
  retiredTerms: [RETIRED_40],
});

/** 연결·비연결·폐기 예정·자동 연결 후보 컬럼을 가진 저장 문서 */
const STORED_JSON = JSON.stringify({
  nodes: [
    {
      id: 't1',
      type: 'table',
      position: { x: 10, y: 20 },
      data: {
        label: 't_member',
        logicalTableName: '회원',
        columns: [
          {
            id: 'c1',
            name: 'reg_dt',
            type: 'TIMESTAMP',
            logicalName: '등록 일시',
            termId: 20,
            domainId: 11,
          },
          { id: 'c2', name: 'memo', type: 'TEXT', logicalName: '비고' },
          {
            id: 'c3',
            name: 'del_dt',
            type: 'TIMESTAMP',
            logicalName: '삭제 일시',
            termId: 40,
            domainId: 11,
          },
          { id: 'c4', name: 'member_no', type: 'VARCHAR(10)', logicalName: '회원 번호' },
          {
            id: 'c5',
            name: 'reg_date',
            type: 'DATE',
            logicalName: '등록 일시',
            termUnlinked: true,
          },
        ] satisfies Column[],
      },
    },
  ],
  edges: [],
  groups: [],
});

/**
 * 렌더 경로가 하는 일(스토어 노드 → 화면 투영)을 그대로 수행한다.
 *
 * @param source 사전 투영 입력
 * @returns 테이블별 투영 결과
 */
function renderProjection(source: DictionaryProjectionSource): ProjectedTableData[] {
  return useCanvasStore.getState().nodes.map((node) => projectTableData(node.data, source));
}

/**
 * 스토어의 Yjs 동기화·직렬화 경로를 명시적으로 모두 호출한다.
 *
 * @returns 없음
 */
function runStoreSyncPaths(): void {
  const store = useCanvasStore.getState();
  store.syncFromYDoc();
  store.syncFromYDoc({ targets: ['nodes'], nodeIds: ['t1'] });
  store.syncFromYDoc({ forceFull: true });
  store.finalizeNodeDrag();
  store.prepareBackup();
  store.serialize();
}

/**
 * 저장 JSON에서 컬럼의 사전 파생 필드만 뽑는다.
 *
 * @param json `yDocToJson` 결과
 * @returns 컬럼 ID → 파생 필드
 */
function dictionaryFieldsOf(json: string): Record<string, Record<string, unknown>> {
  const parsed = JSON.parse(json) as { nodes: Array<{ data: { columns: Column[] } }> };
  const out: Record<string, Record<string, unknown>> = {};
  for (const column of parsed.nodes.flatMap((node) => node.data.columns)) {
    out[column.id] = Object.fromEntries(DICTIONARY_FIELDS.map((key) => [key, column[key]]));
  }
  return out;
}

test('P2 위험 1: 사전 스냅샷 v1→v2 투영과 스토어 동기화 경로는 Y.Doc update를 0건 만든다', () => {
  useCanvasStore.getState().destroyYDoc();
  const doc = new Y.Doc();
  migrateJsonToYDoc(doc, STORED_JSON, 'test-seed');
  const bytesBefore = Y.encodeStateAsUpdate(doc);
  const jsonBefore = yDocToJson(doc);
  let updates = 0;
  const onUpdate = () => {
    updates += 1;
  };
  doc.on('update', onUpdate);
  try {
    useCanvasStore.getState().initYDoc(doc);
    const storedNodesBefore = useCanvasStore.getState().nodes;

    const v1 = renderProjection(SNAPSHOT_V1);
    runStoreSyncPaths();
    const v2 = renderProjection(SNAPSHOT_V2);
    runStoreSyncPaths();

    // 투영은 실제로 바뀌었다 (화면은 v2 값)
    const [c1v1, , c3v1, c4v1, c5v1] = v1[0].columns;
    const [c1v2, , c3v2, c4v2, c5v2] = v2[0].columns;
    assert.equal(c1v1.name, 'reg_dt');
    assert.equal(c1v2.name, 'reg_dt_v2');
    assert.equal(c1v2.type, 'TIMESTAMPTZ');
    assert.equal(c3v1.link, 'explicit');
    assert.equal(c3v2.link, 'retired');
    assert.equal(c4v1.link, 'none');
    assert.equal(c4v2.link, 'inferred');
    assert.equal(c4v2.name, 'mbr_no');
    assert.equal(c5v1.link, 'none');
    assert.equal(c5v2.link, 'none');

    // 문서는 그대로다
    assert.equal(updates, 0, 'dictionary change must not write the Y.Doc');
    assert.deepEqual(Y.encodeStateAsUpdate(doc), bytesBefore);
    assert.equal(yDocToJson(doc), jsonBefore);
    assert.deepEqual(
      useCanvasStore.getState().nodes.map((node) => node.data),
      storedNodesBefore.map((node) => node.data),
      'store keeps stored values, not projected ones',
    );
  } finally {
    doc.off('update', onUpdate);
    useCanvasStore.getState().destroyYDoc();
  }
});

test('P2 위험 1: 사용자 편집 1회(위치 이동)를 섞으면 update는 그 편집만 담고 사전 파생 필드는 그대로다', () => {
  useCanvasStore.getState().destroyYDoc();
  const doc = new Y.Doc();
  migrateJsonToYDoc(doc, STORED_JSON, 'test-seed');
  const fieldsBefore = dictionaryFieldsOf(yDocToJson(doc));
  const captured: Uint8Array[] = [];
  const onUpdate = (update: Uint8Array) => {
    captured.push(update);
  };
  doc.on('update', onUpdate);
  try {
    useCanvasStore.getState().initYDoc(doc);
    renderProjection(SNAPSHOT_V1);
    doc.transact(() => {
      setTableYMapPosition(getTablesMap(doc).get('t1')!, { x: 300, y: 400 });
    }, CANVAS_HISTORY_ORIGIN.USER_TABLE);
    renderProjection(SNAPSHOT_V2);
    runStoreSyncPaths();

    assert.equal(captured.length, 1, 'only the user move is written');
    const json = yDocToJson(doc);
    assert.deepEqual(dictionaryFieldsOf(json), fieldsBefore);
    const moved = (JSON.parse(json) as { nodes: Array<{ position: { x: number; y: number } }> })
      .nodes[0].position;
    assert.deepEqual(moved, { x: 300, y: 400 });
  } finally {
    doc.off('update', onUpdate);
    useCanvasStore.getState().destroyYDoc();
  }
});

test('P2: 연결 해제 표식은 Y.Doc 왕복 후에도 유지된다', () => {
  const doc = new Y.Doc();
  migrateJsonToYDoc(doc, STORED_JSON, 'test-seed');
  const columns = (JSON.parse(yDocToJson(doc)) as { nodes: Array<{ data: { columns: Column[] } }> })
    .nodes[0].data.columns;
  assert.equal(columns.find((column) => column.id === 'c5')?.termUnlinked, true);
  assert.equal(columns.find((column) => column.id === 'c4')?.termUnlinked, undefined);
});
