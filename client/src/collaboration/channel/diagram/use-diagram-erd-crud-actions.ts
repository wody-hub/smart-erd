import { useMemo } from 'react';
import type { DdlParseResult } from '@/lib/ddl-parser';
import { useErdDocumentActions } from '@/collaboration/plugins/erd/use-erd-document-actions';
import type { DictionaryWriteApproved } from '@/collaboration/plugins/erd/erd-dictionary-writer';
import type { Column, ProjectedBrand, TableHeaderColor, TableNodeData } from '@/types/erd';
import { resolveDiagramDocumentStatus } from '@/collaboration/channel/diagram/diagram-session-action-utils';
import { useDiagramRejectedCommandToast } from '@/collaboration/channel/diagram/use-diagram-command-feedback';

/** 테이블 메타 저장 갱신 (투영 브랜드 키를 포함해 화면용 투영값 전달을 컴파일 단계에서 막는다) */
type TableMetaUpdates = Partial<
  Pick<
    TableNodeData,
    | 'label'
    | 'logicalTableName'
    | 'tableTermId'
    | 'tableTermUnlinked'
    | 'headerColor'
    | 'handleLayout'
    | ProjectedBrand
  >
>;

type AppliedStatus = 'applied' | 'rejected';

export interface DiagramErdCrudActions {
  addTable: (name?: string) => AppliedStatus;
  deleteTable: (tableId: string) => AppliedStatus;
  moveTable: (tableId: string, positionX: number, positionY: number) => AppliedStatus;
  /** 테이블 물리명 변경 (작성기 `writeTableRename` 승인값만) */
  renameTable: (tableId: string, label: DictionaryWriteApproved<string>) => AppliedStatus;
  /** 테이블 메타 갱신 (작성기 `writeTableMeta`·`writeTablePin`·`writeTableUnlink` 승인값만) */
  updateTableMeta: (
    tableId: string,
    updates: DictionaryWriteApproved<TableMetaUpdates>,
  ) => AppliedStatus;
  addColumn: (tableId: string) => AppliedStatus;
  deleteColumn: (tableId: string, colId: string) => AppliedStatus;
  moveColumn: (tableId: string, fromIndex: number, toIndex: number) => AppliedStatus;
  /** 컬럼 갱신 (작성기 `writeColumnUpdate`·`writeColumnPin`·`writeColumnUnlink` 승인값만) */
  updateColumn: (
    tableId: string,
    colId: string,
    updates: DictionaryWriteApproved<Partial<Column>>,
  ) => AppliedStatus;
  addGroup: (label?: string) => AppliedStatus;
  deleteGroup: (groupId: string) => AppliedStatus;
  renameGroup: (groupId: string, label: string) => AppliedStatus;
  updateGroupColor: (groupId: string, color: TableHeaderColor | 'default') => AppliedStatus;
  updateGroupTables: (groupId: string, toAdd: string[], toRemove: string[]) => AppliedStatus;
  /** DDL 가져오기 (작성기 `planParsedSchemaWrite` 승인값만) */
  importDdl: (result: DictionaryWriteApproved<DdlParseResult>) => AppliedStatus;
}

export function useDiagramErdCrudActions(): DiagramErdCrudActions {
  const erdDocumentActions = useErdDocumentActions();
  const notifyRejected = useDiagramRejectedCommandToast();

  return useMemo(
    () => ({
      addTable: (name?: string) => {
        return resolveDiagramDocumentStatus(erdDocumentActions.addTable(name), notifyRejected);
      },
      deleteTable: (tableId: string) => {
        return resolveDiagramDocumentStatus(
          erdDocumentActions.deleteTable(tableId),
          notifyRejected,
        );
      },
      moveTable: (tableId: string, positionX: number, positionY: number) => {
        return resolveDiagramDocumentStatus(
          erdDocumentActions.moveTable(tableId, positionX, positionY),
          notifyRejected,
        );
      },
      renameTable: (tableId: string, label: DictionaryWriteApproved<string>) => {
        return resolveDiagramDocumentStatus(
          erdDocumentActions.renameTable(tableId, label),
          notifyRejected,
        );
      },
      updateTableMeta: (tableId: string, updates: DictionaryWriteApproved<TableMetaUpdates>) => {
        return resolveDiagramDocumentStatus(
          erdDocumentActions.updateTableMeta(tableId, updates),
          notifyRejected,
        );
      },
      addColumn: (tableId: string) => {
        return resolveDiagramDocumentStatus(erdDocumentActions.addColumn(tableId), notifyRejected);
      },
      deleteColumn: (tableId: string, colId: string) => {
        return resolveDiagramDocumentStatus(
          erdDocumentActions.deleteColumn(tableId, colId),
          notifyRejected,
        );
      },
      moveColumn: (tableId: string, fromIndex: number, toIndex: number) => {
        return resolveDiagramDocumentStatus(
          erdDocumentActions.moveColumn(tableId, fromIndex, toIndex),
          notifyRejected,
        );
      },
      updateColumn: (
        tableId: string,
        colId: string,
        updates: DictionaryWriteApproved<Partial<Column>>,
      ) => {
        return resolveDiagramDocumentStatus(
          erdDocumentActions.updateColumn(tableId, colId, updates),
          notifyRejected,
        );
      },
      addGroup: (label?: string) => {
        return resolveDiagramDocumentStatus(erdDocumentActions.addGroup(label), notifyRejected);
      },
      deleteGroup: (groupId: string) => {
        return resolveDiagramDocumentStatus(
          erdDocumentActions.deleteGroup(groupId),
          notifyRejected,
        );
      },
      renameGroup: (groupId: string, label: string) => {
        return resolveDiagramDocumentStatus(
          erdDocumentActions.renameGroup(groupId, label),
          notifyRejected,
        );
      },
      updateGroupColor: (groupId: string, color: TableHeaderColor | 'default') => {
        return resolveDiagramDocumentStatus(
          erdDocumentActions.updateGroupColor(groupId, color),
          notifyRejected,
        );
      },
      updateGroupTables: (groupId: string, toAdd: string[], toRemove: string[]) => {
        return resolveDiagramDocumentStatus(
          erdDocumentActions.updateGroupTables(groupId, toAdd, toRemove),
          notifyRejected,
        );
      },
      importDdl: (result: DictionaryWriteApproved<DdlParseResult>) => {
        return resolveDiagramDocumentStatus(erdDocumentActions.importDdl(result), notifyRejected);
      },
    }),
    [erdDocumentActions, notifyRejected],
  );
}
