import * as Y from 'yjs';
import { mergeThreeWayText } from './text-three-way-merge.js';
import type { PreviewDraftOverlayGraph } from './preview-draft-merge.js';

/** code 모드 shared draft Y.Map 키 */
const CODE_MODE_SHARED_DRAFT_KEY = 'codeModeSharedDraft';
/** code 모드 shared draft text write origin */
export const CODE_MODE_SHARED_DRAFT_TEXT_ORIGIN = 'code-mode-shared-draft';
/** code 모드 shared draft preview graph write origin */
export const CODE_MODE_SHARED_DRAFT_GRAPH_ORIGIN = 'code-preview-shared-draft';
/** code 모드 shared draft text 키 */
const CODE_MODE_SHARED_DRAFT_TEXT_KEY = 'text';
/** 동시 최초 입력도 병합되는 고정 루트 텍스트 키 */
const CODE_MODE_SHARED_DRAFT_ROOT_TEXT_KEY = 'codeModeSharedDraftText';
/** code 모드 shared draft preview graph 키 */
const CODE_MODE_SHARED_DRAFT_GRAPH_KEY = 'previewGraph';
/** code 모드 shared draft baseline revision 키 */
const CODE_MODE_SHARED_DRAFT_BASELINE_KEY = 'baselineRevision';
/** code 모드 shared draft updatedAt 키 */
const CODE_MODE_SHARED_DRAFT_UPDATED_AT_KEY = 'updatedAt';
/** code 모드 shared draft intentional blank 키 */
const CODE_MODE_SHARED_DRAFT_INTENTIONAL_BLANK_KEY = 'isIntentionalBlank';
/** code 모드 shared draft confirmed blank 키 */
const CODE_MODE_SHARED_DRAFT_CONFIRMED_BLANK_KEY = 'isConfirmedBlank';

/** code 모드 shared draft snapshot */
export interface CodeModeSharedDraftSnapshot {
  /** code 모드 shared DSL text */
  text: string;
  /** draft 생성 시점의 persisted baseline revision */
  baselineRevision: string | null;
  /** 사용자가 의도적으로 빈 코드를 저장했는지 여부 */
  isIntentionalBlank: boolean;
  /** intentional blank가 실제 사용자 입력으로 확인된 상태인지 여부 */
  isConfirmedBlank: boolean;
  /** 공유 preview overlay graph snapshot */
  graph: PreviewDraftOverlayGraph | null;
  /** 마지막 갱신 시각 (epoch ms) */
  updatedAt: number | null;
}

/**
 * Y.Doc에서 code 모드 shared draft 루트 Y.Map을 반환한다.
 *
 * @param doc 대상 Y.Doc
 * @returns code 모드 shared draft Y.Map
 */
export function getCodeModeSharedDraftMap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap(CODE_MODE_SHARED_DRAFT_KEY) as Y.Map<unknown>;
}

/**
 * code 모드 shared draft의 Y.Text를 반환한다.
 *
 * 조회 중에는 문서를 변경하지 않고, 없으면 null을 반환한다.
 *
 * @param doc 대상 Y.Doc
 * @returns code 모드 shared draft Y.Text 또는 null
 */
export function getCodeModeSharedDraftText(doc: Y.Doc): Y.Text | null {
  // 원격 적용 직후의 AbstractType도 getText로 구체화하며 update는 만들지 않는다.
  if (doc.share.has(CODE_MODE_SHARED_DRAFT_ROOT_TEXT_KEY)) {
    return doc.getText(CODE_MODE_SHARED_DRAFT_ROOT_TEXT_KEY);
  }
  const existing = getCodeModeSharedDraftMap(doc).get(CODE_MODE_SHARED_DRAFT_TEXT_KEY);
  return existing instanceof Y.Text ? existing : null;
}

