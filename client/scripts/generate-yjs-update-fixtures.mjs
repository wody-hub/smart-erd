/**
 * 서버(Java) Yjs update v1 파서·snapshot 프레임 축약 테스트용 픽스처를 실제 Yjs로 생성한다.
 *
 * 출력:
 * - src/test/resources/yjs/update-v1-coverage-cases.json : update 바이트 + Y.decodeUpdate가 본 struct/삭제 구간
 * - src/test/resources/yjs/snapshot-reduce-scenarios.json : 영속 프레임 + 클라이언트 전체 상태 + 기대 보존 프레임
 *
 * 실행: cd client && node scripts/generate-yjs-update-fixtures.mjs
 * 기대 보존 프레임(expectedKept)은 이 파일의 `covers` 규칙으로 계산하고, 그 규칙이 실제 Yjs에서 무손실임은
 * client/test/unit/snapshot-supersede-policy.test.ts 가 재오픈으로 검증한다.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(scriptDir, '..', '..', 'src', 'test', 'resources', 'yjs');

/** @param {Uint8Array} bytes @returns {string} */
const b64 = (bytes) => Buffer.from(bytes).toString('base64');

/**
 * 구간 목록에 구간을 추가한다.
 * @param {Map<number, Array<[number, number]>>} map
 * @param {number} client
 * @param {number} start
 * @param {number} end
 */
function addRange(map, client, start, end) {
  if (!map.has(client)) map.set(client, []);
  map.get(client).push([start, end]);
}

/**
 * 겹치거나 맞닿은 구간을 병합한다.
 * @param {Array<[number, number]>} ranges
 * @returns {Array<[number, number]>}
 */
