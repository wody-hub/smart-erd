import { useDocumentMutationSession } from '@/collaboration/core/session/document-mutation-session';
import type { DiagramDocumentMutationSession } from '@/collaboration/channel/diagram/diagram-document-mutation-session';
import { useEffect, useRef } from 'react';
import type { PreviewSyncStatus } from '@/collaboration/core/collaboration-preview-sync-status';
import { useDiagramDictionaryReconciliationActions } from '@/collaboration/channel/diagram/use-diagram-dictionary-reconciliation-actions';
import { useDiagramErdNodesSnapshot } from '@/collaboration/channel/diagram/use-diagram-erd-read-snapshot';
import { useErdDictionary } from '@/components/erd/ErdDictionaryContext';
import { buildDiagramDictionaryReconciliationPlan } from '@/lib/diagram-dictionary-reconciliation';
import { probeBegin, probeEnd, probeMark } from '@/lib/erd-performance-probe';

interface UseDiagramDictionaryReconciliationParams {
  diagramId: string;
  canEdit: boolean;
  isPreviewMode: boolean;
  previewSyncStatus: PreviewSyncStatus;
}

/**
 * ERD 진입 시 현재 사전 기준으로 테이블/컬럼 메타데이터를 1회 재조정한다.
 *
 * 용어/도메인 수정 이후 다이어그램에 다시 진입하면 최신 사전 상태를 반영한다.
 * 용어·도메인·단어 조회가 모두 성공한 완전한 사전(`isDictionaryComplete`)일 때만 실행한다.
 * 조회 실패·재조회 실패·일시 중단·잘린 목록·여러 페이지에 걸친 목록을 "사전에서 삭제됨"으로 해석해
 * 연결을 지우지 않기 위해서다.
 * 이 조정은 로컬 시스템 트랜잭션으로 적용되어 undo 히스토리에는 남지 않는다.
 * 다만 WS 소켓이 열려 있으면 다른 협업자에게는 일반 Y.Doc 업데이트로 전파된다.
 *
 * @param params.diagramId 다이어그램 ID
 * @returns 없음
 */
export function useDiagramDictionaryReconciliation({
  diagramId,
  canEdit,
  isPreviewMode,
  previewSyncStatus,
}: UseDiagramDictionaryReconciliationParams): void {
  const {
    setId,
    isDictionaryComplete,
    dictionaryRevision,
    findTermById,
    findDomainById,
    findRetiredTermById,
    resolveLogicalName,
  } = useErdDictionary();
  const diagramErdNodesSnapshot = useDiagramErdNodesSnapshot();
  const dictionaryReconciliationActions = useDiagramDictionaryReconciliationActions();
  const session = useDocumentMutationSession() as DiagramDocumentMutationSession | null;
  const commandReady = session?.ready ?? false;
  const appliedRevisionRef = useRef<string | null>(null);

  useEffect(() => {
    if (
      !canEdit ||
      !session?.ready ||
      !setId ||
      !isDictionaryComplete ||
      isPreviewMode ||
      previewSyncStatus === 'syncing' ||
      diagramErdNodesSnapshot.currentNodes.length === 0
    ) {
      return;
    }

    const revisionKey = `${diagramId}:${dictionaryRevision}`;
    const planStartedAt = probeBegin('dictionary-plan', {
      nodeCount: diagramErdNodesSnapshot.currentNodes.length,
    });
    const plan = buildDiagramDictionaryReconciliationPlan(diagramErdNodesSnapshot.currentNodes, {
      findTermById,
      findDomainById,
      isRetiredTerm: (id) => findRetiredTermById(id) !== undefined,
      resolveLogicalName,
    });
    probeEnd('dictionary-plan', planStartedAt, {
      tableUpdates: plan.tableMetaUpdates.length,
      columnUpdates: plan.columnUpdates.length,
    });

    if (plan.tableMetaUpdates.length === 0 && plan.columnUpdates.length === 0) {
      probeMark('dictionary-noop');
      appliedRevisionRef.current = revisionKey;
      return;
    }

    if (appliedRevisionRef.current === revisionKey) {
      return;
    }

    const applyStartedAt = probeBegin('dictionary-apply', {
      tableUpdates: plan.tableMetaUpdates.length,
      columnUpdates: plan.columnUpdates.length,
    });
    const result = dictionaryReconciliationActions.reconcile(plan, {
      origin: {
        source: 'system',
      },
    });
    probeEnd('dictionary-apply', applyStartedAt, { applied: result === 'applied' });
    if (result === 'applied') {
      appliedRevisionRef.current = revisionKey;
    }
  }, [
    canEdit,
    commandReady,
    session,
    dictionaryReconciliationActions,
    dictionaryRevision,
    diagramErdNodesSnapshot.currentNodes,
    diagramId,
    findDomainById,
    findRetiredTermById,
    findTermById,
    isPreviewMode,
    isDictionaryComplete,
    previewSyncStatus,
    resolveLogicalName,
    setId,
  ]);
}
