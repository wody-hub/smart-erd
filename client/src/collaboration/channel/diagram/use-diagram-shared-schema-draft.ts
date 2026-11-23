import type { DiagramDocumentMutationSession } from './diagram-document-mutation-session';
import { useCallback, useEffect, useState } from 'react';
import useCanvasStore from '@/stores/erd/useCanvasStore';
import type { DiagramPreviewPositionRecord } from '@/lib/diagram-code-draft';
import {
  getSharedSchemaDraftMap,
  hasSharedSchemaDraftContent,
  readSharedSchemaDraftSnapshot,
  type SharedSchemaDraftSnapshot,
} from '@/lib/shared-schema-draft';
import { observeCodeModeSharedDraft } from '@/lib/code-mode-shared-draft';

interface UseDiagramSharedSchemaDraftResult {
  sharedSchemaDraft: SharedSchemaDraftSnapshot | null;
  writePreviewPositionOverrides: (nextPositions: DiagramPreviewPositionRecord) => void;
}

export function useDiagramSharedSchemaDraft(
  session: DiagramDocumentMutationSession | null,
): UseDiagramSharedSchemaDraftResult {
  const ydoc = useCanvasStore((state) => state.ydoc);
  const [sharedSchemaDraft, setSharedSchemaDraft] = useState<SharedSchemaDraftSnapshot | null>(
    null,
  );

  useEffect(() => {
    if (!ydoc) {
      setSharedSchemaDraft(null);
      return;
    }

    const draftMap = getSharedSchemaDraftMap(ydoc);
    const syncSharedSchemaDraft = () => {
      const nextSnapshot = readSharedSchemaDraftSnapshot(ydoc);
      setSharedSchemaDraft(hasSharedSchemaDraftContent(nextSnapshot) ? nextSnapshot : null);
    };

    syncSharedSchemaDraft();
    draftMap.observe(syncSharedSchemaDraft);
    // 구조는 원문에서 파생하므로 원문(Y.Text) 변경도 구독한다(I1).
    const unobserveText = observeCodeModeSharedDraft(ydoc, syncSharedSchemaDraft);
    return () => {
      draftMap.unobserve(syncSharedSchemaDraft);
      unobserveText();
    };
  }, [ydoc]);

  const writePreviewPositionOverrides = useCallback(
    (nextPositions: DiagramPreviewPositionRecord) => {
      session?.emitCommand({
        key: 'schema-draft:positions',
        payload: { positions: nextPositions },
      });
    },
    [session],
  );

  return {
    sharedSchemaDraft,
    writePreviewPositionOverrides,
  };
}
