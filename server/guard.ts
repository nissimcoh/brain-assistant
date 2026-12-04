/**
 * Guard mode: the Mac's camera watches the room while you're away, and Brain sends a notification with a
 * picture when something moves (or, by default, only when a person is seen). Detection runs in Brain Helper,
 * on the Mac (helper/main.swift: cameraGuard); this file keeps it running and collects what it found.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export type GuardMode = 'person' | 'motion';

export interface GuardSettings {
  on: boolean;
  mode: GuardMode;
}

export interface GuardEvent {
  id: string;
  at: number;
  people: number;
  /** Share of the picture that changed, 0–1. */
  changed: number;
}

export interface GuardOptions {
  /** ~/.brain/guard: the helper's working folders and the pictures kept. */
  dir: string;
  /** Runs Brain Helper's guard until it stops (time limit, stop file, or Brain gone). */
  run: (workDir: string, opts: { mode: GuardMode; maxSeconds: number }) => Promise<unknown>;
  settings: () => GuardSettings;
  /** A picture was taken. */
  onEvent: (e: GuardEvent) => void;
  log?: (event: string, details: Record<string, unknown>) => void;
  /** How long one helper run lasts before it's started again (seconds). */
  runSeconds?: number;
  pollMs?: number;
  /** Pictures kept on the Mac. */
  keep?: number;
}

const ID = /^\d{10,16}$/;

export function createGuard(o: GuardOptions) {
  const pollMs = o.pollMs ?? 1500;
  const keep = o.keep ?? 50;
  const shots = join(o.dir, 'snapshots');
  let current: { work: string; done: Promise<void>; timers: NodeJS.Timeout[] } | null = null;
  let paused = 0;
  let lastError = '';
  let restartTimer: NodeJS.Timeout | null = null;
  let since = 0;

  async function collect(work: string) {
    const events = join(work, 'events');
    let names: string[];
    try {
      names = await readdir(events);
    } catch {
      return;
    }
    for (const n of names.filter((x) => x.endsWith('.json')).sort()) {
      const id = n.slice(0, -5);
      if (!ID.test(id)) continue;
      try {
        const info = JSON.parse(await readFile(join(events, n), 'utf8')) as { people?: number; changed?: number };
        await mkdir(shots, { recursive: true, mode: 0o700 });
        await rename(join(events, `${id}.jpg`), join(shots, `${id}.jpg`));
        await rm(join(events, n), { force: true });
        o.onEvent({ id, at: Number(id), people: Number(info.people) || 0, changed: Number(info.changed) || 0 });
      } catch {
        await rm(join(events, n), { force: true }).catch(() => {});
      }
    }
    await prune();
  }

  /** Only the newest pictures stay. */
  async function prune() {
    const all = (await readdir(shots).catch(() => [] as string[])).filter((x) => x.endsWith('.jpg')).sort();
    for (const old of all.slice(0, Math.max(0, all.length - keep))) await rm(join(shots, old), { force: true });
  }

  function start() {
    if (current || paused || !o.settings().on) return;
    const work = join(o.dir, `run-${randomUUID()}`);
    const alive = join(work, 'alive');
    const timers: NodeJS.Timeout[] = [];
    const started = Date.now();
    if (!since) since = started;
    const done = (async () => {
      await mkdir(join(work, 'events'), { recursive: true, mode: 0o700 });
      await writeFile(alive, '', { mode: 0o600 });
      timers.push(setInterval(() => void utimes(alive, new Date(), new Date()).catch(() => {}), 3000));
      timers.push(setInterval(() => void collect(work), pollMs));
      for (const t of timers) t.unref?.();
      try {
        await o.run(work, { mode: o.settings().mode, maxSeconds: o.runSeconds ?? 3600 });
        lastError = '';
      } catch (err) {
        lastError = (err as { userMessage?: string; message?: string }).userMessage ?? (err as Error).message ?? 'error';
        o.log?.('guard.error', { error: lastError.slice(0, 200) });
      }
    })().finally(async () => {
      for (const t of timers) clearInterval(t);
      await collect(work);
      await rm(work, { recursive: true, force: true }).catch(() => {});
      const ran = Date.now() - started;
      if (current?.work === work) current = null;
      // Still on: start again (at once after a normal end, a minute later after a quick failure).
      if (o.settings().on && !paused) {
        restartTimer = setTimeout(() => {
          restartTimer = null;
          start();
        }, lastError && ran < 30_000 ? 60_000 : 2000);
        restartTimer.unref?.();
      }
    });
    current = { work, done, timers };
  }

  async function stopRun() {
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = null;
    const c = current;
    if (!c) return;
    await writeFile(join(c.work, 'stop'), '').catch(() => {});
    // The camera is free once the helper has ended (it checks for the stop file twice a second).
    await Promise.race([c.done, new Promise((r) => setTimeout(r, 4000))]);
  }

  return {
    /** Applies the settings: starts or stops watching. */
    async apply() {
      if (o.settings().on) start();
      else {
        since = 0;
        await stopRun();
      }
    },
    /** The camera is needed for something else (live view, a photo): stop watching meanwhile. */
    async pause() {
      paused++;
      await stopRun();
    },
    resume() {
      paused = Math.max(0, paused - 1);
      if (!paused) start();
    },
    status() {
      return { running: Boolean(current), paused: paused > 0, error: lastError, since };
    },
    picture(id: string) {
      return ID.test(id) && existsSync(join(shots, `${id}.jpg`)) ? join(shots, `${id}.jpg`) : null;
    },
    async clear() {
      await rm(shots, { recursive: true, force: true });
    },
    /** Folders left from a run cut short (Brain stopped). */
    async cleanup() {
      for (const n of await readdir(o.dir).catch(() => [] as string[])) {
        if (n.startsWith('run-') && n !== current?.work.split('/').pop()) await rm(join(o.dir, n), { recursive: true, force: true });
      }
    },
  };
}

export type Guard = ReturnType<typeof createGuard>;

export function guardSettings(raw: unknown): GuardSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<GuardSettings>;
  return { on: r.on === true, mode: r.mode === 'motion' ? 'motion' : 'person' };
}
