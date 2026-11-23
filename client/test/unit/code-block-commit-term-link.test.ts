import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { generateTableBlock, type ProjectionSnapshot } from '../../src/lib/dsl-block-projection.js';
import {
  computeBlockCommit,
  mergeRemoteIntoLocalEdit,
  termLinkDiagnostics,
  type BlockCommitConflictFailure,
} from '../../src/lib/code-block-commit.js';
import type { CodeBlockCommit } from '../../src/lib/code-block-commit-contract.js';
import { registeredNameDictionary } from '../helpers/registered-dictionary.js';

/**
 * 용어에 연결되지 않은 기존 항목만 가진 스냅샷. 사전에는 등록된 용어 '신규 코드'·'신규 테이블'이 있다.
 * 기존 이름(첫째·둘째·테이블)은 미등록이다.
 */
function fixture(): ProjectionSnapshot {
  return {
    revision: 1,
    dictionary: registeredNameDictionary(['신규 코드', '신규 테이블']),
    nodes: [
      {
        id: 't',
        data: {
          label: 'physical',
          logicalTableName: '테이블',
          columns: [
            { id: 'a', name: 'memo', logicalName: '첫째', type: 'VARCHAR(50)', nullable: true },
            { id: 'b', name: 'b_physical', logicalName: '둘째', type: 'TEXT', nullable: false },
          ],
        },
      },
    ],
    edges: [],
  };
}
/** 편집 텍스트로 커밋을 계산한다. */
function run(snapshot: ProjectionSnapshot, edit: (text: string) => string) {
  const block = generateTableBlock('t', snapshot);
  return computeBlockCommit({
    base: block,
    edited: edit(block.text),
    currentSnapshot: snapshot,
    dictionaryFingerprint: 'd',
    commitId: 'id',
  });
}
/** 커밋이 아니라 거절 결과임을 단언한다. */
function rejected(result: ReturnType<typeof run>): BlockCommitConflictFailure {
  assert.equal('kind' in result, false, 'a term-linking rename must not produce a commit');
  return result as BlockCommitConflictFailure;
}

test('unlinked column renamed to a registered term is held instead of committing the logical name as physical name', () => {
  const result = rejected(
    run(fixture(), (text) => text.replace('첫째 ::VARCHAR(50)', '신규 코드 ::VARCHAR(50)')),
  );
  assert.equal(result.status, 'unsupported');
  assert.deepEqual(result.reasons, ['term-link-unsupported']);
  const marker = termLinkDiagnostics(result);
  assert.equal(marker.length, 1, 'one named marker for the linking name');
  assert.deepEqual(marker[0].messageArgs, { name: '신규 코드' });
  assert.equal(marker[0].severity, 'error');
  assert.ok(marker[0].line > 1, 'marker points at the column line');
});

test('unlinked table renamed to a registered term is held', () => {
  const result = rejected(
    run(fixture(), (text) => text.replace('Table 테이블', 'Table 신규 테이블')),
  );
  assert.equal(result.status, 'unsupported');
  assert.deepEqual(result.reasons, ['term-link-unsupported']);
  const marker = termLinkDiagnostics(result);
  assert.deepEqual(
    marker.map((diagnostic) => [diagnostic.line, diagnostic.messageArgs]),
    [[1, { name: '신규 테이블' }]],
  );
});

test('type, PK and NN edits on a block are not affected', () => {
  const edits: [string, string, string][] = [
    ['type', '첫째 ::VARCHAR(50)', '첫째 ::BIGINT'],
    ['pk', '둘째 ::TEXT [NN]', '둘째 ::TEXT [PK]'],
    ['nullable', '첫째 ::VARCHAR(50)', '첫째 ::VARCHAR(50) [NN]'],
  ];
  for (const [field, from, to] of edits) {
    const result = run(fixture(), (text) => text.replace(from, to));
    assert.ok('kind' in result, `${field} edit commits`);
    assert.deepEqual(
      (result as CodeBlockCommit).patches.map((patch) => patch.field),
      [field],
    );
  }
});

test('P1-4: 읽기 시 자동 연결(등록 논리명)된 컬럼의 타입 변경은 캔버스처럼 잠겨 거절된다', () => {
  const snapshot = fixture();
  snapshot.nodes[0].data.columns[0].logicalName = '신규 코드';
  const result = rejected(
    run(snapshot, (text) => text.replace("'신규 코드' ::VARCHAR(50)", "'신규 코드' ::BIGINT")),
  );
  assert.deepEqual(result.reasons, ['dictionary-linked']);
});

