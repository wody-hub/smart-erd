/**
 * 서버 snapshot 저장 정책 교차 검증 (QA r23 데이터 손실): 클라이언트 전체 상태 저장을 기존 프레임 "뒤에 추가"하면
 * 재오픈 문서가 살아 있는 문서와 같고, "대체"하면 다른 클라이언트의 update가 빠져 이후 update가 미해결로 남는다.
 * 서버(Java)에는 Yjs 엔진이 없어 프레임 존재·순서만 검사하므로, 같은 프레임 열을 실제 Yjs로 재적용해 확인한다.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as Y from 'yjs';

/** 프레임 열을 새 문서에 순서대로 적용한다 @param frames 저장 프레임 @returns 문서 */
function reopen(frames: Uint8Array[]): Y.Doc {
  const doc = new Y.Doc();
  for (const frame of frames) Y.applyUpdate(doc, frame);
  return doc;
}

/** 테이블 키 목록 @param doc 문서 @returns 정렬한 키 */
const tables = (doc: Y.Doc) => [...doc.getMap('tables').keys()].sort();

test('서버 저장 정책: 클라이언트 전체 상태는 추가만 해야 재오픈 문서가 살아 있는 문서와 같다', () => {
  const a = new Y.Doc();
  const b = new Y.Doc();
  /** 서버 영속 프레임(시드 + flush된 update) */
  const persisted: Uint8Array[] = [];
  const relay = (from: Y.Doc, to: Y.Doc) => {
    from.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === 'relay') return;
      persisted.push(update);
      Y.applyUpdate(to, update, 'relay');
    });
  };
  relay(a, b);
  relay(b, a);
  a.transact(() => {
    a.getMap('tables').set('t1', 'cust_tbl');
    a.getMap('tables').set('t2', 't2_tbl');
    a.getMap('draft').set('updatedAt', 1);
  });
  // A가 전체 상태를 인코딩한 직후, B의 update가 서버에 도착해 flush된다(A는 아직 모름)
  const clientState = Y.encodeStateAsUpdate(a);
  const beforeB = Y.encodeStateVector(a);
  b.getMap('draft').set('updatedAt', 2);
  assert.notDeepEqual(Y.encodeStateVector(a), beforeB, 'B update는 A에도 전달됐다');
  // A가 B의 값을 덮어쓰며 전체 교체(테이블 새 ID) — B의 항목을 참조한다
  a.transact(() => {
    a.getMap('draft').set('updatedAt', 3);
    a.getMap('tables').delete('t1');
    a.getMap('tables').delete('t2');
    a.getMap('tables').set('n1', 'cust_tbl');
    a.getMap('tables').set('n2', 't2_tbl');
  });
  const afterClientSave = persisted.at(-1)!;
  const flushedBeforeSave = persisted.slice(0, -1);

  // 추가: [기존 프레임..., 클라이언트 상태, 이후 update]
  const appended = reopen([...flushedBeforeSave, clientState, afterClientSave]);
  assert.deepEqual(tables(appended), ['n1', 'n2']);
  assert.deepEqual(tables(appended), tables(a));
  assert.equal(appended.store.pendingStructs, null);

  // 대체(이전 동작): [클라이언트 상태, 이후 update] — B update가 빠져 A의 교체가 미해결로 남는다
  const replaced = reopen([clientState, afterClientSave]);
  assert.notDeepEqual(tables(replaced), tables(a));
  assert.notEqual(replaced.store.pendingStructs, null);
});
