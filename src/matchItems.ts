type Pair = [a: number, b: number];

const same = (x: unknown, y: unknown) => x === y || (x !== x && y !== y);

// The longest run of pairs whose `b` grows too, for pairs sorted by `a`.
const longestIncreasing = (pairs: Pair[]): Pair[] => {
  const tails: number[] = [];
  const prev: number[] = [];
  pairs.forEach(([, b], i) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]!]![1] < b) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    prev[i] = lo ? tails[lo - 1]! : -1;
    tails[lo] = i;
  });
  const result: Pair[] = [];
  for (let i = tails.length ? tails[tails.length - 1]! : -1; i >= 0; ) {
    result.push(pairs[i]!);
    i = prev[i]!;
  }
  return result.reverse();
};

// The items that are in both lists exactly once.
const findUniquePairs = (
  a: unknown[],
  b: unknown[],
  [a0, a1, b0, b1]: [number, number, number, number],
): Pair[] => {
  const seen = new Map<unknown, { a: number; b: number }>();
  for (let i = a0; i < a1; i++) {
    const entry = seen.get(a[i]);
    seen.set(a[i], { a: entry ? -1 : i, b: -1 });
  }
  for (let j = b0; j < b1; j++) {
    const entry = seen.get(b[j]);
    if (entry) {
      entry.b = entry.b === -1 ? j : -2;
    }
  }
  const pairs: Pair[] = [];
  seen.forEach((entry) => {
    if (entry.a >= 0 && entry.b >= 0) {
      pairs.push([entry.a, entry.b]);
    }
  });
  return pairs.sort((x, y) => x[0] - y[0]);
};

const longestCommon = (
  a: unknown[],
  b: unknown[],
  [a0, a1, b0, b1]: [number, number, number, number],
): Pair[] => {
  const n = a1 - a0;
  const m = b1 - b0;
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = same(a[a0 + i], b[b0 + j])
        ? table[(i + 1) * width + j + 1]! + 1
        : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  const pairs: Pair[] = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (same(a[a0 + i], b[b0 + j])) {
      pairs.push([a0 + i++, b0 + j++]);
    } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) {
      i++;
    } else {
      j++;
    }
  }
  return pairs;
};

// Pairs up the items that `a` and `b` have in the same order.
export const matchItems = (a: unknown[], b: unknown[]): Pair[] => {
  const result: Pair[] = [];
  const visit = (a0: number, a1: number, b0: number, b1: number) => {
    while (a0 < a1 && b0 < b1 && same(a[a0], b[b0])) {
      result.push([a0++, b0++]);
    }
    const tail: Pair[] = [];
    while (a0 < a1 && b0 < b1 && same(a[a1 - 1], b[b1 - 1])) {
      tail.push([--a1, --b1]);
    }
    if (a0 < a1 && b0 < b1) {
      const anchors = longestIncreasing(
        findUniquePairs(a, b, [a0, a1, b0, b1]),
      );
      if (anchors.length) {
        let i = a0;
        let j = b0;
        anchors.forEach(([ai, bi]) => {
          visit(i, ai, j, bi);
          result.push([ai, bi]);
          i = ai + 1;
          j = bi + 1;
        });
        visit(i, a1, j, b1);
      } else if ((a1 - a0) * (b1 - b0) <= 1_000_000) {
        result.push(...longestCommon(a, b, [a0, a1, b0, b1]));
      }
    }
    while (tail.length) {
      result.push(tail.pop()!);
    }
  };
  visit(0, a.length, 0, b.length);
  return result;
};
