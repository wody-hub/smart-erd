import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import StaticColumnRow from '../../src/components/erd/StaticColumnRow.js';

for (const language of ['ko', 'en']) {
  test(`F(${language}): 폐기 용어 컬럼은 폐기 배지와 설명을 보이고, 일반 컬럼은 보이지 않는다`, async () => {
    const i18n = createInstance();
    const translation = JSON.parse(
      readFileSync(`src/i18n/locales/${language}/translation.json`, 'utf8'),
    );
    await i18n.init({
      showSupportNotice: false,
      lng: language,
      resources: { [language]: { translation } },
    });
    const render = (retired: boolean) =>
      renderToStaticMarkup(
        createElement(
          I18nextProvider,
          { i18n },
          createElement(StaticColumnRow, {
            col: { id: 'c', name: 'del_dt', type: 'TIMESTAMP', logicalName: '삭제 일시' },
            nodeId: 't',
            showTargetHandles: false,
            showSourceHandles: false,
            targetHandlePlacements: [],
            sourceHandlePlacements: [],
            warning: { status: null },
            linkBadge: retired ? 'retired' : undefined,
          }),
        ),
      );
    const label = i18n.t('erd.tableNode.retiredBadge');
    const withBadge = render(true);
    assert.ok(withBadge.includes(`>${label}<`));
    assert.ok(withBadge.includes(`title="${i18n.t('erd.tableNode.title.retiredTerm')}"`));
    assert.ok(withBadge.includes('text-erd-warning'), 'uses the editor warning token');
    assert.ok(!render(false).includes(`>${label}<`));
  });
}

test('P6: 자동 연결 컬럼은 자동 연결 배지를 보인다', async () => {
  const i18n = createInstance();
  const translation = JSON.parse(readFileSync('src/i18n/locales/ko/translation.json', 'utf8'));
  await i18n.init({ showSupportNotice: false, lng: 'ko', resources: { ko: { translation } } });
  const html = renderToStaticMarkup(
    createElement(
      I18nextProvider,
      { i18n },
      createElement(StaticColumnRow, {
        col: { id: 'c', name: 'reg_dt', type: 'TIMESTAMP', logicalName: '등록 일시' },
        nodeId: 't',
        showTargetHandles: false,
        showSourceHandles: false,
        targetHandlePlacements: [],
        sourceHandlePlacements: [],
        warning: { status: null },
        linkBadge: 'inferred',
      }),
    ),
  );
  assert.ok(html.includes(`>${i18n.t('erd.tableNode.inferredBadge')}<`));
  assert.ok(html.includes(`title="${i18n.t('erd.tableNode.title.inferredTerm')}"`));
});
