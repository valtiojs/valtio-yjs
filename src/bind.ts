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
  isSupportedItem,
  isYNode,
  toItem,
  toItemKey,
  toPlain,
  type AnyObject,
  type YNode,
} from './values.js';

type Options = {
  transactionOrigin?: unknown;
};

// Stands for an item that another client deleted, so it equals no item.
const deleted = Symbol();

const warnUnsupported = (value: unknown) => {
  if (process.env.NODE_ENV !== 'production') {
    console.warn(
      'valtio-yjs does not sync this value, because Yjs cannot store it:',
      value,
    );
  }
};

const toYValue = (value: unknown, ancestors: readonly unknown[]): unknown => {
  if (value instanceof Uint8Array) {
    // Yjs keeps the object that it is given, and refuses a subclass.
    return new Uint8Array(value);
  }
  if (!isNode(value)) {
    return value;
  }
  if (Array.isArray(value)) {
    const yArray = new Y.Array();
    yArray.insert(0, toYItems(value, [...ancestors, value]));
    return yArray;
  }
  const yMap = new Y.Map();
  for (const key of Object.keys(value)) {
    if (hasValue(value, key)) {
      setYValue(yMap, key, value[key], [...ancestors, value]);
    }
  }
  return yMap;
};

const toYItems = (items: unknown[], ancestors: readonly unknown[]): unknown[] =>
  Array.from(items, (item) => {
    if (!isSupportedItem(item) || ancestors.includes(item)) {
      warnUnsupported(item);
      return null;
    }
    return toYValue(toItem(item), ancestors);
  });

const setYValue = (
  yMap: Y.Map<unknown>,
  key: string,
  value: unknown,
  ancestors: readonly unknown[],
) => {
  if (!isSupported(value) || ancestors.includes(value)) {
    warnUnsupported(value);
    yMap.delete(key);
  } else {
    yMap.set(key, toYValue(value, ancestors));
  }
};

