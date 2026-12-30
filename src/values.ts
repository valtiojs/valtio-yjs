import {
  isProxyObject,
  unstable_getObjectId as getObjectId,
  unstable_isRef as isRef,
  unstable_snapshotBrand as snapshotBrand,
} from 'valtio/vanilla';
import * as Y from 'yjs';

export type AnyObject = Record<string, unknown>;
export type YNode = Y.Map<unknown> | Y.Array<unknown>;

export const isObject = (x: unknown): x is object =>
  typeof x === 'object' && x !== null;

export const isYNode = (x: unknown): x is YNode =>
  x instanceof Y.Map || x instanceof Y.Array;

// Whether the key is there and isn't a getter.
export const hasValue = (obj: object, key: string): boolean => {
  const desc = Reflect.getOwnPropertyDescriptor(obj, key);
  return !!desc && 'value' in desc;
};

// Whether it is an object or an array, in a proxy or a snapshot, to sync deeply.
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
    : // Yjs takes a bigint in a `Y.Map` only.
      typeof x !== 'function' && typeof x !== 'symbol' && typeof x !== 'bigint';

// `null` stands for what a `Y.Array` can't store, which includes `undefined`.
export const toItem = (x: unknown): unknown =>
  isSupported(x) ? (x ?? null) : null;

// It is the same for a proxy and its snapshots.
export const toItemKey = (x: unknown): unknown =>
  isNode(x) ? getObjectId(x) : toItem(x);

// It copies plain objects too, so that the state doesn't share them with Yjs.
export const toPlain = (yv: unknown): unknown => {
  if (yv instanceof Y.Map) {
    const result: AnyObject = {};
    yv.forEach((child, key) => {
      if (key !== '__proto__') {
        result[key] = toPlain(child);
      }
    });
    return result;
  }
  if (yv instanceof Y.Array) {
    return yv.toArray().map(toPlain);
  }
  if (yv instanceof Y.AbstractType) {
    return yv.toJSON();
  }
  if (Array.isArray(yv)) {
    return yv.map(toPlain);
  }
  if (isObject(yv) && Object.getPrototypeOf(yv) === Object.prototype) {
    const result: AnyObject = {};
    Object.entries(yv).forEach(([key, child]) => {
      if (key !== '__proto__') {
        result[key] = toPlain(child);
      }
    });
    return result;
  }
  return yv;
};

// Compares a value of the state with a result of `toPlain`.
export const isEqual = (x: unknown, plain: unknown): boolean => {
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
