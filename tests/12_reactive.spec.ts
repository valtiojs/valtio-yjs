import { expect, it } from 'vitest';
import * as Y from 'yjs';
import { computed, effect, proxy } from 'valtio-reactive';
import { bind } from 'valtio-yjs';

type State = { todos: { title: string; done: boolean }[] };

const flush = () => new Promise<void>((resolve) => setTimeout(resolve));

it('syncs the state of valtio-reactive', async () => {
  const doc1 = new Y.Doc();
  const doc2 = new Y.Doc();
  doc1.on('update', (update: Uint8Array) => Y.applyUpdate(doc2, update));
  doc2.on('update', (update: Uint8Array) => Y.applyUpdate(doc1, update));
  const state1 = proxy<State>({ todos: [{ title: 'a', done: false }] });
  const state2 = proxy<State>({ todos: [] });
  bind(state1, doc1.getMap<State['todos']>('state'));
  bind(state2, doc2.getMap<State['todos']>('state'));

  const derived = computed({
    left: () => state2.todos.filter((todo) => !todo.done).length,
  });
  const log: string[] = [];
  effect(() => {
    log.push(
      `${state2.todos.map((todo) => todo.title).join()} ${derived.left}`,
    );
  });
  state1.todos.unshift({ title: 'b', done: false });
  state1.todos.push({ title: 'c', done: true });
  await flush();
  state1.todos[0]!.done = true;
  await flush();
  expect(log).toEqual(['a 1', 'b,a,c 2', 'b,a,c 1']);

  state2.todos[1]!.title = 'A';
  await flush();
  expect(state1.todos[1]!.title).toBe('A');
});
