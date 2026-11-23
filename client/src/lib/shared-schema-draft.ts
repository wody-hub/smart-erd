import * as Y from 'yjs';
import type { ParsedRelation, ParsedTable, DdlParseResult } from './ddl-parser.js';
import type { DiagramPreviewPositionRecord } from './diagram-code-draft.js';
import { buildParsedSchemaHash } from './code-sync-schema-hash.js';
import { djb2 } from './hash.js';
import { parseDsl, type DslDictionary } from './dsl-parser.js';
import type { CodeModeSharedDraftSnapshot } from './code-mode-shared-draft.js';

/** code 모드 shared schema draft Y.Map 키 */
const SHARED_SCHEMA_DRAFT_KEY = 'sharedSchemaDraft';
/** shared schema draft write origin */
export const SHARED_SCHEMA_DRAFT_ORIGIN = 'shared-schema-draft';
/** shared schema draft mode 키 */
const SHARED_SCHEMA_DRAFT_MODE_KEY = 'mode';
/** shared schema draft tables 키 */
const SHARED_SCHEMA_DRAFT_TABLES_KEY = 'tables';
/** shared schema draft relations 키 */
const SHARED_SCHEMA_DRAFT_RELATIONS_KEY = 'relations';
/** shared schema draft positions 키 */
const SHARED_SCHEMA_DRAFT_POSITIONS_KEY = 'positions';
/** shared schema draft baseline revision 키 */
const SHARED_SCHEMA_DRAFT_BASELINE_KEY = 'baselineRevision';
/** shared schema draft schema hash 키 */
const SHARED_SCHEMA_DRAFT_SCHEMA_HASH_KEY = 'schemaHash';
/** shared schema draft updatedAt 키 */
const SHARED_SCHEMA_DRAFT_UPDATED_AT_KEY = 'updatedAt';
/** shared schema draft intentional blank 키 */
const SHARED_SCHEMA_DRAFT_INTENTIONAL_BLANK_KEY = 'isIntentionalBlank';
/** shared schema draft confirmed blank 키 */
const SHARED_SCHEMA_DRAFT_CONFIRMED_BLANK_KEY = 'isConfirmedBlank';
/** shared schema draft 작성자 편집 기준선 키 */
const SHARED_SCHEMA_DRAFT_EDIT_BASELINE_KEY = 'editBaseline';
/** 기준선이 짝지어진 초안 내용 해시 키 (매 초안 쓰기마다 갱신 — 구형 작성기가 초안을 다시 쓰면 어긋난다) */
const SHARED_SCHEMA_DRAFT_EDIT_BASELINE_DRAFT_HASH_KEY = 'editBaselineDraftHash';

/**
 * 초안 내용(테이블·관계) 해시. 작성자 기준선이 이 초안과 짝인지 확인하는 데 쓴다.
 *
 * @param tables    초안 테이블
 * @param relations 초안 관계
 * @returns 해시
 */
function draftContentHash(tables: readonly ParsedTable[], relations: readonly ParsedRelation[]) {
  return djb2(JSON.stringify([tables, relations]));
}

/**
 * 작성자 편집 기준선 (직렬화). 작성자 편집기가 문서와 마지막으로 맞춰졌을 때의 텍스트를 파싱한 줄과, 각 줄이
 * 가리키던 문서 항목 ID다. 오버레이가 작성자 적용과 같은 작성기 입력을 쓰게 한다.
 */
export interface SharedDraftBaseline {
  /** 기준선 테이블 (파싱 결과) */
  tables: ParsedTable[];
  /** 테이블별 문서 항목 ID (테이블 ID와 컬럼 ID 목록, 모르면 null) */
  ids: { table: string | null; columns: (string | null)[] }[];
}

/** code 모드 shared schema draft snapshot */
export interface SharedSchemaDraftSnapshot {
  /** draft 모드 */
  mode: 'dsl';
  /** draft 생성 시점의 persisted baseline revision */
  baselineRevision: string | null;
  /** draft schema hash */
  schemaHash: string | null;
  /** shared schema draft 테이블 목록 */
  tables: ParsedTable[];
  /** shared schema draft 관계 목록 */
  relations: ParsedRelation[];
  /** 신규 draft 테이블 위치 정보 */
  positions: DiagramPreviewPositionRecord;
  /** 사용자가 의도적으로 빈 코드를 저장했는지 여부 */
  isIntentionalBlank: boolean;
  /** intentional blank가 실제 사용자 입력으로 확인된 상태인지 여부 */
  isConfirmedBlank: boolean;
  /** 마지막 갱신 시각 (epoch ms) */
  updatedAt: number | null;
  /** 작성자 편집 기준선 (없으면 오버레이가 현재 문서로 만든다) */
  baseline?: SharedDraftBaseline | null;
}

