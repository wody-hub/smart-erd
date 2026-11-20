import { AxiosError } from 'axios';

/** 서버 에러 응답 본문 구조. GlobalExceptionHandler가 `{ error: "메시지" }` 형태로 반환. */
interface ApiErrorBody {
  /** 서버 에러 메시지 */
  error: string;
}

/**
 * AxiosError에서 서버 에러 메시지를 추출한다.
 * 서버 응답이 없으면 fallback 메시지를 반환한다.
 *
 * @param err      에러 객체 (AxiosError인 경우 서버 메시지 추출)
 * @param fallback 서버 메시지가 없을 때 반환할 기본 메시지
 * @returns 서버 에러 메시지 또는 fallback 메시지
 */
export function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof AxiosError && err.response?.data) {
    const data = err.response.data as ApiErrorBody;
    if (typeof data.error === 'string' && data.error.length > 0) {
      return data.error;
    }
  }
  return fallback;
}

/**
 * 조회가 404로 실패하면 undefined로, 다른 실패는 그대로 전파한다.
 *
 * 서버는 대상뿐 아니라 상위 리소스(사용자·팀·세트)가 없어도 404를 돌려준다.
 * 따라서 결과가 undefined여도 "대상 삭제"로 단정해 데이터를 지우는 근거로 쓰면 안 되고,
 * 저장 중단처럼 보수적인 처리에만 쓴다.
 *
 * @param request 단건 조회 Promise
 * @returns 조회 결과 또는 (404일 때) undefined
 */
export async function undefinedIfNotFound<T>(request: Promise<T>): Promise<T | undefined> {
  try {
    return await request;
  } catch (err) {
    if (err instanceof AxiosError && err.response?.status === 404) {
      return undefined;
    }
    throw err;
  }
}
