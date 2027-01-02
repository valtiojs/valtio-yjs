import {
  snapshot,
  subscribe,
  unstable_batchAsWrite as batchAsWrite,
} from 'valtio/vanilla';
import * as Y from 'yjs';
import { matchItems } from './matchItems.js';
import {
  hasValue,
  isEqual,
  isGetter,
  isNode,
  isObject,
  isSupported,
  isYNode,
  toItem,
  toKey,
  toPlain,
  type AnyObject,
  type YNode,
} from './values.js';

type Options = {
  transactionOrigin?: unknown;
};

const warnUnsupported = (value: unknown) => {
  if (process.env.NODE_ENV !== 'production') {
    console.warn('valtio-yjs does not sync this value:', value);
  }
};

const toYValue = (value: unknown): unknown => {
  if (!isNode(value)) {
    return value;
  }
  if (Array.isArray(value)) {
    const yArray = new Y.Array();
    yArray.insert(0, toYItems(value));
    return yArray;
  }
  const yMap = new Y.Map();
  for (const key of Object.keys(value)) {
    if (!hasValue(value, key) || value[key] === undefined) {
      continue;
    }
    if (isSupported(value[key])) {
      yMap.set(key, toYValue(value[key]));
    } else {
      warnUnsupported(value[key]);
    }
  }
  return yMap;
};

const toYItems = (items: unknown[]): unknown[] =>
  Array.from(items, (item) => {
    if (!isSupported(item)) {
      warnUnsupported(item);
    }
    return toYValue(toItem(item));
  });

/**
 * Keeps a proxy and a shared type of Yjs equal, in both directions, and returns
 * a function that stops it. It takes an object with a `Y.Map`, or an array with a
 * `Y.Array`, which must be in a `Y.Doc`.
 *
 * At first, the keys of a `Y.Map` replace those of the object, and the other keys
 * of the object are added to the `Y.Map`. For an array, the items of the `Y.Array`
 * come first, and those of the array are added to them.
 *
 * Writes to the proxy are sent in a microtask. A change of the shared type is
 * applied to the proxy at once. The getters of objects, and other values, such as
 * functions, aren't synced.
 *
 * `options.transactionOrigin` is the origin of the Yjs transactions of `bind`.
 *
 * It throws if the state isn't a proxy of an object or an array, or if the shared
 * type is of the other kind or isn't in a `Y.Doc`.
 *
 * @example
 * const state = proxy({});
 * const unbind = bind(state, ydoc.getMap('state'));
 */
