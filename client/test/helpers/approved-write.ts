import type { DictionaryWriteApproved } from '../../src/collaboration/plugins/erd/erd-dictionary-writer.js';

/**
 * 문서 명령 배선만 검사하는 테스트에서 작성기 판정을 생략하고 승인 표식을 붙인다 (테스트 전용).
 * 앱 코드(`src/`)에서는 승인 표식 캐스팅이 구조 테스트로 금지된다.
 *
 * @param value 저장 값
 * @returns 승인 표식을 붙인 값
 */
export function approvedForTest<T>(value: T): DictionaryWriteApproved<T> {
  return value as DictionaryWriteApproved<T>;
}
