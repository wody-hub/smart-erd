import {
  getColumnWarning,
  type ColumnWarning,
  type WarningValidationStatus,
} from './column-validation.js';
import type { TableBlock } from './dsl-block-contracts.js';
import type { LogicalNameResolution } from './logical-name-resolution.js';

/** 사전 조회 의존성. 캔버스 유효성 검사와 같은 함수를 쓴다. */
export interface DictionaryLensDeps {
  /** 용어 ID로 용어를 찾는다. */
  findTermById: (id: number) => { physicalName: string; domainId: number | null } | undefined;
  /** 도메인 ID로 도메인을 찾는다. */
  findDomainById: (id: number) => { physicalType: string } | undefined;
  /** 논리명을 단어·용어사전 기준으로 해석한다(결과는 호출자가 캐시한다). */
  resolveLogicalName: (logicalName: string) => LogicalNameResolution;
}

/** 저장된 컬럼과 사전 사이에서 발견한 불일치 한 건. */
export interface DictionaryLensIssue {
  /** 블록(테이블) ID */
  tableId: string;
  /** 블록 안 컬럼 순서(0-기반) */
  columnIndex: number;
  /** 안정 컬럼 ID */
  columnId: string;
  /** 불일치 종류 */
  status: WarningValidationStatus;
  /** 컬럼 논리명 */
  logicalName: string;
  /** 현재 물리명 */
  name: string;
  /** 사전 기준 물리명(name-mismatch) */
  expectedName?: string;
  /** 사전 기준 타입(type-mismatch) */
  expectedType?: string;
  /** 현재 타입(type-mismatch) */
  actualType?: string;
  /**
   * 누가 고쳐야 하는지. `dictionary`는 컬럼이 용어를 그대로 따르는데 용어의 물리명이 단어 조합과 다른 경우로,
   * 문서가 아니라 사전을 정리해야 한다. `document`는 컬럼이 사전과 달라 문서에서 고칠 일이 있는 경우다.
   */
  cause: 'dictionary' | 'document';
  /** 용어에 등록된 물리명(cause가 dictionary일 때) */
  termPhysicalName?: string;
  /** 같은 논리명을 쓰는 이 문서의 컬럼 수 */
  sameNameColumns: number;
  /** 소속 테이블 물리명(목록·ERD 이동용) */
  tablePhysicalName?: string;
  /** 소속 테이블 논리명 */
  tableLogicalName?: string;
}

/** 한 번에 표시하는 마커 상한. 사전이 비었거나 레거시가 많은 문서에서 마커가 수천 개로 불어나는 것을 막는다. */
export const DICTIONARY_LENS_MARKER_LIMIT = 500;

/** 마커 표시 심각도. 불일치는 경고, 미등록은 안내로 낮춘다(레거시 컬럼이 많아도 시끄럽지 않게). */
export type DictionaryLensSeverity = 'warning' | 'info';

/**
 * 불일치 종류별 마커 심각도를 돌려준다.
 *
 * @param status 불일치 종류
 * @returns 마커 심각도
 */
export function dictionaryLensSeverity(status: WarningValidationStatus): DictionaryLensSeverity {
  return status === 'unregistered' ? 'info' : 'warning';
}

/**
 * 불일치를 설명하는 i18n 키와 보간 값을 만든다.
 *
 * @param issue 불일치
 * @returns 번역 키와 값
 */
export function dictionaryLensMessage(issue: DictionaryLensIssue): {
  key: string;
  args: Record<string, string>;
} {
  if (issue.status === 'name-mismatch' && issue.cause === 'dictionary')
    return {
      key: 'erd.dictionaryLens.dictionaryInconsistent',
      args: {
        logical: issue.logicalName,
        term: issue.termPhysicalName ?? issue.name,
        composed: issue.expectedName ?? '',
        count: String(issue.sameNameColumns),
      },
    };
  if (issue.status === 'name-mismatch')
    return {
      key: 'erd.dictionaryLens.nameMismatch',
      args: {
        logical: issue.logicalName,
        name: issue.name,
        expected: issue.expectedName ?? '',
      },
    };
  if (issue.status === 'type-mismatch')
    return {
      key: 'erd.dictionaryLens.typeMismatch',
      args: {
        logical: issue.logicalName,
        expected: issue.expectedType ?? '',
        actual: issue.actualType ?? '',
      },
    };
  return { key: 'erd.dictionaryLens.unregistered', args: { logical: issue.logicalName } };
}

