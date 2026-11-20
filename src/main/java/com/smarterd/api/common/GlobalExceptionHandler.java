package com.smarterd.api.common;

import com.smarterd.api.common.dto.ErrorResponse;
import com.smarterd.domain.common.exception.BusinessException;
import com.smarterd.domain.common.exception.ConflictException;
import com.smarterd.domain.common.exception.DomainAccessDeniedException;
import com.smarterd.domain.common.exception.DuplicateException;
import com.smarterd.domain.common.exception.EntityNotFoundException;
import com.smarterd.domain.common.exception.LocalizedException;
import com.smarterd.domain.common.exception.ProtocolTooOldException;
import com.smarterd.domain.common.exception.TooManyRequestsException;
import com.smarterd.domain.common.message.MessageCode;
import java.util.Locale;
import java.util.Objects;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.MessageSource;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.orm.ObjectOptimisticLockingFailureException;
import org.springframework.security.core.AuthenticationException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/**
 * 전역 예외 처리기.
 *
 * <p>컨트롤러에서 발생하는 공통 예외를 잡아 적절한 HTTP 응답으로 변환한다.
 * {@link MessageSource}를 통해 요청 로케일에 맞는 다국어 에러 메시지를 반환한다.</p>
 */
@RestControllerAdvice
@RequiredArgsConstructor
@Slf4j
public class GlobalExceptionHandler {

    /** 다국어 메시지 소스 */
    private final MessageSource messageSource;

    /**
     * {@link LocalizedException} 하위 예외를 처리하여 다국어 에러 메시지를 반환한다.
     *
     * @param ex     다국어 예외
     * @param locale 요청 로케일
     * @return 적절한 HTTP 상태 + 다국어 에러 메시지
     */
    @ExceptionHandler(LocalizedException.class)
    public ResponseEntity<ErrorResponse> handleLocalizedException(LocalizedException ex, Locale locale) {
        final var message = messageSource.getMessage(
            Objects.requireNonNull(ex.getMessageCode()),
            ex.getMessageArgs(),
            locale
        );
        final var body =
            ex instanceof ProtocolTooOldException protocolError
                ? ErrorResponse.protocolTooOld(message, protocolError.getMinEditProtocolVersion())
                : ErrorResponse.of(message);
        return ResponseEntity.status(Objects.requireNonNull(resolveStatus(ex))).body(body);
    }

    /**
     * 유효성 검증 실패를 400 Bad Request로 반환한다.
     *
     * <p>Bean Validation이 {@link MessageSource}를 통해 이미 로케일에 맞게 번역한 메시지를 사용한다.</p>
     *
     * @param ex     유효성 검증 예외
     * @param locale 요청 로케일
     * @return 400 응답 (첫 번째 필드 에러 메시지)
     */
    @ExceptionHandler(MethodArgumentNotValidException.class)
    public ResponseEntity<ErrorResponse> handleValidation(MethodArgumentNotValidException ex, Locale locale) {
        final var message = ex
            .getBindingResult()
            .getFieldErrors()
            .stream()
            .findFirst()
            .map((e) -> e.getField() + ": " + messageSource.getMessage(e, locale))
            .orElseGet(() ->
                ex
                    .getBindingResult()
                    .getGlobalErrors()
                    .stream()
                    .findFirst()
                    .map((error) -> messageSource.getMessage(error, locale))
                    .orElseGet(() ->
                        messageSource.getMessage(
                            Objects.requireNonNull(MessageCode.ERROR_VALIDATION_FAILED.code()),
                            null,
                            locale
                        )
                    )
            );
        return ResponseEntity.badRequest().body(ErrorResponse.of(message));
    }

    /**
     * 행 버전 낙관적 잠금 실패(동시 수정)를 409 Conflict로 반환한다.
     *
     * <p>사전 항목은 세트 버전 잠금으로 같은 세트 쓰기가 직렬화되지만, 세트 잠금을 거치지 않는 경로에서
     * {@code @Version} 충돌이 나면 500 대신 재시도 가능한 409로 알린다.</p>
     *
     * @param ex     낙관적 잠금 실패
     * @param locale 요청 로케일
     * @return 409 응답 (다국어 메시지)
     */
    @ExceptionHandler(ObjectOptimisticLockingFailureException.class)
    public ResponseEntity<ErrorResponse> handleOptimisticLockingFailure(
        ObjectOptimisticLockingFailureException ex,
        Locale locale
    ) {
        log.warn("Optimistic locking conflict: entity={}, id={}", ex.getPersistentClassName(), ex.getIdentifier());
        final var message = messageSource.getMessage(
            Objects.requireNonNull(MessageCode.ERROR_BUSINESS_DICTIONARY_ENTRY_CONCURRENT_UPDATE.code()),
            null,
            locale
        );
        return ResponseEntity.status(HttpStatus.CONFLICT).body(ErrorResponse.of(message));
    }

    /**
     * 인증 실패 예외를 401 Unauthorized로 반환한다.
     *
     * <p>로그인 시 잘못된 자격 증명(BadCredentialsException 포함)으로 발생한
     * {@link AuthenticationException}을 처리한다.</p>
     *
     * @param locale 요청 로케일
     * @return 401 응답 (다국어 인증 실패 메시지)
     */
    @ExceptionHandler(AuthenticationException.class)
    public ResponseEntity<ErrorResponse> handleAuthenticationException(Locale locale) {
        final var message = messageSource.getMessage(
            Objects.requireNonNull(MessageCode.ERROR_AUTH_BAD_CREDENTIALS.code()),
            null,
            locale
        );
        return ResponseEntity.status(HttpStatus.UNAUTHORIZED).body(ErrorResponse.of(message));
    }

    /**
     * 위 핸들러에서 잡히지 않은 예상치 못한 예외를 500 Internal Server Error로 반환한다.
     *
     * <p>내부 구현 정보(스택 트레이스, 클래스명 등)가 클라이언트에 노출되지 않도록
     * 일반적인 메시지만 반환하고, 실제 예외는 서버 로그에 기록한다.</p>
     *
     * @param ex     예상치 못한 예외
     * @param locale 요청 로케일
     * @return 500 응답 (다국어 일반 메시지)
     */
    @ExceptionHandler(Exception.class)
    public ResponseEntity<ErrorResponse> handleUnexpected(Exception ex, Locale locale) {
        log.error("Unexpected error", ex);
        final var message = messageSource.getMessage(
            Objects.requireNonNull(MessageCode.ERROR_UNEXPECTED.code()),
            null,
            locale
        );
        return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).body(ErrorResponse.of(message));
    }

    /**
     * 예외 타입에 따라 HTTP 상태 코드를 결정한다.
     *
     * @param ex 다국어 예외
     * @return HTTP 상태 코드
     */
    private HttpStatus resolveStatus(LocalizedException ex) {
        return switch (ex) {
            case ProtocolTooOldException _ -> HttpStatus.UPGRADE_REQUIRED;
            case EntityNotFoundException _ -> HttpStatus.NOT_FOUND;
            case DomainAccessDeniedException _ -> HttpStatus.FORBIDDEN;
            case DuplicateException _ -> HttpStatus.CONFLICT;
            case ConflictException _ -> HttpStatus.CONFLICT;
            case BusinessException _ -> HttpStatus.BAD_REQUEST;
            case TooManyRequestsException _ -> HttpStatus.TOO_MANY_REQUESTS;
            default -> HttpStatus.INTERNAL_SERVER_ERROR;
        };
    }
}
