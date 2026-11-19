import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CodeBlockEditingController,
  type CodeBlockEditingOptions,
} from '../../src/lib/diagram-code-block-editing.js';
import { generateTableBlock, type ProjectionSnapshot } from '../../src/lib/dsl-block-projection.js';
import { registeredNameDictionary } from '../helpers/registered-dictionary.js';
import type {
  CodeBlockCommit,
  CodeBlockCommitResult,
} from '../../src/lib/code-block-commit-contract.js';

/** 타이머와 문서 적용을 주입하여 실제 블록 계산기를 검증한다. */
function harness(commitOverride?: CodeBlockEditingOptions['commit']) {
  let now = 0,
    sequence = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const snapshot: ProjectionSnapshot = {
    revision: 1,
    dictionary: { terms: [], domains: [] },
    edges: [],
    nodes: [
      {
        id: 't',
        data: {
          label: 'users',
          columns: [{ id: 'c', name: 'value', type: 'INT', nullable: true }],
        },
      },
    ],
  };
  const commits: CodeBlockCommit[] = [];
  let rejection: Extract<CodeBlockCommitResult, { status: 'rejected' }>['reason'] | undefined;
  const controller = new CodeBlockEditingController({
    now: () => now,
    schedule: (run, delay) => {
      const id = ++sequence;
      timers.set(id, { at: now + delay, run });
      return () => {
        timers.delete(id);
      };
    },
    ready: () => true,
    snapshot: () => snapshot,
    fingerprint: () => 'd',
    uuid: () => `id-${++sequence}`,
    commit: (commit) => {
      commits.push(commit);
      if (commitOverride) return commitOverride(commit);
      if (rejection) return { status: 'rejected', commitId: commit.commitId, reason: rejection };
      for (const patch of commit.patches) {
        const data = snapshot.nodes[0].data;
        Object.assign(patch.target === 'table' ? data : data.columns[0], {
          [patch.field]: patch.nextValue,
        });
      }
      return {
        status: 'applied',
        commitId: commit.commitId,
        changedFields: commit.patches.length,
        noop: !commit.patches.length,
      };
    },
    changed: () => {},
    replaceText: (_id, text) => {
      visible = text;
    },
  });
  const block = generateTableBlock('t', snapshot);
  let visible = block.text;
  controller.add(block);
  return {
    controller,
    snapshot,
    commits,
    timers,
    block,
    reject: (reason: typeof rejection) => {
      rejection = reason;
    },
    visible: () => visible,
    edit: (text = block.text.replace('::INT', '::BIGINT')) => {
      visible = text;
      controller.edit('t', text);
    },
    tick: (ms: number) => {
      const end = now + ms;
      for (;;) {
        const item = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (!item || item[1].at > end) break;
        now = item[1].at;
        timers.delete(item[0]);
        item[1].run();
      }
      now = end;
    },
  };
}

