package com.smarterd.domain.dictionary.repository;

/**
 * 사전 세트 내용 버전 원자 연산.
 */
public interface DictionarySetRepositoryCustom {
    /**
     * 세트 내용 버전을 원자적으로 1 올리고 새 버전을 반환한다.
     *
     * <p>세트 행에 쓰기 잠금이 걸려 같은 세트의 다른 쓰기 트랜잭션은 커밋까지 기다린다. 그래서 버전 순서와 커밋 순서가
     * 같아진다. 쓰기 트랜잭션에서 대상 행을 읽기 전에 호출해야 한다.</p>
     *
     * @param setId 사전 세트 ID
     * @return 증가 후 버전
     */
    long incrementContentVersion(Long setId);

    /**
     * 세트 내용 버전만 읽는다 (조건부 조회 304 판단용).
     *
     * @param setId 사전 세트 ID
     * @return 현재 버전 (세트가 없으면 null)
     */
    Long findContentVersionById(Long setId);
}
