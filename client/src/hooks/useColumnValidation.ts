import { useMemo } from 'react';
import useCanvasStore from '@/stores/erd/useCanvasStore';
import { useErdDictionary } from '@/components/erd/ErdDictionaryContext';
import { useDictionaryProjection } from '@/components/erd/useDictionaryProjection';
import {
  getColumnWarning,
  type ColumnValidationResult,
  type TableValidation,
} from '@/lib/column-validation';

// 순수 검사 로직은 lib/column-validation으로 옮겼다. 기존 import 경로를 유지하기 위해 다시 내보낸다.
export * from '@/lib/column-validation';

/**
 * 전체 컬럼의 사전 유효성 검사를 수행하는 훅.
 *
 * ErdDictionaryContext에서 사전 데이터를 주입받아 사용한다.
 * 캔버스와 같은 사전 투영값(화면값)을 검사한다 — 옛 저장값으로 경고를 내지 않는다(C4).
 * nodes, terms, domains 변경 시 자동 재계산된다.
 *
 * @returns tableValidations, matchedCount, totalCount, hasDictionary
 */
export function useColumnValidation() {
  const nodes = useCanvasStore((s) => s.nodes);
  const { terms, words, findTermById, findDomainById, resolveLogicalName } = useErdDictionary();
  const { projectTable } = useDictionaryProjection();

  /** 사전 데이터 존재 여부 */
  const hasDictionary = terms.length > 0 || words.length > 0;

  const result = useMemo(() => {
    let matchedCount = 0;
    let totalCount = 0;

    const tableValidations: TableValidation[] = nodes.map((node) => {
      const view = projectTable(node.data);
      const columnResults = view.columns.map((col): ColumnValidationResult => {
        // unchecked(논리명 없음) 컬럼은 검사 대상에서 제외
        if (!col.logicalName) {
          return { colId: col.id, logicalName: '', name: col.name, status: 'unchecked' };
        }

        totalCount++;
        const warning = getColumnWarning(col, findTermById, findDomainById, resolveLogicalName);

        if (warning.status) {
          return {
            colId: col.id,
            logicalName: col.logicalName,
            name: col.name,
            status: warning.status,
            expectedName: warning.expectedName,
            expectedType: warning.expectedType,
            actualType: warning.actualType,
          };
        }

        matchedCount++;
        return { colId: col.id, logicalName: col.logicalName, name: col.name, status: 'matched' };
      });

      return {
        nodeId: node.id,
        tableName: view.label,
        columns: columnResults,
      };
    });

    return { tableValidations, matchedCount, totalCount };
  }, [nodes, projectTable, findTermById, findDomainById, resolveLogicalName]);

  return { ...result, hasDictionary };
}
