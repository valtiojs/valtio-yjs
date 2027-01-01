/// <reference lib="es2021.weakref" />
/* eslint @typescript-eslint/no-explicit-any: "off" */

import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { proxy, ref, snapshot, subscribe } from 'valtio/vanilla';
import { bind } from 'valtio-yjs';

type State = Record<string, any>;

const flush = () => new Promise<void>((resolve) => setTimeout(resolve));

const setup = (initial: State) => {
  const doc1 = new Y.Doc();
  const doc2 = new Y.Doc();
  const p1 = proxy(initial);
  const y1 = doc1.getMap<any>('map');
  const y2 = doc2.getMap<any>('map');
  const unbind = bind(p1, y1);
  const pull = () => Y.applyUpdate(doc1, Y.encodeStateAsUpdate(doc2));
  const push = () => Y.applyUpdate(doc2, Y.encodeStateAsUpdate(doc1));
  push();
  return { doc1, doc2, p1, y1, y2, unbind, pull, push };
};

describe('an update from another client', () => {
  it('notifies once and keeps the proxies', async () => {
    const { doc2, p1, y2, pull } = setup({
      items: [{ id: 'a' }, { id: 'b' }],
      n: 0,
    });
    const b = p1.items[1];
    const callback = vi.fn();
    subscribe(p1, callback);
    doc2.transact(() => {
      y2.set('n', 1);
      const items = y2.get('items');
      items.insert(0, ['x', 'y']);
      items.get(3).set('n', 5);
      items.delete(2);
    });
    pull();
    expect(callback).toHaveBeenCalledTimes(1);
    expect(p1).toEqual({ items: ['x', 'y', { id: 'b', n: 5 }], n: 1 });
    expect(p1.items[2]).toBe(b);
    await flush();
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('is merged with writes that are not sent yet', async () => {
    const { p1, y1, y2, pull, push } = setup({
      items: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
      n: 0,
    });
    y2.get('items').insert(0, ['x']);
    y2.get('items').delete(2);
    y2.set('n', 1);
    p1.items[2].n = 5;
    p1.items.splice(1, 0, 'y');
    p1.extra = true;
    pull();
    const expected = {
      items: ['x', { id: 'a' }, 'y', { id: 'c', n: 5 }],
      n: 1,
      extra: true,
    };
    expect(p1).toEqual(expected);
    expect(y1.toJSON()).toEqual(expected);
    push();
    expect(y2.toJSON()).toEqual(expected);
  });

  it('keeps an equal item that was added but not sent yet', async () => {
    const { p1, y1 } = setup({ items: ['a'] });
    p1.items.push('b');
    y1.get('items').push(['b']);
    await flush();
    expect(p1).toEqual({ items: ['a', 'b', 'b'] });
    expect(y1.toJSON()).toEqual(p1);
  });

  it('keeps an item that was moved but not sent yet', async () => {
    const { p1, y1, y2, pull } = setup({ items: [{ id: 'a', list: [1] }, 0] });
    y2.get('items').get(0).get('list').push([2]);
    p1.items.reverse();
    pull();
    expect(p1.items[1].list).toContain(1);
    expect(y1.toJSON()).toEqual(p1);
  });

  it('replaces a value that was undefined', () => {
    const { p1, y2, pull } = setup({ a: undefined });
    y2.set('a', Y.Array.from([1]));
    pull();
    expect(p1).toEqual({ a: [1] });
    y2.get('a').push([2]);
    pull();
    expect(p1).toEqual({ a: [1, 2] });
  });

  it('sends what a subscriber writes for it', async () => {
    const { p1, y1, y2, pull } = setup({ n: 0, double: 0 });
    subscribe(p1, () => {
      p1.double = p1.n * 2;
    });
    y2.set('n', 4);
    pull();
    await flush();
    expect(y1.toJSON()).toEqual({ n: 4, double: 8 });
  });

  it('wins over an earlier write to the same key', async () => {
    const { p1, y1 } = setup({
      a: 1,
      b: 1,
      c: undefined,
      d: 1,
    });
    p1.a = 2;
    delete p1.b;
    p1.c = 2;
    p1.d = 2;
    y1.doc!.transact(() => {
      y1.set('a', 3);
      y1.set('b', new Y.Map([['x', 1]]));
      y1.delete('c');
    });
    p1.e = 1;
    await flush();
    expect(p1).toEqual({ a: 3, b: { x: 1 }, d: 2, e: 1 });
    expect(y1.toJSON()).toEqual(p1);
  });

  it('wins over an earlier write when it writes the last value again', async () => {
    const { p1, y1 } = setup({ n: 1, user: { n: 1 } });
    p1.n = 2;
    p1.user.n = 2;
    y1.doc!.transact(() => {
      y1.set('n', 1);
      y1.set('user', new Y.Map([['n', 1]]));
    });
    await flush();
    expect(p1).toEqual({ n: 1, user: { n: 1 } });
    expect(y1.toJSON()).toEqual(p1);
  });

  it('wins over an earlier write when it edits a Y.Text', async () => {
    const { p1, y1 } = setup({});
    y1.set('text', new Y.Text('a'));
    p1.text = 'local';
    p1.n = 1;
    p1.other = 1;
    y1.doc!.transact(() => {
      y1.set('n', 2);
      y1.get('text').insert(1, 'b');
    });
    await flush();
    expect(p1).toEqual({ text: 'ab', n: 2, other: 1 });
    expect(y1.get('text')).toBeInstanceOf(Y.Text);
    expect(y1.toJSON()).toEqual(p1);
  });

  it('keeps the edits in an object that an equal one replaces', () => {
    const create = () => ({ n: 0, list: ['a'], tags: ['b'] });
    const { doc1, p1, y1 } = setup({ child: create() });
    p1.child = create();
    const { child } = p1;
    doc1.transact(() => {
      y1.get('child').get('list').insert(0, ['c']);
      y1.get('child').set('tags', Y.Array.from(['d']));
    });
    expect(p1).toEqual({ child: { n: 0, list: ['c', 'a'], tags: ['d'] } });
    expect(p1.child).toBe(child);
    expect(y1.toJSON()).toEqual(p1);
  });

  it('loses to a write of a subscriber that has seen it', () => {
    const { p1, y1 } = setup({ n: 0 });
    y1.observe(() => {
      if (y1.get('n') > 10) {
        y1.set('n', 10);
      }
    });
    let isDone = false;
    subscribe(p1, () => {
      if (p1.n === 10 && !isDone) {
        isDone = true;
        p1.n = 9;
      }
    });
    y1.set('n', 50);
    expect(p1).toEqual({ n: 9 });
    expect(y1.toJSON()).toEqual(p1);
  });

  it('wins over an edit in an object that it replaces', async () => {
    const { p1, y1, y2, pull } = setup({ user: { name: 'a', n: 0 }, item: {} });
    y2.set('user', new Y.Map([['name', 'b']]));
    y2.delete('item');
    p1.user.n = 1;
    p1.item.n = 1;
    pull();
    await flush();
    expect(p1).toEqual({ user: { name: 'b' } });
    expect(y1.toJSON()).toEqual({ user: { name: 'b' } });
  });
});

describe('bind', () => {
  it('sends the writes that are not sent yet when it is unbound', async () => {
    const { p1, y1, unbind } = setup({ n: 0 });
    p1.n = 1;
    unbind();
    expect(y1.get('n')).toBe(1);
    p1.n = 2;
    await flush();
    unbind();
    expect(y1.get('n')).toBe(1);
  });

  it('can be called twice for the same state', async () => {
    const doc = new Y.Doc();
    const y = doc.getMap<any>('map');
    const p = proxy<State>({ list: ['a'] });
    const unbind = bind(p, y);
    bind(p, y);
    bind(p.list, y.get('list'));
    p.list.push('b', { n: 1 });
    p.list[2].n = 2;
    p.value = 1;
    await flush();
    expect(y.toJSON()).toEqual({ list: ['a', 'b', { n: 2 }], value: 1 });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    p.value = ref({});
    await flush();
    warn.mockRestore();
    expect(y.toJSON()).toEqual({ list: ['a', 'b', { n: 2 }] });
    expect(p.value).toEqual({});
    delete p.value;
    unbind();
    p.list.shift();
    await flush();
    expect(y.toJSON()).toEqual({ list: ['b', { n: 2 }] });
    expect(p).toEqual(y.toJSON());
  });

  it('can be called twice for a state with an object in two places', async () => {
    const doc = new Y.Doc();
    const y = doc.getMap<any>('map');
    const p = proxy<State>({ items: [{ n: 1 }] });
    bind(p, y);
    bind(p, y);
    p.selected = p.items[0];
    await flush();
    const callback = vi.fn();
    doc.on('update', callback);
    y.get('items').get(0).set('n', 2);
    await flush();
    expect(p).toEqual({ items: [{ n: 2 }], selected: { n: 1 } });
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('can be called twice for a state that contains itself', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const doc = new Y.Doc();
    const y = doc.getMap<any>('map');
    const p = proxy<State>({ list: [], child: { n: 1 } });
    p.child.parent = p;
    const unbind = bind(p, y);
    bind(p, y);
    const callback = vi.fn();
    doc.on('update', callback);
    p.list.push(p);
    p.added = { parent: p };
    await flush();
    warn.mockRestore();
    expect(callback).toHaveBeenCalledTimes(1);
    expect(y.toJSON()).toEqual({ list: [null], child: { n: 1 }, added: {} });
    unbind();
    bind(p, y);
    expect(p.child.parent).toBe(p);
  });

  it('keeps the state when its shared type is deleted', async () => {
    const doc = new Y.Doc();
    const y = doc.getMap<any>('map');
    y.set('list', Y.Array.from(['a']));
    const p = proxy<any>([]);
    const unbind = bind(p, y.get('list'));
    y.delete('list');
    p.push('b', 'c');
    p.unshift('d');
    unbind();
    expect(p).toEqual(['d', 'a', 'b', 'c']);
    expect(y.toJSON()).toEqual({});
  });

  it('does not keep the last snapshot after it is unbound', async () => {
    const y = new Y.Doc().getArray<number>('array');
    const bindOnce = () => {
      const p = proxy([1]);
      bind(p, y)();
      return new WeakRef(snapshot(p));
    };
    const snap = bindOnce();
    await flush();
    setFlagsFromString('--expose-gc');
    runInNewContext('gc')();
    expect(snap.deref()).toBe(undefined);
    expect(y.toArray()).toEqual([1]);
  });

  it('stops when an observer throws', () => {
    const { p1, y1, unbind } = setup({ n: 0 });
    y1.observe(() => {
      throw new Error('observer');
    });
    p1.n = 1;
    expect(unbind).toThrow('observer');
    expect(() => y1.set('n', 2)).toThrow('observer');
    expect(p1.n).toBe(1);
  });

  it('stops when an observer throws for its first transaction', async () => {
    const y = new Y.Doc().getMap<number>('map');
    const observer = () => {
      throw new Error('observer');
    };
    y.observe(observer);
    const p = proxy<Record<string, number>>({ n: 0 });
    expect(() => bind(p, y)).toThrow('observer');
    y.unobserve(observer);
    p.n = 1;
    await flush();
    y.set('m', 2);
    expect(p).toEqual({ n: 1 });
    expect(y.toJSON()).toEqual({ n: 0, m: 2 });
  });

  it('can be called in a transaction', () => {
    const doc = new Y.Doc();
    const y = doc.getMap<any>('map');
    const p = proxy<State>({ list: [] });
    doc.transact(() => {
      bind(p, y);
      y.get('list').push([1]);
      y.set('n', 1);
    });
    expect(p).toEqual({ list: [1], n: 1 });
    const p2 = proxy<any>([{ n: 1 }]);
    doc.transact(() => {
      bind(p2, doc.getArray('arr'));
      doc.getArray<Y.Map<number>>('arr').get(0).set('n', 2);
    });
    expect(p2).toEqual([{ n: 2 }]);
    const p3 = proxy<State>({ draft: 1, n: 1 });
    doc.transact(() => {
      bind(p3, doc.getMap<any>('map3'));
      doc.getMap('map3').delete('draft');
    });
    expect(p3).toEqual({ n: 1 });
  });

  it('sends the writes after it in the same transaction', async () => {
    const doc = new Y.Doc();
    const y = doc.getMap<any>('map');
    const p = proxy<State>({ n: 0, old: 1, list: [], user: { n: 0 } });
    y.set('back', 1);
    doc.transact(() => {
      y.delete('back');
      bind(p, y);
      p.back = 2;
      ++p.n;
      p.list.push('a');
      p.user.n = 1;
      delete p.old;
      y.set('other', 1);
      p.other = 2;
    });
    const expected = { n: 1, list: ['a'], user: { n: 1 }, back: 2, other: 1 };
    expect(p).toEqual(expected);
    expect(y.toJSON()).toEqual(expected);
  });

  it('sends the writes after it in an observer', async () => {
    const y = new Y.Doc().getMap<any>('map');
    const p = proxy<State>({});
    const observer = () => {
      y.unobserve(observer);
      bind(p, y);
      ++p.n;
    };
    y.observe(observer);
    y.set('n', 1);
    await flush();
    expect(p).toEqual({ n: 2 });
    expect(y.toJSON()).toEqual(p);
  });

  it('gets what a subscriber writes to Yjs for it', () => {
    const y = new Y.Doc().getMap<any>('map');
    y.set('n', 1);
    const p = proxy<State>({ n: 0 });
    subscribe(p, () => {
      if (p.n === 1) {
        y.set('n', 2);
      }
    });
    bind(p, y);
    expect(p).toEqual({ n: 2 });
  });

  it('gets what a beforeTransaction listener writes', async () => {
    const doc = new Y.Doc();
    const y = doc.getMap<any>('map');
    const p = proxy<State>({ n: 0, list: ['a'] });
    bind(p, y);
    doc.once('beforeTransaction', () => {
      y.set('seen', true);
      y.get('list').insert(0, ['x']);
    });
    p.n = 1;
    p.list.push('b');
    await flush();
    expect(p).toEqual({ n: 1, seen: true, list: ['x', 'a', 'b'] });
    expect(y.toJSON()).toEqual(p);
  });

  it('sends once what a beforeTransaction listener writes to the state', async () => {
    const doc = new Y.Doc();
    const y = doc.getArray<string>('arr');
    const p = proxy(['a']);
    bind(p, y);
    doc.once('beforeTransaction', () => p.push('c'));
    p.push('b');
    await flush();
    expect(p).toEqual(['a', 'b', 'c']);
    expect(y.toJSON()).toEqual(p);
  });

  it('adds nothing when an array is bound again', () => {
    const y = new Y.Doc().getArray<any>('arr');
    const p = proxy<any>([1, undefined, new Uint8Array([1]), { id: 1 }]);
    bind(p, y)();
    bind(p, y)();
    bind(proxy<any>([1, null, new Uint8Array([1]), { id: 1 }]), y)();
    expect(y).toHaveLength(4);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    p.push(p);
    bind(p, y)();
    bind(p, y)();
    warn.mockRestore();
    expect(y).toHaveLength(5);
  });

  it('adds the undefined items at the end of an array', () => {
    const y = new Y.Doc().getArray<any>('arr');
    y.push([1]);
    const p = proxy<any>([undefined]);
    bind(p, y);
    expect(p).toEqual([1, undefined]);
    expect(y.toJSON()).toEqual([1, null]);
  });

  it('puts the items of the Y.Array first', () => {
    const y = new Y.Doc().getArray<string>('arr');
    y.push(['a', 'x']);
    const p = proxy(['a', 'b']);
    bind(p, y);
    expect(p).toEqual(['a', 'x', 'b']);
    expect(y.toJSON()).toEqual(p);
  });

  it('gets what an observer writes for its first transaction', () => {
    const y = new Y.Doc().getMap<any>('map');
    y.observe(() => {
      if (!y.has('seen')) {
        y.set('seen', true);
      }
    });
    const p = proxy<State>({ n: 1 });
    bind(p, y);
    expect(p).toEqual({ n: 1, seen: true });
  });
});

it('works with Y.UndoManager', async () => {
  const doc = new Y.Doc();
  const y = doc.getArray<string>('arr');
  const p = proxy(['a', 'b']);
  const transactionOrigin = {};
  bind(p, y, { transactionOrigin });
  const undoManager = new Y.UndoManager(y, {
    trackedOrigins: new Set([transactionOrigin]),
    captureTimeout: 0,
  });
  p.unshift('x');
  await flush();
  p.splice(1, 1);
  await flush();
  undoManager.undo();
  expect(p).toEqual(['x', 'a', 'b']);
  undoManager.undo();
  expect(p).toEqual(['a', 'b']);
  undoManager.redo();
  expect(p).toEqual(['x', 'a', 'b']);
});
