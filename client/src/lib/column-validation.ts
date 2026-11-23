import type { LogicalNameResolution } from './logical-name-resolution.js';
import type { Domain } from '../types/dictionary.js';
import type { ReadableColumn } from '../types/erd.js';

/** 컬럼 유효성 검사 상태 */
export type ValidationStatus =
  | 'matched'
  | 'name-mismatch'
  | 'type-mismatch'
  | 'unregistered'
  | 'unchecked';

/** 개별 컬럼 유효성 검사 결과 */
export interface ColumnValidationResult {
  /** 컬럼 ID */
  colId: string;
  /** 컬럼 논리명 */
  logicalName: string;
  /** 컬럼 물리명 */
  name: string;
  /** 검사 상태 */
  status: ValidationStatus;
  /** 기대 물리명 (불일치 시) */
  expectedName?: string;
  /** 기대 타입 (불일치 시) */
  expectedType?: string;
  /** 현재 타입 (불일치 시) */
  actualType?: string;
}

/** 테이블별 유효성 검사 결과 */
export interface TableValidation {
  /** 노드 ID */
  nodeId: string;
  /** 테이블 이름 */
  tableName: string;
  /** 컬럼별 검사 결과 */
  columns: ColumnValidationResult[];
}

/** ValidationStatus 중 경고로 표시되는 상태의 i18n 키 매핑 */
const VALIDATION_STATUS_I18N_MAP = {
  'name-mismatch': 'erd.validation.status.nameMismatch',
  'type-mismatch': 'erd.validation.status.typeMismatch',
  unregistered: 'erd.validation.status.unregistered',
} as const;

/** 경고로 표시되는 유효성 검사 상태 */
export type WarningValidationStatus = keyof typeof VALIDATION_STATUS_I18N_MAP;

/**
 * 경고 ValidationStatus를 i18n 번역 키로 변환한다.
 *
 * @param status 유효성 검사 상태
 * @returns i18n 번역 키 (리터럴 타입)
 */
export function getValidationStatusI18nKey(
  status: WarningValidationStatus,
): (typeof VALIDATION_STATUS_I18N_MAP)[WarningValidationStatus] {
  return VALIDATION_STATUS_I18N_MAP[status];
}

/** 컬럼 경고 검사 결과 */
export interface ColumnWarning {
  /** 검사 상태 (null이면 문제 없음: matched 또는 unchecked) */
  status: ValidationStatus | null;
  /** 기대 물리명 (name-mismatch 시) */
  expectedName?: string;
  /** 기대 타입 (type-mismatch 시) */
  expectedType?: string;
  /** 현재 타입 (type-mismatch 시) */
  actualType?: string;
}

export interface ColumnRenderMeta {
  normalizedLogicalName: string;
  hasDuplicateLogicalName: boolean;
  warning: ColumnWarning;
  domain: Domain | undefined;
}

