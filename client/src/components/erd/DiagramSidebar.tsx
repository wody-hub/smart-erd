import { memo, useMemo, useState } from 'react';
import { useReactFlow } from '@xyflow/react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';
import DiagramSidebarView from '@/components/erd/DiagramSidebarView';
import GroupTableSelectDialog from '@/components/erd/GroupTableSelectDialog';
import { useDiagramErdCrudActions } from '@/collaboration/channel/diagram/use-diagram-erd-crud-actions';
import useCanvasStore from '@/stores/erd/useCanvasStore';
import { writeTableRename } from '@/collaboration/plugins/erd/erd-dictionary-writer';
import { useDictionaryProjection } from '@/components/erd/useDictionaryProjection';

/** 사이드바 엔트리 문자열 분리자 */
const SIDEBAR_ENTRY_SEPARATOR = '\u001f';

/** DiagramSidebar props. */
interface DiagramSidebarProps {
  /** 편집 가능 여부 */
  canEdit?: boolean;
  /** 현재 활성 그룹 ID */
  activeGroupId?: string | null;
  /** 그룹 뷰 진입 핸들러 */
  onViewGroup?: (groupId: string) => void;
  /** 전체 보기 복귀 핸들러 */
  onBackToAll?: () => void;
}

/**
 * ERD 전용 사이드바 컨테이너.
 *
 * 캔버스 스토어와 React Flow 접근은 이 계층에만 두고,
 * DiagramSidebarView는 순수 뷰로 유지한다.
 */
function DiagramSidebar({
  canEdit = true,
  activeGroupId = null,
  onViewGroup,
  onBackToAll,
}: DiagramSidebarProps) {
  const { t } = useTranslation();
  const { verified: dictionaryVerified, projectTable } = useDictionaryProjection();
  /** 사이드바 표시용 테이블 메타 (저장값의 연결 참조·해제 표식 포함, 컬럼 제외) */
  const tableEntries = useCanvasStore(
    useShallow((state) =>
      state.nodes.map((node) =>
        [
          node.id,
          node.data.label,
          node.data.logicalTableName ?? '',
          node.data.tableTermId ?? '',
          node.data.tableTermUnlinked ? '1' : '',
        ].join(SIDEBAR_ENTRY_SEPARATOR),
      ),
    ),
  );
  /** 테이블 ID → 화면용 투영 (물리명·논리명·잠금) */
  const projectedTables = useMemo(() => {
    const map = new Map<string, ReturnType<typeof projectTable>>();
    for (const entry of tableEntries) {
      const [id, label, logicalTableName, tableTermId, unlinked] =
        entry.split(SIDEBAR_ENTRY_SEPARATOR);
      map.set(
        id,
        projectTable({
          label,
          logicalTableName: logicalTableName || undefined,
          tableTermId: tableTermId ? Number(tableTermId) : undefined,
          tableTermUnlinked: unlinked === '1' || undefined,
          columns: [],
        }),
      );
    }
    return map;
  }, [projectTable, tableEntries]);
  const groups = useCanvasStore((s) => s.groups);
  const reactFlowInstance = useReactFlow();
  const crudActions = useDiagramErdCrudActions();
  const [tableSelectGroupId, setTableSelectGroupId] = useState<string | null>(null);

  const activeGroup = activeGroupId
    ? (groups.find((group) => group.id === activeGroupId) ?? null)
    : null;

  const tableMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const [id, view] of projectedTables) {
      map.set(id, view.label);
    }
    return map;
  }, [projectedTables]);

  const visibleTableEntries = useMemo(() => {
    const entries = [...projectedTables].map(([id, view]) => {
      const logical = view.logicalTableName?.trim();
      return {
        id,
        label: view.label,
        displayLabel: logical ? `${logical} (${view.label})` : view.label,
      };
    });

    if (!activeGroup) {
      return entries;
    }

    const activeTableIds = new Set(activeGroup.tableIds);
    return entries.filter((entry) => activeTableIds.has(entry.id));
  }, [activeGroup, projectedTables]);

  const tableSelectGroup = tableSelectGroupId
    ? (groups.find((group) => group.id === tableSelectGroupId) ?? null)
    : null;

  const handleFocusNode = (nodeId: string) => {
    const node = reactFlowInstance.getNode(nodeId);
    if (!node) return;

    reactFlowInstance.setCenter(node.position.x + 100, node.position.y + 50, {
      zoom: 1.2,
      duration: 300,
    });
  };

  const handleRenameTable = (tableId: string, newName: string) => {
    // 캔버스와 같은 작성기 판정: 사전 용어 연결 테이블은 이름을 직접 바꾸지 않는다(연결 해제 후 편집).
    const decision = writeTableRename(projectedTables.get(tableId), newName, dictionaryVerified);
    if (decision.status === 'reject') {
      if (decision.reason === 'missing-target') return;
      toast.info(t('erd.tableNode.title.linkedField'));
      return 'rejected' as const;
    }
    return crudActions.renameTable(tableId, decision.value);
  };

  const handleAddTable = () => {
    crudActions.addTable();
  };

  const handleDeleteTable = (tableId: string) => {
    crudActions.deleteTable(tableId);
  };

  const handleAddGroup = () => {
    crudActions.addGroup();
  };

  const handleRenameGroup = (groupId: string, newName: string) => {
    const trimmed = newName.trim();
    if (!trimmed) {
      return;
    }
    return crudActions.renameGroup(groupId, trimmed);
  };

  const handleDeleteGroup = (groupId: string) => {
    crudActions.deleteGroup(groupId);
  };

  const handleRemoveTableFromGroup = (groupId: string, tableId: string) => {
    crudActions.updateGroupTables(groupId, [], [tableId]);
  };

  return (
    <>
      <DiagramSidebarView
        canEdit={canEdit}
        activeGroupId={activeGroupId}
        tableEntries={visibleTableEntries}
        groups={groups}
        tableMap={tableMap}
        onAddTable={handleAddTable}
        onAddGroup={handleAddGroup}
        onFocusTable={handleFocusNode}
        onRenameTable={handleRenameTable}
        onDeleteTable={handleDeleteTable}
        onViewGroup={onViewGroup}
        onBackToAll={onBackToAll}
        onRenameGroup={handleRenameGroup}
        onDeleteGroup={(groupId) => {
          if (activeGroupId === groupId) {
            onBackToAll?.();
          }
          handleDeleteGroup(groupId);
        }}
        onRemoveTableFromGroup={handleRemoveTableFromGroup}
        onOpenGroupTableSelect={(groupId) => setTableSelectGroupId(groupId)}
      />

      <GroupTableSelectDialog
        open={!!tableSelectGroupId}
        onOpenChange={(open) => {
          if (!open) {
            setTableSelectGroupId(null);
          }
        }}
        groupId={tableSelectGroupId ?? ''}
        groupName={tableSelectGroup?.label ?? ''}
        existingTableIds={tableSelectGroup?.tableIds ?? []}
      />
    </>
  );
}

export default memo(DiagramSidebar);
