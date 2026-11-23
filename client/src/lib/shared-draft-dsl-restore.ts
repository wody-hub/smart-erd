import type { ParsedColumn } from '@/lib/ddl-parser';
import { DEFAULT_COLUMN_TYPE } from '@/lib/diagram-dictionary-reconciliation';
import { projectNodesForOutput } from '@/lib/dictionary-projection';
import { generateDsl, type DslGeneratorDictionary } from '@/lib/dsl-generator';
import {
  buildPreviewColumnId,
  buildPreviewGraphFromDslParsedSchema,
  buildPreviewTableNodeId,
} from '@/lib/dsl-preview-graph';
import {
  buildParseResultFromSharedSchemaDraft,
  type SharedSchemaDraftSnapshot,
} from '@/lib/shared-schema-draft';
import type { Column, ProjectedTableData, TableNode, TableNodeData } from '@/types/erd';

/** 구조 초안을 DSL 원문으로 복원할 때 쓰는 현재 사전 */
export interface SharedDraftRestoreDictionary extends DslGeneratorDictionary {
  /** 현재 사전으로 테이블을 투영하는 함수 (논리명을 화면과 같게 보인다, QA N2) */
  projectTable: (data: TableNodeData) => ProjectedTableData;
}

/**
 * 초안 컬럼에서 사용자가 텍스트에 명시한 도메인·타입을 판별한다.
 * 현행 초안은 파서의 `domainExplicit`·`typeExplicit` 표식을 쓴다. 표식이 없는 dev 구조 초안은 값으로 추론한다:
 * 도메인 없이 기본 타입이 아닌 타입은 `::타입`(용어 파생 타입은 항상 도메인과 함께 온다), 용어 도메인과 다른
 * 도메인은 `:도메인`이다. 용어에서 파생된 도메인은 명시로 보지 않는다(C3).
 *
 * @param parsed       초안 파싱 컬럼
 * @param findTermById 현재 용어 조회
 * @returns 명시 도메인·타입 여부
 */
function explicitInputs(
  parsed: ParsedColumn,
  findTermById: DslGeneratorDictionary['findTermById'],
): { domain: boolean; type: boolean } {
  if (parsed.domainExplicit || parsed.typeExplicit) {
    return { domain: parsed.domainExplicit === true, type: parsed.typeExplicit === true };
  }
  const termDomainId = parsed.termId == null ? undefined : findTermById(parsed.termId)?.domainId;
  return {
    domain: parsed.domainId != null && (parsed.termId == null || termDomainId !== parsed.domainId),
    type:
      parsed.domainId == null &&
      parsed.type.replace(/\s+/g, '').toUpperCase() !==
        DEFAULT_COLUMN_TYPE.replace(/\s+/g, '').toUpperCase(),
  };
}

/**
 * 사용자가 텍스트에 쓴 도메인·타입만 남긴다 (C3, I2).
 * 파서가 용어에서 파생한 도메인·추론 타입은 원문에 다시 적지 않는다 — 복원 원문을 재적용해도
 * 사용자가 선택하지 않은 도메인 참조가 저장되지 않는다.
 *
 * @param column     투영된 출력 컬럼
 * @param parsed     초안에 저장된 파싱 컬럼
 * @param dictionary 현재 용어·도메인 조회
 * @returns 명시 입력만 남긴 출력 컬럼
 */
function keepExplicitInputs(
  column: Column,
  parsed: ParsedColumn | undefined,
  dictionary: DslGeneratorDictionary,
): Column {
  if (!parsed) return column;
  const explicit = explicitInputs(parsed, dictionary.findTermById);
  if (explicit.domain && parsed.domainId != null) {
    const domainType = dictionary.findDomainById(parsed.domainId)?.physicalType;
    return { ...column, domainId: parsed.domainId, type: domainType ?? parsed.type };
  }
  if (explicit.type) {
    return { ...column, domainId: undefined, type: parsed.type };
  }
  return { ...column, domainId: undefined, type: '' };
}

/**
 * 구조 초안 스냅샷을 편집기에 복원할 DSL 원문으로 만든다.
 *
 * 논리명은 현재 사전 투영을 거쳐 화면과 같은 값을 보이고(QA N2), 도메인·타입은 사용자가 처음 입력에서
 * 명시한 것만 적는다(`domainExplicit`·`typeExplicit` 보존, C3).
 *
 * @param snapshot   구조 초안 스냅샷
 * @param dictionary 현재 사전 (투영·역조회)
 * @returns 복원 DSL 원문
 */
export function generateDslFromSharedSchemaDraftSnapshot(
  snapshot: SharedSchemaDraftSnapshot,
  dictionary: SharedDraftRestoreDictionary,
): string {
  if (snapshot.isIntentionalBlank && snapshot.isConfirmedBlank) {
    return '';
  }

  const parsedColumns = new Map<string, ParsedColumn>();
  for (const table of snapshot.tables) {
    const ordinals = new Map<string, number>();
    for (const column of table.columns) {
      const ordinal = ordinals.get(column.name) ?? 0;
      ordinals.set(column.name, ordinal + 1);
      parsedColumns.set(
        `${buildPreviewTableNodeId(table.name)}\u0000${buildPreviewColumnId(table.name, column.name, ordinal)}`,
        column,
      );
    }
  }

  const graph = buildPreviewGraphFromDslParsedSchema(
    buildParseResultFromSharedSchemaDraft(snapshot),
    [],
    [],
    snapshot.positions,
  );
  const nodes = projectNodesForOutput(
    graph.nodes.map((node): TableNode => ({ ...node, type: 'table' })),
    dictionary.projectTable,
  ).map((node) => ({
    ...node,
    data: {
      ...node.data,
      columns: node.data.columns.map((column) =>
        keepExplicitInputs(column, parsedColumns.get(`${node.id}\u0000${column.id}`), dictionary),
      ),
    },
  }));

  return generateDsl(nodes, graph.edges, {
    findTermById: dictionary.findTermById,
    findDomainById: dictionary.findDomainById,
  });
}
