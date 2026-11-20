import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import type { DictionaryLensIssue } from '../../src/lib/dictionary-lens.js';
import { buildTermFixDraft, validateTermPhysicalName } from '../../src/lib/dictionary-lens-fix.js';

/** 사전이 원인인 불일치. */
function issue(over: Partial<DictionaryLensIssue> = {}): DictionaryLensIssue {
  return {
    tableId: 't',
    columnIndex: 0,
    columnId: 'c',
    status: 'name-mismatch',
    logicalName: '상태',
    name: 'status',
    expectedName: 'state',
    cause: 'dictionary',
    termPhysicalName: 'status',
    sameNameColumns: 10,
    ...over,
  };
}

test('용어 수정 초안: 조합값을 제안하고 도메인·설명·영향 컬럼 수를 그대로 가져온다', () => {
  const draft = buildTermFixDraft(issue(), [
    { id: 1, logicalName: '코드', physicalName: 'code' },
    { id: 7, logicalName: '상태', physicalName: 'status', domainId: 3, description: '진행 상태' },
  ]);
  assert.deepEqual(draft, {
    termId: 7,
    logicalName: '상태',
    currentPhysicalName: 'status',
    suggestedPhysicalName: 'state',
    documentColumns: 10,
    domainId: 3,
    description: '진행 상태',
  });
});

test('용어 수정 초안: 문서가 원인이거나 사전에 용어가 없으면 만들지 않는다', () => {
  const terms = [{ id: 7, logicalName: '상태', physicalName: 'status' }];
  assert.equal(
    buildTermFixDraft(issue({ cause: 'document' }), terms),
    null,
    '문서 문제는 사전을 고치지 않는다',
  );
  assert.equal(buildTermFixDraft(issue({ logicalName: '없음' }), terms), null);
  assert.equal(buildTermFixDraft(issue(), []), null);
  assert.equal(
    buildTermFixDraft(issue({ expectedName: undefined }), terms)?.suggestedPhysicalName,
    '',
  );
});

test('물리명 검증: 빈 값, 공백 포함, 현재와 같음은 저장할 수 없다', () => {
  assert.equal(validateTermPhysicalName('', 'status'), 'empty');
  assert.equal(validateTermPhysicalName('   ', 'status'), 'empty');
  assert.equal(validateTermPhysicalName('a b', 'status'), 'whitespace');
  assert.equal(validateTermPhysicalName('status', 'status'), 'same');
  assert.equal(validateTermPhysicalName(' state ', 'status'), null, '앞뒤 공백은 다듬어 검증한다');
});
