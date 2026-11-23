package com.smarterd.domain.diagram.websocket.protocol;

import java.nio.charset.StandardCharsets;

/**
 * lib0 {@code decoding} 모듈의 읽기 전용 커서 (Yjs update v1이 쓰는 부분만).
 *
 * <p>varUint는 7비트 리틀엔디언 연속 인코딩, varInt는 첫 바이트에 부호 비트(0x40)·6비트 값, 문자열은
 * varUint 길이 + UTF-8, {@code any}는 선행 타입 바이트(127~116)로 구분한다. 값이 필요 없는 곳은 건너뛰기만 한다.</p>
 */
final class Lib0Decoder {

    private static final int CONTINUATION = 0x80;
    private static final int BITS7 = 0x7F;
    private static final int MAX_ANY_DEPTH = 512;

    private final byte[] bytes;
    private int position;

    /**
     * @param bytes 읽을 바이트
     */
    Lib0Decoder(byte[] bytes) {
        this.bytes = bytes;
    }

    /**
     * 남은 바이트가 있는지 확인한다.
     *
     * @return 남은 바이트 존재 여부
     */
    boolean hasRemaining() {
        return position < bytes.length;
    }

    /**
     * 부호 없는 1바이트를 읽는다.
     *
     * @return 0~255
     */
    int readUint8() {
        ensure(1);
        return bytes[position++] & 0xFF;
    }

    /**
     * varUint를 읽는다.
     *
     * @return 값 (음수가 아닌 long)
     */
    long readVarUint() {
        var value = 0L;
        var shift = 0;
        while (true) {
            final var b = readUint8();
            value |= (long) (b & BITS7) << shift;
            if ((b & CONTINUATION) == 0) {
                return value;
            }
            shift += 7;
            if (shift > 56) {
                throw new MalformedYjsUpdateException("varUint too long");
            }
        }
    }

    /**
     * varInt(부호 있는 정수)를 건너뛴다.
     */
    void skipVarInt() {
        var b = readUint8();
        while ((b & CONTINUATION) != 0) {
            b = readUint8();
        }
    }

    /**
     * varUint 길이 접두 바이트열을 건너뛴다.
     */
    void skipVarUint8Array() {
        skip(readLength());
    }

    /**
     * varString을 건너뛴다.
     */
    void skipVarString() {
        skipVarUint8Array();
    }

    /**
     * varString을 읽어 UTF-16 코드 유닛 수(Yjs의 {@code string.length}, 즉 ContentString의 struct 길이)를 돌려준다.
     *
     * @return UTF-16 코드 유닛 수
     */
    int readVarStringUtf16Length() {
        final var length = readLength();
        ensure(length);
        final var text = new String(bytes, position, length, StandardCharsets.UTF_8);
        position += length;
        return text.length();
    }

    /**
     * lib0 {@code any} 값 하나를 건너뛴다.
     */
    void skipAny() {
        skipAny(0);
    }

    /**
     * lib0 {@code any} 값 하나를 건너뛴다.
     *
     * @param depth 현재 중첩 깊이
     */
    private void skipAny(int depth) {
        if (depth > MAX_ANY_DEPTH) {
            throw new MalformedYjsUpdateException("any nesting too deep");
        }
        final var type = readUint8();
        switch (type) {
            case 127, 126, 121, 120 -> {
                // undefined, null, false, true: 값 바이트 없음
            }
            case 125 -> skipVarInt();
            case 124 -> skip(4);
            case 123, 122 -> skip(8);
            case 119 -> skipVarString();
            case 118 -> {
                final var entries = readLength();
                for (var i = 0; i < entries; i++) {
                    skipVarString();
                    skipAny(depth + 1);
                }
            }
            case 117 -> {
                final var items = readLength();
                for (var i = 0; i < items; i++) {
                    skipAny(depth + 1);
                }
            }
            case 116 -> skipVarUint8Array();
            default -> throw new MalformedYjsUpdateException("unknown any type " + type);
        }
    }

    /**
     * 길이 varUint를 읽어 남은 바이트 안에 드는 int로 돌려준다.
     *
     * @return 길이
     */
    int readLength() {
        final var length = readVarUint();
        if (length > bytes.length - position) {
            throw new MalformedYjsUpdateException("length exceeds remaining bytes");
        }
        return (int) length;
    }

    /**
     * 바이트를 건너뛴다.
     *
     * @param count 건너뛸 바이트 수
     */
    private void skip(int count) {
        ensure(count);
        position += count;
    }

    /**
     * 남은 바이트가 충분한지 확인한다.
     *
     * @param count 필요한 바이트 수
     */
    private void ensure(int count) {
        if (count < 0 || count > bytes.length - position) {
            throw new MalformedYjsUpdateException("unexpected end of update");
        }
    }
}