/** 준비된 쓰기 트랜잭션 안에서만 누락된 텍스트를 생성한다. */
function ensureCodeModeSharedDraftText(doc: Y.Doc): Y.Text {
  if (doc.share.has(CODE_MODE_SHARED_DRAFT_ROOT_TEXT_KEY)) {
    return doc.getText(CODE_MODE_SHARED_DRAFT_ROOT_TEXT_KEY);
  }
  // 구형 중첩 Y.Text가 있으면 그대로 쓴다(루트로 복사하지 않는다). 두 협업자가 동시에 복사하면 병합본에
  // 원문이 두 번 들어가므로, 승격은 멱등이어야 한다.
  const legacy = getCodeModeSharedDraftText(doc);
  if (legacy) return legacy;
  return doc.getText(CODE_MODE_SHARED_DRAFT_ROOT_TEXT_KEY);
}

/**
 * 공유 초안의 원문(루트·중첩 Y.Text)과 코드 모드 초안 맵 변경을 함께 구독한다.
 * 오버레이·패널이 schema 맵만 구독하면 원문 변경 알림을 놓친다(I1).
 *
 * @param doc      Y.Doc
 * @param listener 변경 콜백
 * @returns 구독 해제 함수
 */
export function observeCodeModeSharedDraft(doc: Y.Doc, listener: () => void): () => void {
  const map = getCodeModeSharedDraftMap(doc);
  const root = doc.getText(CODE_MODE_SHARED_DRAFT_ROOT_TEXT_KEY);
  map.observeDeep(listener);
  root.observe(listener);
  return () => {
    map.unobserveDeep(listener);
    root.unobserve(listener);
  };
}

/** base 텍스트 기반 병합 쓰기 결과 */
export interface CodeModeSharedDraftTextWriteResult {
  /** 문서를 실제로 바꿨는지 */
  changed: boolean;
  /** 쓰기 후 공유 원문 (상대 변경과 병합됐으면 내 원문과 다를 수 있다) */
  text: string;
}

/**
 * 내 원문을 공유 원문에 증분으로 반영한다. 마지막 동기화 기준(base) 이후 상대가 공유 원문을 바꿨으면
 * 줄 단위 3-way 병합으로 상대 변경을 보존한다(낡은 내 원문으로 전체를 덮지 않는다).
 *
 * @param doc              Y.Doc
 * @param text             내 현재 원문
 * @param baseText         마지막으로 동기화한 공유 원문 (모르면 undefined — 증분만 적용)
 * @param baselineRevision persisted baseline revision
 * @param isIntentionalBlank 의도적 빈 초안
 * @param isConfirmedBlank 확인된 빈 초안
 * @param origin           Yjs origin
 * @returns 변경 여부와 쓰기 후 공유 원문
 */
export function writeCodeModeSharedDraftTextMerged(
  doc: Y.Doc,
  text: string,
  baseText: string | undefined,
  baselineRevision: string | null,
  isIntentionalBlank: boolean,
  isConfirmedBlank: boolean,
  origin: unknown,
): CodeModeSharedDraftTextWriteResult {
  const current = readCodeModeSharedDraftText(doc);
  const merged =
    baseText !== undefined && current !== baseText && current !== text
      ? mergeThreeWayText(baseText, text, current)
      : text;
  const changed = writeCodeModeSharedDraftTextSnapshot(
    doc,
    merged,
    baselineRevision,
    isIntentionalBlank,
    isConfirmedBlank,
    origin,
  );
  return { changed, text: merged };
}

/**
 * code 모드 shared draft text를 읽는다.
 *
 * @param doc 대상 Y.Doc
 * @returns 현재 shared draft text
 */
export function readCodeModeSharedDraftText(doc: Y.Doc): string {
  return getCodeModeSharedDraftText(doc)?.toString() ?? '';
}

/**
 * Y.Text 내용을 `next`로 바꾸되, 공통 앞·뒤 구간은 건드리지 않고 달라진 가운데 구간만 교체한다.
 *
 * 전체 삭제 후 재삽입은 동시 편집(또는 되먹임 루프)에서 문서 이력을 폭증시키고
 * 두 클라이언트가 서로 덮어쓰는 문제를 키우므로, 최소 변경만 적용한다.
 * UTF-16 서로게이트 쌍은 경계에서 쪼개지 않는다.
 *
 * @param yText 대상 Y.Text
 * @param next  반영할 새 텍스트
 * @returns 없음
 */
