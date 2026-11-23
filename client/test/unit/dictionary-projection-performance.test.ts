import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  createDictionaryProjectionSource,
  projectTableData,
} from '../../src/lib/dictionary-projection.js';
import type { Domain, Term, Word } from '../../src/types/dictionary.js';
import type { Column, TableNodeData } from '../../src/types/erd.js';

/**
 * p95를 계산한다.
 *
 * @param samples 측정값 (ms)
 * @returns p95 (ms)
 */
function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
}

const WORDS: Word[] = Array.from({ length: 200 }, (_, index) => ({
  id: index + 1,
  logicalName: `단어${index}`,
  physicalName: `w${index}`,
  description: null,
  teamId: 1,
  dictionarySetId: 7,
  createdAt: '',
  updatedAt: '',
}));
const DOMAINS: Domain[] = Array.from({ length: 50 }, (_, index) => ({
  id: index + 1,
  logicalName: `도메인${index}`,
  domainGroup: null,
  domainClassification: null,
  dataType: null,
  dataLength: null,
  dataScale: null,
  physicalType: `VARCHAR(${index + 1})`,
  description: null,
  teamId: 1,
  dictionarySetId: 7,
  createdAt: '',
  updatedAt: '',
}));
const TERMS: Term[] = Array.from({ length: 5000 }, (_, index) => ({
  id: index + 1,
  logicalName: `단어${index % 200} 단어${(index * 7) % 200}`,
  physicalName: `w${index % 200}_w${(index * 7) % 200}_${index}`,
  domainId: (index % 50) + 1,
  description: null,
  teamId: 1,
  dictionarySetId: 7,
  domainLogicalName: null,
  createdAt: '',
  updatedAt: '',
}));

/**
 * S500 문서(500 테이블 × 8 컬럼: 명시 연결 5, 논리명 해석 2, 수동 1)를 만든다.
 *
 * @returns 테이블 데이터 목록
 */
function s500(): TableNodeData[] {
  return Array.from({ length: 500 }, (_, tableIndex) => ({
    label: `t${tableIndex}`,
    logicalTableName: `테이블${tableIndex}`,
    columns: Array.from({ length: 8 }, (_, columnIndex): Column => {
      const termId = ((tableIndex * 8 + columnIndex) % 5000) + 1;
      if (columnIndex < 5) {
        return { id: `c${columnIndex}`, name: 'x', type: 'INT', logicalName: 'x', termId };
      }
      if (columnIndex < 7) {
        return {
          id: `c${columnIndex}`,
          name: 'y',
          type: 'INT',
          logicalName: TERMS[termId - 1].logicalName,
        };
      }
      return { id: `c${columnIndex}`, name: 'z', type: 'TEXT', logicalName: '비고' };
    }),
  }));
}

test('P2 성능: 키 입력 경로(테이블 하나 재투영) p95 <= 0.5ms', () => {
  const source = createDictionaryProjectionSource({
    terms: TERMS,
    domains: DOMAINS,
    words: WORDS,
    retiredTerms: [],
  });
  const tables = s500();
  const samples: number[] = [];
  for (let round = 0; round < 300; round += 1) {
    const table = tables[round % tables.length];
    const edited = {
      ...table,
      columns: table.columns.map((c, i) => (i === 7 ? { ...c, name: `z${round}` } : c)),
    };
    const started = performance.now();
    projectTableData(edited, source);
    samples.push(performance.now() - started);
  }
  assert.ok(p95(samples) <= 0.5, `p95=${p95(samples)}ms`);
});

test('P2 성능: 사전 스냅샷 변경 시 S500 전체 재투영 p95 <= 25ms', () => {
  const tables = s500();
  const samples: number[] = [];
  for (let round = 0; round < 30; round += 1) {
    const source = createDictionaryProjectionSource({
      terms: TERMS,
      domains: DOMAINS,
      words: WORDS,
      retiredTerms: [],
    });
    const started = performance.now();
    for (const table of tables) projectTableData(table, source);
    samples.push(performance.now() - started);
  }
  assert.ok(p95(samples.slice(5)) <= 25, `p95=${p95(samples.slice(5))}ms`);
});
