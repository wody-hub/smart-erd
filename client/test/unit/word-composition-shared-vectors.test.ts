import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { analyzeWordComposition, buildWordMatchIndex } from '../../src/lib/word-composition.js';
import type { Word } from '../../src/types/dictionary.js';

/** 공유 벡터 파일의 단어 항목 */
interface VectorWord {
  /** 단어 논리명 */
  logicalName: string;
  /** 단어 물리명 */
  physicalName: string;
}

/** 공유 벡터 파일의 기대값 */
interface VectorExpected {
  /** 빈 입력 여부 */
  isEmpty: boolean;
  /** 완전 조합 여부 */
  isCompleteMatch: boolean;
  /** 모호 여부 */
  isAmbiguous: boolean;
  /** 조합 물리명 */
  derivedPhysicalName: string;
  /** 미매칭 세그먼트 */
  missingSegments: string[];
}

/** 공유 벡터 사례 */
interface VectorCase {
  /** 사례 이름 */
  name: string;
  /** 단어 사전 */
  words: VectorWord[];
  /** 분석할 논리명 */
  input: string;
  /** 기대 결과 */
  expected: VectorExpected;
}

/** 공유 벡터 파일 */
interface VectorFile {
  /** 형식 버전 */
  schema: number;
  /** 사례 목록 */
  cases: VectorCase[];
}

// 서버(WordCompositionVectorTest)와 같은 파일을 읽는다. 테스트는 client 루트에서 실행된다.
const vectorFile = JSON.parse(
  readFileSync('../src/test/resources/dictionary/word-composition-vectors.json', 'utf8'),
) as VectorFile;

/**
 * 벡터 단어를 클라이언트 단어 타입으로 바꾼다.
 *
 * @param word  벡터 단어
 * @param index 목록 위치 (ID로 사용)
 * @returns 단어
 */
function toWord(word: VectorWord, index: number): Word {
  return {
    id: index + 1,
    logicalName: word.logicalName,
    physicalName: word.physicalName,
    description: null,
    teamId: 1,
    dictionarySetId: 1,
    createdAt: '2026-11-20T00:00:00Z',
    updatedAt: '2026-11-20T00:00:00Z',
  };
}

test('shared word-composition vector file is schema 1 and not empty', () => {
  assert.equal(vectorFile.schema, 1);
  assert.ok(vectorFile.cases.length > 0);
});

for (const vector of vectorFile.cases) {
  test(`shared vector: ${vector.name}`, () => {
    const analysis = analyzeWordComposition(
      vector.input,
      buildWordMatchIndex(vector.words.map(toWord)),
    );
    assert.deepEqual(
      {
        isEmpty: analysis.isEmpty,
        isCompleteMatch: analysis.isCompleteMatch,
        isAmbiguous: analysis.isAmbiguous,
        derivedPhysicalName: analysis.derivedPhysicalName,
        missingSegments: analysis.missingSegments,
      },
      vector.expected,
    );
  });
}