/**
 * legacy shared code draft graph에서 위치 정보만 추출한다.
 *
 * @param snapshot legacy code-mode shared draft snapshot
 * @returns preview 위치 레코드
 */
export function extractLegacyDraftPositions(
  snapshot: CodeModeSharedDraftSnapshot,
): DiagramPreviewPositionRecord {
  const normalized: DiagramPreviewPositionRecord = {};

  for (const node of snapshot.graph?.nodes ?? []) {
    const x = node?.position?.x;
    const y = node?.position?.y;
    if (
      typeof x !== 'number' ||
      !Number.isFinite(x) ||
      typeof y !== 'number' ||
      !Number.isFinite(y)
    ) {
      continue;
    }
    normalized[node.id] = { x, y };
  }

  return normalized;
}

/**
 * Y.Doc에서 shared schema draft 루트 Y.Map을 반환한다.
 *
 * @param doc 대상 Y.Doc
 * @returns shared schema draft Y.Map
 */
export function getSharedSchemaDraftMap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap(SHARED_SCHEMA_DRAFT_KEY) as Y.Map<unknown>;
}

/**
 * raw JSON 문자열을 배열로 역직렬화한다.
 *
 * @param raw raw JSON 문자열
 * @returns 배열 또는 빈 배열
 */
function parseArrayJson<T>(raw: unknown): T[] {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return [];
  }

  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

/**
 * preview 위치 저장값을 정규화한다.
 *
 * @param value 외부 입력 값
 * @returns 유효한 preview 위치 레코드
 */
function normalizePreviewPositions(value: unknown): DiagramPreviewPositionRecord {
  if (!value || typeof value !== 'object') {
    return {};
  }

  const normalized: DiagramPreviewPositionRecord = {};
  for (const [nodeId, position] of Object.entries(value)) {
    if (!position || typeof position !== 'object') {
      continue;
    }
    const x = (position as { x?: unknown }).x;
    const y = (position as { y?: unknown }).y;
    if (
      typeof x !== 'number' ||
      !Number.isFinite(x) ||
      typeof y !== 'number' ||
      !Number.isFinite(y)
    ) {
      continue;
    }
    normalized[nodeId] = { x, y };
  }
  return normalized;
}

/**
 * raw positions JSON 문자열을 역직렬화한다.
 *
 * @param raw raw JSON 문자열
 * @returns preview 위치 레코드
 */
function parsePositionsJson(raw: unknown): DiagramPreviewPositionRecord {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return {};
  }

  try {
    return normalizePreviewPositions(JSON.parse(raw));
  } catch {
    return {};
  }
}

/**
 * shared schema draft snapshot 전체를 읽는다.
 *
 * @param doc 대상 Y.Doc
 * @returns shared schema draft snapshot
 */
export function readSharedSchemaDraftSnapshot(doc: Y.Doc): SharedSchemaDraftSnapshot {
  const draftMap = getSharedSchemaDraftMap(doc);
  const updatedAt = draftMap.get(SHARED_SCHEMA_DRAFT_UPDATED_AT_KEY);
  const mode = draftMap.get(SHARED_SCHEMA_DRAFT_MODE_KEY);
  const baselineRevision = draftMap.get(SHARED_SCHEMA_DRAFT_BASELINE_KEY);
  const schemaHash = draftMap.get(SHARED_SCHEMA_DRAFT_SCHEMA_HASH_KEY);
  const tables = parseArrayJson<ParsedTable>(draftMap.get(SHARED_SCHEMA_DRAFT_TABLES_KEY));
  const relations = parseArrayJson<ParsedRelation>(draftMap.get(SHARED_SCHEMA_DRAFT_RELATIONS_KEY));
  // 작성자 기준선은 지금 초안과 짝일 때만 쓴다(구형 작성기가 초안만 다시 썼으면 버린다 — 현재 문서 기준선 폴백).
  const pairedBaseline =
    draftMap.get(SHARED_SCHEMA_DRAFT_EDIT_BASELINE_DRAFT_HASH_KEY) ===
    draftContentHash(tables, relations)
      ? parseEditBaselineJson(draftMap.get(SHARED_SCHEMA_DRAFT_EDIT_BASELINE_KEY))
      : null;

  return {
    mode: mode === 'dsl' ? 'dsl' : 'dsl',
    baselineRevision: typeof baselineRevision === 'string' ? baselineRevision : null,
    schemaHash: typeof schemaHash === 'string' ? schemaHash : null,
    tables,
    relations,
    positions: parsePositionsJson(draftMap.get(SHARED_SCHEMA_DRAFT_POSITIONS_KEY)),
    isIntentionalBlank: draftMap.get(SHARED_SCHEMA_DRAFT_INTENTIONAL_BLANK_KEY) === true,
    isConfirmedBlank: draftMap.get(SHARED_SCHEMA_DRAFT_CONFIRMED_BLANK_KEY) === true,
    updatedAt: typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? updatedAt : null,
    // 작성자 편집 기준선은 실린 경우에만 둔다(이전 형식 초안과 같은 모양 유지).
    ...(pairedBaseline ? { baseline: pairedBaseline } : {}),
  };
}

