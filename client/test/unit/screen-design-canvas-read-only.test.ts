import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { sourceHookHarness } from '../helpers/source-hook-harness.js';

type ElementProps = Record<string, unknown> & { children?: ReactNode };

function findElement(
  tree: ReactNode,
  predicate: (element: ReactElement<ElementProps>) => boolean,
): ReactElement<ElementProps> | undefined {
  if (!isValidElement<ElementProps>(tree)) return undefined;
  if (predicate(tree)) return tree;

  for (const child of Children.toArray(tree.props.children)) {
    const match = findElement(child, predicate);
    if (match) return match;
  }
}

function canvasHarness() {
  const h = sourceHookHarness('src/pages/screendesign/ScreenDesignCanvas.tsx', {
    'react-konva': {
      Group: 'group',
      Layer: 'layer',
      Rect: 'rect',
      Stage: 'stage',
      Transformer: 'transformer',
    },
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
  });
  const Canvas = h.exports.default as (props: object) => ReactNode;
  const selections: string[] = [];
  const updates: object[] = [];
  const pans: object[] = [];
  let stoppedTransforms = 0;
  const transformerRef = { current: { stopTransform: () => stoppedTransforms++ } };
  const render = (canEdit: boolean) =>
    h.render(() =>
      Canvas({
        canEdit,
        collaborationReady: true,
        selectedScreen: { width: 800, height: 600 },
        currentInstances: [{ id: 'box', x: 10, y: 20, width: 100, height: 60 }],
        selectedInstanceId: 'box',
        palette: {},
        stageSize: { width: 800, height: 600 },
        viewport: { x: 0, y: 0, zoom: 1 },
        gridLines: [],
        onCanvasPan: (event: object) => pans.push(event),
        onCanvasWheel: () => undefined,
        onSelectInstance: (id: string) => selections.push(id),
        onUpdateInstance: (_id: string, updated: object) => updates.push(updated),
        transformerRef,
      }),
    );

  return { h, render, selections, pans, stoppedTransforms: () => stoppedTransforms, updates };
}

test('read-only canvas keeps selection, pan and zoom while disabling instance drag and resize', () => {
  const { render, selections, pans } = canvasHarness();
  const tree = render(false);
  const instance = findElement(tree, ({ props }) => props.name === 'screen-design-instance')!;
  const viewport = findElement(tree, ({ props }) => props.scaleX === 1)!;
  const stage = findElement(tree, ({ type }) => type === 'stage')!;
  const transformer = findElement(tree, ({ type }) => type === 'transformer')!;

  assert.equal(instance.props.draggable, false);
  assert.equal(transformer.props.resizeEnabled, false);
  assert.equal(viewport.props.draggable, true);
  const move = viewport.props.onDragMove as (event: object) => void;
  const viewportNode = {};
  move({ target: {}, currentTarget: viewportNode });
  assert.equal(pans.length, 0, 'child gestures do not pan the viewport');
  move({ target: viewportNode, currentTarget: viewportNode });
  assert.equal(pans.length, 1);
  assert.equal(typeof stage.props.onWheel, 'function');
  (instance.props.onMouseDown as (event: object) => void)({});
  assert.deepEqual(selections, ['box']);
});

test('a drag ending during permission loss restores position without committing', () => {
  const { render, updates } = canvasHarness();
  const tree = render(true);
  const instance = findElement(tree, ({ props }) => props.name === 'screen-design-instance')!;
  let position = { x: 70, y: 80 };
  const event = {
    // Konva may emit dragend as soon as the draggable attribute is cleared.
    target: {
      draggable: () => false,
      position: (restored: typeof position) => {
        position = restored;
      },
      x: () => position.x,
      y: () => position.y,
    },
  };
  (instance.props.onDragEnd as (event: object) => void)(event);
  assert.deepEqual(updates, []);
  assert.deepEqual({ ...position }, { x: 10, y: 20 });
});