test('typing coalesces into one idle commit and establishes a history boundary', () => {
  const h = harness();
  h.edit();
  h.tick(400);
  h.edit(h.block.text.replace('::INT', '::TEXT'));
  h.tick(799);
  assert.equal(h.commits.length, 0);
  h.tick(1);
  assert.equal(h.commits.length, 1);
  assert.equal(h.controller.get('t')?.state.status, 'CLEAN');
  assert.equal(h.controller.history('t', 'undo'), 'document');
  h.controller.dispose();
});
test('IME defers leave and readiness loss cancels every timer while preserving text', () => {
  const h = harness();
  h.controller.event('t', 'composition-start');
  h.edit();
  h.controller.event('t', 'leave');
  h.tick(6000);
  assert.equal(h.commits.length, 0);
  h.controller.event('t', 'composition-end');
  assert.equal(h.commits.length, 1);
  h.edit(h.block.text.replace('::INT', '::TEXT'));
  h.controller.setReady(false);
  h.tick(6000);
  assert.equal(h.commits.length, 1);
  assert.equal(h.controller.get('t')?.state.status, 'BLOCKED');
  assert.match(h.visible(), /TEXT/);
  assert.equal(h.timers.size, 0);
  h.controller.dispose();
});
test('remote different field updates base but keeps dirty text; echo is a no-op', () => {
  const h = harness();
  h.edit();
  h.snapshot.nodes[0].data.label = 'remote';
  h.controller.remote(generateTableBlock('t', h.snapshot), []);
  assert.equal(h.visible(), h.block.text.replace('::INT', '::BIGINT'));
  assert.equal(h.controller.get('t')?.remotePending, true);
  h.tick(800);
  assert.deepEqual(
    h.commits[0].patches.map((p) => p.field),
    ['type'],
  );
  const text = h.visible();
  h.controller.remote(generateTableBlock('t', h.snapshot), [h.commits[0].commitId]);
  assert.equal(h.visible(), text);
  h.tick(6000);
  assert.equal(h.commits.length, 1);
  h.controller.dispose();
});
for (const choice of ['mine', 'remote'] as const)
  test(`same field conflict requires ${choice} choice`, () => {
    const h = harness();
    h.edit();
    h.snapshot.nodes[0].data.columns[0].type = 'TEXT';
    h.controller.remote(generateTableBlock('t', h.snapshot), []);
    assert.equal(h.controller.get('t')?.state.status, 'CONFLICT');
    h.tick(6000);
    assert.equal(h.commits.length, 0);
    h.controller.resolve('t', choice);
    h.tick(800);
    assert.equal(h.snapshot.nodes[0].data.columns[0].type, choice === 'mine' ? 'BIGINT' : 'TEXT');
    assert.equal(h.controller.get('t')?.state.status, 'CLEAN');
    h.controller.dispose();
  });
for (const reason of [
  'invalid',
  'dictionary-linked',
  'dictionary-changed',
  'missing-target',
  'not-ready',
  'conflict',
  'duplicate-name',
] as const)
  test(`dispatch ${reason} never loops`, () => {
    const h = harness();
    h.reject(reason);
    h.edit();
    h.tick(6000);
    assert.equal(h.commits.length, 1);
    assert.notEqual(h.controller.get('t')?.state.status, 'CLEAN');
    assert.match(h.visible(), /BIGINT/);
    h.controller.dispose();
  });
test('unsupported structure and invalid syntax stay local; text redo precedes document redo', () => {
  const h = harness();
  h.edit(h.block.text.replace('  value ::INT\n', ''));
  h.tick(1000);
  assert.equal(h.commits.length, 0);
  assert.equal(h.controller.get('t')?.state.status, 'UNSUPPORTED');
  assert.equal(h.controller.history('t', 'undo'), 'text');
  assert.equal(h.visible(), h.block.text);
  assert.equal(h.controller.history('t', 'redo'), 'text');
  assert.notEqual(h.visible(), h.block.text);
  h.edit(h.block.text.replace('::INT', '::!'));
  h.tick(1000);
  assert.equal(h.controller.get('t')?.state.status, 'INVALID');
  h.controller.dispose();
});

test('text undo after a second dirty edit stops at the last committed text and redo stays local', () => {
  const h = harness();
  h.edit();
  h.tick(800);
  const committed = h.visible();
  h.edit(committed.replace('BIGINT', 'TEXT'));
  assert.equal(h.controller.history('t', 'undo'), 'text');
  assert.equal(h.visible(), committed);
  assert.equal(h.controller.get('t')?.state.status, 'CLEAN');
  assert.equal(h.controller.history('t', 'redo'), 'text');
  assert.match(h.visible(), /TEXT/);
  h.controller.dispose();
});
test('conflict remains visible after IME ends and remote deletion cannot be resolved into recreation', () => {
  const h = harness();
  h.controller.event('t', 'composition-start');
  h.edit();
  h.snapshot.nodes[0].data.columns[0].type = 'TEXT';
  h.controller.remote(generateTableBlock('t', h.snapshot), []);
  h.controller.event('t', 'composition-end');
  assert.equal(h.controller.get('t')?.state.status, 'CONFLICT');
  h.snapshot.nodes = [];
  h.controller.remote(undefined, [], 't');
  h.controller.resolve('t', 'mine');
  h.controller.setReady(false);
  h.controller.setReady(true);
  h.tick(6000);
  assert.equal(h.controller.get('t')?.state.blockedReason, 'entity-removed');
  assert.equal(h.commits.length, 0);
  h.controller.dispose();
});

