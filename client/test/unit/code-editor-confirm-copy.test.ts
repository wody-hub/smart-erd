import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('QA B4: 코드 적용 확인 대화상자는 DSL·DDL 공용 문구와 "적용" 버튼을 쓴다', () => {
  const ko = JSON.parse(readFileSync('src/i18n/locales/ko/translation.json', 'utf8'));
  const en = JSON.parse(readFileSync('src/i18n/locales/en/translation.json', 'utf8'));
  assert.doesNotMatch(ko.erd.codeEditor.confirmDescription, /^DDL을 적용하면/);
  assert.doesNotMatch(en.erd.codeEditor.confirmDescription, /^Applying DDL/);
  assert.equal(ko.erd.codeEditor.confirmApply, '적용');
  assert.equal(en.erd.codeEditor.confirmApply, 'Apply');
  const footer = readFileSync('src/components/erd/CodeEditorFooter.tsx', 'utf8');
  assert.match(footer, /confirmLabel=\{t\('erd\.codeEditor\.confirmApply'\)\}/);
});