test('losing write readiness cancels a transform and restores the instance geometry', () => {
  const { h, render, stoppedTransforms, updates } = canvasHarness();
  render(true);
  h.runEffects();
  assert.equal(stoppedTransforms(), 0);
  const tree = render(false);
  const instance = findElement(tree, ({ props }) => props.name === 'screen-design-instance')!;
  h.runEffects();
  assert.equal(stoppedTransforms(), 1);

  let position = { x: 2, y: 4 };
  let scale = { x: 1.3, y: 1.5 };
  const event = {
    target: {
      position: (value: typeof position) => {
        position = value;
      },
      scale: (value: typeof scale) => {
        scale = value;
      },
    },
  };
  (instance.props.onTransformEnd as (event: object) => void)(event);
  assert.deepEqual(updates, []);
  assert.deepEqual({ ...position }, { x: 10, y: 20 });
  assert.deepEqual({ ...scale }, { x: 1, y: 1 });
});

function screenControlsHarness(componentName: string) {
  const h = sourceHookHarness(`src/pages/screendesign/${componentName}.tsx`, {
    button: { Button: 'button' },
    input: { Input: 'input' },
    label: { Label: 'label' },
    dialog: {
      Dialog: 'dialog',
      DialogContent: 'div',
      DialogHeader: 'div',
      DialogDescription: 'div',
      DialogFooter: 'div',
      DialogTitle: 'div',
    },
    select: { Select: 'select', SelectTrigger: 'button', SelectItem: 'option' },
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    'screen-design-labels': {
      resolveScreenDesignLibraryCategoryLabel: () => 'Widgets',
      resolveScreenDesignLibraryItemLabel: (_t: unknown, item: { name: string }) => item.name,
      resolveScreenDesignInstanceLabel: () => 'Widget',
      resolveScreenDesignMasterDefaultLabel: () => 'Default widget',
    },
  });
  const Component = h.exports.default as (props: object) => ReactNode;
  const render = (props: object) => h.render(() => Component(props));
  return { h, render };
}

function buttonWithLabel(tree: ReactNode, label: string) {
  return findElement(
    tree,
    ({ props, type }) =>
      type === 'button' &&
      (props['aria-label'] === label || Children.toArray(props.children).includes(label)),
  )!;
}

function byTestId(tree: ReactNode, id: string) {
  return findElement(tree, ({ props }) => props['data-testid'] === id)!;
}

test('read-only library preserves selection and locks screen and master mutations', () => {
  const { h, render } = screenControlsHarness('ScreenDesignLibrary');
  const selections: string[] = [];
  const fixture = {
    canEdit: false,
    screens: [
      { id: 'one', name: 'Screen one' },
      { id: 'two', name: 'Screen two' },
    ],
    screenInstanceCounts: new Map(),
    groupedLibraryItems: [['widgets', [{ id: 'custom', name: 'Custom master', preset: false }]]],
    onSelectScreen: (id: string) => selections.push(id),
  };
  const tree = render(fixture);
  assert.equal(buttonWithLabel(tree, 'screenSpec.screenList.add').props.disabled, true);
  const card = byTestId(tree, 'screen-spec-screen-card-one');
  for (const key of ['moveDown', 'delete']) {
    assert.equal(buttonWithLabel(card, `screenSpec.screenList.${key}`).props.disabled, true);
  }
  const screen = findElement(
    card,
    ({ type, props }) => type === 'button' && props.type === 'button',
  )!;
  (screen.props.onClick as () => void)();
  assert.deepEqual(selections, ['one']);
  assert.equal(byTestId(tree, 'screen-spec-master-create').props.disabled, true);
  const item = byTestId(tree, 'screen-spec-library-item-custom');
  assert.equal(item.props.draggable, false);
  (item.props.onClick as () => void)();
  render(fixture);
  h.runEffects();
  const selected = render(fixture);
  assert.equal(byTestId(selected, 'screen-spec-master-label-input').props.readOnly, true);
  assert.equal(byTestId(selected, 'screen-spec-master-label-input').props.value, 'Custom master');
  assert.equal(byTestId(selected, 'screen-spec-master-color-input').props.disabled, true);
  assert.equal(
    buttonWithLabel(selected, 'screenSpec.library.action.deleteMaster').props.disabled,
    true,
  );
});

