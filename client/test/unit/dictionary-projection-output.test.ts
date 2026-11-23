import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  createDictionaryProjectionSource,
  projectNodesForOutput,
  projectTableData,
} from '../../src/lib/dictionary-projection.js';
import { generateDdl } from '../../src/lib/ddl-generator.js';
import { generateDsl } from '../../src/lib/dsl-generator.js';
import { serializeDiagramDefinitionExportContent } from '../../src/lib/diagram-definition-export.js';
import type { Domain, Term, Word } from '../../src/types/dictionary.js';
import type { TableNode } from '../../src/types/erd.js';

/**
 * 버전별 사전을 만든다.
 *
 * @param physicalName 용어 물리명
 * @param physicalType 도메인 타입
 * @returns 투영 입력과 사전 조회
 */
function dictionary(physicalName: string, physicalType: string) {
  const term: Term = {
    id: 20,
    logicalName: '등록 일시',
    physicalName,
    domainId: 11,
    description: null,
    teamId: 1,
    dictionarySetId: 7,
    domainLogicalName: '일시',
    createdAt: '',
    updatedAt: '',
  };
  const domain: Domain = {
    id: 11,
    logicalName: '일시',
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
  const words: Word[] = [];
  const source = createDictionaryProjectionSource({
    terms: [term],
    domains: [domain],
    words,
    retiredTerms: [],
  });
  return {
    project: (data: TableNode['data']) => projectTableData(data, source),
    findTermById: (id: number) => (id === 20 ? term : undefined),
    findDomainById: (id: number) => (id === 11 ? domain : undefined),
  };
}

/** 같은 저장 문서 (v1 값이 복사돼 있음) */
const STORED: TableNode[] = [
  {
    id: 't1',
    type: 'table',
    position: { x: 0, y: 0 },
    data: {
      label: 't_event',
      logicalTableName: '이벤트',
      columns: [
        {
          id: 'c1',
          name: 'reg_dt',
          type: 'TIMESTAMP',
          logicalName: '등록 일시',
          termId: 20,
          domainId: 11,
        },
      ],
    },
  },
];

test('P3: 같은 저장 문서 + 스냅샷 v2 → DDL·DSL·정의서 요청 JSON이 v2 값이다', () => {
  const v2 = dictionary('reg_dt_v2', 'TIMESTAMPTZ');
  const nodes = projectNodesForOutput(STORED, v2.project);
  const ddl = generateDdl(nodes, [], 'postgresql');
  assert.match(ddl, /reg_dt_v2/);
  assert.match(ddl, /TIMESTAMPTZ/);
  assert.doesNotMatch(ddl, /reg_dt\b(?!_v2)/);
  const dsl = generateDsl(nodes, [], v2);
  assert.match(dsl, /일시/);
  const definition = JSON.parse(serializeDiagramDefinitionExportContent(nodes, []));
  const column = definition.nodes[0].data.columns[0];
  assert.equal(column.name, 'reg_dt_v2');
  assert.equal(column.type, 'TIMESTAMPTZ');
  // 출력 노드에는 화면 전용 필드가 없다
  assert.equal('link' in column, false);
  assert.equal('retired' in column, false);
  // 저장 문서는 그대로
  assert.equal(STORED[0].data.columns[0].name, 'reg_dt');
});
