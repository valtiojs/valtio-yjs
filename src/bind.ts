import {
  isProxyObject,
  snapshot,
  subscribe,
  unstable_batchAsWrite as batchAsWrite,
} from 'valtio/vanilla';
import * as Y from 'yjs';
import { matchItems } from './matchItems.js';
import {
  hasOwn,
  hasValue,
  isEqual,
  isGetter,
  isNode,
  isSupported,
  isSupportedItem,
  isYNode,
  keepUnsynced,
  toItem,
  toItemKey,
  toPlain,
  type AnyObject,
  type YNode,
} from './values.js';

type Change = {
  event: Y.YEvent<Y.AbstractType<unknown>>;
  keys: Set<string>;
  // The keys whose values in Yjs replace what was written to them before.
  newKeys: Set<string>;
};

type Options = {
  transactionOrigin?: unknown;
};

// Stands for an item that another client deleted, so it equals no item.
const deleted = Symbol();

// Has the snapshot of the state that any `bind` synced last with each array, in a
// `WeakSet` since the document can live longer than the state.
const syncedSnapshots = new WeakMap<Y.Array<unknown>, WeakSet<object>>();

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
    // A `Y.Map` stores the object itself, and refuses a subclass.
    return new Uint8Array(value);
  }
  if (!isNode(value)) {
    return value;
  }
  const nextAncestors = [...ancestors, value];
  if (Array.isArray(value)) {
    const yArray = new Y.Array();
    yArray.insert(0, toYItems(value, nextAncestors));
    return yArray;
  }
  const yMap = new Y.Map();
  for (const key of Object.keys(value)) {
    if (!hasValue(value, key)) {
      continue;
    }
    if (isSupported(value[key], nextAncestors)) {
      yMap.set(key, toYValue(value[key], nextAncestors));
    } else {
      warnUnsupported(value[key]);
    }
  }
  return yMap;
};

