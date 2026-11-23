import axios from 'axios';
import type { DiagramDefinitionExportRequest } from '../types/diagram.js';
import type { ERDEdge, TableNode } from '../types/erd.js';
import type { DslPreviewNode } from './dsl-preview-graph.js';

type DiagramDefinitionExportNode = TableNode | DslPreviewNode;

/**
 * 정의서 export API 요청용 다이어그램 JSON을 직렬화한다.
 *
 * @param nodes 현재 내보낼 노드 목록
 * @param edges 현재 내보낼 엣지 목록
 * @returns 정의서 export API에 전달할 JSON 문자열
 */
export function serializeDiagramDefinitionExportContent(
  nodes: readonly DiagramDefinitionExportNode[],
  edges: readonly ERDEdge[],
): string {
  return JSON.stringify({
    nodes,
    edges,
    groups: [],
  });
}

/**
 * 정의서 Excel 요청을 만든다. 본문은 저장값(투영 전)이고, 화면이 쓰는 사전 버전을 함께 보내
 * 서버가 같은 버전의 사전으로 투영하게 한다(I4). 버전이 다르면 서버가 409로 거절한다.
 *
 * @param nodes             내보낼 노드 (저장값)
 * @param edges             내보낼 엣지
 * @param dictionaryVersion 표시 중인 사전 세트 버전 (없으면 null)
 * @returns 요청 본문
 */
export function buildDiagramDefinitionExportRequest(
  nodes: readonly DiagramDefinitionExportNode[],
  edges: readonly ERDEdge[],
  dictionaryVersion: number | null,
): DiagramDefinitionExportRequest {
  return { content: serializeDiagramDefinitionExportContent(nodes, edges), dictionaryVersion };
}

/**
 * 정의서 요청 오류가 사전 버전 불일치(409)인지 판정한다.
 *
 * @param error 요청 오류
 * @returns 409면 true
 */
export function isDictionaryVersionConflict(error: unknown): boolean {
  return axios.isAxiosError(error) && error.response?.status === 409;
}
