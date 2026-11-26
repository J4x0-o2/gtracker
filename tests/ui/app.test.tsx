// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render } from 'preact';
import { clear } from 'idb-keyval';
import { App } from '../../src/app';
import { listQueue } from '../../src/lib/queue';
import type { AppState, Entry } from '../../src/lib/types';
import { catalog } from '../lib/catalog';

export const baseState: AppState = {
  today: '2026-11-25',
  lastSession: { date: '2026-11-23', routine: 'B' },
  nextRoutine: 'A',
  exercises: catalog,
  history: {},
};

export interface Backend {
  posts: Entry[][];
  state: AppState;
  /** When set, POSTs fail with a network error. */
  offline: boolean;
  /** Ids the next POST should NOT acknowledge (simulates a partial ack). */
  withhold: Set<string>;
}

export function installBackend(state: AppState = baseState): Backend {
  const be: Backend = { posts: [], state, offline: false, withhold: new Set() };
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    const body = (b: unknown) => ({ ok: true, status: 200, json: async () => b });
    if (init?.method === 'POST') {
      if (be.offline) throw new TypeError('Failed to fetch');
      const { entries } = JSON.parse(String(init.body)) as { entries: Entry[] };
      be.posts.push(entries);
      return body({ ok: true, saved: entries.map((e) => e.id).filter((id) => !be.withhold.has(id)), duplicates: [] });
    }
    return body({ ok: true, ...be.state });
  }));
  return be;
}

export const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

export async function until(fn: () => boolean, label = 'condition') {
  for (let i = 0; i < 100; i++) {
    if (fn()) return;
    await tick(5);
  }
  throw new Error(`timed out waiting for ${label}`);
}

export function buttonByText(root: ParentNode, text: string): HTMLButtonElement {
  const b = [...root.querySelectorAll('button')].find((x) => x.textContent?.includes(text));
  if (!b) throw new Error(`no button "${text}" in: ${(root as HTMLElement).textContent}`);
  return b as HTMLButtonElement;
}

export async function click(root: ParentNode, text: string) {
  buttonByText(root, text).click();
  await tick();
}

export async function logExercise(root: HTMLElement, name: string) {
  await click(root, name);
  await until(() => !!root.querySelector('input.num'), 'exercise screen');
  const [w, r, i] = [...root.querySelectorAll<HTMLInputElement>('input.num')];
  for (const [el, v] of [[w, '40'], [r, '8'], [i, '1']] as const) {
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  await tick();
  await click(root, 'Terminar ejercicio');
}

let root: HTMLElement;

async function boot(be: Backend) {
  localStorage.setItem('gtracker.config', JSON.stringify({ url: 'https://x/exec', token: 't' }));
  root = document.createElement('div');
  document.body.appendChild(root);
  render(<App />, root);
  await until(() => !!root.querySelector('.btn.start'), 'home');
  expect(be).toBeDefined();
  return root;
}

beforeEach(async () => {
  localStorage.clear();
  await clear();
});

afterEach(() => {
  if (root) { render(null, root); root.remove(); }
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('app: instant save', () => {
  it('saving an exercise returns to the routine list with no network and nothing queued', async () => {
    const be = installBackend();
    const el = await boot(be);
    await click(el, 'Empezar entreno');
    await logExercise(el, 'Predicador curl uni');
    await until(() => !!el.textContent?.includes('1 / 10 hechos'), 'main after save');
    await tick(20);
    expect(be.posts).toHaveLength(0);
    expect(await listQueue()).toHaveLength(0);
  });

  it('finishing the workout enqueues each done exercise once and sends them in the background', async () => {
    const be = installBackend();
    const el = await boot(be);
    await click(el, 'Empezar entreno');
    await logExercise(el, 'Predicador curl uni');
    await until(() => !!el.textContent?.includes('1 / 10 hechos'), 'main after save');
    await click(el, 'Terminar entreno');
    await until(() => !!el.textContent?.includes('Entreno terminado'), 'summary');
    await until(() => be.posts.length === 1, 'background post');
    expect(be.posts[0].map((e) => e.exercise)).toEqual(['Predicador curl uni']);
  });
});