test('typing during COMMITTING remains dirty and the next delta starts from the acknowledged commit', async () => {
  let acknowledge!: (result: CodeBlockCommitResult) => void;
  const response = new Promise<CodeBlockCommitResult>((resolve) => {
    acknowledge = resolve;
  });
  let calls = 0;
  const h = harness((commit) => {
    calls++;
    return calls === 1
      ? response
      : {
          status: 'applied',
          commitId: commit.commitId,
          changedFields: commit.patches.length,
          noop: false,
        };
  });
  h.edit();
  h.tick(800);
  assert.equal(h.controller.get('t')?.state.status, 'COMMITTING');
  h.edit(h.block.text.replace('::INT', '::TEXT'));
  h.snapshot.nodes[0].data.columns[0].type = 'BIGINT';
  acknowledge({
    status: 'applied',
    commitId: h.commits[0].commitId,
    changedFields: 1,
    noop: false,
  });
  await response;
  await Promise.resolve();
  assert.equal(h.controller.get('t')?.state.status, 'DIRTY');
  assert.match(h.visible(), /TEXT/);
  h.tick(800);
  assert.equal(h.commits.length, 2);
  assert.equal(h.commits[1].patches[0].baseValue, 'BIGINT');
  assert.equal(h.commits[1].patches[0].nextValue, 'TEXT');
  h.controller.dispose();
});

test('a mixed own echo that lost the same field keeps the local value in conflict UI', () => {
  const h = harness();
  h.edit();
  h.tick(800);
  h.snapshot.nodes[0].data.columns[0].type = 'TEXT';
  assert.equal(
    h.controller.remote(generateTableBlock('t', h.snapshot), [h.commits[0].commitId]),
    true,
  );
  assert.equal(h.controller.get('t')?.state.status, 'CONFLICT');
  assert.match(h.visible(), /BIGINT/);
  assert.equal(h.controller.get('t')?.conflicts[0].localValue, 'BIGINT');
  h.controller.resolve('t', 'remote');
  assert.match(h.visible(), /TEXT/);
  h.controller.dispose();
});

test('remote NN after text undo drops redo instead of silently reverting nullable', () => {
  const h = harness();
  h.edit();
  h.controller.history('t', 'undo');
  h.snapshot.nodes[0].data.columns[0].nullable = false;
  h.controller.remote(generateTableBlock('t', h.snapshot), []);
  assert.equal(h.controller.get('t')!.redo.length, 0);
  assert.equal(h.controller.history('t', 'redo'), 'document');
  h.tick(1000);
  assert.equal(h.snapshot.nodes[0].data.columns[0].nullable, false);
  assert.equal(h.commits.length, 0);
  h.controller.dispose();
});
test('accepted dirty remote merge drops both text history stacks', () => {
  const h = harness();
  h.edit();
  h.edit(h.block.text.replace('INT', 'TEXT'));
  h.controller.history('t', 'undo');
  h.snapshot.nodes[0].data.columns[0].nullable = false;
  h.controller.remote(generateTableBlock('t', h.snapshot), []);
  assert.equal(h.controller.get('t')!.undo.length, 0);
  assert.equal(h.controller.get('t')!.redo.length, 0);
  h.tick(800);
  assert.equal(h.snapshot.nodes[0].data.columns[0].nullable, false);
  assert.deepEqual(
    h.commits[0].patches.map((p) => p.field),
    ['type'],
  );
  h.controller.dispose();
});
test('apply mine after a committed edit advances current field base without re-conflict', () => {
  const h = harness();
  h.edit();
  h.tick(800);
  h.controller.remote(generateTableBlock('t', h.snapshot), [h.commits[0].commitId]);
  h.edit(h.visible().replace('BIGINT', 'TEXT'));
  h.snapshot.nodes[0].data.columns[0].type = 'VARCHAR';
  h.controller.remote(generateTableBlock('t', h.snapshot), []);
  assert.equal(h.controller.get('t')!.state.status, 'CONFLICT');
  h.controller.resolve('t', 'mine');
  assert.notEqual(h.controller.get('t')!.state.status, 'CONFLICT');
  h.tick(800); // 이전 성공 커밋과의 최소 간격을 유지한다.
  assert.equal(h.commits.length, 2);
  assert.deepEqual(
    h.commits[1].patches.map((p) => [p.field, p.baseValue, p.nextValue]),
    [['type', 'VARCHAR', 'TEXT']],
  );
  assert.equal(h.controller.get('t')!.state.status, 'CLEAN');
  h.controller.dispose();
});

