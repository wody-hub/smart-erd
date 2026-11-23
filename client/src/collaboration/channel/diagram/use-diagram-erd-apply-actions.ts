import { useMemo } from 'react';
import type { Node } from '@xyflow/react';
import type { DdlParseResult } from '@/lib/ddl-parser';
import type { ApplyDiffResult } from '@/lib/erd-diff-apply';
import type { DiffPlan } from '@/lib/erd-diff-plan';
import { useErdDocumentActions } from '@/collaboration/plugins/erd/use-erd-document-actions';
import type { DictionaryWriteApproved } from '@/collaboration/plugins/erd/erd-dictionary-writer';
import { resolveDiagramDocumentStatus } from '@/collaboration/channel/diagram/diagram-session-action-utils';
import { useDiagramRejectedCommandToast } from '@/collaboration/channel/diagram/use-diagram-command-feedback';
import { commitErdLayoutNodes } from '@/lib/erd-layout-commit';
import type { TableNodeData } from '@/types/erd';

type AppliedStatus = 'applied' | 'rejected';

export interface DiagramErdApplyActions {
  applyLayout: (
    nodes: Node<TableNodeData>[],
    fromNodes: readonly Node<TableNodeData>[],
  ) => AppliedStatus;
  /** 전체 교체 (작성기 `planParsedSchemaWrite` 승인값만) */
  replaceFromDdl: (result: DictionaryWriteApproved<DdlParseResult>) => AppliedStatus;
  /** 증분 적용 (작성기 `buildApprovedDiffPlan`이 승인 결과에서 만든 계획만) */
  applyDiffPlan: (plan: DictionaryWriteApproved<DiffPlan>) => ApplyDiffResult | null;
  updateGroupTables: (groupId: string, toAdd: string[], toRemove: string[]) => AppliedStatus;
}

export function useDiagramErdApplyActions(): DiagramErdApplyActions {
  const erdDocumentActions = useErdDocumentActions();
  const notifyRejected = useDiagramRejectedCommandToast();

  return useMemo(
    () => ({
      applyLayout: (nodes: Node<TableNodeData>[], fromNodes: readonly Node<TableNodeData>[]) => {
        return commitErdLayoutNodes(nodes, fromNodes, erdDocumentActions, notifyRejected);
      },
      replaceFromDdl: (result: DictionaryWriteApproved<DdlParseResult>) => {
        return resolveDiagramDocumentStatus(
          erdDocumentActions.replaceFromDdl(result),
          notifyRejected,
        );
      },
      applyDiffPlan: (plan: DictionaryWriteApproved<DiffPlan>) => {
        const result = erdDocumentActions.applyDiffPlan(plan);
        return resolveDiagramDocumentStatus(result.status, notifyRejected) === 'applied'
          ? (result.value ?? null)
          : null;
      },
      updateGroupTables: (groupId: string, toAdd: string[], toRemove: string[]) => {
        return resolveDiagramDocumentStatus(
          erdDocumentActions.updateGroupTables(groupId, toAdd, toRemove),
          notifyRejected,
        );
      },
    }),
    [erdDocumentActions, notifyRejected],
  );
}
