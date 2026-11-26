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