function merge(ranges) {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = [];
  for (const [s, e] of sorted) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

/**
 * @param {Map<number, Array<[number, number]>>} map
 * @returns {Record<string, Array<[number, number]>>}
 */
function mergeAll(map) {
  /** @type {Record<string, Array<[number, number]>>} */
  const out = {};
  for (const [client, ranges] of [...map.entries()].sort((a, b) => a[0] - b[0])) {
    const merged = merge(ranges);
    if (merged.length > 0) out[String(client)] = merged;
  }
  return out;
}

/**
 * update가 담는 (Skip 제외) struct 구간·Skip 구간·삭제 구간을 Yjs 디코더로 구한다.
 * @param {Uint8Array} update
 */
export function coverage(update) {
  const { structs, ds } = Y.decodeUpdate(update);
  const items = new Map();
  const skips = new Map();
  /** @type {Record<string, Array<[number, string]>>} client → [startClock, ContentString] */
  const strings = {};
  for (const s of structs) {
    addRange(s instanceof Y.Skip ? skips : items, s.id.client, s.id.clock, s.id.clock + s.length);
    if (s instanceof Y.Item && s.content instanceof Y.ContentString) {
      (strings[String(s.id.client)] ??= []).push([s.id.clock, s.content.str]);
    }
  }
  const deletes = new Map();
  ds.clients.forEach((list, client) => {
    for (const d of list) addRange(deletes, client, d.clock, d.clock + d.len);
  });
  return { structs: mergeAll(items), skips: mergeAll(skips), deletes: mergeAll(deletes), strings };
}

/**
 * F의 문자열에 있는 서로게이트 쌍이 S의 같은 (client, clock)에서도 온전한지 확인한다 (서버 규칙과 동일).
 * Yjs가 서로게이트 쌍 사이에서 Item을 쪼개면 짝 잃은 서로게이트가 U+FFFD로 인코딩되어 내용이 달라진다(리뷰 23).
 * @param {ReturnType<typeof coverage>} S
 * @param {ReturnType<typeof coverage>} F
 */
function keepsSurrogatePairs(S, F) {
  for (const [client, items] of Object.entries(F.strings)) {
    const mine = (S.strings[client] ?? []).slice().sort((a, b) => a[0] - b[0]);
    if (mine.length === 0) continue;
    for (const [start, text] of items) {
      for (let i = 0; i + 1 < text.length; i++) {
        const hi = text.charCodeAt(i);
        const lo = text.charCodeAt(i + 1);
        if (hi < 0xd800 || hi > 0xdbff || lo < 0xdc00 || lo > 0xdfff) continue;
        const clock = start + i;
        let item = null;
        for (const candidate of mine) if (candidate[0] <= clock) item = candidate;
        if (!item || clock >= item[0] + item[1].length) continue;
        const offset = clock - item[0];
        if (
          offset + 1 >= item[1].length ||
          item[1].charCodeAt(offset) !== hi ||
          item[1].charCodeAt(offset + 1) !== lo
        )
          return false;
      }
    }
  }
  return true;
}

/**
 * @param {Record<string, Array<[number, number]>>} intervals
 * @param {string} client
 * @param {[number, number]} range
 */
const contains = (intervals, client, [s, e]) =>
  (intervals[client] ?? []).some(([a, b]) => a <= s && e <= b);

/**
 * 전체 상태 S가 프레임 F를 완전히 덮는지(struct·삭제 모두) 판정한다 — 서버 규칙과 동일.
 * @param {ReturnType<typeof coverage>} S
 * @param {ReturnType<typeof coverage>} F
 */
export function covers(S, F) {
  for (const [client, ranges] of Object.entries(F.structs)) {
    if (!ranges.every((r) => contains(S.structs, client, r))) return false;
  }
  for (const [client, ranges] of Object.entries(F.deletes)) {
    if (!ranges.every((r) => contains(S.deletes, client, r))) return false;
  }
  return keepsSurrogatePairs(S, F);
}

/**
 * 프레임 중 전체 상태가 덮지 못하는 것의 인덱스.
 * @param {Uint8Array[]} frames
 * @param {Uint8Array} fullState
 */
function keptIndices(frames, fullState) {
  const S = coverage(fullState);
  const seen = new Set();
  const same = (f) => Buffer.from(f).equals(Buffer.from(fullState));
  return frames
    .map((f, i) => {
      const key = Buffer.from(f).toString('base64');
      if (seen.has(key)) return -1; // 뒤쪽 중복
      seen.add(key);
      // 전체 상태와 같은 바이트는 첫 등장 자리를 지킨다(서버 규칙)
      return same(f) || !covers(S, coverage(f)) ? i : -1;
    })
    .filter((i) => i >= 0);
}

/** 전체 상태와 같은 바이트의 프레임이 보존 목록에 있으면 서버는 전체 상태를 뒤에 다시 붙이지 않는다
 * @param {Uint8Array[]} frames @param {Uint8Array} fullState @param {number[]} kept */
const appendsFullState = (frames, fullState, kept) =>
  !kept.some((i) => Buffer.from(frames[i]).equals(Buffer.from(fullState)));

/** @param {number} clientID @param {boolean} [gc] */
function newDoc(clientID, gc = true) {
  const doc = new Y.Doc({ gc });
  doc.clientID = clientID;
  return doc;
}

/**
 * 두 문서를 서로 중계하고, 서버가 받는 순서대로 update를 기록한다.
 * @param {Y.Doc} a
 * @param {Y.Doc} b
 */
function relay(a, b) {
  /** @type {Uint8Array[]} */
  const persisted = [];
  const wire = (from, to) =>
    from.on('update', (update, origin) => {
      if (origin === 'relay') return;
      persisted.push(update);
      Y.applyUpdate(to, update, 'relay');
    });
  wire(a, b);
  wire(b, a);
  return persisted;
}

/** @param {Y.Doc} doc @param {number} tableCount */
function fillErd(doc, tableCount) {
  const tables = doc.getMap('tables');
  doc.transact(() => {
    for (let i = 0; i < tableCount; i++) {
      const t = new Y.Map();
      tables.set(`t${i}`, t);
      t.set('id', `t${i}`);
      t.set('name', `table_${i}`);
      t.set('position', { x: i * 10, y: i * 20.5 });
      const cols = new Y.Array();
      t.set('columns', cols);
      for (let c = 0; c < 8; c++) {
        const col = new Y.Map();
        col.set('name', `col_${c}`);
        col.set('type', c === 0 ? 'BIGINT' : 'VARCHAR(100)');
        col.set('pk', c === 0);
        col.set('nullable', c !== 0);
        cols.push([col]);
      }
    }
  });
}

// ---------------------------------------------------------------- coverage cases

/** @type {Array<{name: string, update: string, structs: object, skips: object, deletes: object}>} */
const cases = [];
/** @param {string} name @param {Uint8Array} update @param {boolean} [expectUnparsable] 서버가 보수적으로 해석 불가로 봐야 하는 입력 */
function addCase(name, update, expectUnparsable = false) {
  cases.push({ name, update: b64(update), expectUnparsable, ...coverage(update) });
}

{
  const doc = newDoc(1);
  const m = doc.getMap('m');
  doc.transact(() => {
    m.set('str', '한글😀abc');
    m.set('int', 12345);
    m.set('neg', -77);
    m.set('f32', 0.5);
    m.set('f64', 0.1);
    m.set('big', 10n);
    m.set('t', true);
    m.set('f', false);
    m.set('nil', null);
    m.set('undef', undefined);
    m.set('arr', [1, 'a', { k: 1 }, [2, 3], null]);
    m.set('obj', { a: [1, 2], b: 'x', c: { d: false } });
    m.set('bin', new Uint8Array([1, 2, 3, 250]));
  });
  addCase('map-any-primitives', Y.encodeStateAsUpdate(doc));
}
{
  const doc = newDoc(2);
  const m = doc.getMap('m');
  doc.transact(() => {
    const inner = new Y.Map();
    m.set('inner', inner);
    inner.set('k', 'v');
    const arr = new Y.Array();
    m.set('arr', arr);
    arr.push([1, 2]);
    arr.insert(0, [new Y.Map()]);
    arr.push([new Uint8Array([9, 8])]);
    const text = new Y.Text();
    m.set('text', text);
    text.insert(0, '한글😀abc');
    text.format(0, 2, { bold: true });
    text.insertEmbed(1, { image: 'x.png' });
    text.insert(3, 'zz', { italic: true });
  });
  addCase('nested-types-text-format-embed-binary', Y.encodeStateAsUpdate(doc));
}
{
  const doc = newDoc(3);
  const frag = doc.getXmlFragment('xml');
  doc.transact(() => {
    const el = new Y.XmlElement('div');
    frag.insert(0, [el, new Y.XmlText('hi'), new Y.XmlHook('hook')]);
    el.setAttribute('class', 'c');
    el.insert(0, [new Y.XmlText('inner')]);
  });
  addCase('xml-element-text-hook', Y.encodeStateAsUpdate(doc));
}
{
  const doc = newDoc(4);
  doc.getMap('m').set('sub', new Y.Doc({ guid: 'sub-guid-1' }));
  addCase('subdoc', Y.encodeStateAsUpdate(doc));
}
{
  const doc = newDoc(5);
  const m = doc.getMap('m');
  doc.transact(() => {
    m.set('a', 'A');
    m.set('b', 'B');
    const nested = new Y.Map();
    m.set('n', nested);
    nested.set('x', 1);
    nested.set('y', 2);
  });
  doc.transact(() => {
    m.set('a', 'A2'); // 기존 항목 삭제 + 새 항목
    m.delete('b');
    m.delete('n'); // 하위 항목은 GC struct
  });
  addCase('deleted-content-and-gc', Y.encodeStateAsUpdate(doc));
  const noGc = newDoc(5, false);
  Y.applyUpdate(noGc, Y.encodeStateAsUpdate(doc));
  addCase('deleted-content-no-gc', Y.encodeStateAsUpdate(noGc));
}
{
  const doc = newDoc(6);
  const m = doc.getMap('m');
  m.set('a', 1);
  m.set('b', 2);
  /** @type {Uint8Array[]} */
  const updates = [];
  doc.on('update', (u) => updates.push(u));
  m.delete('a');
  addCase('delete-only', updates[0]);
}
{
  const doc = newDoc(7);
  const m = doc.getMap('m');
  /** @type {Uint8Array[]} */
  const updates = [];
  doc.on('update', (u) => updates.push(u));
  m.set('a', 1);
  m.set('b', 2);
  m.set('c', 3);
  addCase('skip-merged-gap', Y.mergeUpdates([updates[0], updates[2]]));
  const other = newDoc(8);
  Y.applyUpdate(other, updates[0]);
  Y.applyUpdate(other, updates[2]); // pending (gap)
  addCase('full-state-with-pending-skip', Y.encodeStateAsUpdate(other));
}
{
  const a = newDoc(9);
  const b = newDoc(10);
  relay(a, b);
  a.getMap('m').set('a', 'x');
  b.getMap('m').set('b', 'y');
  a.getMap('m').set('c', 'z');
  addCase('multi-client-full-state', Y.encodeStateAsUpdate(a));
  const ua = Y.encodeStateAsUpdate(a, Y.encodeStateVector(newDoc(0)));
  addCase('multi-client-merge', Y.mergeUpdates([ua, Y.encodeStateAsUpdate(b)]));
}
{
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, 1); // clients
  encoding.writeVarUint(enc, 1); // structs
  encoding.writeVarUint(enc, 11); // client
  encoding.writeVarUint(enc, 0); // clock
  encoding.writeUint8(enc, 2); // ContentJSON, parent = y key
  encoding.writeVarUint(enc, 1);
  encoding.writeVarString(enc, 'arr');
  encoding.writeVarUint(enc, 3); // json items
  encoding.writeVarString(enc, JSON.stringify({ a: 1 }));
  encoding.writeVarString(enc, 'undefined');
  encoding.writeVarString(enc, '"s"');
  encoding.writeVarUint(enc, 0); // ds
  const update = encoding.toUint8Array(enc);
  const check = new Y.Doc();
  Y.applyUpdate(check, update);
  if (check.getArray('arr').length !== 3) throw new Error('ContentJSON fixture must apply');
  addCase('content-json-legacy', update);
}
{
  const doc = newDoc(12);
  fillErd(doc, 200);
  addCase('erd-200-tables', Y.encodeStateAsUpdate(doc));
}
{
  // 600단 중첩 Any: Yjs는 정상 재오픈하므로 서버도 깊이 제한 없이 해석해야 한다(리뷰 21)
  const doc = newDoc(13);
  let nested = { leaf: 1 };
  for (let depth = 0; depth < 600; depth++) nested = { next: nested, list: [depth] };
  doc.getMap('m').set('deep', nested);
  const update = Y.encodeStateAsUpdate(doc);
  const check = new Y.Doc();
  Y.applyUpdate(check, update);
  if (check.getMap('m').get('deep').next === undefined) throw new Error('deep fixture must apply');
  addCase('deep-nested-any-600', update);
}
{
  // 서로게이트 쌍 사이에서 format → Item이 쪼개져 U+FFFD로 인코딩된다. 서버는 이를 해석하되 덮음 판정에서
  // 내용을 대조해 원본 프레임을 보존한다(리뷰 23). 해석 자체는 가능해야 한다.
  const doc = newDoc(14);
  const text = doc.getMap('m').set('t', new Y.Text());
  text.insert(0, '🐶');
  text.format(1, 1, { bold: true });
  addCase('split-surrogate-format', Y.encodeStateAsUpdate(doc));
}
{
  // U+FFFD 자체는 정상 문자: 본문이 U+FFFD로 시작·끝나는 문서는 해석 가능해야 한다(리뷰 22)
  const doc = newDoc(15);
  const text = doc.getMap('m').set('t', new Y.Text());
  text.insert(0, '\uFFFD회의록\uFFFD');
  text.insert(2, 'x');
  doc.getMap('m').set('k', '\uFFFD');
  addCase('replacement-char-body', Y.encodeStateAsUpdate(doc));
}

