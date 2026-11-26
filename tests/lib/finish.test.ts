// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { clear } from 'idb-keyval';
import {
  addAwaiting, confirmationMessage, loadAwaiting, settleAwaiting, enqueueSession, recoverUnfinished,
} from '../../src/lib/finish';
import { enqueue, listQueue } from '../../src/lib/queue';
import { markDone, resolveSession, swapExercise } from '../../src/lib/session';
import type { AppState } from '../../src/lib/types';
import { catalog } from './catalog';

const state: AppState = {
  today: '2026-11-25',
  lastSession: { date: '2026-11-23', routine: 'B' },
  nextRoutine: 'A',
  exercises: catalog,
  history: {},
};
const sets = [{ weight: 40, reps: 8, rir: 1 }];

beforeEach(async () => { await clear(); localStorage.clear(); });

describe('enqueueSession', () => {
  it('enqueues every done exercise and records the ids on the session', async () => {
    let s = resolveSession(null, state);
    s = markDone(s, 'Banca', sets, 'ok', undefined);
    s = markDone(s, 'Pulldown', sets, '', undefined);
    const out = await enqueueSession(s, enqueue);
    const queued = await listQueue();
    expect(queued.map((e) => e.exercise)).toEqual(['Banca', 'Pulldown']);
    expect(out.entryIds).toEqual(queued.map((e) => e.id));
  });

  it('is a no-op when the session already enqueued its entries', async () => {
    let s = resolveSession(null, state);
    s = markDone(s, 'Banca', sets, '', undefined);
    const once = await enqueueSession(s, enqueue);
    const twice = await enqueueSession(once, enqueue);
    expect(twice).toBe(once);
    expect(await listQueue()).toHaveLength(1);
  });
});

describe('recoverUnfinished', () => {
  const yesterday = { ...state, today: '2026-11-24' };

  it('enqueues a previous-day session that was never finished, so its sets are not lost', async () => {
    let s = resolveSession(null, yesterday);
    s = markDone(s, 'Banca', sets, '', undefined);
    const out = await recoverUnfinished(s, '2026-11-25', enqueue);
    const queued = await listQueue();
    expect(queued.map((e) => [e.exercise, e.date])).toEqual([['Banca', '2026-11-24']]);
    expect(out?.finishedAt).toBeTypeOf('number');
    expect(loadAwaiting()).toEqual([{ date: '2026-11-24', ids: queued.map((e) => e.id) }]);
  });

  it('leaves today, finished or empty sessions alone', async () => {
    const empty = resolveSession(null, yesterday);
    const today = markDone(resolveSession(null, state), 'Banca', sets, '', undefined);
    const finished = { ...markDone(empty, 'Banca', sets, '', undefined), finishedAt: 1, entryIds: ['x'] };
    expect(await recoverUnfinished(null, '2026-11-25', enqueue)).toBeNull();
    expect(await recoverUnfinished(empty, '2026-11-25', enqueue)).toBeNull();
    expect(await recoverUnfinished(today, '2026-11-25', enqueue)).toBeNull();
    expect(await recoverUnfinished(finished, '2026-11-25', enqueue)).toBeNull();
    expect(await listQueue()).toHaveLength(0);
  });
});

describe('skipped exercises never reach the queue', () => {
  it('enqueues only done items with at least one set (no entries for pending, swapped-out or empty ones)', async () => {
    let s = resolveSession(null, state);
    s = swapExercise(s, 'Lateral polea', 'Lateral raises');
    s = markDone(s, 'Banca', sets, '', undefined);
    s = markDone(s, 'Pulldown', [], '', undefined); // degenerate: no sets
    const out = await enqueueSession(s, enqueue);
    const queued = await listQueue();
    expect(queued.map((e) => e.exercise)).toEqual(['Banca']);
    expect(queued.every((e) => e.sets.length >= 1)).toBe(true);
    expect(out.entryIds).toHaveLength(1);
  });
});

describe('awaiting confirmation', () => {
  it('persists groups and confirms one only when none of its ids is still queued', () => {
    addAwaiting('2026-11-25', ['a', 'b']);
    expect(loadAwaiting()).toEqual([{ date: '2026-11-25', ids: ['a', 'b'] }]);
    expect(settleAwaiting(new Set(['b']))).toEqual([]);
    expect(loadAwaiting()).toHaveLength(1);
    expect(settleAwaiting(new Set())).toEqual([{ date: '2026-11-25', ids: ['a', 'b'] }]);
    expect(loadAwaiting()).toEqual([]);
  });

  it('tolerates garbage in storage', () => {
    localStorage.setItem('gtracker.awaiting', '{bad');
    expect(loadAwaiting()).toEqual([]);
  });

  it('words the confirmation differently for the immediate and the late case', () => {
    const g = { date: '2026-11-25', ids: ['a'] };
    expect(confirmationMessage(g, true)).toBe('✓ Rutina registrada con éxito');
    expect(confirmationMessage(g, false)).toBe('Rutina del 25/11 registrada correctamente');
  });
});