function applyMinimalTextChange(yText: Y.Text, next: string): void {
  const current = yText.toString();
  if (current === next) {
    return;
  }

  const maxPrefix = Math.min(current.length, next.length);
  let prefix = 0;
  while (prefix < maxPrefix && current.charCodeAt(prefix) === next.charCodeAt(prefix)) {
    prefix += 1;
  }
  if (prefix > 0 && isHighSurrogate(current.charCodeAt(prefix - 1))) {
    prefix -= 1;
  }

  const maxSuffix = Math.min(current.length, next.length) - prefix;
  let suffix = 0;
  while (
    suffix < maxSuffix &&
    current.charCodeAt(current.length - 1 - suffix) === next.charCodeAt(next.length - 1 - suffix)
  ) {
    suffix += 1;
  }
  if (suffix > 0 && isLowSurrogate(current.charCodeAt(current.length - suffix))) {
    suffix -= 1;
  }

  const deleteLength = current.length - prefix - suffix;
  const insertText = next.slice(prefix, next.length - suffix);
  if (deleteLength > 0) {
    yText.delete(prefix, deleteLength);
  }
  if (insertText.length > 0) {
    yText.insert(prefix, insertText);
  }
}

/**
 * UTF-16 high surrogate 여부를 반환한다.
 *
 * @param code charCode
 * @returns high surrogate면 true
 */
function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

/**
 * UTF-16 low surrogate 여부를 반환한다.
 *
 * @param code charCode
 * @returns low surrogate면 true
 */
function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * code 모드 shared draft text를 통째로 교체한다.
 *
 * @param doc 대상 Y.Doc
 * @param text 저장할 text
 * @param origin Yjs transaction origin
 * @returns 없음
 */
export function replaceCodeModeSharedDraftText(doc: Y.Doc, text: string, origin: unknown): void {
  const currentText = readCodeModeSharedDraftText(doc);
  if (currentText === text) {
    return;
  }

  doc.transact(() => {
    applyMinimalTextChange(ensureCodeModeSharedDraftText(doc), text);
  }, origin);
}

/**
 * code 모드 shared draft baseline revision을 읽는다.
 *
 * @param doc 대상 Y.Doc
 * @returns baseline revision 또는 null
 */
export function readCodeModeSharedDraftBaselineRevision(doc: Y.Doc): string | null {
  const value = getCodeModeSharedDraftMap(doc).get(CODE_MODE_SHARED_DRAFT_BASELINE_KEY);
  return typeof value === 'string' ? value : null;
}

/**
 * code 모드 shared draft intentional blank 여부를 읽는다.
 *
 * @param doc 대상 Y.Doc
 * @returns intentional blank 여부
 */
export function readCodeModeSharedDraftIntentionalBlank(doc: Y.Doc): boolean {
  return getCodeModeSharedDraftMap(doc).get(CODE_MODE_SHARED_DRAFT_INTENTIONAL_BLANK_KEY) === true;
}

/**
 * code 모드 shared draft confirmed blank 여부를 읽는다.
 *
 * @param doc 대상 Y.Doc
 * @returns confirmed blank 여부
 */
export function readCodeModeSharedDraftConfirmedBlank(doc: Y.Doc): boolean {
  return getCodeModeSharedDraftMap(doc).get(CODE_MODE_SHARED_DRAFT_CONFIRMED_BLANK_KEY) === true;
}

/**
 * code 모드 shared draft baseline revision을 저장한다.
 *
 * @param doc 대상 Y.Doc
 * @param baselineRevision 저장할 baseline revision
 * @param origin Yjs transaction origin
 * @returns 없음
 */
export function writeCodeModeSharedDraftBaselineRevision(
  doc: Y.Doc,
  baselineRevision: string | null,
  origin: unknown,
): void {
  const draftMap = getCodeModeSharedDraftMap(doc);
  doc.transact(() => {
    if (baselineRevision) {
      draftMap.set(CODE_MODE_SHARED_DRAFT_BASELINE_KEY, baselineRevision);
    } else {
      draftMap.delete(CODE_MODE_SHARED_DRAFT_BASELINE_KEY);
    }
    draftMap.set(CODE_MODE_SHARED_DRAFT_UPDATED_AT_KEY, Date.now());
  }, origin);
}