/**
 * 작성자 편집 기준선 저장값을 읽는다.
 *
 * @param raw raw JSON 문자열
 * @returns 기준선 (없거나 형식이 다르면 null)
 */
function parseEditBaselineJson(raw: unknown): SharedDraftBaseline | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<SharedDraftBaseline>;
    return Array.isArray(parsed.tables) && Array.isArray(parsed.ids)
      ? { tables: parsed.tables, ids: parsed.ids }
      : null;
  } catch {
    return null;
  }
}

/**
 * shared schema draft snapshot이 의미 있는 구조 또는 확정 blank 상태를 가지는지 판정한다.
 *
 * @param snapshot shared schema draft snapshot
 * @returns 복원/렌더 대상으로 볼 수 있으면 true
 */
export function hasSharedSchemaDraftContent(snapshot: SharedSchemaDraftSnapshot | null): boolean {
  if (!snapshot) {
    return false;
  }

  return (
    snapshot.tables.length > 0 ||
    snapshot.relations.length > 0 ||
    (snapshot.isIntentionalBlank && snapshot.isConfirmedBlank)
  );
}

/**
 * persisted 반영 이후 shared schema draft를 완전히 비워도 되는지 판정한다.
 *
 * `ERD 적용`/`최종 저장` 직후에는 shared schema draft가 구조를 더 이상 담지 않으면서
 * positions만 남는 경우가 있다. 이 상태는 code 모드 footer에서 다시 dirty로
 * 판정되는 원인이 되므로, post-apply reconcile 시에는 clean 상태로 정리한다.
 *
 * @param snapshot 현재 shared schema draft snapshot
 * @param appliedSchemaHash 방금 persisted에 반영한 schema hash
 * @returns shared schema draft를 clear해도 되면 true
 */
export function shouldClearSharedSchemaDraftAfterPersistedApply(
  snapshot: SharedSchemaDraftSnapshot | null,
  appliedSchemaHash: string | null,
): boolean {
  if (!snapshot) {
    return false;
  }

  if (!hasSharedSchemaDraftContent(snapshot)) {
    return Object.keys(snapshot.positions).length > 0;
  }

  return (
    snapshot.schemaHash != null &&
    appliedSchemaHash != null &&
    snapshot.schemaHash === appliedSchemaHash
  );
}

/**
 * shared schema draft snapshot 전체를 저장한다.
 *
 * @param doc 대상 Y.Doc
 * @param snapshot 저장할 shared schema draft snapshot
 * @param origin Yjs transaction origin
 * @returns 문서를 실제로 변경했으면 true, 이미 같은 값이라 생략했으면 false
 */
