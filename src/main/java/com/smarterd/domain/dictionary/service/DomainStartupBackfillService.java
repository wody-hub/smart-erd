package com.smarterd.domain.dictionary.service;

import com.smarterd.domain.dictionary.entity.DictionaryChangeOperation;
import com.smarterd.domain.dictionary.entity.DictionaryEntryType;
import com.smarterd.domain.dictionary.entity.Domain;
import com.smarterd.domain.dictionary.repository.DictionarySetRepository;
import com.smarterd.domain.dictionary.repository.DomainRepository;
import com.smarterd.utils.AppStringUtils;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.lang.Nullable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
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
        final var summary = Objects.requireNonNull(
            new TransactionTemplate(transactionManager).execute((status) -> backfillMetadataIfNeeded())
        );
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
     * @return 백필 요약
     */
    @Transactional
    public BackfillSummary backfillMetadataIfNeeded() {
        final var changesBySet = new HashMap<Long, DictionaryChange>();
        final var structuredTypeUpdates = backfillStructuredTypes(changesBySet);
        final var ghContractUpdates = backfillGhContractDomains(changesBySet);
        return new BackfillSummary(structuredTypeUpdates, ghContractUpdates);
    }

    private int backfillStructuredTypes(Map<Long, DictionaryChange> changesBySet) {
        var updatedCount = 0;
        for (final var domain : domainRepository.findAll()) {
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
                continue;
            }

            applyDomainUpdate(
                changesBySet,
                domain,
                domain.getLogicalName(),
                domain.getDomainGroup(),
                domain.getDomainClassification(),
                typeComponents.dataType(),
                typeComponents.dataLength(),
                typeComponents.dataScale(),
                expectedPhysicalType
            );
            updatedCount++;
        }
        return updatedCount;
    }

    private int backfillGhContractDomains(Map<Long, DictionaryChange> changesBySet) {
        var updatedCount = 0;
        for (final var dictionarySet : dictionarySetRepository.findByNameOrderByIdAsc(GH_CONTRACT_SET_NAME)) {
            for (final var domain : domainRepository.findByDictionarySetOrderByIdAsc(dictionarySet)) {
                final var metadata = resolveGhContractMetadata(domain);
                if (metadata == null) {
                    continue;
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
                    DomainPhysicalTypeSupport.format(
                        domain.getDataType(),
                        domain.getDataLength(),
                        domain.getDataScale()
                    ),
                    domain.getPhysicalType()
                );

                if (
                    Objects.equals(domain.getLogicalName(), expectedLogicalName) &&
                    Objects.equals(domain.getDomainGroup(), metadata.group()) &&
                    Objects.equals(domain.getDomainClassification(), metadata.domainName()) &&
                    Objects.equals(domain.getPhysicalType(), expectedPhysicalType)
                ) {
                    continue;
                }

                applyDomainUpdate(
                    changesBySet,
                    domain,
                    expectedLogicalName,
                    metadata.group(),
                    metadata.domainName(),
                    domain.getDataType(),
                    domain.getDataLength(),
                    domain.getDataScale(),
                    expectedPhysicalType
                );
                updatedCount++;
            }
        }
        return updatedCount;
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

    private void applyDomainUpdate(
        Map<Long, DictionaryChange> changesBySet,
        Domain domain,
        String logicalName,
        @Nullable String domainGroup,
        @Nullable String domainClassification,
        @Nullable String dataType,
        @Nullable Integer dataLength,
        @Nullable Integer dataScale,
        String physicalType
    ) {
        final var dictionarySet = domain.getDictionarySet();
        // 세트당 처음 고칠 때 세트 버전을 올린다(행 수정 전 세트 잠금). 세트 없는 레거시 도메인은 버전 대상이 아니다.
        final var change =
            dictionarySet == null
                ? null
                : changesBySet.computeIfAbsent(dictionarySet.getId(), (setId) ->
                      dictionaryChangeRecorder.begin(dictionarySet, null)
                  );
        final var before = DictionaryEntryStates.domain(domain);
        domain.update(
            logicalName,
            domainGroup,
            domainClassification,
            dataType,
            dataLength,
            dataScale,
            physicalType,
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
    }
}
