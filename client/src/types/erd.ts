import type { Edge, Node } from '@xyflow/react';

/**
 * 투영(화면용) 값 브랜드. 타입 전용이며 런타임 값은 없다.
 * 저장 타입은 이 키를 `never`로, 투영 타입은 `true`로 가져서 투영값을 저장 쓰기 API에 넘기면 컴파일 오류가 난다.
 */
declare const projectedBrand: unique symbol;

/** 투영값 브랜드 키 타입 */
export type ProjectedBrand = typeof projectedBrand;

/**
 * ERD 테이블의 개별 컬럼 정보 (문서 저장값, `StoredColumn`).
 * 연결 컬럼의 name·type·logicalName·domainId는 마지막 사용자 쓰기 값이며 화면값은 읽기 시점 투영으로 정해진다.
 */
export interface Column {
  /** 컬럼 고유 식별자 (Handle ID 구성에 사용: `{nodeId}-{colId}-{source|target}-{left|right}`) */
  id: string;
  /** 물리명 (예: "user_name") */
  name: string;
  /** 데이터 타입 (예: "VARCHAR(50)", "BIGINT") */
  type: string;
  /** Primary Key 여부 */
  pk?: boolean;
  /** Foreign Key 여부 */
  fk?: boolean;
  /** 자동증가 여부 (PK 컬럼에서만 유효) */
  autoIncrement?: boolean;
  /** NULL 허용 여부 */
  nullable?: boolean;
  /** 논리명 (예: "사용자명") — 데이터 사전 연동용 */
  logicalName?: string;
  /** 연결된 Term ID — 데이터 사전 연동용 */
  termId?: number;
  /** 연결된 Domain ID — 데이터 사전 연동용 */
  domainId?: number;
  /**
   * 사용자가 "연결 해제"한 컬럼 표식. true이면 논리명이 용어와 같아도 읽을 때 자동 연결하지 않는다.
   * termId보다 우선한다(동시 편집 병합에서 termId가 함께 남아도 해제로 본다). 명시 선택·연결 고정은 표식을 지운다.
   */
  termUnlinked?: boolean;
  /** 저장값 표식: 투영값은 이 타입에 대입할 수 없다 */
  readonly [projectedBrand]?: never;
}

/** 문서(Y.Doc)에 저장되는 컬럼. 쓰기 API는 이 타입만 받는다. */
export type StoredColumn = Column;

/**
 * 읽기 전용 소비자(렌더·검증)가 받는 컬럼. 저장값과 투영값 모두 대입할 수 있지만,
 * 투영값일 수 있으므로 저장 쓰기 API(`Column`)에는 다시 넘길 수 없다.
 */
export type ReadableColumn = Omit<Column, ProjectedBrand> & {
  /** 투영값일 수 있음 표식 (저장 컬럼으로 대입 불가) */
  readonly [projectedBrand]?: true;
};

/**
 * 사전 연결 해석 결과 (읽기 시점 투영).
 * `unverified`: 저장된 명시 참조를 확인되지 않은 사전(캐시·첫 스냅샷 전)에서 찾지 못한 상태.
 * 저장값을 보이되 사전 소유 필드는 잠그고, 해제·재연결·고정은 제공하지 않는다(I3).
 */
export type DictionaryLinkKind = 'explicit' | 'inferred' | 'retired' | 'unverified' | 'none';

/**
 * 읽기 시점 투영을 거친 화면용 컬럼. 사전 파생값(name·type·logicalName·termId·domainId)이 채워져 있다.
 * 문서(Y.Doc)에 쓰면 안 된다.
 */
export interface ProjectedColumn extends Omit<Column, ProjectedBrand> {
  /** 투영값 표식 (저장 쓰기 API에 넘길 수 없다) */
  readonly [projectedBrand]: true;
  /** 연결 해석 결과 */
  link: DictionaryLinkKind;
  /** 폐기(소프트 삭제)된 용어의 동결값을 쓰는지 */
  retired: boolean;
}

/**
 * 테이블/그룹 헤더 색상 프리셋.
 *
 * 새 디자인 시스템에서는 `default`, `supporting`, `attention`만 노출한다.
 * 나머지 값은 기존 저장 문서 호환용 legacy 색상 키다.
 */
export type TableHeaderColor =
  | 'default'
  | 'supporting'
  | 'attention'
  | 'red'
  | 'orange'
  | 'amber'
  | 'green'
  | 'teal'
  | 'blue'
  | 'indigo'
  | 'purple'
  | 'pink';

/** 테이블 핸들 레이아웃 */
export type TableHandleLayout = 'split' | 'left' | 'right';

