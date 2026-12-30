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

export const isYNode = (x: unknown): x is YNode =>
  x instanceof Y.Map || x instanceof Y.Array;

export const hasValue = (obj: object, key: string): boolean => {
  const desc = Reflect.getOwnPropertyDescriptor(obj, key);
  return !!desc && 'value' in desc;
};

// An object or an array in a proxy or a snapshot, whose contents are synced.
export const isNode = (x: unknown): x is AnyObject =>
  isObject(x) &&
  (isProxyObject(x) || hasValue(x, snapshotBrand as never)) &&
  !isRef(x) &&
  // `proxyMap` and `proxySet` keep their data in a closure.
  (Array.isArray(x) || !(Symbol.iterator in x)) &&
  !(x instanceof Y.AbstractType);

export const isSupported = (x: unknown): boolean =>
  isObject(x)
    ? x instanceof Uint8Array || isNode(x)
    : typeof x !== 'function' && typeof x !== 'symbol';

// A `Y.Map` can store a bigint, but a `Y.Array` can't.
export const isSupportedItem = (x: unknown): boolean =>
  isSupported(x) && typeof x !== 'bigint';

export const toItem = (x: unknown): unknown =>
  isSupportedItem(x) ? (x ?? null) : null;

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

// Copies all objects, since Yjs returns those that it stores.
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
  if (yv instanceof Uint8Array) {
    return new Uint8Array(yv);
  }
  if (Array.isArray(yv)) {
    return yv.map(toPlain);
  }
  return isObject(yv) && Object.getPrototypeOf(yv) === Object.prototype
    ? toPlainObject(Object.entries(yv))
    : yv;
};

// `plain` is a result of `toPlain`.
export const isEqual = (x: unknown, plain: unknown): boolean => {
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
  if (Array.isArray(x)) {
    return (
      Array.isArray(plain) &&
      x.length === plain.length &&
      plain.every((item, i) => isEqual(toItem(x[i]), item))
    );
  }
  if (!isObject(plain) || Array.isArray(plain) || plain instanceof Uint8Array) {
    return false;
  }
  const keys = Object.keys(x).filter(
    (key) => hasValue(x, key) && isSupported(x[key]),
  );
  return (
    keys.length === Object.keys(plain).length &&
    keys.every(
      (key) =>
        hasValue(plain, key) && isEqual(x[key], (plain as AnyObject)[key]),
    )
  );
};