test('permission loss closes a master creation dialog and clears its draft', () => {
  const { h, render } = screenControlsHarness('ScreenDesignLibrary');
  let creations = 0;
  const fixture = {
    screens: [],
    groupedLibraryItems: [],
    onAddMaster: () => {
      creations++;
    },
  };
  const editable = render({ ...fixture, canEdit: true });
  (byTestId(editable, 'screen-spec-master-create').props.onClick as () => void)();
  const nameInput = (tree: ReactNode) =>
    findElement(tree, ({ props }) => props.id === 'screen-spec-new-master-name')!;
  const open = render({ ...fixture, canEdit: true });
  (nameInput(open).props.onChange as (event: object) => void)({ target: { value: 'Draft' } });
  const viewer = render({ ...fixture, canEdit: false });
  assert.equal(findElement(viewer, ({ type }) => type === 'dialog')!.props.open, false);
  const form = findElement(viewer, ({ type }) => type === 'form')!;
  (form.props.onSubmit as (event: object) => void)({ preventDefault() {} });
  assert.equal(creations, 0);
  h.runEffects();
  const regained = render({ ...fixture, canEdit: true });
  assert.equal(findElement(regained, ({ type }) => type === 'dialog')!.props.open, false);
  assert.equal(nameInput(regained).props.value, '');
});

test('inspector shows committed values and keeps selection on permission loss', () => {
  const { render } = screenControlsHarness('ScreenDesignInspector');
  const calls: string[] = [];
  const fixture = {
    selectedScreen: { id: 'one', name: 'Screen one' },
    selectedInstance: { id: 'box', label: 'Committed', overrideState: { label: true } },
    activeFramePreset: { id: 'desktop' },
    viewport: { x: 0, y: 0, zoom: 1 },
    onRenameScreen: () => calls.push('rename'),
    updateInstance: () => calls.push('update'),
    deleteInstance: () => calls.push('delete'),
    clearSelection: () => calls.push('deselect'),
  };
  const editable = render({ ...fixture, canEdit: true });
  for (const id of ['screen-spec-screen-name-input', 'screen-spec-instance-label-input']) {
    (byTestId(editable, id).props.onChange as (event: object) => void)({
      target: { value: 'Draft' },
    });
  }
  const viewer = render({ ...fixture, canEdit: false });
  const screenName = byTestId(viewer, 'screen-spec-screen-name-input');
  const instanceName = byTestId(viewer, 'screen-spec-instance-label-input');
  assert.equal(screenName.props.readOnly, true);
  assert.equal(screenName.props.value, 'Screen one');
  assert.equal(instanceName.props.readOnly, true);
  assert.equal(instanceName.props.value, 'Committed');
  (screenName.props.onBlur as () => void)();
  (instanceName.props.onBlur as (event: object) => void)({ relatedTarget: null });
  assert.equal(byTestId(viewer, 'screen-spec-instance-x-input').props.readOnly, true);
  for (const key of ['resetLabel', 'bringToFront', 'deleteSelection']) {
    assert.equal(buttonWithLabel(viewer, `screenSpec.inspector.${key}`).props.disabled, true);
  }
  assert.deepEqual(calls, []);
});

test('read-only keyboard shortcuts keep selection and screen navigation without write commands', () => {
  const registered = new Map<string, { enabled: boolean; handle: (event: object) => void }>();
  const h = sourceHookHarness('src/pages/screendesign/use-screen-design-hotkeys.ts', {
    'canvas-history': { isTextInputLikeTarget: () => false },
    'screen-design': {
      SCREEN_DESIGN_HOTKEY_CYCLE_INSTANCE_SELECTION: 'tab',
      SCREEN_DESIGN_HOTKEY_DELETE_INSTANCE: 'delete',
      SCREEN_DESIGN_HOTKEY_MOVE_INSTANCE: 'right',
      SCREEN_DESIGN_HOTKEY_NEXT_SCREEN: 'next',
      SCREEN_DESIGN_HOTKEY_PREVIOUS_SCREEN: 'prev',
    },
    'react-hotkeys-hook': {
      useHotkeys: (
        key: string,
        handle: (event: object) => void,
        { enabled }: { enabled: boolean },
      ) => registered.set(key, { enabled, handle }),
    },
  });
  const useHotkeys = h.exports.useScreenDesignHotkeys as (params: object) => void;
  const calls: unknown[] = [];
  const fixture = {
    canEdit: false,
    selectedInstanceId: 'one',
    selectedInstance: { id: 'one', x: 0, y: 0 },
    currentInstances: [{ id: 'one' }, { id: 'two' }],
    screenCount: 2,
    deleteInstance: () => calls.push('delete'),
    updateInstance: () => calls.push('update'),
    setSelectedInstanceId: (id: string | null) => calls.push(id),
    navigateScreenByOffset: (offset: number) => calls.push(offset),
  };
  h.render(() => useHotkeys(fixture));
  const event = { key: 'ArrowRight', preventDefault() {} };
  for (const key of ['delete', 'right']) {
    assert.equal(registered.get(key)?.enabled, false);
    registered.get(key)?.handle(event);
  }
  for (const key of ['tab', 'next', 'prev']) {
    assert.equal(registered.get(key)?.enabled, true);
    registered.get(key)?.handle(event);
  }
  assert.deepEqual(calls, ['two', 1, -1]);
});

