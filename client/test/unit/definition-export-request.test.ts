import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AxiosError } from 'axios';
import {
  buildDiagramDefinitionExportRequest,
  isDictionaryVersionConflict,
} from '../../src/lib/diagram-definition-export.js';
import type { TableNode } from '../../src/types/erd.js';

const STORED: TableNode[] = [
  {
    id: 'n1',
    type: 'table',
    position: { x: 0, y: 0 },
    data: {
      label: 'old_tbl',
      logicalTableName: '회원',
      columns: [{ id: 'c1', name: 'old_no', type: 'INT', logicalName: '고객 번호', termId: 8 }],
    },
  },
];

test('I4: 정의서 요청은 저장 본문(투영 전)과 표시 중인 사전 버전을 함께 보낸다', () => {
  const request = buildDiagramDefinitionExportRequest(STORED, [], 12);
  assert.equal(request.dictionaryVersion, 12);
  const body = JSON.parse(request.content) as { nodes: TableNode[] };
  assert.equal(body.nodes[0].data.columns[0].name, 'old_no', '추론 ID·투영값을 직렬화하지 않는다');
  assert.equal(body.nodes[0].data.columns[0].termId, 8);
  assert.equal(buildDiagramDefinitionExportRequest(STORED, [], null).dictionaryVersion, null);
});

test('I4: 서버 409(사전 버전 불일치)를 구분한다', () => {
  const conflict = new AxiosError('conflict', 'ERR_BAD_REQUEST', undefined, undefined, {
    status: 409,
    statusText: 'Conflict',
    data: { error: 'version' },
    headers: {},
    config: {} as never,
  });
  assert.equal(isDictionaryVersionConflict(conflict), true);
  assert.equal(isDictionaryVersionConflict(new Error('x')), false);
});

test('I4: 캔버스는 저장 노드를 그대로 요청에 담고 투영은 서버가 같은 버전으로 한다', () => {
  const canvas = readFileSync('src/components/erd/ERDCanvas.tsx', 'utf8');
  assert.doesNotMatch(canvas, /projectNodesForOutput\(nodes as ERDTableNode\[\], projectTable\)/);
  assert.match(canvas, /buildDiagramDefinitionExportRequest\(/);
  const api = readFileSync('src/api/diagramApi.ts', 'utf8');
  assert.match(api, /dictionaryVersion: request\.dictionaryVersion/);
});

test('Astra ⑥ Excel: 사전 버전이 없으면 요청하지 않고, 409면 스냅샷을 다시 받아 한 번만 재시도한다', async () => {
  const { runDiagramDefinitionExport } = await import('../../src/lib/diagram-definition-export.js');
  const calls: Array<number | null> = [];
  const conflict = new AxiosError('conflict', 'ERR_BAD_REQUEST', undefined, undefined, {
    status: 409, statusText: 'Conflict', data: {}, headers: {}, config: {} as never,
  });
  const download = async (request: { dictionaryVersion: number | null }) => {
    calls.push(request.dictionaryVersion);
    if (request.dictionaryVersion === 1) throw conflict;
  };
  assert.equal(await runDiagramDefinitionExport({ content: '{}', dictionaryVersion: null }, download, async () => 2), 'not-ready');
  assert.deepEqual(calls, []);
  assert.equal(await runDiagramDefinitionExport({ content: '{}', dictionaryVersion: 1 }, download, async () => 2), 'downloaded');
  assert.deepEqual(calls, [1, 2], '409 → 재조회 버전으로 1회 재시도');
  calls.length = 0;
  assert.equal(await runDiagramDefinitionExport({ content: '{}', dictionaryVersion: 1 }, download, async () => 1), 'dictionary-changed');
  assert.deepEqual(calls, [1, 1], '재시도도 409면 안내하고 멈춘다');
});