/**
 * code 모드 shared draft text와 baseline revision을 한 번의 트랜잭션으로 저장한다.
 *
 * 텍스트와 baseline이 모두 동일하면 아무 작업도 하지 않는다.
 *
 * @param doc 대상 Y.Doc
 * @param text 저장할 DSL text
 * @param baselineRevision 저장할 baseline revision
 * @param origin Yjs transaction origin
 * @returns 문서를 실제로 변경했으면 true, 이미 같은 값이라 생략했으면 false
 */
export function writeCodeModeSharedDraftTextSnapshot(
  doc: Y.Doc,
  text: string,
  baselineRevision: string | null,
  isIntentionalBlank: boolean,
  isConfirmedBlank: boolean,
  origin: unknown,
): boolean {
  const draftMap = getCodeModeSharedDraftMap(doc);
  const currentText = readCodeModeSharedDraftText(doc);
  const currentBaseline = readCodeModeSharedDraftBaselineRevision(doc);
  const currentIntentionalBlank = readCodeModeSharedDraftIntentionalBlank(doc);
  const currentConfirmedBlank = readCodeModeSharedDraftConfirmedBlank(doc);
  if (
    currentText === text &&
    currentBaseline === baselineRevision &&
    currentIntentionalBlank === isIntentionalBlank &&
    currentConfirmedBlank === isConfirmedBlank
  ) {
    return false;
  }

  doc.transact(() => {
    if (currentText !== text) {
      applyMinimalTextChange(ensureCodeModeSharedDraftText(doc), text);
    }

    if (baselineRevision) {
      draftMap.set(CODE_MODE_SHARED_DRAFT_BASELINE_KEY, baselineRevision);
    } else {
      draftMap.delete(CODE_MODE_SHARED_DRAFT_BASELINE_KEY);
    }

    if (isIntentionalBlank) {
      draftMap.set(CODE_MODE_SHARED_DRAFT_INTENTIONAL_BLANK_KEY, true);
    } else {
      draftMap.delete(CODE_MODE_SHARED_DRAFT_INTENTIONAL_BLANK_KEY);
    }

    if (isConfirmedBlank) {
      draftMap.set(CODE_MODE_SHARED_DRAFT_CONFIRMED_BLANK_KEY, true);
    } else {
      draftMap.delete(CODE_MODE_SHARED_DRAFT_CONFIRMED_BLANK_KEY);
    }

    draftMap.set(CODE_MODE_SHARED_DRAFT_UPDATED_AT_KEY, Date.now());
  }, origin);
  return true;
}

/**
 * raw preview overlay graph JSON을 역직렬화한다.
 *
 * @param raw 저장된 raw JSON
 * @returns preview overlay graph 또는 null
 */
function parseCodeModeSharedDraftGraph(raw: unknown): PreviewDraftOverlayGraph | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return null;
  }

  try {
    const parsed = JSON.parse(raw) as Partial<PreviewDraftOverlayGraph>;
    if (!Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) {
      return null;
    }
    return {
      nodes: parsed.nodes as PreviewDraftOverlayGraph['nodes'],
      edges: parsed.edges as PreviewDraftOverlayGraph['edges'],
    };
  } catch {
    return null;
  }
}

/**
 * code 모드 shared draft preview overlay graph snapshot을 읽는다.
 *
 * @param doc 대상 Y.Doc
 * @returns preview overlay graph 또는 null
 */
export function readCodeModeSharedDraftGraph(doc: Y.Doc): PreviewDraftOverlayGraph | null {
  const raw = getCodeModeSharedDraftMap(doc).get(CODE_MODE_SHARED_DRAFT_GRAPH_KEY);
  return parseCodeModeSharedDraftGraph(raw);
}

