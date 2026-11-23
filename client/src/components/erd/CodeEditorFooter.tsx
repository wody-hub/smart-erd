import { memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy, Play, RefreshCw, Save, WandSparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import ConfirmDialog from '@/components/ui/confirm-dialog';

/**
 * CodeEditorFooter 컴포넌트의 props.
 */
interface CodeEditorFooterProps {
  /** Apply 버튼 클릭 핸들러 */
  onApply: () => void;
  /** Apply 버튼 라벨 */
  applyButtonLabel?: string;
  /** Apply 버튼 활성화 여부 */
  canApply: boolean;
  /** Apply 확인 다이얼로그 실행 함수 */
  executeApply: () => void;
  /** Apply 확인 다이얼로그 열림 상태 */
  confirmOpen: boolean;
  /** Apply 확인 다이얼로그 열림 상태 세터 */
  setConfirmOpen: (open: boolean) => void;
  /** Apply 확인 다이얼로그 제목 (미지정 시 기본 번역 키 사용) */
  confirmTitle?: string;
  /** Apply 확인 다이얼로그 설명 (미지정 시 기본 번역 키 사용) */
  confirmDescription?: string;
  /** Refresh 버튼 클릭 핸들러 */
  onRefresh: () => void;
  /** Format 버튼 클릭 핸들러 */
  onFormat?: () => void;
  /** Format 버튼 활성화 여부 */
  canFormat?: boolean;
  /** Refresh 실행 함수 (확인 다이얼로그에서 사용) */
  executeRefresh: () => void;
  /** ERD에 노드가 있는지 여부 (Refresh 비활성화 판단) */
  hasNodes: boolean;
  /** Refresh 확인 다이얼로그 열림 상태 */
  refreshConfirmOpen: boolean;
  /** Refresh 확인 다이얼로그 열림 상태 세터 */
  setRefreshConfirmOpen: (open: boolean) => void;
  /** Refresh 확인 다이얼로그 제목 */
  refreshConfirmTitle?: string;
  /** Refresh 확인 다이얼로그 설명 */
  refreshConfirmDescription?: string;
  /** code 모드 최종 저장 버튼 클릭 핸들러 */
  onFinalize?: () => void;
  /** code 모드에서 저장 버튼을 주 액션으로 올릴지 여부 */
  prioritizeFinalizeAction?: boolean;
  /** code 모드 최종 저장 버튼 라벨 */
  finalizeButtonLabel?: string;
  /** code 모드 최종 저장 버튼 활성화 여부 */
  canFinalize?: boolean;
  /** code 모드 최종 저장 진행 여부 */
  finalizing?: boolean;
  /** 물리명 포함 복사 버튼 클릭 핸들러 */
  onCopyWithPhysicalNames?: () => void;
  /** 물리명 포함 복사 버튼 활성화 여부 */
  canCopyWithPhysicalNames?: boolean;
  /** 파싱 상태 표시 영역 (에디터별 커스텀 렌더링) */
  children: ReactNode;
}

/**
 * 코드 에디터 하단 공통 푸터.
 *
 * 파싱 상태 표시, Apply/Refresh 버튼, 확인 다이얼로그를
 * SQL DDL 에디터와 논리명 DSL 에디터에서 공유한다.
 * 파싱 상태 표시 영역은 children으로 에디터별 커스텀 렌더링을 주입받는다.
 *
 * @param props 컴포넌트 props
 * @returns 코드 에디터 하단 푸터 JSX
 */
const CodeEditorFooter = memo(function CodeEditorFooter({
  onApply,
  applyButtonLabel,
  canApply,
  executeApply,
  confirmOpen,
  setConfirmOpen,
  confirmTitle,
  confirmDescription,
  onRefresh,
  onFormat,
  canFormat = false,
  executeRefresh,
  hasNodes,
  refreshConfirmOpen,
  setRefreshConfirmOpen,
  refreshConfirmTitle,
  refreshConfirmDescription,
  onFinalize,
  prioritizeFinalizeAction = false,
  finalizeButtonLabel,
  canFinalize = false,
  finalizing = false,
  onCopyWithPhysicalNames,
  canCopyWithPhysicalNames = false,
  children,
}: CodeEditorFooterProps) {
  const { t } = useTranslation();
  const applyButton = (
    <Button
      className={onFinalize && prioritizeFinalizeAction ? 'gap-1.5' : 'flex-1 gap-1.5'}
      variant={onFinalize && prioritizeFinalizeAction ? 'outline' : 'default'}
      size="sm"
      onClick={onApply}
      disabled={!canApply}
    >
      <Play className="h-3.5 w-3.5" />
      {applyButtonLabel ?? t('erd.codeEditor.applyButton')}
    </Button>
  );
  const finalizeButton = onFinalize ? (
    <Button
      variant={prioritizeFinalizeAction ? 'default' : 'outline'}
      className={prioritizeFinalizeAction ? 'flex-1 gap-1.5' : 'gap-1.5'}
      size="sm"
      onClick={onFinalize}
      disabled={!canFinalize || finalizing}
    >
      <Save className="h-3.5 w-3.5" />
      {finalizing
        ? t('erd.codeEditor.finalizeSavingButton')
        : (finalizeButtonLabel ?? t('erd.codeEditor.finalizeSaveButton'))}
    </Button>
  ) : null;

  return (
    <>
      <div className="px-3 py-2 border-t border-border shrink-0 space-y-2">
        {/* 파싱 상태 (에디터별 커스텀) */}
        {children}

        {/* Apply + Refresh 버튼 */}
        <div className="flex gap-1.5">
          {prioritizeFinalizeAction ? finalizeButton : applyButton}
          {prioritizeFinalizeAction ? applyButton : finalizeButton}
          {onFormat && (
            <Button
              variant="outline"
              size="sm"
              onClick={onFormat}
              disabled={!canFormat}
              aria-label={t('erd.codeEditor.formatButton')}
            >
              <WandSparkles className="h-3.5 w-3.5" />
            </Button>
          )}
          {onCopyWithPhysicalNames && (
            <Button
              variant="outline"
              className="gap-1.5"
              size="sm"
              onClick={onCopyWithPhysicalNames}
              disabled={!canCopyWithPhysicalNames}
            >
              <Copy className="h-3.5 w-3.5" />
              {t('erd.codeEditor.copyWithPhysicalNamesButton')}
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={onRefresh}
            disabled={!hasNodes}
            aria-label={t('erd.codeEditor.refreshButton')}
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* 교체 확인 다이얼로그 */}
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={confirmTitle ?? t('erd.codeEditor.confirmTitle')}
        description={confirmDescription ?? t('erd.codeEditor.confirmDescription')}
        confirmLabel={t('erd.codeEditor.confirmApply')}
        onConfirm={executeApply}
      />

      {/* Refresh 확인 다이얼로그 */}
      <ConfirmDialog
        open={refreshConfirmOpen}
        onOpenChange={setRefreshConfirmOpen}
        title={refreshConfirmTitle ?? t('erd.codeEditor.refreshConfirmTitle')}
        description={refreshConfirmDescription ?? t('erd.codeEditor.refreshConfirmDescription')}
        onConfirm={executeRefresh}
      />
    </>
  );
});

export default CodeEditorFooter;
