package com.smarterd.domain.diagram.websocket.protocol;

import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;

/**
 * lib0 {@code decoding} 모듈의 읽기 전용 커서 (Yjs update v1이 쓰는 부분만).
 *
 * <p>varUint는 7비트 리틀엔디언 연속 인코딩, varInt는 첫 바이트에 부호 비트(0x40)·6비트 값, 문자열은
 * varUint 길이 + UTF-8, {@code any}는 선행 타입 바이트(127~116)로 구분한다. 값이 필요 없는 곳은 건너뛰기만 한다.
 * 손상된 UTF-8은 해석 불가로 본다(치환하지 않는다). 중첩 {@code any}는 스택 없이 반복으로 건너뛰므로 깊이 제한이 없다.</p>
 */
final class Lib0Decoder {

    private static final int CONTINUATION = 0x80;
    private static final int BITS7 = 0x7F;
    private static final char REPLACEMENT_CHARACTER = '�';

    private final byte[] bytes;
    private int position;
    private boolean lastStringStartsWithReplacement;
    private boolean lastStringEndsWithReplacement;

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
     * varString을 건너뛴다 (내용은 검사하지 않는다 — 키·parent 이름 등 길이에 영향 없는 곳).
     */
    void skipVarString() {
        skipVarUint8Array();
    }

    /**
     * varString을 엄격한 UTF-8로 읽는다.
     *
     * @return 문자열
     */
    String readVarString() {
        final var length = readLength();
        final var decoder = StandardCharsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT);
        try {
            final var text = decoder.decode(ByteBuffer.wrap(bytes, position, length)).toString();
            position += length;
            return text;
        } catch (CharacterCodingException e) {
            throw new MalformedYjsUpdateException("invalid UTF-8 string");
        }
    }

    /**
     * ContentString을 읽어 UTF-16 코드 유닛 수(Yjs의 {@code string.length}, 즉 struct 길이)를 돌려준다.
     * 경계가 U+FFFD인지도 기록한다({@link #lastStringStartsWithReplacement()}, {@link #lastStringEndsWithReplacement()}).
     *
     * @return UTF-16 코드 유닛 수
     */
    int readVarStringUtf16Length() {
        final var text = readVarString();
        lastStringStartsWithReplacement = !text.isEmpty() && text.charAt(0) == REPLACEMENT_CHARACTER;
        lastStringEndsWithReplacement = !text.isEmpty() && text.charAt(text.length() - 1) == REPLACEMENT_CHARACTER;
        return text.length();
    }

    /**
     * 마지막으로 읽은 ContentString이 U+FFFD로 시작하는지.
     *
     * @return 시작하면 true
     */
    boolean lastStringStartsWithReplacement() {
        return lastStringStartsWithReplacement;
    }

    /**
     * 마지막으로 읽은 ContentString이 U+FFFD로 끝나는지.
     *
     * @return 끝나면 true
     */
    boolean lastStringEndsWithReplacement() {
        return lastStringEndsWithReplacement;
    }

    /**
     * lib0 {@code any} 값 하나를 건너뛴다. 객체·배열은 명시적 작업 목록으로 반복 처리한다(재귀 없음).
     */
    void skipAny() {
        final var pending = new ArrayDeque<long[]>();
        var remaining = 1L;
        var inObject = false;
        while (true) {
            if (remaining == 0) {
                if (pending.isEmpty()) {
                    return;
                }
                final var frame = pending.pop();
                remaining = frame[0];
                inObject = frame[1] == 1;
                continue;
            }
            remaining--;
            if (inObject) {
                skipVarString();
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
                case 118, 117 -> {
                    pending.push(new long[] { remaining, inObject ? 1 : 0 });
                    remaining = readLength();
                    inObject = type == 118;
                }
                case 116 -> skipVarUint8Array();
                default -> throw new MalformedYjsUpdateException("unknown any type " + type);
            }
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
