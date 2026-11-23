/**
 * 저장 모델 작성기 우회 차단 (구조 테스트).
 *
 * 문서에 쓰는 ERD 경로는 모두 작성기(`erd-dictionary-writer`)의 판정을 거친다.
 * 1차 경계는 타입(`DictionaryWriteApproved`만 받는 문서 명령)과 ESLint(작성기 밖 승인 캐스팅·원시 잠금 판정 금지)이고,
 * 이 테스트는 그 경계가 유지되는지와 경로별 규칙 코드가 다시 생기지 않는지를 고정한다.
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const WRITER = path.join('src', 'collaboration', 'plugins', 'erd', 'erd-dictionary-writer.ts');

/**
 * src 아래 TS/TSX 파일을 모은다.
 *
 * @param dir 시작 디렉터리
 * @returns 파일 경로 목록
 */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry) ? [full] : [];
  });
}

const FILES = sourceFiles('src').map((file) => ({ file, source: readFileSync(file, 'utf8') }));

test('작성기 밖에서는 사전 쓰기 판정 함수를 정의하지 않는다 (경로별 규칙 중복 제거)', () => {
  const judgement =
    /function\s+(isLockedColumnUpdate|buildColumnUnlinkUpdates|buildColumnPinUpdates|buildTablePinUpdates|buildTableUnlinkUpdates|reconcileParsedDictionaryState|planParsedSchemaWrite|inheritColumn|newDslColumn)\b/;
  const offenders = FILES.filter(
    ({ file, source }) => file !== WRITER && judgement.test(source),
  ).map(({ file }) => file);
  assert.deepEqual(offenders, []);
});

test('작성기 밖에서는 승인 표식으로 캐스팅하지 않는다', () => {
  const cast = /as\s+(unknown\s+as\s+)?DictionaryWriteApproved\b|<DictionaryWriteApproved</;
  const offenders = FILES.filter(({ file, source }) => file !== WRITER && cast.test(source)).map(
    ({ file }) => file,
  );
  assert.deepEqual(offenders, []);
});

test('화면 계층에서 사전에 영향을 주는 문서 명령을 보내는 파일은 모두 작성기 판정을 가져온다', () => {
  const gated =
    /\b(crudActions|edgeActions|diagramErdApplyActions)\.(updateColumn|updateTableMeta|renameTable|importDdl|replaceFromDdl|applyDiffPlan|addFkRelation)\(/;
  const uiFiles = FILES.filter(({ file }) => /^src[\\/](components|hooks|pages)[\\/]/.test(file));
  const callers = uiFiles.filter(({ source }) => gated.test(source));
  assert.ok(callers.length >= 5, `호출 파일이 줄었다면 목록을 확인한다: ${callers.length}`);
  const offenders = callers
    .filter(({ source }) => !source.includes('erd-dictionary-writer'))
    .map(({ file }) => file);
  assert.deepEqual(offenders, []);
});

test('문서 명령 계층의 사전 영향 명령은 승인 타입만 받는다', () => {
  const expectations: Array<[string, RegExp[]]> = [
    [
      'src/collaboration/channel/diagram/use-diagram-erd-crud-actions.ts',
      [
        /renameTable: \(tableId: string, label: DictionaryWriteApproved<string>\)/,
        /updates: DictionaryWriteApproved<TableMetaUpdates>/,
        /updates: DictionaryWriteApproved<Partial<Column>>/,
        /importDdl: \(result: DictionaryWriteApproved<DdlParseResult>\)/,
      ],
    ],
    [
      'src/collaboration/channel/diagram/use-diagram-erd-apply-actions.ts',
      [
        /replaceFromDdl: \(result: DictionaryWriteApproved<DdlParseResult>\)/,
        /applyDiffPlan: \(plan: DictionaryWriteApproved<DiffPlan>\)/,
      ],
    ],
    [
      'src/collaboration/channel/diagram/use-diagram-erd-edge-actions.ts',
      [/addFkRelation: \(write: DictionaryWriteApproved<FkRelationWrite>\)/],
    ],
  ];
  for (const [file, patterns] of expectations) {
    const source = readFileSync(file, 'utf8');
    for (const pattern of patterns) assert.match(source, pattern, `${file}: ${pattern}`);
  }
});

test('ESLint 경계가 작성기 우회(승인 캐스팅·원시 잠금 판정·흡수된 모듈)를 막도록 설정돼 있다', () => {
  const config = readFileSync('eslint.config.js', 'utf8');
  assert.match(config, /TSTypeReference\[typeName\.name='DictionaryWriteApproved'\]/);
  assert.match(config, /getStoredColumnFieldLock/);
  assert.match(config, /dsl-dictionary-ownership/);
});
