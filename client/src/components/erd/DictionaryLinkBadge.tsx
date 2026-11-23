import { useTranslation } from 'react-i18next';

/**
 * 폐기(삭제)된 사전 용어의 동결값을 쓰고 있음을 알리는 작은 배지 (결정 ③).
 *
 * 사전 불일치 상태이므로 에디터 의미 팔레트의 경고 토큰을 쓴다(DESIGN.md "Editor interior").
 *
 * @returns 배지 JSX
 */
export default function RetiredTermBadge() {
  const { t } = useTranslation();
  return (
    <span
      className="inline-flex shrink-0 items-center rounded-sm border border-erd-warning px-1 text-2xs font-medium uppercase text-erd-warning"
      title={t('erd.tableNode.title.retiredTerm')}
      aria-label={t('erd.tableNode.aria.retiredTerm')}
    >
      {t('erd.tableNode.retiredBadge')}
    </span>
  );
}
