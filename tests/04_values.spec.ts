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
  it('syncs undefined in an object, and null for it in an array', async () => {
    const { p, y } = setup({ a: 1, b: undefined });
    expect(y.has('b')).toBe(true);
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

  it('shares no Uint8Array with Yjs', async () => {
    const { p, y } = setup({ sent: new Uint8Array([1]) });
    y.set('received', new Uint8Array([1]));
    p.sent[0] = 9;
    p.received[0] = 9;
    expect(y.get('sent')).toEqual(new Uint8Array([1]));
    expect(y.get('received')).toEqual(new Uint8Array([1]));
    p.sent = p.sent.slice();
    await Promise.resolve();
    expect(y.get('sent')).toEqual(new Uint8Array([9]));
    y.set('sent', new Uint8Array([2]));
    expect(p.sent).toEqual(new Uint8Array([2]));
  });

  it('syncs a subclass of Uint8Array as a Uint8Array', async () => {
    const { p, y } = setup();
    const bytes = Buffer.from([1, 2]);
    p.bytes = bytes;
    p.arr = [Buffer.from([3])];
    p.n = 1;
    await Promise.resolve();
    expect(y.toJSON()).toEqual({
      bytes: new Uint8Array([1, 2]),
      arr: [new Uint8Array([3])],
      n: 1,
    });
    expect(p.bytes).toBe(bytes);
  });

  it('syncs a bigint in an object', async () => {
    const { p, y } = setup();
    y.set('n', BigInt(1));
    p.n += BigInt(1);
    await Promise.resolve();
    expect(y.get('n')).toBe(BigInt(2));
    y.delete('n');
    expect('n' in p).toBe(false);
    p.n = BigInt(2) ** BigInt(63);
    p.m = p.n - BigInt(1);
    await Promise.resolve();
    expect([...y.keys()]).toEqual(['m']);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('syncs NaN and -0 in an array', async () => {
    const { p, y } = setup({ arr: [NaN, 0] });
    const callback = vi.fn();
    y.observeDeep(callback);
    p.arr[1] = -0;
    await Promise.resolve();
    expect(callback).toHaveBeenCalledTimes(1);
    expect(y.get('arr').toArray()).toEqual([NaN, -0]);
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

  it('sends an item that fills a hole of a plain array in Yjs', async () => {
    const { p, y } = setup();
    y.set('items', new Array(1));
    p.items[0] = 42;
    await Promise.resolve();
    expect(y.toJSON()).toEqual({ items: [42] });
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

  it('stay in a nested object that the document has too', async () => {
    const y = new Y.Doc().getMap<any>('map');
    y.set('user', new Y.Map(Object.entries({ first: 'a', full: 'old' })));
    y.get('user').set('address', new Y.Map([['city', 'c']]));
    const p = proxy<State>({
      user: {
        first: '',
        last: 'x',
        address: {
          city: '',
          get label(): string {
            return `${this.city}!`;
          },
        },
        get full(): string {
          return `${this.first}!`;
        },
        rename(first: string) {
          this.first = first;
        },
      },
    });
    const { user } = p;
    bind(p, y);
    expect(user.last).toBe('x');
    const user2 = p.user;
    bind(p, y);
    expect(p.user).toBe(user2);
    expect(p.user).toMatchObject({ first: 'a', full: 'a!' });
    expect(p.user.address.label).toBe('c!');
    expect('last' in p.user).toBe(false);
    p.user.rename('b');
    await Promise.resolve();
    expect(y.toJSON()).toEqual({
      user: { first: 'b', full: 'old', address: { city: 'c' } },
    });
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

  it('stay in a class instance that the document has too', () => {
    class User {
      first = '';
      get full() {
        return `${this.first}!`;
      }
    }
    const y = new Y.Doc().getMap<any>('map');
    y.set('user', new Y.Map([['first', 'a']]));
    const p = proxy<State>({ user: new User() });
    bind(p, y);
    expect(p.user).toBeInstanceOf(User);
    expect(p.user.full).toBe('a!');
  });

  it('of a class stay when the document has their key', () => {
    class User {
      first = '';
      get full(): string {
        return `${this.first} x`;
      }
    }
    const y = new Y.Doc().getMap<any>('map');
    const createYUser = () =>
      new Y.Map(Object.entries({ first: 'a', full: 'old' }));
    y.set('user', createYUser());
    y.set('full', 'old');
    const p = proxy(Object.assign(new User(), { user: new User() }));
    bind(p as unknown as State, y);
    expect(p.user.full).toBe('a x');
    y.doc!.transact(() => {
      y.set('full', 'new');
      y.set('first', 'b');
    });
    expect(p.first).toBe('b');
    expect(p.full).toBe('b x');
    const { user } = p;
    y.set('user', createYUser());
    expect(p.user).toBe(user);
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
});

describe('values that Yjs cannot store', () => {
  it('warn once for a proxyMap that changes', async () => {
    const { p } = setup({ map: proxyMap() });
    p.map.set('a', 1);
    await Promise.resolve();
    p.map.set('a', 2);
    await Promise.resolve();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('are objects that an enhancer does not proxy', () => {
    const y = new Y.Doc().getMap<any>('map');
    const p = proxy<State>(
      {},
      {
        unstable_enhancers: [
          (buildingBlocks) => ({ ...buildingBlocks, canProxy: () => false }),
        ],
      },
    );
    bind(p, y);
    y.set('obj', new Y.Map([['a', 1]]));
    y.get('obj').set('a', 2);
    expect(p.obj).toEqual({ a: 2 });
  });

  it('replace a function that has their key', () => {
    const { p, y } = setup({ obj: { fn: () => {} } });
    y.set('obj', new Y.Map([['fn', 1]]));
    expect(p).toEqual({ obj: { fn: 1 } });
    p.fn = () => {};
    y.set('fn', 1);
    expect(p.fn).toBe(1);
  });

  it('are left out of an object', async () => {
    const { p, y } = setup();
    const fn = () => {};
    const doc = new Y.Doc();
    p.obj = { a: 1, fn, map: proxyMap(), date: new Date(0), doc };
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
    for (const value of [ref({}), ref(proxy({}))]) {
      p.a = 1;
      await Promise.resolve();
      p.a = value;
      await Promise.resolve();
      expect(y.has('a')).toBe(false);
      expect(p.a).toBe(value);
    }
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

  it('stay in an object that Yjs replaces', () => {
    const y = new Y.Doc().getMap<any>('map');
    y.set('user', new Y.Map([['name', 'a']]));
    const socket = ref({});
    const map = proxyMap([['k', 1]]);
    const p = proxy<State>({ user: { name: '', socket, map, old: 1 } });
    p.user.parent = p;
    bind(p, y);
    expect(p.user.parent).toBe(p);
    delete p.user.parent;
    expect(p.user).toEqual({ name: 'a', socket, map });
    expect(p.user.socket).toBe(socket);
    expect(p.user.map.get('k')).toBe(1);
    expect(y.toJSON()).toEqual({ user: { name: 'a' } });
  });

  it('make place for the object of another client', async () => {
    const p = proxy<State>({ n: 1 });
    p.self = p;
    const y = new Y.Doc().getMap<any>('map');
    bind(p, y);
    y.set('self', new Y.Map([['n', 1]]));
    p.n = 2;
    await Promise.resolve();
    expect(p).toEqual({ n: 2, self: { n: 1 } });
    expect(y.toJSON()).toEqual(p);
  });

  it('are an array that contains itself in place of an equal array', async () => {
    const { p, y } = setup({ list: [null, [null, null]] });
    p.list[1] = p.list;
    await Promise.resolve();
    expect(p.list[1]).toBe(p.list);
    expect(y.toJSON()).toEqual({ list: [null, null] });
  });

  it('are objects that contain themselves', async () => {
    const { p, y } = setup();
    const obj: State = { a: 1, arr: [0] };
    obj.self = obj;
    p.obj = obj;
    await Promise.resolve();
    expect(y.toJSON()).toEqual({ obj: { a: 1, arr: [0] } });
    p.obj.a = 2;
    p.obj.arr.push(p.obj, p.obj.arr);
    await Promise.resolve();
    expect(y.toJSON()).toEqual({ obj: { a: 2, arr: [0, null, null] } });
    p.obj.arr.push(1);
    p.obj.a = p.obj;
    await Promise.resolve();
    expect(y.toJSON()).toEqual({ obj: { arr: [0, null, null, 1] } });
    expect(p.obj.a).toBe(p.obj);
    expect(warn).toHaveBeenCalledTimes(4);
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

  it('separates it when another client changes one of them', async () => {
    const { p, y } = setup({ a: ['x'] });
    p.b = p.a;
    p.c = { b: p.a };
    await Promise.resolve();
    p.a.push('y');
    await Promise.resolve();
    expect(p.b).toBe(p.a);
    y.get('b').push(['remote']);
    y.get('c').get('b').delete(0);
    const expected = {
      a: ['x', 'y'],
      b: ['x', 'y', 'remote'],
      c: { b: ['y'] },
    };
    expect(p).toEqual(expected);
    const { a } = p;
    p.a.push('z');
    await Promise.resolve();
    y.get('a').delete(0);
    expect(p.a).toBe(a);
    expect(p).toEqual({ ...expected, a: ['y', 'z'] });
    expect(y.toJSON()).toEqual(p);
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

  it('separates the outermost object that is there twice', async () => {
    const { p, y } = setup({ a: { list: [{ n: 1 }] } });
    p.b = p.a;
    p.c = p.a.list[0];
    await Promise.resolve();
    y.get('b').get('list').get(0).set('n', 2);
    p.b.list.push(3);
    await Promise.resolve();
    expect(p).toEqual({
      a: { list: [{ n: 1 }] },
      b: { list: [{ n: 2 }, 3] },
      c: { n: 1 },
    });
    expect(y.toJSON()).toEqual(p);
  });

  it('separates an item when an observer adds another before it', async () => {
    const y = new Y.Doc().getMap<any>('map');
    y.observeDeep(([event]) => {
      if (event?.path.length === 2 && y.get('items').length === 1) {
        y.get('items').insert(0, ['new']);
      }
    });
    const p = proxy<State>({ items: [{ n: 1 }] });
    p.selected = p.items[0];
    bind(p, y);
    y.get('items').get(0).set('n', 2);
    expect(p).toEqual({ items: ['new', { n: 2 }], selected: { n: 1 } });
    expect(y.toJSON()).toEqual(p);
  });

  it('keeps the getters of both places when it separates them', async () => {
    const { p, y } = setup({
      a: {
        n: 1,
        get double(): number {
          return this.n * 2;
        },
      },
    });
    p.b = p.a;
    await Promise.resolve();
    y.get('a').set('n', 2);
    expect(p.a.double).toBe(4);
    expect(p.b.double).toBe(2);
  });

  it('keeps an object when another client replaces its other place', async () => {
    const { p, y } = setup({ items: [{ id: 1 }, { id: 2 }] });
    p.selected = p.items[0];
    await Promise.resolve();
    y.set('selected', new Y.Map([['id', 2]]));
    expect(p).toEqual({ items: [{ id: 1 }, { id: 2 }], selected: { id: 2 } });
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

  it('ignores a __proto__ key', () => {
    const { p, y } = setup();
    y.set('__proto__', { bad: 1 });
    const nested = new Y.Map<any>();
    nested.set('__proto__', { bad: 1 });
    y.set('nested', nested);
    expect(p.bad).toBe(undefined);
    expect(p.nested.bad).toBe(undefined);
    expect(p.nested).toEqual({});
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
