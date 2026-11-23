package com.smarterd.domain.dictionary.service;

import com.smarterd.domain.dictionary.entity.DictionaryChangeOperation;
import com.smarterd.domain.dictionary.entity.DictionaryEntryType;
import com.smarterd.domain.dictionary.entity.Domain;
import com.smarterd.domain.dictionary.repository.DictionarySetRepository;
import com.smarterd.domain.dictionary.repository.DomainRepository;
import com.smarterd.utils.AppStringUtils;
import java.util.Objects;
import java.util.SortedSet;
import java.util.TreeSet;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.lang.Nullable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 앱 기동 시 도메인 구조화 타입 및 GH 도급 표준 메타데이터를 보정한다.
 *
 * <p>현재 프로젝트는 Hibernate {@code ddl-auto:update}를 사용하므로 별도 마이그레이션 러너가 없다.
 * 이 서비스는 기존 도메인 데이터가 새 구조로 자연스럽게 수렴하도록 최소한의 백필을 수행한다.</p>
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class DomainStartupBackfillService implements ApplicationRunner {

    private static final String GH_CONTRACT_SET_NAME = "GH 도급";

    private final DomainRepository domainRepository;
    private final DictionarySetRepository dictionarySetRepository;
    /** 세트 버전 증가·변경 로그 (보정도 사전 변경이다) */
    private final DictionaryChangeRecorder dictionaryChangeRecorder;
    /** 기동 시 트랜잭션 경계 (자기 호출은 {@code @Transactional} 프록시를 거치지 않는다) */
    private final PlatformTransactionManager transactionManager;

    @Override
    public void run(ApplicationArguments args) {
        final var summary = backfillMetadataIfNeeded();
        if (summary.structuredTypeUpdates() > 0 || summary.ghContractUpdates() > 0) {
            log.info(
                "Domain startup backfill applied. structuredTypeUpdates={}, ghContractUpdates={}",
                summary.structuredTypeUpdates(),
                summary.ghContractUpdates()
            );
        }
    }

    /**
     * 구조화 타입과 GH 도급 메타데이터를 필요한 경우 보정한다.
     *
     * <p>잠금 순서(팀 → 세트 ID 오름차순 → 자식)를 지키려고 보정이 필요한 세트를 먼저 모은 뒤, 세트마다 별도
     * 트랜잭션에서 세트 행을 잠그고(버전 +1) 도메인을 다시 읽어 보정한다. 한 번에 세트 하나만 잠그므로 다른 작업과
     * 교착하지 않는다. 세트 없는 레거시 도메인은 버전 대상이 아니어서 따로 보정한다.</p>
     *
     * @return 백필 요약
     */
    public BackfillSummary backfillMetadataIfNeeded() {
        final var tx = new TransactionTemplate(transactionManager);
        var structuredTypeUpdates = 0;
        var ghContractUpdates = 0;
        for (final var setId : Objects.requireNonNull(tx.execute((status) -> findSetIdsNeedingBackfill()))) {
            final var summary = Objects.requireNonNull(tx.execute((status) -> backfillSet(setId)));
            structuredTypeUpdates += summary.structuredTypeUpdates();
            ghContractUpdates += summary.ghContractUpdates();
        }
        final Integer legacyUpdates = tx.execute((status) ->
            (int) domainRepository
                .findByDictionarySetIsNull()
                .stream()
                .filter((domain) -> applyFix(domain, structuredTypeFix(domain), null))
                .count()
        );
        return new BackfillSummary(structuredTypeUpdates + Objects.requireNonNull(legacyUpdates), ghContractUpdates);
    }

    /**
     * 보정이 필요한 도메인을 가진 세트 ID를 오름차순으로 모은다 (잠그지 않는 읽기).
     *
     * @return 세트 ID (오름차순)
     */
    private SortedSet<Long> findSetIdsNeedingBackfill() {
        final var setIds = new TreeSet<Long>();
        for (final var domain : domainRepository.findAll()) {
            final var dictionarySet = domain.getDictionarySet();
            if (dictionarySet == null) {
                continue;
            }
            final var isGhSet = GH_CONTRACT_SET_NAME.equals(dictionarySet.getName());
            if (structuredTypeFix(domain) != null || (isGhSet && ghContractFix(domain) != null)) {
                setIds.add(dictionarySet.getId());
            }
        }
        return setIds;
    }

    /**
     * 세트 하나를 잠그고 도메인을 다시 읽어 보정한다.
     *
     * @param setId 세트 ID
     * @return 이 세트의 보정 요약
     */
    private BackfillSummary backfillSet(Long setId) {
        final var dictionarySet = dictionarySetRepository.findById(setId).orElse(null);
        if (dictionarySet == null) {
            return new BackfillSummary(0, 0);
        }
        final var change = dictionaryChangeRecorder.begin(dictionarySet, null);
        final var isGhSet = GH_CONTRACT_SET_NAME.equals(dictionarySet.getName());
        var structuredTypeUpdates = 0;
        var ghContractUpdates = 0;
        for (final var domain : domainRepository.findByDictionarySetOrderByIdAsc(dictionarySet)) {
            if (applyFix(domain, structuredTypeFix(domain), change)) {
                structuredTypeUpdates++;
            }
            if (isGhSet && applyFix(domain, ghContractFix(domain), change)) {
                ghContractUpdates++;
            }
        }
        return new BackfillSummary(structuredTypeUpdates, ghContractUpdates);
    }

    /**
     * 구조화 타입 보정값을 계산한다.
     *
     * @param domain 도메인
     * @return 보정값 (필요 없으면 null)
     */
    @Nullable
    private DomainFix structuredTypeFix(Domain domain) {
        final var typeComponents = DomainPhysicalTypeSupport.resolve(
            domain.getPhysicalType(),
            domain.getDataType(),
            domain.getDataLength(),
            domain.getDataScale()
        );
        final var expectedPhysicalType = AppStringUtils.defaultIfBlank(
            typeComponents.physicalType(),
            domain.getPhysicalType()
        );
        if (
            Objects.equals(domain.getDataType(), typeComponents.dataType()) &&
            Objects.equals(domain.getDataLength(), typeComponents.dataLength()) &&
            Objects.equals(domain.getDataScale(), typeComponents.dataScale()) &&
            Objects.equals(domain.getPhysicalType(), expectedPhysicalType)
        ) {
            return null;
        }
        return new DomainFix(
            domain.getLogicalName(),
            domain.getDomainGroup(),
            domain.getDomainClassification(),
            typeComponents.dataType(),
            typeComponents.dataLength(),
            typeComponents.dataScale(),
            expectedPhysicalType
        );
    }

    /**
     * GH 도급 표준 메타데이터 보정값을 계산한다.
     *
     * @param domain 도메인
     * @return 보정값 (필요 없으면 null)
     */
    @Nullable
    private DomainFix ghContractFix(Domain domain) {
        final var metadata = resolveGhContractMetadata(domain);
        if (metadata == null) {
            return null;
        }
        final var expectedLogicalName = AppStringUtils.defaultIfBlank(
            DomainLogicalNameSupport.resolve(
                domain.getLogicalName(),
                metadata.domainName(),
                domain.getDataType(),
                domain.getDataLength(),
                domain.getDataScale()
            ),
            domain.getLogicalName()
        );
        final var expectedPhysicalType = AppStringUtils.defaultIfBlank(
            DomainPhysicalTypeSupport.format(domain.getDataType(), domain.getDataLength(), domain.getDataScale()),
            domain.getPhysicalType()
        );
        if (
            Objects.equals(domain.getLogicalName(), expectedLogicalName) &&
            Objects.equals(domain.getDomainGroup(), metadata.group()) &&
            Objects.equals(domain.getDomainClassification(), metadata.domainName()) &&
            Objects.equals(domain.getPhysicalType(), expectedPhysicalType)
        ) {
            return null;
        }
        return new DomainFix(
            expectedLogicalName,
            metadata.group(),
            metadata.domainName(),
            domain.getDataType(),
            domain.getDataLength(),
            domain.getDataScale(),
            expectedPhysicalType
        );
    }

    @Nullable
    private GhContractDomainMetadata resolveGhContractMetadata(Domain domain) {
        final var candidates = new java.util.ArrayList<String>();
        candidates.add(AppStringUtils.trimToNull(domain.getDomainClassification()));
        candidates.add(
            DomainLogicalNameSupport.inferDomainName(
                domain.getLogicalName(),
                domain.getDataType(),
                domain.getDataLength(),
                domain.getDataScale()
            )
        );
        candidates.add(AppStringUtils.trimToNull(domain.getLogicalName()));

        for (final var candidate : candidates) {
            final var normalizedKey = GhContractDomainCatalog.normalizeDomainKey(candidate);
            if (normalizedKey == null) {
                continue;
            }
            final var metadata = GhContractDomainCatalog.METADATA.get(normalizedKey);
            if (metadata != null) {
                return metadata;
            }
        }
        return null;
    }

    /**
     * 보정값을 적용하고 변경 로그를 남긴다.
     *
     * @param domain 도메인
     * @param fix    보정값 (null이면 아무것도 하지 않음)
     * @param change 세트 변경 핸들 (세트 없는 레거시 도메인이면 null)
     * @return 적용했으면 true
     */
    private boolean applyFix(Domain domain, @Nullable DomainFix fix, @Nullable DictionaryChange change) {
        if (fix == null) {
            return false;
        }
        final var before = DictionaryEntryStates.domain(domain);
        domain.update(
            fix.logicalName(),
            fix.domainGroup(),
            fix.domainClassification(),
            fix.dataType(),
            fix.dataLength(),
            fix.dataScale(),
            fix.physicalType(),
            domain.getDescription()
        );
        if (change != null) {
            dictionaryChangeRecorder.record(
                change,
                DictionaryEntryType.DOMAIN,
                domain.getId(),
                DictionaryChangeOperation.UPDATE,
                before,
                DictionaryEntryStates.domain(domain)
            );
        }
        return true;
    }

    /**
     * 도메인 보정 목표값.
     *
     * @param logicalName          표준 도메인명
     * @param domainGroup          도메인 그룹
     * @param domainClassification 도메인명
     * @param dataType             데이터 타입
     * @param dataLength           길이
     * @param dataScale            소수점 길이
     * @param physicalType         물리 타입
     */
    private record DomainFix(
        String logicalName,
        @Nullable String domainGroup,
        @Nullable String domainClassification,
        @Nullable String dataType,
        @Nullable Integer dataLength,
        @Nullable Integer dataScale,
        String physicalType
    ) {}
}
