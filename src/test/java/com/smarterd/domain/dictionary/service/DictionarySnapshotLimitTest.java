package com.smarterd.domain.dictionary.service;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smarterd.domain.common.exception.BusinessException;
import com.smarterd.domain.common.message.MessageCode;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * 스냅샷은 부분 결과를 내지 않는다. 목록 하나라도 상한을 넘으면 400이다.
 */
class DictionarySnapshotLimitTest {

    @Test
    void anyListOverLimitIsRejected() {
        assertThatThrownBy(() -> DictionarySnapshotService.verifyWithinLimit(List.of(0L, 0L, 3L, 0L), 2))
            .isInstanceOf(BusinessException.class)
            .extracting("messageCode")
            .isEqualTo(MessageCode.ERROR_BUSINESS_DICTIONARY_SNAPSHOT_TOO_LARGE.code());
    }

    @Test
    void listsAtLimitAreAccepted() {
        assertThatCode(() ->
            DictionarySnapshotService.verifyWithinLimit(List.of(2L, 2L, 2L, 2L), 2)
        ).doesNotThrowAnyException();
    }
}
