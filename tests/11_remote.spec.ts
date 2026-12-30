/* eslint @typescript-eslint/no-explicit-any: "off" */

import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { proxy, subscribe } from 'valtio/vanilla';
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
});

it('sends the writes that are not sent yet when it is unbound', async () => {
  const { p1, y1, unbind } = setup({ n: 0 });
  p1.n = 1;
  unbind();
  expect(y1.get('n')).toBe(1);
  p1.n = 2;
  await flush();
  expect(y1.get('n')).toBe(1);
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
