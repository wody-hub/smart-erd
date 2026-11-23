import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as Y from 'yjs';
import {
  readSharedSchemaDraftSnapshot,
  writeSharedSchemaDraftSnapshot,
} from '../../src/lib/shared-schema-draft.js';
import type { ParsedTable } from '../../src/lib/ddl-parser.js';

/** 같은 텍스트를 사전 v1/v2로 파싱한 테이블. @param type 컬럼 타입 @returns 테이블 */
function tables(type: string): ParsedTable[] {
  return [
    {
      name: 'member',
      logicalTableName: '회원',
      columns: [
        { name: 'qty', type, pk: false, nullable: true, autoIncrement: false, logicalName: '수량', termId: 2 },
      ],
    },
  ];
}
const TEXT = 'Table 회원 {\n  수량\n}';

test('Astra 공백 1 (I1): 대기 중 공유 초안은 텍스트가 같으면 사전 변경으로 파생 테이블이 달라져도 Y.Doc에 쓰지 않는다', () => {
  const doc = new Y.Doc();
  let updates = 0;
  doc.on('update', () => updates++);
  const base = {
    mode: 'dsl' as const,
    baselineRevision: 'r1',
    schemaHash: 'h1',
    relations: [],
    positions: {},
    isIntentionalBlank: false,
    isConfirmedBlank: false,
  };
  assert.equal(writeSharedSchemaDraftSnapshot(doc, { ...base, tables: tables('INT'), sourceText: TEXT }, 'u'), true);
  assert.equal(updates, 1);
  // 도메인 INT → BIGINT: 같은 텍스트, 다른 파생 테이블·해시
  assert.equal(
    writeSharedSchemaDraftSnapshot(doc, { ...base, schemaHash: 'h2', tables: tables('BIGINT'), sourceText: TEXT }, 'u'),
    false,
  );
  assert.equal(updates, 1, '사전 변경만으로는 쓰기 0');
  assert.equal(readSharedSchemaDraftSnapshot(doc).tables[0].columns[0].type, 'INT');
  // 위치 변경은 사용자 입력이라 쓴다
  assert.equal(
    writeSharedSchemaDraftSnapshot(doc, { ...base, tables: tables('BIGINT'), sourceText: TEXT, positions: { member: { x: 1, y: 2 } } }, 'u'),
    true,
  );
  // 텍스트 변경은 쓴다
  assert.equal(
    writeSharedSchemaDraftSnapshot(doc, { ...base, tables: tables('BIGINT'), sourceText: TEXT + '\n' }, 'u'),
    true,
  );
  assert.equal(readSharedSchemaDraftSnapshot(doc).sourceTextHash !== null, true);
  doc.destroy();
});