for (const staleDuplicateBase of [false, true])
  test(`canvas duplicate resolution restores local fields and stable IDs (stale base: ${staleDuplicateBase})`, () => {
    const h = harness();
    h.snapshot.nodes[0].data.columns.push({
      id: 'second',
      name: 'other',
      type: 'INT',
      nullable: true,
    });
    h.controller.remote(generateTableBlock('t', h.snapshot), []);
    const base = h.controller.get('t')!.base;
    h.edit(base.text.replace('value ::INT', 'value ::BIGINT'));
    h.snapshot.nodes[0].data.columns[1].name = 'value';
    h.controller.remote(generateTableBlock('t', h.snapshot), []);
    h.tick(800);
    assert.equal(h.controller.get('t')!.state.status, 'INVALID');
    assert.equal(h.commits.length, 0);
    if (staleDuplicateBase) {
      h.controller.get('t')!.base.metadata = structuredClone(
        generateTableBlock('t', h.snapshot).metadata,
      );
    }
    h.snapshot.nodes[0].data.columns[1].name = 'fixed';
    h.snapshot.nodes[0].data.columns[1].nullable = false;
    h.controller.remote(generateTableBlock('t', h.snapshot), []);
    if (staleDuplicateBase) h.tick(800);
    else h.controller.event('t', 'blur');
    assert.equal(h.commits.length, 1);
    assert.deepEqual(
      h.commits[0].patches.map((p) => [p.target === 'column' && p.columnId, p.field, p.nextValue]),
      [['c', 'type', 'BIGINT']],
    );
    assert.equal(h.controller.get('t')!.state.status, 'CLEAN');
    assert.match(h.visible(), /fixed ::INT.*NN/);
    h.controller.dispose();
  });

for (const oldStatus of ['applied', 'rejected'] as const)
  for (const order of ['A-B', 'B-A'])
    test(`apply mine ignores superseded asynchronous ${oldStatus} response (${order})`, async () => {
      const replies: ((result: CodeBlockCommitResult) => void)[] = [];
      const h = harness(() => new Promise((resolve) => replies.push(resolve)));
      h.edit();
      h.tick(800);
      h.snapshot.nodes[0].data.columns[0].type = 'TEXT';
      h.controller.remote(generateTableBlock('t', h.snapshot), []);
      assert.equal(h.controller.get('t')!.state.status, 'CONFLICT');
      h.controller.resolve('t', 'mine');
      assert.equal(h.commits.length, 2);
      const finishA = async () => {
        replies[0](
          oldStatus === 'rejected'
            ? { status: 'rejected', commitId: h.commits[0].commitId, reason: 'invalid' }
            : { status: 'applied', commitId: h.commits[0].commitId, changedFields: 1, noop: false },
        );
        await Promise.resolve();
      };
      const applyB = async () => {
        h.snapshot.nodes[0].data.columns[0].type = 'BIGINT';
        replies[1]({
          status: 'applied',
          commitId: h.commits[1].commitId,
          changedFields: 1,
          noop: false,
        });
        await Promise.resolve();
      };
      if (order === 'A-B') {
        await finishA();
        assert.equal(h.controller.get('t')!.state.status, 'COMMITTING');
        await applyB();
      } else {
        await applyB();
        await finishA();
      }
      assert.equal(h.controller.get('t')!.state.status, 'CLEAN');
      assert.equal(h.controller.get('t')!.failure, undefined);
      h.controller.dispose();
    });

