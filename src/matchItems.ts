type Pair = [a: number, b: number];

const MAX_TABLE_SIZE = 1_000_000;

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

const findLongestCommon = (a: unknown[], b: unknown[]): Pair[] => {
  const width = b.length + 1;
  const lengths = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; --i) {
    for (let j = b.length - 1; j >= 0; --j) {
      lengths[i * width + j] = Object.is(a[i], b[j])
        ? lengths[(i + 1) * width + j + 1]! + 1
        : Math.max(lengths[(i + 1) * width + j]!, lengths[i * width + j + 1]!);
    }
  }
  const pairs: Pair[] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (Object.is(a[i], b[j])) {
      pairs.push([i++, j++]);
    } else if (lengths[(i + 1) * width + j]! >= lengths[i * width + j + 1]!) {
      ++i;
    } else {
      ++j;
    }
  }
  return pairs;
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
  const addPairs = (i0: number, i1: number, j0: number, j1: number) => {
    if ((i1 - i0) * (j1 - j0) <= MAX_TABLE_SIZE) {
      findLongestCommon(a.slice(i0, i1), b.slice(j0, j1)).forEach(([i, j]) =>
        result.push([i0 + i, j0 + j]),
      );
    }
  };
  let i0 = start;
  let j0 = start;
  for (const [i, j] of findIncreasing(
    findUniquePairs(a.slice(start, aEnd), b.slice(start, bEnd)),
  )) {
    addPairs(i0, start + i, j0, start + j);
    result.push([start + i, start + j]);
    i0 = start + i + 1;
    j0 = start + j + 1;
  }
  addPairs(i0, aEnd, j0, bEnd);
  for (let i = aEnd, j = bEnd; i < a.length; ) {
    result.push([i++, j++]);
  }
  // Among repeated items, the likely edit is the one that moves none.
  const unmoved = findUnmoved(a, b);
  return unmoved.length < result.length ? result : unmoved;
};
