// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render } from 'preact';
import { clear } from 'idb-keyval';
import { App } from '../../src/app';
import { listQueue } from '../../src/lib/queue';
import { loadSession, markDone, resolveSession, saveSession } from '../../src/lib/session';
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
  const all = [...root.querySelectorAll('button')];
  const b = all.find((x) => x.textContent?.trim() === text) ?? all.find((x) => x.textContent?.includes(text));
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
    await click(el, 'Terminar');
    await until(() => !!el.textContent?.includes('Entreno terminado'), 'summary');
    await until(() => be.posts.length === 1, 'background post');
    expect(be.posts[0].map((e) => e.exercise)).toEqual(['Predicador curl uni']);
  });
});

const sets = [{ weight: 40, reps: 8, rir: 1 }];

describe('app: finish confirmation', () => {
  async function bootWithDone(be: Backend, n: number) {
    let s = resolveSession(null, be.state);
    for (const name of s.plan.slice(0, n)) s = markDone(s, name, sets, '', undefined);
    saveSession(s);
    const el = await boot(be);
    await click(el, 'Continuar entreno');
    return el;
  }

  it('asks for confirmation and mentions the pending exercises; nothing is sent yet', async () => {
    const be = installBackend();
    const el = await bootWithDone(be, 3);
    await click(el, 'Terminar entreno');
    expect(el.textContent).toContain('¿Terminar entreno?');
    expect(el.textContent).toContain('Hiciste 3 de 10 ejercicios. Los que faltan no se registran.');
    await tick(20);
    expect(be.posts).toHaveLength(0);
    expect(await listQueue()).toHaveLength(0);
  });

  it('"Seguir entrenando" closes the dialog without queueing anything', async () => {
    const be = installBackend();
    const el = await bootWithDone(be, 2);
    await click(el, 'Terminar entreno');
    await click(el, 'Seguir entrenando');
    expect(el.textContent).not.toContain('¿Terminar entreno?');
    expect(el.textContent).toContain('2 / 10 hechos');
    expect(await listQueue()).toHaveLength(0);
  });

  it('confirming marks the session finished, goes to the summary and queues each exercise once', async () => {
    const be = installBackend();
    const el = await bootWithDone(be, 2);
    await click(el, 'Terminar entreno');
    const confirm = buttonByText(el, 'Terminar') ;
    // Double tap must not enqueue twice.
    confirm.click();
    confirm.click();
    await until(() => !!el.textContent?.includes('Entreno terminado'), 'summary');
    await until(() => be.posts.length >= 1, 'background post');
    expect(be.posts.flat()).toHaveLength(2);
    expect(loadSession()?.finishedAt).toBeTypeOf('number');
    expect(loadSession()?.entryIds).toHaveLength(2);
  });

  it('finishing the last exercise opens the dialog without the pending warning', async () => {
    const be = installBackend();
    const el = await bootWithDone(be, 9);
    await logExercise(el, 'Sugerido');
    await until(() => !!el.textContent?.includes('¿Terminar entreno?'), 'dialog');
    expect(el.textContent).not.toContain('Los que faltan no se registran');
    expect(await listQueue()).toHaveLength(0);
  });
});

describe('app: verified success', () => {
  const finishOne = async (el: HTMLElement) => {
    await click(el, 'Empezar entreno');
    await logExercise(el, 'Predicador curl uni');
    await until(() => !!el.textContent?.includes('1 / 10 hechos'), 'main after save');
    await click(el, 'Terminar entreno');
    await click(el, 'Terminar');
  };
  const toastText = () => document.body.querySelector('.toast')?.textContent ?? '';

  it('shows the success toast only after the server acknowledged every id', async () => {
    const be = installBackend();
    const el = await boot(be);
    await finishOne(el);
    await until(() => toastText().includes('✓ Rutina registrada con éxito'), 'success toast');
  });

  it('shows no success while offline, then the dated confirmation when a retry gets through', async () => {
    const be = installBackend();
    be.offline = true;
    const el = await boot(be);
    await finishOne(el);
    await until(() => toastText().includes('Guardado en el teléfono'), 'neutral toast');
    expect(toastText()).not.toContain('registrada');
    be.offline = false;
    window.dispatchEvent(new Event('online'));
    await until(() => toastText().includes('Rutina del 25/11 registrada correctamente'), 'late confirmation');
  });

  it('does not claim success when the server acknowledges only part of the session', async () => {
    const be = installBackend();
    const el = await boot(be);
    await click(el, 'Empezar entreno');
    await logExercise(el, 'Predicador curl uni');
    await until(() => !!el.textContent?.includes('1 / 10 hechos'), 'main');
    await logExercise(el, 'Squat Smith');
    await until(() => !!el.textContent?.includes('2 / 10 hechos'), 'main 2');
    // Withhold the first id of the next POST: wrap fetch to learn ids lazily.
    const orig = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (u: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const { entries } = JSON.parse(String(init.body)) as { entries: Entry[] };
        be.withhold = new Set([entries[0].id]);
      }
      return orig(u, init);
    }));
    await click(el, 'Terminar entreno');
    await click(el, 'Terminar');
    await until(() => be.posts.length >= 1, 'post');
    await tick(50);
    expect(toastText()).not.toContain('registrada');
    expect(toastText()).toContain('Guardado en el teléfono');
  });

  it('retries periodically while the queue is not empty', async () => {
    const be = installBackend();
    be.offline = true;
    const el = await boot(be);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await finishOne(el);
    await until(() => toastText().includes('Guardado en el teléfono'), 'neutral toast');
    be.offline = false;
    vi.advanceTimersByTime(30_000);
    await until(() => toastText().includes('Rutina del 25/11 registrada correctamente'), 'periodic confirmation');
  });

  it('remembers unconfirmed sessions across app restarts', async () => {
    const be = installBackend();
    be.offline = true;
    const el = await boot(be);
    await finishOne(el);
    await until(() => toastText().includes('Guardado en el teléfono'), 'neutral toast');
    render(null, el);
    el.remove();
    be.offline = false;
    await boot(be);
    await until(() => toastText().includes('Rutina del 25/11 registrada correctamente'), 'confirmation after restart');
  });
});

describe('app: home lock', () => {
  it('after finishing, Home is locked for the rest of the day', async () => {
    const be = installBackend();
    const el = await boot(be);
    await click(el, 'Empezar entreno');
    await logExercise(el, 'Predicador curl uni');
    await until(() => !!el.textContent?.includes('1 / 10 hechos'), 'main');
    await click(el, 'Terminar entreno');
    await click(el, 'Terminar');
    await until(() => !!el.textContent?.includes('Entreno terminado'), 'summary');
    await click(el, 'Listo');
    await until(() => !!el.textContent?.includes('Entreno de hoy terminado'), 'locked home');
    expect(el.textContent).toContain('Próximo entreno: Rutina B — disponible mañana, jue 26/11');
    expect((el.querySelector('.btn.start') as HTMLButtonElement).disabled).toBe(true);
  });

  it('reopening the app the same day keeps Home locked', async () => {
    const be = installBackend();
    let s = resolveSession(null, be.state);
    s = { ...markDone(s, s.plan[0], sets, '', undefined), finishedAt: 1, entryIds: [] };
    saveSession(s);
    const el = await boot(be);
    expect(el.textContent).toContain('Entreno de hoy terminado');
  });
});
