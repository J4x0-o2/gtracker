import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { ApiError, fetchState, loadCachedState, postEntries } from './lib/api';
import { localIsoDate } from './lib/format';
import { getConfig, isConfigured } from './lib/config';
import { alternativesFor, isBlocked } from './lib/plan';
import {
  addAwaiting, confirmationMessage, enqueueSession, loadAwaiting, recoverUnfinished, settleAwaiting,
} from './lib/finish';
import { enqueue, flush, listQueue, startAutoFlush } from './lib/queue';
import {
  loadSession, markDone, resolveSession, saveSession, swapExercise, type Session,
} from './lib/session';
import type { AppState, Entry, SetData } from './lib/types';
import { ConfirmFinish } from './ui/ConfirmFinish';
import { Exercise } from './ui/Exercise';
import { Home } from './ui/Home';
import { Main } from './ui/Main';
import { Queue } from './ui/Queue';
import { Setup } from './ui/Setup';
import { Splash } from './ui/Splash';
import { Summary } from './ui/Summary';
import { SwapSheet } from './ui/SwapSheet';

const RETRY_MS = 30_000;

type Screen = 'splash' | 'setup' | 'home' | 'main' | 'exercise' | 'queue' | 'summary';

export function App() {
  const [screen, setScreen] = useState<Screen>(isConfigured() ? 'splash' : 'setup');
  const [state, setState] = useState<AppState | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [queue, setQueue] = useState<Entry[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [swapOpen, setSwapOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const finishing = useRef(false);
  const [retrying, setRetrying] = useState(false);
  const [toast, setToast] = useState<{ text: string; warn: boolean } | null>(null);
  const [notice, setNotice] = useState('');
  const toastTimer = useRef<number | undefined>(undefined);

  const showToast = (text: string, warn = false) => {
    setToast({ text, warn });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  };

  const refreshQueue = useCallback(async () => setQueue(await listQueue()), []);

  // Sends the queue. A session is reported as registered only once the server acknowledged all its ids;
  // `immediate` is the date of the workout that was just finished (affects the wording only).
  const flushNow = useCallback(async (immediate?: string) => {
    const { url, token } = getConfig();
    if (!url || !token) return null;
    const r = await flush((entries) => postEntries(url, token, entries));
    const left = await listQueue();
    setQueue(left);
    for (const g of settleAwaiting(new Set(left.map((e) => e.id)))) {
      showToast(confirmationMessage(g, g.date === immediate));
    }
    return r;
  }, []);

  const start = useCallback(async () => {
    setScreen('splash');
    const { url, token } = getConfig();
    let s: AppState | null = null;
    try {
      s = await fetchState(url, token);
    } catch (e) {
      if (e instanceof ApiError && e.kind === 'unauthorized') {
        setNotice('El token no es válido. Revísalo y vuelve a probar.');
        setScreen('setup');
        return;
      }
      // Offline: the cached state carries yesterday's date, so roll the day over locally.
      const cached = loadCachedState();
      s = cached && { ...cached, today: localIsoDate() };
    }
    if (!s) {
      setNotice('No se pudo cargar la rutina y no hay datos guardados. Revisa la conexión y la URL.');
      setScreen('setup');
      return;
    }
    const stored = loadSession();
    const recovered = await recoverUnfinished(stored, s.today, enqueue).catch(() => null);
    const sess = resolveSession(recovered ?? stored, s);
    saveSession(sess);
    setState(s);
    setSession(sess);
    setNotice('');
    await refreshQueue();
    setScreen('home');
    void flushNow();
  }, [flushNow, refreshQueue]);

  useEffect(() => {
    if (isConfigured()) void start();
  }, [start]);

  useEffect(() => startAutoFlush(() => void flushNow()), [flushNow]);

  // Keep retrying while something is waiting in the queue; stops as soon as it is empty.
  const hasQueue = queue.length > 0;
  useEffect(() => {
    if (!hasQueue) return;
    const t = window.setInterval(() => void flushNow(), RETRY_MS);
    return () => window.clearInterval(t);
  }, [hasQueue, flushNow]);

  const update = (s: Session) => {
    saveSession(s);
    setSession(s);
  };

  const open = (name: string) => {
    setCurrent(name);
    setScreen('exercise');
  };

  // Saving an exercise only touches the local session: nothing is queued or sent until the workout ends.
  const finishExercise = (name: string, sets: SetData[], note: string) => {
    if (!session || !state) return;
    const next = markDone(session, name, sets, note, state.history[name]?.best1rm);
    update(next);
    const allDone = next.plan.every((n) => next.done.some((d) => d.name === n));
    if (allDone) setConfirmOpen(true);
    setScreen('main');
  };

  const sendInBackground = async (date: string) => {
    const waiting = () => loadAwaiting().some((g) => g.date === date);
    let r = await flushNow(date);
    // A flush already in flight when we enqueued may not have carried the new entries.
    if (waiting() && r && !r.error) r = await flushNow(date);
    if (waiting()) showToast('Guardado en el teléfono, se enviará cuando haya conexión', true);
  };

  const finishWorkout = async () => {
    if (!session || finishing.current) return;
    finishing.current = true;
    try {
      const queued = await enqueueSession(session, enqueue);
      if (queued !== session) addAwaiting(queued.date, queued.entryIds ?? []);
      update({ ...queued, finishedAt: queued.finishedAt ?? Date.now() });
      setConfirmOpen(false);
      await refreshQueue();
      setScreen('summary');
      void sendInBackground(queued.date);
    } catch {
      showToast('No se pudo guardar. Inténtalo de nuevo.', true);
    } finally {
      finishing.current = false;
    }
  };

  const retry = async () => {
    setRetrying(true);
    const r = await flushNow();
    setRetrying(false);
    if (r && r.remaining === 0) showToast('Enviado al Sheet');
    else showToast('Sigue sin conexión · se reintentará solo', true);
  };

  let body;
  if (screen === 'setup') {
    body = <Setup notice={notice} onSaved={() => void start()} onCancel={state ? () => setScreen('home') : undefined} />;
  } else if (!state || !session || screen === 'splash') {
    body = <Splash />;
  } else if (screen === 'queue') {
    const queued = new Set(queue.map((e) => e.exercise));
    body = (
      <Queue today={state.today} entries={queue} retrying={retrying} onRetry={() => void retry()}
        sentNames={session.done.map((d) => d.name).filter((n) => !queued.has(n))}
        onClose={() => setScreen('main')} />
    );
  } else if (screen === 'summary') {
    body = <Summary state={state} session={session} pending={queue.length} onDone={() => setScreen('home')} />;
  } else if (screen === 'exercise' && current) {
    const ex = state.exercises.find((e) => e.name === current);
    if (!ex) {
      body = <Splash />;
    } else {
      // Position = how many exercises are already done today, plus this one.
      const idx = session.done.filter((d) => d.name !== current).length;
      const alternatives = alternativesFor(ex, state.exercises, session.plan);
      const byName = (n: string) => state.exercises.find((e) => e.name === n);
      const doneSeq = session.done.map((d) => byName(d.name)).filter((e): e is NonNullable<typeof e> => !!e);
      const remaining = state.exercises.filter((e) =>
        session.plan.includes(e.name) && !session.done.some((d) => d.name === e.name));
      // Jump targets skip exercises the two-in-a-row rule blocks right now.
      const others = remaining.filter((e) => e.name !== current && !isBlocked(e, doneSeq, remaining));
      body = (
        <>
          <Exercise key={current} exercise={ex} routine={session.routine} index={idx + 1} total={session.plan.length}
            history={state.history[current]}
            onBack={() => setScreen('main')} onSwap={() => setSwapOpen(true)}
            onFinish={(sets, note) => finishExercise(current, sets, note)} />
          {swapOpen && (
            <SwapSheet exercise={ex} alternatives={alternatives} others={others} history={state.history}
              onCancel={() => setSwapOpen(false)}
              onJump={(n) => { setSwapOpen(false); open(n); }}
              onPick={(n) => { update(swapExercise(session, current, n)); setSwapOpen(false); setCurrent(n); }} />
          )}
        </>
      );
    }
  } else if (screen === 'home') {
    body = (
      <Home state={state} session={session} pending={queue.length} onStart={() => setScreen('main')}
        onQueue={() => setScreen('queue')} onSettings={() => setScreen('setup')} />
    );
  } else {
    body = (
      <Main state={state} session={session} pending={queue.length} onOpen={open}
        onBack={() => setScreen('home')}
        onQueue={() => setScreen('queue')} onSettings={() => setScreen('setup')}
        onFinish={() => setConfirmOpen(true)} />
    );
  }

  return (
    <>
      {body}
      {confirmOpen && session && (
        <ConfirmFinish done={session.done.length} total={session.plan.length}
          onConfirm={() => void finishWorkout()} onCancel={() => setConfirmOpen(false)} />
      )}
      {toast && <div class={`toast${toast.warn ? ' warn' : ''}`} role="status">{toast.text}</div>}
    </>
  );
}