function recoveryNoticeHarness() {
  const h = sourceHookHarness('src/components/collaboration/DocumentRecoveryNotice.tsx', {
    button: { Button: 'button' },
    utils: { cn: () => '' },
    'react-i18next': {
      useTranslation: () => ({ t: (key: string) => key, i18n: { resolvedLanguage: 'en' } }),
    },
  });
  const Notice = h.exports.DocumentRecoveryNotice as (props: object) => ReactNode;
  const serverDownloads: string[] = [];
  return {
    serverDownloads,
    render: (
      mode: 'markdown' | 'screen-spec',
      content: string | null,
      hasLiveDocument: boolean,
      hasPreviewCopy = hasLiveDocument,
    ) =>
      h.render(() =>
        Notice({
          mode,
          hasLiveDocument,
          hasPreviewCopy,
          serverCopy: { status: 'ready', content, checkedAt: 0 },
          onDownloadPreview: () => undefined,
          onDownloadServerCopy: (bytes: string) => serverDownloads.push(bytes),
          onRetryServerCopy: () => undefined,
        }),
      ),
  };
}

test('screen recovery with null server content offers only available screen projections', () => {
  const { render, serverDownloads } = recoveryNoticeHarness();
  for (const [openTab, hasProjection] of [
    [true, true],
    [false, true],
    [false, false],
  ]) {
    const tree = render('screen-spec', null, openTab, hasProjection);
    const status = findElement(tree, ({ props }) => props.role === 'status')!;
    assert.equal(status.props.children, 'documentRecovery.serverCopyMissingAt');
    assert.equal(
      findElement(tree, ({ props }) => props.children === 'documentRecovery.downloadServerCopy'),
      undefined,
    );
    const projectionLabel = openTab
      ? 'documentRecovery.downloadTabProjection'
      : 'documentRecovery.downloadEarlierProjection';
    const projection = findElement(
      tree,
      ({ type, props }) => type === 'button' && props.children === projectionLabel,
    );
    assert.equal(Boolean(projection), hasProjection);
    assert.equal(
      Boolean(
        findElement(
          tree,
          ({ props }) => props.children === 'documentRecovery.projectionDescription',
        ),
      ),
      hasProjection,
    );
    if (!hasProjection) {
      assert.ok(
        findElement(tree, ({ props }) => props.children === 'documentRecovery.previewUnavailable'),
      );
    }
  }
  assert.deepEqual(serverDownloads, []);
});

test('Markdown distinguishes missing stored content from an intentionally empty saved body', () => {
  const { render, serverDownloads } = recoveryNoticeHarness();
  const missing = render('markdown', null, false);
  const missingStatus = findElement(missing, ({ props }) => props.role === 'status')!;
  assert.equal(missingStatus.props.children, 'documentRecovery.serverCopyMissingAt');
  assert.equal(
    findElement(missing, ({ props }) => props.children === 'documentRecovery.downloadServerCopy'),
    undefined,
  );

  const empty = render('markdown', '', false);
  const emptyStatus = findElement(empty, ({ props }) => props.role === 'status')!;
  assert.equal(emptyStatus.props.children, 'documentRecovery.serverReadAt');
  const download = findElement(
    empty,
    ({ type, props }) =>
      type === 'button' && props.children === 'documentRecovery.downloadServerCopy',
  );
  assert.ok(download);
  (download.props.onClick as () => void)();
  assert.deepEqual(serverDownloads, ['']);
});