/**
 * code 모드 shared draft preview overlay graph snapshot을 저장한다.
 *
 * graph가 null이면 preview graph snapshot을 제거한다.
 *
 * @param doc 대상 Y.Doc
 * @param graph 저장할 preview overlay graph
 * @param origin Yjs transaction origin
 * @returns 없음
 */
export function writeCodeModeSharedDraftGraph(
  doc: Y.Doc,
  graph: PreviewDraftOverlayGraph | null,
  origin: unknown,
): void {
  const draftMap = getCodeModeSharedDraftMap(doc);
  const nextSerialized = graph ? JSON.stringify(graph) : null;
  const currentSerialized = draftMap.get(CODE_MODE_SHARED_DRAFT_GRAPH_KEY);
  if (currentSerialized === nextSerialized) {
    return;
  }

  doc.transact(() => {
    if (nextSerialized) {
      draftMap.set(CODE_MODE_SHARED_DRAFT_GRAPH_KEY, nextSerialized);
    } else {
      draftMap.delete(CODE_MODE_SHARED_DRAFT_GRAPH_KEY);
    }
    draftMap.set(CODE_MODE_SHARED_DRAFT_UPDATED_AT_KEY, Date.now());
  }, origin);
}

/**
 * code 모드 shared draft 전체를 비운다.
 *
 * text, baseline revision, preview overlay graph, blank 플래그를 모두 제거하여
 * draft가 published 상태로 승격된 뒤 재부트스트랩에 다시 잡히지 않게 한다.
 *
 * @param doc 대상 Y.Doc
 * @param origin Yjs transaction origin
 * @returns 없음
 */
export function clearCodeModeSharedDraft(doc: Y.Doc, origin: unknown): void {
  const draftMap = getCodeModeSharedDraftMap(doc);
  const yText = getCodeModeSharedDraftText(doc);

  const hasText = (yText?.length ?? 0) > 0;
  const hasGraph = draftMap.has(CODE_MODE_SHARED_DRAFT_GRAPH_KEY);
  const hasBaseline = draftMap.has(CODE_MODE_SHARED_DRAFT_BASELINE_KEY);
  const hasIntentionalBlank = draftMap.has(CODE_MODE_SHARED_DRAFT_INTENTIONAL_BLANK_KEY);
  const hasConfirmedBlank = draftMap.has(CODE_MODE_SHARED_DRAFT_CONFIRMED_BLANK_KEY);

  if (!hasText && !hasGraph && !hasBaseline && !hasIntentionalBlank && !hasConfirmedBlank) {
    return;
  }

  doc.transact(() => {
    if (yText && yText.length > 0) {
      yText.delete(0, yText.length);
    }
    draftMap.delete(CODE_MODE_SHARED_DRAFT_GRAPH_KEY);
    draftMap.delete(CODE_MODE_SHARED_DRAFT_BASELINE_KEY);
    draftMap.delete(CODE_MODE_SHARED_DRAFT_INTENTIONAL_BLANK_KEY);
    draftMap.delete(CODE_MODE_SHARED_DRAFT_CONFIRMED_BLANK_KEY);
    draftMap.set(CODE_MODE_SHARED_DRAFT_UPDATED_AT_KEY, Date.now());
  }, origin);
}

/**
 * code 모드 shared draft snapshot 전체를 읽는다.
 *
 * @param doc 대상 Y.Doc
 * @returns shared draft snapshot
 */
export function readCodeModeSharedDraftSnapshot(doc: Y.Doc): CodeModeSharedDraftSnapshot {
  const draftMap = getCodeModeSharedDraftMap(doc);
  const updatedAt = draftMap.get(CODE_MODE_SHARED_DRAFT_UPDATED_AT_KEY);

  return {
    text: readCodeModeSharedDraftText(doc),
    baselineRevision: readCodeModeSharedDraftBaselineRevision(doc),
    isIntentionalBlank: readCodeModeSharedDraftIntentionalBlank(doc),
    isConfirmedBlank: readCodeModeSharedDraftConfirmedBlank(doc),
    graph: readCodeModeSharedDraftGraph(doc),
    updatedAt: typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? updatedAt : null,
  };
}
