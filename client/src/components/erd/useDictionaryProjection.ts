import { useCallback, useMemo } from 'react';
import {
  projectTableData,
  projectTableDataPending,
  type DictionaryProjectionSource,
} from '@/lib/dictionary-projection';
import type { ProjectedTableData, TableNodeData } from '@/types/erd';
import { useErdDictionary } from './ErdDictionaryContext';

/** ERD 화면용 사전 투영 계약 */
export interface DictionaryProjection {
  /** 사전 스냅샷 준비 여부 (준비 전에는 저장값 + 명시 참조 잠금) */
  ready: boolean;
  /** 투영 입력 (스냅샷이 바뀔 때만 새로 만든다) */
  source: DictionaryProjectionSource;
  /** 저장 테이블 데이터를 화면용으로 투영한다 */
  projectTable: (data: TableNodeData) => ProjectedTableData;
}

/**
 * ERD 화면 컴포넌트가 공유하는 사전 투영 훅. 저장값을 문서에 쓰지 않고 화면용으로만 바꾼다.
 *
 * @returns 준비 여부·투영 입력·테이블 투영 함수
 */
export function useDictionaryProjection(): DictionaryProjection {
  const {
    findTermById,
    findRetiredTermById,
    findDomainById,
    resolveLogicalName,
    isDictionaryReady,
  } = useErdDictionary();
  const source = useMemo<DictionaryProjectionSource>(
    () => ({ findTermById, findRetiredTermById, findDomainById, resolveLogicalName }),
    [findTermById, findRetiredTermById, findDomainById, resolveLogicalName],
  );
  const projectTable = useCallback(
    (data: TableNodeData) =>
      isDictionaryReady ? projectTableData(data, source) : projectTableDataPending(data),
    [isDictionaryReady, source],
  );
  return useMemo(
    () => ({ ready: isDictionaryReady, source, projectTable }),
    [isDictionaryReady, source, projectTable],
  );
}
