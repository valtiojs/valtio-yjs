/* eslint @typescript-eslint/no-explicit-any: "off" */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { proxy, ref, snapshot } from 'valtio/vanilla';
import { proxyMap } from 'valtio/vanilla/utils';
import { bind } from 'valtio-yjs';

type State = Record<string, any>;

const setup = (initial: State = {}) => {
  const y = new Y.Doc().getMap<any>('map');
  const p = proxy(initial);
  const unbind = bind(p, y);
  return { p, y, unbind };
};

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
});

describe('values that Yjs can store', () => {
  it('syncs undefined for a key of Yjs, and null for it in an array', async () => {
    const { p, y } = setup({ a: 1, b: undefined, obj: { c: undefined } });
    expect(y.toJSON()).toEqual({ a: 1, obj: {} });
    expect([y.has('b'), y.get('obj').has('c')]).toEqual([false, false]);
    expect('c' in p.obj).toBe(true);
    p.a = undefined;
    p.arr = [1, undefined, null, 2];
    await Promise.resolve();
    expect(y.has('a')).toBe(true);
    expect(y.get('a')).toBe(undefined);
    expect(y.get('arr').toJSON()).toEqual([1, null, null, 2]);
    expect(p.arr).toEqual([1, undefined, null, 2]);
    p.a = null;
    await Promise.resolve();
    expect(y.get('a')).toBe(null);
  });

  it('syncs Uint8Array', async () => {
    const { p, y } = setup();
    p.arr = [new Uint8Array([1, 2]), 3];
    await Promise.resolve();
    p.arr.reverse();
    await Promise.resolve();
    expect(y.get('arr').toArray()).toEqual([3, new Uint8Array([1, 2])]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('replaces an empty object with an empty Uint8Array', () => {
    const { p, y } = setup({ data: {} });
    y.set('data', new Uint8Array());
    expect(p.data).toEqual(new Uint8Array());
  });

  it('syncs NaN and -0 in an array', async () => {
    const { p, y } = setup({ arr: [NaN, 0] });
    const callback = vi.fn();
    y.observeDeep(callback);
    p.arr[1] = -0;
    await Promise.resolve();
    expect(callback).toHaveBeenCalledTimes(1);
    expect(y.get('arr').toArray()).toEqual([NaN, -0]);
    y.doc!.transact(() => {
      y.get('arr').delete(1);
      y.get('arr').insert(1, [0]);
    });
    expect(p.arr).toEqual([NaN, 0]);
  });

  it('syncs the edits of a Y.Text to its string', () => {
    const { p, y } = setup();
    const text = new Y.Text('hi');
    y.set('arr', Y.Array.from([1, text, 2]));
    expect(p.arr).toEqual([1, 'hi', 2]);
    text.insert(2, '!');
    expect(p.arr).toEqual([1, 'hi!', 2]);
    const text2 = new Y.Text('a');
    y.set('text', text2);
    text2.insert(1, 'b');
    expect(p.text).toBe('ab');
  });

  it('keeps a Y.Text when another item changes', async () => {
    const { p, y } = setup();
    const text = new Y.Text('hi');
    y.set('arr', Y.Array.from([1, text, 2]));
    p.arr.unshift(0);
    await Promise.resolve();
    expect(y.get('arr').get(2)).toBe(text);
    expect(y.get('arr').length).toBe(4);
  });

  it('leaves a subdocument in Yjs, with null for it in the state', async () => {
    const y = new Y.Doc().getMap<any>('map');
    const subdoc = new Y.Doc();
    y.set('page', subdoc);
    const item = new Y.Doc();
    y.set('list', Y.Array.from([item, 1]));
    const p = proxy<State>({});
    bind(p, y);
    subdoc.getMap('map').set('n', 1);
    p.list.push(2);
    await Promise.resolve();
    expect(p).toEqual({ page: null, list: [null, 1, 2] });
    expect(y.get('page')).toBe(subdoc);
    expect(y.get('list').toArray()).toEqual([item, 1, 2]);
  });

  it('sends the edits of a plain object in Yjs', async () => {
    const { p, y } = setup();
    const plain = { x: { n: [1] } };
    y.set('obj', plain);
    y.set('arr', Y.Array.from([plain, 1]));
    p.obj.x.n[0] = 2;
    p.arr[0].x.n.push(3);
    await Promise.resolve();
    expect(plain).toEqual({ x: { n: [1] } });
    expect(y.toJSON()).toEqual({
      obj: { x: { n: [2] } },
      arr: [{ x: { n: [1, 3] } }, 1],
    });
    expect(y.get('obj')).toBeInstanceOf(Y.Map);
  });

  it('shares no object in a plain object with Yjs', async () => {
    class Counter {
      n = 1;
    }
    const { p, y } = setup();
    const dictionary = Object.assign(Object.create(null), { n: 1 });
    const counter = new Counter();
    y.set('obj', { dictionary, counter });
    p.obj.dictionary.n = 2;
    p.obj.counter.n = 2;
    expect([dictionary.n, counter.n]).toEqual([1, 1]);
    await Promise.resolve();
    expect(y.toJSON()).toEqual({
      obj: { dictionary: { n: 2 }, counter: { n: 2 } },
    });
  });

  it('keeps a plain object in Yjs when an equal one replaces it', async () => {
    const { p, y } = setup();
    const item = { n: 1 };
    y.set('items', Y.Array.from([item]));
    p.items[0] = { n: 1 };
    await Promise.resolve();
    expect(y.get('items').get(0)).toBe(item);
  });
});

describe('getters', () => {
  it('are not synced', async () => {
    const { p, y } = setup({
      n: 1,
      get double(): number {
        return this.n * 2;
      },
    });
    expect(y.toJSON()).toEqual({ n: 1 });
    p.n = 2;
    p.nested = {
      get four() {
        return 4;
      },
    };
    await Promise.resolve();
    expect(y.toJSON()).toEqual({ n: 2, nested: {} });
    y.set('n', 3);
    expect(p.double).toBe(6);
    expect(warn).not.toHaveBeenCalled();
  });

  it('are not given to an object that replaces another one later', () => {
    class Circle {
      r = 1;
      get size(): number {
        return this.r * 2;
      }
    }
    const { p, y } = setup({
      shape: new Circle(),
      dialog: { title: 'a', close: () => {} },
    });
    y.set('shape', new Y.Map([['size', 5]]));
    y.set('dialog', new Y.Map([['title', 'b']]));
    expect(p).toStrictEqual({ shape: { size: 5 }, dialog: { title: 'b' } });
  });

  it('keep what they are when the document has their key', async () => {
    const y = new Y.Doc().getMap<any>('map');
    y.set('n', 2);
    y.set('double', 100);
    const p = proxy({
      n: 1,
      get double(): number {
        return this.n * 2;
      },
    });
    bind(p as State, y);
    expect(p.double).toBe(4);
    p.n = 3;
    await Promise.resolve();
    expect(y.toJSON()).toEqual({ n: 3, double: 100 });
    y.delete('double');
    expect(p.double).toBe(6);
  });

  it('of a class stay when the document has their key', () => {
    class Counter {
      n = 1;
      get double(): number {
        return this.n * 2;
      }
    }
    const y = new Y.Doc().getMap<any>('map');
    y.set('double', 100);
    const p = proxy(new Counter());
    bind(p as unknown as State, y);
    y.doc!.transact(() => {
      y.set('double', 200);
      y.set('n', 2);
      y.set('constructor', 1);
    });
    expect(p).toMatchObject({ n: 2, double: 4, constructor: 1 });
  });
});

describe('values that Yjs cannot store', () => {
  it('are objects that an enhancer does not proxy', () => {
    const y = new Y.Doc().getMap<any>('map');
    const p = proxy<State>(
      {},
      {
        unstable_enhancers: [
          (buildingBlocks) => ({
            ...buildingBlocks,
            canProxy: (_, value) => Array.isArray(value),
          }),
        ],
      },
    );
    bind(p, y);
    y.set('obj', new Y.Map([['a', 1]]));
    y.set('arr', Y.Array.from([new Y.Map([['a', 1]])]));
    y.get('obj').set('a', 2);
    y.get('arr').get(0).set('a', 2);
    expect(p).toEqual({ obj: { a: 2 }, arr: [{ a: 2 }] });
  });

  it('replace a function that has their key', async () => {
    const { p, y } = setup({ obj: { fn: () => {} } });
    y.set('obj', new Y.Map([['fn', 1]]));
    expect(p).toEqual({ obj: { fn: 1 } });
    p.fn = () => {};
    await Promise.resolve();
    y.set('fn', 1);
    expect(p.fn).toBe(1);
  });

  it('are left out of an object', async () => {
    const { p, y } = setup();
    const fn = () => {};
    const bytes = Buffer.from([1]);
    p.obj = { a: 1, fn, map: proxyMap(), date: new Date(0), bytes };
    await Promise.resolve();
    expect(y.toJSON()).toEqual({ obj: { a: 1 } });
    expect(warn).toHaveBeenCalledTimes(4);
    p.obj.a = 2;
    await Promise.resolve();
    expect(y.toJSON()).toEqual({ obj: { a: 2 } });
    y.get('obj').set('a', 3);
    expect(p.obj).toMatchObject({ a: 3, fn });
    expect(warn).toHaveBeenCalledTimes(4);
  });

  it('delete the key that had another value', async () => {
    const { p, y } = setup({ a: 1 });
    const value = ref({});
    p.a = value;
    await Promise.resolve();
    expect(y.has('a')).toBe(false);
    expect(p.a).toBe(value);
  });

  it('are null in an array', async () => {
    const { p, y } = setup({ arr: [1] });
    const fn = () => {};
    p.arr.push(fn, 2);
    await Promise.resolve();
    expect(y.get('arr').toJSON()).toEqual([1, null, 2]);
    expect(warn).toHaveBeenCalledTimes(1);
    p.arr[2] = BigInt(2);
    await Promise.resolve();
    expect(y.get('arr').toJSON()).toEqual([1, null, null]);
    expect(warn).toHaveBeenCalledTimes(2);
    p.arr[2] = 2;
    p.arr.push(3);
    p.arr.shift();
    await Promise.resolve();
    expect(y.get('arr').toJSON()).toEqual([null, 2, 3]);
    y.get('arr').insert(0, [0]);
    expect(p.arr).toEqual([0, fn, 2, 3]);
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

describe('objects', () => {
  it('sends an object that is in the state twice to both places', async () => {
    const { p, y } = setup({ a: { x: 1 } });
    p.b = p.a;
    await Promise.resolve();
    p.b.x = 2;
    await Promise.resolve();
    expect(y.toJSON()).toEqual({ a: { x: 2 }, b: { x: 2 } });
  });

  it('keeps an item that was moved to another array', async () => {
    const { p, y } = setup({ a: [], b: [{ n: 1 }] });
    const item = p.b[0];
    p.a.push(p.b.pop());
    await Promise.resolve();
    y.get('a').get(0).set('n', 2);
    expect(p).toEqual({ a: [{ n: 2 }], b: [] });
    expect(p.a[0]).toBe(item);
  });

  it('keeps the shared type of an array item replaced with an equal one', async () => {
    const { p, y } = setup({ items: [{ n: 1, tags: ['a', { m: 1 }] }] });
    const yItem = y.get('items').get(0);
    p.items[0] = { n: 1, tags: ['a', { m: 1 }] };
    await Promise.resolve();
    expect(y.get('items').get(0)).toBe(yItem);
    p.items[0].tags[1].m = 2;
    yItem.set('n', 2);
    expect(p).toEqual({ items: [{ n: 2, tags: ['a', { m: 2 }] }] });
    expect(y.toJSON()).toEqual(p);
  });

  it('keeps the shared type of an object replaced with an equal one', async () => {
    const create = () => ({ x: 1, arr: [undefined], fn: () => {} });
    const { p, y } = setup({ a: create() });
    const yMap = y.get('a');
    p.a = create();
    await Promise.resolve();
    expect(y.get('a')).toBe(yMap);
    p.a.x = 2;
    await Promise.resolve();
    expect(yMap.get('x')).toBe(2);
  });
});

it('throws for a state that is not a proxy of an object or an array', () => {
  const y = new Y.Doc().getMap<any>('map');
  y.set('n', 1);
  const obj = {};
  for (const state of [obj, snapshot(proxy({})), proxyMap(), ref({}), null]) {
    expect(() => bind(state as State, y)).toThrow(
      'bind() requires a proxy of an object or an array.',
    );
  }
  expect(obj).toEqual({});
});

it('throws for a shared type of the other kind or without a document', () => {
  const doc = new Y.Doc();
  expect(() => bind(proxy<string[]>([]), doc.getMap<string>('map'))).toThrow(
    'bind() requires a Y.Map for an object',
  );
  expect(() => bind(proxy({}), doc.getArray('arr'))).toThrow(
    'bind() requires a Y.Map for an object',
  );
  expect(() => bind(proxy({}), new Y.Map())).toThrow(
    'bind() requires a shared type that is in a Y.Doc',
  );
});
