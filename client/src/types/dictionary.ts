/** 사전 세트 정보. 한 팀이 여러 개 보유할 수 있다. */
export interface DictionarySet {
  /** 세트 고유 ID */
  id: number;
  /** 세트 이름 */
  name: string;
  /** 설명 (nullable) */
  description: string | null;
  /** 소속 팀 ID */
  teamId: number;
  /** 기본 세트 여부 */
  isDefault: boolean;
  /** 생성 일시 (ISO 8601) */
  createdAt: string;
  /** 수정 일시 (ISO 8601) */
  updatedAt: string;
}

/** 도메인(데이터 타입 사전) 정보. 팀에 속하며 표준 도메인 메타데이터와 표시용 물리 타입을 함께 제공한다. */
export interface Domain {
  /** 도메인 고유 ID */
  id: number;
  /** 공통표준도메인명 (예: "금액_DECIMAL15_2") */
  logicalName: string;
  /** 도메인 그룹 */
  domainGroup: string | null;
  /** 도메인명 */
  domainClassification: string | null;
  /** 구조화 데이터 타입 */
  dataType: string | null;
  /** 데이터 길이 */
  dataLength: number | null;
  /** 데이터 소수점 길이 */
  dataScale: number | null;
  /** 표시용 물리 데이터 타입 (예: "DECIMAL(15,2)") */
  physicalType: string;
  /** 설명 (nullable) */
  description: string | null;
  /** 소속 팀 ID */
  teamId: number;
  /** 소속 사전 세트 ID */
  dictionarySetId: number | null;
  /** 행 버전 (서버 낙관적 잠금, 로컬 사전에는 없음) */
  version?: number;
  /** 생성 일시 (ISO 8601) */
  createdAt: string;
  /** 수정 일시 (ISO 8601) */
  updatedAt: string;
}

/** 단어(용어를 구성하는 기본 단위) 정보. */
export interface Word {
  id: number;
  logicalName: string;
  physicalName: string;
  description: string | null;
  teamId: number;
  dictionarySetId: number | null;
  /** 행 버전 (서버 낙관적 잠금, 로컬 사전에는 없음) */
  version?: number;
  createdAt: string;
  updatedAt: string;
}

/** 용어(이름 사전) 정보. 팀에 속하며 논리명-물리명 매핑을 정의한다. */
export interface Term {
  /** 용어 고유 ID */
  id: number;
  /** 논리명 (예: "사용자명") */
  logicalName: string;
  /** 물리명 (예: "user_name") */
  physicalName: string;
  /** 설명 (nullable) */
  description: string | null;
  /** 소속 팀 ID */
  teamId: number;
  /** 소속 사전 세트 ID */
  dictionarySetId: number | null;
  /** 연결 도메인 ID (nullable) */
  domainId: number | null;
  /** 연결 도메인 논리명 (nullable) */
  domainLogicalName: string | null;
  /** 행 버전 (서버 낙관적 잠금, 로컬 사전에는 없음) */
  version?: number;
  /** 생성 일시 (ISO 8601) */
  createdAt: string;
  /** 수정 일시 (ISO 8601) */
  updatedAt: string;
}

/** 삭제(폐기)된 용어의 삭제 직전 동결값. 문서의 termId는 이 값으로 계속 해석된다. */
export interface RetiredTerm {
  /** 원래 용어 ID (문서의 termId) */
  id: number;
  /** 동결 논리명 */
  logicalName: string;
  /** 동결 물리명 */
  physicalName: string;
  /** 동결 도메인 ID (nullable) */
  domainId: number | null;
  /** 동결 도메인 논리명 (nullable) */
  domainLogicalName: string | null;
  /** 동결 도메인 물리 타입 (nullable) */
  physicalType: string | null;
  /** 동결 설명 (nullable) */
  description: string | null;
  /** 삭제 시각 (ISO 8601, UTC) */
  retiredAt: string;
  /** 삭제로 올라간 세트 버전 */
  retiredSetVersion: number;
}

