/**
 * 리뷰 3 항목 3·4: 규칙 D를 도착 순서와 무관하게 적용하고, 미리보기 위치를 dev처럼 복원한다.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import {
  hasSharedDraftText,
  resolveSharedDraftRestore,
} from '../../src/lib/shared-draft-restore-source.js';
import type { CodeModeSharedDraftSnapshot } from '../../src/lib/code-mode-shared-draft.js';
import type { SharedSchemaDraftSnapshot } from '../../src/lib/shared-schema-draft.js';

const TEXT = 'Table 주문 {\n  번호 // 주석\n}';

/**
 * 원문 초안. @param patch 덮어쓸 필드 @returns 스냅샷
 */
function legacy(patch: Partial<CodeModeSharedDraftSnapshot> = {}): CodeModeSharedDraftSnapshot {
  return {
    text: TEXT,
    baselineRevision: 'r1',
    isIntentionalBlank: false,
    isConfirmedBlank: false,
    graph: null,
    updatedAt: 10,
    ...patch,
  } as CodeModeSharedDraftSnapshot;
}

/**
 * 구조 초안. @param patch 덮어쓸 필드 @returns 스냅샷
 */
function structure(patch: Partial<SharedSchemaDraftSnapshot> = {}): SharedSchemaDraftSnapshot {
  return {
    mode: 'dsl',
    baselineRevision: 'r1',
    schemaHash: 'h',
    tables: [{ name: '주문', logicalTableName: '주문', columns: [] }],
    relations: [],
    positions: {},
    isIntentionalBlank: false,
    isConfirmedBlank: false,
    updatedAt: 10,
    ...patch,
  };
}

test('항목 3: 원문과 구조가 함께(또는 어떤 순서로) 와도 원문이 있으면 항상 원문을 복원한다', () => {
  for (const updatedAt of [5, 10, 20]) {
    const restore = resolveSharedDraftRestore(legacy(), structure({ updatedAt }));
    assert.equal(restore.source, 'text');
    assert.equal(restore.source === 'text' && restore.text, TEXT, '주석 유지, :번호형 추가 없음');
  }
});

test('항목 3: 원문 없이 구형 미리보기 그래프만 있으면 유효한 구조 초안으로 복원한다 (빈 편집기 아님)', () => {
  const graphOnly = legacy({
    text: '',
    graph: { nodes: [{ id: 'n', position: { x: 1, y: 2 } }], edges: [] },
  } as unknown as Partial<CodeModeSharedDraftSnapshot>);
  assert.equal(hasSharedDraftText(graphOnly), false);
  assert.equal(resolveSharedDraftRestore(graphOnly, structure()).source, 'structure');
  assert.equal(resolveSharedDraftRestore(graphOnly, null).source, null);
  // 확인된 비우기는 원문이다
  assert.equal(
    resolveSharedDraftRestore(
      legacy({ text: '', isIntentionalBlank: true, isConfirmedBlank: true }),
      structure(),
    ).source,
    'text',
  );
});

test('항목 4: 같은 원문 + 더 최신 구조 좌표면 구조 좌표를, 원문이 더 최신이면 원문 그래프 좌표를 전달한다 (dev)', () => {
  const newerStructure = resolveSharedDraftRestore(
    legacy({ updatedAt: 10 }),
    structure({ updatedAt: 20, positions: { 'preview-table:주문': { x: 420, y: 180 } } }),
  );
  assert.deepEqual(newerStructure.source === 'text' && newerStructure.positions, {
    'preview-table:주문': { x: 420, y: 180 },
  });
  const newerLegacy = resolveSharedDraftRestore(
    legacy({
      updatedAt: 30,
      graph: { nodes: [{ id: 'preview-table:주문', position: { x: 7, y: 8 } }], edges: [] },
    } as unknown as Partial<CodeModeSharedDraftSnapshot>),
    structure({ updatedAt: 20, positions: { 'preview-table:주문': { x: 420, y: 180 } } }),
  );
  assert.deepEqual(newerLegacy.source === 'text' && newerLegacy.positions, {
    'preview-table:주문': { x: 7, y: 8 },
  });
});

test('항목 3·4: 패널의 초기·늦은 복원이 같은 판정을 쓰고, 늦은 복원은 한 효과에서 원문을 우선한다', () => {
  const panel = readFileSync('src/components/erd/DslCodeEditorPanel.tsx', 'utf8');
  assert.equal((panel.match(/resolveSharedDraftRestore\(/g) ?? []).length, 2);
  assert.match(panel, /const shouldPreferLegacySharedDraft = restore\.source === 'text';/);
  assert.match(panel, /onPreviewPositionOverridesChange\?\.\(restorePositions\)/);
  assert.match(panel, /onPreviewPositionOverridesChange\?\.\(restore\.positions\)/);
  // 구조 재생성으로 보인 텍스트도 나중에 원문이 오면 원문으로 바꾼다
  assert.match(panel, /source !== 'generated' && source !== 'shared-structure'/);
  assert.doesNotMatch(panel, /migratedLegacySharedDraft\?\.positions \?\? \{\}/);
});

test('리뷰 5 항목 1: 생성문과 같은 구조가 먼저 와도 복원 상태를 확정하지 않아, 뒤이은 더 최신 원문(주석)을 편집 전이면 복원한다', () => {
  const panel = readFileSync('src/components/erd/DslCodeEditorPanel.tsx', 'utf8');
  const late = panel.slice(panel.indexOf('늦게 도착한 공유 초안 (규칙 D'));
  const branchStart = late.indexOf('if (currentText === nextText) {');
  const equalBranch = late.slice(branchStart, late.indexOf('return;', branchStart));
  assert.match(
    equalBranch,
    /draftHydrationSourceRef\.current =\s*restore\.source === 'text' \? 'shared' : 'shared-structure';/,
  );
  assert.match(
    equalBranch,
    /structureHydratedTextRef\.current = restore\.source === 'text' \? null : currentText;/,
  );
  // 'shared-structure' 상태는 원문이 오면 원문으로 바뀐다(규칙 D)
  assert.match(late, /source === 'shared-structure' && restore\.source !== 'text'/);
});
