import { normalizeBlockDisplayName } from './dsl-block-display.js';
import {
  createDictionaryProjectionSource,
  indexByLogicalName,
  projectNodesForOutput,
  projectTableData,
} from './dictionary-projection.js';
import type { Domain, Term } from '../types/dictionary.js';
import { extractColId } from './handle-id.js';
import { formatDslTableLines, resolveTableLogicalName, type DslFkRef } from './dsl-generator.js';
import type { DslGeneratorDictionary } from './dsl-generator.js';
import type {
  BlockRange,
  DslProjection,
  ProjectionSnapshot,
  TableBlock,
  TextPatch,
  TextPatchBatch,
  BlockRelationMetadata,
} from './dsl-block-contracts.js';

export type * from './dsl-block-contracts.js';

/** 문자열 ID를 UTF-16 코드 단위 순서로 비교한다. */
function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * 투영에 쓸 수 있는(물리명이 있는) 용어·도메인 항목인지 판정한다. 부분 항목(이름 전용 사전 뷰)은
 * 투영 입력에서 제외해 저장값을 그대로 보이게 한다.
 *
 * @param entry 사전 항목
 * @returns 완전한 항목이면 true
 */
function isProjectable<T extends { physicalName?: string } | { physicalType?: string }>(
  entry: T,
): boolean {
  return (
    typeof (entry as { physicalName?: string }).physicalName === 'string' ||
    typeof (entry as { physicalType?: string }).physicalType === 'string'
  );
}

/**
 * 스냅샷의 저장 노드를 현재 사전 투영값으로 바꾼다 (화면·DDL·Excel과 같은 값, I4·QA B2).
 *
 * @param snapshot 일반 데이터 스냅샷
 * @returns 투영값을 담은 일반 노드 (문서에 쓰지 않는다)
 */
function projectSnapshotNodes(snapshot: ProjectionSnapshot): ProjectionSnapshot['nodes'] {
  const source = createDictionaryProjectionSource({
    terms: snapshot.dictionary.terms.filter(isProjectable) as Term[],
    domains: snapshot.dictionary.domains.filter(isProjectable) as Domain[],
    words: snapshot.dictionary.words ?? [],
    retiredTerms: snapshot.dictionary.retiredTerms ?? [],
  });
  // 전체 DSL 생성과 같은 투영 판정(확인 여부)을 써서 블록 DSL과 전체 DSL의 출력이 같다(I4).
  const verified = snapshot.dictionary.verified ?? false;
  return projectNodesForOutput(snapshot.nodes, (data) =>
    projectTableData(data, source, { verified }),
  );
}

/** 반복 생성에서 공유할 순수 스냅샷 인덱스를 만든다. */
function buildContext(snapshot: ProjectionSnapshot) {
  const projected = projectSnapshotNodes(snapshot);
  const nodes = new Map(projected.map((node) => [node.id, node]));
  // FK 참조 이름도 투영된 부모 컬럼에서 읽는다(QA: parent.옛번호).
  const columns = new Map(
    projected.map((node) => [node.id, new Map(node.data.columns.map((col) => [col.id, col]))]),
  );
  const incoming = new Map<string, ProjectionSnapshot['edges']>();
  for (const edge of snapshot.edges) {
    const list = incoming.get(edge.target) ?? [];
    list.push(edge);
    incoming.set(edge.target, list);
  }
  const terms = new Map(snapshot.dictionary.terms.map((term) => [term.id, term]));
  const domains = new Map(snapshot.dictionary.domains.map((domain) => [domain.id, domain]));
  const dictionary: DslGeneratorDictionary = {
    findTermById: (id) => terms.get(id),
    findDomainById: (id) => domains.get(id),
  };
  return { nodes, columns, incoming, terms, dictionary };
}

