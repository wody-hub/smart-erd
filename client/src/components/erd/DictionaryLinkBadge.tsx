import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';

/** 배지로 알리는 사전 연결 상태 */
export type DictionaryLinkBadgeKind = 'retired' | 'inferred';

/** DictionaryLinkBadge props */
interface DictionaryLinkBadgeProps {
  /** 연결 상태 (폐기 동결값 / 읽기 시 자동 연결) */
  kind: DictionaryLinkBadgeKind;
}

/**
 * 사전 연결 상태 배지.
 *
 * - 폐기: 삭제된 용어의 동결값을 쓰는 중(결정 ③). 사전 불일치 상태라 에디터 경고 토큰을 쓴다.
 * - 자동 연결: 논리명으로 화면에서만 연결됨(결정 ⑤). 문서에 저장된 연결이 아니라 차분한 보조 토큰을 쓴다.
 * DESIGN.md "Badges: small uppercase chips", "Editor interior" 의미 팔레트를 따른다.
 *
 * @param props.kind 연결 상태
 * @returns 배지 JSX
 */
export default function DictionaryLinkBadge({ kind }: DictionaryLinkBadgeProps) {
  const { t } = useTranslation();
  const retired = kind === 'retired';
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-sm border px-1 text-2xs font-medium uppercase',
        retired ? 'border-erd-warning text-erd-warning' : 'border-border text-muted-foreground',
      )}
      title={t(retired ? 'erd.tableNode.title.retiredTerm' : 'erd.tableNode.title.inferredTerm')}
      aria-label={t(retired ? 'erd.tableNode.aria.retiredTerm' : 'erd.tableNode.aria.inferredTerm')}
    >
      {t(retired ? 'erd.tableNode.retiredBadge' : 'erd.tableNode.inferredBadge')}
    </span>
  );
}