/** 점검 결과의 건수 요약. 같은 논리명(용어)은 한 건으로 센다. */
export interface DictionaryLensSummary {
  /** 서로 다른 논리명(용어) 수 */
  terms: number;
  /** 컬럼 수 */
  columns: number;
}

/**
 * 컬럼 단위 불일치를 원인 단위(논리명)로 묶어 센다.
 *
 * @param issues 불일치 목록
 * @returns 용어 수와 컬럼 수
 */
export function summarizeDictionaryLens(
  issues: readonly DictionaryLensIssue[],
): DictionaryLensSummary {
  return { terms: new Set(issues.map((issue) => issue.logicalName)).size, columns: issues.length };
}

/**
 * 투영된 모든 블록의 컬럼을 사전과 비교해 불일치 목록을 만든다.
 *
 * 저장된 ERD 데이터(authoritative)를 검사하므로 사용자가 편집 중인 텍스트와는 무관하다.
 * 논리명이 없는 컬럼은 검사하지 않는다. 캔버스 유효성 검사 패널과 같은 규칙이다.
 *
 * @param blocks 투영된 테이블 블록
 * @param deps   사전 조회 함수
 * @returns 불일치 목록(블록 순서·컬럼 순서)
 */
export function buildDictionaryLens(
  blocks: readonly TableBlock[],
  deps: DictionaryLensDeps,
): DictionaryLensIssue[] {
  const issues: DictionaryLensIssue[] = [];
  for (const block of blocks) {
    block.metadata.columns.forEach((column, columnIndex) => {
      if (!column.logicalName?.trim()) return;
      const warning: ColumnWarning = getColumnWarning(
        column,
        deps.findTermById,
        deps.findDomainById,
        deps.resolveLogicalName,
      );
      if (
        warning.status !== 'name-mismatch' &&
        warning.status !== 'type-mismatch' &&
        warning.status !== 'unregistered'
      )
        return;
      const logicalName = column.logicalName.trim();
      // 컬럼이 연결된(또는 이름이 일치하는) 용어의 물리명. 컬럼이 용어를 따르는데 단어 조합과만 다르면 사전 문제다.
      const termPhysicalName =
        (column.termId != null ? deps.findTermById(column.termId)?.physicalName : undefined) ??
        deps.resolveLogicalName(logicalName).term?.physicalName;
      const dictionaryCause =
        warning.status === 'name-mismatch' &&
        termPhysicalName !== undefined &&
        column.name === termPhysicalName &&
        warning.expectedName !== termPhysicalName;
      issues.push({
        tableId: block.tableId,
        columnIndex,
        columnId: column.id,
        status: warning.status,
        logicalName,
        name: column.name,
        expectedName: warning.expectedName,
        expectedType: warning.expectedType,
        actualType: warning.actualType,
        cause: dictionaryCause ? 'dictionary' : 'document',
        termPhysicalName: dictionaryCause ? termPhysicalName : undefined,
        sameNameColumns: 1,
        tablePhysicalName: block.metadata.tablePhysicalName,
        tableLogicalName: block.metadata.tableLogicalName,
      });
    });
  }
  // 같은 논리명을 쓰는 컬럼 수(영향 범위)를 채운다.
  const usage = new Map<string, number>();
  for (const issue of issues) usage.set(issue.logicalName, (usage.get(issue.logicalName) ?? 0) + 1);
  for (const issue of issues) issue.sameNameColumns = usage.get(issue.logicalName) ?? 1;
  return issues;
}
