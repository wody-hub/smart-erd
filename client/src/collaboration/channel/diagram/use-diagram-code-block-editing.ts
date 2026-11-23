import {
  CodeBlockRecoverySession,
  browserRecoveryJournal,
  recoveryAccountActive,
} from '@/lib/code-block-recovery-session';
import { RECOVERY_LIMITS } from '@/lib/code-block-recovery-journal';
import { duplicateColumnNames } from '@/lib/code-block-names';
import { useEffect, useRef, useState } from 'react';
import type { OnMount } from '@monaco-editor/react';
import type { editor, IDisposable, IRange, languages } from 'monaco-editor';
import type { TFunction } from 'i18next';
import { useDiagramRejectedCommandToast } from './use-diagram-command-feedback';
import { useDiagramErdCodeBlockActions } from './use-diagram-erd-code-block-actions';
import type { useDiagramCodeProjection } from './use-diagram-code-projection';
import type { ProjectionDictionaryVersion } from '@/collaboration/plugins/erd/erd-code-projection-port';
import { bindBlockIds } from '@/lib/code-block-commit';
import { buildBlockMarkerSpecs } from '@/lib/code-block-diagnostic-markers';
import {
  dictionaryLensMessage,
  dictionaryLensSeverity,
  type DictionaryLensIssue,
} from '@/lib/dictionary-lens';
import { DICTIONARY_LENS_MARKER_LIMIT } from '@/lib/dictionary-lens';
import { buildTableFocusRequest } from '@/lib/dsl-table-focus-request';
import {
  findColumnNameToken,
  findTableNameToken,
  isColumnInsideToken,
} from '@/lib/dsl-table-name-token';
import type { CodeEditorTableFocusRequest } from '@/lib/code-editor-table-navigation';
import {
  CodeBlockEditingController,
  currentBlockHints,
  currentBlockWarnings,
  type EditingBlock,
} from '@/lib/diagram-code-block-editing';
import { blockPhysicalNameHintTargets } from '@/lib/block-physical-name-hints';
import { DSL_LANGUAGE_ID } from '@/lib/monaco-dsl-language';
import { diffProjection, type DslProjection, type TableBlock } from '@/lib/dsl-block-projection';
import {
  applyLiveProjectionBatch,
  buildLiveProjectionDecorations,
  initializeLiveProjectionModel,
} from '@/lib/dsl-live-projection-model';
import {
  CODE_BLOCK_LENS_MARKER_OWNER,
  CODE_BLOCK_MARKER_OWNER,
  layoutEditableProjection,
  replaceEditableBlock,
  readEditableBlockChange,
} from '@/lib/dsl-editable-projection-model';
import {
  probeExposeProjectionEditor,
  probeProjectionPatchApplied,
  probeCodeBlockCommitPhase,
  probeCounter,
} from '@/lib/erd-performance-probe';
import useCanvasStore from '@/stores/erd/useCanvasStore';

/** 마운트마다 달라지는 Quick Fix 명령 id의 접미사. */
let commandSequence = 0;

/** Quick Fix로 새로 등록할 수 있는 사전 항목. */
type QuickFix =
  | { kind: 'term'; name: string }
  | { kind: 'domain'; name: string }
  | { kind: 'detail'; issue: DictionaryLensIssue }
  | { kind: 'fixTerm'; issue: DictionaryLensIssue };

/** 편집 전용 패널의 Monaco·문서 연결 입력. */
interface CodeBlockEditingInput {
  /** 인증된 계정의 안정 로그인 ID. 익명은 복구하지 않는다. */
  accountId?: string | null;
  /** 저널을 분리할 다이어그램 ID. */
  diagramId?: string;
  /** 누락 없는 S3 투영 스트림. */
  projection: ReturnType<typeof useDiagramCodeProjection>;
  /** 공유 사전. */
  dictionary: ProjectionDictionaryVersion;
  /** 현재 권한·세션 준비 검사. */
  ready: boolean;
  /** dispatch·undo 직전에 다시 검사하는 함수. */
  isReady: () => boolean;
  /** 진단·상태 번역기. */
  t: TFunction;
  /** 저장된 ERD와 사전의 불일치. 코드 줄 마커로 표시한다(편집 중인 블록은 제외). */
  lens?: readonly DictionaryLensIssue[];
  /** 테이블 이름을 더블클릭하면 해당 테이블로 ERD를 이동시킨다. */
  onNavigateToTable?: (request: CodeEditorTableFocusRequest) => void;
  /** Quick Fix에서 미등록 이름을 용어로 등록할 때 호출한다(등록 팝업은 호출자가 연다). */
  onRegisterTerm?: (logicalName: string) => void;
  /** Quick Fix에서 미등록 도메인을 등록할 때 호출한다. */
  onRegisterDomain?: (name: string) => void;
  /** 사전 점검 경고의 원인·영향 설명을 열 때 호출한다. */
  onShowLensDetail?: (issue: DictionaryLensIssue) => void;
  /** 사전 점검 경고(사전이 원인)에서 용어 물리명을 사전에서 고칠 때 호출한다. */
  onFixTerm?: (issue: DictionaryLensIssue) => void;
}
/**
 * 최신 상태를 유지하는 편집 모델·컨트롤러 연결.
 * @param input 투영·사전·쓰기 권한·번역기
 * @returns Monaco 마운트 함수와 상태·충돌 선택 액션
 */
