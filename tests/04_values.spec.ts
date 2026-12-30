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

  it('syncs the edits of a Y.Text to its string', () => {
    const { p, y } = setup();
    const text = new Y.Text('hi');
    y.set('arr', Y.Array.from([1, text, 2]));
    expect(p.arr).toEqual([1, 'hi', 2]);
    text.insert(2, '!');
    expect(p.arr).toEqual([1, 'hi!', 2]);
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
    const plain = { x: { n: 1 } };
    y.set('obj', plain);
    y.set('arr', Y.Array.from([plain, 1]));
    p.obj.x.n = 2;
    p.arr[0].x.n = 3;
    await Promise.resolve();
    expect(plain).toEqual({ x: { n: 1 } });
    expect(y.toJSON()).toEqual({
      obj: { x: { n: 2 } },
      arr: [{ x: { n: 3 } }, 1],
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
    p.obj = { a: 1, fn, map: proxyMap(), date: new Date(0), big: BigInt(1) };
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
    p.arr.push(3);
    p.arr.shift();
    await Promise.resolve();
    expect(y.get('arr').toJSON()).toEqual([null, 2, 3]);
    y.get('arr').insert(0, [0]);
    expect(p.arr).toEqual([0, fn, 2, 3]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('are objects that contain themselves', async () => {
    const { p, y } = setup();
    const obj: State = { a: 1 };
    obj.self = obj;
    p.obj = obj;
    await Promise.resolve();
    expect(y.toJSON()).toEqual({ obj: { a: 1 } });
    p.obj.a = 2;
    await Promise.resolve();
    expect(y.toJSON()).toEqual({ obj: { a: 2 } });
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

  it('keeps the shared type of an object replaced with an equal one', async () => {
    const { p, y } = setup({ a: { x: 1 } });
    const yMap = y.get('a');
    p.a = { x: 1 };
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

it('throws for a shared type of the other kind', () => {
  const doc = new Y.Doc();
  expect(() => bind(proxy<string[]>([]), doc.getMap<string>('map'))).toThrow(
    'bind() requires',
  );
  expect(() => bind(proxy({}), doc.getArray('arr'))).toThrow('bind() requires');
});
