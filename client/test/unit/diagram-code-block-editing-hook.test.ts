import * as recoverySession from '../../src/lib/code-block-recovery-session.js';
import {
  CodeBlockRecoveryJournal,
  type RecoveryStorage,
} from '../../src/lib/code-block-recovery-journal.js';
import * as blockNames from '../../src/lib/code-block-names.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { OnMount } from '@monaco-editor/react';
import type { editor } from 'monaco-editor';
import type { TFunction } from 'i18next';
import type { useDiagramCodeBlockEditing } from '../../src/collaboration/channel/diagram/use-diagram-code-block-editing.js';
import type { DiagramCodeProjectionPatch } from '../../src/collaboration/channel/diagram/diagram-code-projection-state.js';
import { bindBlockIds } from '../../src/lib/code-block-commit.js';
import { buildBlockMarkerSpecs } from '../../src/lib/code-block-diagnostic-markers.js';
import {
  dictionaryLensMessage,
  dictionaryLensSeverity,
  DICTIONARY_LENS_MARKER_LIMIT,
  type DictionaryLensIssue,
} from '../../src/lib/dictionary-lens.js';
import { buildTableFocusRequest } from '../../src/lib/dsl-table-focus-request.js';
import {
  findColumnNameToken,
  findTableNameToken,
  isColumnInsideToken,
} from '../../src/lib/dsl-table-name-token.js';
import { blockPhysicalNameHintTargets } from '../../src/lib/block-physical-name-hints.js';
import type { CodeEditorTableFocusRequest } from '../../src/lib/code-editor-table-navigation.js';
import {
  CodeBlockEditingController,
  currentBlockHints,
  currentBlockWarnings,
} from '../../src/lib/diagram-code-block-editing.js';
import * as projectionModel from '../../src/lib/dsl-live-projection-model.js';
import * as editingModel from '../../src/lib/dsl-editable-projection-model.js';
import {
  generateProjection,
  diffProjection,
  type ProjectionSnapshot,
} from '../../src/lib/dsl-block-projection.js';
import type { CodeBlockCommit } from '../../src/lib/code-block-commit-contract.js';
import { sourceHookHarness } from '../helpers/source-hook-harness.js';
import { registeredNameDictionary } from '../helpers/registered-dictionary.js';
import { createProjectionMonacoModel } from '../helpers/projection-monaco-model.js';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

