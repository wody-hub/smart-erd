/**
 * 투영값 누수 타입 단언 (컴파일 전용, 실행하지 않는다).
 *
 * 화면용 투영값(`ProjectedColumn`·`ProjectedTableData`)을 문서 저장 쓰기 API에 넘기면 컴파일 오류여야 한다.
 * `@ts-expect-error`가 붙은 줄이 오류가 아니게 되면 tsc가 실패한다(`npm run test:unit`의 tsc 단계).
 */
import { createColumnYMap, createTableYMap } from '../../src/collaboration/yjsBridge.js';
import type { DiagramErdCrudActions } from '../../src/collaboration/channel/diagram/use-diagram-erd-crud-actions.js';
import {
  buildApprovedDiffPlan,
  writeColumnUpdate,
} from '../../src/collaboration/plugins/erd/erd-dictionary-writer.js';
import type { ErdCanvasInputAdapter } from '../../src/collaboration/plugins/erd/erd-document-plugin.js';
import type { DdlParseResult } from '../../src/lib/ddl-parser.js';
import type { CanvasState } from '../../src/stores/canvas/canvasStoreTypes.js';
import type {
  Column,
  ProjectedColumn,
  ProjectedTableData,
  ReadableColumn,
  StoredColumn,
  TableNodeData,
} from '../../src/types/erd.js';

/**
 * 타입 단언 묶음. 호출하지 않는다.
 *
 * @param projected      투영 컬럼
 * @param projectedTable 투영 테이블
 * @param crud           문서 CRUD 액션
 * @param store          캔버스 스토어 상태
 * @param adapter        저수준 ERD 명령 어댑터
 * @param rawResult      승인되지 않은 파싱 결과
 */
export function projectionLeakTypeAssertions(
  projected: ProjectedColumn,
  projectedTable: ProjectedTableData,
  crud: DiagramErdCrudActions,
  store: CanvasState,
  adapter: ErdCanvasInputAdapter,
  rawResult: DdlParseResult,
): void {
  const readable: ReadableColumn = projected;
  // @ts-expect-error 투영 컬럼은 Y.Map 생성 입력이 될 수 없다
  createColumnYMap(projected);
  // @ts-expect-error 투영 컬럼 배열로 테이블 Y.Map을 만들 수 없다
  createTableYMap('t', { x: 0, y: 0 }, projectedTable.columns);
  // @ts-expect-error 투영 컬럼을 펼쳐 문서 컬럼 갱신에 넘길 수 없다
  crud.updateColumn('t', 'c', { ...projected });
  // @ts-expect-error 캔버스 스토어 컬럼 갱신도 같다
  store.updateColumn('t', 'c', { ...projected });
  // @ts-expect-error 투영 테이블을 펼쳐 테이블 메타 갱신에 넘길 수 없다
  crud.updateTableMeta('t', { ...projectedTable });
  // @ts-expect-error 투영 컬럼은 저장 컬럼이 아니다
  const stored: StoredColumn = projected;
  // @ts-expect-error 투영 테이블은 저장 테이블 데이터가 아니다
  const storedTable: TableNodeData = projectedTable;
  // @ts-expect-error 투영 테이블 노드로 스토어 노드를 바꿀 수 없다
  store.setNodes([{ id: 't', type: 'table', position: { x: 0, y: 0 }, data: projectedTable }]);

  // @ts-expect-error 읽기 전용 타입으로 넓힌 투영값도 저장 쓰기 API에 넘길 수 없다 (P2 타입 구멍)
  createColumnYMap(readable);
  // @ts-expect-error 읽기 전용 컬럼을 펼쳐 문서 컬럼 갱신에 넘길 수 없다
  crud.updateColumn('t', 'c', { ...readable });

  // @ts-expect-error 작성기 승인 없는 저장 갱신은 문서 명령에 넘길 수 없다 (저장 모델 작성기 우회 차단)
  crud.updateColumn('t', 'c', { name: projected.name });
  // @ts-expect-error 작성기 승인 없는 테이블 물리명 변경도 같다
  crud.renameTable('t', projected.name);
  // 허용: 사용자가 보이는 값을 필드 단위로 명시적으로 쓰는 것은 사용자 쓰기다(작성기 판정을 거친다).
  const decision = writeColumnUpdate(undefined, { name: projected.name }, true);
  if (decision.status === 'write') crud.updateColumn('t', 'c', decision.value);
  // @ts-expect-error 저수준 어댑터도 승인 없는 컬럼 갱신을 받지 않는다 (작성기 우회 차단)
  adapter.updateColumn('t', 'c', { name: 'x' });
  // @ts-expect-error 저수준 어댑터도 승인 없는 전체 교체를 받지 않는다
  adapter.replaceFromDdl(rawResult);
  // @ts-expect-error 증분 계획은 승인된 파싱 결과에서만 만든다
  buildApprovedDiffPlan(rawResult, [], []);
  const explicit: Column = { id: projected.id, name: projected.name, type: projected.type };
  void [stored, storedTable, explicit];
}
