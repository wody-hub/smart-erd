package com.smarterd.domain.dictionary.service;

import com.smarterd.domain.common.exception.BusinessException;
import com.smarterd.domain.common.exception.ConflictException;
import com.smarterd.domain.common.message.MessageCode;
import com.smarterd.domain.dictionary.entity.DictionarySet;
import com.smarterd.domain.dictionary.entity.Term;
import com.smarterd.domain.dictionary.repository.TermRepository;
import com.smarterd.domain.dictionary.repository.WordRepository;
import com.smarterd.utils.AppStringUtils;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.lang.NonNull;
import org.springframework.lang.Nullable;
import org.springframework.stereotype.Component;

/**
 * 용어 물리명의 엄격 조합 정책(물리명 = 단어 물리명을 {@code _}로 결합)을 서버에서 강제한다.
 *
 * <p>결정 ④B: 신규 용어, 또는 물리명이 DB 현재값과 달라질 때만 검사한다. 설명·도메인만 바꾸는 수정과
 * 기존 불일치 데이터는 통과한다. 조합 규칙은 {@link WordCompositionAnalyzer}(클라이언트와 공유 벡터로 일치 검증)를 쓴다.</p>
 */
@Component
@RequiredArgsConstructor
public class TermCompositionPolicy {

    /** 대량 업로드 기존 용어 조회 배치 크기 */
    private static final int LOGICAL_NAME_QUERY_BATCH_SIZE = 500;

    /** 미매칭 토큰 표시 구분자 */
    private static final String SEGMENT_SEPARATOR = ", ";

    /** 단어 레포지토리 */
    private final WordRepository wordRepository;

    /** 용어 레포지토리 */
    private final TermRepository termRepository;

    /**
     * 신규 용어의 물리명을 검사한다.
     *
     * @param dictionarySet 사전 세트
     * @param logicalName   논리명
     * @param physicalName  물리명
     * @throws BusinessException 조합 규칙 위반
     */
    public void verifyNewTerm(@NonNull DictionarySet dictionarySet, String logicalName, String physicalName) {
        violation(indexOf(dictionarySet), logicalName, physicalName).ifPresent((found) -> {
            throw found.toException();
        });
    }

    /**
     * 기존 용어 수정 시 물리명이 바뀔 때만 검사한다.
     *
     * @param dictionarySet       사전 세트
     * @param currentPhysicalName DB 현재 물리명
     * @param logicalName         요청 논리명
     * @param physicalName        요청 물리명
     * @throws BusinessException 조합 규칙 위반
     */
    public void verifyChangedTerm(
        @NonNull DictionarySet dictionarySet,
        String currentPhysicalName,
        String logicalName,
        String physicalName
    ) {
        if (Objects.equals(currentPhysicalName, physicalName)) {
            return;
        }
        verifyNewTerm(dictionarySet, logicalName, physicalName);
    }

    /**
     * 대량 업로드 행 검사기를 만든다. 세트의 단어와 파일에 나온 기존 용어 물리명을 한 번에 읽는다.
     *
     * @param dictionarySet 사전 세트
     * @param logicalNames  파일의 논리명 목록
     * @return 행 검사기
     */
    public BulkChecker bulkChecker(@NonNull DictionarySet dictionarySet, Collection<String> logicalNames) {
        final var index = indexOf(dictionarySet);
        final Map<String, Term> existing = BulkLogicalNameLookupSupport.findExistingByLogicalNames(
            logicalNames.stream().filter(Objects::nonNull).distinct().toList(),
            LOGICAL_NAME_QUERY_BATCH_SIZE,
            (names) -> termRepository.findByDictionarySetAndLogicalNameIn(dictionarySet, names),
            Term::getLogicalName
        );
        final var currentPhysicalByLogical = existing
            .values()
            .stream()
            .collect(Collectors.toMap(Term::getLogicalName, Term::getPhysicalName));
        return (logicalName, physicalName) -> {
            final var current = currentPhysicalByLogical.get(logicalName);
            if (current != null && current.equals(physicalName)) {
                return Optional.empty();
            }
            return violation(index, logicalName, physicalName);
        };
    }