export function writeSharedSchemaDraftSnapshot(
  doc: Y.Doc,
  snapshot: Omit<SharedSchemaDraftSnapshot, 'updatedAt'>,
  origin: unknown,
): boolean {
  const draftMap = getSharedSchemaDraftMap(doc);
  const nextTables = JSON.stringify(snapshot.tables);
  const nextRelations = JSON.stringify(snapshot.relations);
  const nextPositions = JSON.stringify(snapshot.positions);
  const nextBaseline = snapshot.baseline ? JSON.stringify(snapshot.baseline) : null;
  const current = readSharedSchemaDraftSnapshot(doc);

  if (
    current.mode === snapshot.mode &&
    current.baselineRevision === snapshot.baselineRevision &&
    current.schemaHash === snapshot.schemaHash &&
    JSON.stringify(current.tables) === nextTables &&
    JSON.stringify(current.relations) === nextRelations &&
    JSON.stringify(current.positions) === nextPositions &&
    current.isIntentionalBlank === snapshot.isIntentionalBlank &&
    current.isConfirmedBlank === snapshot.isConfirmedBlank &&
    (current.baseline ? JSON.stringify(current.baseline) : null) === nextBaseline
  ) {
    return false;
  }

  doc.transact(() => {
    draftMap.set(SHARED_SCHEMA_DRAFT_MODE_KEY, snapshot.mode);
    draftMap.set(SHARED_SCHEMA_DRAFT_TABLES_KEY, nextTables);
    draftMap.set(SHARED_SCHEMA_DRAFT_RELATIONS_KEY, nextRelations);
    draftMap.set(SHARED_SCHEMA_DRAFT_POSITIONS_KEY, nextPositions);
    // 기준선은 내용이 바뀔 때만 쓴다(키 입력마다 큰 기준선을 다시 보내지 않는다). 짝 확인용 초안 해시는 매번 쓴다.
    if (nextBaseline) {
      if (draftMap.get(SHARED_SCHEMA_DRAFT_EDIT_BASELINE_KEY) !== nextBaseline) {
        draftMap.set(SHARED_SCHEMA_DRAFT_EDIT_BASELINE_KEY, nextBaseline);
      }
      draftMap.set(
        SHARED_SCHEMA_DRAFT_EDIT_BASELINE_DRAFT_HASH_KEY,
        draftContentHash(snapshot.tables, snapshot.relations),
      );
    } else {
      draftMap.delete(SHARED_SCHEMA_DRAFT_EDIT_BASELINE_KEY);
      draftMap.delete(SHARED_SCHEMA_DRAFT_EDIT_BASELINE_DRAFT_HASH_KEY);
    }

    if (snapshot.baselineRevision) {
      draftMap.set(SHARED_SCHEMA_DRAFT_BASELINE_KEY, snapshot.baselineRevision);
    } else {
      draftMap.delete(SHARED_SCHEMA_DRAFT_BASELINE_KEY);
    }

    if (snapshot.schemaHash) {
      draftMap.set(SHARED_SCHEMA_DRAFT_SCHEMA_HASH_KEY, snapshot.schemaHash);
    } else {
      draftMap.delete(SHARED_SCHEMA_DRAFT_SCHEMA_HASH_KEY);
    }

    if (snapshot.isIntentionalBlank) {
      draftMap.set(SHARED_SCHEMA_DRAFT_INTENTIONAL_BLANK_KEY, true);
    } else {
      draftMap.delete(SHARED_SCHEMA_DRAFT_INTENTIONAL_BLANK_KEY);
    }

    if (snapshot.isConfirmedBlank) {
      draftMap.set(SHARED_SCHEMA_DRAFT_CONFIRMED_BLANK_KEY, true);
    } else {
      draftMap.delete(SHARED_SCHEMA_DRAFT_CONFIRMED_BLANK_KEY);
    }

    draftMap.set(SHARED_SCHEMA_DRAFT_UPDATED_AT_KEY, Date.now());
  }, origin);
  return true;
}

/**
 * shared schema draft의 신규 draft 테이블 위치 정보를 갱신한다.
 *
 * @param doc 대상 Y.Doc
 * @param positions 저장할 preview 위치 레코드
 * @param origin Yjs transaction origin
 * @returns 없음
 */
export function writeSharedSchemaDraftPositions(
  doc: Y.Doc,
  positions: DiagramPreviewPositionRecord,
  origin: unknown,
): void {
  const draftMap = getSharedSchemaDraftMap(doc);
  const nextPositions = JSON.stringify(positions);
  if (draftMap.get(SHARED_SCHEMA_DRAFT_POSITIONS_KEY) === nextPositions) {
    return;
  }

  doc.transact(() => {
    draftMap.set(SHARED_SCHEMA_DRAFT_POSITIONS_KEY, nextPositions);
    draftMap.set(SHARED_SCHEMA_DRAFT_UPDATED_AT_KEY, Date.now());
  }, origin);
}

/**
 * shared schema draft 전체를 비운다.
 *
 * @param doc 대상 Y.Doc
 * @param origin Yjs transaction origin
 * @returns 없음
 */