/** 공용 인덱스를 사용해 단일 블록과 텍스트 밖 원본 정보를 생성한다. */
function generateIndexedBlock(
  tableId: string,
  context: ReturnType<typeof buildContext>,
): TableBlock {
  const node = context.nodes.get(tableId);
  if (!node) throw new Error(`Unknown projection table: ${tableId}`);
  const refs = new Map<string, DslFkRef>();
  const selected = new Map<string, BlockRelationMetadata>();
  const relations: BlockRelationMetadata[] = [];
  const parents = new Set<string>();
  for (const edge of context.incoming.get(tableId) ?? []) {
    parents.add(edge.source);
    const sourceColumnId = edge.sourceHandle
      ? extractColId(edge.sourceHandle, edge.source)
      : undefined;
    const targetColumnId = edge.targetHandle
      ? extractColId(edge.targetHandle, edge.target)
      : undefined;
    const relation: BlockRelationMetadata = {
      edge: structuredClone(edge),
      sourceColumnId,
      targetColumnId,
      emitted: false,
    };
    relations.push(relation);
    const parent = context.nodes.get(edge.source);
    const sourceCol =
      sourceColumnId === undefined
        ? undefined
        : context.columns.get(edge.source)?.get(sourceColumnId);
    const targetCol =
      targetColumnId === undefined
        ? undefined
        : context.columns.get(edge.target)?.get(targetColumnId);
    if (!parent || !sourceCol || !targetCol) continue;
    const previous = selected.get(targetCol.id);
    if (previous) previous.emitted = false;
    relation.emitted = true;
    selected.set(targetCol.id, relation);
    refs.set(targetCol.id, {
      parentTableLogical: resolveTableLogicalName(parent),
      parentColLogical: sourceCol.logicalName || sourceCol.name,
    });
  }
  // 단위 A의 식별자 이스케이프 한계를 유지한다. 표시 행의 CR/LF는 공백 하나로
  // 정규화하고 원본 이름은 sidecar에 보존한다(사전 원본은 입력 스냅샷에 유지).
  const text =
    formatDslTableLines(node, context.dictionary, (id) => refs.get(id))
      .map(normalizeBlockDisplayName)
      .join('\n') + '\n';
  const lines = text.split('\n');
  let offset = lines[0].length + 1;
  const columnRanges = node.data.columns.map((column, index) => {
    const length = lines[index + 1].length;
    const range = {
      columnId: column.id,
      logicalName: column.logicalName || column.name,
      start: offset,
      end: offset + length,
      startLine: index + 2,
      endLine: index + 2,
      startColumn: 1,
      endColumn: length + 1,
    };
    offset += length + 1;
    return range;
  });
  const termIds = new Set<number>();
  const domainIds = new Set<number>();
  if (node.data.tableTermId != null) termIds.add(node.data.tableTermId);
  for (const column of node.data.columns) {
    if (column.termId != null) termIds.add(column.termId);
    if (column.domainId != null) domainIds.add(column.domainId);
  }
  for (const termId of termIds) {
    const domainId = context.terms.get(termId)?.domainId;
    if (domainId != null) domainIds.add(domainId);
  }
  return {
    tableId,
    text,
    tableRange: {
      start: 0,
      end: text.length,
      startLine: 1,
      endLine: lines.length,
      startColumn: 1,
      endColumn: 1,
    },
    columnRanges,
    dependencies: {
      tableIds: [...parents].sort(compareId),
      termIds: [...termIds].sort((a, b) => a - b),
      domainIds: [...domainIds].sort((a, b) => a - b),
    },
    metadata: {
      tableId,
      tablePhysicalName: node.data.label,
      tableLogicalName: node.data.logicalTableName,
      tableTermId: node.data.tableTermId,
      columnIds: node.data.columns.map((column) => column.id),
      columns: structuredClone(node.data.columns),
      relations,
      unrepresentedRelationIds: relations
        .filter((relation) => !relation.emitted)
        .map((relation) => relation.edge.id),
    },
  };
}

/**
 * ID로 부모를 조회하고 기존 DSL 포맷으로 한 테이블을 생성한다.
 * 날짜 헤더 없이 LF를 사용하며 컬럼·FK 우선순위는 입력 순서를 따른다.
 * @param tableId 대상 테이블 ID
 * @param snapshot 일관된 일반 데이터 스냅샷
 * @returns 블록 내부 기준 범위와 손실 없는 sidecar
 */
