import type { ProjectionDictionary } from '../../src/lib/dsl-block-contracts.js';
import type { Term, Word } from '../../src/types/dictionary.js';

/**
 * 주어진 이름을 엄격한 단어 조합 기준으로 등록된 이름으로 만드는 사전을 만든다.
 * 공백으로 나눈 모든 토큰을 단어로, 이름 전체를 용어로 등록한다.
 * @param names 등록할 논리명 목록
 * @returns 단어·용어를 채운 사전 뷰
 */
export function registeredNameDictionary(names: string[]): ProjectionDictionary {
  const tokens = [...new Set(names.flatMap((name) => name.trim().split(/\s+/)))];
  const words: Word[] = tokens.map((token, index) => ({
    id: index + 1,
    logicalName: token,
    physicalName: `w${index + 1}`,
    description: null,
    teamId: 1,
    dictionarySetId: 1,
    createdAt: '',
    updatedAt: '',
  }));
  const terms = names.map(
    (name, index) =>
      ({
        id: index + 1,
        logicalName: name,
        physicalName: `t${index + 1}`,
        description: null,
        teamId: 1,
        dictionarySetId: 1,
        domainId: null,
        createdAt: '',
        updatedAt: '',
      }) as Term,
  );
  return { terms, domains: [], words };
}
