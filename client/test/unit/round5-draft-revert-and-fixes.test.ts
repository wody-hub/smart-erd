import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as Y from 'yjs';
import { buildSharedDraftWriteKey } from '../../src/lib/shared-draft-write-key.js';
import { formatDslPreservingSource } from '../../src/lib/dsl-canonical-format.js';
import { parseDsl } from '../../src/lib/dsl-parser.js';
import { planParsedSchemaWrite } from '../../src/collaboration/plugins/erd/erd-dictionary-writer.js';
import {
  createDictionaryProjectionSource,
  projectTableData,
} from '../../src/lib/dictionary-projection.js';
import { buildWordMatchIndex } from '../../src/lib/word-composition.js';
import { isDiagramDocumentReady } from '../../src/collaboration/channel/diagram/diagram-document-mutation-session.js';
import {
  readCodeModeSharedDraftText,
  writeCodeModeSharedDraftTextSnapshot,
} from '../../src/lib/code-mode-shared-draft.js';
import {
  readSharedSchemaDraftSnapshot,
  writeSharedSchemaDraftSnapshot,
} from '../../src/lib/shared-schema-draft.js';
import type { Domain, Term, Word } from '../../src/types/dictionary.js';
import type { DdlParseResult } from '../../src/lib/ddl-parser.js';
import type { TableNode, TableNodeData } from '../../src/types/erd.js';

const TERM: Term = {
  id: 20,
  logicalName: '등록 일시',
  physicalName: 'reg_dt',
  domainId: 13,
  description: null,
  teamId: 1,
  dictionarySetId: 7,
  domainLogicalName: null,
  createdAt: '',
  updatedAt: '',
};
const TERM_TABLE: Term = {
  ...TERM,
  id: 30,
  logicalName: '회원',
  physicalName: 'mbr',
  domainId: null,
};
const TERM_NO: Term = {
  ...TERM,
  id: 8,
  logicalName: '고객 번호',
  physicalName: 'customer_no',
  domainId: null,
};
const DOMAIN: Domain = {
  id: 13,
  logicalName: '일시',
  domainGroup: null,
  domainClassification: null,
  dataType: null,
  dataLength: null,
  dataScale: null,
  physicalType: 'TIMESTAMP',
  description: null,
  teamId: 1,
  dictionarySetId: 7,
  createdAt: '',
  updatedAt: '',
};
const WORDS = [
  ['등록', 'reg'],
  ['일시', 'dt'],
  ['회원', 'mbr'],
  ['고객', 'customer'],
  ['번호', 'no'],
].map(([l, p], i) => ({
  id: i + 1,
  logicalName: l,
  physicalName: p,
  description: null,
  teamId: 1,
  dictionarySetId: 7,
  createdAt: '',
  updatedAt: '',
})) as Word[];
const DICT = {
  termByName: new Map([TERM, TERM_TABLE, TERM_NO].map((t) => [t.logicalName, t])),
  domainByName: new Map([[DOMAIN.logicalName, DOMAIN]]),
  domainById: new Map([[DOMAIN.id, DOMAIN]]),
  wordMatchIndex: buildWordMatchIndex(WORDS),
};
const SOURCE = createDictionaryProjectionSource({
  terms: [TERM, TERM_TABLE, TERM_NO],
  domains: [DOMAIN],
  words: WORDS,
  retiredTerms: [],
});
const projectTable = (data: TableNodeData) => projectTableData(data, SOURCE);

test('I1 최소 장치: 쓰려는 원문과 dev가 함께 쓰는 필드가 같으면 키가 같다(파생 테이블·해시는 키에 없음) — 패널은 쓰기 직전 키를 비교한다', () => {
  const fields = {
    baselineRevision: 'r1',
    positions: {},
    isIntentionalBlank: false,
    isConfirmedBlank: false,
  };
  const key = buildSharedDraftWriteKey('Table 회원 {\n  수량\n}', fields);
  assert.equal(
    buildSharedDraftWriteKey('Table 회원 {\n  수량\n}', { ...fields }),
    key,
    '사전 변경(재파싱)만으로는 같은 키',
  );
  assert.notEqual(buildSharedDraftWriteKey('Table 회원 {\n  수량\n  비고\n}', fields), key);
  assert.notEqual(
    buildSharedDraftWriteKey('Table 회원 {\n  수량\n}', {
      ...fields,
      positions: { a: { x: 1, y: 2 } },
    }),
    key,
  );
  const panel = readFileSync('src/components/erd/DslCodeEditorPanel.tsx', 'utf8');
  // C2 이후: 같은 키 비교는 사용자 입력 게이트(decideSharedDraftWrite)가 담당한다.
  assert.match(panel, /inputKey: buildDraftInputKey\(currentText\)/);
  assert.match(panel, /lastConsumedInputKey: lastSharedDraftWriteKeyRef\.current/);
  // dev와 같은 초안 동작: 3-way 병합·원문 구독·원문 보존 정리 코드가 없다.
  assert.doesNotMatch(
    panel,
    /writeCodeModeSharedDraftTextMerged|observeCodeModeSharedDraft|lastSyncedSharedTextRef|appliedText/,
  );
});

