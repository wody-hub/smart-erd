import type { PagedResponse } from '@/types/dictionary';

/**
 * 사전 전체 조회의 페이지 크기.
 * 서버 목록 API의 페이지 상한(`MAX_PAGE_SIZE` = 5,000, Term/Domain/WordService)과 같아야 한다.
 * 서버 상한이 이보다 작으면 한 페이지 판정(`isWithinSingleBulkPage`)이 틀어진다.
 */
export const BULK_FETCH_PAGE_SIZE = 5_000;

/** 전체 조회 시 허용하는 최대 페이지 수 (초과하면 잘린 목록 대신 에러) */
export const BULK_FETCH_MAX_PAGES = 100;

/**
 * 페이지 응답을 마지막 페이지까지 순회하여 전체 목록으로 이어 붙인다.
 *
 * 페이지 상한을 넘으면 잘린 목록을 정상 결과처럼 반환하지 않고 에러로 실패한다.
 * (잘린 목록을 "사전에서 삭제됨"으로 해석하는 소비자가 있기 때문이다.)
 *
 * @param fetchPage 0-base 페이지 번호로 한 페이지를 조회하는 함수
 * @param label     에러 메시지에 쓸 대상 이름
 * @returns 전체 항목 목록
 */
export async function fetchAllPages<T>(
  fetchPage: (page: number) => Promise<PagedResponse<T>>,
  label: string,
): Promise<T[]> {
  const all: T[] = [];
  for (let page = 0; page < BULK_FETCH_MAX_PAGES; page += 1) {
    const pageResult = await fetchPage(page);
    all.push(...pageResult.content);
    if (pageResult.last) {
      return all;
    }
  }
  // 개발자·로그용 진단 메시지다. 사용자 화면에는 쓰지 않는다(조회 실패는 각 소비자의 번역된 오류 처리로 흐른다).
  throw new Error(
    `[${label}] 페이지 상한(${BULK_FETCH_MAX_PAGES}) 초과: 잘린 목록은 반환하지 않는다`,
  );
}