// ---------------------------------------------------------------- reduce scenarios

/**
 * @typedef {object} Scenario
 * @property {string} name
 * @property {string[]} frames        영속 프레임(서버 도착 순)
 * @property {string} fullState       클라이언트 전체 상태
 * @property {number[]} expectedKept  전체 상태가 덮지 못해 보존해야 하는 프레임 인덱스
 * @property {string[]} later         저장 뒤 도착하는 update
 * @property {string[]} roots         비교할 루트 Map 이름
 */
/** @type {Scenario[]} */
const scenarios = [];
/**
 * @param {string} name
 * @param {Uint8Array[]} frames
 * @param {Uint8Array} fullState
 * @param {Uint8Array[]} later
 */
function addScenario(name, frames, fullState, later = [], roots = ['tables', 'draft']) {
  const expectedKept = keptIndices(frames, fullState);
  scenarios.push({
    name,
    frames: frames.map(b64),
    fullState: b64(fullState),
    expectedKept,
    appendsFullState: appendsFullState(frames, fullState, expectedKept),
    later: later.map(b64),
    roots,
  });
}

{
  // QA r23: A가 전체 상태를 인코딩한 직후 B의 update가 서버에 도착·flush, 이후 A가 B 항목을 참조하며 교체
  const a = newDoc(100);
  const b = newDoc(200);
  const persisted = relay(a, b);
  a.transact(() => {
    a.getMap('tables').set('t1', 'cust_tbl');
    a.getMap('tables').set('t2', 't2_tbl');
    a.getMap('draft').set('updatedAt', 1);
  });
  b.getMap('draft').set('owner', 'b');
  const clientState = Y.encodeStateAsUpdate(a);
  b.getMap('draft').set('updatedAt', 2); // A 인코딩 뒤 도착
  a.transact(() => {
    a.getMap('draft').set('updatedAt', 3);
    a.getMap('tables').delete('t1');
    a.getMap('tables').delete('t2');
    a.getMap('tables').set('n1', 'cust_tbl');
    a.getMap('tables').set('n2', 't2_tbl');
  });
  const later = persisted.splice(-1, 1);
  addScenario('r23-update-arrives-after-encode', persisted, clientState, later);
}
{
  // 이전 전체 상태 2개 + 작은 update 모두 덮임 → 전부 제거
  const a = newDoc(101);
  const b = newDoc(201);
  const persisted = relay(a, b);
  a.getMap('tables').set('t1', 'x');
  const s1 = Y.encodeStateAsUpdate(a);
  b.getMap('tables').set('t2', 'y');
  const s2 = Y.encodeStateAsUpdate(b);
  a.getMap('draft').set('k', 1);
  b.getMap('tables').delete('t1');
  const frames = [persisted[0], s1, persisted[1], s2, persisted[2], persisted[3]];
  addScenario('all-covered-including-previous-full-states', frames, Y.encodeStateAsUpdate(a));
}
{
  // 삭제 전용 프레임: A 인코딩 뒤 도착한 삭제는 보존, 전에 도착한 삭제는 제거
  const a = newDoc(102);
  const b = newDoc(202);
  const persisted = relay(a, b);
  a.getMap('tables').set('t1', 'x');
  a.getMap('tables').set('t2', 'y');
  b.getMap('tables').delete('t1'); // 인코딩 전 삭제 (A 수신)
  const clientState = Y.encodeStateAsUpdate(a);
  b.getMap('tables').delete('t2'); // 인코딩 뒤 삭제
  addScenario('delete-only-frames', persisted, clientState);
}
{
  // 뒤처진 클라이언트의 전체 상태: 못 받은 프레임은 보존
  const a = newDoc(103);
  const b = newDoc(203);
  const persisted = relay(a, b);
  a.getMap('tables').set('t1', 'x');
  const stale = Y.encodeStateAsUpdate(a);
  b.getMap('tables').set('t2', 'y');
  b.getMap('draft').set('k', 'v');
  addScenario('stale-client-full-state', persisted, stale);
}
{
  // 중첩 타입 삭제(GC) 뒤 전체 상태가 생성·삭제 프레임을 모두 덮는다
  const a = newDoc(104);
  const b = newDoc(204);
  const persisted = relay(a, b);
  a.transact(() => {
    const t = new Y.Map();
    a.getMap('tables').set('t1', t);
    t.set('name', 'x');
    const cols = new Y.Array();
    t.set('columns', cols);
    cols.push([new Y.Map()]);
  });
  b.getMap('tables').delete('t1');
  a.getMap('tables').set('t2', 'y');
  addScenario('gc-after-nested-delete', persisted, Y.encodeStateAsUpdate(a));
}
{
  // 압축 경합: 혼자 남은 A가 압축본을 인코딩한 뒤 B의 마지막 update가 버퍼에 도착
  const a = newDoc(105);
  const b = newDoc(205);
  const persisted = relay(a, b);
  a.getMap('tables').set('t1', 'x');
  b.getMap('tables').set('t2', 'y');
  const compacted = Y.encodeStateAsUpdate(a);
  b.getMap('draft').set('bye', true);
  addScenario('compaction-with-late-buffer-update', persisted, compacted);
}

