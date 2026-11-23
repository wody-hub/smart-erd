/**
 * 줄 단위 3-way 병합 (순수 함수). 공유 초안 원문처럼 "기준 → 내 편집"과 "기준 → 상대 편집"이 갈라진
 * 텍스트를 합친다. 겹치지 않는 변경은 둘 다 반영하고, 겹치는 변경은 내 편집을 우선한다.
 * 어느 한쪽이 기준과 같으면 다른 쪽을 그대로 돌려준다.
 *
 * @param base   마지막으로 동기화한 기준 원문
 * @param local  내 현재 원문
 * @param remote 상대가 바꾼 현재 공유 원문
 * @returns 병합 원문
 */
export function mergeThreeWayText(base: string, local: string, remote: string): string {
  if (local === base) return remote;
  if (remote === base) return local;
  if (local === remote) return local;
  const baseLines = base.split('\n');
  const localHunks = lineHunks(baseLines, local.split('\n'));
  const remoteHunks = lineHunks(baseLines, remote.split('\n'));
  const out: string[] = [];
  let cursor = 0;
  let li = 0;
  let ri = 0;
  while (li < localHunks.length || ri < remoteHunks.length) {
    const l = localHunks[li];
    const r = remoteHunks[ri];
    const next = l && (!r || l.start <= r.start) ? l : r!;
    const fromLocal = next === l;
    // 겹치는 상대 쪽 변경은 버린다(내 편집 우선).
    if (fromLocal) {
      li++;
      while (ri < remoteHunks.length && remoteHunks[ri].start < next.end) ri++;
    } else {
      ri++;
      if (li < localHunks.length && localHunks[li].start < next.end) {
        // 내 변경이 겹치면 상대 변경을 버리고 내 변경을 쓴다.
        continue;
      }
    }
    out.push(...baseLines.slice(cursor, next.start), ...next.lines);
    cursor = Math.max(cursor, next.end);
  }
  out.push(...baseLines.slice(cursor));
  return out.join('\n');
}

/** 기준 대비 변경 구간: 기준 줄 [start, end) 를 lines 로 바꾼다 */
interface Hunk {
  /** 기준 시작 줄 */
  start: number;
  /** 기준 끝 줄 (제외) */
  end: number;
  /** 대체 줄 */
  lines: string[];
}

/**
 * 기준 줄과 대상 줄의 LCS로 변경 구간을 만든다.
 *
 * @param base   기준 줄
 * @param target 대상 줄
 * @returns 변경 구간 (기준 순)
 */
function lineHunks(base: string[], target: string[]): Hunk[] {
  const n = base.length;
  const m = target.length;
  const table: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i][j] =
        base[i] === target[j]
          ? table[i + 1][j + 1] + 1
          : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const hunks: Hunk[] = [];
  let i = 0;
  let j = 0;
  let open: Hunk | null = null;
  const flush = () => {
    if (open) hunks.push(open);
    open = null;
  };
  while (i < n || j < m) {
    if (i < n && j < m && base[i] === target[j]) {
      flush();
      i++;
      j++;
    } else if (j < m && (i >= n || table[i][j + 1] >= table[i + 1][j])) {
      open ??= { start: i, end: i, lines: [] };
      open.lines.push(target[j]);
      j++;
    } else {
      open ??= { start: i, end: i, lines: [] };
      open.end = i + 1;
      i++;
    }
  }
  flush();
  return hunks;
}
