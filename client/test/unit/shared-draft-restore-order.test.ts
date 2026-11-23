/**
 * 리뷰 3 항목 3·4: 규칙 D를 도착 순서와 무관하게 적용하고, 미리보기 위치를 dev처럼 복원한다.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import {
  decideLateDraftRestore,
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
  // 늦은 복원 판정은 순수 함수 한 곳(decideLateDraftRestore)에서 한다
  assert.match(panel, /decideLateDraftRestore\(\{/);
  assert.doesNotMatch(panel, /migratedLegacySharedDraft\?\.positions \?\? \{\}/);
});

/**
 * 패널의 늦은 복원을 초안 도착 순서대로 재생한다 (판정은 실제 decideLateDraftRestore, 텍스트 생성은 단순화).
 *
 * @param generated 처음 보인 생성문
 * @param arrivals  도착하는 [원문 초안, 구조 초안] 목록
 * @param structureText 구조 초안에서 재생성되는 텍스트
 * @returns 최종 편집기 텍스트
 */
function replay(
  generated: string,
  arrivals: [CodeModeSharedDraftSnapshot | null, SharedSchemaDraftSnapshot | null][],
  structureText: (snapshot: SharedSchemaDraftSnapshot) => string,
): string {
  let hydratedFrom: 'generated' | 'shared' | 'shared-structure' = 'generated';
  let shownText: string | null = generated;
  let current = generated;
  for (const [legacyDraft, structureDraft] of arrivals) {
    const restore = resolveSharedDraftRestore(legacyDraft, structureDraft);
    if (restore.source === null) continue;
    const nextText = restore.source === 'text' ? restore.text : structureText(restore.snapshot);
    const action = decideLateDraftRestore({
      hydratedFrom,
      restoreSource: restore.source,
      userEdited: false,
      currentText: current,
      shownText,
      nextText,
    });
    if (action === 'apply') {
      current = nextText;
      shownText = nextText;
      hydratedFrom = restore.source === 'text' ? 'shared' : 'shared-structure';
    }
  }
  return current;
}

const GENERATED = 'Table 주문 {\n}\n';
const tablesText = (snapshot: SharedSchemaDraftSnapshot) =>
  snapshot.tables.map((table) => `Table ${table.name} {\n}\n`).join('');

test('리뷰 6 항목 1: 생성문과 같은 구조 다음에 테이블이 추가된 구조가 오면 dev처럼 둘 다 보인다', () => {
  const orders = structure({ tables: [{ name: '주문', columns: [] }] });
  const withItems = structure({
    tables: [
      { name: '주문', columns: [] },
      { name: '품목', columns: [] },
    ],
    updatedAt: 20,
  });
  assert.equal(
    replay(
      GENERATED,
      [
        [null, orders],
        [null, withItems],
      ],
      tablesText,
    ),
    'Table 주문 {\n}\nTable 품목 {\n}\n',
  );
});

test('리뷰 6 항목 1: 생성문과 같은 원문 다음에 주석이 추가된 원문이 오면 dev처럼 주석이 보인다', () => {
  const withMemo = `${GENERATED}// 메모\n`;
  assert.equal(
    replay(
      GENERATED,
      [
        [legacy({ text: GENERATED }), null],
        [legacy({ text: withMemo, updatedAt: 20 }), null],
      ],
      tablesText,
    ),
    withMemo,
  );
});

test('규칙 D 경계: 원문으로 복원한 편집기는 구조 재생성으로 덮지 않고, 사용자 편집 뒤에는 바꾸지 않는다', () => {
  const memo = `${GENERATED}// 메모\n`;
  // 원문 복원 → (승격으로 원문이 비고) 구조만 남음 → 주석 원문 유지
  assert.equal(
    replay(
      GENERATED,
      [
        [legacy({ text: memo }), null],
        [null, structure()],
      ],
      tablesText,
    ),
    memo,
  );
  assert.equal(
    decideLateDraftRestore({
      hydratedFrom: 'shared',
      restoreSource: 'text',
      userEdited: true,
      currentText: memo,
      shownText: memo,
      nextText: GENERATED,
    }),
    'skip',
  );
});

test('리뷰 6 항목 1: 패널은 늦은 복원을 decideLateDraftRestore로 판정하고, 같은 텍스트면 좌표만 전달한다', () => {
  const panel = readFileSync('src/components/erd/DslCodeEditorPanel.tsx', 'utf8');
  const late = panel.slice(panel.indexOf('늦게 도착한 공유 초안 (규칙 D'));
  assert.match(late, /const action = decideLateDraftRestore\(/);
  const positionsOnly = late.slice(
    late.indexOf("if (action === 'positions-only') {"),
    late.indexOf('return;', late.indexOf("if (action === 'positions-only') {")),
  );
  assert.match(positionsOnly, /onPreviewPositionOverridesChange\?\.\(restore\.positions\)/);
  assert.doesNotMatch(positionsOnly, /draftHydrationSourceRef\.current =/);
});