export function generateTableBlock(tableId: string, snapshot: ProjectionSnapshot): TableBlock {
  return generateIndexedBlock(tableId, buildContext(snapshot));
}

/** 기존 블록의 범위를 전체 투영 좌표로 이동한다. */
function moveRange(range: BlockRange, block: TableBlock, offset: number, line: number): BlockRange {
  return {
    ...range,
    start: range.start - block.tableRange.start + offset,
    end: range.end - block.tableRange.start + offset,
    startLine: range.startLine - block.tableRange.startLine + line,
    endLine: range.endLine - block.tableRange.startLine + line,
  };
}

/** 정렬된 블록을 결합하고 범위를 새 텍스트에 맞춰 재계산한다. */
function assemble(revision: ProjectionSnapshot['revision'], input: TableBlock[]): DslProjection {
  let offset = 0;
  let line = 1;
  const blocks = input.map((block, index) => {
    if (index > 0) {
      offset++;
      line++;
    }
    const moved = {
      ...block,
      tableRange: moveRange(block.tableRange, block, offset, line),
      columnRanges: block.columnRanges.map((range) => ({
        ...range,
        ...moveRange(range, block, offset, line),
      })),
    };
    offset += block.text.length;
    line += block.tableRange.endLine - block.tableRange.startLine;
    return moved;
  });
  return { revision, text: blocks.map((block) => block.text).join('\n'), blocks };
}

/** 전체 스냅샷을 로캘 비의존 tableId 순서로 투영한다. */
export function generateProjection(snapshot: ProjectionSnapshot): DslProjection {
  const context = buildContext(snapshot);
  return assemble(
    snapshot.revision,
    [...context.nodes.keys()].sort(compareId).map((id) => generateIndexedBlock(id, context)),
  );
}

/** UTF-16 위치가 서로게이트 쌍 내부인지 검사한다. */
function insideCodePoint(text: string, offset: number): boolean {
  return (
    offset > 0 &&
    offset < text.length &&
    text.charCodeAt(offset - 1) >= 0xd800 &&
    text.charCodeAt(offset - 1) <= 0xdbff &&
    text.charCodeAt(offset) >= 0xdc00 &&
    text.charCodeAt(offset) <= 0xdfff
  );
}

/** 양쪽 문자열의 코드 포인트 경계를 지키며 최소 연속 치환을 계산한다. */
function contiguousPatch(previous: string, next: string, offset: number): TextPatch | undefined {
  if (previous === next) return undefined;
  let start = 0;
  while (start < previous.length && start < next.length && previous[start] === next[start]) start++;
  if (insideCodePoint(previous, start) || insideCodePoint(next, start)) start--;
  let end = previous.length;
  let nextEnd = next.length;
  while (end > start && nextEnd > start && previous[end - 1] === next[nextEnd - 1]) {
    end--;
    nextEnd--;
  }
  if (insideCodePoint(previous, end) || insideCodePoint(next, nextEnd)) {
    end++;
    nextEnd++;
  }
  return { start: offset + start, end: offset + end, text: next.slice(start, nextEnd) };
}

/**
 * 정렬된 블록을 병합 순회하여 이전 텍스트 기준 패치를 만든다.
 * 변경 블록은 최소 연속 diff, 삽입·삭제 블록은 구분 LF까지 소유한다.
 * @param prev 이전 투영
 * @param next 다음 투영
 * @returns 뒤에서부터 적용할 비중첩 패치 묶음
 */
export function diffProjection(prev: DslProjection, next: DslProjection): TextPatchBatch {
  const patches: TextPatch[] = [];
  let i = 0;
  let j = 0;
  let offset = 0;
  while (i < prev.blocks.length || j < next.blocks.length) {
    const oldBlock = prev.blocks[i];
    const newBlock = next.blocks[j];
    const order = !oldBlock ? 1 : !newBlock ? -1 : compareId(oldBlock.tableId, newBlock.tableId);
    if (order === 0 && oldBlock.text === newBlock.text && (i === 0) === (j === 0)) {
      offset += oldBlock.text.length + (i > 0 ? 1 : 0);
      i++;
      j++;
      continue;
    }
    const previous = order <= 0 ? (i > 0 ? '\n' : '') + oldBlock.text : '';
    const following = order >= 0 ? (j > 0 ? '\n' : '') + newBlock.text : '';
    const patch = contiguousPatch(previous, following, offset);
    if (patch) {
      const last = patches[patches.length - 1];
      // 인접 패치를 합쳐 불필요한 구분자 패치와 같은 위치 삽입을 없앤다.
      if (last && last.end === patch.start) {
        last.end = patch.end;
        last.text += patch.text;
      } else patches.push(patch);
    }
    offset += previous.length;
    if (order <= 0) i++;
    if (order >= 0) j++;
  }
  return { baseRevision: prev.revision, nextRevision: next.revision, patches };
}