/** 실제 TextModel 위에 에디터 UI 포트와 가상 타이머를 연결한다. */
async function mounted(size = 2, storage?: RecoveryStorage, options: { logical?: boolean } = {}) {
  const { Selection } = await import(
    pathToFileURL(resolve('node_modules/monaco-editor/esm/vs/editor/common/core/selection.js')).href
  );
  const doc: ProjectionSnapshot = {
    revision: 1,
    dictionary: { terms: [], domains: [] },
    edges: [],
    nodes: Array.from({ length: size }, (_, i) =>
      i === 0 ? 'a' : i === 1 ? 'b' : `t${String(i).padStart(4, '0')}`,
    ).map((id) => ({
      id,
      data: {
        label: id,
        ...(options.logical ? { logicalTableName: `표 ${id}` } : {}),
        columns: Array.from({ length: size > 2 ? 20 : 1 }, (_, j) => ({
          id: j === 0 ? `${id}-col` : `${id}-col-${j}`,
          name: j === 0 ? `value_${id}` : `value_${id}_${j}`,
          ...(options.logical ? { logicalName: `값 ${id}` } : {}),
          type: 'INT',
          nullable: true,
        })),
      },
    })),
  };
  let snapshot = {
    ...generateProjection(doc),
    revision: 1,
    unsupportedNotices: 0,
    status: 'ready' as const,
  };
  let ready = true,
    time = 0,
    seq = 0,
    documentUndo = 0,
    documentRedo = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const listeners = new Set<(event: DiagramCodeProjectionPatch) => void>();
  const callbacks = new Map<string, () => void>();
  const commands = new Map<string, editor.IActionDescriptor>();
  const commits: CodeBlockCommit[] = [];
  const editingControllers: CodeBlockEditingController[] = [];
  const markersByOwner = new Map<string, editor.IMarkerData[]>();
  let mouseDown: ((event: unknown) => void) | undefined;
  const navigations: CodeEditorTableFocusRequest[] = [];
  const commandHandlers = new Map<string, (accessor: unknown, ...args: string[]) => void>();
  const codeActionProviders: {
    provideCodeActions: (
      model: unknown,
      range: unknown,
      context: { markers: editor.IMarkerData[] },
    ) => { actions: { title: string; command: { id: string; arguments: string[] } }[] };
  }[] = [];
  const registeredTerms: string[] = [];
  const revealed: number[] = [];
  const cursorMoves: { lineNumber: number; column: number }[] = [];
  let focusCalls = 0;
  const registeredDomains: string[] = [];
  const lensDetails: DictionaryLensIssue[] = [];
  const termFixes: DictionaryLensIssue[] = [];
  const commitCodeBlock = (commit: CodeBlockCommit) => {
    commits.push(commit);
    for (const patch of commit.patches) {
      const node = doc.nodes.find((node) => node.id === patch.tableId)!;
      Object.assign(
        patch.target === 'table'
          ? node.data
          : node.data.columns.find((col) => col.id === patch.columnId)!,
        { [patch.field]: patch.nextValue },
      );
    }
    return {
      status: 'applied' as const,
      commitId: commit.commitId,
      noop: false,
      changedFields: commit.patches.length,
    };
  };
  let loggedIn = true;
  const journal =
    storage &&
    new CodeBlockRecoveryJournal(storage, 'account', 'diagram', `tab-${Math.random()}`, () => 1000);
  const h = sourceHookHarness(
    'src/collaboration/channel/diagram/use-diagram-code-block-editing.ts',
    {
      'use-diagram-erd-code-block-actions': {
        useDiagramErdCodeBlockActions: () => ({ commitCodeBlock }),
      },
      'use-diagram-command-feedback': { useDiagramRejectedCommandToast: () => () => {} },
      'code-block-commit': { bindBlockIds },
      'code-block-diagnostic-markers': { buildBlockMarkerSpecs },
      'dictionary-lens': {
        dictionaryLensMessage,
        dictionaryLensSeverity,
        DICTIONARY_LENS_MARKER_LIMIT,
      },
      'dsl-table-focus-request': { buildTableFocusRequest },
      'dsl-table-name-token': { findTableNameToken, findColumnNameToken, isColumnInsideToken },
      'block-physical-name-hints': { blockPhysicalNameHintTargets },
      'monaco-dsl-language': { DSL_LANGUAGE_ID: 'smart-erd-dsl' },
      'code-block-recovery-session': {
        ...recoverySession,
        browserRecoveryJournal: () => journal,
        recoveryAccountActive: () => loggedIn,
      },
      'code-block-recovery-journal': { RECOVERY_LIMITS: { heartbeatMs: 5000 } },
      'code-block-names': blockNames,
      'diagram-code-block-editing': {
        currentBlockWarnings,
        currentBlockHints,
        CodeBlockEditingController: class extends CodeBlockEditingController {
          /** 입력 경로가 전체 상태를 순회하는지 관측할 컨트롤러를 보관한다. */
          constructor(options: ConstructorParameters<typeof CodeBlockEditingController>[0]) {
            super(options);
            editingControllers.push(this);
          }
        },
      },
      'dsl-live-projection-model': projectionModel,
      'dsl-editable-projection-model': editingModel,
      'dsl-block-projection': { diffProjection },
      'erd-performance-probe': {
        probeExposeProjectionEditor() {},
        probeProjectionPatchApplied() {},
        probeCodeBlockCommitPhase() {},
        probeCounter() {},
      },
      useCanvasStore: {
        __esModule: true,
        default: {
          getState: () => ({
            undo: () => {
              documentUndo++;
            },
            redo: () => {
              documentRedo++;
            },
          }),
        },
      },
    },
    {
      window: {
        addEventListener: (name: string, fn: () => void) => callbacks.set(name, fn),
        removeEventListener: (name: string) => callbacks.delete(name),
      },
      Date: { now: () => 1000 },
      document: {
        visibilityState: 'hidden',
        addEventListener: (name: string, fn: () => void) => callbacks.set(name, fn),
        removeEventListener: (name: string) => callbacks.delete(name),
      },
      performance: { now: () => time },
      crypto: { randomUUID: () => `commit-${++seq}` },
      setTimeout: (run: () => void, delay: number) => {
        const id = ++seq;
        timers.set(id, { at: time + delay, run });
        return id;
      },
      clearTimeout: (id: number) => timers.delete(id),
    },
  );
  const hook = h.exports.useDiagramCodeBlockEditing as typeof useDiagramCodeBlockEditing;
  const input = {
    accountId: 'account',
    diagramId: 'diagram',
    projection: {
      ...snapshot,
      getSnapshot: () => snapshot,
      subscribePatches: (fn: (event: DiagramCodeProjectionPatch) => void) => {
        listeners.add(fn);
        return () => {
          listeners.delete(fn);
        };
      },
    },
    dictionary: { version: 1, fingerprint: 'd', dictionary: doc.dictionary },
    ready,
    isReady: () => ready,
    t: ((key: string, args?: Record<string, string>) =>
      args ? `${key} ${JSON.stringify(args)}` : key) as TFunction,
    lens: [] as readonly DictionaryLensIssue[],
    onNavigateToTable: (request: CodeEditorTableFocusRequest) => {
      navigations.push(request);
    },
    onRegisterTerm: (name: string) => {
      registeredTerms.push(name);
    },
    onRegisterDomain: (name: string) => {
      registeredDomains.push(name);
    },
    onShowLensDetail: (issue: DictionaryLensIssue) => {
      lensDetails.push(issue);
    },
    onFixTerm: (issue: DictionaryLensIssue) => {
      termFixes.push(issue);
    },
  };
  let result = h.render(() => hook(input));
  h.runEffects();
  const model = await createProjectionMonacoModel('', true);
  let selection = new Selection(1, 1, 1, 1),
    scrollTop = 0,
    scrollLeft = 0;
  const on = (name: string, fn: () => void) => {
    callbacks.set(name, fn);
    return {
      dispose: () => {
        callbacks.delete(name);
      },
    };
  };
  const dom = new EventTarget();
  const codeEditor = {
    getDomNode: () => dom,
    hasTextFocus: () => true,
    getModel: () => model,
    getPosition: () => selection.getPosition(),
    getSelection: () => selection,
    setSelection: (next: typeof selection) => {
      selection = next;
      callbacks.get('cursor')?.();
    },
    getVisibleRanges: () => [model.getFullModelRange()],
    getScrollTop: () => scrollTop,
    getScrollLeft: () => scrollLeft,
    getTopForLineNumber: (line: number) => (line - 1) * 20,
    setScrollPosition: (next: { scrollTop: number; scrollLeft: number }) => {
      scrollTop = next.scrollTop;
      scrollLeft = next.scrollLeft;
    },
    createDecorationsCollection: (items: editor.IModelDeltaDecoration[]) => {
      let ids = model.deltaDecorations([], items);
      return {
        getRange: (index: number) => model.getDecorationRange(ids[index]),
        set: (items: editor.IModelDeltaDecoration[]) => {
          ids = model.deltaDecorations(ids, items);
        },
        clear: () => {
          ids = model.deltaDecorations(ids, []);
        },
      };
    },
    revealLineInCenter: (line: number) => {
      revealed.push(line);
    },
    setPosition: (position: { lineNumber: number; column: number }) => {
      cursorMoves.push(position);
    },
    focus: () => {
      focusCalls += 1;
    },
    onMouseDown: (fn: (event: unknown) => void) => {
      mouseDown = fn;
      return {
        dispose: () => {
          mouseDown = undefined;
        },
      };
    },
    onDidChangeCursorPosition: (fn: () => void) => on('cursor', fn),
    onDidBlurEditorText: (fn: () => void) => on('blur', fn),
    onDidCompositionStart: (fn: () => void) => on('start', fn),
    onDidCompositionEnd: (fn: () => void) => on('end', fn),
    addAction: (action: editor.IActionDescriptor) => {
      commands.set(action.id, action);
      return {
        dispose: () => {
          commands.delete(action.id);
        },
      };
    },
  } as unknown as Parameters<OnMount>[0];
  const monaco = {
    Selection,
    editor: {
      TrackedRangeStickiness: { AlwaysGrowsWhenTypingAtEdges: 0 },
      InjectedTextCursorStops: { None: 3 },
      registerCommand: (id: string, handler: (accessor: unknown, ...args: string[]) => void) => {
        commandHandlers.set(id, handler);
        return {
          dispose() {
            commandHandlers.delete(id);
          },
        };
      },
      ScrollType: { Immediate: 1 },
      setModelMarkers: (_model: unknown, owner: string, items: editor.IMarkerData[]) => {
        markersByOwner.set(owner, items);
      },
    },
    KeyMod: { CtrlCmd: 2048, Shift: 1024 },
    KeyCode: { KeyZ: 56, KeyY: 55 },
    MarkerSeverity: { Error: 8, Warning: 4, Info: 2 },
    languages: {
      registerCodeActionProvider: (
        _language: string,
        provider: (typeof codeActionProviders)[number],
      ) => {
        codeActionProviders.push(provider);
        return { dispose() {} };
      },
    },
  } as unknown as Parameters<OnMount>[1];
  result.onMount(codeEditor, monaco);
  return {
    model,
    journal,
    logout: () => {
      loggedIn = false;
      if (storage) CodeBlockRecoveryJournal.clearAccount(storage, 'account');
    },
    controller: () => editingControllers[0],
    dom,
    doc,
    commits,
    listeners,
    commands,
    markers: () => markersByOwner.get('erd-unified-block-edit') ?? [],
    lensMarkers: () => markersByOwner.get('erd-unified-dictionary-lens') ?? [],
    navigations,
    registeredTerms,
    registeredDomains,
    lensDetails,
    termFixes,
    revealed,
    cursorMoves,
    focusCount: () => focusCalls,
    quickFixes: (markers: editor.IMarkerData[]) =>
      codeActionProviders.flatMap(
        (provider) => provider.provideCodeActions(model, {}, { markers }).actions,
      ),
    commandCount: () => commandHandlers.size,
    runCommand: (id: string, ...args: unknown[]) =>
      commandHandlers.get(id)?.({}, ...(args as string[])),
    hintTexts: () =>
      model
        .getAllDecorations()
        .map(
          (decoration) => (decoration.options as { after?: { content?: string } }).after?.content,
        )
        .filter((content): content is string => !!content),
    setLens: (lens: readonly DictionaryLensIssue[]) => {
      input.lens = lens;
      result = h.render(() => hook(input));
      h.runEffects();
    },
    doubleClick: (lineNumber: number, column: number) =>
      mouseDown?.({ event: { detail: 2 }, target: { position: { lineNumber, column } } }),
    singleClick: (lineNumber: number, column: number) =>
      mouseDown?.({ event: { detail: 1 }, target: { position: { lineNumber, column } } }),
    selection: () => selection,
    undoCount: () => documentUndo,
    redoCount: () => documentRedo,
    state: () => {
      result = h.render(() => hook(input));
      return result;
    },
    event: (name: string) => callbacks.get(name)?.(),
    ready: (value: boolean) => {
      ready = value;
      input.ready = value;
      result = h.render(() => hook(input));
      h.runEffects();
    },
    edit: (from: string, to: string) => {
      const at = model.getValue().indexOf(from);
      assert.ok(at >= 0);
      const a = model.getPositionAt(at),
        b = model.getPositionAt(at + from.length);
      codeEditor.setSelection(new Selection(a.lineNumber, a.column, b.lineNumber, b.column));
      model.pushEditOperations(
        null,
        [
          {
            range: {
              startLineNumber: a.lineNumber,
              startColumn: a.column,
              endLineNumber: b.lineNumber,
              endColumn: b.column,
            },
            text: to,
          },
        ],
        () => null,
      );
      const end = model.getPositionAt(at + to.length);
      codeEditor.setSelection(
        new Selection(end.lineNumber, end.column, end.lineNumber, end.column),
      );
      model.pushStackElement();
    },
    emit: (ids: string[] = []) => {
      const next = {
        ...generateProjection({ ...doc, revision: snapshot.revision + 1 }),
        revision: snapshot.revision + 1,
        status: 'ready' as const,
        unsupportedNotices: 0,
      };
      const batch = {
        ...diffProjection(snapshot, next),
        baseRevision: snapshot.revision,
        nextRevision: next.revision,
        blockMetadata: next.blocks,
        dictionaryVersion: 1,
        dictionaryFingerprint: 'd',
        invalidatedTableIds: [],
        fullRevalidation: false,
        fullResync: false,
        commitIds: ids,
      };
      snapshot = next;
      listeners.forEach((fn) => fn({ batch, snapshot: next, receivedAt: time }));
    },
    tick: (ms: number) => {
      const end = time + ms;
      for (;;) {
        const entry = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (!entry || entry[1].at > end) break;
        time = entry[1].at;
        timers.delete(entry[0]);
        entry[1].run();
      }
      time = end;
    },
    close: () => {
      h.cleanup();
      model.dispose();
    },
  };
}

