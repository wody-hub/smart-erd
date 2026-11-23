import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as Y from 'yjs';
import useCanvasStore from '../../src/stores/erd/useCanvasStore.js';
import { migrateJsonToYDoc } from '../../src/collaboration/yjsBridge.js';
import { buildErdDictionaryView } from '../../src/lib/erd-dictionary-view.js';
import { projectTableData } from '../../src/lib/dictionary-projection.js';
import type { Term, Word } from '../../src/types/dictionary.js';

/**
 * 로컬 사전 용어를 만든다.
 *
 * @param id           용어 ID
 * @param physicalName 물리명
 * @returns 용어
 */
function localTerm(id: number, physicalName: string): Term {
  return {
    id,
    logicalName: '회원 번호',
    physicalName,
    domainId: null,
    description: null,
    teamId: 0,
    dictionarySetId: null,
    domainLogicalName: null,
    createdAt: '',
    updatedAt: '',
  };
}

const WORDS: Word[] = [
  {
    id: 1,
    logicalName: '회원',
    physicalName: 'mbr',
    description: null,
    teamId: 0,
    dictionarySetId: null,
    createdAt: '',
    updatedAt: '',
  },
  {
    id: 2,
    logicalName: '번호',
    physicalName: 'no',
    description: null,
    teamId: 0,
    dictionarySetId: null,
    createdAt: '',
    updatedAt: '',
  },
];

test('P7: 로컬 사전을 바꿔도 로컬 JSON(캔버스 직렬화)은 그대로이고 화면 투영만 바뀐다', () => {
  useCanvasStore.getState().destroyYDoc();
  const doc = new Y.Doc();
  migrateJsonToYDoc(
    doc,
    JSON.stringify({
      nodes: [
        {
          id: 't1',
          type: 'table',
          position: { x: 0, y: 0 },
          data: {
            label: 'member',
            columns: [
              { id: 'c1', name: 'member_no', type: 'BIGINT', logicalName: '회원 번호', termId: 5 },
            ],
          },
        },
      ],
      edges: [],
      groups: [],
    }),
    'seed',
  );
  let updates = 0;
  const onUpdate = () => {
    updates += 1;
  };
  doc.on('update', onUpdate);
  try {
    useCanvasStore.getState().initYDoc(doc);
    const localJsonBefore = useCanvasStore.getState().serialize();
    const render = (terms: Term[]) => {
      const view = buildErdDictionaryView(terms, [], WORDS);
      return useCanvasStore.getState().nodes.map((node) => projectTableData(node.data, view));
    };

    const v1 = render([localTerm(5, 'mbr_no')]);
    const v2 = render([localTerm(5, 'mbr_no_v2')]);
    const deleted = render([]);

    assert.equal(v1[0].columns[0].name, 'mbr_no');
    assert.equal(v2[0].columns[0].name, 'mbr_no_v2');
    assert.equal(deleted[0].columns[0].link, 'none', '로컬 하드 삭제는 참조 없음(저장값)');
    assert.equal(deleted[0].columns[0].name, 'member_no');
    assert.equal(updates, 0);
    assert.equal(useCanvasStore.getState().serialize(), localJsonBefore);
  } finally {
    doc.off('update', onUpdate);
    useCanvasStore.getState().destroyYDoc();
  }
});