export function countDuplicateLogicalNameColumns(columns: readonly ReadableColumn[]): number {
  const counts = new Map<string, number>();
  for (const column of columns) {
    const key = column.logicalName?.trim();
    if (!key) {
      continue;
    }
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  let duplicateLogicalNameColumnCount = 0;
  for (const column of columns) {
    const normalizedLogicalName = column.logicalName?.trim();
    if (!normalizedLogicalName) {
      continue;
    }
    if ((counts.get(normalizedLogicalName) ?? 0) > 1) {
      duplicateLogicalNameColumnCount += 1;
    }
  }

  return duplicateLogicalNameColumnCount;
}

export function buildColumnRenderMeta(
  columns: readonly ReadableColumn[],
  options: {
    resolveLogicalName: (logicalName: string) => LogicalNameResolution;
    findTermById: (id: number) => { physicalName: string; domainId: number | null } | undefined;
    findDomainById: (id: number) => Domain | undefined;
  },
  metaColumns: readonly ReadableColumn[] = columns,
): {
  renderMetaById: Map<string, ColumnRenderMeta>;
  duplicateLogicalNameColumnCount: number;
} {
  const counts = new Map<string, number>();
  for (const column of columns) {
    const key = column.logicalName?.trim();
    if (!key) {
      continue;
    }
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const duplicatedLogicalNames = new Set(
    Array.from(counts.entries())
      .filter(([, count]) => count > 1)
      .map(([logicalName]) => logicalName),
  );

  const resolutionCache = new Map<string, LogicalNameResolution | null>();
  const domainCache = new Map<number, Domain | undefined>();
  const renderMetaById = new Map<string, ColumnRenderMeta>();
  let duplicateLogicalNameColumnCount = 0;

  for (const column of metaColumns) {
    const normalizedLogicalName = column.logicalName?.trim() ?? '';
    const hasDuplicateLogicalName =
      normalizedLogicalName.length > 0 && duplicatedLogicalNames.has(normalizedLogicalName);

    if (hasDuplicateLogicalName) {
      duplicateLogicalNameColumnCount += 1;
    }

    let resolved: LogicalNameResolution | null = null;
    if (normalizedLogicalName.length > 0) {
      if (!resolutionCache.has(normalizedLogicalName)) {
        resolutionCache.set(
          normalizedLogicalName,
          options.resolveLogicalName(normalizedLogicalName),
        );
      }
      resolved = resolutionCache.get(normalizedLogicalName) ?? null;
    }

    // 투영 컬럼(`link` 보유)은 투영 도메인만 보인다 — 해제 후 도메인을 지운 컬럼에 논리명으로 도메인을
    // 되살리지 않는다(C4). 투영 전 값(사전 대기 등)만 논리명 해석으로 보충한다.
    const resolvedDomainId =
      'link' in column
        ? (column.domainId ?? null)
        : (column.domainId ?? resolved?.domainId ?? null);
    let domain: Domain | undefined;
    if (resolvedDomainId != null) {
      if (!domainCache.has(resolvedDomainId)) {
        domainCache.set(resolvedDomainId, options.findDomainById(resolvedDomainId));
      }
      domain = domainCache.get(resolvedDomainId);
    }

    renderMetaById.set(column.id, {
      normalizedLogicalName,
      hasDuplicateLogicalName,
      warning: getColumnWarningFromResolution(
        column,
        resolved,
        options.findTermById,
        options.findDomainById,
      ),
      domain,
    });
  }

  return { renderMetaById, duplicateLogicalNameColumnCount };
}

/**
 * 미리 계산된 논리명 해석 결과를 기반으로 컬럼 경고를 계산한다.
 *
 * TableNode처럼 같은 렌더 경로에서 logical name resolution을 재사용해야 하는 경우에 쓴다.
 *
 * @param col        컬럼 데이터
 * @param resolved   미리 계산한 논리명 해석 결과
 * @param findTerm   Term 조회 함수
 * @param findDomain Domain 조회 함수
 * @returns 경고 결과 (status가 null이면 문제 없음)
 */
export function getColumnWarningFromResolution(
  col: { logicalName?: string; name: string; type: string; termId?: number },
  resolved: LogicalNameResolution | null | undefined,
  findTerm: (id: number) => { physicalName: string; domainId: number | null } | undefined,
  findDomain: (id: number) => { physicalType: string } | undefined,
): ColumnWarning {
  const logicalName = col.logicalName?.trim();
  if (!logicalName) {
    return { status: null };
  }

  if (resolved) {
    if (resolved.isRegisteredTerm) {
      if (col.name !== resolved.physicalName) {
        return { status: 'name-mismatch', expectedName: resolved.physicalName };
      }
      if (resolved.domainId && resolved.physicalType && col.type !== resolved.physicalType) {
        return {
          status: 'type-mismatch',
          expectedType: resolved.physicalType,
          actualType: col.type,
        };
      }
      return { status: null };
    }

    if (resolved.isWordCompleteMatch) {
      if (col.name !== resolved.physicalName) {
        return { status: 'name-mismatch', expectedName: resolved.physicalName };
      }
      return { status: 'unregistered' };
    }

    return { status: 'unregistered' };
  }

  if (!col.termId) {
    return { status: 'unregistered' };
  }

  const term = findTerm(col.termId);
  if (!term) {
    return { status: 'unregistered' };
  }

  if (col.name !== term.physicalName) {
    return { status: 'name-mismatch', expectedName: term.physicalName };
  }

  if (term.domainId) {
    const domain = findDomain(term.domainId);
    if (domain && col.type !== domain.physicalType) {
      return { status: 'type-mismatch', expectedType: domain.physicalType, actualType: col.type };
    }
  }

  return { status: null };
}

/**
 * 개별 컬럼의 사전 유효성 경고를 계산하는 순수 함수.
 *
 * TableNode(인라인 경고)와 useColumnValidation(패널 집계) 양쪽에서 공통으로 사용한다.
 *
 * @param col        컬럼 데이터
 * @param findTerm   Term 조회 함수
 * @param findDomain Domain 조회 함수
 * @returns 경고 결과 (status가 null이면 문제 없음)
 */
export function getColumnWarning(
  col: { logicalName?: string; name: string; type: string; termId?: number },
  findTerm: (id: number) => { physicalName: string; domainId: number | null } | undefined,
  findDomain: (id: number) => { physicalType: string } | undefined,
  resolveLogicalName?: (logicalName: string) => LogicalNameResolution,
): ColumnWarning {
  const logicalName = col.logicalName?.trim();
  const resolved = logicalName && resolveLogicalName ? resolveLogicalName(logicalName) : undefined;
  return getColumnWarningFromResolution(col, resolved, findTerm, findDomain);
}
