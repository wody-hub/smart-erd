package com.smarterd.domain.dictionary.service;

import com.smarterd.utils.AppStringUtils;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;
import org.springframework.lang.Nullable;

/**
 * GH 도급 표준 도메인 메타데이터 표 (도메인명·별칭 → 그룹·도메인명).
 *
 * <p>{@link DomainStartupBackfillService}에서 분리했다(동작 변화 없음).</p>
 */
final class GhContractDomainCatalog {

    /** 정규화 키 → 메타데이터 */
    static final Map<String, GhContractDomainMetadata> METADATA = createGhContractDomainMetadata();

    private GhContractDomainCatalog() {}

    @Nullable
    static String normalizeDomainKey(@Nullable String value) {
        final var normalized = AppStringUtils.trimToNull(value);
        if (normalized == null) {
            return null;
        }
        return AppStringUtils.upperCaseToEmpty(normalized.replaceAll("\\s+", ""));
    }

    private static Map<String, GhContractDomainMetadata> createGhContractDomainMetadata() {
        final Map<String, GhContractDomainMetadata> metadata = new LinkedHashMap<>();

        register(metadata, "수치", "분");
        register(metadata, "수치", "수");
        register(metadata, "수치", "금액");
        register(metadata, "명칭", "내용");
        register(metadata, "수치", "레벨");
        register(metadata, "명칭", "설명");
        register(metadata, "수치", "순서");
        register(metadata, "일시", "시간");
        register(metadata, "일시", "연도");
        register(metadata, "일시", "일시");
        register(metadata, "일시", "일자");
        register(metadata, "수치", "점수");
        register(metadata, "수치", "횟수");
        register(metadata, "식별자", "고유번호");
        register(metadata, "수치", "소요시간");
        register(metadata, "수치", "시퀀스값");
        register(metadata, "수치", "파일사이즈");
        register(metadata, "식별자", "이메일템플릿아이디");
        register(metadata, "연락/경로", "IP주소");
        register(metadata, "특수", "JSONB");
        register(metadata, "식별자", "sms 요청아이디", "sms요청아이디");
        register(metadata, "식별자", "SR아이디");
        register(metadata, "연락/경로", "URL");
        register(metadata, "여부/상태", "여부");
        register(metadata, "식별자", "추적아이디");
        register(metadata, "보안", "초대토큰");
        register(metadata, "명칭", "직급");
        register(metadata, "명칭", "안전보건대책");
        register(metadata, "명칭", "유해위험요인");
        register(metadata, "명칭", "임무내용");
        register(metadata, "명칭", "작업구역");
        register(metadata, "연락/경로", "파일경로");
        register(metadata, "명칭", "속성값", "속성값_v1000", "속성값_V1000");
        register(metadata, "명칭", "의무");
        register(metadata, "식별자", "사업자등록번호");
        register(metadata, "식별자", "작업종류아이디");
        register(metadata, "식별자", "공종아이디");
        register(metadata, "연락/경로", "전화번호");
        register(metadata, "식별자", "코드");
        register(metadata, "보안", "비밀번호솔트");
        register(metadata, "식별자", "사용자아이디");
        register(metadata, "보안", "비밀번호");
        register(metadata, "연락/경로", "이메일");
        register(metadata, "명칭", "제목");
        register(metadata, "명칭", "직위");
        register(metadata, "명칭", "명");
        register(metadata, "식별자", "알림템플릿아이디");
        register(metadata, "식별자", "결재소스아이디");
        register(metadata, "식별자", "코드그룹아이디");
        register(metadata, "식별자", "파일문서아이디");
        register(metadata, "식별자", "메뉴아이디");
        register(metadata, "식별자", "부서아이디");
        register(metadata, "식별자", "조직아이디");
        register(metadata, "식별자", "파일 아이디", "파일아이디");
        register(metadata, "식별자", "현장아이디");
        register(metadata, "명칭", "적용 범위", "적용범위");
        register(metadata, "식별자", "파일업로드아이디");
        register(metadata, "명칭", "이행평가 항목명", "이행평가항목명");
        register(metadata, "명칭", "사용자정보");
        register(metadata, "명칭", "훈련대상");
        register(metadata, "명칭", "장소");
        register(metadata, "명칭", "주소");
        register(metadata, "일시", "연월");

        return metadata;
    }

    private static void register(
        Map<String, GhContractDomainMetadata> metadata,
        String group,
        String domainName,
        String... aliases
    ) {
        final var domainMetadata = new GhContractDomainMetadata(group, domainName);
        metadata.put(Objects.requireNonNull(normalizeDomainKey(domainName)), domainMetadata);
        for (final var alias : aliases) {
            metadata.put(Objects.requireNonNull(normalizeDomainKey(alias)), domainMetadata);
        }
    }
}
