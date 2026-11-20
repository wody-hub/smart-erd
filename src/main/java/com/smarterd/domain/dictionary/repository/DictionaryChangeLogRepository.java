package com.smarterd.domain.dictionary.repository;

import com.smarterd.domain.dictionary.entity.DictionaryChangeLog;
import org.springframework.data.jpa.repository.JpaRepository;

/**
 * 사전 변경 로그 레포지토리 (추가 전용).
 */
public interface DictionaryChangeLogRepository extends JpaRepository<DictionaryChangeLog, Long> {}