{
  // 리뷰 23: 🐶에 format(1,1,{}) → Yjs가 서로게이트 쌍 사이에서 Item을 쪼개 ContentString("��")이 된다.
  // 분할본 전체 상태는 clock·길이가 같아도 원본을 덮지 못한다(내용 대조). 원본을 보존해야 재오픈이 🐶다.
  const doc = newDoc(108);
  /** @type {Uint8Array[]} */
  const updates = [];
  doc.on('update', (u) => updates.push(u));
  const text = doc.getMap('m').set('t', new Y.Text());
  text.insert(0, '🐶');
  const original = Y.mergeUpdates(updates);
  updates.length = 0;
  text.format(1, 1, {});
  addScenario(
    'split-surrogate-state-keeps-original',
    [original],
    Y.encodeStateAsUpdate(doc),
    [],
    ['m'],
  );

  // 분할본에 같은 클라이언트의 Map 편집 하나를 더한 뒤 [원본, 분할본]에 원본을 재저장: 원본은 첫 자리 유지, 분할본은 보존
  doc.getMap('m').set('k', 1);
  const splitPlusEdit = Y.encodeStateAsUpdate(doc);
  addScenario(
    'resave-original-keeps-first-position',
    [original, splitPlusEdit],
    original,
    [],
    ['m'],
  );
}

