import type { DocumentPluginId } from '@/types/document';

/** 정의서 Excel 요청 (저장 본문 + 표시 중인 사전 버전; 서버가 같은 버전으로 투영한다, I4) */
export interface DiagramDefinitionExportRequest {
  /** 직렬화된 다이어그램 JSON (투영 전 저장값) */
  content: string;
  /** 화면이 쓰는 사전 세트 버전 (없으면 null — 서버 현재 버전으로 투영) */
  dictionaryVersion: number | null;
}

/** 다이어그램 목록 조회 시 반환되는 요약 정보. */
export interface DiagramSummary {
  /** 다이어그램 고유 ID */
  id: number;
  /** 다이어그램 이름 */
  name: string;
  /** 문서 플러그인 ID */
  pluginId: DocumentPluginId;
  /** 소속 프로젝트 ID */
  projectId: number;
  /** 다이어그램에 연결된 사전 컨텍스트 세트 ID */
  dictionarySetId: number | null;
  /** 다이어그램에 연결된 사전 컨텍스트 세트 이름 */
  dictionarySetName: string | null;
  /** markdown 템플릿 키 */
  templateKey: string | null;
  /** markdown 템플릿 라벨 */
  templateLabel: string | null;
  /** markdown 요약 */
  summaryText: string | null;
  /** 생성 일시 (ISO 8601) */
  createdAt: string;
  /** 최종 수정 일시 (ISO 8601) */
  updatedAt: string;
}

/** 다이어그램 상세 정보. 캔버스 콘텐츠(JSON)를 포함한다. */
export interface DiagramDetail extends DiagramSummary {
  /** 직렬화된 React Flow JSON (노드·엣지). 빈 다이어그램이면 null. */
  content: string | null;
  /** Y.Doc 스냅샷 존재 여부 (true면 JSON 마이그레이션 불필요) */
  hasYdocSnapshot: boolean;
  /** content 리비전 (long 문자열) */
  contentRevision: string;
  /** snapshot 리비전 (null이면 스냅샷 없음) */
  snapshotRevision: string | null;
  /** snapshot 저장 시각 (ISO 8601, null 가능) */
  snapshotUpdatedAt: string | null;
}

/** 다이어그램 저장 응답 */
export interface SaveDiagramResult {
  /** 최신 content 리비전 */
  contentRevision: string;
  /** Y.Doc 스냅샷 존재 여부 */
  hasYdocSnapshot: boolean;
  /** snapshot 리비전 */
  snapshotRevision: string | null;
  /** snapshot 저장 시각 */
  snapshotUpdatedAt: string | null;
  /** 최종 수정 시각 */
  updatedAt: string;
}

/** 다이어그램 동기화 상태 */
export type SyncStage =
  | 'boot'
  | 'api-preview'
  | 'api-preview-empty'
  | 'yjs-live'
  | 'yjs-timeout-degraded'
  | 'yjs-failed-readonly';

/** Yjs handoff 모드 */
export type HandoffMode = 'snapshot' | 'sync-only';

/** 다이어그램 사전 컨텍스트 변경 결과 */
export interface UpdateDiagramDictionaryContextResult {
  /** 변경된 사전 컨텍스트 세트 ID */
  dictionarySetId: number;
  /** 무효화된 term 바인딩 수 */
  invalidatedTermBindingCount: number;
  /** 무효화된 domain 바인딩 수 */
  invalidatedDomainBindingCount: number;
}

/** @deprecated `UpdateDiagramDictionaryContextResult` 사용 */
export type UpdateDiagramDictionarySetResult = UpdateDiagramDictionaryContextResult;
