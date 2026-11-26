import type { EntryDraft } from './queue';
import { toEntry, type Session } from './session';
import type { Entry } from './types';

/**
 * Queues every done exercise of the session exactly once. Entries are only created here (never while the
 * routine is in progress), so auto-flush can never send an unfinished session. The generated ids are stored
 * on the session, which doubles as the guard against enqueueing twice.
 */
export async function enqueueSession(
  s: Session, enqueue: (draft: EntryDraft) => Promise<Entry>,
): Promise<Session> {
  if (s.entryIds) return s;
  const entryIds: string[] = [];
  // Only exercises actually logged: pending, skipped or swapped-out ones never produce an entry.
  for (const d of s.done.filter((x) => x.sets.length > 0)) {
    const entry = await enqueue(toEntry(s, d.name, d.sets, d.note));
    entryIds.push(entry.id);
  }
  return { ...s, entryIds };
}

/**
 * A session from a previous day that was never finished (app closed, "Terminar" forgotten) still holds logged
 * sets only in localStorage. Finish it on the next start so those sets are queued instead of being discarded.
 * Returns the finished session, or null when there is nothing to recover.
 */
export async function recoverUnfinished(
  stored: Session | null, today: string, enqueue: (draft: EntryDraft) => Promise<Entry>,
): Promise<Session | null> {
  if (!stored || stored.date === today || stored.finishedAt) return null;
  if (!stored.done.some((d) => d.sets.length > 0)) return null;
  const queued = await enqueueSession(stored, enqueue);
  if (queued !== stored) addAwaiting(queued.date, queued.entryIds ?? []);
  return { ...queued, finishedAt: Date.now() };
}

const AWAITING_KEY = 'gtracker.awaiting';

/** A finished session whose entries the server has not acknowledged yet. */
export interface AwaitingGroup { date: string; ids: string[] }

export function loadAwaiting(): AwaitingGroup[] {
  try {
    const raw = localStorage.getItem(AWAITING_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as AwaitingGroup[]) : [];
  } catch {
    return [];
  }
}

function saveAwaiting(groups: AwaitingGroup[]): void {
  try { localStorage.setItem(AWAITING_KEY, JSON.stringify(groups)); } catch { /* storage unavailable */ }
}

export function addAwaiting(date: string, ids: string[]): void {
  if (!ids.length) return;
  saveAwaiting([...loadAwaiting().filter((g) => g.date !== date), { date, ids }]);
}

/**
 * Removes and returns the groups whose ids have all left the queue. The queue only drops ids the server
 * acknowledged (saved or duplicate), so "no id still queued" means the server confirmed the whole session.
 */
export function settleAwaiting(queuedIds: ReadonlySet<string>): AwaitingGroup[] {
  const groups = loadAwaiting();
  const confirmed = groups.filter((g) => g.ids.every((id) => !queuedIds.has(id)));
  if (confirmed.length) saveAwaiting(groups.filter((g) => !confirmed.includes(g)));
  return confirmed;
}

export function confirmationMessage(g: AwaitingGroup, immediate: boolean): string {
  if (immediate) return '✓ Rutina registrada con éxito';
  const [, m, d] = g.date.split('-');
  return `Rutina del ${d}/${m} registrada correctamente`;
}