// 반복 저장 수렴: 매 라운드 B가 편집(A 수신) → A 전체 저장. 라운드마다 보존 프레임이 0이어야 한다.
/** @type {{rounds: Array<{frames: string[], fullState: string, expectedKept: number[]}>, roots: string[]}} */
const convergence = { rounds: [], roots: ['tables', 'draft'] };
{
  const a = newDoc(106);
  const b = newDoc(206);
  fillErd(a, 20);
  const persisted = relay(a, b);
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  /** @type {Uint8Array[]} */
  let accumulated = [Y.encodeStateAsUpdate(a)];
  for (let round = 0; round < 10; round++) {
    persisted.length = 0;
    b.getMap('tables').get(`t${round}`).set('name', `renamed_${round}`);
    a.getMap('draft').set('round', round);
    if (round % 3 === 2) b.getMap('tables').delete(`t${round}`);
    const fullState = Y.encodeStateAsUpdate(a);
    const frames = [...accumulated, ...persisted];
    const kept = keptIndices(frames, fullState);
    convergence.rounds.push({
      frames: frames.map(b64),
      fullState: b64(fullState),
      expectedKept: kept,
    });
    accumulated = [...kept.map((i) => frames[i]), fullState];
  }
}

// 반복 저장 수렴 2: U+FFFD로 시작하는 Y.Text 본문(Markdown 유사)에 한 글자씩 추가하며 저장. 보존 프레임 0이어야 한다.
/** @type {{rounds: Array<{frames: string[], fullState: string, expectedKept: number[]}>, roots: string[]}} */
const convergenceReplacementChar = { rounds: [], roots: ['m'] };
{
  const a = newDoc(107);
  const b = newDoc(207);
  const text = a.getMap('m').set('body', new Y.Text());
  text.insert(0, '\uFFFD' + '회의록 본문 '.repeat(200));
  const persisted = relay(a, b);
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  let accumulated = [Y.encodeStateAsUpdate(a)];
  for (let round = 0; round < 10; round++) {
    persisted.length = 0;
    text.insert(text.length, String.fromCharCode(0x61 + round));
    b.getMap('m').get('body').insert(1, 'x'); // 다른 클라이언트의 편집(일반 문자)
    const fullState = Y.encodeStateAsUpdate(a);
    const frames = [...accumulated, ...persisted];
    const kept = keptIndices(frames, fullState);
    convergenceReplacementChar.rounds.push({
      frames: frames.map(b64),
      fullState: b64(fullState),
      expectedKept: kept,
    });
    accumulated = [...kept.map((i) => frames[i]), fullState];
  }
}

mkdirSync(outDir, { recursive: true });
writeFileSync(
  path.join(outDir, 'update-v1-coverage-cases.json'),
  JSON.stringify(cases, null, 1) + '\n',
);
writeFileSync(
  path.join(outDir, 'snapshot-reduce-scenarios.json'),
  JSON.stringify({ scenarios, convergence, convergenceReplacementChar }, null, 1) + '\n',
);
console.log(
  `cases=${cases.length} scenarios=${scenarios.length} rounds=${convergence.rounds.length} -> ${outDir}`,
);
