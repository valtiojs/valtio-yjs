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
  isNode,
  isSupported,
  isYNode,
  toItemKey,
  toPlain,
  type AnyObject,
  type YNode,
} from './values.js';

type Options = {
  /** The origin of the Yjs transactions that `bind` makes. */
  transactionOrigin?: unknown;
};

// The callback runs once per microtask, so that the writes of an array method
// such as `splice` are sent together.
const subscribeInMicrotask = (state: object, callback: () => void) => {
  let scheduled = false;
  let active = true;
  const unsubscribe = subscribe(state, () => {
    if (!scheduled) {
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        if (active) {
          callback();
        }
      });
    }
  });
  return () => {
    active = false;
    unsubscribe();
  };
};

// Stands for an item that another client deleted, so it equals no item.
const deleted = Symbol();

const canSend = (value: unknown, ancestors: readonly unknown[]): boolean => {
  const result = isSupported(value) && !ancestors.includes(value);
  if (process.env.NODE_ENV !== 'production' && !result) {
    console.warn(
      'valtio-yjs does not sync this value, because Yjs cannot store it:',
      value,
    );
  }
  return result;
};

/**
 * Keeps a proxy and a shared type of Yjs equal, in both directions, and returns
 * a function that stops it. It takes an object with a `Y.Map`, or an array with a
 * `Y.Array`.
 *
 * At first, the keys of a `Y.Map` replace those of the object, and the other keys
 * of the object are added to the `Y.Map`. For an array, the items of the `Y.Array`
 * come first, and the items of the array that differ follow.
 *
 * Writes to the proxy are sent in one transaction per microtask. A change of the
 * shared type is applied to the proxy at once.
 *
 * Getters, and values that Yjs can't store, such as functions, aren't synced.
 *
 * @example
 * const state = proxy({ todos: [] });
 * const unbind = bind(state, ydoc.getMap('state'));
 */