/** 사전 세트 복합 스냅샷. 한 DB 시점의 세트 버전과 전체 목록이다(페이지 없음). */
export interface DictionarySnapshot {
  /** 사전 세트 ID */
  setId: number;
  /** 세트 내용 버전 (사전 revision) */
  version: number;
  /** 투영 스키마 버전 */
  projectionSchema: number;
  /** 활성 용어 전체 */
  terms: Term[];
  /** 도메인 전체 */
  domains: Domain[];
  /** 단어 전체 */
  words: Word[];
  /** 폐기 용어 동결값 전체 */
  retiredTerms: RetiredTerm[];
}

/** 스냅샷 조건부 조회 결과. 304면 본문 없이 변경 없음만 알린다. */
export type DictionarySnapshotFetchResult =
  | {
      /** 변경 없음 (304) */
      notModified: true;
    }
  | {
      /** 새 본문 (200) */
      notModified: false;
      /** 응답 ETag (없으면 null) */
      etag: string | null;
      /** 스냅샷 본문 */
      snapshot: DictionarySnapshot;
    };

/** 스냅샷 쿼리 캐시 값. 다음 조건부 조회에 쓸 ETag를 본문과 함께 보관한다. */
export interface DictionarySnapshotState {
  /** 마지막으로 받은 스냅샷 */
  snapshot: DictionarySnapshot;
  /** 그 스냅샷의 ETag (없으면 null — 조건부 조회 없이 매번 전체 조회) */
  etag: string | null;
}

/** 페이지네이션 응답 공통 타입 */
export interface PagedResponse<T> {
  /** 현재 페이지 데이터 */
  content: T[];
  /** 현재 페이지 번호 (0-base) */
  page: number;
  /** 페이지 크기 */
  size: number;
  /** 전체 데이터 건수 */
  totalElements: number;
  /** 전체 페이지 수 */
  totalPages: number;
  /** 첫 페이지 여부 */
  first: boolean;
  /** 마지막 페이지 여부 */
  last: boolean;
}

/** 도메인 생성/수정 요청 페이로드 */
export interface DomainFormData {
  /** 공통표준도메인명 */
  logicalName: string;
  /** 도메인 그룹 */
  domainGroup?: string;
  /** 도메인명 */
  domainClassification?: string;
  /** 호환용 물리 데이터 타입 */
  physicalType?: string;
  /** 구조화 데이터 타입 */
  dataType?: string;
  /** 데이터 길이 */
  dataLength?: number;
  /** 데이터 소수점 길이 */
  dataScale?: number;
  /** 설명 (선택) */
  description?: string;
}

/** 단어 생성/수정 요청 페이로드 */
export interface WordFormData {
  logicalName: string;
  physicalName: string;
  description?: string;
}

/** 용어 생성/수정 요청 페이로드 */
export interface TermFormData {
  /** 논리명 */
  logicalName: string;
  /** 물리명 */
  physicalName: string;
  /** 연결 도메인 ID (선택) */
  domainId?: number | null;
  /** 설명 (선택) */
  description?: string;
  /** 조합에 사용한 단어 ID 목록 (선택, 저장은 하지 않고 폼 조립용) */
  wordIds?: number[];
}

/** 용어 일괄 저장 행 데이터 */
export interface BulkTermRow {
  /** 논리명 */
  logicalName: string;
  /** 물리명 */
  physicalName: string;
  /** 도메인 논리명 (nullable) */
  domainLogicalName?: string | null;
  /** 설명 (선택) */
  description?: string;
}

/** 일괄 업로드 검증 응답 */
export interface BulkValidationResponse {
  /** 검증 세션 토큰 (저장 요청 시 사용) */
  validationToken: string;
  /** 전체 행 수 */
  totalCount: number;
  /** 유효 행 수 */
  validCount: number;
  /** 에러 행 수 */
  errorCount: number;
  /** 미리보기 일부 반환 여부 */
  previewTruncated: boolean;
  /** 미리보기 행별 검증 결과 */
  rows: BulkValidationRow[];
}

