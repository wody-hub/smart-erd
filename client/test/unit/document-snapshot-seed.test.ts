/**
 * snapshot 없는 문서(Markdown·화면기획) 동시 최초 열기(리뷰 21): 최초 저장 경쟁에서 진 세션이 자기 시드 문서를
 * 계속 쓰면 본문이 두 벌이 되고, 영속본으로 재초기화하면 한 벌이다. 페이지 훅이 쓰는 판정 함수와 함께 실제 Yjs로
 * 확인하고, 두 페이지 훅이 실제로 그 판정으로 provider 연결을 막는지 소스로 확인한다.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import * as Y from 'yjs';
import {
  canConnectDocumentProvider,
  resolveDocumentSeedAction,
} from '@/lib/document-snapshot-seed';

/** 세션 하나가 자기 초기 문서를 만든다 @param clientID 클라이언트 ID @returns 문서 */
function seedSession(clientID: number): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = clientID;
  doc.getText('body').insert(0, '회의록');
  return doc;
}

test('최초 저장에 진 세션은 재초기화, 이긴 세션은 provider 연결', () => {
  assert.equal(resolveDocumentSeedAction(true), 'connect');
  assert.equal(resolveDocumentSeedAction(false), 'reinitialize');
});

test('snapshot이 없으면 같은 attempt의 시드가 받아들여진 뒤에만 provider를 연결한다', () => {
  assert.equal(
    canConnectDocumentProvider({ snapshotAvailable: false, seededAttempt: null, setupAttempt: 0 }),
    false,
  );
  assert.equal(
    canConnectDocumentProvider({ snapshotAvailable: false, seededAttempt: 0, setupAttempt: 0 }),
    true,
  );
  // 재초기화로 attempt가 바뀌면 이전 attempt의 시드 승인은 무효
  assert.equal(
    canConnectDocumentProvider({ snapshotAvailable: false, seededAttempt: 0, setupAttempt: 1 }),
    false,
  );
  assert.equal(
    canConnectDocumentProvider({ snapshotAvailable: true, seededAttempt: null, setupAttempt: 1 }),
    true,
  );
});

test('진 세션이 자기 시드를 유지하면 본문이 두 벌, 영속본으로 재초기화하면 한 벌이다', () => {
  const winner = seedSession(100);
  const loser = seedSession(200);
  const persisted = Y.encodeStateAsUpdate(winner);

  // 이전 동작: 진 세션의 시드 문서가 영속본과 병합된다
  const merged = new Y.Doc();
  Y.applyUpdate(merged, persisted);
  Y.applyUpdate(merged, Y.encodeStateAsUpdate(loser));
  assert.equal(merged.getText('body').toString(), '회의록회의록');

  // 수정 동작: 진 세션은 자기 문서를 버리고 영속본으로 새 문서를 만든다
  const reinitialized = new Y.Doc();
  Y.applyUpdate(reinitialized, persisted);
  assert.equal(reinitialized.getText('body').toString(), '회의록');
  assert.deepEqual(
    Y.encodeStateVector(reinitialized),
    Y.encodeStateVector(winner),
    '재초기화 문서는 영속본과 같은 state vector',
  );
});

for (const [label, file] of [
  ['Markdown', 'src/pages/document/use-markdown-document-session.ts'],
  ['화면기획', 'src/pages/screendesign/use-screen-design-session.ts'],
] as const) {
  test(`${label} 페이지 훅은 시드 결과로 재초기화하고 승인 전에는 provider를 연결하지 않는다`, () => {
    const source = readFileSync(file, 'utf8');
    assert.match(source, /resolveDocumentSeedAction\(persisted\) === 'reinitialize'/);
    assert.match(source, /setSetupAttempt\(\(currentAttempt\) => currentAttempt \+ 1\)/);
    assert.match(source, /canConnectDocumentProvider\(/);
    assert.match(source, /if \(providerGateAttempt !== setupAttempt\) \{\s*return;/);
    // provider.connect() 는 gate 검사 뒤에만 나온다
    assert.ok(
      source.indexOf('providerGateAttempt !== setupAttempt') < source.indexOf('provider.connect()'),
    );
  });
}