/**
 * 테이블 노드의 데이터 구조.
 *
 * React Flow 커스텀 노드(`TableNode`)에서 사용되며,
 * 테이블 이름과 컬럼 목록을 포함한다.
 */
export interface TableNodeData extends Record<string, unknown> {
  /** 테이블 물리명 */
  label: string;
  /** 테이블 논리명 (Feature 1: 용어사전 연동) */
  logicalTableName?: string;
  /** 연결된 Term ID (Feature 1: 용어사전 연동) */
  tableTermId?: number;
  /** 사용자가 테이블 용어 "연결 해제"한 표식 (true이면 논리명 자동 연결을 하지 않음) */
  tableTermUnlinked?: boolean;
  /** 헤더 색상 프리셋 (Feature 4a: 테이블 색상) */
  headerColor?: TableHeaderColor;
  /** 테이블 단위 핸들 레이아웃 */
  handleLayout?: TableHandleLayout;
  /** 테이블 컬럼 목록 */
  columns: Column[];
  /** 저장값 표식: 투영값은 이 타입에 대입할 수 없다 */
  readonly [projectedBrand]?: never;
}

/**
 * 읽기 시점 투영을 거친 화면용 테이블 데이터. 문서(Y.Doc)에 쓰면 안 된다.
 */
export interface ProjectedTableData {
  /** 투영값 표식 (저장 쓰기 API에 넘길 수 없다) */
  readonly [projectedBrand]: true;
  /** 테이블 물리명 (연결 시 용어 물리명) */
  label: string;
  /** 테이블 논리명 (연결 시 용어 논리명) */
  logicalTableName?: string;
  /** 해석된 Term ID (명시·폐기·자동 연결, 없으면 undefined) */
  tableTermId?: number;
  /** 저장된 연결 해제 표식 */
  tableTermUnlinked?: boolean;
  /** 헤더 색상 프리셋 */
  headerColor?: TableHeaderColor;
  /** 테이블 단위 핸들 레이아웃 */
  handleLayout?: TableHandleLayout;
  /** 테이블 용어 연결 해석 결과 */
  tableLink: DictionaryLinkKind;
  /** 테이블 용어가 폐기 용어 동결값인지 */
  tableRetired: boolean;
  /** 투영된 컬럼 목록 */
  columns: ProjectedColumn[];
}

/**
 * ERD 테이블 노드 타입.
 *
 * React Flow `Node`에 `TableNodeData`를 바인딩하고 노드 타입을 `'table'`로 지정한다.
 */
export type TableNode = Node<TableNodeData, 'table'>;

/**
 * 논리적 테이블 그룹.
 *
 * Yjs Y.Map에서 변환된 직렬화 후 인터페이스.
 * 하나의 테이블이 여러 그룹에 참여할 수 있다.
 */
export interface TableGroup {
  /** 그룹 고유 식별자 */
  id: string;
  /** 그룹 이름 */
  label: string;
  /** 그룹 색상 */
  color?: TableHeaderColor;
  /** 소속 테이블 ID 목록 */
  tableIds: string[];
}

/** 관계 유형: 식별(실선) / 비식별(점선) */
export type RelationType = 'identifying' | 'non-identifying';

/** 엣지 라우팅 유형 */
export type EdgeRoutingType = 'smoothstep' | 'bezier' | 'straight';

/** 엣지 연결 side */
export type EdgeHandleSide = 'left' | 'right';

/** 엣지 연결 side 모드 */
export type EdgeHandleMode = 'auto' | 'manual';

/** straight 엣지의 중간 경유점 */
export interface Waypoint {
  x: number;
  y: number;
}

/** ERD 엣지 데이터 */
export interface ERDEdgeData extends Record<string, unknown> {
  /** 관계 유형: 식별(실선) / 비식별(점선) */
  relationType: RelationType;
  /** 라우팅 유형 */
  routingType?: EdgeRoutingType;
  /** handle side 선택 모드 */
  handleMode?: EdgeHandleMode;
  /** manual 모드일 때 source side */
  sourceSide?: EdgeHandleSide;
  /** manual 모드일 때 target side */
  targetSide?: EdgeHandleSide;
  /** straight 라우팅 경유점 */
  waypoints?: Waypoint[];
}

/**
 * ERD 관계 엣지 타입.
 *
 * `ERDEdgeData`를 포함하여 관계 유형 정보를 전달한다.
 */
export type ERDEdge = Edge<ERDEdgeData>;

/** 지원 DBMS 타입 */
export type DbmsType = 'postgresql' | 'mysql' | 'oracle' | 'sqlserver' | 'ansi';
