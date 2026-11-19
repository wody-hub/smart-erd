import type { DictionaryLensIssue } from './dictionary-lens.js';

/** 스프레드시트가 UTF-8 한글을 알아보도록 CSV 맨 앞에 붙이는 BOM. */
const UTF8_BOM = String.fromCharCode(0xfeff);

/** 점검 목록의 분류. 누가 고쳐야 하는지로 나눈다. */
export type DictionaryLensCategory = 'dictionary' | 'document' | 'type' | 'unregistered';

/** 모든 분류를 뜻하는 필터 값. */
export type DictionaryLensCategoryFilter = DictionaryLensCategory | 'all';

/** 용어(논리명) 단위로 묶은 점검 항목. 사전을 용어 하나씩 정리할 때의 작업 단위다. */
export interface DictionaryLensGroup {
  /** 목록의 안정 키 */
  key: string;
  /** 논리명(용어) */
  logicalName: string;
  /** 분류 */
  category: DictionaryLensCategory;
  /** 컬럼에 현재 들어 있는 값(물리명 또는 타입) */
  current: string;
  /** 사전 기준 값(단어 조합 물리명 또는 도메인 타입). 미등록이면 빈 문자열 */
  expected: string;
  /** 용어에 등록된 물리명(분류가 dictionary일 때) */
  termPhysicalName?: string;
  /** 이 그룹의 컬럼 수(영향 범위) */
  columns: number;
  /** 영향받는 테이블 이름(테이블 ID 기준 중복 제거, 등장 순서) */
  tables: string[];
  /** 개별 발생 위치(문서 순서) */
  issues: DictionaryLensIssue[];
}

/**
 * 불일치 한 건의 분류를 정한다.
 *
 * @param issue 불일치
 * @returns 분류
 */
export function dictionaryLensCategory(issue: DictionaryLensIssue): DictionaryLensCategory {
  if (issue.status === 'unregistered') return 'unregistered';
  if (issue.status === 'type-mismatch') return 'type';
  return issue.cause === 'dictionary' ? 'dictionary' : 'document';
}

/**
 * 컬럼 단위 불일치를 용어·분류·기대값이 같은 것끼리 묶는다. 영향 컬럼이 많은 순, 같으면 논리명 순이다.
 *
 * @param issues 불일치 목록(문서 순서)
 * @returns 용어 단위 그룹
 */
export function groupDictionaryLens(issues: readonly DictionaryLensIssue[]): DictionaryLensGroup[] {
  const groups = new Map<string, DictionaryLensGroup>();
  /** 그룹별로 이미 센 테이블 ID(이름이 같은 다른 테이블을 하나로 세지 않는다). */
  const tableIds = new Map<string, Set<string>>();
  for (const issue of issues) {
    const category = dictionaryLensCategory(issue);
    const current = category === 'type' ? (issue.actualType ?? '') : issue.name;
    const expected =
      category === 'type'
        ? (issue.expectedType ?? '')
        : category === 'unregistered'
          ? ''
          : (issue.expectedName ?? '');
    const key = [issue.logicalName, category, current, expected].join('\u0001');
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        logicalName: issue.logicalName,
        category,
        current,
        expected,
        termPhysicalName: issue.termPhysicalName,
        columns: 0,
        tables: [],
        issues: [],
      };
      tableIds.set(key, new Set());
      groups.set(key, group);
    }
    group.columns += 1;
    group.issues.push(issue);
    const table = issue.tableLogicalName?.trim() || issue.tablePhysicalName || issue.tableId;
    const seen = tableIds.get(key)!;
    if (!seen.has(issue.tableId)) {
      seen.add(issue.tableId);
      group.tables.push(table);
    }
  }
  return [...groups.values()].sort(
    (a, b) => b.columns - a.columns || a.logicalName.localeCompare(b.logicalName, 'ko'),
  );
}

/**
 * 분류와 검색어로 그룹을 거른다. 검색어는 논리명·현재 값·기대 값·용어 물리명·테이블 이름에 대소문자 무시로 맞춘다.
 *
 * @param groups   용어 단위 그룹
 * @param category 분류 필터
 * @param query    검색어(공백이면 전체)
 * @returns 걸러진 그룹(순서 유지)
 */
export function filterDictionaryLensGroups(
  groups: readonly DictionaryLensGroup[],
  category: DictionaryLensCategoryFilter,
  query: string,
): DictionaryLensGroup[] {
  const needle = query.trim().toLowerCase();
  return groups.filter((group) => {
    if (category !== 'all' && group.category !== category) return false;
    if (!needle) return true;
    return [
      group.logicalName,
      group.current,
      group.expected,
      group.termPhysicalName ?? '',
      ...group.tables,
    ]
      .join('\n')
      .toLowerCase()
      .includes(needle);
  });
}

/** 분류별 건수. 필터 탭에 표시한다. */
export function countDictionaryLensCategories(
  groups: readonly DictionaryLensGroup[],
): Record<DictionaryLensCategoryFilter, number> {
  const counts: Record<DictionaryLensCategoryFilter, number> = {
    all: groups.length,
    dictionary: 0,
    document: 0,
    type: 0,
    unregistered: 0,
  };
  for (const group of groups) counts[group.category] += 1;
  return counts;
}

/**
 * CSV 한 칸을 안전하게 감싼다. 쉼표·따옴표·줄바꿈이 있으면 따옴표로 감싸고, 스프레드시트가 수식으로 해석하는
 * 앞글자(= + - @)는 작은따옴표를 붙여 막는다.
 *
 * @param value 칸 값
 * @returns CSV 칸 문자열
 */
export function csvCell(value: string | number): string {
  const text = String(value);
  const guarded = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

/**
 * 그룹 목록을 CSV로 만든다. 한글이 깨지지 않게 BOM을 붙이고 줄바꿈은 CRLF다.
 *
 * @param groups  내보낼 그룹
 * @param headers 열 제목(논리명, 분류, 현재 값, 사전 기준, 용어 물리명, 컬럼 수, 테이블)
 * @param label   분류의 표시 이름
 * @returns CSV 텍스트
 */
export function dictionaryLensGroupsToCsv(
  groups: readonly DictionaryLensGroup[],
  headers: readonly string[],
  label: (category: DictionaryLensCategory) => string,
): string {
  const rows = [
    headers.map(csvCell).join(','),
    ...groups.map((group) =>
      [
        group.logicalName,
        label(group.category),
        group.current,
        group.expected,
        group.termPhysicalName ?? '',
        group.columns,
        group.tables.join(' | '),
      ]
        .map(csvCell)
        .join(','),
    ),
  ];
  return `${UTF8_BOM}${rows.join('\r\n')}\r\n`;
}
