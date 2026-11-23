import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import {
  createDictionaryProjectionSource,
  projectTableData,
} from '../../src/lib/dictionary-projection.js';
import type { Domain, RetiredTerm, Term, Word } from '../../src/types/dictionary.js';
import type { Column, TableNodeData } from '../../src/types/erd.js';

/** 벡터 스냅샷 (필수 필드만, 나머지는 기본값으로 채움) */
interface VectorSnapshot {
  /** 세트 ID */
  setId: number;
  /** 세트 버전 */
  version: number;
  /** 활성 용어 */
  terms: Array<Pick<Term, 'id' | 'logicalName' | 'physicalName' | 'domainId'>>;
  /** 도메인 */
  domains: Array<Pick<Domain, 'id' | 'logicalName' | 'physicalType'>>;
  /** 단어 */
  words: Array<Pick<Word, 'logicalName' | 'physicalName'>>;
  /** 폐기 용어 동결값 */
  retiredTerms: Array<
    Pick<RetiredTerm, 'id' | 'logicalName' | 'physicalName' | 'domainId' | 'physicalType'>
  >;
}

/** 벡터 저장 테이블 */
interface VectorStoredTable extends Omit<TableNodeData, 'columns'> {
  /** 테이블 ID */
  id: string;
  /** 저장 컬럼 */
  columns: Column[];
}

/** 벡터 사례 */
interface VectorCase {
  /** 사례 이름 */
  name: string;
  /** 사전 스냅샷 */
  snapshot: VectorSnapshot;
  /** 저장 문서 */
  stored: { tables: VectorStoredTable[] };
  /** 기대 결과 (부분 비교) */
  expected: { tables: Array<Record<string, unknown>> };
}

/** 벡터 파일 */
interface VectorFile {
  /** 형식 버전 */
  schema: number;
  /** 사례 목록 */
  cases: VectorCase[];
}

// 서버(P4 Java 투영기)와 같은 파일을 읽는다. 테스트는 client 루트에서 실행된다.
const vectorFile = JSON.parse(
  readFileSync('../src/test/resources/dictionary/projection-vectors.json', 'utf8'),
) as VectorFile;

/**
 * 벡터 스냅샷을 앱 타입으로 채워 투영 입력을 만든다.
 *
 * @param snapshot 벡터 스냅샷
 * @param reverse  목록 순서를 뒤집을지 (결정성 확인용)
 * @returns 투영 입력
 */
function sourceOf(snapshot: VectorSnapshot, reverse = false) {
  const order = <T>(items: T[]) => (reverse ? [...items].reverse() : items);
  const terms: Term[] = order(snapshot.terms).map((term) => ({
    ...term,
    description: null,
    teamId: 1,
    dictionarySetId: snapshot.setId,
    domainLogicalName: null,
    createdAt: '',
    updatedAt: '',
  }));
  const domains: Domain[] = order(snapshot.domains).map((domain) => ({
    ...domain,
    domainGroup: null,
    domainClassification: null,
    dataType: null,
    dataLength: null,
    dataScale: null,
    description: null,
    teamId: 1,
    dictionarySetId: snapshot.setId,
    createdAt: '',
    updatedAt: '',
  }));
  const words: Word[] = order(snapshot.words).map((word, index) => ({
    ...word,
    id: index + 1,
    description: null,
    teamId: 1,
    dictionarySetId: snapshot.setId,
    createdAt: '',
    updatedAt: '',
  }));
  const retiredTerms: RetiredTerm[] = order(snapshot.retiredTerms).map((retired) => ({
    ...retired,
    domainLogicalName: null,
    description: null,
    retiredAt: '',
    retiredSetVersion: 1,
  }));
  return createDictionaryProjectionSource({ terms, domains, words, retiredTerms });
}

/**
 * 저장 테이블을 투영해 비교용 평면 객체로 만든다.
 *
 * @param table  저장 테이블
 * @param source 투영 입력
 * @returns 테이블 투영 결과 (link/retired는 테이블 키 이름으로 평탄화)
 */
function projectVectorTable(
  table: VectorStoredTable,
  source: ReturnType<typeof sourceOf>,
): Record<string, unknown> {
  const { id, ...data } = table;
  const projected = projectTableData(data as TableNodeData, source);
  const { tableLink, tableRetired, columns, ...rest } = projected;
  return { id, ...rest, link: tableLink, retired: tableRetired, columns };
}

/**
 * 기대값에 적힌 필드만 비교한다. null은 "값 없음"(undefined/null)을 뜻한다.
 *
 * @param actual   실제 객체
 * @param expected 기대 객체
 * @param path     오류 메시지용 경로
 */
function assertPartial(
  actual: Record<string, unknown>,
  expected: Record<string, unknown>,
  path: string,
): void {
  for (const [key, want] of Object.entries(expected)) {
    const got = actual[key];
    if (key === 'columns' && Array.isArray(want)) {
      const gotColumns = got as Array<Record<string, unknown>>;
      assert.equal(gotColumns.length, want.length, `${path}.columns length`);
      want.forEach((column, index) =>
        assertPartial(
          gotColumns[index],
          column as Record<string, unknown>,
          `${path}.columns[${index}]`,
        ),
      );
      continue;
    }
    if (want === null) {
      assert.ok(
        got === undefined || got === null,
        `${path}.${key}: expected absent, got ${String(got)}`,
      );
      continue;
    }
    assert.deepEqual(got, want, `${path}.${key}`);
  }
}

/**
 * 객체를 깊게 동결한다 (입력 불변 확인용).
 *
 * @param value 대상
 * @returns 동결된 대상
 */
function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value as Record<string, unknown>).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

test('P1 projection vectors: schema 1 and required cases present', () => {
  assert.equal(vectorFile.schema, 1);
  assert.ok(vectorFile.cases.length >= 20);
  const links = new Set(
    vectorFile.cases.flatMap((vector) =>
      vector.expected.tables.flatMap((table) => [
        table.link,
        ...((table.columns as Array<Record<string, unknown>>) ?? []).map((column) => column.link),
      ]),
    ),
  );
  for (const link of ['explicit', 'inferred', 'retired', 'none']) {
    assert.ok(links.has(link), `link ${link} covered`);
  }
});

for (const vector of vectorFile.cases) {
  test(`P1 projection vector: ${vector.name}`, () => {
    const source = sourceOf(vector.snapshot);
    const stored = deepFreeze(structuredClone(vector.stored));
    const before = JSON.stringify(stored);

    const actual = stored.tables.map((table) => projectVectorTable(table, source));
    assert.equal(actual.length, vector.expected.tables.length);
    vector.expected.tables.forEach((table, index) =>
      assertPartial(actual[index], table, `tables[${index}]`),
    );

    // 입력 불변 + 결정성 (사전 목록 순서와 무관)
    assert.equal(JSON.stringify(stored), before, 'stored input must not change');
    const reversed = stored.tables.map((table) =>
      projectVectorTable(table, sourceOf(vector.snapshot, true)),
    );
    assert.deepEqual(reversed, actual, 'projection must not depend on dictionary list order');
    assert.deepEqual(
      stored.tables.map((table) => projectVectorTable(table, source)),
      actual,
      'same input → same output',
    );
  });
}
