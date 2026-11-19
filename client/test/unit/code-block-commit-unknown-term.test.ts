import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { generateTableBlock, type ProjectionSnapshot } from '../../src/lib/dsl-block-projection.js';
import {
  computeBlockCommit,
  mergeRemoteIntoLocalEdit,
  type BlockCommitConflictFailure,
} from '../../src/lib/code-block-commit.js';
import type { CodeBlockCommit } from '../../src/lib/code-block-commit-contract.js';
import type { Term, Word } from '../../src/types/dictionary.js';

/** 용어에 연결되지 않은 기존(레거시) 항목만 가진 스냅샷. 사전 단어는 비어 있다. */
function fixture(): ProjectionSnapshot {
  return {
    revision: 1,
    dictionary: { terms: [], domains: [] },
    nodes: [
      {
        id: 't',
        data: {
          label: 'physical',
          logicalTableName: '테이블',
          columns: [
            { id: 'a', name: 'a_physical', logicalName: '첫째', type: 'INT', nullable: true },
            { id: 'b', name: 'b_physical', logicalName: '둘째', type: 'TEXT', nullable: false },
          ],
        },
      },
    ],
    edges: [],
  };
}
/** 테스트용 단어. */
function word(id: number, logicalName: string, physicalName: string): Word {
  return {
    id,
    logicalName,
    physicalName,
    description: null,
    teamId: 1,
    dictionarySetId: 1,
    createdAt: '',
    updatedAt: '',
  };
}
/** 테스트용 용어. */
function term(id: number, logicalName: string, physicalName: string): Term {
  return {
    id,
    logicalName,
    physicalName,
    description: null,
    teamId: 1,
    dictionarySetId: 1,
    domainId: null,
    createdAt: '',
    updatedAt: '',
  } as Term;
}

/** 단어 '신규'·'코드'만 등록하고 용어 '신규 코드'를 등록한 스냅샷. 기존 이름(첫째·둘째·테이블)은 미등록이다. */
function registered(): ProjectionSnapshot {
  const snapshot = fixture();
  snapshot.dictionary = {
    terms: [term(1, '신규 코드', 'new_code')],
    domains: [],
    words: [word(1, '신규', 'new'), word(2, '코드', 'code')],
  };
  return snapshot;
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
  assert.equal('kind' in result, false, 'unknown names must not produce a commit');
  return result as BlockCommitConflictFailure;
}

test('unlinked column renamed to a name with an unregistered word is held, not committed', () => {
  const result = rejected(
    run(registered(), (text) => text.replace('첫째 ::INT', '신규 없는단어 ::INT')),
  );
  assert.equal(result.status, 'invalid');
  assert.deepEqual(result.reasons, ['unknown-term']);
  const marker = result.diagnostics.find(
    (d) => d.messageKey === 'erd.dsl.error.unknownTerm' && d.severity === 'error',
  );
  assert.ok(marker, 'unknownTerm diagnostic is preserved for the editor marker');
  assert.deepEqual(marker.messageArgs, { name: '신규 없는단어' });
});

test('words registered but term missing is still held (strict composition needs the exact term)', () => {
  const result = rejected(
    run(registered(), (text) => text.replace('첫째 ::INT', '코드 신규 ::INT')),
  );
  assert.deepEqual(result.reasons, ['unknown-term']);
});

test('unlinked table renamed to an unregistered name is held', () => {
  const result = rejected(
    run(registered(), (text) => text.replace('Table 테이블', 'Table 없는테이블')),
  );
  assert.deepEqual(result.reasons, ['unknown-term']);
});

test('missing dictionary words fail closed for changed names', () => {
  const snapshot = fixture();
  const result = rejected(run(snapshot, (text) => text.replace('첫째 ::INT', '새이름 ::INT')));
  assert.deepEqual(result.reasons, ['unknown-term']);
});

test('a registered new name is not an unknown-term hold (it is held as a term link instead)', () => {
  const result = rejected(
    run(registered(), (text) => text.replace('첫째 ::INT', '신규 코드 ::INT')),
  );
  assert.deepEqual(result.reasons, ['term-link-unsupported']);
  assert.equal(
    result.diagnostics.some(
      (d) => d.messageKey === 'erd.dsl.error.unknownTerm' && d.severity === 'error',
    ),
    false,
  );
});

test('pre-existing unregistered names do not block edits to other fields', () => {
  const result = run(registered(), (text) => text.replace('첫째 ::INT', '첫째 ::BIGINT'));
  assert.ok('kind' in result, 'type-only edit on a block with legacy unregistered names commits');
  assert.deepEqual(
    (result as CodeBlockCommit).patches.map((patch) => patch.field),
    ['type'],
  );
});

test('an unregistered name change in one column holds the whole block, including other columns', () => {
  const result = rejected(
    run(registered(), (text) =>
      text.replace('첫째 ::INT', '없는단어 ::INT').replace('둘째 ::TEXT', '둘째 ::INT'),
    ),
  );
  assert.deepEqual(result.reasons, ['unknown-term']);
});

test('term-linked items keep the existing dictionary-linked rejection ahead of the unknown-term hold', () => {
  const snapshot = registered();
  snapshot.nodes[0].data.columns[0].termId = 42;
  const result = rejected(
    run(snapshot, (text) => text.replace('첫째 ::INT', '신규 없는단어 ::INT')),
  );
  assert.deepEqual(result.reasons, ['dictionary-linked']);
  const tableLinked = registered();
  tableLinked.nodes[0].data.tableTermId = 7;
  const table = rejected(
    run(tableLinked, (text) => text.replace('Table 테이블', 'Table 없는테이블')),
  );
  assert.deepEqual(table.reasons, ['dictionary-linked']);
});

test('registering the word and term moves the hold to a term-link hold on re-validation (never a commit)', () => {
  const snapshot = registered();
  const edit = (text: string) => text.replace('첫째 ::INT', '추가 항목 ::INT');
  assert.deepEqual(rejected(run(snapshot, edit)).reasons, ['unknown-term']);
  snapshot.dictionary = {
    ...snapshot.dictionary,
    terms: [...snapshot.dictionary.terms, term(2, '추가 항목', 'extra_item')],
    words: [
      ...(snapshot.dictionary.words ?? []),
      word(3, '추가', 'extra'),
      word(4, '항목', 'item'),
    ],
  };
  assert.deepEqual(rejected(run(snapshot, edit)).reasons, ['term-link-unsupported']);
});

test('remote rebasing is not blocked by unregistered local names (policy applies at commit time)', () => {
  const snapshot = registered();
  const block = generateTableBlock('t', snapshot);
  const authoritative = structuredClone(block);
  authoritative.metadata.columns[1].type = 'VARCHAR(10)';
  const merged = mergeRemoteIntoLocalEdit({
    base: block,
    edited: block.text.replace('첫째 ::INT', '없는단어 ::INT'),
    authoritativeBlock: authoritative,
  });
  assert.equal(merged.status, 'merged');
});
