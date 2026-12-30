/* eslint @typescript-eslint/no-explicit-any: "off" */

import { expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { isProxyObject, proxy } from 'valtio/vanilla';
import { bind } from 'valtio-yjs';

const createRandom = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const flush = () => new Promise<void>((resolve) => setTimeout(resolve));

// Leaves out the functions, which the documents don't have.
const toJSON = (value: unknown) => JSON.parse(JSON.stringify(value));

const run = async (seed: number) => {
  const random = createRandom(seed);
  const int = (n: number) => Math.floor(random() * n);
  const create = (depth: number): any => {
    const kind = depth < 3 ? int(3) : 0;
    if (kind === 0) {
      return [0, 1, 2, 3, null, undefined, () => {}, new Uint8Array(1)][int(8)];
    }
    return kind === 1
      ? { [`k${int(3)}`]: create(depth + 1) }
      : Array.from({ length: int(4) }, () => create(depth + 1));
  };
  const getNodes = (node: any): any[] => [
    node,
    ...Object.values(node)
      .filter((child) => isProxyObject(child as any))
      .flatMap(getNodes),
  ];
  const edit = (root: any) => {
    const nodes = getNodes(root);
    const node = nodes[int(nodes.length)];
    if (!Array.isArray(node)) {
      const key = `k${int(3)}`;
      if (int(4)) {
        node[key] = create(1);
      } else {
        delete node[key];
      }
      return;
    }
    const index = int(node.length + 1);
    [
      () => node.splice(index, 0, create(1)),
      () => node.splice(index, int(3)),
      () => node.splice(index, 0, ...node.splice(int(node.length + 1), 1)),
      () => (node[index] = create(1)),
      () => (node.length = index),
      () => node.reverse(),
    ][int(6)]!();
  };

  const doc1 = new Y.Doc();
  const doc2 = new Y.Doc();
  const p1 = proxy<any>({ list: [] });
  const p2 = proxy<any>({});
  const exchange = () => {
    Y.applyUpdate(doc2, Y.encodeStateAsUpdate(doc1));
    Y.applyUpdate(doc1, Y.encodeStateAsUpdate(doc2));
  };
  bind(p1, doc1.getMap<any>('map'));
  exchange();
  bind(p2, doc2.getMap<any>('map'));
  for (let step = 0; step < 6; ++step) {
    for (let i = int(4); i > 0; --i) {
      edit(p1);
      edit(p2);
    }
    if (int(2)) {
      await flush();
    }
    if (int(2)) {
      exchange();
    }
  }
  await flush();
  exchange();
  const expected = toJSON(doc1.getMap('map').toJSON());
  expect(toJSON(p1), `seed ${seed}`).toEqual(expected);
  expect(toJSON(p2), `seed ${seed}`).toEqual(expected);
};

it('keeps two clients equal after random edits', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  for (let seed = 1; seed <= 100; ++seed) {
    await run(seed);
  }
  warn.mockRestore();
});