test('hook: typing uses reducer timers; own echo causes zero model edits/cursor changes; clean undo uses document', async () => {
  const h = await mounted();
  try {
    h.edit('value_a ::INT', 'value_a ::TEXT');
    h.tick(799);
    assert.equal(h.commits.length, 0);
    h.tick(1);
    assert.equal(h.commits.length, 1);
    const before = h.model.getVersionId(),
      selection = h.selection();
    h.emit([h.commits[0].commitId]);
    assert.equal(h.model.getVersionId(), before);
    assert.deepEqual(h.selection(), selection);
    await h.commands.get('erd-unified-editing.undo')!.run({} as editor.ICodeEditor);
    assert.equal(h.undoCount(), 1);
    assert.equal(
      h.state().blocks.find((block) => block.base.tableId === 'a')?.state.status,
      'CLEAN',
    );
  } finally {
    h.close();
  }
  assert.equal(h.listeners.size, 0);
  assert.equal(h.commands.size, 0);
});
test('hook: dirty remote change keeps text/cursor and patches a clean preceding block with shifted decorations', async () => {
  const h = await mounted();
  try {
    h.edit('value_b ::INT', 'value_b ::TEXT');
    h.event('start');
    const selection = h.selection();
    h.doc.nodes[1].data.label = 'remote_b';
    h.emit();
    assert.match(h.model.getValue(), /b \{/);
    assert.deepEqual(h.selection(), selection);
    assert.equal(h.state().blocks.find((block) => block.base.tableId === 'b')?.remotePending, true);
    h.doc.nodes[0].data.label = 'long_a';
    h.emit();
    assert.match(h.model.getValue(), /long_a \{/);
    assert.match(h.model.getValue(), /value_b ::TEXT/);
    assert.deepEqual(h.selection(), selection);
    h.tick(6000);
    assert.equal(h.commits.length, 0);
    h.ready(false);
    assert.equal(
      h.state().blocks.find((block) => block.base.tableId === 'b')?.state.status,
      'BLOCKED',
    );
  } finally {
    h.close();
  }
});
test('hook: unregistered new name is held with a named marker; registering it switches to the term-link hold (still zero writes)', async () => {
  const h = await mounted();
  try {
    h.edit('value_b ::INT', '없는단어 ::INT');
    h.tick(6000);
    assert.equal(h.commits.length, 0);
    assert.equal(
      h.state().blocks.find((block) => block.base.tableId === 'b')?.state.status,
      'INVALID',
    );
    assert.ok(h.markers().length > 0);
    assert.ok(
      h.markers().every((marker) => marker.message.includes('erd.unifiedEditing.unknownTerm')),
    );
    assert.match(h.model.getValue(), /없는단어 ::INT/);
    // 등록되면 이 이름은 용어로 연결되므로 계속 보류하되 안내가 연결 미지원으로 바뀐다.
    Object.assign(h.doc.dictionary, registeredNameDictionary(['없는단어']));
    h.controller().revalidateUnknownTerms();
    h.tick(6000);
    assert.equal(h.commits.length, 0);
    assert.equal(
      h.state().blocks.find((block) => block.base.tableId === 'b')?.state.status,
      'UNSUPPORTED',
    );
    assert.ok(h.markers().length > 0);
    assert.ok(
      h.markers().every((marker) => marker.message.includes('erd.unifiedEditing.termLink')),
    );
    assert.match(h.model.getValue(), /없는단어 ::INT/);
    // 등록이 취소되면 다시 미등록 보류로 돌아온다.
    Object.assign(h.doc.dictionary, registeredNameDictionary([]));
    h.controller().revalidateUnknownTerms();
    h.tick(6000);
    assert.equal(h.commits.length, 0);
    assert.ok(
      h.markers().every((marker) => marker.message.includes('erd.unifiedEditing.unknownTerm')),
    );
  } finally {
    h.close();
  }
});
test('hook: a parser error blocks the commit and the marker uses the specific parser message, not the generic hint', async () => {
  const h = await mounted();
  try {
    h.edit('value_b ::INT', 'value_b ::VARCHAR(');
    h.tick(6000);
    assert.equal(h.commits.length, 0, 'invalid text never reaches the document');
    assert.equal(
      h.state().blocks.find((block) => block.base.tableId === 'b')?.state.status,
      'INVALID',
    );
    assert.ok(h.markers().length > 0);
    assert.ok(
      h.markers().every((marker) => marker.message.includes('erd.dsl.error.')),
      `specific parser keys expected: ${JSON.stringify(h.markers().map((m) => m.message))}`,
    );
    assert.ok(
      h.markers().every((marker) => !marker.message.includes('erd.unifiedEditing.invalid')),
    );
    assert.match(h.model.getValue(), /value_b ::VARCHAR\(/, 'local text is preserved');
  } finally {
    h.close();
  }
});
test('hook: double-clicking a table name asks the canvas to focus that table; other clicks do not', async () => {
  const h = await mounted();
  try {
    const header = h.model.getLineContent(1);
    const token = findTableNameToken(header)!;
    h.singleClick(1, token.startColumn + 1);
    h.doubleClick(2, 3);
    h.doubleClick(1, token.endColumn + 4);
    assert.equal(h.navigations.length, 0, 'single click, column line and braces never navigate');
    h.doubleClick(1, token.startColumn + 1);
    assert.equal(h.navigations.length, 1);
    assert.equal(h.navigations[0].physicalName, 'a');
    assert.equal(h.navigations[0].startLine, 1);
    h.doubleClick(1, token.startColumn + 1);
    assert.ok(h.navigations[1].requestId > h.navigations[0].requestId);
    assert.equal(h.commits.length, 0, 'navigation never writes to the document');
  } finally {
    h.close();
  }
});
test('hook: dictionary lens markers appear on clean blocks, hide while editing, and return after saving', async () => {
  const h = await mounted();
  try {
    h.setLens([
      {
        tableId: 'b',
        columnIndex: 0,
        columnId: 'b-col',
        status: 'name-mismatch',
        cause: 'document' as const,
        sameNameColumns: 1,
        logicalName: '값',
        name: 'value_b',
        expectedName: 'val_b',
      },
      {
        tableId: 'a',
        columnIndex: 0,
        columnId: 'a-col',
        status: 'unregistered',
        cause: 'document' as const,
        sameNameColumns: 1,
        logicalName: '값',
        name: 'value_a',
      },
    ]);
    const lens = h.lensMarkers();
    assert.equal(lens.length, 2);
    assert.deepEqual(
      Array.from(lens, (marker) => marker.severity).sort(),
      [2, 4],
      'name mismatch is a warning, unregistered is an info hint',
    );
    assert.ok(lens.some((marker) => marker.message.includes('erd.dictionaryLens.nameMismatch')));
    assert.ok(lens.every((marker) => marker.startLineNumber === marker.endLineNumber));
    const bLine =
      h.model
        .getValue()
        .split('\n')
        .findIndex((line) => line.includes('value_b')) + 1;
    assert.ok(lens.some((marker) => marker.startLineNumber === bLine));
    // 편집 중인 블록의 마커는 줄·내용이 저장본과 달라질 수 있어 숨긴다.
    h.edit('value_b ::INT', 'value_b ::TEXT');
    assert.equal(h.lensMarkers().length, 1, 'only the clean block keeps its marker');
    h.tick(6000);
    assert.equal(h.commits.length, 1);
    assert.equal(h.lensMarkers().length, 2, 'markers return once the block is saved');
    h.setLens([]);
    assert.equal(h.lensMarkers().length, 0);
  } finally {
    h.close();
  }
});
test('hook: lens issues whose column no longer matches the block are skipped (no shifted markers)', async () => {
  const h = await mounted();
  try {
    h.setLens([
      {
        tableId: 'a',
        columnIndex: 0,
        columnId: 'removed-column',
        status: 'name-mismatch',
        cause: 'document' as const,
        sameNameColumns: 1,
        logicalName: '값',
        name: 'value_a',
        expectedName: 'val_a',
      },
    ]);
    assert.equal(h.lensMarkers().length, 0, 'a stale column id never lands on another line');
  } finally {
    h.close();
  }
});
test('hook: lens markers are capped and warnings win over info hints', async () => {
  const h = await mounted();
  try {
    const info: DictionaryLensIssue[] = Array.from(
      { length: DICTIONARY_LENS_MARKER_LIMIT + 50 },
      () => ({
        tableId: 'a',
        columnIndex: 0,
        columnId: 'a-col',
        status: 'unregistered' as const,
        cause: 'document' as const,
        sameNameColumns: 1,
        logicalName: '값',
        name: 'value_a',
      }),
    );
    const warning: DictionaryLensIssue = {
      tableId: 'b',
      columnIndex: 0,
      columnId: 'b-col',
      status: 'name-mismatch',
      cause: 'document' as const,
      sameNameColumns: 1,
      logicalName: '값',
      name: 'value_b',
      expectedName: 'val_b',
    };
    h.setLens([...info, warning]);
    const markers = h.lensMarkers();
    assert.equal(markers.length, DICTIONARY_LENS_MARKER_LIMIT);
    assert.ok(
      markers.some((marker) => marker.severity === 4),
      'the warning survives the cap',
    );
  } finally {
    h.close();
  }
});
test('hook: saved blocks show the physical name after each logical name without touching the text', async () => {
  const h = await mounted(2, undefined, { logical: true });
  try {
    const before = h.model.getValue();
    const hints = h.hintTexts();
    assert.ok(hints.includes(' (a)'), `table hint expected: ${JSON.stringify(hints)}`);
    assert.ok(hints.includes(' (b)'));
    assert.ok(hints.includes(' (value_a)'));
    assert.ok(hints.includes(' (value_b)'));
    assert.equal(h.model.getValue(), before, 'hints are view-only injected text');
    assert.equal(h.commits.length, 0);
  } finally {
    h.close();
  }
});
test('hook: a block being edited drops its stale saved hint and gets it back once saved', async () => {
  const h = await mounted(2, undefined, { logical: true });
  try {
    assert.ok(h.hintTexts().includes(' (value_b)'));
    h.edit("'값 b' ::INT", "'값 b' ::TEXT");
    assert.ok(
      !h.hintTexts().includes(' (value_b)'),
      'saved hint is hidden while the block is dirty',
    );
    assert.ok(h.hintTexts().includes(' (value_a)'), 'other blocks keep theirs');
    h.tick(6000);
    assert.equal(h.commits.length, 1);
    assert.ok(h.hintTexts().includes(' (value_b)'), 'hint returns after the commit settles');
  } finally {
    h.close();
  }
});
test('hook: Quick Fix offers to register an unregistered name as a term and opens the register flow', async () => {
  const h = await mounted();
  try {
    h.edit('value_b ::INT', '없는단어 ::INT');
    h.tick(6000);
    assert.equal(h.commits.length, 0);
    const actions = h.quickFixes(h.markers());
    assert.equal(actions.length, 1, `one fix per marker: ${JSON.stringify(actions)}`);
    assert.match(actions[0].title, /erd\.quickFix\.registerTerm/);
    assert.deepEqual(Array.from(actions[0].command.arguments), ['없는단어']);
    h.runCommand(actions[0].command.id, ...actions[0].command.arguments);
    assert.deepEqual(Array.from(h.registeredTerms), ['없는단어']);
    assert.equal(h.commits.length, 0, 'registering never writes the document');
    // 권한·세션이 준비되지 않으면 등록 제안도 하지 않는다.
    h.ready(false);
    assert.equal(h.quickFixes(h.markers()).length, 0);
  } finally {
    h.close();
  }
});
test('hook: Quick Fix commands are disposable and do not accumulate across mounts', async () => {
  const first = await mounted();
  assert.equal(first.commandCount(), 4, 'term, domain, detail and fix commands per mount');
  first.close();
  assert.equal(first.commandCount(), 0, 'unmount disposes the registered commands');
  const second = await mounted();
  try {
    assert.equal(second.commandCount(), 4);
  } finally {
    second.close();
  }
});
test('hook: lens mismatch markers underline only the logical name and always offer an explanation (never "No quick fixes")', async () => {
  const h = await mounted(2, undefined, { logical: true });
  try {
    const issue = {
      tableId: 'a',
      columnIndex: 0,
      columnId: 'a-col',
      status: 'name-mismatch' as const,
      logicalName: '값 a',
      name: 'value_a',
      expectedName: 'val_a',
      cause: 'dictionary' as const,
      termPhysicalName: 'value_a',
      sameNameColumns: 3,
    };
    h.setLens([issue]);
    const [marker] = h.lensMarkers();
    assert.ok(marker.message.includes('erd.dictionaryLens.dictionaryInconsistent'));
    assert.ok(marker.message.includes('"count":"3"'), 'impact count is shown');
    const line = h.model.getLineContent(marker.startLineNumber);
    const token = findColumnNameToken(line)!;
    assert.equal(marker.startColumn, token.startColumn);
    assert.equal(marker.endColumn, token.endColumn, 'underline stops at the name token');
    const actions = h.quickFixes(h.lensMarkers());
    assert.equal(
      actions.length,
      2,
      'dictionary-caused issues offer the term fix and the explanation',
    );
    const fix = actions.find((action) => action.title.includes('erd.quickFix.fixTerm'));
    const detail = actions.find((action) => action.title.includes('showDictionaryDetail'));
    assert.ok(fix && detail);
    h.runCommand(detail.command.id, detail.command.arguments[0] as never);
    assert.equal(h.lensDetails.length, 1);
    assert.equal(h.lensDetails[0].logicalName, '값 a');
    h.runCommand(fix.command.id, fix.command.arguments[0] as never);
    assert.equal(h.termFixes.length, 1);
    assert.equal(h.termFixes[0].logicalName, '값 a');
    assert.equal(h.commits.length, 0, 'the explanation never writes');
  } finally {
    h.close();
  }
});
test('hook: reveal moves the editor to the column line (name token) without writing the document', async () => {
  const h = await mounted(2, undefined, { logical: true });
  try {
    const before = h.model.getValue();
    const ok = h.state().reveal('b', 'b-col');
    assert.equal(ok, true);
    const line =
      h.model
        .getValue()
        .split('\n')
        .findIndex((text) => text.includes('값 b')) + 1;
    assert.deepEqual(Array.from(h.revealed), [line]);
    assert.equal(h.cursorMoves[0].lineNumber, line);
    assert.equal(
      h.cursorMoves[0].column,
      findColumnNameToken(h.model.getLineContent(line))!.startColumn,
    );
    assert.equal(h.focusCount(), 1);
    assert.equal(h.model.getValue(), before);
    assert.equal(h.commits.length, 0);
    assert.equal(h.state().reveal('missing', 'x'), false, 'unknown block is a no-op');
    assert.equal(
      h.state().reveal('b', 'removed-column'),
      false,
      'a removed column is not guessed by index',
    );
    assert.equal(h.focusCount(), 1, 'failed reveals do not move focus');
  } finally {
    h.close();
  }
});
test('hook: physical-name hints carry no hover text (the name is already visible)', async () => {
  const h = await mounted(2, undefined, { logical: true });
  try {
    const hoverTexts = h.model
      .getAllDecorations()
      .map((decoration) => (decoration.options as { hoverMessage?: unknown }).hoverMessage)
      .filter(Boolean);
    assert.equal(hoverTexts.length, 0);
  } finally {
    h.close();
  }
});
test('hook: Quick Fix on dictionary-lens markers: register for unregistered names, explanation for mismatches', async () => {
  const h = await mounted(2, undefined, { logical: true });
  try {
    h.setLens([
      {
        tableId: 'a',
        columnIndex: 0,
        columnId: 'a-col',
        status: 'unregistered',
        cause: 'document' as const,
        sameNameColumns: 1,
        logicalName: '값 a',
        name: 'value_a',
      },
      {
        tableId: 'b',
        columnIndex: 0,
        columnId: 'b-col',
        status: 'name-mismatch',
        cause: 'document' as const,
        sameNameColumns: 1,
        logicalName: '값 b',
        name: 'value_b',
        expectedName: 'val_b',
      },
    ]);
    const actions = h.quickFixes(h.lensMarkers());
    assert.equal(actions.length, 2, 'every lens marker has an action');
    const register = actions.find((action) => action.title.includes('registerTerm'));
    assert.ok(register, 'the unregistered name can be registered');
    assert.deepEqual(Array.from(register.command.arguments), ['값 a']);
    assert.ok(
      actions.some((action) => action.title.includes('showDictionaryDetail')),
      'the mismatch explains itself instead of "No quick fixes"',
    );
  } finally {
    h.close();
  }
});
test('hook: multiline structural replacement keeps text and sets inline diagnostics', async () => {
  const h = await mounted();
  try {
    h.edit('  value_b ::INT\n', '');
    h.tick(200);
    assert.equal(h.commits.length, 0);
    assert.ok(h.markers().length);
    assert.equal(
      h.state().blocks.find((block) => block.base.tableId === 'b')?.state.status,
      'UNSUPPORTED',
    );
  } finally {
    h.close();
  }
});

test('hook: committing a dirty block settles pending remote-only fields before the echo without extra commits', async () => {
  const h = await mounted();
  try {
    h.edit('value_b ::INT', 'value_b ::TEXT');
    h.doc.nodes[1].data.label = 'remote_b';
    h.emit();
    assert.match(h.model.getValue(), /b \{/);
    h.tick(800);
    assert.match(h.model.getValue(), /remote_b \{/);
    assert.match(h.model.getValue(), /value_b ::TEXT/);
    assert.equal(h.commits.length, 1);
    const version = h.model.getVersionId();
    h.emit([h.commits[0].commitId]);
    assert.equal(h.model.getVersionId(), version);
    h.tick(6000);
    assert.equal(h.commits.length, 1);
  } finally {
    h.close();
  }
});

test('hook: multi-block deletion has local undo/redo with ID restoration and defers remote patches safely', async () => {
  const h = await mounted();
  try {
    const original = h.model.getValue();
    h.edit(original, '');
    h.tick(6000);
    assert.equal(h.commits.length, 0);
    assert.ok(h.markers().length);
    assert.equal(h.model.getValue(), '');
    await h.commands.get('erd-unified-editing.undo')!.run({} as editor.ICodeEditor);
    assert.equal(h.model.getValue(), original);
    await h.commands.get('erd-unified-editing.redo')!.run({} as editor.ICodeEditor);
    assert.equal(h.model.getValue(), '');
    h.doc.nodes[0].data.label = 'remote_a';
    h.emit();
    assert.equal(h.model.getValue(), '');
    await h.commands.get('erd-unified-editing.undo')!.run({} as editor.ICodeEditor);
    assert.match(h.model.getValue(), /remote_a \{/);
    assert.match(h.model.getValue(), /value_b ::INT/);
    h.edit('value_b ::INT', 'value_b ::TEXT');
    h.tick(800);
    assert.equal(h.commits.length, 1);
    assert.equal(h.commits[0].tableId, 'b');
    assert.equal(h.commits[0].patches[0].target, 'column');
    const patch = h.commits[0].patches[0];
    if (patch.target === 'column') assert.equal(patch.columnId, 'b-col');
  } finally {
    h.close();
  }
});

test('hook: undo of a deleted column line restores its ID decoration range', async () => {
  const h = await mounted();
  try {
    h.edit('  value_b ::INT\n', '');
    h.tick(200);
    await h.commands.get('erd-unified-editing.undo')!.run({} as editor.ICodeEditor);
    const columns = h.model
      .getAllDecorations()
      .filter((item) => item.options.className?.startsWith('erd-projection-column-'));
    assert.equal(
      columns.some((item) => h.model.getValueInRange(item.range).includes('value_b ::INT')),
      true,
    );
  } finally {
    h.close();
  }
});

test('hook: pagehide writes nothing and BFCache pageshow reparses retained text', async () => {
  const h = await mounted();
  try {
    h.edit('value_b ::INT', 'value_b ::TEXT');
    h.event('pagehide');
    h.tick(6000);
    assert.equal(h.commits.length, 0);
    assert.match(h.model.getValue(), /value_b ::TEXT/);
    assert.equal(
      h.state().blocks.find((block) => block.base.tableId === 'b')?.state.status,
      'BLOCKED',
    );
    h.event('pageshow');
    h.tick(800);
    assert.equal(h.commits.length, 1);
  } finally {
    h.close();
  }
});

test('hook: real TextModel native undo after shifted remote patch routes to document history', async () => {
  const h = await mounted();
  try {
    h.edit('value_b ::INT', 'value_b ::TEXT');
    h.tick(800);
    h.emit([h.commits[0].commitId]);
    h.doc.nodes[0].data.label = 'a_much_longer_remote_name';
    h.emit();
    const text = h.model.getValue();
    await h.model.undo();
    assert.equal(h.model.getValue(), text);
    assert.equal(h.undoCount(), 1);
  } finally {
    h.close();
  }
});
for (const inputType of ['historyUndo', 'historyRedo'])
  test(`hook: beforeinput ${inputType} is prevented and uses local router`, async () => {
    const h = await mounted();
    try {
      h.edit('value_b ::INT', 'value_b ::TEXT');
      if (inputType === 'historyRedo') await h.model.undo();
      const event = new Event('beforeinput', { cancelable: true });
      Object.defineProperty(event, 'inputType', { value: inputType });
      Object.defineProperty(event, 'target', {
        value: {
          tagName: 'TEXTAREA',
          matches: (selector: string) => selector === 'textarea.inputarea',
        },
      });
      h.dom.dispatchEvent(event);
      assert.equal(event.defaultPrevented, true);
      assert.match(
        h.model.getValue(),
        inputType === 'historyUndo' ? /value_b ::INT/ : /value_b ::TEXT/,
      );
      assert.equal(h.undoCount(), 0);
    } finally {
      h.close();
    }
  });
for (const [key, shiftKey, metaKey] of [
  ['z', false, false],
  ['z', false, true],
  ['z', true, false],
  ['z', true, true],
  ['y', false, false],
] as const)
  test(`hook: keyboard ${metaKey ? 'Cmd' : 'Ctrl'} ${shiftKey ? 'Shift' : ''} ${key}`, async () => {
    const h = await mounted();
    try {
      h.edit('value_b ::INT', 'value_b ::TEXT');
      const redo = shiftKey || key === 'y';
      if (redo) await h.model.undo();
      const event = new Event('keydown', { cancelable: true });
      Object.assign(event, { key, shiftKey, metaKey, ctrlKey: !metaKey, altKey: false });
      Object.defineProperty(event, 'target', {
        value: {
          tagName: 'TEXTAREA',
          matches: (selector: string) => selector === 'textarea.inputarea',
        },
      });
      h.dom.dispatchEvent(event);
      assert.equal(event.defaultPrevented, true);
      assert.match(h.model.getValue(), redo ? /value_b ::TEXT/ : /value_b ::INT/);
    } finally {
      h.close();
    }
  });
test('hook: context menu actions share the history router', async () => {
  const h = await mounted();
  try {
    h.edit('value_b ::INT', 'value_b ::TEXT');
    const undo = h.commands.get('erd-unified-editing.undo')!;
    assert.equal(undo.contextMenuGroupId, '1_modification');
    await undo.run({} as editor.ICodeEditor);
    assert.match(h.model.getValue(), /value_b ::INT/);
    await h.commands.get('erd-unified-editing.redo')!.run({} as editor.ICodeEditor);
    assert.match(h.model.getValue(), /value_b ::TEXT/);
  } finally {
    h.close();
  }
});

test('hook: merged duplicate physical names mark all affected column lines', async () => {
  const h = await mounted();
  try {
    h.doc.nodes[0].data.columns.push({
      id: 'second',
      name: 'value_a',
      type: 'TEXT',
      nullable: true,
    });
    h.emit();
    assert.equal(h.markers().length, 2);
    assert.ok(h.markers().every((marker) => marker.message.includes('duplicateColumnNames')));
    assert.equal(new Set(h.markers().map((marker) => marker.startLineNumber)).size, 2);
  } finally {
    h.close();
  }
});

test('hook: ordinary keystroke reads no full text and only the changed block columns', async () => {
  const h = await mounted(200);
  try {
    let fullReads = 0,
      rangeReads = 0,
      fullStateReads = 0;
    const values = h.controller().blocks.values.bind(h.controller().blocks);
    h.controller().blocks.values = () => {
      fullStateReads++;
      return values();
    };
    const getValue = h.model.getValue.bind(h.model);
    const getRange = h.model.getValueInRange.bind(h.model);
    h.model.getValue = (...args) => {
      fullReads++;
      return getValue(...args);
    };
    h.model.getValueInRange = (...args) => {
      rangeReads++;
      return getRange(...args);
    };
    h.edit('value_b ::INT', 'value_b ::TEXT');
    assert.equal(fullReads, 1); // 입력을 만드는 테스트 코드의 getValue 한 번뿐이다.
    assert.equal(fullStateReads, 0);
    assert.equal(rangeReads, 2); // Monaco의 텍스트 undo 기록용 부분 읽기 한 번을 포함한다.
  } finally {
    h.close();
  }
});
for (const size of [200, 500])
  test(`hook: complete node keystroke handler S${size} p95 <= 2ms`, async (t) => {
    const h = await mounted(size);
    try {
      const at = h.model.getValue().indexOf('value_b ::INT') + 'value_b ::IN'.length;
      const start = h.model.getPositionAt(at),
        end = h.model.getPositionAt(at + 1);
      const range = {
        startLineNumber: start.lineNumber,
        startColumn: start.column,
        endLineNumber: end.lineNumber,
        endColumn: end.column,
      };
      const samples: number[] = [];
      for (let i = 0; i < 280; i++) {
        const begin = performance.now();
        h.model.applyEdits([{ range, text: i % 2 ? 'T' : 'X' }]);
        if (i >= 30) samples.push(performance.now() - begin);
      }
      samples.sort((a, b) => a - b);
      t.diagnostic(
        `complete hook S${size} p50=${samples[125].toFixed(3)}ms p95=${samples[237].toFixed(3)}ms`,
      );
      assert.ok(samples[237] <= 2, `p95=${samples[237]}ms`);
    } finally {
      h.close();
    }
  });

test('hook: structural undo after incremental edits restores updated text and column ID ranges', async () => {
  const h = await mounted();
  try {
    h.edit('value_b ::INT', 'value_b ::BIGINT');
    const text = h.model.getValue();
    h.model.applyEdits([{ range: h.model.getFullModelRange(), text: '' }]);
    await h.model.undo();
    assert.equal(h.model.getValue(), text);
    assert.equal(h.commits.length, 0);
    const columns = h.model
      .getAllDecorations()
      .filter((item) => item.options.className?.startsWith('erd-projection-column-'));
    assert.ok(
      columns.some((item) => h.model.getValueInRange(item.range).includes('value_b ::BIGINT')),
    );
  } finally {
    h.close();
  }
});

test('hook: multiple edits inside one block avoid full text collection', async () => {
  const h = await mounted();
  try {
    const text = h.model.getValue();
    // 이름 변경은 연결·미등록 보류 대상이므로 한 블록 안의 타입 교체와 PK 옵션 추가를 함께 편집한다.
    const typeAt = text.indexOf('::INT', text.indexOf('value_b')) + 2;
    const edits = [
      { at: typeAt, length: 'INT'.length, text: 'BIGINT' },
      { at: typeAt + 'INT'.length, length: 0, text: ' [PK]' },
    ].map(({ at, length, text: inserted }) => {
      const start = h.model.getPositionAt(at),
        end = h.model.getPositionAt(at + length);
      return {
        range: {
          startLineNumber: start.lineNumber,
          startColumn: start.column,
          endLineNumber: end.lineNumber,
          endColumn: end.column,
        },
        text: inserted,
      };
    });
    let reads = 0;
    const getValue = h.model.getValue.bind(h.model);
    h.model.getValue = (...args) => {
      reads++;
      return getValue(...args);
    };
    h.model.applyEdits(edits);
    assert.equal(reads, 0);
    h.tick(800);
    assert.equal(h.commits.length, 1);
    assert.equal(h.doc.nodes[1].data.columns[0].type, 'BIGINT');
    assert.equal(h.doc.nodes[1].data.columns[0].pk, true);
  } finally {
    h.close();
  }
});

/** 저널 통합 테스트에 쓰는 localStorage 호환 저장소. */
function recoveryStorage(): RecoveryStorage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    key: (i) => [...data.keys()][i] ?? null,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

test('hook recovery: debounce, pagehide flush, reload banner, discard and no document writes', async () => {
  const storage = recoveryStorage();
  const first = await mounted(2, storage);
  first.edit('value_b ::INT', 'value_b ::?');
  first.tick(499);
  assert.equal(first.journal!.read().length, 0);
  first.tick(1);
  assert.equal(first.journal!.read().length, 1);
  first.edit('value_b ::?', 'value_b ::??');
  first.event('pagehide');
  assert.match(first.journal!.read()[0].text, /::\?\?/);
  assert.equal(first.commits.length, 0);
  first.close();
  const second = await mounted(2, storage);
  try {
    assert.match(second.model.getValue(), /value_b ::\?\?/);
    assert.equal(second.state().recoveredCount, 1);
    second.tick(6000);
    assert.equal(second.commits.length, 0);
    second.state().discardRecovered();
    assert.equal(second.state().recoveredCount, 0);
    assert.match(second.model.getValue(), /value_b ::INT/);
    assert.equal(second.journal!.read().length, 0);
  } finally {
    second.close();
  }
});

test('hook recovery: hidden/unmount flush; success and revert delete journal; logout cannot repopulate', async () => {
  const storage = recoveryStorage();
  const h = await mounted(2, storage);
  h.edit('value_b ::INT', 'value_b ::TEXT');
  h.event('visibilitychange');
  assert.equal(h.journal!.read().length, 1);
  h.tick(800);
  assert.equal(h.commits.length, 1);
  assert.equal(h.journal!.read().length, 0);
  h.edit('value_a ::INT', 'value_a ::TEXT');
  h.tick(500);
  assert.equal(h.journal!.read().length, 1);
  h.edit('value_a ::TEXT', 'value_a ::INT');
  assert.equal(h.journal!.read().length, 0);
  h.edit('value_a ::INT', 'value_a ::?');
  h.close();
  assert.match(h.journal!.read()[0].text, /::\?/);
  const next = await mounted(2, storage);
  next.edit('value_a ::?', 'value_a ::??');
  next.logout();
  next.event('pagehide');
  next.close();
  assert.equal(storage.length, 0);
});

test('hook recovery: second tab skips live dirty owner and cannot duplicate its commit', async () => {
  const storage = recoveryStorage();
  const first = await mounted(2, storage);
  first.edit('value_b ::INT', 'value_b ::TEXT');
  first.tick(500);
  const second = await mounted(2, storage);
  try {
    assert.equal(second.state().recoveredCount, 0);
    assert.match(second.model.getValue(), /value_b ::INT/);
    first.tick(300);
    second.tick(1000);
    assert.equal(first.commits.length, 1);
    assert.equal(second.commits.length, 0);
  } finally {
    first.close();
    second.close();
  }
});

test('hook recovery: restored valid edit uses normal idle flow and clears banner on success', async () => {
  const storage = recoveryStorage();
  const first = await mounted(2, storage);
  first.edit('value_b ::INT', 'value_b ::TEXT');
  first.event('pagehide');
  first.close();
  const second = await mounted(2, storage);
  try {
    assert.equal(second.state().recoveredCount, 1);
    assert.equal(second.commits.length, 0);
    second.tick(799);
    assert.equal(second.commits.length, 0);
    second.tick(1);
    assert.equal(second.commits.length, 1);
    assert.equal(second.state().recoveredCount, 0);
    assert.equal(second.journal!.read().length, 0);
  } finally {
    second.close();
  }
});

test('hook recovery: BFCache release reacquires ownership before resuming normal commit', async () => {
  const h = await mounted(2, recoveryStorage());
  try {
    h.edit('value_b ::INT', 'value_b ::TEXT');
    h.event('pagehide');
    h.tick(6000);
    assert.equal(h.commits.length, 0);
    h.event('pageshow');
    h.tick(800);
    assert.equal(h.commits.length, 1);
    assert.equal(h.journal!.read().length, 0);
  } finally {
    h.close();
  }
});

for (const input of ['find', 'replace', 'other textarea'])
  for (const direction of ['undo', 'redo'] as const)
    for (const type of ['keydown', 'beforeinput'])
      test(`hook: ${input} ${type} ${direction} keeps native input history`, async () => {
        const h = await mounted();
        try {
          const event = new Event(type, { cancelable: true });
          Object.assign(event, {
            key: direction === 'undo' ? 'z' : 'y',
            ctrlKey: true,
            inputType: direction === 'undo' ? 'historyUndo' : 'historyRedo',
          });
          Object.defineProperty(event, 'target', {
            value: {
              tagName: input === 'other textarea' ? 'TEXTAREA' : 'INPUT',
              matches: () => false,
            },
          });
          h.dom.dispatchEvent(event);
          assert.equal(event.defaultPrevented, false);
          assert.equal(h.undoCount(), 0);
          assert.equal(h.redoCount(), 0);
        } finally {
          h.close();
        }
      });

test('hook: CLEAN editor text Control+z still routes to document history', async () => {
  const h = await mounted();
  try {
    const event = new Event('keydown', { cancelable: true });
    Object.assign(event, { key: 'z', ctrlKey: true });
    Object.defineProperty(event, 'target', {
      value: { tagName: 'TEXTAREA', matches: () => true },
    });
    h.dom.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    assert.equal(h.undoCount(), 1);
  } finally {
    h.close();
  }
});