/**
 * Keeps a proxy and a shared type of Yjs equal, in both directions, and returns
 * a function that stops it. It takes an object with a `Y.Map`, or an array with a
 * `Y.Array`, which must be in a `Y.Doc`.
 *
 * At first, the keys of a `Y.Map` replace those of the object, and the other keys
 * of the object are added to the `Y.Map`. For an array, the items of the `Y.Array`
 * come first, then those of the array that aren't equal and in the same place.
 *
 * Writes to the proxy are sent in a microtask. A change of the shared type is
 * applied to the proxy at once. Getters, and values that Yjs can't store, such as
 * functions, aren't synced.
 *
 * `options.transactionOrigin` is the origin of the Yjs transactions of `bind`.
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
  const { doc } = y;
  if (!doc) {
    throw new Error('bind() requires a shared type that is in a Y.Doc.');
  }
  const root = p as AnyObject;
  const yRoot = y as YNode;

  const nodes = new WeakMap<YNode, AnyObject>();
  const yNodes = new WeakMap<AnyObject, YNode[]>();
  // What each array had in Yjs at the last sync, at the indices of the state.
  const syncedItems = new WeakMap<Y.Array<unknown>, unknown[]>();

  // An object that is in the state twice has a copy for each place in Yjs.
  const hasOtherYNode = (node: AnyObject, yNode: YNode) =>
    !!yNodes
      .get(node)
      ?.some(
        (other) =>
          other !== yNode && nodes.get(other) === node && !other._item?.deleted,
      );

  const linkNode = (yNode: YNode, node: AnyObject) => {
    if (nodes.get(yNode) !== node) {
      nodes.set(yNode, node);
      yNodes.set(node, [
        ...(yNodes.get(node) ?? []).filter((other) => !other._item?.deleted),
        yNode,
      ]);
    }
  };

  const link = (yv: unknown, value: unknown) => {
    if (!isYNode(yv) || !isNode(value)) {
      return;
    }
    linkNode(yv, value);
    if (yv instanceof Y.Map) {
      yv.forEach((child, key) => {
        if (hasValue(value, key)) {
          link(child, value[key]);
        }
      });
    } else {
      const yItems = yv.toArray();
      yItems.forEach((child, i) => link(child, value[i]));
      syncedItems.set(yv, yItems);
    }
  };

  // `base` is the snapshot of `node` at the last sync. `yNode` can be newer.
  const send = (
    yNode: YNode,
    node: AnyObject,
    base: AnyObject,
    ancestors: readonly unknown[],
  ) => {
    const next = snapshot(node) as AnyObject;
    if (next === base) {
      return;
    }
    if (yNode instanceof Y.Map) {
      sendMap(yNode, node, base, next, [...ancestors, node]);
    } else {
      sendArray(
        yNode,
        node as unknown as unknown[],
        base as unknown as unknown[],
        next as unknown as unknown[],
        [...ancestors, node],
      );
    }
  };

  const sendMap = (
    yMap: Y.Map<unknown>,
    node: AnyObject,
    base: AnyObject,
    next: AnyObject,
    ancestors: readonly unknown[],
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
      const isSameNode =
        hasValue(base, key) &&
        isNode(base[key]) &&
        toItemKey(base[key]) === toItemKey(next[key]);
      if (isSameNode && isYNode(yv)) {
        // Otherwise, another client replaced it, which wins.
        if (nodes.get(yv) === value) {
          send(yv, value as AnyObject, base[key] as AnyObject, ancestors);
        }
      } else if (isSameNode && !isEqual(base[key], toPlain(yv))) {
        continue;
      } else {
        if (!yMap.has(key) || !isEqual(value, toPlain(yv))) {
          setYValue(yMap, key, value, ancestors);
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
    ancestors: readonly unknown[],
  ) => {
    const yItems = yArray.toArray();
    const matchedYItems = matchItems(syncedItems.get(yArray)!, yItems);
    // Another `bind` of the same state can have sent the changes already.
    if (
      matchedYItems.length < Math.max(base.length, yItems.length) &&
      isEqual(node, toPlain(yArray))
    ) {
      link(yArray, node);
      return;
    }
    const yIndices = new Map(matchedYItems);
    // Has no index for an item that another client deleted.
    const nextYIndices: (number | undefined)[] = [];
    const added: number[] = [];
    // How far the edits so far move the items of `yItems`.
    let shift = 0;
    let insertIndex = 0;
    let baseStart = 0;
    let nextStart = 0;
    for (const [baseEnd, nextEnd] of [
      ...matchItems(Array.from(base, toItemKey), Array.from(next, toItemKey)),
      [base.length, next.length] as const,
    ]) {
      if (nextStart < nextEnd) {
        yArray.insert(
          insertIndex,
          toYItems(node.slice(nextStart, nextEnd), ancestors),
        );
        for (let i = nextStart; i < nextEnd; ++i) {
          nextYIndices[i] = insertIndex++;
          added.push(i);
          ++shift;
        }
      }
      for (let i = baseStart; i < baseEnd; ++i) {
        if (yIndices.has(i)) {
          yArray.delete(yIndices.get(i)! + shift--);
        }
      }
      if (yIndices.has(baseEnd)) {
        const yIndex = yIndices.get(baseEnd)! + shift;
        nextYIndices[nextEnd] = yIndex;
        insertIndex = yIndex + 1;
        if (base[baseEnd] !== next[nextEnd] && isNode(next[nextEnd])) {
          const yv = yItems[yIndex - shift];
          const value = node[nextEnd] as AnyObject;
          if (isYNode(yv)) {
            send(yv, value, base[baseEnd] as AnyObject, ancestors);
          } else if (!ancestors.includes(value)) {
            yArray.delete(yIndex);
            yArray.insert(yIndex, toYItems([value], ancestors));
            added.push(nextEnd);
          }
        }
      }
      baseStart = baseEnd + 1;
      nextStart = nextEnd + 1;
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
      const value = node[key];
      if (!yMap.has(key)) {
        if (isOwn && isSupported(value)) {
          Reflect.deleteProperty(node, key);
        }
        continue;
      }
      const yv = yMap.get(key);
      if (isYNode(yv) && nodes.has(yv) && nodes.get(yv) === value) {
        continue;
      }
      if (
        yv instanceof Y.Map &&
        isNode(value) &&
        !Array.isArray(value) &&
        !hasOtherYNode(value, yv)
      ) {
        // In place, to keep its getters and functions.
        linkNode(yv, value);
        receiveMap(yv, value, [...yv.keys(), ...Object.keys(value)]);
        continue;
      }
      const plain = toPlain(yv);
      if (!isOwn || !isEqual(value, plain)) {
        Reflect.set(node, key, plain);
      }
      link(yv, node[key]);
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

  // Another client changed only one copy, so the state gets a copy for it too.
  const separate = (yNode: YNode) => {
    let yCopy = yNode;
    for (let y = yNode; y !== yRoot; y = y.parent as YNode) {
      if (hasOtherYNode(nodes.get(y)!, y)) {
        yCopy = y;
      }
    }
    const yParent = yCopy.parent as YNode;
    const parent = nodes.get(yParent)!;
    const key =
      yParent instanceof Y.Map
        ? yCopy._item!.parentSub!
        : yParent.toArray().indexOf(yCopy);
    const plain = toPlain(yCopy);
    if (!isEqual(parent[key], plain)) {
      parent[key] = plain;
      link(yCopy, parent[key]);
    }
  };

  // The snapshot of the state when it was equal to `yRoot` last.
  let synced: AnyObject;

  const sendAll = () => {
    const base = synced;
    synced = snapshot(root) as AnyObject;
    if (synced !== base) {
      doc.transact(
        () => send(yRoot, root, base, []),
        options.transactionOrigin,
      );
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
        const node = target && nodes.get(target);
        // `sendAll` can have moved it, which makes a new one.
        if (!node || target!._item?.deleted) {
          continue;
        }
        if (hasOtherYNode(node, target as YNode)) {
          separate(target as YNode);
        } else if (target instanceof Y.Map) {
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

  linkNode(yRoot, root);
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
      const rest = [...items];
      const yItems = yRoot.toArray();
      const merged = yItems.map((yv) => {
        const plain = toPlain(yv);
        return rest.length && isEqual(toItem(rest[0]), plain)
          ? rest.shift()
          : plain;
      });
      [...merged, ...rest].forEach((item, i) => {
        if (!Object.is(items[i], item)) {
          items[i] = item;
        }
      });
      yItems.forEach((yv, i) => link(yv, items[i]));
      syncedItems.set(yRoot, yItems);
      synced = (snapshot(items) as unknown[]).slice(
        0,
        yItems.length,
      ) as unknown as AnyObject;
    }
  });

  let isBound = true;
  let isScheduled = false;
  const unsubscribe = subscribe(root, () => {
    if (!isScheduled) {
      isScheduled = true;
      // The writes of an array method, such as `splice`, are sent together.
      queueMicrotask(() => {
        isScheduled = false;
        if (isBound) {
          sendAll();
        }
      });
    }
  });
  yRoot.observeDeep(receiveEvents);
  sendAll();

  return () => {
    if (isBound) {
      isBound = false;
      sendAll();
      unsubscribe();
      yRoot.unobserveDeep(receiveEvents);
    }
  };
}
