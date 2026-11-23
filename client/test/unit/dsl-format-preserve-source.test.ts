import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { formatDslPreservingSource } from '../../src/lib/dsl-canonical-format.js';
import { parseDsl } from '../../src/lib/dsl-parser.js';
import { planParsedSchemaWrite } from '../../src/collaboration/plugins/erd/erd-dictionary-writer.js';
import {
  createDictionaryProjectionSource,
  projectTableData,
} from '../../src/lib/dictionary-projection.js';
import { buildWordMatchIndex } from '../../src/lib/word-composition.js';
import type { Domain, Term, Word } from '../../src/types/dictionary.js';
import type { TableNode, TableNodeData } from '../../src/types/erd.js';

const TERM: Term = { id: 20, logicalName: '등록 일시', physicalName: 'reg_dt', domainId: 13, description: null, teamId: 1, dictionarySetId: 7, domainLogicalName: null, createdAt: '', updatedAt: '' };
const TERM_TABLE: Term = { ...TERM, id: 30, logicalName: '회원', physicalName: 'mbr', domainId: null };
const TERM_MEMO: Term = { ...TERM, id: 31, logicalName: '비고', physicalName: 'memo', domainId: null };
const DOMAIN: Domain = { id: 13, logicalName: '일시', domainGroup: null, domainClassification: null, dataType: null, dataLength: null, dataScale: null, physicalType: 'TIMESTAMP', description: null, teamId: 1, dictionarySetId: 7, createdAt: '', updatedAt: '' };
const WORDS = [
  { id: 1, logicalName: '등록', physicalName: 'reg' },
  { id: 2, logicalName: '일시', physicalName: 'dt' },
  { id: 3, logicalName: '회원', physicalName: 'mbr' },
  { id: 4, logicalName: '비고', physicalName: 'memo' },
].map((w) => ({ ...w, description: null, teamId: 1, dictionarySetId: 7, createdAt: '', updatedAt: '' })) as Word[];
const DICT = {
  termByName: new Map([[TERM.logicalName, TERM], [TERM_TABLE.logicalName, TERM_TABLE], [TERM_MEMO.logicalName, TERM_MEMO]]),
  domainByName: new Map([[DOMAIN.logicalName, DOMAIN]]),
  domainById: new Map([[DOMAIN.id, DOMAIN]]),
  wordMatchIndex: buildWordMatchIndex(WORDS),
};
const SOURCE = createDictionaryProjectionSource({ terms: [TERM, TERM_TABLE, TERM_MEMO], domains: [DOMAIN], words: WORDS, retiredTerms: [] });
const projectTable = (data: TableNodeData) => projectTableData(data, SOURCE);

test('적용·포맷은 원문 기준: 자동 연결 컬럼에 원문에 없던 ::타입을 만들어 넣지 않고, 포맷 후 재적용도 거절되지 않는다 (실제 파서 왕복)', () => {
  const source = '// 메모\nTable 회원 {\n\n    등록 일시   \n  비고 ::TEXT [NN]\n}\n';
  const parsed = parseDsl(source, DICT);
  assert.equal(parsed.result.errors.length, 0);
  const formatted = formatDslPreservingSource(source, parsed.result.tableRanges);
  assert.equal(formatted, '// 메모\nTable 회원 {\n  등록 일시\n  비고 ::TEXT [NN]\n}\n');
  assert.doesNotMatch(formatted, /VARCHAR\(255\)/, '명시되지 않은 타입을 만들어 넣지 않는다');
  // 포맷된 원문을 다시 파싱해 저장 문서(자동 연결 컬럼)에 적용해도 type-override가 아니다.
  const current: TableNode[] = [
    { id: 'n1', type: 'table', position: { x: 0, y: 0 }, data: { label: 'mbr', logicalTableName: '회원', columns: [
      { id: 'c1', name: 'reg_dt', type: 'TIMESTAMP', logicalName: '등록 일시' },
      { id: 'c2', name: 'memo', type: 'TEXT', logicalName: '비고', nullable: false },
    ] } },
  ];
  const reparsed = parseDsl(formatted, DICT);
  const { violation } = planParsedSchemaWrite(reparsed.result, current, projectTable);
  assert.equal(violation, undefined);
  // 멱등: 포맷된 원문을 다시 포맷해도 같다
  assert.equal(formatDslPreservingSource(formatted, reparsed.result.tableRanges), formatted);
  // 패널: 적용 직전·포맷 동작 모두 원문 보존 포맷터를 쓴다(미리보기 그래프 재직렬화 금지).
  const panel = readFileSync('src/components/erd/DslCodeEditorPanel.tsx', 'utf8');
  const start = panel.indexOf('const getFormattedDslTextForApply');
  const body = panel.slice(start, panel.indexOf('}, [', start));
  assert.match(body, /formatDslPreservingSource\(/);
  assert.doesNotMatch(body, /generateDsl\(|buildPreviewGraphFromDslParsedSchema\(/);
});
