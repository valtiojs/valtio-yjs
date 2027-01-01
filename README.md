# valtio-yjs 💊🚀

[![CI](https://img.shields.io/github/actions/workflow/status/valtiojs/valtio-yjs/ci.yml?branch=main)](https://github.com/valtiojs/valtio-yjs/actions?query=workflow%3ACI)
[![npm](https://img.shields.io/npm/v/valtio-yjs)](https://www.npmjs.com/package/valtio-yjs)
[![size](https://img.shields.io/bundlephobia/minzip/valtio-yjs)](https://bundlephobia.com/result?p=valtio-yjs)
[![discord](https://img.shields.io/discord/627656437971288081)](https://discord.gg/MrQdmzd)

valtio-yjs makes yjs state easy

## What is this

[valtio](https://github.com/pmndrs/valtio) is
a proxy state library for ReactJS and VanillaJS.
[yjs](https://github.com/yjs/yjs) is
an implementation of CRDT algorithm
(which allows to merge client data without server coordination).

valtio-yjs is a two-way binding to bridge them.

## Project status

It started as an experiment, and the experiment is finished.
Now, it's in alpha.
We encourage developers to try it in non-trivial apps, and find bugs.

## Install

The version to install depends on your version of Valtio:

| Valtio | valtio-yjs | Install                                   |
| ------ | ---------- | ----------------------------------------- |
| v3     | 0.8        | `npm install valtio valtio-yjs yjs`       |
| v2     | 0.7        | `npm install valtio@2 valtio-yjs@0.7 yjs` |

This README is for 0.8. For 0.7, see [its README](https://github.com/valtiojs/valtio-yjs/blob/v0.7.1/README.md). The [change log](./CHANGELOG.md) lists what changed.

## How to use it

```js
import * as Y from 'yjs';
import { proxy } from 'valtio';
import { bind } from 'valtio-yjs';

// create a new Y doc
const ydoc = new Y.Doc();

// create a Y map
const ymap = ydoc.getMap('mymap');

// create a valtio state
const state = proxy({});

// bind them
const unbind = bind(state, ymap);

// now you can mutate the state
state.text = 'hello';

// you can nest objects
state.obj = { count: 0 };

// and mutate the nested object value
++state.obj.count;

// you can use arrays too
state.arr = [1, 2, 3];

// mutating the array is also possible
state.arr.push(4);

// unbind them by calling the result
unbind();
```

`bind` takes an object with a `Y.Map`, or an array with a `Y.Array`. The `Y.Map` or `Y.Array` must be in a `Y.Doc`. If it is deleted from the one that it is in, the state keeps its values, but nothing is synced anymore. The proxy can come from `proxy` of `valtio`, with or without enhancers, or from [valtio-reactive](https://github.com/valtiojs/valtio-reactive).

If both sides have data when you bind them:

- **Object:** the values of the `Y.Map` replace those of the object, and the other keys of the object are added to the `Y.Map`. A nested object that both have is replaced as a whole, but it keeps its class, its getters, and values such as functions, though no reference to itself. The objects in a nested array don't.
- **Array:** the items of the `Y.Array` come first, then those of the array. If the array starts with items that the `Y.Array` has in the same order, those aren't added again.

If a document comes from a server or another client, call `bind` after the first sync. With an earlier `bind`, each client writes its first state to Yjs, and the values of one client replace those of the others, even if they are empty or `undefined`. To bind earlier, bind only empty objects and arrays, each to a shared type of its own, such as `bind(state.messages, ydoc.getArray('messages'))`.

Bind a state once. Two bindings of the same state can answer each other's changes, such as when a subscriber writes to the state too, so an item can be added twice, or the updates never end.

### When changes are sent

The writes to the proxy are sent in a microtask, in one Yjs transaction. If an update from another client arrives before that, they are sent first. A write to a key that the update changes too is dropped, and the value of the update stays. To set the origin of the transactions, such as for a `Y.UndoManager`, use the third argument of `bind`:

```js
bind(state, ymap, { transactionOrigin: 'my-app' });
```

So read the `Y.Map`, or call `undo`, in a later microtask than the write, such as after `await Promise.resolve()`.

A Yjs transaction, such as an update from another client, is applied to the proxy at once, in one `batch`.

In a callback of `subscribe` or in an `effect` of valtio-reactive, write to the state, not to the `Y.Map`. A write to the `Y.Map` there sends the state as it is, and it can be in the middle of an array method, such as `splice`. The same goes for unbinding there, so do it in a microtask.

### Values

- Objects become a `Y.Map` and arrays a `Y.Array`. Strings, numbers, booleans, `null` and `Uint8Array` are stored as they are. To change a `Uint8Array`, replace it, since a write to its bytes isn't seen.
- The getters of an object aren't synced. Each client computes its own, with the getters of its own state. An object that Yjs adds to the state later is a plain one without them, such as one that another client assigned to a key, or one that an undo brings back. So have getters only in objects that aren't replaced.
- Values that Yjs can't store, such as functions, `ref` objects, a `Date`, a `proxyMap`, a `proxySet` or an instance of another iterable class, aren't synced either, which warns in development. The same goes for an object inside itself. Other clients see `null` in place of such an array item, and no key in an object.
- `undefined` and a `bigint` that fits in a signed 64-bit integer are synced in an object. In an array, other clients see `null`.
- A `Y.Text` in the `Y.Map` or `Y.Array` is a string in the state. Edit it with Yjs, since writing the string in the state replaces the `Y.Text`. The same goes for moving an array item that has one.
- A plain object or array that other code stored in Yjs becomes a `Y.Map` or a `Y.Array` when you edit it in the state. Don't have it in the state twice, since `bind` can't separate it as described below.
- A subdocument (a `Y.Doc` in the `Y.Map` or `Y.Array`) is `null` in the state, so `bind` can't tell several apart. If an array has one, edit the array with Yjs, not in the state.
- Don't freeze the objects of the state. A change from Yjs is written to them, so it throws.

### Edits at the same time

`bind` compares the state with what it was when it was last synced, and sends what differs. If two clients edit different keys or items, both edits stay. A few cases to know:

- **Change an array in place**, such as with `push` and `splice`. An assignment such as `state.arr = state.arr.filter(fn)` replaces the whole array, so what others change in it at the same time is lost. The same goes for replacing an object instead of changing its keys.
- **Replacing an array item** deletes it and inserts another, so if two clients replace the same item, both new ones stay. An object that replaces an equal one in the same place isn't sent.
- **Moving an item** also deletes it and inserts it again, since Yjs has no move. What another client changes in the item at the same time is lost, and if two clients move it, it is there twice.
- **When several items change places**, such as two that are swapped, `bind` can't tell which one you moved, so either of them can be the one that is inserted again. Among equal strings or numbers in an array, it can't tell which one changed either, so if another client edits a value next to it, the result can differ from the edits. If they are `Y.Text`s, another one can be deleted.
- **An object that is in the state twice** is two objects in Yjs. If one of them changes in Yjs, such as by another client, the state gets two objects too. If an array has it twice and you remove one of them, `bind` can't tell which one. To refer to an object, keep its id instead.

A change in an array or an object takes time in proportion to the number of its items or keys: about 20 ms for an edit in 10,000 objects, and about 50 ms for an insert at the start of an array.

## Demos

Using `useSnapshot` in valtio and
`WebsocketProvider` in [y-websocket](https://github.com/yjs/y-websocket),
we can create multi-client React apps pretty easily.

- [Messages object](https://stackblitz.com/github/valtiojs/valtio-yjs/tree/main/examples/01_obj)
- [Messages array](https://stackblitz.com/github/valtiojs/valtio-yjs/tree/main/examples/02_array)
- [Minecraft + webrtc](https://stackblitz.com/github/valtiojs/valtio-yjs/tree/main/examples/03_minecraft)