export function bind<T>(
  p: Record<string, T> | T[],
  y: Y.Map<T> | Y.Array<T>,
  options: Options = {},
): () => void {
  if (!(Array.isArray(p) ? y instanceof Y.Array : y instanceof Y.Map)) {
    throw new Error(
      'bind() requires a Y.Map for an object, and a Y.Array for an array.',
    );
  }
  const root = p as AnyObject;
  const yRoot = y as YNode;

  const links = new WeakMap<YNode, AnyObject>();
  // The items in Yjs that the items of each array were synced with last, at the
  // same indices.
  const syncedItems = new WeakMap<Y.Array<unknown>, unknown[]>();

  const link = (yv: unknown, node: unknown) => {
    if (!isYNode(yv) || !isNode(node)) {
      return;
    }
    links.set(yv, node);
    const linkChild = (child: unknown, key: string | number) => {
      if (hasValue(node, String(key))) {
        link(child, node[key]);
      }
    };
    if (yv instanceof Y.Map) {
      yv.forEach(linkChild);
    } else {
      const yItems = yv.toArray();
      yItems.forEach(linkChild);
      syncedItems.set(yv, yItems);
    }
  };

  const toYValue = (
    value: unknown,
    ancestors: readonly unknown[] = [],
  ): unknown => {
    if (!isNode(value)) {
      return value;
    }
    const nextAncestors = [...ancestors, value];
    let yNode: YNode;
    if (Array.isArray(value)) {
      yNode = new Y.Array();
      yNode.insert(0, toYItems(value, nextAncestors));
    } else {
      yNode = new Y.Map();
      for (const key of Object.keys(value)) {
        if (hasValue(value, key) && canSend(value[key], nextAncestors)) {
          yNode.set(key, toYValue(value[key], nextAncestors));
        }
      }
    }
    return yNode;
  };

  const toYItems = (
    items: unknown[],
    ancestors: readonly unknown[] = [],
  ): unknown[] =>
    Array.from(items, (item) =>
      canSend(item, ancestors) ? (toYValue(item, ancestors) ?? null) : null,
    );

  // Writes to `yNode` what changed in `node` since the snapshot `base`. Another
  // client can have changed `yNode` since then too.
  const send = (yNode: YNode, node: AnyObject, base: AnyObject) => {
    const next = snapshot(node) as AnyObject;
    if (next === base) {
      return;
    }
    if (yNode instanceof Y.Map) {
      sendMap(yNode, node, base, next);
    } else {
      sendArray(
        yNode,
        node as unknown as unknown[],
        base as unknown as unknown[],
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
      if (!hasValue(next, key)) {
        continue;
      }
      const isInBase = hasValue(base, key);
      if (isInBase && Object.is(base[key], next[key])) {
        continue;
      }
      const value = node[key];
      const yv = yMap.get(key);
      if (
        isInBase &&
        isNode(base[key]) &&
        toItemKey(base[key]) === toItemKey(next[key])
      ) {
        // Otherwise, another client replaced it, which wins.
        if (isYNode(yv) && links.get(yv) === value) {
          send(yv, value as AnyObject, base[key]);
        } else if (!isYNode(yv) && isEqual(base[key], toPlain(yv))) {
          yMap.set(key, toYValue(value));
          link(yMap.get(key), value);
        }
      } else if (!canSend(value, [])) {
        yMap.delete(key);
      } else if (isYNode(yv) && isEqual(value, toPlain(yv))) {
        link(yv, value);
      } else {
        yMap.set(key, toYValue(value));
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
    const yIndices = new Map(matchItems(syncedItems.get(yArray)!, yItems));
    // The index in `yArray` of each item of `next`, unless another client
    // deleted it.
    const nextYIndices: (number | undefined)[] = [];
    const added: number[] = [];
    // How far the items of `yItems` have moved, and where to insert next.
    let shift = 0;
    let cursor = 0;
    let baseStart = 0;
    let nextStart = 0;
    for (const [baseIndex, nextIndex] of [
      ...matchItems(Array.from(base, toItemKey), Array.from(next, toItemKey)),
      [base.length, next.length] as const,
    ]) {
      if (nextStart < nextIndex) {
        yArray.insert(cursor, toYItems(node.slice(nextStart, nextIndex)));
        for (let i = nextStart; i < nextIndex; ++i) {
          nextYIndices[i] = cursor++;
          added.push(i);
          ++shift;
        }
      }
      for (let i = baseStart; i < baseIndex; ++i) {
        const yIndex = yIndices.get(i);
        if (yIndex !== undefined) {
          yArray.delete(yIndex + shift--);
        }
      }
      const yIndex = yIndices.get(baseIndex);
      if (yIndex !== undefined) {
        nextYIndices[nextIndex] = yIndex + shift;
        cursor = yIndex + shift + 1;
        const yv = yItems[yIndex];
        const value = node[nextIndex];
        if (isNode(value) && base[baseIndex] !== next[nextIndex]) {
          if (isYNode(yv)) {
            send(yv, value, base[baseIndex] as AnyObject);
          } else {
            yArray.delete(yIndex + shift);
            yArray.insert(yIndex + shift, [toYValue(value)]);
            added.push(nextIndex);
          }
        }
      }
      baseStart = baseIndex + 1;
      nextStart = nextIndex + 1;
    }
    // Read back, since Yjs copies a `Uint8Array`.
    const nextYItems = yArray.toArray();
    added.forEach((i) => link(nextYItems[nextYIndices[i]!], node[i]));
    syncedItems.set(
      yArray,
      Array.from(next, (_, i) =>
        nextYIndices[i] === undefined ? deleted : nextYItems[nextYIndices[i]!],
      ),
    );
  };

  const receiveMap = (
    yMap: Y.Map<unknown>,
    node: AnyObject,
    keys: Iterable<string>,
  ) => {
    for (const key of keys) {
      const isOwn = Object.prototype.hasOwnProperty.call(node, key);
      if (key === '__proto__' || (isOwn && !hasValue(node, key))) {
        continue;
      }
      if (yMap.has(key)) {
        const yv = yMap.get(key);
        if (isYNode(yv) && links.has(yv) && links.get(yv) === node[key]) {
          continue;
        }
        const plain = toPlain(yv);
        if (!isOwn || !isEqual(node[key], plain)) {
          Reflect.set(node, key, plain);
        }
        link(yv, node[key]);
      } else if (isOwn && isSupported(node[key])) {
        Reflect.deleteProperty(node, key);
      }
    }
  };

  const receiveArray = (yArray: Y.Array<unknown>, node: unknown[]) => {
    const yItems = yArray.toArray();
    const items = [...node];
    const kept = new Map(
      matchItems(syncedItems.get(yArray)!, yItems).map(([i, j]) => [j, i]),
    );
    yItems.forEach((yv, j) => {
      const i = kept.get(j);
      const isText = yv instanceof Y.AbstractType && !isYNode(yv);
      const value = i === undefined || isText ? toPlain(yv) : items[i];
      if (!Object.is(node[j], value)) {
        node[j] = value;
      }
      if (i === undefined) {
        link(yv, node[j]);
      }
    });
    node.length = yItems.length;
    syncedItems.set(yArray, yItems);
  };

  // The snapshot of the state when it was equal to `yRoot` last.
  let synced: AnyObject;

  const sendAll = () => {
    if (snapshot(root) === synced) {
      return;
    }
    const write = () => {
      const base = synced;
      // Set first, so that an error doesn't make the observer send this again.
      synced = snapshot(root) as AnyObject;
      send(yRoot, root, base);
    };
    if (yRoot.doc) {
      yRoot.doc.transact(write, options.transactionOrigin);
    } else {
      write();
    }
  };

  const receiveEvents = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
    // First, since what is received replaces the writes that aren't sent yet.
    sendAll();
    batchAsWrite(() => {
      for (const event of events) {
        // The text in a shared type is a string in the state.
        let target: Y.AbstractType<unknown> | null = event.target;
        while (target && !isYNode(target)) {
          target = target.parent;
        }
        const node = target && links.get(target);
        // `sendAll` can have moved it, which makes a new one.
        if (!node || target!._item?.deleted) {
          continue;
        }
        if (target instanceof Y.Map) {
          receiveMap(
            target,
            node,
            target === event.target ? event.keys.keys() : target.keys(),
          );
        } else {
          receiveArray(
            target as unknown as Y.Array<unknown>,
            node as unknown as unknown[],
          );
        }
      }
      synced = snapshot(root) as AnyObject;
    });
  };

  links.set(yRoot, root);
  batchAsWrite(() => {
    if (yRoot instanceof Y.Map) {
      receiveMap(yRoot, root, yRoot.keys());
      const snap = snapshot(root) as AnyObject;
      synced = {};
      yRoot.forEach((_, key) => {
        if (hasValue(snap, key)) {
          synced[key] = snap[key];
        }
      });
    } else {
      const items = root as unknown as unknown[];
      yRoot.toArray().forEach((yv, i) => {
        const plain = toPlain(yv);
        if (i >= items.length || !isEqual(items[i], plain)) {
          items.splice(i, 0, plain);
        }
        link(yv, items[i]);
      });
      syncedItems.set(yRoot, yRoot.toArray());
      synced = (snapshot(items) as unknown[]).slice(
        0,
        yRoot.length,
      ) as unknown as AnyObject;
    }
  });
  sendAll();
  const unsubscribe = subscribeInMicrotask(root, sendAll);
  yRoot.observeDeep(receiveEvents);

  return () => {
    sendAll();
    unsubscribe();
    yRoot.unobserveDeep(receiveEvents);
  };
}
