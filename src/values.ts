import {
  isProxyObject,
  unstable_getObjectId as getObjectId,
} from 'valtio/vanilla';
import * as Y from 'yjs';

export type AnyObject = Record<string, unknown>;
export type YNode = Y.Map<unknown> | Y.Array<unknown>;

// A `Uint8Array` is a value, as a string is.
export const isObject = (x: unknown): x is object =>
  typeof x === 'object' && x !== null && !(x instanceof Uint8Array);

export const isYNode = (x: unknown): x is YNode =>
  x instanceof Y.Map || x instanceof Y.Array;

export const hasValue = (obj: object, key: string) => {
  const desc = Reflect.getOwnPropertyDescriptor(obj, key);
  return !!desc && 'value' in desc;
};

// A class has its getters in its prototype.
export const isGetter = (obj: object, key: string): boolean => {
  const desc = Reflect.getOwnPropertyDescriptor(obj, key);
  const proto = Object.getPrototypeOf(obj);
  return desc ? !!desc.get : !!proto && isGetter(proto, key);
};

// An object or an array of the state, whose contents are synced.
export const isNode = (x: unknown): x is AnyObject =>
  isObject(x) &&
  isProxyObject(x) &&
  // `proxyMap` and `proxySet` keep their data in a closure.
  (Array.isArray(x) || !(Symbol.iterator in x)) &&
  !(x instanceof Y.AbstractType);

// Yjs refuses a subclass of `Uint8Array`, such as `Buffer`.
const isBytes = (x: unknown) =>
  x instanceof Uint8Array && x.constructor === Uint8Array;

export const isSupported = (x: unknown) =>
  x === null ||
  ['string', 'number', 'boolean', 'undefined'].includes(typeof x) ||
  isBytes(x) ||
  isNode(x);

// An array has `null` for what it can't store, so that the other items stay in place.
export const toItem = (x: unknown) => (isSupported(x) ? (x ?? null) : null);

// An object and its snapshots have the same key.
export const toKey = (x: unknown) => (isObject(x) ? getObjectId(x) : x);

// Copies the plain objects that Yjs stores, since the state is edited in place.
export const toPlain = (yv: unknown): unknown => {
  if (!isObject(yv)) {
    return yv;
  }
  if (yv instanceof Y.Doc) {
    return null;
  }
  if (yv instanceof Y.Array || Array.isArray(yv)) {
    return Array.from(yv as Iterable<unknown>, toPlain);
  }
  if (yv instanceof Y.AbstractType && !(yv instanceof Y.Map)) {
    return yv.toJSON();
  }
  const entries = yv instanceof Y.Map ? [...yv] : Object.entries(yv);
  return Object.fromEntries(entries.map(([key, v]) => [key, toPlain(v)]));
};

// Whether Yjs has `x` of the state as `plain`. An `undefined` key is a missing one.
export const isEqual = (x: unknown, plain: unknown): boolean => {
  if (!isNode(x) || !isObject(plain)) {
    return Object.is(x, plain);
  }
  if (Array.isArray(x) || Array.isArray(plain)) {
    return (
      Array.isArray(x) &&
      Array.isArray(plain) &&
      x.length === plain.length &&
      plain.every((item, i) => isEqual(toItem(x[i]), item))
    );
  }
  const keys = Object.keys(x).filter(
    (key) => hasValue(x, key) && isSupported(x[key]) && x[key] !== undefined,
  );
  return (
    keys.length ===
      Object.values(plain).filter((v) => v !== undefined).length &&
    keys.every((key) => isEqual(x[key], (plain as AnyObject)[key]))
  );
};
