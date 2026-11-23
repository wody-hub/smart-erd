import { useMemo } from 'react';
import type { EdgeHandleNormalizationReason } from '@/collaboration/plugins/erd/erd-document-plugin';
import { useErdDocumentActions } from '@/collaboration/plugins/erd/use-erd-document-actions';
import type {
  DictionaryWriteApproved,
  FkRelationWrite,
} from '@/collaboration/plugins/erd/erd-dictionary-writer';
import { resolveDiagramDocumentStatus } from '@/collaboration/channel/diagram/diagram-session-action-utils';
import { useDiagramRejectedCommandToast } from '@/collaboration/channel/diagram/use-diagram-command-feedback';
import type { EdgeRoutingType, RelationType, Waypoint } from '@/types/erd';
import type { EdgeHandleSelectionValue } from '@/lib/edge-handles';

type AppliedStatus = 'applied' | 'rejected';

export interface DiagramErdEdgeActions {
  connectEdge: (
    sourceTableId: string,
    targetTableId: string,
    sourceHandle: string,
    targetHandle: string,
    relationType: RelationType,
  ) => AppliedStatus;
  /** FK 관계 생성 (작성기 `writeFkRelation` 승인값만). 만든 FK 컬럼 수를 돌려준다. */
  addFkRelation: (write: DictionaryWriteApproved<FkRelationWrite>) => number;
  deleteEdge: (edgeId: string, removeFkColumn?: boolean) => AppliedStatus;
  updateEdgeRoutingType: (edgeId: string, routingType: EdgeRoutingType) => AppliedStatus;
  updateEdgeHandleSelection: (edgeId: string, selection: EdgeHandleSelectionValue) => AppliedStatus;
  updateEdgeWaypoints: (edgeId: string, waypoints: Waypoint[]) => AppliedStatus;
  resetEdgeWaypoints: (edgeId: string) => AppliedStatus;
  normalizeEdgeHandles: (
    nodeIds?: string[],
    reason?: EdgeHandleNormalizationReason,
  ) => AppliedStatus;
}

export function useDiagramErdEdgeActions(): DiagramErdEdgeActions {
  const erdDocumentActions = useErdDocumentActions();
  const notifyRejected = useDiagramRejectedCommandToast();

  return useMemo(
    () => ({
      connectEdge: (
        sourceTableId: string,
        targetTableId: string,
        sourceHandle: string,
        targetHandle: string,
        relationType: RelationType,
      ) => {
        return resolveDiagramDocumentStatus(
          erdDocumentActions.connectEdge(
            sourceTableId,
            targetTableId,
            sourceHandle,
            targetHandle,
            relationType,
          ),
          notifyRejected,
        );
      },
      addFkRelation: (write: DictionaryWriteApproved<FkRelationWrite>) => {
        const result = erdDocumentActions.addFkRelation(write);
        resolveDiagramDocumentStatus(result, notifyRejected);
        return result === 'applied' ? write.parentKeys.length : 0;
      },
      deleteEdge: (edgeId: string, removeFkColumn = false) => {
        return resolveDiagramDocumentStatus(
          erdDocumentActions.deleteEdge(edgeId, removeFkColumn),
          notifyRejected,
        );
      },
      updateEdgeRoutingType: (edgeId: string, routingType: EdgeRoutingType) => {
        return resolveDiagramDocumentStatus(
          erdDocumentActions.updateEdgeRoutingType(edgeId, routingType),
          notifyRejected,
        );
      },
      updateEdgeHandleSelection: (edgeId: string, selection: EdgeHandleSelectionValue) => {
        return resolveDiagramDocumentStatus(
          erdDocumentActions.updateEdgeHandleSelection(edgeId, selection),
          notifyRejected,
        );
      },
      updateEdgeWaypoints: (edgeId: string, waypoints: Waypoint[]) => {
        return resolveDiagramDocumentStatus(
          erdDocumentActions.updateEdgeWaypoints(edgeId, waypoints),
          notifyRejected,
        );
      },
      resetEdgeWaypoints: (edgeId: string) => {
        return resolveDiagramDocumentStatus(
          erdDocumentActions.resetEdgeWaypoints(edgeId),
          notifyRejected,
        );
      },
      normalizeEdgeHandles: (nodeIds?: string[], reason?: EdgeHandleNormalizationReason) => {
        return resolveDiagramDocumentStatus(
          erdDocumentActions.normalizeEdgeHandles(nodeIds, reason),
          notifyRejected,
        );
      },
    }),
    [erdDocumentActions, notifyRejected],
  );
}