test('P1-4: 연결 해제 표식이 있는 컬럼은 등록 논리명이어도 타입을 고칠 수 있다', () => {
  const snapshot = fixture();
  Object.assign(snapshot.nodes[0].data.columns[0], {
    logicalName: '신규 코드',
    termUnlinked: true,
  });
  const result = run(snapshot, (text) =>
    text.replace("'신규 코드' ::VARCHAR(50)", "'신규 코드' ::BIGINT"),
  );
  assert.ok('kind' in result);
  assert.deepEqual(
    (result as CodeBlockCommit).patches.map((patch) => patch.field),
    ['type'],
  );
});

test('P1-4: 자동 연결된 테이블의 논리명·물리명 변경은 거절된다', () => {
  const snapshot = fixture();
  snapshot.nodes[0].data.logicalTableName = '신규 테이블';
  const result = rejected(
    run(snapshot, (text) => text.replace("Table '신규 테이블'", "Table '다른 테이블'")),
  );
  assert.deepEqual(result.reasons, ['dictionary-linked']);
});

test('a linked column keeps non-name edits (PK/NN) and an unchanged linked name never holds', () => {
  const snapshot = fixture();
  Object.assign(snapshot.nodes[0].data.columns[0], { logicalName: '신규 코드', termId: 1 });
  const result = run(snapshot, (text) => text.replace('둘째 ::TEXT [NN]', '둘째 ::TEXT [PK]'));
  assert.ok('kind' in result);
  assert.deepEqual(
    (result as CodeBlockCommit).patches.map((patch) => patch.field),
    ['pk'],
  );
});

test('priority: dictionary-linked wins over term-link-unsupported', () => {
  const column = fixture();
  column.nodes[0].data.columns[0].termId = 42;
  assert.deepEqual(
    rejected(run(column, (text) => text.replace('첫째 ::VARCHAR(50)', '신규 코드 ::VARCHAR(50)')))
      .reasons,
    ['dictionary-linked'],
  );
  const table = fixture();
  table.nodes[0].data.tableTermId = 7;
  assert.deepEqual(
    rejected(run(table, (text) => text.replace('Table 테이블', 'Table 신규 테이블'))).reasons,
    ['dictionary-linked'],
  );
});

test('priority: term-link-unsupported wins over unknown-term, and unknown-term wins over a normal commit', () => {
  const both = rejected(
    run(fixture(), (text) =>
      text
        .replace('첫째 ::VARCHAR(50)', '신규 코드 ::VARCHAR(50)')
        .replace('둘째 ::TEXT', '없는단어 ::TEXT'),
    ),
  );
  assert.deepEqual(both.reasons, ['term-link-unsupported']);
  const unknownOnly = rejected(
    run(fixture(), (text) => text.replace('둘째 ::TEXT', '없는단어 ::TEXT')),
  );
  assert.deepEqual(unknownOnly.reasons, ['unknown-term']);
  assert.ok('kind' in run(fixture(), (text) => text.replace('둘째 ::TEXT', '둘째 ::BIGINT')));
});

test('without a registered dictionary the same rename stays an unknown-term hold', () => {
  const snapshot = fixture();
  snapshot.dictionary = { terms: [], domains: [] };
  const result = rejected(
    run(snapshot, (text) => text.replace('첫째 ::VARCHAR(50)', '신규 코드 ::VARCHAR(50)')),
  );
  assert.deepEqual(result.reasons, ['unknown-term']);
  assert.equal(termLinkDiagnostics(result).length, 0);
});

test('remote rebasing is not blocked by a registered local name (policy applies at commit time)', () => {
  const snapshot = fixture();
  const block = generateTableBlock('t', snapshot);
  const authoritative = structuredClone(block);
  authoritative.metadata.columns[1].type = 'VARCHAR(10)';
  const merged = mergeRemoteIntoLocalEdit({
    base: block,
    edited: block.text.replace('첫째 ::VARCHAR(50)', '신규 코드 ::VARCHAR(50)'),
    authoritativeBlock: authoritative,
  });
  assert.equal(merged.status, 'merged');
});
