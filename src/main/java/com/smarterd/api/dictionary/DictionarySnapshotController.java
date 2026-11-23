package com.smarterd.api.dictionary;

import com.smarterd.api.dictionary.dto.DictionarySnapshotResponse;
import com.smarterd.domain.dictionary.service.DictionarySnapshot;
import com.smarterd.domain.dictionary.service.DictionarySnapshotService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.lang.Nullable;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 사전 세트 복합 스냅샷 API (읽기 시점 투영의 입력).
 */
@Tag(name = "Dictionary Snapshot", description = "사전 세트 복합 스냅샷 (버전 + 용어/도메인/단어/폐기 용어)")
@RestController
@RequestMapping("/api/teams/{teamId}/dictionary-sets/{setId}/snapshot")
@RequiredArgsConstructor
public class DictionarySnapshotController {

    /** 약한 ETag 접두사 */
    private static final String WEAK_ETAG_PREFIX = "W/";

    /** 모든 ETag와 일치하는 If-None-Match 값 */
    private static final String ANY_ETAG = "*";

    private final DictionarySnapshotService snapshotService;

    /**
     * 사전 세트 스냅샷을 조회한다. {@code If-None-Match}가 현재 ETag와 같으면 버전만 확인하고 304를 돌려준다.
     *
     * @param jwt         인증된 JWT 토큰
     * @param teamId      팀 ID
     * @param setId       사전 세트 ID
     * @param ifNoneMatch 조건부 조회 헤더 (선택)
     * @return 200 + 스냅샷, 또는 304
     */
    @Operation(
        summary = "사전 세트 스냅샷 조회",
        description = "세트 버전과 용어·도메인·단어·폐기 용어 전체를 한 DB 시점으로 반환한다. 페이지 없음. " +
            "약한 ETag W/\"{setId}:{version}:{projectionSchema}\", If-None-Match 약한 비교 일치 시 304. 팀 멤버만 가능."
    )
    @ApiResponse(responseCode = "200", description = "조회 성공")
    @ApiResponse(responseCode = "304", description = "변경 없음 (If-None-Match 일치)", content = @Content)
    @ApiResponse(responseCode = "400", description = "목록 상한 초과", content = @Content)
    @ApiResponse(responseCode = "403", description = "팀 미소속", content = @Content)
    @ApiResponse(responseCode = "404", description = "팀 또는 세트 없음", content = @Content)
    @GetMapping
    public ResponseEntity<DictionarySnapshotResponse> getSnapshot(
        @AuthenticationPrincipal Jwt jwt,
        @Parameter(description = "팀 ID") @PathVariable Long teamId,
        @Parameter(description = "사전 세트 ID") @PathVariable Long setId,
        @Parameter(description = "이전 응답의 ETag (선택)") @RequestHeader(
            value = HttpHeaders.IF_NONE_MATCH,
            required = false
        ) @Nullable String ifNoneMatch
    ) {
        if (ifNoneMatch != null) {
            final var current = DictionarySnapshot.etag(
                setId,
                snapshotService.getVersion(jwt.getSubject(), teamId, setId),
                DictionarySnapshotService.PROJECTION_SCHEMA
            );
            if (matches(ifNoneMatch, current)) {
                return ResponseEntity.status(HttpStatus.NOT_MODIFIED)
                    .eTag(current)
                    .cacheControl(CacheControl.noCache())
                    .build();
            }
        }
        final var snapshot = snapshotService.getSnapshot(jwt.getSubject(), teamId, setId);
        return ResponseEntity.ok()
            .eTag(DictionarySnapshot.etag(snapshot.setId(), snapshot.version(), snapshot.projectionSchema()))
            .cacheControl(CacheControl.noCache())
            .body(DictionarySnapshotResponse.from(snapshot));
    }

    /**
     * If-None-Match 값 중 하나가 현재 ETag와 약한 비교로 같은지 확인한다(RFC 9110: {@code W/} 접두사를 무시하고 비교).
     *
     * @param ifNoneMatch 요청 헤더 값
     * @param current     현재 ETag (약한 ETag)
     * @return 일치하면 true
     */
    private static boolean matches(String ifNoneMatch, String current) {
        final var currentOpaque = stripWeakPrefix(current);
        for (final var candidate : ifNoneMatch.split(",")) {
            final var tag = stripWeakPrefix(candidate.trim());
            if (ANY_ETAG.equals(tag) || currentOpaque.equals(tag)) {
                return true;
            }
        }
        return false;
    }

    /**
     * 약한 ETag 접두사를 뗀다.
     *
     * @param tag ETag
     * @return 따옴표 포함 opaque-tag
     */
    private static String stripWeakPrefix(String tag) {
        return tag.startsWith(WEAK_ETAG_PREFIX) ? tag.substring(WEAK_ETAG_PREFIX.length()) : tag;
    }
}
