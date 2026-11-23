/**
 * [C4] DSL 힌트·검증 패널·도메인 배지가 캔버스와 같은 투영을 읽는다 (I2·I4).
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { buildColumnRenderMeta } from '../../src/lib/column-validation.js';
import * as columnValidation from '../../src/lib/column-validation.js';
import {
  createDictionaryProjectionSource,
  projectTableData,
} from '../../src/lib/dictionary-projection.js';
import { sourceHookHarness } from '../helpers/source-hook-harness.js';
import type { Domain, Term, Word } from '../../src/types/dictionary.js';
import type { TableNode, TableNodeData } from '../../src/types/erd.js';

const DOMAIN: Domain = {
  id: 11,
  logicalName: '번호형',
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
const TERMS: Term[] = [
  {
    id: 21,
    logicalName: '회원 번호',
    physicalName: 'member_id',
    domainId: 11,
    description: null,
    teamId: 1,
    dictionarySetId: 7,
    domainLogicalName: '번호형',
    createdAt: '',
    updatedAt: '',
  },
  {
    id: 30,
    logicalName: '회원',
    physicalName: 'member',
    domainId: null,
    description: null,
    teamId: 1,
    dictionarySetId: 7,
    domainLogicalName: null,
    createdAt: '',
    updatedAt: '',
  },
];
const WORDS: Word[] = [
  ['회원', 'member'],
  ['번호', 'id'],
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
  terms: TERMS,
  domains: [DOMAIN],
  words: WORDS,
  retiredTerms: [],
});
const project = (data: TableNodeData) => projectTableData(data, SOURCE);

/** 사전 개명 전 저장값(old_tbl.old_id)을 가진 연결 테이블 */
const STORED: TableNode = {
  id: 't',
  type: 'table',
  position: { x: 0, y: 0 },
  data: {
    label: 'old_tbl',
    logicalTableName: '회원',
    tableTermId: 30,
    columns: [
      { id: 'c', name: 'old_id', type: 'INT', logicalName: '회원 번호', termId: 21 },
      // 해제 후 명시 도메인까지 지운 컬럼 (논리명은 여전히 등록 용어와 같다)
      { id: 'u', name: 'my_no', type: 'TEXT', logicalName: '회원 번호', termUnlinked: true },
    ],
  },
};

test('C4: 해제 후 도메인을 지운 컬럼의 배지는 투영 도메인(없음)을 따른다 — 논리명으로 도메인을 되살리지 않는다', () => {
  const view = project(STORED.data);
  const unlinked = view.columns[1];
  assert.equal(unlinked.link, 'none');
  assert.equal(unlinked.domainId, undefined);
  const { renderMetaById } = buildColumnRenderMeta(view.columns, {
    resolveLogicalName: SOURCE.resolveLogicalName,
    findTermById: SOURCE.findTermById,
    findDomainById: SOURCE.findDomainById,
  });
  assert.equal(renderMetaById.get('u')?.domain, undefined);
  assert.equal(renderMetaById.get('c')?.domain?.id, 11, '연결 컬럼은 투영 도메인을 보인다');
});

test('C4: 검증 패널은 캔버스와 같은 투영 컬럼을 검사한다 (옛 저장명으로 name-mismatch를 내지 않는다)', () => {
  const harness = sourceHookHarness('src/hooks/useColumnValidation.ts', {
    useCanvasStore: {
      __esModule: true,
      default: (select: (state: unknown) => unknown) => select({ nodes: [STORED] }),
    },
    ErdDictionaryContext: {
      useErdDictionary: () => ({
        terms: TERMS,
        words: [],
        findTermById: SOURCE.findTermById,
        findDomainById: SOURCE.findDomainById,
        resolveLogicalName: SOURCE.resolveLogicalName,
      }),
    },
    useDictionaryProjection: { useDictionaryProjection: () => ({ projectTable: project }) },
    'column-validation': columnValidation,
  });
  const useColumnValidation = harness.exports.useColumnValidation as () => {
    tableValidations: {
      tableName: string;
      columns: { colId: string; name: string; status: string }[];
    }[];
  };
  const { tableValidations } = harness.render(() => useColumnValidation());
  const [table] = tableValidations;
  assert.equal(table.tableName, 'member', '패널 테이블 이름도 화면값');
  const linked = table.columns.find((column) => column.colId === 'c');
  assert.equal(linked?.name, 'member_id');
  assert.equal(linked?.status, 'matched');
});

test('C4: DSL 물리명 힌트는 투영 노드에서 만든다 (옛 저장 물리명을 힌트로 보이지 않는다)', () => {
  const panel = readFileSync('src/components/erd/DslCodeEditorPanel.tsx', 'utf8');
  assert.match(
    panel,
    /buildErdPhysicalNameSourceEntries\(\s*projectNodesForOutput\(diagramErdStructureSnapshot\.currentNodes, projectTable\)/,
  );
});
