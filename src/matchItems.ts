type Pair = [a: number, b: number];

// The longest run of `pairs`, sorted by `a`, whose `b` increases.
const findIncreasing = (pairs: Pair[]): Pair[] => {
  // `ends[n]` is the pair that a run of `n + 1` pairs can end with, the lowest `b`.
  const ends: number[] = [];
  const previous: number[] = [];
  pairs.forEach(([, b], i) => {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[ends[middle]!]![1] < b) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    previous[i] = low ? ends[low - 1]! : -1;
    ends[low] = i;
  });
  const result: Pair[] = [];
  for (let i = ends.length ? ends[ends.length - 1]! : -1; i >= 0; ) {
    result.push(pairs[i]!);
    i = previous[i]!;
  }
  return result.reverse();
};

// Finds the items that `b` keeps from `a`, as pairs of their indices.
export const matchItems = (a: unknown[], b: unknown[]): Pair[] => {
  const unchangedStart: Pair[] = [];
  let start = 0;
  while (
    start < a.length &&
    start < b.length &&
    Object.is(a[start], b[start])
  ) {
    unchangedStart.push([start, start]);
    ++start;
  }
  let aEnd = a.length;
  let bEnd = b.length;
  while (aEnd > start && bEnd > start && Object.is(a[aEnd - 1], b[bEnd - 1])) {
    --aEnd;
    --bEnd;
  }
  // Of equal items, the first one in `a` is the first one in `b`, and so on.
  const bIndicesByItem = new Map<unknown, number[]>();
  for (let j = bEnd - 1; j >= start; --j) {
    const indices = bIndicesByItem.get(b[j]);
    if (indices) {
      indices.push(j);
    } else {
      bIndicesByItem.set(b[j], [j]);
    }
  }
  const candidates: Pair[] = [];
  for (let i = start; i < aEnd; ++i) {
    const j = bIndicesByItem.get(a[i])?.pop();
    // A `Map` has the same key for 0 and -0.
    if (j !== undefined && Object.is(a[i], b[j])) {
      candidates.push([i, j]);
    }
  }
  const pairs = [...unchangedStart, ...findIncreasing(candidates)];
  for (let i = aEnd; i < a.length; ++i) {
    pairs.push([i, i - aEnd + bEnd]);
  }
  return pairs;
};
