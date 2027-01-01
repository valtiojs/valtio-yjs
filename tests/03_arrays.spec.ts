import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { proxy } from 'valtio/vanilla';
import { bind } from 'valtio-yjs';

type Item = { id: string; n: number };

const flush = () => new Promise<void>((resolve) => setTimeout(resolve));

const createItems = (ids: string): Item[] =>
  [...ids].map((id) => ({ id, n: 0 }));

const exchange = (doc1: Y.Doc, doc2: Y.Doc) => {
  const update1 = Y.encodeStateAsUpdate(doc1, Y.encodeStateVector(doc2));
  const update2 = Y.encodeStateAsUpdate(doc2, Y.encodeStateVector(doc1));
  Y.applyUpdate(doc2, update1);
  Y.applyUpdate(doc1, update2);
};

// Both clients edit the same array before they hear from each other.
const editBoth = async <T>(
  initial: T[],
  edit1: (p: T[]) => void,
  edit2: (p: T[]) => void,
) => {
  const doc1 = new Y.Doc();
  const doc2 = new Y.Doc();
  doc1.clientID = 1;
  doc2.clientID = 2;
  const p1 = proxy(initial);
  bind(p1, doc1.getArray<T>('arr'));
  exchange(doc1, doc2);
  const p2 = proxy<T[]>([]);
  bind(p2, doc2.getArray<T>('arr'));
  edit1(p1);
  edit2(p2);
  await flush();
  exchange(doc1, doc2);
  expect(p1).toEqual(doc1.getArray('arr').toJSON());
  expect(p2).toEqual(p1);
  return p1;
};

const format = (items: Item[]) =>
  items.map(({ id, n }) => (n ? `${id}${n}` : id)).join(' ');

describe('several edits of an array in one tick', () => {
  const run = async (edit: (p: Item[]) => void) => {
    const doc = new Y.Doc();
    const p = proxy(createItems('abcd'));
    const y = doc.getArray<Item>('arr');
    bind(p, y);
    const yItems = y.toArray();
    edit(p);
    await flush();
    expect(y.toJSON()).toEqual(p);
    return { result: p, y, yItems };
  };

  it('edits an item and inserts before it', async () => {
    const { result, y, yItems } = await run((p) => {
      p[0]!.n = 1;
      p.unshift({ id: 'x', n: 0 });
    });
    expect(format(result)).toBe('x a1 b c d');
    expect(y.toArray().slice(1)).toEqual(yItems);
  });

  it('inserts in two places', async () => {
    const { result, y, yItems } = await run((p) => {
      p.splice(1, 0, { id: 'x', n: 0 });
      p.splice(3, 0, { id: 'y', n: 0 });
    });
    expect(format(result)).toBe('a x b y c d');
    expect(y.toArray().filter((yv) => yItems.includes(yv))).toEqual(yItems);
  });

  it('moves an item and edits it', async () => {
    const { result, y, yItems } = await run((p) => {
      p.push(...p.splice(0, 1));
      p[3]!.n = 1;
    });
    expect(format(result)).toBe('b c d a1');
    expect(y.toArray().slice(0, 3)).toEqual(yItems.slice(1));
  });

  it('sorts and reverses', async () => {
    const { result } = await run((p) => {
      p.reverse();
      p[0]!.n = 1;
      p.sort((a, b) => b.n - a.n || (a.id < b.id ? -1 : 1));
    });
    expect(format(result)).toBe('d1 a b c');
  });

  it('keeps following a moved item', async () => {
    const { result, y } = await run((p) => {
      p.unshift(p.pop()!);
    });
    result[0]!.n = 1;
    await flush();
    expect(y.toJSON()[0]).toEqual({ id: 'd', n: 1 });
    (y.get(0) as unknown as Y.Map<number>).set('n', 2);
    expect(result[0]!.n).toBe(2);
  });

  it('is one transaction', async () => {
    const doc = new Y.Doc();
    const p = proxy(createItems('abcd'));
    bind(p, doc.getArray<Item>('arr'));
    let count = 0;
    doc.on('update', () => {
      ++count;
    });
    p.splice(1, 2);
    p.unshift({ id: 'x', n: 0 });
    await flush();
    expect(count).toBe(1);
  });
});

