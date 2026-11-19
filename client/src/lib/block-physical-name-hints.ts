import type { BlockMetadata } from './dsl-block-contracts.js';

/** 물리명을 보여 줄 블록 안 위치. 0은 테이블 머리 줄, i+1은 i번째 컬럼 줄이다. */
export interface BlockHintTarget {
  /** 추적 범위 인덱스(0=테이블, 1…=컬럼) */
  index: number;
  /** 논리명 */
  logicalName: string;
  /** 표시할 물리명 */
  physicalName: string;
}

/**
 * 저장된 블록에서 물리명 힌트를 붙일 대상을 고른다.
 *
 * 논리명과 물리명이 모두 있는 테이블·컬럼만 대상이다(예전 코드 에디터와 같은 규칙).
 *
 * @param metadata 블록 메타데이터
 * @returns 힌트 대상 목록(테이블 먼저, 컬럼 순서대로)
 */
export function blockPhysicalNameHintTargets(
  metadata: Pick<BlockMetadata, 'tableLogicalName' | 'tablePhysicalName' | 'columns'>,
): BlockHintTarget[] {
  const targets: BlockHintTarget[] = [];
  const tableLogical = metadata.tableLogicalName?.trim();
  const tablePhysical = metadata.tablePhysicalName?.trim();
  if (tableLogical && tablePhysical)
    targets.push({ index: 0, logicalName: tableLogical, physicalName: tablePhysical });
  metadata.columns.forEach((column, i) => {
    const logical = column.logicalName?.trim();
    const physical = column.name?.trim();
    if (logical && physical)
      targets.push({ index: i + 1, logicalName: logical, physicalName: physical });
  });
  return targets;
}