export function clearSharedSchemaDraft(doc: Y.Doc, origin: unknown): void {
  const draftMap = getSharedSchemaDraftMap(doc);
  const hasContent =
    draftMap.has(SHARED_SCHEMA_DRAFT_TABLES_KEY) ||
    draftMap.has(SHARED_SCHEMA_DRAFT_RELATIONS_KEY) ||
    draftMap.has(SHARED_SCHEMA_DRAFT_POSITIONS_KEY) ||
    draftMap.has(SHARED_SCHEMA_DRAFT_BASELINE_KEY) ||
    draftMap.has(SHARED_SCHEMA_DRAFT_SCHEMA_HASH_KEY) ||
    draftMap.has(SHARED_SCHEMA_DRAFT_INTENTIONAL_BLANK_KEY) ||
    draftMap.has(SHARED_SCHEMA_DRAFT_CONFIRMED_BLANK_KEY);

  if (!hasContent) {
    return;
  }

  doc.transact(() => {
    draftMap.delete(SHARED_SCHEMA_DRAFT_MODE_KEY);
    draftMap.delete(SHARED_SCHEMA_DRAFT_TABLES_KEY);
    draftMap.delete(SHARED_SCHEMA_DRAFT_RELATIONS_KEY);
    draftMap.delete(SHARED_SCHEMA_DRAFT_POSITIONS_KEY);
    draftMap.delete(SHARED_SCHEMA_DRAFT_BASELINE_KEY);
    draftMap.delete(SHARED_SCHEMA_DRAFT_SCHEMA_HASH_KEY);
    draftMap.delete(SHARED_SCHEMA_DRAFT_INTENTIONAL_BLANK_KEY);
    draftMap.delete(SHARED_SCHEMA_DRAFT_CONFIRMED_BLANK_KEY);
    draftMap.delete(SHARED_SCHEMA_DRAFT_EDIT_BASELINE_KEY);
    draftMap.delete(SHARED_SCHEMA_DRAFT_EDIT_BASELINE_DRAFT_HASH_KEY);
    draftMap.set(SHARED_SCHEMA_DRAFT_UPDATED_AT_KEY, Date.now());
  }, origin);
}

/**
 * shared schema draft snapshot을 preview/generator 입력용 parsed schema로 변환한다.
 *
 * @param snapshot shared schema draft snapshot
 * @returns 최소 parsed schema 결과
 */
export function buildParseResultFromSharedSchemaDraft(
  snapshot: SharedSchemaDraftSnapshot,
): DdlParseResult {
  return {
    diagnostics: [],
    errors: [],
    tableRanges: [],
    tables: snapshot.tables,
    relations: snapshot.relations,
  };
}

/**
 * legacy code-mode shared draft를 shared schema draft snapshot으로 변환한다.
 *
 * 텍스트가 파싱 가능하면 schema draft로 승격하고, confirmed blank는 빈 schema draft로
 * 보존한다. 파싱 불가능한 legacy text는 자동 승격하지 않는다.
 *
 * @param snapshot legacy code-mode shared draft snapshot
 * @param dictionary DSL 사전 데이터
 * @returns shared schema draft snapshot 또는 null
 */
export function buildSharedSchemaDraftSnapshotFromLegacyCodeModeDraft(
  snapshot: CodeModeSharedDraftSnapshot,
  dictionary: DslDictionary,
): Omit<SharedSchemaDraftSnapshot, 'updatedAt'> | null {
  const positions = extractLegacyDraftPositions(snapshot);

  if (snapshot.isIntentionalBlank && snapshot.isConfirmedBlank) {
    return {
      mode: 'dsl',
      baselineRevision: snapshot.baselineRevision,
      schemaHash: null,
      tables: [],
      relations: [],
      positions,
      isIntentionalBlank: true,
      isConfirmedBlank: true,
    };
  }

  if (snapshot.text.trim().length === 0) {
    return null;
  }

  const parseResult = parseDsl(snapshot.text, dictionary);
  if (parseResult.result.tables.length === 0 && parseResult.result.relations.length === 0) {
    return null;
  }

  return {
    mode: 'dsl',
    baselineRevision: snapshot.baselineRevision,
    schemaHash: buildParsedSchemaHash(parseResult.result),
    tables: parseResult.result.tables,
    relations: parseResult.result.relations,
    positions,
    isIntentionalBlank: false,
    isConfirmedBlank: false,
  };
}