    /**
     * 업로드 원본 행(논리명은 trim 전)으로 행 검사기를 만든다.
     *
     * @param dictionarySet 사전 세트
     * @param rawRows       파싱된 업로드 행
     * @return 행 검사기
     */
    BulkChecker bulkCheckerForRawRows(@NonNull DictionarySet dictionarySet, List<Map<String, String>> rawRows) {
        return bulkChecker(
            dictionarySet,
            rawRows
                .stream()
                .map((row) -> AppStringUtils.trimToEmpty(row.getOrDefault("logicalName", "")))
                .toList()
        );
    }

    /**
     * 대량 업로드 저장 직전에 후보 행을 다시 검사한다. 검증 이후 단어가 바뀌어 위반이 생기면 거부한다.
     *
     * @param dictionarySet 사전 세트
     * @param rows          저장 후보 행 (논리명, 물리명)
     * @throws ConflictException 검증 후 조합이 어긋난 행이 있는 경우
     */
    void verifyBulkRowsBeforeSave(@NonNull DictionarySet dictionarySet, List<TermBulkRow> rows) {
        final var checker = bulkChecker(dictionarySet, rows.stream().map(TermBulkRow::logicalName).toList());
        final var anyViolation = rows
            .stream()
            .anyMatch((row) -> checker.check(row.logicalName(), row.physicalName()).isPresent());
        if (anyViolation) {
            throw new ConflictException(MessageCode.ERROR_BUSINESS_TERM_COMPOSITION_CHANGED_BEFORE_SAVE.code());
        }
    }

    /**
     * 세트의 단어로 조합 인덱스를 만든다.
     *
     * @param dictionarySet 사전 세트
     * @return 조합 인덱스
     */
    private WordCompositionAnalyzer.Index indexOf(@NonNull DictionarySet dictionarySet) {
        return WordCompositionAnalyzer.indexWords(wordRepository.findByDictionarySet(dictionarySet));
    }

    /**
     * 조합 규칙 위반을 판정한다.
     *
     * @param index        조합 인덱스
     * @param logicalName  논리명
     * @param physicalName 물리명
     * @return 위반 (없으면 empty)
     */
    static Optional<Violation> violation(
        WordCompositionAnalyzer.Index index,
        @Nullable String logicalName,
        @Nullable String physicalName
    ) {
        final var analysis = WordCompositionAnalyzer.analyze(logicalName, index);
        final var segments = String.join(SEGMENT_SEPARATOR, analysis.missingSegments());
        if (analysis.isAmbiguous()) {
            return Optional.of(
                new Violation(MessageCode.ERROR_BUSINESS_TERM_PHYSICAL_NAME_WORD_AMBIGUOUS, logicalName, segments)
            );
        }
        if (!analysis.isCompleteMatch()) {
            return Optional.of(
                new Violation(MessageCode.ERROR_BUSINESS_TERM_PHYSICAL_NAME_WORD_MISSING, logicalName, segments)
            );
        }
        if (!analysis.derivedPhysicalName().equals(physicalName)) {
            return Optional.of(
                new Violation(
                    MessageCode.ERROR_BUSINESS_TERM_PHYSICAL_NAME_COMPOSITION_MISMATCH,
                    physicalName,
                    analysis.derivedPhysicalName()
                )
            );
        }
        return Optional.empty();
    }

    /**
     * 대량 업로드 행 검사기.
     */
    @FunctionalInterface
    public interface BulkChecker {
        /**
         * 행 하나를 검사한다.
         *
         * @param logicalName  논리명
         * @param physicalName 물리명
         * @return 위반 (없으면 empty)
         */
        Optional<Violation> check(String logicalName, String physicalName);
    }

    /**
     * 조합 규칙 위반.
     *
     * @param code       메시지 코드
     * @param firstArg   첫 번째 메시지 인자
     * @param secondArg  두 번째 메시지 인자
     */
    public record Violation(MessageCode code, @Nullable String firstArg, @Nullable String secondArg) {
        /**
         * 메시지 인자 배열을 반환한다.
         *
         * @return 메시지 인자
         */
        public Object[] args() {
            return new Object[] { Objects.requireNonNullElse(firstArg, ""), Objects.requireNonNullElse(secondArg, "") };
        }

        /**
         * 단건 API용 예외로 바꾼다.
         *
         * @return 400 예외
         */
        public BusinessException toException() {
            return new BusinessException(code.code(), args());
        }
    }
}
