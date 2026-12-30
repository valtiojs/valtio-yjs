/* eslint @typescript-eslint/no-explicit-any: "off" */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { proxy, ref } from 'valtio/vanilla';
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
    const p = proxy<State>({
      user: {
        first: '',
        last: 'x',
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
    expect(p.user).toBe(user);
    expect(user).toMatchObject({ first: 'a', full: 'a!' });
    expect('last' in user).toBe(false);
    user.rename('b');
    await Promise.resolve();
    expect(y.toJSON()).toEqual({ user: { first: 'b', full: 'old' } });
    y.set('user', new Y.Map([['first', 'c']]));
    expect(p.user.full).toBe('c!');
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
  it('are left out of an object', async () => {
    const { p, y } = setup();
    const fn = () => {};
    p.obj = { a: 1, fn, map: proxyMap(), date: new Date(0) };
    await Promise.resolve();
    expect(y.toJSON()).toEqual({ obj: { a: 1 } });
    expect(warn).toHaveBeenCalledTimes(3);
    p.obj.a = 2;
    await Promise.resolve();
    expect(y.toJSON()).toEqual({ obj: { a: 2 } });
    y.get('obj').set('a', 3);
    expect(p.obj).toMatchObject({ a: 3, fn });
    expect(warn).toHaveBeenCalledTimes(3);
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
    await Promise.resolve();
    expect(y.toJSON()).toEqual({ obj: { a: 2, arr: [0, null, null, 1] } });
    expect(warn).toHaveBeenCalledTimes(3);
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

  it('keeps an object when another client replaces its other place', async () => {
    const { p, y } = setup({ items: [{ id: 1 }, { id: 2 }] });
    p.selected = p.items[0];
    await Promise.resolve();
    y.set('selected', new Y.Map([['id', 2]]));
    expect(p).toEqual({ items: [{ id: 1 }, { id: 2 }], selected: { id: 2 } });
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