/** 개별 행 검증 결과 */
export interface BulkValidationRow {
  /** 엑셀 원본 행 번호 */
  rowNumber: number;
  /** 유효 여부 */
  valid: boolean;
  /** 에러 메시지 목록 */
  errors: string[];
  /** 파싱된 데이터 (key-value) */
  data: Record<string, string>;
}

/** 일괄 저장 응답 */
export interface BulkSaveResponse {
  /** 저장 성공 건수 */
  savedCount: number;
  /** 저장 실패 건수 */
  failedCount: number;
}

/** 부분 분해의 개별 세그먼트 */
export interface DecomposedSegment {
  /** 논리명 텍스트 */
  text: string;
  /** 사전 매칭 여부 */
  matched: boolean;
  /** 매칭된 Term 정보 (matched=true일 때) */
  term?: { id: number; physicalName: string; domainId: number | null };
}

/** 부분 분해 결과 (일부만 매칭) */
export interface PartialDecomposition {
  /** 원본 입력값 */
  query: string;
  /** 분해된 세그먼트 목록 */
  segments: DecomposedSegment[];
}

/** 복합 용어 해석 결과 */
export interface CompoundResolution {
  /** 원본 입력값 (예: "사용자 아이디") */
  query: string;
  /** 해석된 물리명 (예: "user_id") */
  physicalName: string;
  /** 매칭된 기본 용어 목록 */
  baseTerms: CompoundBaseTerm[];
  /** 상속 도메인 ID (마지막 기본 용어 기준, ERwin class word) */
  domainId: number | null;
  /** 상속 도메인의 물리 타입 */
  physicalType?: string;
}

/** 복합 용어 분해에 사용된 개별 기본 용어 */
export interface CompoundBaseTerm {
  /** 기본 용어 논리명 */
  logicalName: string;
  /** 기본 용어 물리명 */
  physicalName: string;
  /** 기본 용어 Term ID */
  termId: number;
  /** 기본 용어에 연결된 도메인 ID (nullable) */
  domainId: number | null;
}

/** 키워드 추천 요청 */
export interface SuggestRequest {
  /** 한글 키워드 */
  keyword: string;
}

/** 키워드 추천 응답 */
export interface SuggestResponse {
  /** 추천 물리명 */
  physicalName: string | null;
  /** 추천 도메인 ID */
  domainId: number | null;
  /** 추천 도메인 논리명 */
  domainLogicalName: string | null;
  /** 매칭 상세 */
  matches: SuggestMatch[];
}

/** 개별 매칭 정보 */
export interface SuggestMatch {
  /** 입력 토큰 */
  keyword: string;
  /** 매칭 성공 여부 */
  matched: boolean;
  /** 매칭된 물리명 */
  physicalName: string | null;
  /** 매칭 출처 설명 */
  source: string | null;
}

/**
 * 로컬 사전 쓰기 어댑터 (서버 없는 ERD 로컬 모드용).
 *
 * Quick 다이얼로그가 context에서 이 값을 받으면 서버 API 대신 로컬 저장소에 쓴다.
 */
export interface ErdDictionaryLocalWriter {
  /** 로컬 용어를 생성한다 (음수 id 발급). */
  createTerm: (data: TermFormData) => Term;
  /** 로컬 도메인을 생성한다 (음수 id 발급). */
  createDomain: (data: DomainFormData) => Domain;
  /** 로컬 단어를 생성한다 (음수 id 발급). */
  createWord: (data: WordFormData) => Word;
  /**
   * 키워드와 정확히 일치하는 용어를 찾아 추천 형태로 반환한다.
   *
   * @param keyword 검색 키워드
   * @returns 정확히 일치하는 용어가 있으면 추천, 없으면 null
   */
  suggest: (keyword: string) => SuggestResponse | null;
}