/** 용어·도메인 사용 테이블의 역참조 인덱스. */
export interface DictionaryTableIndex {
  termToTables: Map<number, Set<string>>;
  domainToTables: Map<number, Set<string>>;
}

/** 역참조 인덱스에 항목 하나를 추가한다. */
function addUsage(
  index: Map<number, Set<string>>,
  id: number | null | undefined,
  tableId: string,
): void {
  if (id == null) return;
  const users = index.get(id) ?? new Set<string>();
  users.add(tableId);
  index.set(id, users);
}

/**
 * 테이블 용어·컬럼 용어·명시 및 용어 상속 도메인의 사용 인덱스를 만든다.
 * ID가 없는 테이블·컬럼은 논리명으로 자동 연결될 용어(읽기 시 추론)도 사용으로 본다.
 */
export function buildDictionaryTableIndex(snapshot: ProjectionSnapshot): DictionaryTableIndex {
  const termToTables = new Map<number, Set<string>>();
  const domainToTables = new Map<number, Set<string>>();
  const terms = new Map(snapshot.dictionary.terms.map((term) => [term.id, term]));
  const termByName = indexByLogicalName(snapshot.dictionary.terms);
  /**
   * 저장 참조 또는 논리명 추론으로 닿는 용어 ID.
   * @param termId 저장 참조
   * @param logicalName 논리명
   * @param unlinked 해제 표식
   * @returns 용어 ID 또는 undefined
   */
  const resolveTermId = (
    termId: number | undefined,
    logicalName: string | undefined,
    unlinked: boolean | undefined,
  ): number | undefined => {
    if (termId != null) return termId;
    if (unlinked || !logicalName?.trim()) return undefined;
    return termByName.get(logicalName.trim())?.id;
  };
  for (const node of snapshot.nodes) {
    const tableTermId = resolveTermId(
      node.data.tableTermId,
      node.data.logicalTableName,
      node.data.tableTermUnlinked,
    );
    addUsage(termToTables, tableTermId, node.id);
    addUsage(
      domainToTables,
      tableTermId == null ? undefined : terms.get(tableTermId)?.domainId,
      node.id,
    );
    for (const col of node.data.columns) {
      const termId = resolveTermId(col.termId, col.logicalName, col.termUnlinked);
      addUsage(termToTables, termId, node.id);
      addUsage(domainToTables, col.domainId, node.id);
      addUsage(domainToTables, termId == null ? undefined : terms.get(termId)?.domainId, node.id);
    }
  }
  return { termToTables, domainToTables };
}

/** 일반 데이터의 객체 키 순서와 무관한 비교 문자열을 만든다. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return (
      '{' +
      Object.keys(record)
        .sort(compareId)
        .filter((key) => record[key] !== undefined)
        .map((key) => JSON.stringify(key) + ':' + canonical(record[key]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value) ?? 'undefined';
}

/** ID가 같은 항목 중 추가·삭제·내용 변경된 ID를 반환한다. */
function changedIds<T extends { id: string | number }>(
  prev: T[],
  next: T[],
  view: (value: T) => unknown = (value) => value,
): Set<T['id']> {
  const before = new Map(prev.map((value) => [value.id, view(value)]));
  const after = new Map(next.map((value) => [value.id, view(value)]));
  const changed = new Set<T['id']>();
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const oldValue = before.get(id);
    const newValue = after.get(id);
    if (oldValue !== newValue && canonical(oldValue) !== canonical(newValue))
      changed.add(id as T['id']);
  }
  return changed;
}

