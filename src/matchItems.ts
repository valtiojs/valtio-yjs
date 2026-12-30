type Pair = [a: number, b: number];

const MAX_STEPS = 1_000_000;

// `pairs` are sorted by `a`. Finds the most of them whose `b` grows too.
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

const findUniquePairs = (a: unknown[], b: unknown[]): Pair[] => {
  const getUnique = (items: unknown[]) => {
    const indices = new Map<unknown, number>();
    items.forEach((item, i) => indices.set(item, indices.has(item) ? -1 : i));
    return indices;
  };
  const bIndices = getUnique(b);
  const pairs: Pair[] = [];
  getUnique(a).forEach((i, item) => {
    const j = bIndices.get(item) ?? -1;
    // A `Map` has the same key for 0 and -0.
    if (i >= 0 && j >= 0 && Object.is(a[i], b[j])) {
      pairs.push([i, j]);
    }
  });
  return pairs;
};

const findUnmoved = (a: unknown[], b: unknown[]): Pair[] => {
  const pairs: Pair[] = [];
  for (let i = 0; i < a.length && i < b.length; ++i) {
    if (Object.is(a[i], b[i])) {
      pairs.push([i, i]);
    }
  }
  return pairs;
};

// The O(NP) algorithm of Wu, Manber, Myers and Miller. `a` isn't longer than `b`.
// Its steps grow with the number of edits. Returns undefined if there are too many.
const findLongestCommon = (a: unknown[], b: unknown[]): Pair[] | undefined => {
  type Run = {
    i: number;
    j: number;
    length: number;
    previous: Run | undefined;
  };
  // For each diagonal `j - i`, the furthest `j` so far and the last run before it.
  const ends = new Map<number, number>();
  const runs = new Map<number, Run | undefined>();
  const follow = (diagonal: number) => {
    const fromLeft = (ends.get(diagonal - 1) ?? -1) + 1;
    const fromAbove = ends.get(diagonal + 1) ?? -1;
    const start = Math.max(fromLeft, fromAbove);
    let end = start;
    while (
      end - diagonal < a.length &&
      end < b.length &&
      Object.is(a[end - diagonal], b[end])
    ) {
      ++end;
    }
    const previous = runs.get(diagonal + (fromLeft > fromAbove ? -1 : 1));
    ends.set(diagonal, end);
    runs.set(
      diagonal,
      end > start
        ? { i: start - diagonal, j: start, length: end - start, previous }
        : previous,
    );
  };
  const last = b.length - a.length;
  let steps = 0;
  for (let p = 0; ends.get(last) !== b.length; ++p) {
    steps += last + 2 * p + 1;
    if (steps > MAX_STEPS) {
      return undefined;
    }
    for (let diagonal = -p; diagonal < last; ++diagonal) {
      follow(diagonal);
    }
    for (let diagonal = last + p; diagonal >= last; --diagonal) {
      follow(diagonal);
    }
  }
  const pairs: Pair[] = [];
  for (let run = runs.get(last); run; run = run.previous) {
    for (let n = run.length - 1; n >= 0; --n) {
      pairs.push([run.i + n, run.j + n]);
    }
  }
  return pairs.reverse();
};

// Most of the items can be repeated ones.
const matchRepeated = (a: unknown[], b: unknown[]): Pair[] => {
  const getIndices = (items: unknown[], others: unknown[]) => {
    const values = new Set(others);
    return [...items.keys()].filter((i) => values.has(items[i]));
  };
  const aIndices = getIndices(a, b);
  const bIndices = getIndices(b, a);
  const aItems = aIndices.map((i) => a[i]);
  const bItems = bIndices.map((j) => b[j]);
  const pairs =
    aItems.length <= bItems.length
      ? findLongestCommon(aItems, bItems)
      : findLongestCommon(bItems, aItems)?.map(([j, i]): Pair => [i, j]);
  return (
    pairs?.map(([i, j]): Pair => [aIndices[i]!, bIndices[j]!]) ??
    findUnmoved(a, b)
  );
};

// Pairs up equal items, in the order of both arrays.
export const matchItems = (a: unknown[], b: unknown[]): Pair[] => {
  let start = 0;
  while (
    start < a.length &&
    start < b.length &&
    Object.is(a[start], b[start])
  ) {
    ++start;
  }
  let aEnd = a.length;
  let bEnd = b.length;
  while (aEnd > start && bEnd > start && Object.is(a[aEnd - 1], b[bEnd - 1])) {
    --aEnd;
    --bEnd;
  }
  const result: Pair[] = [];
  for (let i = 0; i < start; ++i) {
    result.push([i, i]);
  }
  let aStart = start;
  let bStart = start;
  for (const [i, j] of [
    ...findIncreasing(
      findUniquePairs(a.slice(start, aEnd), b.slice(start, bEnd)),
    ),
    [aEnd - start, bEnd - start] as const,
  ]) {
    matchRepeated(
      a.slice(aStart, start + i),
      b.slice(bStart, start + j),
    ).forEach((pair) => result.push([aStart + pair[0], bStart + pair[1]]));
    if (start + i < aEnd) {
      result.push([start + i, start + j]);
    }
    aStart = start + i + 1;
    bStart = start + j + 1;
  }
  for (let i = aEnd, j = bEnd; i < a.length; ) {
    result.push([i++, j++]);
  }
  // Among repeated items, the likely edit is the one that moves none.
  const unmoved = findUnmoved(a, b);
  return unmoved.length < result.length ? result : unmoved;
};
