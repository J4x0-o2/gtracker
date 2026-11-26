// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { formatTomorrowEs, localIsoDate } from '../../src/lib/format';
import { homeModel } from '../../src/lib/home';
import { markDone, resolveSession } from '../../src/lib/session';
import type { AppState } from '../../src/lib/types';
import { catalog } from './catalog';

const state = (over: Partial<AppState> = {}): AppState => ({
  today: '2026-11-25',
  lastSession: { date: '2026-11-23', routine: 'B' },
  nextRoutine: 'A',
  exercises: catalog,
  history: {},
  ...over,
});
const sets = [{ weight: 40, reps: 8, rir: 1 }];

describe('dates', () => {
  it('formats tomorrow as "día DD/MM", crossing month ends', () => {
    expect(formatTomorrowEs('2026-11-25')).toBe('jue 26/11');
    expect(formatTomorrowEs('2026-11-30')).toBe('mar 01/12');
  });
  it('formats the local calendar date', () => {
    expect(localIsoDate(new Date(2026, 10, 5, 23, 59))).toBe('2026-11-05');
  });
});

describe('next routine after a finished session', () => {
  const finished = (date: string, routine: 'A' | 'B') => ({
    ...markDone(resolveSession(null, state({ today: date, nextRoutine: routine, lastSession: null })), 'Banca', sets, '', undefined),
    finishedAt: 1,
  });

  it('flips locally from the finished session when the backend is stale', () => {
    const s = resolveSession(finished('2026-11-25', 'A'), state({ today: '2026-11-26', nextRoutine: 'A' }));
    expect(s.date).toBe('2026-11-26');
    expect(s.routine).toBe('B');
    expect(s.done).toEqual([]);
  });

  it('prefers the backend when its last session is newer than the local one', () => {
    const s = resolveSession(finished('2026-11-24', 'A'),
      state({ today: '2026-11-26', lastSession: { date: '2026-11-25', routine: 'B' }, nextRoutine: 'A' }));
    expect(s.routine).toBe('A');
  });

  it('uses the backend when the previous session was never finished', () => {
    const unfinished = { ...finished('2026-11-25', 'A'), finishedAt: undefined };
    expect(resolveSession(unfinished, state({ today: '2026-11-26', nextRoutine: 'B' })).routine).toBe('B');
  });
});

describe('home lock', () => {
  it('is locked for a session finished today and names the next routine and day', () => {
    const s = { ...markDone(resolveSession(null, state()), 'Banca', sets, '', undefined), finishedAt: 1 };
    const m = homeModel(state(), s);
    expect(m.locked).toEqual({ title: 'Entreno de hoy terminado', next: 'Próximo entreno: Rutina B — disponible mañana, jue 26/11' });
  });
  it('is not locked while the session is in progress', () => {
    expect(homeModel(state(), resolveSession(null, state())).locked).toBeNull();
  });
});
