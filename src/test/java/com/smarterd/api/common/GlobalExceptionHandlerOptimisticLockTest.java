package com.smarterd.api.common;

import static org.assertj.core.api.Assertions.assertThat;

import com.smarterd.domain.dictionary.entity.Term;
import java.util.Locale;
import org.junit.jupiter.api.Test;
import org.springframework.context.support.ResourceBundleMessageSource;
import org.springframework.http.HttpStatus;
import org.springframework.orm.ObjectOptimisticLockingFailureException;

/**
 * 행 버전 낙관적 잠금 실패가 500이 아니라 409(다국어 메시지)로 응답되는지 검증한다.
 */
class GlobalExceptionHandlerOptimisticLockTest {

    @Test
    void optimisticLockFailureMapsToConflict() {
        final var messageSource = new ResourceBundleMessageSource();
        messageSource.setBasenames("i18n/messages");
        messageSource.setDefaultEncoding("UTF-8");
        messageSource.setFallbackToSystemLocale(false);
        final var handler = new GlobalExceptionHandler(messageSource);

        final var response = handler.handleOptimisticLockingFailure(
            new ObjectOptimisticLockingFailureException(Term.class, 42L),
            Locale.ENGLISH
        );

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().error()).contains("changed at the same time");
    }
}
