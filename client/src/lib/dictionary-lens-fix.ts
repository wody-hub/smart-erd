import type { DictionaryLensIssue } from './dictionary-lens.js';

/** 사전에서 용어 하나의 물리명을 고치는 작업의 초안. */
export interface TermFixDraft {
  /** 용어 ID */
  termId: number;
  /** 논리명(용어) */
  logicalName: string;
  /** 현재 용어 물리명 */
  currentPhysicalName: string;
  /** 단어 조합 결과(제안값). 조합할 수 없으면 빈 문자열 */
  suggestedPhysicalName: string;
  /** 이 문서에서 이 용어를 쓰는 컬럼 수(저장하면 자동 갱신되는 범위) */
  documentColumns: number;
  /** 용어에 연결된 도메인(수정 시 그대로 유지) */
  domainId: number | null;
  /** 용어 설명(수정 시 그대로 유지) */
  description: string | null;
}

/** 용어 수정 입력의 검증 결과. null이면 저장할 수 있다. */
export type TermPhysicalNameProblem = 'empty' | 'whitespace' | 'same' | null;

/** 사전 용어의 최소 모양(ERD 사전 계약의 일부). */
export interface FixableTerm {
  /** 용어 ID */
  id: number;
  /** 논리명 */
  logicalName: string;
  /** 물리명 */
  physicalName: string;
  /** 연결 도메인 */
  domainId?: number | null;
  /** 설명 */
  description?: string | null;
}

/**
 * 사전 점검 항목에서 용어 수정 초안을 만든다. 사전이 원인인 항목(cause가 dictionary)이고
 * 같은 논리명의 용어가 사전에 있을 때만 만든다.
 *
 * @param issue 사전 점검 항목
 * @param terms 사전의 용어 목록
 * @returns 초안 또는 수정할 수 없으면 null
 */
export function buildTermFixDraft(
  issue: DictionaryLensIssue,
  terms: readonly FixableTerm[],
): TermFixDraft | null {
  if (issue.cause !== 'dictionary') return null;
  const term = terms.find((item) => item.logicalName === issue.logicalName);
  if (!term) return null;
  return {
    termId: term.id,
    logicalName: term.logicalName,
    currentPhysicalName: term.physicalName,
    suggestedPhysicalName: issue.expectedName ?? '',
    documentColumns: issue.sameNameColumns,
    domainId: term.domainId ?? null,
    description: term.description ?? null,
  };
}

/**
 * 새 물리명 입력을 검증한다.
 *
 * @param value   입력값
 * @param current 현재 용어 물리명
 * @returns 문제 종류 또는 null
 */
export function validateTermPhysicalName(value: string, current: string): TermPhysicalNameProblem {
  const trimmed = value.trim();
  if (!trimmed) return 'empty';
  if (/\s/.test(trimmed)) return 'whitespace';
  if (trimmed === current) return 'same';
  return null;
}

/** 저장 직전에 서버의 최신 용어와 비교한 결과. */
export type TermFixSavePlan =
  | {
      ok: true;
      /** updateTerm에 보낼 본문. 도메인·설명은 최신 값을 그대로 쓴다. */
      payload: {
        logicalName: string;
        physicalName: string;
        domainId: number | null;
        description: string | undefined;
      };
    }
  | {
      ok: false;
      /** missing: 용어가 사라졌다. changed: 점검 이후 다른 사용자가 물리명을 바꿨다. */
      reason: 'missing' | 'changed';
    };

/**
 * 캐시된 초안이 아니라 서버의 최신 용어를 기준으로 저장 본문을 만든다.
 *
 * 서버의 용어 수정은 전체 교체(PUT)라서 낡은 캐시의 도메인·설명을 보내면 다른 사용자의 변경을 조용히 되돌린다.
 * 그래서 도메인·설명은 최신 값을 쓰고, 점검 이후 물리명이 이미 바뀌었으면 저장하지 않는다.
 *
 * @param draft           점검 시점의 초안
 * @param latest          서버에서 방금 읽은 최신 용어(없으면 undefined)
 * @param newPhysicalName 입력한 새 물리명
 * @returns 저장 본문 또는 중단 사유
 */
export function planTermFixSave(
  draft: Pick<TermFixDraft, 'termId' | 'currentPhysicalName'>,
  latest: (FixableTerm & { logicalName: string }) | undefined,
  newPhysicalName: string,
): TermFixSavePlan {
  if (!latest || latest.id !== draft.termId) return { ok: false, reason: 'missing' };
  if (latest.physicalName !== draft.currentPhysicalName) return { ok: false, reason: 'changed' };
  return {
    ok: true,
    payload: {
      logicalName: latest.logicalName,
      physicalName: newPhysicalName.trim(),
      domainId: latest.domainId ?? null,
      description: latest.description ?? undefined,
    },
  };
}
