import { useCallback, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { TFunction } from 'i18next';
import { toast } from 'sonner';
import {
  downloadDiagramColumnDefinition,
  downloadDiagramIndexDefinition,
  downloadDiagramTableDefinition,
} from '@/api/diagramApi';
import { runDiagramDefinitionExport } from '@/lib/diagram-definition-export';
import type { DiagramDefinitionExportRequest } from '@/types/diagram';

type UseDiagramPageControlsParams = {
  diagramId: string | undefined;
  projectId: string | undefined;
  t: TFunction;
  teamId: string | undefined;
  /** 사전 스냅샷을 다시 받고 최신 버전을 돌려준다 (409 재시도용; 없으면 null) */
  refreshDictionaryVersion?: () => Promise<number | null>;
};

type UseDiagramPageControlsResult = {
  columnDefinitionExporting: boolean;
  handleExportColumnDefinition: (request: DiagramDefinitionExportRequest) => Promise<void>;
  handleExportIndexDefinition: (request: DiagramDefinitionExportRequest) => Promise<void>;
  handleExportTableDefinition: (request: DiagramDefinitionExportRequest) => Promise<void>;
  handleToggleCodeEditor: () => void;
  handleToggleValidation: () => void;
  indexDefinitionExporting: boolean;
  leftPanel: 'sidebar' | 'code';
  setLeftPanel: Dispatch<SetStateAction<'sidebar' | 'code'>>;
  setValidationOpen: Dispatch<SetStateAction<boolean>>;
  tableDefinitionExporting: boolean;
  validationOpen: boolean;
};

export function useDiagramPageControls({
  diagramId,
  projectId,
  t,
  teamId,
  refreshDictionaryVersion = async () => null,
}: UseDiagramPageControlsParams): UseDiagramPageControlsResult {
  const [validationOpen, setValidationOpen] = useState(false);
  const [leftPanel, setLeftPanel] = useState<'sidebar' | 'code'>('sidebar');
  const [tableDefinitionExporting, setTableDefinitionExporting] = useState(false);
  const [columnDefinitionExporting, setColumnDefinitionExporting] = useState(false);
  const [indexDefinitionExporting, setIndexDefinitionExporting] = useState(false);

  const handleToggleValidation = useCallback(() => {
    setValidationOpen((prev) => !prev);
  }, []);

  const handleToggleCodeEditor = useCallback(() => {
    setLeftPanel((prev) => (prev === 'code' ? 'sidebar' : 'code'));
  }, []);

  const handleExportTableDefinition = useCallback(
    async (request: DiagramDefinitionExportRequest) => {
      if (!teamId || !projectId || !diagramId) {
        return;
      }
      if (tableDefinitionExporting || columnDefinitionExporting || indexDefinitionExporting) {
        return;
      }

      setTableDefinitionExporting(true);
      try {
        const outcome = await runDiagramDefinitionExport(
          request,
          (next) => downloadDiagramTableDefinition(teamId, projectId, diagramId, next),
          refreshDictionaryVersion,
        );
        if (outcome === 'downloaded') toast.success(t('erd.tableDefinitionExport.downloaded'));
        else if (outcome === 'not-ready')
          toast.info(t('erd.tableDefinitionExport.dictionaryNotReady'));
        else toast.error(t('erd.tableDefinitionExport.dictionaryChanged'));
      } catch {
        toast.error(t('erd.tableDefinitionExport.failed'));
      } finally {
        setTableDefinitionExporting(false);
      }
    },
    [
      refreshDictionaryVersion,
      columnDefinitionExporting,
      diagramId,
      indexDefinitionExporting,
      projectId,
      t,
      tableDefinitionExporting,
      teamId,
    ],
  );

  const handleExportColumnDefinition = useCallback(
    async (request: DiagramDefinitionExportRequest) => {
      if (!teamId || !projectId || !diagramId) {
        return;
      }
      if (columnDefinitionExporting || tableDefinitionExporting || indexDefinitionExporting) {
        return;
      }

      setColumnDefinitionExporting(true);
      try {
        const outcome = await runDiagramDefinitionExport(
          request,
          (next) => downloadDiagramColumnDefinition(teamId, projectId, diagramId, next),
          refreshDictionaryVersion,
        );
        if (outcome === 'downloaded') toast.success(t('erd.columnDefinitionExport.downloaded'));
        else if (outcome === 'not-ready')
          toast.info(t('erd.columnDefinitionExport.dictionaryNotReady'));
        else toast.error(t('erd.columnDefinitionExport.dictionaryChanged'));
      } catch {
        toast.error(t('erd.columnDefinitionExport.failed'));
      } finally {
        setColumnDefinitionExporting(false);
      }
    },
    [
      refreshDictionaryVersion,
      columnDefinitionExporting,
      diagramId,
      indexDefinitionExporting,
      projectId,
      t,
      tableDefinitionExporting,
      teamId,
    ],
  );

  const handleExportIndexDefinition = useCallback(
    async (request: DiagramDefinitionExportRequest) => {
      if (!teamId || !projectId || !diagramId) {
        return;
      }
      if (indexDefinitionExporting || tableDefinitionExporting || columnDefinitionExporting) {
        return;
      }

      setIndexDefinitionExporting(true);
      try {
        const outcome = await runDiagramDefinitionExport(
          request,
          (next) => downloadDiagramIndexDefinition(teamId, projectId, diagramId, next),
          refreshDictionaryVersion,
        );
        if (outcome === 'downloaded') toast.success(t('erd.indexDefinitionExport.downloaded'));
        else if (outcome === 'not-ready')
          toast.info(t('erd.indexDefinitionExport.dictionaryNotReady'));
        else toast.error(t('erd.indexDefinitionExport.dictionaryChanged'));
      } catch {
        toast.error(t('erd.indexDefinitionExport.failed'));
      } finally {
        setIndexDefinitionExporting(false);
      }
    },
    [
      refreshDictionaryVersion,
      columnDefinitionExporting,
      diagramId,
      indexDefinitionExporting,
      projectId,
      t,
      tableDefinitionExporting,
      teamId,
    ],
  );

  return {
    columnDefinitionExporting,
    handleExportColumnDefinition,
    handleExportIndexDefinition,
    handleExportTableDefinition,
    handleToggleCodeEditor,
    handleToggleValidation,
    indexDefinitionExporting,
    leftPanel,
    setLeftPanel,
    setValidationOpen,
    tableDefinitionExporting,
    validationOpen,
  };
}
