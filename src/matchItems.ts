type Pair = [a: number, b: number];

// More edits than this are matched in parts, which bounds the time and memory.
const MAX_EDITS = 500;

// Follows Myers' "An O(ND) Difference Algorithm" from `a[a0]` and `b[b0]`.
const matchPart = (a: unknown[], b: unknown[], a0: number, b0: number) => {
  const aLength = a.length - a0;
  const bLength = b.length - b0;
  // `rows[edits][deletes]` is how many items of `a` these edits get through.
  const rows: number[][] = [];
  const isInsert = (edits: number, deletes: number) => {
    const row = rows[edits - 1]!;
    return (
      deletes === 0 || (deletes < edits && row[deletes - 1]! < row[deletes]!)
    );
  };
  const getStart = (edits: number, deletes: number) => {
    if (edits === 0) {
      return 0;
    }
    return isInsert(edits, deletes)
      ? rows[edits - 1]![deletes]!
      : rows[edits - 1]![deletes - 1]! + 1;
  };
  let end = { edits: 0, deletes: 0, i: 0, j: 0 };
  for (let edits = 0; edits <= MAX_EDITS; ++edits) {
    const row: number[] = [];
    for (let deletes = 0; deletes <= edits; ++deletes) {
      let i = getStart(edits, deletes);
      let j = i + edits - 2 * deletes;
      while (i < aLength && j < bLength && Object.is(a[a0 + i], b[b0 + j])) {
        ++i;
        ++j;
      }
      row.push(i);
      if (i <= aLength && j <= bLength && i + j > end.i + end.j) {
        end = { edits, deletes, i, j };
      }
    }
    rows.push(row);
    if (end.i === aLength && end.j === bLength) {
      break;
    }
  }
  const pairs: Pair[] = [];
  let { edits, deletes, i } = end;
  for (;;) {
    const start = getStart(edits, deletes);
    while (i > start) {
      --i;
      pairs.push([a0 + i, b0 + i + edits - 2 * deletes]);
    }
    if (edits === 0) {
      break;
    }
    if (!isInsert(edits, deletes)) {
      --deletes;
    }
    --edits;
    i = rows[edits]![deletes]!;
  }
  return { pairs: pairs.reverse(), aEnd: a0 + end.i, bEnd: b0 + end.j };
};

export const matchItems = (a: unknown[], b: unknown[]): Pair[] => {
  const unmoved: Pair[] = [];
  if (a.length === b.length) {
    a.forEach((item, i) => {
      if (Object.is(item, b[i])) {
        unmoved.push([i, i]);
      }
    });
    if (unmoved.length === a.length) {
      return unmoved;
    }
  }
  let result: Pair[] = [];
  let aStart = 0;
  let bStart = 0;
  while (aStart < a.length && bStart < b.length) {
    const { pairs, aEnd, bEnd } = matchPart(a, b, aStart, bStart);
    result = result.concat(pairs);
    aStart = aEnd;
    bStart = bEnd;
  }
  // Among repeated items, the likely edit is one that moves none.
  return unmoved.length >= result.length ? unmoved : result;
};
