import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { sourceHookHarness } from '../helpers/source-hook-harness.js';
import * as linkLock from '../../src/lib/dictionary-link-lock.js';
import * as erdDictionaryWriter from '../../src/collaboration/plugins/erd/erd-dictionary-writer.js';
import {
  createDictionaryProjectionSource,
  projectTableData,
  projectTableDataPending,
} from '../../src/lib/dictionary-projection.js';
import type { Term, Word } from '../../src/types/dictionary.js';
import type { TableNodeData } from '../../src/types/erd.js';

const TERM: Term = {
  id: 30,
  logicalName: '회원',
  physicalName: 'mbr',
  domainId: null,
  description: null,
  teamId: 1,
  dictionarySetId: 7,
  domainLogicalName: null,
  createdAt: '',
  updatedAt: '',
};
const WORDS: Word[] = [
  {
    id: 1,
    logicalName: '회원',
    physicalName: 'mbr',
    description: null,
    teamId: 1,
    dictionarySetId: 7,
    createdAt: '',
    updatedAt: '',
  },
];
const SOURCE = createDictionaryProjectionSource({
  terms: [TERM],
  domains: [],
  words: WORDS,
  retiredTerms: [],
});

/**
 * 사이드바를 DOM 없이 실행하고 이름 변경 핸들러·표시값·쓰기 기록을 얻는다.
 *
 * @param nodes 저장 테이블 노드
 * @param ready 사전 스냅샷 준비 여부
 * @returns 뷰 props와 쓰기 기록
 */
function renderSidebar(nodes: Array<{ id: string; data: TableNodeData }>, ready = true) {
  const renames: string[] = [];
  const toasts: string[] = [];
  const state = { nodes, groups: [] };
  const harness = sourceHookHarness('src/components/erd/DiagramSidebar.tsx', {
    useCanvasStore: {
      __esModule: true,
      default: (selector: (s: typeof state) => unknown) => selector(state),
    },
    shallow: { useShallow: (fn: unknown) => fn },
    '@xyflow/react': { useReactFlow: () => ({}) },
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    sonner: { toast: { info: (text: string) => toasts.push(text) } },
    'use-diagram-erd-crud-actions': {
      useDiagramErdCrudActions: () => ({
        renameTable: (_id: string, label: string) => {
          renames.push(label);
          return 'applied';
        },
      }),
    },
    'dictionary-link-lock': linkLock,
    'erd-dictionary-writer': erdDictionaryWriter,
    useDictionaryProjection: {
      useDictionaryProjection: () => ({
        ready,
        source: SOURCE,
        projectTable: (data: TableNodeData) =>
          ready ? projectTableData(data, SOURCE) : projectTableDataPending(data),
      }),
    },
  });
  const Sidebar = harness.exports.default as (props: object) => { props: Record<string, unknown> };
  const element = harness.render(() => Sidebar({ canEdit: true }));
  const view = (element.props.children as Array<{ props: Record<string, unknown> }>).find(
    (child) => child && typeof child === 'object' && 'onRenameTable' in child.props,
  )!;
  return { view: view.props, renames, toasts };
}

test('P1-4: 사이드바 이름 변경도 캔버스와 같은 잠금 규칙을 쓴다 (자동 연결 테이블 거절)', () => {
  const { view, renames, toasts } = renderSidebar([
    { id: 'linked', data: { label: 'member_tbl', logicalTableName: '회원', columns: [] } },
    { id: 'free', data: { label: 'memo_tbl', logicalTableName: '비고', columns: [] } },
  ]);
  const rename = view.onRenameTable as (id: string, name: string) => unknown;
  assert.equal(rename('linked', 'typed'), 'rejected');
  assert.deepEqual(toasts, ['erd.tableNode.title.linkedField']);
  rename('free', 'memo2');
  assert.deepEqual(renames, ['memo2']);
  const entries = view.tableEntries as Array<{ id: string; label: string }>;
  assert.equal(
    entries.find((entry) => entry.id === 'linked')?.label,
    'mbr',
    '사이드바도 투영값을 보인다',
  );
});

test('P1-4: 첫 스냅샷 전에는 저장된 명시 참조로 잠근다, 해제 표식이면 이름을 바꿀 수 있다', () => {
  const { view, renames } = renderSidebar(
    [
      { id: 'explicit', data: { label: 'a', tableTermId: 30, columns: [] } },
      {
        id: 'unlinked',
        data: { label: 'b', tableTermId: 30, tableTermUnlinked: true, columns: [] },
      },
    ],
    false,
  );
  const rename = view.onRenameTable as (id: string, name: string) => unknown;
  assert.equal(rename('explicit', 'x'), 'rejected');
  rename('unlinked', 'y');
  assert.deepEqual(renames, ['y']);
});
