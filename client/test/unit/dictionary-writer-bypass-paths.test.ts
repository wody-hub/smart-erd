/**
 * 작성기 리뷰 항목 8: 작성기를 거치지 않는 쓰기 경로가 사전 소유 필드를 쓸 수 없다는 근거를 고정한다.
 *
 * - 초안 원문·구조·위치·정리: 초안 영역만 쓴다(스키마 테이블·엣지 불변).
 * - 기본 테이블·컬럼 추가·삭제·이동: payload의 사전 필드를 무시하고 사전 소유 필드를 만들지 않는다.
 * - 로컬 JSON 복원·원격 수신: 저장값을 그대로 옮긴다(사전 입력이 없어 투영값이 들어갈 수 없다).
 * - Zustand 직접 갱신·재조정 명령: 앱 코드에서 호출하지 않는다.
 * - 증분 계획: 범용 파생 함수 없이 작성기 내부 빌더만 승인값을 만든다.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import * as Y from 'yjs';
import { ErdDocumentMutationApplier } from '../../src/collaboration/plugins/erd/erd-document-mutation-applier.js';
import { YjsSharedDocumentEngine } from '../../src/collaboration/core/engines/yjs-shared-document-engine.js';
import { migrateJsonToYDoc, yDocToJson } from '../../src/collaboration/yjsBridge.js';
import {
  clearSharedSchemaDraft,
  writeSharedSchemaDraftPositions,
  writeSharedSchemaDraftSnapshot,
} from '../../src/lib/shared-schema-draft.js';
import {
  clearCodeModeSharedDraft,
  writeCodeModeSharedDraftTextSnapshot,
} from '../../src/lib/code-mode-shared-draft.js';
import * as writer from '../../src/collaboration/plugins/erd/erd-dictionary-writer.js';
import type { TableNode } from '../../src/types/erd.js';

const NODES: TableNode[] = [
  {
    id: 't',
    type: 'table',
    position: { x: 0, y: 0 },
    data: {
      label: 'old_tbl',
      logicalTableName: '회원',
      tableTermId: 30,
      columns: [
        { id: 'a', name: 'old_id', type: 'INT', pk: true, logicalName: '번호', termId: 21 },
        { id: 'b', name: 'memo', type: 'TEXT', termUnlinked: true, domainId: 12 },
      ],
    },
  },
];

/** 사전 소유 필드 키 */
const DICTIONARY_KEYS = ['termId', 'domainId', 'termUnlinked', 'tableTermId', 'tableTermUnlinked'];

/**
 * 시드 문서를 만든다.
 *
 * @returns 문서와 적용기
 */
function seed() {
  const doc = new Y.Doc();
  migrateJsonToYDoc(doc, JSON.stringify({ nodes: NODES, edges: [] }), 'test');
  return { doc, applier: new ErdDocumentMutationApplier(new YjsSharedDocumentEngine(doc)) };
}

/**
 * 저장 노드를 읽는다.
 *
 * @param doc 문서
 * @returns 저장 노드
 */
function nodesOf(doc: Y.Doc): TableNode[] {
  return (JSON.parse(yDocToJson(doc)) as { nodes: TableNode[] }).nodes;
}

test('우회 경로 근거: 초안 원문·구조·위치·정리는 스키마(테이블·엣지)를 바꾸지 않는다', () => {
  const { doc, applier } = seed();
  const before = yDocToJson(doc);
  writeCodeModeSharedDraftTextSnapshot(doc, 'Table 회원 {\n  번호\n}', 'r', false, false, 'o');
  writeSharedSchemaDraftSnapshot(
    doc,
    {
      mode: 'dsl',
      baselineRevision: 'r',
      schemaHash: 'h',
      tables: [{ name: 'x', tableTermId: 99, columns: [] }],
      relations: [],
      positions: {},
      isIntentionalBlank: false,
      isConfirmedBlank: false,
    },
    'o',
  );
  writeSharedSchemaDraftPositions(doc, { x: { x: 1, y: 2 } }, 'o');
  applier.apply({
    key: 'schema-draft:positions',
    payload: { positions: { x: { x: 3, y: 4 } } },
    affectedScopes: [],
  });
  clearSharedSchemaDraft(doc, 'o');
  clearCodeModeSharedDraft(doc, 'o');
  assert.equal(yDocToJson(doc), before);
  doc.destroy();
});