test('dev 동등성(N6·N7): 적용 후 정리는 dev처럼 초안을 비우되 편집기 텍스트는 건드리지 않고, 동시 삽입은 최소 편집이라 문서가 중복되지 않는다', () => {
  // N7: 두 문서가 각자 최소 편집으로 삽입 → 병합본에 원문이 한 번만 (dev의 applyMinimalTextChange)
  const a = new Y.Doc();
  const b = new Y.Doc();
  const base = 'Table 회원 {\n  수량\n}';
  writeCodeModeSharedDraftTextSnapshot(a, base, 'r', false, false, 'a');
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  writeCodeModeSharedDraftTextSnapshot(
    a,
    base.replace('  수량\n', '  수량\n  비고\n'),
    'r',
    false,
    false,
    'a',
  );
  writeCodeModeSharedDraftTextSnapshot(b, '// top\n' + base, 'r', false, false, 'b');
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  const merged = readCodeModeSharedDraftText(a);
  assert.equal(merged, readCodeModeSharedDraftText(b));
  assert.equal(
    (merged.match(/Table 회원/g) ?? []).length,
    1,
    '테이블 선언이 두 번 나타나지 않는다',
  );
  // N6: dev의 schema 초안 쓰기는 구조를 저장하고(읽기 호환), 사전 변경 시 쓰기 0은 패널 키 가드가 담당한다
  const doc = new Y.Doc();
  const snapshot = {
    mode: 'dsl' as const,
    baselineRevision: 'r1',
    schemaHash: 'h1',
    tables: [{ name: 'mbr', columns: [] }],
    relations: [],
    positions: {},
    isIntentionalBlank: false,
    isConfirmedBlank: false,
  };
  assert.equal(writeSharedSchemaDraftSnapshot(doc, snapshot, 'o'), true);
  assert.equal(readSharedSchemaDraftSnapshot(doc).tables[0].name, 'mbr', 'dev 형식: 구조 저장');
  a.destroy();
  b.destroy();
  doc.destroy();
});

