import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createProjectionMonacoModel } from '../helpers/projection-monaco-model.js';

/**
 * QA N4 재현: 같은 논리명 두 줄(L3, L7) 사이 구간을 한 applyEdits로 치환하면 Monaco가 안쪽 장식을
 * 구간 끝으로 옮긴다. 좌표가 같다고 재설치를 생략하면 힌트가 마지막 줄에 몰린다 → 편집 뒤에는 항상 다시 설치한다.
 */
test('QA N4: 여러 줄 치환 뒤 장식은 끝으로 몰리고, 힌트 좌표로 다시 설치하면 제자리로 돌아온다', async () => {
  const before = ['Table 고객 {', '  고객번호 :번호 [PK]', '  고객명', '  고객번호', '  등록일시', '  수정일시', '  고객번호 ::INT', '}'].join('\n');
  const model = await createProjectionMonacoModel(before);
  const hints = [
    { line: 3, column: 6 },
    { line: 5, column: 7 },
    { line: 7, column: 7 },
  ];
  const decoration = (line: number, column: number) => ({
    range: { startLineNumber: line, startColumn: column, endLineNumber: line, endColumn: column },
    options: { after: { content: ' (hint)' } },
  });
  const ids = model.deltaDecorations([], hints.map((h) => decoration(h.line, h.column)));
  // 도메인 길이 변경이 L3~L7 구간을 통째로 치환한다(라이브 투영의 블록 패치와 같은 형태).
  const start = model.getPositionAt(model.getOffsetAt({ lineNumber: 3, column: 1 }));
  const end = model.getPositionAt(model.getOffsetAt({ lineNumber: 7, column: 1 }) + '  고객번호 ::INT'.length);
  model.applyEdits([
    {
      range: { startLineNumber: start.lineNumber, startColumn: start.column, endLineNumber: end.lineNumber, endColumn: end.column },
      text: ['  고객명', '  고객번호 :긴도메인이름', '  등록일시', '  수정일시', '  고객번호 ::BIGINT'].join('\n'),
      forceMoveMarkers: true,
    },
  ]);
  const collapsed = ids.map((id) => model.getDecorationRange(id)!).map((r) => [r.startLineNumber, r.startColumn]);
  assert.deepEqual(collapsed.filter(([line]) => line === 7).length, 3, '치환 구간 안의 장식은 모두 구간 끝(L7)으로 이동한다');
  // 편집 뒤 힌트 좌표로 다시 설치 → 제자리
  const reinstalled = model.deltaDecorations(ids, hints.map((h) => decoration(h.line, h.column)));
  assert.deepEqual(reinstalled.map((id) => model.getDecorationRange(id)!.startLineNumber), [3, 5, 7]);
  model.dispose();
  // 코드: 블록 힌트 시그니처에 모델 버전을 포함하고, 레거시 힌트 훅은 내용 변경마다 재설치한다.
  const editing = readFileSync('src/collaboration/channel/diagram/use-diagram-code-block-editing.ts', 'utf8');
  assert.match(editing, /model\.getVersionId\(\),\s*decorations\.map/);
  const hook = readFileSync('src/hooks/useDslPhysicalNameHints.ts', 'utf8');
  assert.match(hook, /onDidChangeContent\(\(\) => install\(\)\)/);
});