test('우회 경로 근거: 기본 테이블·컬럼 추가는 payload의 사전 필드를 쓰지 않고, 삭제·이동은 다른 항목의 사전 필드를 건드리지 않는다', () => {
  const { doc, applier } = seed();
  const forged = {
    termId: 1,
    domainId: 2,
    termUnlinked: true,
    tableTermId: 3,
    logicalName: '위조',
  };
  applier.apply({
    key: 'table:add',
    payload: { tableId: 'n', name: 'new_tbl', ...forged },
    affectedScopes: [],
  });
  applier.apply({ key: 'column:add', payload: { tableId: 't', ...forged }, affectedScopes: [] });
  const added = nodesOf(doc);
  const newTable = added.find((node) => node.id === 'n')!;
  const newColumn = added.find((node) => node.id === 't')!.data.columns.at(-1)!;
  for (const key of DICTIONARY_KEYS) {
    assert.equal((newTable.data as Record<string, unknown>)[key], undefined, `table ${key}`);
    assert.equal(
      (newColumn as unknown as Record<string, unknown>)[key],
      undefined,
      `column ${key}`,
    );
    for (const column of newTable.data.columns) {
      assert.equal(
        (column as unknown as Record<string, unknown>)[key],
        undefined,
        `default column ${key}`,
      );
    }
  }
  assert.equal(newColumn.logicalName, undefined);
  applier.apply({
    key: 'column:move',
    payload: { tableId: 't', fromIndex: 0, toIndex: 1 },
    affectedScopes: [],
  });
  applier.apply({
    key: 'column:delete',
    payload: { tableId: 't', colId: newColumn.id },
    affectedScopes: [],
  });
  applier.apply({ key: 'table:delete', payload: { tableId: 'n' }, affectedScopes: [] });
  const after = nodesOf(doc).find((node) => node.id === 't')!;
  const original = NODES[0].data;
  assert.equal(after.data.tableTermId, original.tableTermId);
  for (const column of original.columns) {
    const kept = after.data.columns.find((item) => item.id === column.id)!;
    assert.deepEqual(
      DICTIONARY_KEYS.map((key) => (kept as unknown as Record<string, unknown>)[key]),
      DICTIONARY_KEYS.map((key) => (column as unknown as Record<string, unknown>)[key]),
    );
  }
  doc.destroy();
});

test('우회 경로 근거: 로컬 JSON 복원과 원격 수신은 저장값을 그대로 옮긴다 (투영값이 들어갈 입력이 없다)', () => {
  const { doc } = seed();
  const restored = nodesOf(doc)[0];
  assert.equal(restored.data.label, 'old_tbl', '사전 투영(member)이 아니라 저장 라벨');
  assert.equal(restored.data.columns[0].name, 'old_id');
  const remote = new Y.Doc();
  Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
  assert.equal(yDocToJson(remote), yDocToJson(doc));
  // 복원·수신 함수는 사전 입력을 받지 않는다
  assert.equal(migrateJsonToYDoc.length <= 3, true);
  const persistence = readFileSync('src/pages/erd-local/useErdLocalPersistence.ts', 'utf8');
  assert.doesNotMatch(persistence, /dictionary-projection|projectTable|projectNodesForOutput/);
  remote.destroy();
  doc.destroy();
});

/**
 * src 아래 TS/TSX 파일을 모은다.
 *
 * @param dir 시작 디렉터리
 * @returns 파일 경로 목록
 */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry) ? [full] : [];
  });
}

test('우회 경로 차단: 앱 코드는 캔버스 스토어의 직접 컬럼·메타 갱신을 호출하지 않는다', () => {
  const direct =
    /(getState\(\)|\(s\)\s*=>\s*s|state)\.(updateColumn|updateTableMeta|addFkRelation)\b/;
  const offenders = sourceFiles('src')
    .filter((file) => !file.startsWith(path.join('src', 'stores')))
    .filter((file) => direct.test(readFileSync(file, 'utf8')));
  assert.deepEqual(offenders, []);
});

test('우회 경로 차단: 작성기는 범용 승인·파생 함수를 내보내지 않는다 (증분 계획은 내부 빌더만)', () => {
  assert.equal('deriveApprovedWrite' in writer, false);
  assert.equal('approve' in writer, false);
  assert.equal(typeof writer.buildApprovedDiffPlan, 'function');
  const source = readFileSync('src/collaboration/plugins/erd/erd-dictionary-writer.ts', 'utf8');
  assert.doesNotMatch(source, /export function \w+<T>\([^)]*=>\s*T/);
});
