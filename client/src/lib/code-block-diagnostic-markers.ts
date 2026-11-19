import type { DslError } from './dsl-parser.js';
import {
  termLinkDiagnostics,
  unknownTermDiagnostics,
  type BlockCommitFailure,
} from './code-block-commit.js';

/** 블록 기준 상대 좌표로 표현한 편집기 마커 명세. 번역과 Monaco 좌표 변환은 호출부가 한다. */
export interface BlockMarkerSpec {
  /** 블록 안의 1-기반 줄 번호 */
  line: number;
  /** 시작 컬럼(1-기반) */
  startColumn: number;
  /** 끝 컬럼(배타) */
  endColumn: number;
  /** 오류는 반영을 막고, 경고는 안내만 한다. */
  severity: 'error' | 'warning';
  /** i18n 키 */
  messageKey: string;
  /** i18n 보간 값 */
  messageArgs?: Record<string, string>;
  /** 이 오류에서 바로 새로 등록할 수 있는 사전 항목(Quick Fix 팝업의 근거). */
  quickFix?: { kind: 'term' | 'domain'; name: string };
}

/**
 * 파서 진단을 마커 명세로 바꾼다.
 *
 * @param diagnostic 파서 진단
 * @param severity   마커 심각도
 * @returns 마커 명세
 */
function toSpec(diagnostic: DslError, severity: BlockMarkerSpec['severity']): BlockMarkerSpec {
  const name = diagnostic.messageArgs?.name;
  const spec: BlockMarkerSpec = {
    line: diagnostic.line,
    startColumn: diagnostic.startColumn,
    endColumn: diagnostic.endColumn,
    severity,
    messageKey: diagnostic.messageKey,
    messageArgs: diagnostic.messageArgs,
  };
  if (severity === 'error' && name && diagnostic.messageKey === 'erd.dsl.error.unknownDomain')
    spec.quickFix = { kind: 'domain', name };
  else if (severity === 'error' && name && diagnostic.messageKey === 'erd.dsl.error.unknownTerm')
    spec.quickFix = { kind: 'term', name };
  return spec;
}

/**
 * 반영하지 못한 이유를 일반 안내 키로 고른다.
 *
 * @param failure 계산 실패
 * @returns erd.unifiedEditing 하위 키
 */
function genericKey(failure: BlockCommitFailure): string {
  const reason = failure.reasons[0];
  if (reason === 'dictionary-linked') return 'dictionaryLinked';
  if (reason === 'dictionary-changed') return 'dictionaryChanged';
  if (reason === 'missing-target' || reason === 'entity-removed') return 'entityRemoved';
  return failure.status === 'invalid' ? 'invalid' : 'unsupported';
}

/**
 * 한 블록의 실패·경고 진단을 마커 명세로 만든다.
 *
 * - 이름 보류(미등록·등록 용어 연결)는 이름이 든 구체 메시지를 이름 위치에 둔다.
 * - 구문·사전 오류로 반영하지 못한 블록은 파서가 낸 구체 메시지(미등록 도메인, 도메인·타입 동시 지정 등)를 그대로 쓴다.
 *   구체 오류를 알 수 없으면 일반 안내 하나로 대신한다.
 * - 경고(도메인 미연결 등)는 반영을 막지 않으므로 오류가 없을 때도 표시한다.
 *
 * @param failure  반영하지 못한 이유(없으면 undefined)
 * @param warnings 마지막 계산에서 얻은 파서 진단 중 경고
 * @returns 마커 명세 목록
 */
export function buildBlockMarkerSpecs(
  failure: BlockCommitFailure | undefined,
  warnings: readonly DslError[] = [],
): BlockMarkerSpec[] {
  // 사전에 없는 논리명(unknownTerm)은 경고에서 제외한다. 이름을 바꾼 경우는 오류로 보류되고,
  // 바꾸지 않은 레거시 컬럼은 사용자가 취할 조치가 없는 데다 편집한 블록에만 나타나 일관되지 않는다.
  // 문서 전체에 일관되게 보이는 사전 불일치 표시는 별도 검사(전체 블록 대상)로 다룬다.
  const warningSpecs = (list: readonly DslError[]) =>
    list
      .filter((d) => d.severity === 'warning' && !d.messageKey.endsWith('.unknownTerm'))
      .map((d) => toSpec(d, 'warning'));
  if (!failure) return warningSpecs(warnings);

  const linked = termLinkDiagnostics(failure);
  const hold = linked.length
    ? { diagnostics: linked, key: 'erd.unifiedEditing.termLink' }
    : { diagnostics: unknownTermDiagnostics(failure), key: 'erd.unifiedEditing.unknownTerm' };
  if (hold.diagnostics.length)
    return [
      ...hold.diagnostics.map((d) => ({
        ...toSpec(d, 'error'),
        messageKey: hold.key,
        messageArgs: { name: d.messageArgs?.name ?? '' },
        // 미등록 이름은 그 자리에서 용어로 등록할 수 있다. 등록된 용어로의 연결 보류는 등록 대상이 아니다.
        quickFix:
          hold.key === 'erd.unifiedEditing.unknownTerm' && d.messageArgs?.name
            ? { kind: 'term' as const, name: d.messageArgs.name }
            : undefined,
      })),
      ...warningSpecs(failure.diagnostics),
    ];

  const specific =
    failure.status === 'invalid' && failure.blocking?.length
      ? failure.blocking.map((d) => toSpec(d, 'error'))
      : [];
  if (specific.length) return [...specific, ...warningSpecs(failure.diagnostics)];

  const errors = failure.diagnostics.filter((d) => d.severity === 'error');
  const key = `erd.unifiedEditing.${genericKey(failure)}`;
  const generic = (errors.length ? errors : [{ line: 1, startColumn: 1, endColumn: 2 }]).map(
    (d) => ({
      line: d.line,
      startColumn: d.startColumn,
      endColumn: d.endColumn,
      severity: 'error' as const,
      messageKey: key,
    }),
  );
  return [...generic, ...warningSpecs(failure.diagnostics)];
}