export function bind<T>(
  p: Record<string, T> | T[],
  y: Y.Map<T> | Y.Array<T>,
  options: Options = {},
): () => void {
  if (!isNode(p)) {
    throw new Error('bind() requires a proxy of an object or an array.');
  }
  if (!(Array.isArray(p) ? y instanceof Y.Array : y instanceof Y.Map)) {
    throw new Error(
      'bind() requires a Y.Map for an object, and a Y.Array for an array.',
    );
  }
  const { doc } = y;
  if (!doc) {
    throw new Error('bind() requires a shared type that is in a Y.Doc.');
  }
  const root = p as AnyObject;
  const yRoot = y as YNode;

  const nodeByYNode = new WeakMap<object, AnyObject>();
  // What each array had in Yjs at the last sync, at the indices of the state.
  const syncedItemsByYArray = new WeakMap<Y.Array<unknown>, unknown[]>();
  let syncedSnapshot: AnyObject;
  let isBound = true;

  // For a `value` that is equal to `yv`.
  const link = (yv: unknown, value: unknown) => {
    if (!isYNode(yv) || !isNode(value)) {
      return;
    }
    nodeByYNode.set(yv, value);
    if (yv instanceof Y.Map) {
      yv.forEach((child, key) => link(child, value[key]));
    } else {
      const yItems = yv.toArray();
      yItems.forEach((child, i) => link(child, value[i]));
      syncedItemsByYArray.set(yv, yItems);
    }
  };

  // `base` is the snapshot of `node` at the last sync. `yNode` can be newer.
  const send = (yNode: YNode, node: unknown, base: unknown) => {
    const next = snapshot(node as AnyObject);
    if (yNode instanceof Y.Map) {
      sendMap(yNode, node as AnyObject, base as AnyObject, next);
    } else {
      sendArray(
        yNode,
        node as unknown[],
        base as unknown[],
        next as unknown as unknown[],
      );
    }
  };

  const sendMap = (
    yMap: Y.Map<unknown>,
    node: AnyObject,
    base: AnyObject,
    next: AnyObject,
  ) => {
    for (const key of Object.keys(base)) {
      if (hasValue(base, key) && !hasValue(next, key)) {
        yMap.delete(key);
      }
    }
    for (const key of Object.keys(next)) {
      if (
        !hasValue(next, key) ||
        (hasValue(base, key) && Object.is(base[key], next[key]))
      ) {
        continue;
      }
      const value = node[key];
      const yv = yMap.get(key);
      const isEdited = isNode(value) && toKey(base[key]) === toKey(next[key]);
      if (isEdited && (isYNode(yv) || !isObject(yv))) {
        // Otherwise, another client has replaced or deleted it.
        if (isYNode(yv) && nodeByYNode.get(yv) === value) {
          send(yv, value, base[key]);
        }
      } else if (!isSupported(value)) {
        warnUnsupported(value);
        yMap.delete(key);
      } else {
        if (!isEqual(value, toPlain(yv))) {
          yMap.set(key, toYValue(value));
        }
        link(yMap.get(key), value);
      }
    }
  };

  const sendArray = (
    yArray: Y.Array<unknown>,
    node: unknown[],
    base: unknown[],
    next: unknown[],
  ) => {
    const yItems = yArray.toArray();
    const matchedItems = matchItems(base.map(toKey), Array.from(next, toKey));
    // An equal array, such as a list that is loaded again, has nothing to send.
    if (
      matchedItems.length < next.length &&
      yItems.length === next.length &&
      yItems.every((yv, i) => isEqual(toItem(node[i]), toPlain(yv)))
    ) {
      link(yArray, node);
      return;
    }
    const yIndexByBaseIndex = new Map(
      matchItems(syncedItemsByYArray.get(yArray)!, yItems),
    );
    const nextYItems: unknown[] = [];
    const insert = (index: number, start: number, end: number) => {
      const values = toYItems(node.slice(start, end));
      yArray.insert(index, values);
      values.forEach((yv, i) => {
        nextYItems[start + i] = yv;
        link(yv, node[start + i]);
      });
    };
    // From the end, so that no edit moves the items that are left.
    let yIndex = yItems.length;
    let baseEnd = base.length;
    let nextEnd = next.length;
    for (const [i, j] of [[-1, -1] as const, ...matchedItems].reverse()) {
      while (--baseEnd > i) {
        if (yIndexByBaseIndex.has(baseEnd)) {
          yIndex = yIndexByBaseIndex.get(baseEnd)!;
          yArray.delete(yIndex);
        }
      }
      if (j + 1 < nextEnd) {
        insert(yIndex, j + 1, nextEnd);
      }
      // Another client can have deleted it.
      if (yIndexByBaseIndex.has(i)) {
        yIndex = yIndexByBaseIndex.get(i)!;
        const yv = yItems[yIndex];
        nextYItems[j] = yv;
        if (!Object.is(base[i], next[j])) {
          if (isYNode(yv)) {
            send(yv, node[j], base[i]);
          } else {
            yArray.delete(yIndex);
            insert(yIndex, j, j + 1);
          }
        }
      }
      nextEnd = j;
    }
    syncedItemsByYArray.set(yArray, nextYItems);
  };

  const receiveMap = (yMap: Y.Map<unknown>, keys: Iterable<string>) => {
    const node = nodeByYNode.get(yMap)!;
    for (const key of keys) {
      if (isGetter(node, key)) {
        continue;
      }
      if (yMap.has(key)) {
        const yv = yMap.get(key);
        const plain = toPlain(yv);
        if (!isEqual(node[key], plain)) {
          node[key] = plain;
        }
        link(yv, node[key]);
      } else if (isSupported(node[key])) {
        delete node[key];
      }
    }
  };

  const receiveArray = (yArray: Y.Array<unknown>) => {
    const node = nodeByYNode.get(yArray) as unknown as unknown[];
    const yItems = yArray.toArray();
    const items = [...node];
    const oldIndexByIndex = new Map(
      matchItems(syncedItemsByYArray.get(yArray)!, yItems).map(([i, j]) => [
        j,
        i,
      ]),
    );
    yItems.forEach((yv, j) => {
      const i = oldIndexByIndex.get(j);
      const isUnlinked = yv instanceof Y.AbstractType && !nodeByYNode.has(yv);
      if (i === undefined || isUnlinked) {
        node[j] = toPlain(yv);
        link(yv, node[j]);
      } else if (i !== j) {
        node[j] = items[i];
      }
    });
    node.length = yItems.length;
    syncedItemsByYArray.set(yArray, yItems);
  };

  const sendAll = () => {
    if (isBound && snapshot(root) !== syncedSnapshot) {
      doc.transact(() => {
        const base = syncedSnapshot;
        syncedSnapshot = snapshot(root);
        send(yRoot, root, base);
      }, options.transactionOrigin);
    }
  };

  const receiveEvents = (
    events: Y.YEvent<Y.AbstractType<unknown>>[],
    transaction: Y.Transaction,
  ) => {
    // First, or what is received would overwrite the writes that aren't sent yet.
    sendAll();
    batchAsWrite(() => {
      for (const event of events) {
        let { target } = event;
        let keys = [...transaction.changed.get(target as never)!];
        // The state has a string for a `Y.Text`.
        while (!nodeByYNode.has(target)) {
          keys = [target._item!.parentSub];
          target = target.parent!;
        }
        // `sendAll` can have moved it, which makes a new one.
        if (target._item?.deleted) {
          continue;
        }
        if (target instanceof Y.Map) {
          receiveMap(target, keys as string[]);
        } else {
          receiveArray(target as Y.Array<unknown>);
        }
      }
      syncedSnapshot = snapshot(root);
    });
  };

  batchAsWrite(() => {
    if (yRoot instanceof Y.Map) {
      nodeByYNode.set(yRoot, root);
      receiveMap(yRoot, yRoot.keys());
      syncedSnapshot = {};
    } else {
      const items = root as unknown as unknown[];
      yRoot.toArray().forEach((yv, i) => {
        const plain = toPlain(yv);
        if (i >= items.length || !isEqual(toItem(items[i]), plain)) {
          items.splice(i, 0, plain);
        }
      });
      link(yRoot, root);
      syncedSnapshot = (snapshot(items) as unknown[]).slice(
        0,
        yRoot.length,
      ) as unknown as AnyObject;
    }
  });
  yRoot.observeDeep(receiveEvents);

  const unsubscribe = subscribe(root, () => {
    // Later, so that the writes of an array method are sent together.
    queueMicrotask(sendAll);
  });
  sendAll();

  return () => {
    unsubscribe();
    yRoot.unobserveDeep(receiveEvents);
    sendAll();
    isBound = false;
  };
}