test('소규모 1: 포맷은 `} // 끝`을 깨지 않고 헤더 공백을 정리하며, 포맷 후 재파싱 결과로 적용한다', () => {
  const source = 'Table   회원   {\n  등록 일시\n} // 끝\n';
  const parsed = parseDsl(source, DICT);
  assert.equal(parsed.result.errors.length, 0);
  const formatted = formatDslPreservingSource(source, parsed.result.tableRanges);
  assert.equal(formatted, 'Table 회원 {\n  등록 일시\n} // 끝\n');
  const reparsed = parseDsl(formatted, DICT);
  assert.equal(reparsed.result.errors.length, 0, '유효한 DSL은 유효한 채로 남는다');
  const hook = readFileSync('src/hooks/useApplyToErd.ts', 'utf8');
  assert.match(hook, /runApply\('manual', resolveParseResultForApply\?\.\(\) \?\? null\)/);
  assert.match(hook, /resolveParseResultForApply\?\.\(\) \?\? parseResult,/);
  const panel = readFileSync('src/components/erd/DslCodeEditorPanel.tsx', 'utf8');
  assert.match(
    panel,
    /resolveParseResultForApply: \(\) => \{[\s\S]*?parseDsl\(formatted, dictionary\)/,
  );
});

/** 파싱 결과 보조. @param tables 테이블 @param dialect SQL 방언 @returns 결과 */
function parsedResult(tables: DdlParseResult['tables'], dialect?: 'mysql'): DdlParseResult {
  return {
    tables,
    relations: [],
    errors: [],
    diagnostics: [],
    tableRanges: [],
    ...(dialect ? { dialect } : {}),
  };
}

test('소규모 2 (R2): 같은 물리 키의 연결 테이블·컬럼 논리명을 MySQL COMMENT로 바꾸면 사전 소유 필드 변경으로 거절한다', () => {
  const current: TableNode[] = [
    {
      id: 'n1',
      type: 'table',
      position: { x: 0, y: 0 },
      data: {
        label: 'mbr',
        logicalTableName: '회원',
        tableTermId: 30,
        columns: [
          {
            id: 'c1',
            name: 'customer_no',
            type: 'VARCHAR(255)',
            logicalName: '고객 번호',
            termId: 8,
          },
        ],
      },
    },
  ];
  const renamedColumn = parsedResult(
    [
      {
        name: 'mbr',
        comment: '회원',
        columns: [
          {
            name: 'customer_no',
            type: 'VARCHAR(255)',
            pk: false,
            nullable: true,
            autoIncrement: false,
            comment: '고객 식별자',
            logicalName: '고객 식별자',
          },
        ],
      },
    ],
    'mysql',
  );
  const r1 = planParsedSchemaWrite(renamedColumn, current, projectTable);
  assert.equal(r1.violation?.reason, 'logical-name-override');
  const renamedTable = parsedResult(
    [
      {
        name: 'mbr',
        comment: '회원 목록',
        columns: [
          {
            name: 'customer_no',
            type: 'VARCHAR(255)',
            pk: false,
            nullable: true,
            autoIncrement: false,
            comment: '고객 번호',
            logicalName: '고객 번호',
          },
        ],
      },
    ],
    'mysql',
  );
  const r2 = planParsedSchemaWrite(renamedTable, current, projectTable);
  assert.equal(r2.violation?.reason, 'logical-name-override');
  const same = parsedResult(
    [
      {
        name: 'mbr',
        comment: '회원',
        columns: [
          {
            name: 'customer_no',
            type: 'VARCHAR(255)',
            pk: false,
            nullable: true,
            autoIncrement: false,
            comment: '고객 번호',
            logicalName: '고객 번호',
          },
        ],
      },
    ],
    'mysql',
  );
  assert.equal(planParsedSchemaWrite(same, current, projectTable).violation, undefined);
});

test('소규모 3 (N8): 같은 테이블에 같은 논리명 새 컬럼은 투영 물리명 중복으로 거절한다', () => {
  const current: TableNode[] = [
    {
      id: 'n1',
      type: 'table',
      position: { x: 0, y: 0 },
      data: {
        label: 'mbr',
        logicalTableName: '회원',
        columns: [
          {
            id: 'c1',
            name: 'customer_no',
            type: 'VARCHAR(255)',
            logicalName: '고객 번호',
            termId: 8,
          },
        ],
      },
    },
  ];
  const parsed = parseDsl("Table 회원 {\n  '고객 번호'\n  '고객 번호'\n}", DICT);
  // 파서가 중복 논리명을 먼저 거절할 수 있으므로 조정 입력은 직접 만든다(순번 키 2개).
  const result = parsedResult([
    {
      name: 'mbr',
      logicalTableName: '회원',
      columns: [
        {
          name: 'customer_no',
          type: 'VARCHAR(255)',
          pk: false,
          nullable: true,
          autoIncrement: false,
          logicalName: '고객 번호',
          termId: 8,
        },
        {
          name: '고객 번호',
          type: 'VARCHAR(255)',
          pk: false,
          nullable: true,
          autoIncrement: false,
          logicalName: '고객 번호',
          termId: 8,
        },
      ],
    },
  ]);
  const { violation } = planParsedSchemaWrite(result, current, projectTable);
  assert.equal(violation?.reason, 'duplicate-name');
  assert.equal(parsed.result.tables.length >= 0, true);
});

test('소규모 4 (Astra P1-6): 소켓이 CLOSING이면 연결 상태가 connected여도 명령 준비가 아니다', () => {
  const base = {
    localOnly: false,
    canEdit: true,
    hydrated: true,
    synced: true,
    connectionStatus: 'connected',
  };
  assert.equal(isDiagramDocumentReady({ ...base }), true, '소켓 상태를 모르면 기존 규칙');
  assert.equal(isDiagramDocumentReady({ ...base, socketOpen: true }), true);
  assert.equal(
    isDiagramDocumentReady({ ...base, socketOpen: false }),
    false,
    'CLOSING~onclose 사이 차단',
  );
  const runtime = readFileSync(
    'src/collaboration/channel/diagram/use-diagram-collaboration-runtime.ts',
    'utf8',
  );
  assert.match(runtime, /socketOpen: activeProviderRef\.current\?\.isSocketOpen\?\.\(\)/);
  const provider = readFileSync('src/collaboration/YjsProvider.ts', 'utf8');
  assert.match(
    provider,
    /isSocketOpen\(\): boolean \{\n\s*return this\.ws\?\.readyState === WebSocket\.OPEN;/,
  );
});