/** 자식 테이블별 FK 순서를 추적하여 텍스트와 sidecar의 관계 순서를 유지한다. */
function fkOrderGroups(snapshot: ProjectionSnapshot): { id: string; edgeIds: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const edge of snapshot.edges) {
    const id = edge.target;
    const ids = groups.get(id) ?? [];
    ids.push(edge.id);
    groups.set(id, ids);
  }
  return [...groups].map(([id, edgeIds]) => ({ id, edgeIds }));
}

/**
 * 이전·다음 노드, 관계 양끝, 사전 사용자를 합집합한 뒤 FK 양방향 이웃으로 확장한다.
 * 삭제 전 endpoint와 새 endpoint를 모두 사용하며 위치·선택은 입력 계약에서 제외한다.
 */
export function affectedTableIds(prev: ProjectionSnapshot, next: ProjectionSnapshot): Set<string> {
  const affected = changedIds(prev.nodes, next.nodes, (node) => node.data);
  const edgeIds = changedIds(prev.edges, next.edges);
  const orderChanged =
    prev.edges === next.edges
      ? new Set<string>()
      : changedIds(fkOrderGroups(prev), fkOrderGroups(next));
  for (const edge of [...prev.edges, ...next.edges]) {
    if (edgeIds.has(edge.id) || orderChanged.has(edge.target)) {
      affected.add(edge.source);
      affected.add(edge.target);
    }
  }
  const termIds = changedIds(prev.dictionary.terms, next.dictionary.terms);
  for (const id of changedIds(
    prev.dictionary.retiredTerms ?? [],
    next.dictionary.retiredTerms ?? [],
  ))
    termIds.add(id);
  const domainIds = changedIds(prev.dictionary.domains, next.dictionary.domains);
  // 단어는 엄격 조합(자동 연결 판정)에 쓰이므로 바뀌면 ID 없는 컬럼이 있는 모든 테이블을 다시 만든다.
  if (changedIds(prev.dictionary.words ?? [], next.dictionary.words ?? []).size) {
    for (const snapshot of [prev, next]) {
      for (const node of snapshot.nodes) {
        if (
          (node.data.tableTermId == null && node.data.logicalTableName) ||
          node.data.columns.some((col) => col.termId == null && col.logicalName)
        )
          affected.add(node.id);
      }
    }
  }
  if (termIds.size || domainIds.size) {
    for (const snapshot of [prev, next]) {
      const index = buildDictionaryTableIndex(snapshot);
      for (const id of termIds)
        for (const tableId of index.termToTables.get(id) ?? []) affected.add(tableId);
      for (const id of domainIds)
        for (const tableId of index.domainToTables.get(id) ?? []) affected.add(tableId);
    }
  }
  const seeds = new Set(affected);
  for (const edge of [...prev.edges, ...next.edges]) {
    if (seeds.has(edge.source) || seeds.has(edge.target)) {
      affected.add(edge.source);
      affected.add(edge.target);
    }
  }
  return new Set([...affected].sort(compareId));
}

/**
 * 영향 블록만 재생성하고 나머지 블록의 텍스트·sidecar를 재사용한다.
 * 인덱스·의존성 비교·전체 범위 갱신은 전체 입력 크기에 비례한다.
 */
export function updateProjection(
  previous: DslProjection,
  prevSnapshot: ProjectionSnapshot,
  nextSnapshot: ProjectionSnapshot,
  affected = affectedTableIds(prevSnapshot, nextSnapshot),
): DslProjection {
  if (previous.revision !== prevSnapshot.revision) throw new Error('Projection revision mismatch');
  if (!affected.size) return { ...previous, revision: nextSnapshot.revision };
  const blocks = new Map(previous.blocks.map((block) => [block.tableId, block]));
  const context = buildContext(nextSnapshot);
  return assemble(
    nextSnapshot.revision,
    [...context.nodes.keys()].sort(compareId).map((id) => {
      const old = blocks.get(id);
      return old && !affected.has(id) ? old : generateIndexedBlock(id, context);
    }),
  );
}