export function useDiagramCodeBlockEditing(input: CodeBlockEditingInput) {
  const actions = useDiagramErdCodeBlockActions();
  const notifyRejected = useDiagramRejectedCommandToast();
  const latest = useRef({ ...input, actions, notifyRejected });
  latest.current = { ...input, actions, notifyRejected };
  const pageActive = useRef(true);
  const recoveryRef = useRef<CodeBlockRecoverySession | null>(null);
  const [recoveredCount, setRecoveredCount] = useState(0);
  const controllerRef = useRef<CodeBlockEditingController | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  /** 헤더·충돌 안내에 필요한 블록 상태 사본. */
  const blocks = useRef<EditingBlock[]>([]);
  const [, refreshBlocks] = useState(0);
  const refreshRef = useRef<(() => void) | null>(null);
  const lensRef = useRef<(() => void) | null>(null);
  const hintsRef = useRef<((id?: string) => void) | null>(null);
  const revealRef = useRef<((tableId: string, columnId: string) => boolean) | null>(null);
  useEffect(() => {
    controllerRef.current?.setReady(input.ready && pageActive.current);
    recoveryRef.current?.restore();
  }, [input.ready]);
  useEffect(() => {
    refreshRef.current?.();
    lensRef.current?.();
  }, [input.t]);
  /** 사전 불일치 목록이 바뀌면(문서·사전 변경) 마커를 다시 만든다. */
  useEffect(() => {
    lensRef.current?.();
  }, [input.lens]);
  /** 단어·용어가 등록되면 미등록 이름으로 보류된 블록을 최신 사전으로 자동 재검증한다. */
  useEffect(() => {
    controllerRef.current?.revalidateUnknownTerms();
  }, [input.dictionary.version]);
  useEffect(() => () => cleanupRef.current?.(), []);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    /**
     * pagehide에서는 공유 문서에 쓰지 않고 예약된 자동 커밋만 취소한다.
     * @returns 없음
     */
    const hide = () => {
      pageActive.current = false;
      controllerRef.current?.setReady(false);
      recoveryRef.current?.release();
    };
    /**
     * BFCache 복귀 시 현재 세션 권한으로 로컬 텍스트를 재검증한다.
     * @returns 없음
     */
    const show = () => {
      pageActive.current = true;
      controllerRef.current?.setReady(latest.current.ready && latest.current.isReady());
      recoveryRef.current?.restore();
    };
    /** 숨김 전환에서는 로컬 저널만 동기 저장한다. */
    const visibility = () => {
      if (document.visibilityState === 'hidden') recoveryRef.current?.flush();
    };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    return () => {
      if (typeof document !== 'undefined')
        document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
    };
  }, []);

  /**
   * 마운트마다 독립 모델에 decoration·입력·history 라우터를 설치한다.
   * @param codeEditor 전용 편집 에디터
   * @param monaco 설치된 Monaco API
   * @returns 없음
   */
  const onMount: OnMount = (codeEditor, monaco) => {
    cleanupRef.current?.();
    const model = codeEditor.getModel();
    if (!model) return;
    const disposables: IDisposable[] = [];
    let recovery: CodeBlockRecoverySession | undefined;
    const accountId = input.accountId;
    const journal = browserRecoveryJournal(accountId, input.diagramId);
    const collections = new Map<string, editor.IEditorDecorationsCollection>();
    const tableIds = new Map<string, string>();
    let previousFresh = true;
    const localBlocks = new Map<string, TableBlock>();
    let applying = false;
    let activeId: string | undefined;
    let composingId: string | undefined;
    let current = input.projection.getSnapshot();
    let revision = 0;
    /** 중복 검사는 입력이 아니라 authoritative 투영이 바뀔 때만 수행한다. */
    const duplicateIssues = () =>
      current.blocks.flatMap((block) =>
        duplicateColumnNames(block.metadata.columns).map((issue) => ({
          ...issue,
          tableId: block.tableId,
        })),
      );
    let duplicates = duplicateIssues();
    const structuralUndo: {
      projection: DslProjection;
      blocks: EditingBlock[];
      selection: ReturnType<typeof codeEditor.getSelection>;
    }[] = [];
    const structuralRedo: typeof structuralUndo = [];
    let deferred:
      | Parameters<Parameters<typeof input.projection.subscribePatches>[0]>[0]
      | undefined;
    const deferredCommitIds = new Set<string>();
    let previous: DslProjection = { text: '', blocks: [], revision };
    initializeLiveProjectionModel(model, current.text);
    probeExposeProjectionEditor(codeEditor);
    /**
     * 현재 decoration 위치를 모델 오프셋과 함께 읽는다.
     * @param range 현재 Monaco 범위
     * @returns UTF-16 오프셋과 행·열
     */
    const rangeData = (range: IRange) => ({
      start: model.getOffsetAt({ lineNumber: range.startLineNumber, column: range.startColumn }),
      end: model.getOffsetAt({ lineNumber: range.endLineNumber, column: range.endColumn }),
      startLine: range.startLineNumber,
      startColumn: range.startColumn,
      endLine: range.endLineNumber,
      endColumn: range.endColumn,
    });
    /**
     * dirty decoration은 재생성하지 않는다. CLEAN만 새 authoritative 위치로 갱신한다.
     * @param items 표시 중인 블록
     * @returns 없음
     */
    const decorate = (items: TableBlock[]) => {
      for (const block of items) {
        const existing = collections.get(block.tableId);
        if (existing && controller.get(block.tableId)?.state.dirtySince !== undefined) continue;
        const decorations = buildLiveProjectionDecorations([block]);
        tableIds.set(decorations[0].options.className!, block.tableId);
        decorations[0].options.stickiness =
          monaco.editor.TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges;
        if (existing) existing.set(decorations);
        else collections.set(block.tableId, codeEditor.createDecorationsCollection(decorations));
      }
      for (const [id, collection] of collections)
        if (!items.some((block) => block.tableId === id)) {
          collection.clear();
          collections.delete(id);
        }
    };
    /**
     * 사용자 입력에 따라 이동한 블록·컬럼 범위를 캡처한다.
     * @returns 모델의 실제 텍스트·ID·좌표
     */
    const visible = (): DslProjection => ({
      text: model.getValue(),
      revision,
      blocks: [...collections]
        .flatMap(([id, collection]) => {
          const block = controller.get(id),
            range = collection.getRange(0);
          if (!block || !range) return [];
          return [
            {
              ...block.base,
              text: model.getValueInRange(range),
              tableRange: rangeData(range),
              columnRanges: block.base.columnRanges.map((column, index) => {
                const tracked = collection.getRange(index + 1);
                return tracked ? { ...column, ...rangeData(tracked) } : column;
              }),
            },
          ];
        })
        .sort((a, b) => a.tableRange.start - b.tableRange.start),
    });
    /**
     * 블록 상태와 해당 블록의 진단만 갱신한다.
     * @returns 없음
     */
    const blockIndexes = new Map<string, number>();
    const failedIds = new Set<string>();
    const lensClean = new Map<string, boolean>();
    /** 블록별로 마지막에 반영한 파싱 힌트(참조). 파싱이 새로 끝났을 때만 힌트를 다시 만든다. */
    const lastHints = new Map<string, unknown>();
    /** 마커 위치 → 그 자리에서 새로 등록할 수 있는 사전 항목(Quick Fix 근거). 마커를 다시 만들 때 함께 갱신한다. */
    const blockQuickFixes = new Map<string, QuickFix>();
    const lensQuickFixes = new Map<string, QuickFix[]>();
    const markerKey = (
      marker: Pick<
        editor.IMarkerData,
        'startLineNumber' | 'startColumn' | 'endLineNumber' | 'endColumn'
      >,
    ) =>
      `${marker.startLineNumber}:${marker.startColumn}:${marker.endLineNumber}:${marker.endColumn}`;
    /** 진단이 있는 블록만 현재 decoration으로 마커를 만든다. */
    const blockMarkers = (block: EditingBlock): editor.IMarkerData[] => {
      if (
        block.state.status === 'CONFLICT' ||
        (block.state.status === 'BLOCKED' && block.state.blockedReason !== 'entity-removed')
      )
        return [];
      const range = collections.get(block.base.tableId)?.getRange(0);
      if (!range) return [];
      // 번역 키는 파서·편집 모듈이 만든 동적 문자열이라 타입 키 검사를 건너뛴다.
      const translate = latest.current.t as unknown as (
        key: string,
        args?: Record<string, string>,
      ) => string;
      // 오류는 파서의 구체 메시지로, 경고는 반영을 막지 않는 안내로 같은 위치에 표시한다.
      return buildBlockMarkerSpecs(block.failure, currentBlockWarnings(block)).map((spec) => {
        const line = Math.min(model.getLineCount(), range.startLineNumber + spec.line - 1);
        const maxColumn = model.getLineMaxColumn(line);
        const marker: editor.IMarkerData = {
          startLineNumber: line,
          endLineNumber: line,
          startColumn: Math.min(spec.startColumn, maxColumn),
          endColumn: Math.min(Math.max(spec.endColumn, spec.startColumn + 1), maxColumn),
          severity:
            spec.severity === 'error' ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
          message: translate(spec.messageKey, spec.messageArgs),
        };
        if (spec.quickFix) blockQuickFixes.set(markerKey(marker), spec.quickFix);
        return marker;
      });
    };
    /** 로컬 입력에서는 변경 ID의 상태만 교체하고 전체 투영 시에만 목록을 재구성한다. */
    const refresh = (id?: string) => {
      recovery?.changed(id);
      const changed = id && controller.get(id);
      const items = changed ? [changed] : [...controller.blocks.values()];
      if (!changed) {
        blocks.current = [];
        blockIndexes.clear();
        failedIds.clear();
      }
      let lensStale = false;
      let hintsChanged = false;
      for (const block of items) {
        const id = block.base.tableId;
        const index = blockIndexes.get(id) ?? blocks.current.length;
        blockIndexes.set(id, index);
        blocks.current[index] = { ...block, state: { ...block.state } };
        if (block.failure || currentBlockWarnings(block).length) failedIds.add(id);
        else failedIds.delete(id);
        // 사전 불일치 마커는 블록이 편집 중↔저장됨으로 바뀔 때만 다시 만든다(입력마다 전체를 재계산하지 않는다).
        const clean = block.state.status === 'CLEAN';
        if (lensClean.get(id) !== clean) {
          lensClean.set(id, clean);
          lensStale = true;
        }
        if (lastHints.get(id) !== block.hints) {
          lastHints.set(id, block.hints);
          hintsChanged = true;
        }
      }
      refreshBlocks((version) => version + 1);
      blockQuickFixes.clear();
      monaco.editor.setModelMarkers(model, CODE_BLOCK_MARKER_OWNER, [
        ...duplicates.flatMap((issue) =>
          issue.columnIds.flatMap((id) => {
            const block = controller.get(issue.tableId);
            const index = block?.base.metadata.columnIds.indexOf(id) ?? -1;
            const range =
              index >= 0 ? collections.get(issue.tableId)?.getRange(index + 1) : undefined;
            if (!range) return [];
            return [
              {
                startLineNumber: range.startLineNumber,
                endLineNumber: range.startLineNumber,
                startColumn: range.startColumn,
                endColumn: Math.max(range.startColumn + 1, range.endColumn),
                severity: monaco.MarkerSeverity.Error,
                message: latest.current.t('erd.unifiedEditing.duplicateColumnNames', {
                  count: issue.columnIds.length,
                  names: issue.name,
                }),
              },
            ];
          }),
        ),
        ...[...failedIds].flatMap((id) => {
          const block = controller.get(id);
          return block ? blockMarkers(block) : [];
        }),
      ]);
      // 전체 갱신(원격 패치·구조 undo/redo·복구 표시)에서는 줄 구성이 바뀌므로 모든 블록의 힌트를 다시 맞춘다.
      if (lensStale) lensRef.current?.();
      else if (!id || hintsChanged) hintsRef.current?.(id);
    };
    const parseStarts = new Map<string, number>();
    const controller = new CodeBlockEditingController({
      now: () => performance.now(),
      schedule: (run, delay) => {
        const timer = setTimeout(run, delay);
        return () => clearTimeout(timer);
      },
      ready: () => pageActive.current && latest.current.isReady(),
      fingerprint: () => latest.current.dictionary.fingerprint,
      snapshot: () => ({
        revision: current.revision,
        dictionary: latest.current.dictionary.dictionary,
        nodes: current.blocks.map((block) => ({
          id: block.tableId,
          data: {
            label: block.metadata.tablePhysicalName,
            logicalTableName: block.metadata.tableLogicalName,
            tableTermId: block.metadata.tableTermId,
            columns: block.metadata.columns,
          },
        })),
        edges: current.blocks.flatMap((block) => block.metadata.relations.map((item) => item.edge)),
      }),
      uuid: () => crypto.randomUUID(),
      commit: (commit) => {
        // heartbeat 만료 후 다른 탭이 가져간 원문으로 중복 커밋하지 않는다.
        if (
          journal &&
          (!accountId || !recoveryAccountActive(accountId) || !journal.owns(commit.tableId))
        )
          return { status: 'rejected', commitId: commit.commitId, reason: 'not-ready' };
        return latest.current.actions.commitCodeBlock(commit);
      },
      changed: refresh,
      replaceText: (id, text, authoritative) => {
        const range = collections.get(id)?.getRange(0);
        if (!range) return;
        applying = true;
        try {
          if (authoritative) {
            const before = visible();
            const after = layoutEditableProjection(
              before.blocks.map((block) => (block.tableId === id ? authoritative : block)),
              ++revision,
            );
            const selection = codeEditor.getSelection();
            const top = codeEditor.getVisibleRanges()[0]?.startLineNumber ?? 1;
            const scrollLeft = codeEditor.getScrollLeft();
            const restored = applyLiveProjectionBatch(
              model,
              before,
              { ...diffProjection(before, after), blockMetadata: after.blocks },
              {
                anchor: selection
                  ? model.getOffsetAt({
                      lineNumber: selection.selectionStartLineNumber,
                      column: selection.selectionStartColumn,
                    })
                  : 0,
                active: selection ? model.getOffsetAt(selection.getPosition()) : 0,
                top: model.getOffsetAt({ lineNumber: top, column: 1 }),
                pixelOffset: codeEditor.getScrollTop() - codeEditor.getTopForLineNumber(top),
              },
            );
            decorate(after.blocks);
            if (selection) {
              const anchor = model.getPositionAt(restored.anchor),
                active = model.getPositionAt(restored.active);
              codeEditor.setSelection(
                new monaco.Selection(
                  anchor.lineNumber,
                  anchor.column,
                  active.lineNumber,
                  active.column,
                ),
              );
            }
            codeEditor.setScrollPosition(
              {
                scrollTop:
                  codeEditor.getTopForLineNumber(model.getPositionAt(restored.top).lineNumber) +
                  restored.pixelOffset,
                scrollLeft,
              },
              monaco.editor.ScrollType.Immediate,
            );
          } else replaceEditableBlock(model, range, text);
        } finally {
          applying = false;
        }
        previous = visible();
        previousFresh = true;
        localBlocks.clear();
      },
      mark: (phase, tableId) => {
        if (phase === 'parse') parseStarts.set(tableId, performance.now());
        probeCodeBlockCommitPhase(
          phase,
          tableId,
          parseStarts.get(tableId) ?? performance.now(),
          controller.get(tableId)?.state.lastInputAt,
        );
      },
    });
    controllerRef.current = controller;
    refreshRef.current = refresh;
    /** 편집 중이 아닌 블록의 컬럼 줄에 사전 불일치 마커를 만든다. */
    const applyLens = () => {
      const translate = latest.current.t as unknown as (
        key: string,
        args?: Record<string, string>,
      ) => string;
      // 경고(물리명·타입 불일치)를 먼저 채우고 상한까지만 표시한다. 전체 개수는 패널 헤더가 보여 준다.
      const ordered = [...(latest.current.lens ?? [])].sort(
        (a, b) =>
          Number(dictionaryLensSeverity(a.status) !== 'warning') -
          Number(dictionaryLensSeverity(b.status) !== 'warning'),
      );
      const markers: editor.IMarkerData[] = [];
      lensQuickFixes.clear();
      for (const issue of ordered) {
        if (markers.length >= DICTIONARY_LENS_MARKER_LIMIT) break;
        const block = controller.get(issue.tableId);
        // 편집 중·충돌·차단 블록은 줄 좌표와 내용이 저장본과 다를 수 있어 건너뛴다.
        if (!block || block.state.status !== 'CLEAN') continue;
        // 방금 커밋으로 컬럼 구성이 바뀌었는데 불일치 목록이 아직 이전 문서 기준이면 줄이 밀린다.
        if (block.base.metadata.columnIds[issue.columnIndex] !== issue.columnId) continue;
        const range = collections.get(issue.tableId)?.getRange(issue.columnIndex + 1);
        if (!range) continue;
        const line = range.startLineNumber;
        const content = model.getLineContent(line);
        // 밑줄은 줄 전체가 아니라 논리명 토큰에만 긋는다(없으면 줄 전체).
        const token = findColumnNameToken(content);
        const startColumn = token?.startColumn ?? content.length - content.trimStart().length + 1;
        const endColumn = token?.endColumn ?? model.getLineMaxColumn(line);
        const message = dictionaryLensMessage(issue);
        const marker: editor.IMarkerData = {
          startLineNumber: line,
          endLineNumber: line,
          startColumn,
          endColumn: Math.max(startColumn + 1, endColumn),
          severity:
            dictionaryLensSeverity(issue.status) === 'warning'
              ? monaco.MarkerSeverity.Warning
              : monaco.MarkerSeverity.Info,
          message: translate(message.key, message.args),
        };
        // 사전에 없는 이름은 그 자리에서 용어로 등록할 수 있다. 그 밖의 불일치는 원인·영향 설명을 연다
        // ("No quick fixes available"로 끝나지 않게 한다).
        lensQuickFixes.set(
          markerKey(marker),
          issue.status === 'unregistered'
            ? [{ kind: 'term', name: issue.logicalName }]
            : [
                // 사전이 원인이면 사전에서 바로 고칠 수 있게 하고, 설명은 항상 함께 제공한다.
                ...(issue.cause === 'dictionary' ? [{ kind: 'fixTerm' as const, issue }] : []),
                { kind: 'detail' as const, issue },
              ],
        );
        markers.push(marker);
      }
      monaco.editor.setModelMarkers(model, CODE_BLOCK_LENS_MARKER_OWNER, markers);
    };
    /** 블록 하나의 물리명 힌트(`(물리명)`)를 만든다. 입력 텍스트는 바꾸지 않는 삽입 텍스트다. */
    const hintCollections = new Map<string, editor.IEditorDecorationsCollection>();
    const blockHintDecorations = (id: string): editor.IModelDeltaDecoration[] => {
      const block = controller.get(id);
      const collection = collections.get(id);
      const head = collection?.getRange(0);
      if (!block || !collection || !head) return [];
      const decorations: editor.IModelDeltaDecoration[] = [];
      const add = (line: number, column: number, physicalName: string) => {
        if (line < 1 || line > model.getLineCount()) return;
        decorations.push({
          range: {
            startLineNumber: line,
            startColumn: column,
            endLineNumber: line,
            endColumn: column,
          },
          options: {
            showIfCollapsed: true,
            after: {
              content: ` (${physicalName})`,
              inlineClassName: 'dsl-physical-name-hint',
              cursorStops: monaco.editor.InjectedTextCursorStops.None,
            },
          },
        });
      };
      if (block.state.status === 'CLEAN') {
        // 저장된 블록은 저장 데이터의 논리명·물리명을 그대로 보여 준다.
        for (const target of blockPhysicalNameHintTargets(block.base.metadata)) {
          const range = collection.getRange(target.index);
          if (!range) continue;
          const content = model.getLineContent(range.startLineNumber);
          const token =
            target.index === 0 ? findTableNameToken(content) : findColumnNameToken(content);
          if (token) add(range.startLineNumber, token.endColumn, target.physicalName);
        }
      } else if (block.state.status !== 'CONFLICT' && block.state.status !== 'BLOCKED') {
        // 편집 중인 블록은 마지막 파싱에서 사전으로 해석한 물리명을 보여 준다.
        for (const hint of currentBlockHints(block))
          add(head.startLineNumber + hint.line - 1, hint.column, hint.physicalName);
      }
      return decorations;
    };
    /** 블록별 마지막 힌트 시그니처. 같으면 decoration을 교체하지 않는다. */
    const hintSignatures = new Map<string, string>();
    const applyBlockHints = (id: string) => {
      const decorations = blockHintDecorations(id);
      // 모델 버전을 키에 넣는다: 여러 줄 치환(applyEdits) 뒤 Monaco가 장식을 구간 끝으로 옮기므로
      // 좌표가 같아도 편집이 있었으면 다시 설치한다(QA N4).
      const signature = JSON.stringify([
        model.getVersionId(),
        decorations.map((item) => [
          item.range.startLineNumber,
          item.range.startColumn,
          (item.options as { after?: { content?: string } }).after?.content,
        ]),
      ]);
      if (hintSignatures.get(id) === signature) return;
      hintSignatures.set(id, signature);
      const existing = hintCollections.get(id);
      if (existing) existing.set(decorations);
      else if (decorations.length)
        hintCollections.set(id, codeEditor.createDecorationsCollection(decorations));
    };
    const applyAllHints = () => {
      for (const [id, collection] of hintCollections)
        if (!collections.has(id)) {
          collection.clear();
          hintCollections.delete(id);
          hintSignatures.delete(id);
        }
      for (const id of collections.keys()) applyBlockHints(id);
    };
    hintsRef.current = (id) => (id ? applyBlockHints(id) : applyAllHints());
    lensRef.current = () => {
      applyLens();
      applyAllHints();
    };
    /** 점검 목록에서 고른 컬럼 줄로 에디터를 이동한다(문서에는 쓰지 않는다). */
    revealRef.current = (tableId, columnId) => {
      // 줄 번호나 인덱스가 아니라 안정 컬럼 ID로 다시 찾는다. 원격 변경으로 컬럼이 밀려도 맞는 줄로 간다.
      const columnIndex = controller.get(tableId)?.base.metadata.columnIds.indexOf(columnId) ?? -1;
      if (columnIndex < 0) return false;
      const range = collections.get(tableId)?.getRange(columnIndex + 1);
      if (!range) return false;
      const token = findColumnNameToken(model.getLineContent(range.startLineNumber));
      codeEditor.revealLineInCenter(range.startLineNumber);
      codeEditor.setPosition({
        lineNumber: range.startLineNumber,
        column: token?.startColumn ?? 1,
      });
      codeEditor.focus();
      return true;
    };
    applyLens();
    applyAllHints();
    disposables.push({
      dispose: () => {
        hintCollections.forEach((collection) => collection.clear());
        hintCollections.clear();
      },
    });
    // 오류·미등록 이름 밑줄에서 Quick Fix 팝업으로 바로 새 용어·도메인을 등록한다.
    if (
      typeof monaco.languages?.registerCodeActionProvider === 'function' &&
      typeof monaco.editor.registerCommand === 'function'
    ) {
      // addCommand는 해제할 수 없어 마운트마다 전역에 쌓인다. 해제 가능한 registerCommand를 마운트별 id로 등록한다.
      const commandSuffix = ++commandSequence;
      const termCommand = `erd-unified-editing.registerTerm.${commandSuffix}`;
      const domainCommand = `erd-unified-editing.registerDomain.${commandSuffix}`;
      const detailCommand = `erd-unified-editing.lensDetail.${commandSuffix}`;
      const fixCommand = `erd-unified-editing.lensFixTerm.${commandSuffix}`;
      disposables.push(
        monaco.editor.registerCommand(termCommand, (_accessor: unknown, name: string) =>
          latest.current.onRegisterTerm?.(name),
        ),
        monaco.editor.registerCommand(domainCommand, (_accessor: unknown, name: string) =>
          latest.current.onRegisterDomain?.(name),
        ),
        monaco.editor.registerCommand(
          fixCommand,
          (_accessor: unknown, issue: DictionaryLensIssue) => latest.current.onFixTerm?.(issue),
        ),
        monaco.editor.registerCommand(
          detailCommand,
          (_accessor: unknown, issue: DictionaryLensIssue) =>
            latest.current.onShowLensDetail?.(issue),
        ),
      );
      disposables.push(
        monaco.languages.registerCodeActionProvider(DSL_LANGUAGE_ID, {
          provideCodeActions: (
            target: editor.ITextModel,
            _range: IRange,
            context: languages.CodeActionContext,
          ) => {
            const actions: languages.CodeAction[] = [];
            const translate = latest.current.t as unknown as (
              key: string,
              args?: Record<string, string>,
            ) => string;
            if (target === model && latest.current.ready)
              for (const marker of context.markers) {
                const key = markerKey(marker);
                const blockFix = blockQuickFixes.get(key);
                const fixes = [...(blockFix ? [blockFix] : []), ...(lensQuickFixes.get(key) ?? [])];
                for (const fix of fixes) {
                  const enabled =
                    fix.kind === 'term'
                      ? !!latest.current.onRegisterTerm
                      : fix.kind === 'domain'
                        ? !!latest.current.onRegisterDomain
                        : fix.kind === 'fixTerm'
                          ? !!latest.current.onFixTerm
                          : !!latest.current.onShowLensDetail;
                  if (!enabled) continue;
                  let title: string;
                  let commandId: string;
                  let argument: string | DictionaryLensIssue;
                  if (fix.kind === 'term' || fix.kind === 'domain') {
                    title = translate(
                      fix.kind === 'term'
                        ? 'erd.quickFix.registerTerm'
                        : 'erd.quickFix.registerDomain',
                      { name: fix.name },
                    );
                    commandId = fix.kind === 'term' ? termCommand : domainCommand;
                    argument = fix.name;
                  } else if (fix.kind === 'fixTerm') {
                    title = translate('erd.quickFix.fixTerm', { name: fix.issue.logicalName });
                    commandId = fixCommand;
                    argument = fix.issue;
                  } else {
                    title = translate('erd.quickFix.showDictionaryDetail');
                    commandId = detailCommand;
                    argument = fix.issue;
                  }
                  actions.push({
                    title,
                    kind: 'quickfix',
                    diagnostics: [marker],
                    // 사전 수정이 있으면 그것을 기본 제안으로, 아니면 첫 항목을 기본으로 한다.
                    isPreferred: fix.kind !== 'detail' || fixes.length === 1,
                    command: {
                      id: commandId,
                      title,
                      arguments: [argument],
                    },
                  });
                }
              }
            return { actions, dispose: () => {} };
          },
        }),
      );
    }
    // 줄이 늘거나 줄면 마커 좌표가 어긋나므로 줄 수가 바뀐 편집만 잠시 뒤 다시 만든다.
    let lensTimer: ReturnType<typeof setTimeout> | undefined;
    disposables.push(
      model.onDidChangeContent((event) => {
        if (
          !event.changes.some(
            (change) =>
              change.text.includes('\n') ||
              change.range.startLineNumber !== change.range.endLineNumber,
          )
        )
          return;
        clearTimeout(lensTimer);
        lensTimer = setTimeout(applyLens, 250);
      }),
      { dispose: () => clearTimeout(lensTimer) },
    );
    // 테이블 이름 더블클릭 → ERD에서 해당 테이블로 이동(코드는 그대로 둔다).
    disposables.push(
      codeEditor.onMouseDown((event) => {
        const position = event.target.position;
        if (event.event.detail !== 2 || !position) return;
        const token = findTableNameToken(model.getLineContent(position.lineNumber));
        if (!token || !isColumnInsideToken(token, position.column)) return;
        for (const [id, collection] of collections) {
          const range = collection.getRange(0);
          if (!range || range.startLineNumber !== position.lineNumber) continue;
          const block = controller.get(id);
          const metadata = (block?.authoritative ?? block?.base)?.metadata;
          if (!metadata) return;
          latest.current.onNavigateToTable?.(
            buildTableFocusRequest(metadata, range.startLineNumber, range.endLineNumber),
          );
          return;
        }
      }),
    );
    for (const block of current.blocks) controller.add(block);
    decorate(current.blocks);
    previous = visible();
    previousFresh = true;
    localBlocks.clear();
    refresh();
    /**
     * 커서의 decoration 기준 블록 ID를 찾는다.
     * @returns 커서의 테이블 ID 또는 없음
     */
    const cursorBlock = () => {
      const position = codeEditor.getPosition();
      return position
        ? [...collections].find(([, collection]) =>
            collection.getRange(0)?.containsPosition(position),
          )?.[0]
        : undefined;
    };
    activeId = cursorBlock();
    disposables.push(
      model.onDidChangeContent((event) => {
        if (applying) return;
        const changed = !structuralUndo.length && readEditableBlockChange(model, event, tableIds);
        if (changed) {
          // Monaco가 이동 범위를 추적하므로 다른 블록·컬럼을 읽거나 다시 꾸미지 않는다.
          const block = controller.get(changed.tableId)!;
          const collection = collections.get(changed.tableId)!;
          const range = collection.getRange(0)!;
          const edited = {
            ...block.base,
            text: changed.text,
            tableRange: rangeData(range),
            columnRanges: block.base.columnRanges.map((column, index) => {
              const tracked = collection.getRange(index + 1);
              if (!tracked) return column;
              // 행 내부 치환이 기존 decoration 끝과 겹쳐도 새 토큰 전체를 포함한다.
              const line = tracked.startLineNumber;
              return {
                ...column,
                ...rangeData(
                  !changed.multiline
                    ? {
                        startLineNumber: line,
                        startColumn: 1,
                        endLineNumber: line,
                        endColumn: model.getLineMaxColumn(line),
                      }
                    : tracked,
                ),
              };
            }),
          };
          localBlocks.set(changed.tableId, edited);
          if (!changed.multiline) {
            const items = buildLiveProjectionDecorations([edited]);
            items[0].options.stickiness =
              monaco.editor.TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges;
            collection.set(items);
          }
          previousFresh = false;
          structuralRedo.length = 0;
          controller.edit(
            changed.tableId,
            changed.text,
            changed.multiline ? 'replace-lines' : 'field',
          );
          return;
        }
        if (!previousFresh) {
          // 경계를 넘는 입력에서만 이전 텍스트와 ID 범위를 전체 재구성한다.
          previous = layoutEditableProjection(
            previous.blocks.map((block) => localBlocks.get(block.tableId) ?? block),
            revision,
          );
        }
        const touched = previous.blocks.filter((block) =>
          event.changes.some(
            (change) =>
              change.rangeOffset <= block.tableRange.end &&
              change.rangeOffset + change.rangeLength >= block.tableRange.start,
          ),
        );
        const ambiguous =
          touched.length !== 1 ||
          event.changes.some(
            (change) =>
              change.range.startLineNumber !== change.range.endLineNumber ||
              change.text.includes('\n'),
          );
        const after = visible();
        const structure =
          structuralUndo.length > 0 ||
          touched.length !== 1 ||
          after.blocks.map((block) => block.text).join('\n') !== after.text;
        if (structure) {
          structuralUndo.push({
            projection: previous,
            blocks: controller.checkpoint(),
            selection: codeEditor.getSelection(),
          });
          controller.pause();
        }
        structuralRedo.length = 0;
        const selected = touched.length ? touched : previous.blocks.slice(0, 1);
        for (const block of selected) {
          const edited = after.blocks.find((item) => item.tableId === block.tableId);
          if (edited)
            controller.edit(block.tableId, edited.text, ambiguous ? 'replace-lines' : 'field');
          if (structure) controller.unsupportedStructure(block.tableId);
        }
        previous = after;
        previousFresh = true;
        localBlocks.clear();
      }),
    );
    disposables.push(
      codeEditor.onDidChangeCursorPosition(() => {
        if (applying) return;
        const id = cursorBlock();
        if (activeId && activeId !== id) controller.event(activeId, 'leave');
        activeId = id;
      }),
    );
    disposables.push(
      codeEditor.onDidBlurEditorText(() => {
        for (const id of controller.blocks.keys()) controller.event(id, 'blur');
      }),
    );
    disposables.push(
      codeEditor.onDidCompositionStart(() => {
        composingId = cursorBlock();
        if (composingId) controller.event(composingId, 'composition-start');
      }),
    );
    disposables.push(
      codeEditor.onDidCompositionEnd(() => {
        if (composingId) controller.event(composingId, 'composition-end');
        composingId = undefined;
      }),
    );
    /** 모든 키보드·메뉴·모델 이력 요청을 같은 라우터로 전달한다. */
    const routeHistory = (direction: 'undo' | 'redo') => {
      if (!pageActive.current || !latest.current.isReady() || composingId) return;
      const from = direction === 'undo' ? structuralUndo : structuralRedo;
      const to = direction === 'undo' ? structuralRedo : structuralUndo;
      if (from.length) {
        const target = from.pop()!;
        to.push({
          projection: visible(),
          blocks: controller.checkpoint(),
          selection: codeEditor.getSelection(),
        });
        applying = true;
        try {
          replaceEditableBlock(model, model.getFullModelRange(), target.projection.text);
          collections.forEach((collection) => collection.clear());
          collections.clear();
          controller.restore(target.blocks);
          // 체크포인트는 사용자 ID 매핑을 포함하므로 범위를 추측하지 않고 그대로 복원한다.
          for (const block of target.projection.blocks) {
            const items = buildLiveProjectionDecorations([block]);
            items[0].options.stickiness =
              monaco.editor.TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges;
            collections.set(block.tableId, codeEditor.createDecorationsCollection(items));
          }
          if (target.selection) codeEditor.setSelection(target.selection);
        } finally {
          applying = false;
        }
        if (structuralUndo.length) controller.pause();
        previous = visible();
        previousFresh = true;
        localBlocks.clear();
        activeId = cursorBlock();
        refresh();
        if (!structuralUndo.length && deferred) {
          const event = deferred;
          deferred = undefined;
          // 원격 변경 후 구조 redo로 오래된 CLEAN 텍스트를 되살리지 않는다.
          structuralRedo.length = 0;
          acceptPatch({
            ...event,
            batch: { ...event.batch, commitIds: [...deferredCommitIds] },
          });
          deferredCommitIds.clear();
        }
        return;
      }
      const id = cursorBlock();
      const routed = controller.history(id, direction);
      if (routed === 'text' && id) {
        const block = controller.get(id);
        const bound = block && bindBlockIds(block.base, block.state.text);
        if (block && bound?.status === 'bound') {
          const before = visible();
          const restored = layoutEditableProjection(
            before.blocks.map((item) =>
              item.tableId === id
                ? {
                    ...item,
                    columnRanges: bound.parsed.columnRanges,
                    tableRange: { ...item.tableRange, start: 0, end: item.text.length },
                  }
                : item,
            ),
            revision,
          );
          const template = restored.blocks.find((item) => item.tableId === id)!;
          const items = buildLiveProjectionDecorations([template]);
          items[0].options.stickiness =
            monaco.editor.TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges;
          collections.get(id)?.set(items);
          previous = visible();
          previousFresh = true;
          localBlocks.clear();
        }
      }
      if (routed === 'document')
        useCanvasStore
          .getState()
          [direction](() => latest.current.isReady(), latest.current.notifyRejected);
    };
    // 기본 Monaco 명령도 model.undo/redo를 호출하므로 전용 모델에 한해 우회한다.
    const nativeUndo = model.undo,
      nativeRedo = model.redo;
    model.undo = () => routeHistory('undo');
    model.redo = () => routeHistory('redo');
    disposables.push({
      dispose: () => {
        model.undo = nativeUndo;
        model.redo = nativeRedo;
      },
    });
    const dom = codeEditor.getDomNode();
    /** 검색·치환 등 보조 입력은 제외하고 본문 텍스트 입력만 이력을 라우팅한다. */
    const isEditorTextInput = (event: Event) =>
      codeEditor.hasTextFocus() &&
      (event.target as Element | null)?.matches?.('textarea.inputarea') === true;
    /** 브라우저·execCommand의 네이티브 이력 입력을 편집 이력으로 바꾼다. */
    const beforeInput = (event: Event) => {
      const type = (event as InputEvent).inputType;
      if (!isEditorTextInput(event) || (type !== 'historyUndo' && type !== 'historyRedo')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      routeHistory(type === 'historyUndo' ? 'undo' : 'redo');
    };
    /** 플랫폼별 보조 키 조합도 Monaco 기본 핸들러보다 먼저 소비한다. */
    const keyDown = (event: KeyboardEvent) => {
      if (!isEditorTextInput(event) || (!event.ctrlKey && !event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      routeHistory(key === 'y' || event.shiftKey ? 'redo' : 'undo');
    };
    dom?.addEventListener('beforeinput', beforeInput, true);
    dom?.addEventListener('keydown', keyDown, true);
    disposables.push({
      dispose: () => {
        dom?.removeEventListener('beforeinput', beforeInput, true);
        dom?.removeEventListener('keydown', keyDown, true);
      },
    });
    for (const direction of ['undo', 'redo'] as const)
      disposables.push(
        codeEditor.addAction({
          id: `erd-unified-editing.${direction}`,
          label: latest.current.t(`erd.unifiedEditing.${direction}`),
          keybindings:
            direction === 'undo'
              ? [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyZ]
              : [
                  monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyZ,
                  monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyY,
                ],
          precondition: 'editorTextFocus',
          contextMenuGroupId: '1_modification',
          contextMenuOrder: direction === 'undo' ? 1 : 2,
          run: () => routeHistory(direction),
        }),
      );
    /**
     * dirty 블록을 보존하며 authoritative 배치를 현재 표시 좌표로 재계산한다.
     * @param event S3 투영 배치
     * @returns 없음
     */
    const acceptPatch: Parameters<typeof input.projection.subscribePatches>[0] = ({
      batch,
      snapshot,
      receivedAt,
    }) => {
      if (structuralUndo.length) {
        deferred = { batch, snapshot, receivedAt };
        for (const id of batch.commitIds ?? []) deferredCommitIds.add(id);
        return;
      }
      const before = visible();
      current = snapshot;
      duplicates = duplicateIssues();
      const keep = new Set<string>();
      for (const id of [...controller.blocks.keys()]) {
        if (
          controller.remote(
            snapshot.blocks.find((block) => block.tableId === id),
            batch.commitIds ?? [],
            id,
          )
        )
          keep.add(id);
      }
      for (const block of snapshot.blocks) controller.add(block);
      // separator·다중 블록 구조가 깨졌으면 범위를 추측해 원격 텍스트를 덮어쓰지 않는다.
      if (before.blocks.map((block) => block.text).join('\n') !== before.text) {
        refresh();
        return;
      }
      const mixed = new Map(snapshot.blocks.map((block) => [block.tableId, block]));
      for (const block of before.blocks)
        if (keep.has(block.tableId)) mixed.set(block.tableId, block);
      const after = layoutEditableProjection(
        [...mixed.values()].sort((a, b) =>
          a.tableId < b.tableId ? -1 : a.tableId > b.tableId ? 1 : 0,
        ),
        ++revision,
      );
      const patches = diffProjection(before, after);
      const selection = codeEditor.getSelection();
      const top = codeEditor.getVisibleRanges()[0]?.startLineNumber ?? 1;
      const scrollLeft = codeEditor.getScrollLeft();
      applying = true;
      try {
        const restored = applyLiveProjectionBatch(
          model,
          before,
          { ...patches, blockMetadata: after.blocks },
          {
            anchor: selection
              ? model.getOffsetAt({
                  lineNumber: selection.selectionStartLineNumber,
                  column: selection.selectionStartColumn,
                })
              : 0,
            active: selection ? model.getOffsetAt(selection.getPosition()) : 0,
            top: model.getOffsetAt({ lineNumber: top, column: 1 }),
            pixelOffset: codeEditor.getScrollTop() - codeEditor.getTopForLineNumber(top),
          },
        );
        decorate(after.blocks);
        if (patches.patches.length) {
          const anchor = model.getPositionAt(restored.anchor),
            active = model.getPositionAt(restored.active);
          if (selection)
            codeEditor.setSelection(
              new monaco.Selection(
                anchor.lineNumber,
                anchor.column,
                active.lineNumber,
                active.column,
              ),
            );
          codeEditor.setScrollPosition(
            {
              scrollTop:
                codeEditor.getTopForLineNumber(model.getPositionAt(restored.top).lineNumber) +
                restored.pixelOffset,
              scrollLeft,
            },
            monaco.editor.ScrollType.Immediate,
          );
        }
        probeProjectionPatchApplied(receivedAt, snapshot.revision, restored.relocatedTargets);
        if (batch.commitIds?.length) {
          probeCounter('code-block-echo-patch', 1, Math.max(0, performance.now() - receivedAt));
          probeCodeBlockCommitPhase('echo', '', receivedAt);
        }
      } finally {
        applying = false;
      }
      previous = visible();
      previousFresh = true;
      localBlocks.clear();
      refresh();
    };
    /** 복구·버리기 직후 로컬 블록만 표시하고 삭제된 엔티티 원문도 읽을 수 있게 남긴다. */
    const showRecovered = (count: number, refreshModel = true) => {
      setRecoveredCount(count);
      if (!refreshModel) return;
      applying = true;
      try {
        const items = [...controller.blocks.values()].map((block) => {
          const bound = bindBlockIds(block.base, block.state.text);
          return {
            ...block.base,
            text: block.state.text,
            tableRange: { ...block.base.tableRange, start: 0, end: block.state.text.length },
            columnRanges: bound.status === 'bound' ? bound.parsed.columnRanges : [],
          };
        });
        const layout = layoutEditableProjection(items, ++revision);
        collections.forEach((collection) => collection.clear());
        collections.clear();
        initializeLiveProjectionModel(model, layout.text);
        decorate(layout.blocks);
        previous = visible();
        previousFresh = true;
        localBlocks.clear();
      } finally {
        applying = false;
      }
      refresh();
    };
    if (journal && accountId) {
      recovery = new CodeBlockRecoverySession({
        controller,
        journal,
        ready: () =>
          pageActive.current &&
          latest.current.ready &&
          latest.current.isReady() &&
          current.status === 'ready',
        active: () => latest.current.accountId === accountId && recoveryAccountActive(accountId),
        authoritative: () => current.blocks,
        schedule: (run, delay) => {
          const timer = setTimeout(run, delay);
          return () => clearTimeout(timer);
        },
        restored: showRecovered,
        now: () => Date.now(),
      });
      recoveryRef.current = recovery;
      recovery.restore();
      let cancelHeartbeat: (() => void) | undefined;
      /** crash 이후 만료된 소유권도 다음 heartbeat에서 다시 확인한다. */
      const heartbeat = () => {
        recovery?.heartbeat();
        const timer = setTimeout(heartbeat, RECOVERY_LIMITS.heartbeatMs);
        cancelHeartbeat = () => clearTimeout(timer);
      };
      const timer = setTimeout(heartbeat, RECOVERY_LIMITS.heartbeatMs);
      cancelHeartbeat = () => clearTimeout(timer);
      disposables.push({ dispose: () => cancelHeartbeat?.() });
    }
    const unsubscribe = input.projection.subscribePatches((event) => {
      acceptPatch(event);
      recovery?.restore();
    });
    cleanupRef.current = () => {
      unsubscribe();
      recovery?.dispose();
      recoveryRef.current = null;
      controller.dispose();
      disposables.forEach((item) => item.dispose());
      collections.forEach((collection) => collection.clear());
      monaco.editor.setModelMarkers(model, CODE_BLOCK_MARKER_OWNER, []);
      monaco.editor.setModelMarkers(model, CODE_BLOCK_LENS_MARKER_OWNER, []);
      controllerRef.current = null;
      refreshRef.current = null;
      lensRef.current = null;
      hintsRef.current = null;
      revealRef.current = null;
    };
  };
  return {
    onMount,
    recoveredCount,
    discardRecovered: () => recoveryRef.current?.discard(),
    reveal: (tableId: string, columnId: string) => revealRef.current?.(tableId, columnId) ?? false,
    blocks: blocks.current,
    resolve: (id: string, choice: 'mine' | 'remote') => controllerRef.current?.resolve(id, choice),
  };
}