test('duplicate recovery still reports a same-field conflict against current authoritative values', () => {
  const h = harness();
  h.snapshot.nodes[0].data.columns.push({
    id: 'second',
    name: 'other',
    type: 'INT',
    nullable: true,
  });
  h.controller.remote(generateTableBlock('t', h.snapshot), []);
  h.edit(h.controller.get('t')!.base.text.replace('value ::INT', 'value ::BIGINT'));
  h.snapshot.nodes[0].data.columns[1].name = 'value';
  h.controller.remote(generateTableBlock('t', h.snapshot), []);
  h.tick(800);
  h.controller.get('t')!.base.metadata = structuredClone(
    generateTableBlock('t', h.snapshot).metadata,
  );
  h.snapshot.nodes[0].data.columns[1].name = 'fixed';
  h.snapshot.nodes[0].data.columns[0].type = 'TEXT';
  h.controller.remote(generateTableBlock('t', h.snapshot), []);
  assert.equal(h.controller.get('t')!.state.status, 'CONFLICT');
  assert.deepEqual(
    h.controller
      .get('t')!
      .conflicts.map((c) => [c.columnId, c.field, c.localValue, c.currentValue]),
    [['c', 'type', 'BIGINT', 'TEXT']],
  );
  assert.equal(h.commits.length, 0);
  h.controller.resolve('t', 'mine');
  assert.equal(h.commits.length, 1);
  assert.equal(h.controller.get('t')!.state.status, 'CLEAN');
  h.controller.dispose();
});

test('unregistered new name is held with zero writes and local text; registration switches it to the term-link hold', () => {
  const h = harness();
  const edited = h.block.text.replace('value ::INT', '신규 코드 ::INT');
  h.edit(edited);
  h.tick(6000);
  const block = h.controller.get('t')!;
  assert.equal(h.commits.length, 0, 'strict policy: no commit while the name is unregistered');
  assert.equal(block.state.status, 'INVALID');
  assert.deepEqual(block.failure?.reasons, ['unknown-term']);
  assert.equal(h.visible(), edited, 'local text is preserved');
  assert.equal(h.snapshot.nodes[0].data.columns[0].name, 'value', 'ERD keeps the last valid state');
  // 단어·용어 등록 = 사전 버전 변경. 호출자는 revalidateUnknownTerms로 알린다.
  h.tick(1000);
  assert.equal(h.commits.length, 0, 'still held without a dictionary change');
  h.snapshot.dictionary = registeredNameDictionary(['신규 코드']);
  h.controller.revalidateUnknownTerms();
  h.tick(6000);
  // 등록된 용어로 연결되는 이름 변경은 연결을 쓸 수 없어 계속 보류한다(쓰기 0, 원문 보존).
  assert.equal(h.commits.length, 0);
  assert.equal(h.controller.get('t')?.state.status, 'UNSUPPORTED');
  assert.deepEqual(h.controller.get('t')?.failure?.reasons, ['term-link-unsupported']);
  assert.equal(h.visible(), edited);
  assert.equal(h.snapshot.nodes[0].data.columns[0].name, 'value');
  // 등록이 사라지면 다시 미등록 보류로 돌아온다.
  h.snapshot.dictionary = registeredNameDictionary([]);
  h.controller.revalidateUnknownTerms();
  h.tick(6000);
  assert.equal(h.commits.length, 0);
  assert.deepEqual(h.controller.get('t')?.failure?.reasons, ['unknown-term']);
  h.controller.dispose();
});
test('a registered-term rename is held, and editing the name back lifts the hold without any write', () => {
  const h = harness();
  h.snapshot.dictionary = registeredNameDictionary(['신규 코드']);
  h.edit(h.block.text.replace('value ::INT', '신규 코드 ::INT'));
  h.tick(6000);
  assert.equal(h.commits.length, 0);
  assert.equal(h.controller.get('t')?.state.status, 'UNSUPPORTED');
  assert.deepEqual(h.controller.get('t')?.failure?.reasons, ['term-link-unsupported']);
  assert.equal(h.snapshot.nodes[0].data.columns[0].name, 'value');
  h.edit(h.block.text);
  h.tick(6000);
  assert.equal(h.commits.length, 0, 'reverting to the original text writes nothing');
  assert.equal(h.controller.get('t')?.failure, undefined);
  h.controller.dispose();
});
test('re-validation keeps a still-unregistered block held and ignores non unknown-term blocks', () => {
  const h = harness();
  h.edit(h.block.text.replace('value ::INT', '미등록 ::INT'));
  h.tick(6000);
  h.snapshot.dictionary = registeredNameDictionary(['다른 이름']);
  h.controller.revalidateUnknownTerms();
  h.tick(6000);
  assert.equal(h.commits.length, 0);
  assert.deepEqual(h.controller.get('t')?.failure?.reasons, ['unknown-term']);
  h.controller.dispose();
});
