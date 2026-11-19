import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { generateTableBlock, type ProjectionSnapshot } from '../../src/lib/dsl-block-projection.js';
import {
  computeBlockCommit,
  type BlockCommitConflictFailure,
} from '../../src/lib/code-block-commit.js';
import { buildBlockMarkerSpecs } from '../../src/lib/code-block-diagnostic-markers.js';
import { currentBlockWarnings } from '../../src/lib/diagram-code-block-editing.js';
import type { DslError } from '../../src/lib/dsl-parser.js';

/** 용어·도메인에 연결되지 않은 컬럼 둘을 가진 스냅샷. */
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

/** 편집 텍스트로 커밋을 계산하고 파서 진단도 함께 받는다. */
function run(edit: (text: string) => string) {
  const snapshot = fixture();
  const block = generateTableBlock('t', snapshot);
  let diagnostics: readonly DslError[] = [];
  const result = computeBlockCommit({
    base: block,
    edited: edit(block.text),
    currentSnapshot: snapshot,
    dictionaryFingerprint: 'd',
    commitId: 'id',
    onParsed: (list) => {
      diagnostics = list;
    },
  });
  return { result, diagnostics };
}

test('블록 구문 오류는 파서의 구체 메시지 키를 마커로 쓰고 일반 안내로 뭉뚱그리지 않는다', () => {
  const { result } = run((text) => text.replace('::INT', '::VARCHAR('));
  assert.equal('kind' in result, false);
  const failure = result as BlockCommitConflictFailure;
  assert.equal(failure.status, 'invalid');
  assert.ok(failure.blocking?.length, '차단 오류가 실패 결과에 보존된다');
  const specs = buildBlockMarkerSpecs(failure);
  assert.ok(specs.length > 0);
  for (const spec of specs.filter((s) => s.severity === 'error')) {
    assert.match(
      spec.messageKey,
      /^erd\.dsl\.error\./,
      `구체 메시지 키여야 한다: ${spec.messageKey}`,
    );
    assert.notEqual(spec.messageKey, 'erd.unifiedEditing.invalid');
  }
});

test('반영에 성공한 블록의 파서 진단은 onParsed로 전달되지만, 사전에 없는 논리명 경고는 마커로 만들지 않는다', () => {
  const { result, diagnostics } = run((text) => text.replace('첫째 ::INT', '첫째 ::INT [PK]'));
  assert.equal('kind' in result, true, 'PK 변경은 커밋이다');
  const warnings = diagnostics.filter((d) => d.severity === 'warning');
  assert.ok(
    warnings.some((w) => w.messageKey === 'erd.dsl.error.unknownTerm'),
    '사전에 연결되지 않은 이름은 경고 등급의 미등록 논리명 진단을 낸다',
  );
  assert.deepEqual(
    buildBlockMarkerSpecs(undefined, warnings),
    [],
    '편집하지 않은 레거시 컬럼의 미등록 경고는 사용자가 취할 조치가 없어 표시하지 않는다',
  );
});

test('그 밖의 경고(도메인 미연결 등)는 오류가 없어도 경고 마커가 된다', () => {
  const specs = buildBlockMarkerSpecs(undefined, [
    {
      messageKey: 'erd.dsl.warning.noDomain',
      messageArgs: { name: 'x' },
      severity: 'warning',
      line: 3,
      startColumn: 2,
      endColumn: 4,
    },
  ]);
  assert.deepEqual(specs, [
    {
      line: 3,
      startColumn: 2,
      endColumn: 4,
      severity: 'warning',
      messageKey: 'erd.dsl.warning.noDomain',
      messageArgs: { name: 'x' },
    },
  ]);
});

test('이름 보류 오류와 함께 있는 경고도 표시한다', () => {
  const failure: BlockCommitConflictFailure = {
    status: 'invalid',
    reasons: ['unknown-term'],
    diagnostics: [
      {
        messageKey: 'erd.dsl.error.unknownTerm',
        messageArgs: { name: '없는단어' },
        severity: 'error',
        line: 2,
        startColumn: 3,
        endColumn: 8,
      },
      {
        messageKey: 'erd.dsl.warning.noDomain',
        messageArgs: { name: 'x' },
        severity: 'warning',
        line: 3,
        startColumn: 1,
        endColumn: 2,
      },
    ],
  };
  const specs = buildBlockMarkerSpecs(failure);
  assert.deepEqual(
    specs.map((s) => [s.severity, s.messageKey]),
    [
      ['error', 'erd.unifiedEditing.unknownTerm'],
      ['warning', 'erd.dsl.warning.noDomain'],
    ],
  );
});

test('경고는 계산한 텍스트와 현재 텍스트가 같을 때만 쓴다(오래된 좌표 방지)', () => {
  const warning = {
    messageKey: 'erd.dsl.warning.noDomain',
    severity: 'warning' as const,
    line: 2,
    startColumn: 1,
    endColumn: 2,
  };
  assert.deepEqual(
    currentBlockWarnings({ warnings: [warning], warningsText: 'a', state: { text: 'a' } }),
    [warning],
  );
  assert.deepEqual(
    currentBlockWarnings({ warnings: [warning], warningsText: 'a', state: { text: 'b' } }),
    [],
    '되돌리기·원격 재기준화로 텍스트가 바뀌면 이전 경고를 버린다',
  );
  assert.deepEqual(currentBlockWarnings({ state: { text: 'a' } }), []);
});

test('실패가 없고 경고도 없으면 마커가 없다', () => {
  assert.deepEqual(buildBlockMarkerSpecs(undefined, []), []);
});

test('반영하지 못한 이유가 구문 오류가 아니면 기존 일반 안내를 유지한다', () => {
  const failure: BlockCommitConflictFailure = {
    status: 'unsupported',
    reasons: ['dictionary-linked'],
    diagnostics: [
      {
        messageKey: 'erd.codeBlock.dictionary-linked',
        severity: 'error',
        line: 2,
        startColumn: 3,
        endColumn: 9,
      },
    ],
  };
  const specs = buildBlockMarkerSpecs(failure);
  assert.deepEqual(specs, [
    {
      line: 2,
      startColumn: 3,
      endColumn: 9,
      severity: 'error',
      messageKey: 'erd.unifiedEditing.dictionaryLinked',
    },
  ]);
});

test('오류와 함께 있는 경고도 같은 블록에 표시한다', () => {
  const failure: BlockCommitConflictFailure = {
    status: 'invalid',
    reasons: ['syntax'],
    blocking: [
      {
        messageKey: 'erd.dsl.error.invalidTypeFormat',
        messageArgs: { type: 'VARCHAR(' },
        severity: 'error',
        line: 2,
        startColumn: 1,
        endColumn: 5,
      },
    ],
    diagnostics: [
      {
        messageKey: 'erd.dsl.error.invalidTypeFormat',
        messageArgs: { type: 'VARCHAR(' },
        severity: 'error',
        line: 2,
        startColumn: 1,
        endColumn: 5,
      },
      {
        messageKey: 'erd.dsl.warning.noDomain',
        messageArgs: { name: 'x' },
        severity: 'warning',
        line: 3,
        startColumn: 1,
        endColumn: 2,
      },
    ],
  };
  const specs = buildBlockMarkerSpecs(failure);
  assert.deepEqual(
    specs.map((s) => [s.severity, s.messageKey]),
    [
      ['error', 'erd.dsl.error.invalidTypeFormat'],
      ['warning', 'erd.dsl.warning.noDomain'],
    ],
  );
});
