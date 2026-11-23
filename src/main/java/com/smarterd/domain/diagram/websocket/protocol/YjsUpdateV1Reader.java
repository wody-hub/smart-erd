package com.smarterd.domain.diagram.websocket.protocol;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.smarterd.domain.diagram.websocket.protocol.YjsUpdateCoverage.ClockRange;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.NavigableMap;
import java.util.Optional;
import java.util.TreeMap;

/**
 * Yjs update v1 바이트에서 {@link YjsUpdateCoverage}를 읽는다 (서버에 Yjs 엔진 없이 헤더·content 길이만 해석).
 *
 * <p>형식(yjs {@code readClientsStructRefs} / {@code readDeleteSet}, UpdateDecoderV1):
 * <pre>
 * numClients; per client: numStructs, client, startClock, structs...
 *   struct: info(uint8). info&amp;31 == 0 → GC(len), == 10 → Skip(len), 그 외 Item:
 *     [origin(client,clock) if info&amp;0x80] [rightOrigin if info&amp;0x40]
 *     [origin·rightOrigin 모두 없을 때: parentInfo varUint; 1이면 parent key string, 아니면 parent ID;
 *       info&amp;0x20이면 parentSub string]
 *     content (info&amp;31): 1 Deleted(len) · 2 JSON(len, strings) · 3 Binary · 4 String · 5 Embed(json)
 *       · 6 Format(key, json) · 7 Type(typeRef[, key]) · 8 Any(len, any...) · 9 Doc(guid, any)
 * deleteSet: numClients; per client: client, numRanges, (clock, len)...
 * </pre>
 * struct 길이는 Yjs {@code content.getLength()}와 같다: Deleted/JSON/Any는 len, String은 UTF-16 길이, 나머지는 1.
 * 입력이 정확히 끝까지 소비되지 않으면 해석 불가로 본다.</p>
 */
public final class YjsUpdateV1Reader {

    private static final int STRUCT_TYPE_MASK = 0x1F;
    private static final int HAS_ORIGIN = 0x80;
    private static final int HAS_RIGHT_ORIGIN = 0x40;
    private static final int HAS_PARENT_SUB = 0x20;
    private static final int STRUCT_GC = 0;
    private static final int STRUCT_SKIP = 10;
    private static final int CONTENT_STRING = 4;
    private static final int TYPE_REF_XML_ELEMENT = 3;
    private static final int TYPE_REF_XML_HOOK = 5;
    private static final int TYPE_REF_MAX = 6;
    private static final String JSON_UNDEFINED = "undefined";
    private static final ObjectMapper JSON = new ObjectMapper();

    /**
     * 유틸리티 클래스 인스턴스화를 방지한다.
     */
    private YjsUpdateV1Reader() {}

    /**
     * update v1 바이트를 해석한다.
     *
     * @param update Yjs update v1 바이트
     * @return 해석 결과. 형식이 맞지 않거나 끝까지 소비되지 않으면 빈 Optional
     */
    public static Optional<YjsUpdateCoverage> read(byte[] update) {
        if (update == null || update.length == 0) {
            return Optional.empty();
        }
        try {
            final var in = new Lib0Decoder(update);
            final var strings = new HashMap<Long, NavigableMap<Long, String>>();
            final var structs = readStructs(in, strings);
            final var deletes = readDeleteSet(in);
            if (in.hasRemaining()) {
                return Optional.empty();
            }
            return Optional.of(
                new YjsUpdateCoverage(
                    YjsUpdateCoverage.merge(structs),
                    YjsUpdateCoverage.merge(deletes),
                    Map.copyOf(strings)
                )
            );
        } catch (MalformedYjsUpdateException e) {
            return Optional.empty();
        }
    }

    /**
     * 클라이언트별 struct 블록을 읽어 Skip을 제외한 구간을 모은다.
     *
     * @param in 디코더
     * @param strings ContentString 내용을 모을 맵 (클라이언트 ID → 시작 clock → 문자열)
     * @return 클라이언트 ID → 구간
     */
    private static Map<Long, List<ClockRange>> readStructs(
        Lib0Decoder in,
        Map<Long, NavigableMap<Long, String>> strings
    ) {
        final var structs = new HashMap<Long, List<ClockRange>>();
        final var numClients = in.readLength();
        for (var i = 0; i < numClients; i++) {
            final var numStructs = in.readLength();
            final var client = in.readVarUint();
            var clock = in.readVarUint();
            final var ranges = structs.computeIfAbsent(client, (k) -> new ArrayList<>());
            for (var j = 0; j < numStructs; j++) {
                final var info = in.readUint8();
                final var kind = info & STRUCT_TYPE_MASK;
                final long length;
                if (kind == STRUCT_GC || kind == STRUCT_SKIP) {
                    length = in.readVarUint();
                } else if (kind == CONTENT_STRING) {
                    final var text = readItemString(in, info);
                    strings.computeIfAbsent(client, (k) -> new TreeMap<>()).put(clock, text);
                    length = text.length();
                } else {
                    length = readItem(in, info);
                }
                if (kind != STRUCT_SKIP) {
                    ranges.add(new ClockRange(clock, clock + length));
                }
                clock += length;
            }
        }
        return structs;
    }

