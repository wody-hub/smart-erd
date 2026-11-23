import assert from 'node:assert/strict';
import {
  buildSharedDraftInputKey,
  decideSharedDraftWrite,
} from '../../src/lib/shared-draft-write-key.js';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as Y from 'yjs';
import { sourceHookHarness } from '../helpers/source-hook-harness.js';
import { writeSharedSchemaDraftSnapshot } from '../../src/lib/shared-schema-draft.js';
import { writeCodeModeSharedDraftTextSnapshot } from '../../src/lib/code-mode-shared-draft.js';

/** 실제 에디터 콜백을 추출해 Monaco/DOM 없이 실행한다. */
function editorCallback(
  name: string,
  bindings: Record<string, unknown>,
): (...args: unknown[]) => void {
  const source = readFileSync('src/components/erd/DslCodeEditorPanel.tsx', 'utf8');
  const file = ts.createSourceFile(
    'editor.tsx',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  let callback: ts.Node | undefined;
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      node.name.getText(file) === name &&
      node.initializer &&
      ts.isCallExpression(node.initializer)
    )
      callback = node.initializer.arguments[0];
    ts.forEachChild(node, visit);
  };
  visit(file);
  assert.ok(callback, name);
  const js = ts.transpileModule(`(${callback.getText(file)})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return runInNewContext(js, bindings);
}

for (const value of ['typed text', 'pasted\ntext']) {
  test(`stale disconnected editor input rejects ${JSON.stringify(value)} without edits`, () => {
    const doc = new Y.Doc();
    let ready = true;
    let edits = 0;
    const isCodeEditable = editorCallback('isCodeEditable', {
      canEditRef: { current: true },
      mutationSessionRef: {
        current: {
          get ready() {
            return ready;
          },
        },
      },
      persistDraft: true,
    });
    const onChange = editorCallback('guardedOnChange', {
      isCodeEditable,
      shouldIgnoreChange: () => false,
      markLocalEditStarted: () => edits++,
      markFinalizationDirty: () => edits++,
      confirmedBlankDraftRef: {},
      handleUserCodeChange: (text: string) => doc.getMap('draft').set('text', text),
    });
    ready = false;
    let updates = 0;
    doc.on('update', () => updates++);
    onChange(value);
    assert.equal(edits, 0);
    assert.equal(updates, 0);
    doc.destroy();
  });
}

test('scheduled and unmount draft flushes keep local text without shared Y.Doc updates', () => {
  const doc = new Y.Doc();
  let ready = true;
  let localText = '';
  let updates = 0;
  doc.on('update', () => updates++);
  const bindings = {
    persistDraft: true,
    draftHydrated: true,
    ydoc: doc,
    isCodeEditable: () => ready,
    shouldSkipGeneratedFallbackSharedDraftWrite: () => false,
    sharedSchemaDraftSyncTimerRef: { current: null },
    buildCurrentSharedSchemaDraftSnapshot: () => ({ tables: [], relations: [], positions: {} }),
    writeSharedSchemaDraftSnapshot,
    onScheduleCodeModeSnapshotPersist: () => {},
    SHARED_SCHEMA_DRAFT_ORIGIN: 'test',
    hasPendingDraftChanges: true,
    readCurrentDslText: () => 'locally typed draft',
    pendingHydratedTextRef: { current: null },
    pendingDraftRecordRef: { current: null },
    draftBaselineRevisionRef: { current: '1' },
    previewPositionOverrides: {},
    confirmedBlankDraftRef: { current: false },
    writeCodeModeSharedDraftTextSnapshot,
    decideSharedDraftWrite,
    buildDraftInputKey: (text: string) =>
      buildSharedDraftInputKey(text, { baselineRevision: '1', positions: {}, confirmedBlank: false }),
    lastSharedDraftTextKeyRef: { current: null },
    lastSharedDraftWriteKeyRef: { current: null },
    parsedText: 'locally typed draft',
    persistDraftRecordImmediately: (record: { text: string }) => {
      localText = record.text;
    },
  };
  const sharedFlush = editorCallback('flushSharedSchemaDraftImmediately', bindings);
  const cleanupFlush = editorCallback('flushPendingDraftImmediately', {
    ...bindings,
    flushSharedSchemaDraftImmediately: sharedFlush,
  });
  ready = false;
  sharedFlush();
  cleanupFlush();
  assert.equal(updates, 0);
  assert.equal(localText, 'locally typed draft');
  doc.destroy();
});

for (const action of ['undo', 'redo']) {
  test(`${action} rechecks dispatch readiness and uses the deduped rejection toast`, () => {
    const doc = new Y.Doc();
    const map = doc.getMap('tables');
    const manager = new Y.UndoManager(map);
    map.set('a', 'local');
    if (action === 'redo') manager.undo();
    const ids = new Set<string>();
    const feedback = sourceHookHarness(
      'src/collaboration/channel/diagram/use-diagram-command-feedback.ts',
      {
        'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
        sonner: {
          toast: { warning: (_text: string, options: { id: string }) => ids.add(options.id) },
        },
      },
    );
    const notify = (feedback.exports.useDiagramRejectedCommandToast as () => () => void)();
    const h = sourceHookHarness('src/stores/canvas/canvasSyncActions.ts', {});
    const create = h.exports.createCanvasSyncActions as (
      ...args: unknown[]
    ) => Record<string, (ready: () => boolean, notify: () => void) => void>;
    const actions = create(
      () => {},
      () => ({ internal: { undoManager: manager } }),
    );
    let ready = true;
    const staleHandler = () => actions[action](() => ready, notify);
    ready = false;
    let updates = 0;
    doc.on('update', () => updates++);
    staleHandler();
    staleHandler();
    assert.equal(updates, 0);
    assert.deepEqual([...ids], ['diagram-command-rejected']);
    ready = true;
    staleHandler();
    assert.equal(updates, 1);
    manager.destroy();
    doc.destroy();
  });
}
