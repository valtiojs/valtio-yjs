import {
  isProxyObject,
  unstable_getObjectId as getObjectId,
  unstable_isRef as isRef,
  unstable_snapshotBrand as snapshotBrand,
} from 'valtio/vanilla';
import * as Y from 'yjs';

export type AnyObject = Record<string, unknown>;
export type YNode = Y.Map<unknown> | Y.Array<unknown>;

const isObject = (x: unknown): x is object =>
  typeof x === 'object' && x !== null;

const isPlainObject = (x: unknown): x is AnyObject =>
  isObject(x) && Object.getPrototypeOf(x) === Object.prototype;

export const isYNode = (x: unknown): x is YNode =>
  x instanceof Y.Map || x instanceof Y.Array;

export const hasOwn = (obj: object, key: PropertyKey) =>
  Object.prototype.hasOwnProperty.call(obj, key);

export const hasValue = (obj: object, key: PropertyKey) => {
  const desc = Reflect.getOwnPropertyDescriptor(obj, key);
  return !!desc && 'value' in desc;
};

// An object or an array in a proxy or a snapshot, whose contents are synced.
export const isNode = (x: unknown): x is AnyObject =>
  isObject(x) &&
  (isProxyObject(x) || hasValue(x, snapshotBrand)) &&
  !isRef(x) &&
  // `proxyMap` and `proxySet` keep their data in a closure.
  (Array.isArray(x) || !(Symbol.iterator in x)) &&
  !(x instanceof Y.AbstractType) &&
  !(x instanceof Y.Doc);

// An object that is one of its own `ancestors` can't be stored.
export const isSupported = (x: unknown, ancestors: readonly unknown[] = []) =>
  isObject(x)
    ? x instanceof Uint8Array || (isNode(x) && !ancestors.includes(x))
    : typeof x !== 'function' &&
      typeof x !== 'symbol' &&
      // Yjs stores 64 bits.
      (typeof x !== 'bigint' || BigInt.asIntN(64, x) === x);

// A `Y.Map` can store a bigint, but a `Y.Array` can't.
export const isSupportedItem = (x: unknown, ancestors?: readonly unknown[]) =>
  isSupported(x, ancestors) && typeof x !== 'bigint';

export const toItem = (x: unknown, ancestors?: readonly unknown[]) =>
  isSupportedItem(x, ancestors) ? (x ?? null) : null;

// A proxy and its snapshots have the same key.
export const toItemKey = (x: unknown): unknown =>
  isNode(x) ? getObjectId(x) : toItem(x);

const toPlainObject = (entries: Iterable<[string, unknown]>): AnyObject => {
  const result: AnyObject = {};
  for (const [key, value] of entries) {
    if (key !== '__proto__') {
      result[key] = toPlain(value);
    }
  }
  return result;
};

// Copies all objects, since Yjs returns those that it stores. Other clients get them
// without their class.
export const toPlain = (yv: unknown): unknown => {
  if (yv instanceof Y.Map) {
    return toPlainObject(yv.entries());
  }
  if (yv instanceof Y.Array) {
    return yv.toArray().map(toPlain);
  }
  if (yv instanceof Y.AbstractType) {
    return yv.toJSON();
  }
  // Its contents are a document of their own.
  if (yv instanceof Y.Doc) {
    return null;
  }
  if (yv instanceof Uint8Array) {
    return new Uint8Array(yv);
  }
  if (Array.isArray(yv)) {
    // Not `map`, since it keeps a hole, which Yjs sends as `undefined`.
    return Array.from(yv, toPlain);
  }
  return isObject(yv) ? toPlainObject(Object.entries(yv)) : yv;
};

// A class has its getters in its prototype.
export const isGetter = (obj: object, key: string) => {
  let owner: object | null = obj;
  while (owner && !hasOwn(owner, key)) {
    owner = Object.getPrototypeOf(owner);
  }
  return !!owner && !hasValue(owner, key);
};

// Whether `x` is stored in Yjs as `plain`, which is a result of `toPlain`.
export const isEqual = (
  x: unknown,
  plain: unknown,
  ancestors: readonly unknown[] = [],
): boolean => {
  if (x instanceof Uint8Array) {
    return (
      plain instanceof Uint8Array &&
      x.length === plain.length &&
      x.every((byte, i) => byte === plain[i])
    );
  }
  if (!isNode(x)) {
    return Object.is(x, plain);
  }
  const nextAncestors = [...ancestors, x];
  if (Array.isArray(x)) {
    return (
      Array.isArray(plain) &&
      x.length === plain.length &&
      plain.every((item, i) =>
        isEqual(toItem(x[i], nextAncestors), item, nextAncestors),
      )
    );
  }
  if (!isPlainObject(plain)) {
    return false;
  }
  const keys = Object.keys(x).filter(
    (key) => hasValue(x, key) && isSupported(x[key], nextAncestors),
  );
  const plainKeys = Object.keys(plain).filter((key) => !isGetter(x, key));
  return (
    keys.length === plainKeys.length &&
    keys.every(
      (key) =>
        hasValue(plain, key) && isEqual(x[key], plain[key], nextAncestors),
    )
  );
};

// Yjs has no class, no getters and no functions, so only the state has them.
export const keepUnsynced = (
  plain: unknown,
  x: unknown,
  ancestors: readonly unknown[],
): unknown => {
  if (!isPlainObject(plain) || !isNode(x) || Array.isArray(x)) {
    return plain;
  }
  for (const key of Object.keys(plain)) {
    if (isGetter(x, key)) {
      delete plain[key];
    }
  }
  for (const key of Object.keys(x)) {
    if (isGetter(x, key)) {
      const desc = Reflect.getOwnPropertyDescriptor(x, key)!;
      Object.defineProperty(plain, key, desc);
    } else if (hasOwn(plain, key)) {
      plain[key] = keepUnsynced(plain[key], x[key], ancestors);
    } else if (!isSupported(x[key], ancestors)) {
      plain[key] = x[key];
    }
  }
  return Object.setPrototypeOf(plain, Object.getPrototypeOf(x));
};
