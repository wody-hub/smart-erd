import { useState } from 'react';
import {
  KeyboardSensor,
  PointerSensor,
  type DragEndEvent,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { useDiagramErdCrudActions } from '@/collaboration/channel/diagram/use-diagram-erd-crud-actions';
import { useDiagramErdEdgeActions } from '@/collaboration/channel/diagram/use-diagram-erd-edge-actions';
import type { LogicalNameResolution } from '@/lib/logical-name-resolution';
import type { Domain } from '@/types/dictionary';
import type { Column, ProjectedTableData, TableNode as TableNodeType } from '@/types/erd';
import { getTableFieldLock } from '@/lib/dictionary-link-lock';
import {
  writeColumnPin,
  writeColumnUnlink,
  writeColumnUpdate,
  writeLogicalNameEdit,
  writeTableLogicalNameEdit,
  writeTableMeta,
  writeTablePin,
  writeTableRename,
  writeTableUnlink,
  type ColumnEditBasis,
  type DictionaryWriteApproved,
  type DictionaryWriteDecision,
  type TableEditBasis,
  type TableMetaWrite,
} from '@/collaboration/plugins/erd/erd-dictionary-writer';
import type { TermSelectResult } from './ColumnAutocomplete';
import { revertDomainTypeIfNeeded } from './erdDictionaryData';

/**
 * 저장 모델 작성기 판정을 문서 명령으로 보낸다. 거절이면 쓰지 않는다.
 *
 * @param decision 작성기 판정
 * @param dispatch 승인값을 보내는 문서 명령
 * @returns 명령 결과
 */
function dispatchDecision<T>(
  decision: DictionaryWriteDecision<T>,
  dispatch: (value: DictionaryWriteApproved<T>) => 'applied' | 'rejected',
): 'applied' | 'rejected' {
  return decision.status === 'write' ? dispatch(decision.value) : 'rejected';
}

interface QuickTermTarget {
  nodeId: string;
  colId: string;
  logicalName: string;
}

interface UseTableNodeInteractionsOptions {
  nodeId: string;
  label: string;
  logicalTableName?: string;
  /** 문서 저장 컬럼 (쓰기 기준값) */
  columns: Column[];
  /** 화면용 투영 테이블 (잠금 판정·연결 해제 시 보이는 값 고정에만 쓴다) */
  view: ProjectedTableData;
  /** 사전 스냅샷이 쓰기용으로 확인됐는지 (확인 전에는 연결 해제·고정을 막는다) */
  dictionaryVerified: boolean;
  resolveLogicalName: (logicalName: string) => LogicalNameResolution;
  findDomainById: (id: number) => Domain | undefined;
  canNavigateToCode: boolean;
  navigateToCode?: (request: {
    requestId: number;
    physicalName: string;
    logicalName: string | null;
  }) => void;
}

/**
 * TableNode의 편집 상호작용과 임시 UI 상태를 한 곳으로 묶는다.
 *
 * TableNode 본체는 렌더 조립에만 집중하고, CRUD/정규화/빠른용어/drag 순서 변경 같은
 * 행위 로직은 이 훅이 담당한다.
 *
 * 사전 연결 잠금(결정 ②·⑥): 사전이 소유한 필드를 직접 바꾸는 갱신은 거절하고,
 * "연결 해제"로 보이는 값을 사용자 값으로 고정한 뒤에만 편집할 수 있다.
 * 명시 연결(용어 선택)은 해제 표식을 지운다.
 */
export function useTableNodeInteractions({
  nodeId,
  label,
  logicalTableName,
  columns,
  view,
  dictionaryVerified,
  resolveLogicalName,
  findDomainById,
  canNavigateToCode,
  navigateToCode,
}: UseTableNodeInteractionsOptions) {
  const crudActions = useDiagramErdCrudActions();
  const edgeActions = useDiagramErdEdgeActions();

  const [quickTermTarget, setQuickTermTarget] = useState<QuickTermTarget | null>(null);
  const [domainPopoverColId, setDomainPopoverColId] = useState<string | null>(null);
  const [tableQuickTermLogicalName, setTableQuickTermLogicalName] = useState<string | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const tableLock = getTableFieldLock(view, dictionaryVerified);

  /** 테이블 메타 갱신 (저장 모델 작성기 판정 후 쓰기). @param updates 사용자 조작 의도 */
  const applyTableMetaUpdates = (updates: TableMetaWrite) =>
    dispatchDecision(writeTableMeta(view, updates, dictionaryVerified), (value) =>
      crudActions.updateTableMeta(nodeId, value),
    );

  /** 컬럼 갱신 (저장 모델 작성기 판정 후 쓰기). @param colId 컬럼 ID @param updates 사용자 조작 의도 */
  const applyColumnUpdates = (colId: string, updates: Partial<Column>) =>
    dispatchDecision(
      writeColumnUpdate(
        view.columns.find((column) => column.id === colId),
        updates,
        dictionaryVerified,
      ),
      (value) => crudActions.updateColumn(nodeId, colId, value),
    );

  /** 컬럼 용어 연결 해제 (보이는 값 고정 + 해제 표식, 사용자 쓰기 1회). @param colId 컬럼 ID */
  const handleUnlinkColumn = (colId: string) =>
    dispatchDecision(
      writeColumnUnlink(
        view.columns.find((column) => column.id === colId),
        findDomainById,
        dictionaryVerified,
      ),
      (value) => crudActions.updateColumn(nodeId, colId, value),
    );

  /** 컬럼 연결 고정 (읽기 시 자동 연결을 문서에 기록, 사용자 쓰기 1회). @param colId 컬럼 ID */
  const handlePinColumn = (colId: string) =>
    dispatchDecision(
      writeColumnPin(
        view.columns.find((column) => column.id === colId),
        dictionaryVerified,
      ),
      (value) => crudActions.updateColumn(nodeId, colId, value),
    );

  /** 테이블 연결 고정 (읽기 시 자동 연결을 문서에 기록, 사용자 쓰기 1회) */
  const handlePinTable = () =>
    dispatchDecision(writeTablePin(view, dictionaryVerified), (value) =>
      crudActions.updateTableMeta(nodeId, value),
    );

  /** 테이블 용어 연결 해제 (보이는 값 고정 + 해제 표식, 사용자 쓰기 1회) */
  const handleUnlinkTable = () =>
    dispatchDecision(writeTableUnlink(view, dictionaryVerified), (value) =>
      crudActions.updateTableMeta(nodeId, value),
    );

  const handleAddColumn = () => {
    crudActions.addColumn(nodeId);
  };

  const handleDeleteColumn = (colId: string) => {
    crudActions.deleteColumn(nodeId, colId);
  };

  const handleRename = (value: string) => {
    const decision = writeTableRename(view, value, dictionaryVerified);
    if (decision.status === 'reject') {
      return;
    }
    return crudActions.renameTable(nodeId, decision.value);
  };

  /**
   * 테이블 논리명 일반 입력. 용어 ID는 쓰지 않는다(결정 ⑤ — 연결은 읽을 때 해석, 명시 선택·고정만 기록).
   * 단어 조합 물리명 자동 채움은 유지하고, 해제 표식은 건드리지 않는다.
   * @param newValue 입력 값
   */
  const handleTableLogicalNameChange = (newValue: string, editBasis?: TableEditBasis) => {
    const trimmed = newValue.trim();
    const resolution = resolveLogicalName(newValue);
    // 편집 세션 중에는 시작 시점 잠금 기준으로 판정한다(R2: 확정 전 중간값의 자동 연결로 막지 않음).
    return dispatchDecision(
      writeTableLogicalNameEdit(
        editBasis,
        view,
        {
          logicalTableName: trimmed || undefined,
          label: resolution.isWordCompleteMatch ? resolution.physicalName : label,
          tableTermId: undefined,
        },
        dictionaryVerified,
      ),
      (value) => crudActions.updateTableMeta(nodeId, value),
    );
  };

  const handleTableSelectTerm = (result: TermSelectResult) => {
    return applyTableMetaUpdates({
      logicalTableName: result.logicalName,
      label: result.name,
      tableTermId: result.termId,
    });
  };

  const handleTableSelectDerived = (resolution: LogicalNameResolution) => {
    return applyTableMetaUpdates({
      logicalTableName: resolution.query,
      label: resolution.physicalName,
      tableTermId: resolution.isRegisteredTerm ? resolution.termId : undefined,
    });
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) {
      return;
    }

    const fromIndex = columns.findIndex((column) => column.id === active.id);
    const toIndex = columns.findIndex((column) => column.id === over.id);
    if (fromIndex !== -1 && toIndex !== -1) {
      crudActions.moveColumn(nodeId, fromIndex, toIndex);
    }
  };

  /**
   * 컬럼 논리명 일반 입력. 용어 ID는 쓰지 않는다(결정 ⑤ — 연결은 읽을 때 해석, 명시 선택·고정만 기록).
   * 단어 조합 물리명 자동 채움은 유지하고, 해제 표식은 건드리지 않는다.
   * @param colId     컬럼 ID
   * @param newValue  입력 값
   * @param editBasis 편집 세션 시작 시점의 잠금 기준 (R2)
   */
  const handleLogicalNameChange = (
    colId: string,
    newValue: string,
    editBasis?: ColumnEditBasis,
  ) => {
    const column = columns.find((item) => item.id === colId);
    const resolution = resolveLogicalName(newValue);
    const updates: Partial<Column> = { logicalName: newValue || undefined };
    if (resolution.isWordCompleteMatch) {
      updates.name = resolution.physicalName;
    }
    // 확인되지 않은 사전에서는 저장 참조(termId·domainId)와 그 타입을 건드리지 않는다(I3). 논리명·물리명만 쓴다.
    if (dictionaryVerified) {
      updates.termId = undefined;
      updates.domainId = undefined;
      const revertedType = revertDomainTypeIfNeeded(column, findDomainById);
      if (revertedType) {
        updates.type = revertedType;
      }
    }
    return dispatchDecision(
      writeLogicalNameEdit(
        editBasis,
        view.columns.find((item) => item.id === colId),
        updates,
        dictionaryVerified,
      ),
      (value) => crudActions.updateColumn(nodeId, colId, value),
    );
  };

  const handleSelectTerm = (colId: string, result: TermSelectResult) => {
    const column = columns.find((item) => item.id === colId);
    const updates: Partial<Column> = {
      logicalName: result.logicalName,
      name: result.name,
      termId: result.termId,
      domainId: result.domainId,
    };
    if (result.type) {
      updates.type = result.type;
    } else {
      updates.type = revertDomainTypeIfNeeded(column, findDomainById) ?? updates.type;
    }
    return applyColumnUpdates(colId, updates);
  };

  const handleDomainChange = (colId: string, domainId: number | null, physicalType?: string) => {
    const updates: Partial<Column> = { domainId: domainId ?? undefined };
    if (domainId) {
      const resolvedType = physicalType ?? findDomainById(domainId)?.physicalType;
      if (resolvedType) {
        updates.type = resolvedType;
      }
    }
    return applyColumnUpdates(colId, updates);
  };

  const handleDerivedSelect = (colId: string, resolution: LogicalNameResolution) => {
    const column = columns.find((item) => item.id === colId);
    const updates: Partial<Column> = {
      logicalName: resolution.query || undefined,
      name: resolution.physicalName,
      termId: resolution.isRegisteredTerm ? resolution.termId : undefined,
      domainId: resolution.isRegisteredTerm ? (resolution.domainId ?? undefined) : undefined,
    };
    if (resolution.isRegisteredTerm && resolution.physicalType) {
      updates.type = resolution.physicalType;
    } else {
      updates.type = revertDomainTypeIfNeeded(column, findDomainById) ?? updates.type;
    }
    return applyColumnUpdates(colId, updates);
  };

  const handleQuickTermApply = (updates: Partial<Column>) => {
    if (!quickTermTarget) {
      return;
    }
    if (applyColumnUpdates(quickTermTarget.colId, updates) === 'applied') {
      setQuickTermTarget(null);
    }
  };

  const handleTableQuickTermApply = (updates: Partial<Column>) => {
    const status = applyTableMetaUpdates({
      logicalTableName: updates.logicalName || undefined,
      label: updates.name || label,
      tableTermId: updates.termId,
    });
    if (status === 'applied') setTableQuickTermLogicalName(null);
  };

  const handleNavigateToCode = () => {
    if (!canNavigateToCode || !navigateToCode) {
      return;
    }
    navigateToCode({
      requestId: Date.now(),
      physicalName: label,
      logicalName: logicalTableName?.trim() || null,
    });
  };

  const handleHeaderColorChange = (color: TableNodeType['data']['headerColor']) => {
    return applyTableMetaUpdates({ headerColor: color });
  };

  const handleHeaderHandleLayoutChange = (layout: TableNodeType['data']['handleLayout']) => {
    if (applyTableMetaUpdates({ handleLayout: layout }) !== 'applied') return;
    requestAnimationFrame(() => {
      edgeActions.normalizeEdgeHandles([nodeId], 'table-meta');
    });
  };

  return {
    sensors,
    quickTermTarget,
    domainPopoverColId,
    tableQuickTermLogicalName,
    setDomainPopoverColId,
    setTableQuickTermLogicalName,
    setQuickTermTarget,
    applyColumnUpdates,
    handleAddColumn,
    handleDeleteColumn,
    handleRename,
    handleTableLogicalNameChange,
    handleTableSelectTerm,
    handleTableSelectDerived,
    handleDragEnd,
    handleLogicalNameChange,
    handleSelectTerm,
    handleDomainChange,
    handleDerivedSelect,
    handleQuickTermApply,
    handleTableQuickTermApply,
    handleNavigateToCode,
    handleHeaderColorChange,
    handleHeaderHandleLayoutChange,
    handleUnlinkColumn,
    handleUnlinkTable,
    handlePinColumn,
    handlePinTable,
    tableLock,
  };
}