const toYItems = (items: unknown[], ancestors: readonly unknown[]): unknown[] =>
  Array.from(items, (item) => {
    if (!isSupportedItem(item, ancestors)) {
      warnUnsupported(item);
    }
    return toYValue(toItem(item, ancestors), ancestors);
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
 * applied to the proxy at once. The getters of objects, and values that Yjs can't
 * store, such as functions, aren't synced.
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
  if (!isProxyObject(p) || !isNode(p)) {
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

  const nodes = new WeakMap<object, AnyObject>();
  const yNodes = new WeakMap<AnyObject, Set<YNode>>();
  // What each array had in Yjs at the last sync, at the indices of the state.
  const syncedItems = new WeakMap<Y.Array<unknown>, unknown[]>();
  // The values of maps that the state has, and whether they were deleted.
  const syncedEntries = new WeakMap<Y.Item, boolean>();
  // The snapshot of the state at the last sync.
  let synced: AnyObject;
  let ownTransaction: Y.Transaction | undefined;
  let incomingChanges: ReadonlyMap<unknown, Change>;

  const setNode = (yNode: YNode, node: AnyObject) => {
    if (nodes.get(yNode) === node) {
      return;
    }
    nodes.set(yNode, node);
    const copies = yNodes.get(node) ?? new Set();
    yNodes.set(node, copies.add(yNode));
    // An object that moves leaves a deleted one behind each time, so two are checked.
    let checks = 0;
    for (const other of copies) {
      if (++checks > 2) {
        break;
      }
      copies.delete(other);
      if (!other._item?.deleted) {
        copies.add(other);
      }
    }
  };

  const link = (yv: unknown, value: unknown) => {
    if (!isYNode(yv) || !isNode(value)) {
      return;
    }
    setNode(yv, value);
    if (yv instanceof Y.Map) {
      yv._map.forEach((item) => syncedEntries.set(item, item.deleted));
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

  // For a `value` that is equal to what `yv` was at the last sync.
  const relink = (yv: unknown, value: unknown) => {
    if (!isYNode(yv) || !isNode(value)) {
      return;
    }
    setNode(yv, value);
    if (yv instanceof Y.Map) {
      yv.forEach((child, key) => {
        // Another client can have added it since then.
        if (nodes.has(child as object)) {
          relink(child, value[key]);
        }
      });
    } else {
      syncedItems.get(yv)!.forEach((child, i) => relink(child, value[i]));
    }
  };

  const linkEqual = (
    yv: unknown,
    value: unknown,
    base: unknown,
    ancestors: readonly unknown[],
  ) => {
    // Another client can have changed or deleted `yv` since the last sync.
    if (incomingChanges.size && isEqual(value, base, ancestors)) {
      relink(yv, value);
      return true;
    }
    const isDeleted = isYNode(yv) && yv._item?.deleted;
    if (!isDeleted && isEqual(value, toPlain(yv), ancestors)) {
      link(yv, value);
      return true;
    }
    return false;
  };

  const setSyncedEntry = (yMap: Y.Map<unknown>, key: string) => {
    const item = yMap._map.get(key);
    if (item) {
      syncedEntries.set(item, item.deleted);
    }
  };

  const isLinked = (yv: unknown, value: unknown) =>
    isNode(value) && nodes.get(yv as object) === value;

  // An object that is in the state twice has a copy for each place in Yjs.
  const hasOtherCopy = (yNode: YNode) => {
    const node = nodes.get(yNode)!;
    for (const other of yNodes.get(node)!) {
      if (
        other !== yNode &&
        nodes.get(other) === node &&
        !other._item?.deleted
      ) {
        return true;
      }
    }
    return false;
  };

  const getAncestors = (yNode: YNode): AnyObject[] => [
    ...(yNode === yRoot ? [] : getAncestors(yNode.parent as YNode)),
    nodes.get(yNode)!,
  ];

  // `base` is the snapshot of `node` at the last sync. `yNode` can be newer.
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
    const ancestors = getAncestors(yMap);
    for (const key of new Set([...Object.keys(base), ...Object.keys(next)])) {
      const wasValue = hasValue(base, key);
      if (
        (hasValue(next, key)
          ? wasValue && Object.is(base[key], next[key])
          : !wasValue) ||
        incomingChanges.get(yMap)?.newKeys.has(key)
      ) {
        continue;
      }
      const value = node[key];
      const yv = yMap.get(key);
      if (!hasValue(next, key)) {
        yMap.delete(key);
      } else if (isLinked(yv, value)) {
        send(yv as YNode, value as AnyObject, base[key] as AnyObject);
      } else if (!isSupported(value, ancestors)) {
        if (!wasValue || yMap.has(key)) {
          warnUnsupported(value);
          yMap.delete(key);
        }
      } else {
        if (!yMap.has(key) || !linkEqual(yv, value, base[key], ancestors)) {
          yMap.set(key, toYValue(value, ancestors));
          link(yMap.get(key), value);
        }
      }
      setSyncedEntry(yMap, key);
    }
  };

  const sendArray = (
    yArray: Y.Array<unknown>,
    node: unknown[],
    base: unknown[],
    next: unknown[],
  ) => {
    const ancestors = getAncestors(yArray);
    // Another `bind` of the same state can have sent the changes already.
    if (
      syncedSnapshots.get(yArray)?.has(next) &&
      isEqual(node, toPlain(yArray), ancestors)
    ) {
      link(yArray, node);
      return;
    }
    syncedSnapshots.set(yArray, new WeakSet([next]));
    const lastYItems = syncedItems.get(yArray)!;
    const yItems = yArray.toArray();
    const yIndices = new Map(matchItems(lastYItems, yItems));
    const lastItems = [...base];
    const lastKeys = lastItems.map(toItemKey);
    const nextKeys = Array.from(next, toItemKey);
    const lastKeySet = new Set(lastKeys);
    const nextKeySet = new Set(nextKeys);
    // An object that replaces an equal one in the same place isn't a change.
    nextKeys.forEach((key, j) => {
      if (lastKeySet.has(key)) {
        return;
      }
      const value = node[j];
      if (!isNode(value) || !isSupported(value, ancestors)) {
        return;
      }
      const i = [j, j + base.length - next.length].find(
        (index) =>
          isNode(lastItems[index]) &&
          !nextKeySet.has(lastKeys[index]) &&
          linkEqual(lastYItems[index], value, lastItems[index], ancestors),
      );
      if (i !== undefined) {
        lastItems[i] = next[j];
        lastKeys[i] = key;
      }
    });
    const matchedItems = matchItems(lastKeys, nextKeys);
    // Has no index for an item that another client deleted.
    const nextYIndices: (number | undefined)[] = [];
    const added: number[] = [];
    // How far the edits so far move the items of `yItems`.
    let shift = 0;
    let insertIndex = 0;
    let baseStart = 0;
    let nextStart = 0;
    for (const [baseEnd, nextEnd] of [
      ...matchedItems,
      [base.length, next.length] as const,
    ]) {
      if (nextStart < nextEnd) {
        const followingIndex =
          baseStart < base.length ? yIndices.get(baseStart) : yItems.length;
        // Another client can have deleted the item before, and inserted others
        // where it was.
        if (followingIndex !== undefined) {
          insertIndex = followingIndex + shift;
        }
        yArray.insert(
          insertIndex,
          toYItems(node.slice(nextStart, nextEnd), ancestors),
        );
        shift += nextEnd - nextStart;
        while (nextStart < nextEnd) {
          nextYIndices[nextStart] = insertIndex++;
          added.push(nextStart++);
        }
      }
      while (baseStart < baseEnd) {
        const yIndex = yIndices.get(baseStart++);
        if (yIndex !== undefined) {
          let length = 1;
          while (
            baseStart < baseEnd &&
            yIndices.get(baseStart) === yIndex + length
          ) {
            ++baseStart;
            ++length;
          }
          yArray.delete(yIndex + shift, length);
          shift -= length;
        }
      }
      if (yIndices.has(baseEnd)) {
        const yIndex = yIndices.get(baseEnd)! + shift;
        nextYIndices[nextEnd] = yIndex;
        insertIndex = yIndex + 1;
        if (lastItems[baseEnd] !== next[nextEnd] && isNode(next[nextEnd])) {
          const yv = yItems[yIndex - shift];
          const value = node[nextEnd] as AnyObject;
          if (isYNode(yv)) {
            send(yv, value, lastItems[baseEnd] as AnyObject);
          } else if (isSupported(value, ancestors)) {
            yArray.delete(yIndex);
            yArray.insert(yIndex, [toYValue(value, ancestors)]);
            added.push(nextEnd);
          }
        }
      }
      baseStart = baseEnd + 1;
      nextStart = nextEnd + 1;
    }
    // Read back, since a `Y.Array` stores a copy of a `Uint8Array`.
    const nextYItems = yArray.toArray();
    added.forEach((i) => link(nextYItems[nextYIndices[i]!], node[i]));
    syncedItems.set(
      yArray,
      Array.from(next, (_, i) =>
        nextYIndices[i] === undefined ? deleted : nextYItems[nextYIndices[i]!],
      ),
    );
  };

  const receiveValue = (yParent: YNode, key: string | number, yv: unknown) => {
    const node = nodes.get(yParent)!;
    const ancestors = getAncestors(yParent);
    const value = node[key];
    const plain = toPlain(yv);
    const canKeep = hasOwn(node, key) && isSupported(value, ancestors);
    if (!canKeep || !isEqual(value, plain, ancestors)) {
      node[key] =
        canKeep && isLinked(yv, value)
          ? keepUnsynced(plain, value, ancestors)
          : plain;
    }
    link(yv, node[key]);
  };

  const receiveMap = (yMap: Y.Map<unknown>, keys: Iterable<string>) => {
    const node = nodes.get(yMap)!;
    for (const key of keys) {
      setSyncedEntry(yMap, key);
      if (isGetter(node, key)) {
        continue;
      }
      if (yMap.has(key)) {
        receiveValue(yMap, key, yMap.get(key));
      } else if (hasOwn(node, key) && isSupported(node[key])) {
        delete node[key];
      }
    }
  };

  const receiveArray = (
    yArray: Y.Array<unknown>,
    event: Y.YEvent<Y.AbstractType<unknown>>,
  ) => {
    const node = nodes.get(yArray) as unknown as unknown[];
    const yItems = yArray.toArray();
    const items = [...node];
    const kept = new Map(
      matchItems(syncedItems.get(yArray)!, yItems).map(([i, j]) => [j, i]),
    );
    yItems.forEach((yv, j) => {
      const i = kept.get(j);
      const isNew = yv instanceof Y.AbstractType && !nodes.has(yv);
      if (i === undefined || isNew) {
        node[j] = toPlain(yv);
        link(yv, node[j]);
        return;
      }
      if (i !== j) {
        node[j] = items[i];
      }
      // Yjs has no event for an edit in what the same transaction adds.
      if (isYNode(yv) && event.adds(yv._item!)) {
        receiveValue(yArray, j, yv);
      }
    });
    node.length = yItems.length;
    syncedItems.set(yArray, yItems);
  };

  // The copies can differ now, so this place in the state gets its own object.
  const separate = (yNode: YNode) => {
    let yCopy = yNode;
    let yAncestor = yNode;
    while (yAncestor !== yRoot) {
      if (hasOtherCopy(yAncestor)) {
        yCopy = yAncestor;
      }
      yAncestor = yAncestor.parent as YNode;
    }
    const yParent = yCopy.parent as YNode;
    receiveValue(
      yParent,
      yParent instanceof Y.Map
        ? yCopy._item!.parentSub!
        : syncedItems.get(yParent)!.indexOf(yCopy),
      yCopy,
    );
  };

  const sendAll = (changes: typeof incomingChanges = new Map()) => {
    incomingChanges = changes;
    // Yjs throws for two inserts in a deleted array.
    if (snapshot(root) !== synced && !yRoot._item?.deleted) {
      doc.transact((transaction) => {
        // A `beforeTransaction` listener can have written in it already.
        ownTransaction = transaction.changed.size ? undefined : transaction;
        const base = synced;
        synced = snapshot(root) as AnyObject;
        send(yRoot, root, base);
      }, options.transactionOrigin);
    }
  };

  const receiveEvents = (
    events: Y.YEvent<Y.AbstractType<unknown>>[],
    transaction: Y.Transaction,
  ) => {
    if (transaction === ownTransaction) {
      return;
    }
    const changes = new Map<Y.AbstractType<unknown>, Change>();
    for (const event of events) {
      let { target } = event;
      let keys = [...transaction.changed.get(target as never)!];
      let newKeys = [...event.keys.keys()].filter((key) => {
        const item = event.target._map.get(key)!;
        return syncedEntries.get(item) !== item.deleted;
      });
      // Nothing follows the edits of a `Y.Text`, which is a string in the state.
      while (!nodes.has(target)) {
        keys = newKeys = [target._item!.parentSub!];
        target = target.parent!;
      }
      const change = changes.get(target) ?? {
        event,
        keys: new Set(),
        newKeys: new Set(),
      };
      keys.forEach((key) => change.keys.add(key!));
      newKeys.forEach((key) => change.newKeys.add(key));
      changes.set(target, change);
    }
    // First, since what is received replaces the writes that aren't sent yet.
    sendAll(changes);
    batchAsWrite(() => {
      for (const [target, { event, keys }] of changes) {
        // `sendAll` can have moved it, which makes a new one.
        if (!isYNode(target) || target._item?.deleted) {
          continue;
        }
        if (hasOtherCopy(target)) {
          separate(target);
        } else if (target instanceof Y.Map) {
          receiveMap(target, keys);
        } else {
          receiveArray(target, event);
        }
      }
      synced = snapshot(root) as AnyObject;
      for (const target of changes.keys()) {
        for (
          let yNode: typeof target | null = target;
          yNode;
          yNode = yNode.parent
        ) {
          const node = nodes.get(yNode);
          if (yNode instanceof Y.Array && node) {
            syncedSnapshots.set(yNode, new WeakSet([snapshot(node)]));
          }
        }
      }
    });
  };

  batchAsWrite(() => {
    if (yRoot instanceof Y.Map) {
      link(yRoot, root);
      receiveMap(yRoot, yRoot.keys());
      const snap = snapshot(root) as AnyObject;
      synced = {};
      yRoot.forEach((_, key) => {
        if (hasValue(snap, key)) {
          synced[key] = snap[key];
        }
      });
    } else {
      const items = root as unknown as unknown[];
      const oldItems = [...items];
      const yItems = yRoot.toArray();
      let used = 0;
      const merged = yItems.map((yv) => {
        const plain = toPlain(yv);
        return used < oldItems.length &&
          isEqual(toItem(oldItems[used], [root]), plain, [root])
          ? oldItems[used++]
          : plain;
      });
      [...merged, ...oldItems.slice(used)].forEach((item, i) => {
        if (i >= items.length || !Object.is(items[i], item)) {
          items[i] = item;
        }
      });
      link(yRoot, root);
      synced = (snapshot(items) as unknown[]).slice(
        0,
        yItems.length,
      ) as unknown as AnyObject;
    }
    // Before the subscribers of the state run, since they can write to Yjs.
    yRoot.observeDeep(receiveEvents);
  });

  let isBound = true;
  const unsubscribe = subscribe(root, () => {
    // Later, so that the writes of an array method are sent together.
    queueMicrotask(() => {
      if (isBound) {
        sendAll();
      }
    });
  });

  const stop = () => {
    isBound = false;
    unsubscribe();
    yRoot.unobserveDeep(receiveEvents);
  };
  try {
    sendAll();
  } catch (error) {
    // An observer can throw, and the caller gets no function that stops it.
    stop();
    throw error;
  }
  // It can be the transaction of the caller, which can write more in it.
  ownTransaction = undefined;

  return () => {
    if (isBound) {
      stop();
      sendAll();
    }
  };
}