    /**
     * Item struct의 헤더와 content를 소비하고 struct 길이를 돌려준다.
     *
     * @param in 디코더
     * @param info struct info 바이트
     * @return struct 길이 (clock 증가량)
     */
    private static long readItem(Lib0Decoder in, int info) {
        readItemHeader(in, info);
        return readContentLength(in, info & STRUCT_TYPE_MASK);
    }

    /**
     * ContentString Item의 헤더와 문자열을 소비하고 문자열을 돌려준다 (struct 길이는 UTF-16 코드 유닛 수).
     *
     * @param in 디코더
     * @param info struct info 바이트
     * @return 문자열
     */
    private static String readItemString(Lib0Decoder in, int info) {
        readItemHeader(in, info);
        return in.readVarString();
    }

    /**
     * Item struct의 헤더(origin·rightOrigin·parent·parentSub)를 소비한다.
     *
     * @param in 디코더
     * @param info struct info 바이트
     */
    private static void readItemHeader(Lib0Decoder in, int info) {
        final var hasOrigin = (info & HAS_ORIGIN) != 0;
        final var hasRightOrigin = (info & HAS_RIGHT_ORIGIN) != 0;
        if (hasOrigin) {
            skipId(in);
        }
        if (hasRightOrigin) {
            skipId(in);
        }
        if (!hasOrigin && !hasRightOrigin) {
            if (in.readVarUint() == 1) {
                in.skipVarString();
            } else {
                skipId(in);
            }
            if ((info & HAS_PARENT_SUB) != 0) {
                in.skipVarString();
            }
        }
    }

    /**
     * content를 소비하고 Yjs {@code content.getLength()}에 해당하는 길이를 돌려준다.
     *
     * @param in 디코더
     * @param contentRef content 종류 (info 하위 5비트)
     * @return content 길이
     */
    private static long readContentLength(Lib0Decoder in, int contentRef) {
        return switch (contentRef) {
            case 1 -> in.readVarUint();
            case 2 -> {
                final var count = in.readLength();
                for (var i = 0; i < count; i++) {
                    final var text = in.readVarString();
                    if (!JSON_UNDEFINED.equals(text)) {
                        requireJson(text);
                    }
                }
                yield count;
            }
            case 3 -> {
                in.skipVarUint8Array();
                yield 1L;
            }
            case 4 -> in.readVarString().length();
            case 5 -> {
                requireJson(in.readVarString());
                yield 1L;
            }
            case 6 -> {
                in.skipVarString();
                requireJson(in.readVarString());
                yield 1L;
            }
            case 7 -> {
                final var typeRef = in.readVarUint();
                if (typeRef > TYPE_REF_MAX) {
                    throw new MalformedYjsUpdateException("unknown type ref " + typeRef);
                }
                if (typeRef == TYPE_REF_XML_ELEMENT || typeRef == TYPE_REF_XML_HOOK) {
                    in.skipVarString();
                }
                yield 1L;
            }
            case 8 -> {
                final var count = in.readLength();
                for (var i = 0; i < count; i++) {
                    in.skipAny();
                }
                yield count;
            }
            case 9 -> {
                in.skipVarString();
                in.skipAny();
                yield 1L;
            }
            default -> throw new MalformedYjsUpdateException("unknown content ref " + contentRef);
        };
    }

    /**
     * Yjs가 {@code JSON.parse}하는 문자열이 JSON인지 확인한다. 아니면 그 프레임은 해석 불가로 보존된다.
     *
     * @param text 검사할 문자열
     */
    private static void requireJson(String text) {
        try {
            JSON.readTree(text);
        } catch (JsonProcessingException e) {
            throw new MalformedYjsUpdateException("invalid JSON content");
        }
    }

    /**
     * 삭제 집합을 읽는다.
     *
     * @param in 디코더
     * @return 클라이언트 ID → 삭제 구간
     */
    private static Map<Long, List<ClockRange>> readDeleteSet(Lib0Decoder in) {
        final var deletes = new HashMap<Long, List<ClockRange>>();
        final var numClients = in.readLength();
        for (var i = 0; i < numClients; i++) {
            final var client = in.readVarUint();
            final var numRanges = in.readLength();
            final var ranges = deletes.computeIfAbsent(client, (k) -> new ArrayList<>());
            for (var j = 0; j < numRanges; j++) {
                final var clock = in.readVarUint();
                final var length = in.readVarUint();
                ranges.add(new ClockRange(clock, clock + length));
            }
        }
        return deletes;
    }

    /**
     * (client, clock) ID 하나를 건너뛴다.
     *
     * @param in 디코더
     */
    private static void skipId(Lib0Decoder in) {
        in.readVarUint();
        in.readVarUint();
    }
}
