import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('QA N3: 강등 화면은 제목·헤더 문구를 잠금 상태와 맞추고(i18n), 미리보기 노드와 초안 텍스트는 투영을 쓴다', () => {
  const ko = JSON.parse(readFileSync('src/i18n/locales/ko/translation.json', 'utf8'));
  const en = JSON.parse(readFileSync('src/i18n/locales/en/translation.json', 'utf8'));
  for (const lang of [ko, en]) {
    assert.equal(
      typeof lang.diagram.previewSync.banner.titleIssue['server-protocol-unsupported'],
      'string',
    );
    assert.equal(typeof lang.diagram.previewSync.headerLockedProtocol, 'string');
    assert.equal(typeof lang.erd.codeEditor.duplicatePhysicalNameApply, 'string');
    assert.equal(lang.erd.codeEditor.ambiguousApply, undefined, '모호 거절 제거');
    assert.equal(typeof lang.erd.tableDefinitionExport.dictionaryNotReady, 'string');
  }
  const banner = readFileSync('src/components/erd/DiagramSyncStatusBanner.tsx', 'utf8');
  assert.match(banner, /banner\.titleIssue/);
  const runtimeState = readFileSync('src/pages/diagram/use-diagram-page-runtime-state.ts', 'utf8');
  assert.match(runtimeState, /headerLockedProtocol/);
  const preview = readFileSync('src/components/erd/PreviewTableNodes.tsx', 'utf8');
  assert.match(preview, /useDictionaryProjection\(\)/);
  const panel = readFileSync('src/components/erd/DslCodeEditorPanel.tsx', 'utf8');
  // 초안 텍스트 복원은 투영(논리명)을 거치되 도메인·타입은 사용자가 명시한 것만 남긴다(C3).
  assert.match(panel, /generateDslFromSharedSchemaDraftSnapshot\(snapshot, \{\s*projectTable,/);
  const restore = readFileSync('src/lib/shared-draft-dsl-restore.ts', 'utf8');
  assert.match(restore, /projectNodesForOutput\(/);
  // D: 미리보기는 적용과 같은 조정 결과로, 정의서 요청은 저장 형태로(투영은 서버)
  assert.match(panel, /buildPreviewGraphFromDslParsedSchema\(\s*planParsedSchemaWrite\(/);
  const previewCanvas = readFileSync('src/components/erd/PreviewCanvas.tsx', 'utf8');
  assert.doesNotMatch(previewCanvas, /projectNodesForOutput\(effectiveGraph\.nodes/);
  const ddlPanel = readFileSync('src/components/erd/DdlCodeEditorPanel.tsx', 'utf8');
  assert.match(ddlPanel, /isDictionaryComplete: isDictionaryVerified/);
  // N1: DDL 가져오기는 추가형(새 테이블, 이름 충돌 시 접미사)이며 교체 경로와 별개다.
  const applier = readFileSync(
    'src/collaboration/plugins/erd/erd-document-mutation-applier.ts',
    'utf8',
  );
  assert.match(
    applier,
    /private applyDdlImport[\s\S]*?resolveTableName[\s\S]*?private applyDdlReplace/,
  );
});