describe('edits of an array by two clients', () => {
  it('insert and edit', async () => {
    const result = await editBoth(
      createItems('abcd'),
      (p) => p.unshift({ id: 'x', n: 0 }),
      (p) => {
        p[2]!.n = 5;
      },
    );
    expect(format(result)).toBe('x a b c5 d');
  });

  it('delete and edit', async () => {
    const result = await editBoth(
      createItems('abcd'),
      (p) => p.splice(0, 1),
      (p) => {
        p[2]!.n = 5;
      },
    );
    expect(format(result)).toBe('b c5 d');
  });

  it('move and edit another item', async () => {
    const result = await editBoth(
      createItems('abcd'),
      (p) => p.splice(2, 0, ...p.splice(0, 1)),
      (p) => {
        p[1]!.n = 5;
      },
    );
    expect(format(result)).toBe('b5 c a d');
  });

  it('insert in two places', async () => {
    const result = await editBoth(
      ['a', 'b', 'c', 'd'],
      (p) => p.splice(1, 0, 'x'),
      (p) => p.splice(3, 0, 'y'),
    );
    expect(result).toEqual(['a', 'x', 'b', 'c', 'y', 'd']);
  });

  it('replace two of several equal values', async () => {
    const result = await editBoth(
      [0, 0, 0, 0, 0],
      (p) => {
        p[1] = 1;
      },
      (p) => {
        p[3] = 1;
      },
    );
    expect(result).toEqual([0, 1, 0, 1, 0]);
  });

  it('replace the items with equal ones and edit one', async () => {
    const result = await editBoth(
      createItems('abc'),
      (p) => {
        p.splice(0, 3, ...createItems('abc'));
      },
      (p) => {
        p.splice(0, 3, ...createItems('abc'));
        p[1]!.n = 5;
      },
    );
    expect(format(result)).toBe('a b5 c');
  });

  it('replace the items with equal ones, with a new one at an end', async () => {
    for (const ids of ['xabc', 'abcx']) {
      const result = await editBoth(
        createItems('abc'),
        (p) => {
          p.splice(0, 3, ...createItems(ids));
        },
        (p) => {
          p[1]!.n = 5;
        },
      );
      expect(format(result)).toBe([...ids].join(' ').replace('b', 'b5'));
    }
  });

  it('insert an equal item before one and edit that one', async () => {
    const result = await editBoth(
      createItems('ab'),
      (p) => p.unshift(...createItems('a')),
      (p) => {
        p[0]!.n = 5;
      },
    );
    expect(format(result)).toBe('a a5 b');
  });

  it('delete the same item', async () => {
    const result = await editBoth(
      ['a', 'b', 'c', 'd'],
      (p) => p.splice(1, 1),
      (p) => p.splice(0, 2),
    );
    expect(result).toEqual(['c', 'd']);
  });

  it('delete the same item before the writes are sent', async () => {
    const doc = new Y.Doc();
    const p = proxy(['a', 'b', 'c', 'd']);
    const y = doc.getArray<string>('arr');
    bind(p, y);
    p.splice(1, 1);
    p.push('e');
    y.delete(1);
    expect(p).toEqual(['a', 'c', 'd', 'e']);
    expect(y.toJSON()).toEqual(p);
  });

  it('replace an item that is deleted before the writes are sent', () => {
    const p = proxy<{ n?: number }[]>([{ n: 1 }]);
    const y = new Y.Doc().getArray<{ n?: number }>('arr');
    bind(p, y);
    p[0] = {};
    y.delete(0);
    expect(p).toEqual([{}]);
    expect(y.toJSON()).toEqual(p);
  });

  it('delete two items with a new one between them', () => {
    const p = proxy(['a', 'b', 'c']);
    const y = new Y.Doc().getArray<string>('arr');
    bind(p, y);
    p.splice(0, 2);
    y.insert(1, ['x']);
    expect(p).toEqual(['x', 'c']);
    expect(y.toJSON()).toEqual(p);
  });

  it('replace an item with an equal one that is edited before the writes are sent', () => {
    const create = () => [
      { n: 0, list: [{ n: 0 }] },
      { n: 0, list: [] },
    ];
    const p = proxy<{ n: number; list: Pick<Item, 'n'>[] }[]>(create());
    const doc = new Y.Doc();
    const y = doc.getArray<(typeof p)[number]>('arr');
    bind(p, y);
    const yItem = y.get(0) as unknown as Y.Map<unknown>;
    const yList = yItem.get('list') as Y.Array<unknown>;
    p.splice(0, 2, ...create());
    const item = p[0]!;
    doc.transact(() => {
      yItem.set('n', 1);
      (yList.get(0) as Y.Map<unknown>).set('n', 2);
      yList.insert(0, [{ n: 3 }]);
      y.delete(1);
    });
    expect(p).toEqual([{ n: 1, list: [{ n: 3 }, { n: 2 }] }]);
    expect(p[0]).toBe(item);
    expect(y.toJSON()).toEqual(p);
    expect(y.get(0)).toBe(yItem);
  });

  it('insert after an item that is deleted before the writes are sent', () => {
    const doc = new Y.Doc();
    const p = proxy(['a', 'b', 'c']);
    const y = doc.getArray<string>('arr');
    bind(p, y);
    p.splice(1, 0, 'd');
    p.push('e');
    doc.transact(() => {
      y.insert(0, ['x']);
      y.delete(1);
      y.insert(1, ['y']);
      y.insert(3, ['z']);
      y.delete(4);
    });
    expect(p).toEqual(['x', 'y', 'd', 'b', 'z', 'e']);
    expect(y.toJSON()).toEqual(p);
  });

  it('replace many items and edit another one', async () => {
    const createMany = (id: string, length: number) =>
      Array.from({ length }, (_, i) => ({ id: `${id}${i}`, n: 0 }));
    const doc = new Y.Doc();
    const p = proxy(createMany('a', 2000));
    const y = doc.getArray<Item>('arr');
    bind(p, y);
    p[1999]!.n = 1;
    doc.transact(() => {
      y.delete(0, 600);
      y.insert(0, createMany('b', 1000));
    });
    expect(p).toHaveLength(2400);
    expect(p[2399]).toEqual({ id: 'a1999', n: 1 });
    expect(y.toJSON()).toEqual(p);
  });

  it('replace an equal value next to other ones', async () => {
    const result = await editBoth(
      [0, 1, 0, 1],
      (p) => {
        p[0] = 1;
        p[3] = 0;
      },
      (p) => {
        p[1] = 5;
      },
    );
    expect(result).toEqual([1, 5, 0, 0]);
  });

  it('replace some of many equal values', async () => {
    const result = await editBoth(
      Array<number>(2000).fill(0),
      (p) => {
        p[0] = 1;
        p[1999] = 1;
      },
      (p) => {
        p[1] = 2;
        p[1998] = 2;
      },
    );
    expect(result).toHaveLength(2000);
    expect(result.filter((n) => n === 0)).toHaveLength(1996);
  });

  it('insert at both ends of many repeated values', async () => {
    const items = Array.from({ length: 1500 }, (_, i) => (i * i) % 7);
    const result = await editBoth(
      [...items],
      (p) => {
        p.unshift(10);
        p.push(11);
      },
      (p) => {
        p.unshift(20);
        p.push(21);
      },
    );
    expect(result).toEqual([10, 20, ...items, 11, 21]);
  });

  it('delete two of many repeated values and replace one between them', async () => {
    const items = Array.from({ length: 1500 }, (_, i) => (i * i) % 7);
    const result = await editBoth(
      [...items],
      (p) => {
        p.splice(1300, 1);
        p.splice(1, 1);
      },
      (p) => {
        p[700] = 10;
      },
    );
    items[700] = 10;
    items.splice(1300, 1);
    items.splice(1, 1);
    expect(result).toEqual(items);
  });
});
