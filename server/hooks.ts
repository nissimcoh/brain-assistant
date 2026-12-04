/**
 * Updates from Claude Code and Codex the moment they happen, instead of guessing from their files.
 * Claude Code runs a command on its Stop and Notification hooks (~/.claude/settings.json); Codex runs one after
 * every turn (`notify` in ~/.codex/config.toml). The command posts what happened to Brain on this Mac, with a
 * secret that only these two files and Brain know.
 */
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { AgentKind } from './agents.ts';
import type { Exec } from './tools.ts';

export const HOOK_PATH = '/api/agents/hook';

export interface HookEvent {
  agent: AgentKind;
  kind: 'done' | 'needs-you';
  sessionId: string;
  project: string;
  cwd: string;
  /** What the agent said last (done), or what it needs (needs-you). */
  text: string;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** A hook's JSON as Brain understands it, or null for events it doesn't report. */
export function parseHook(agent: string, raw: unknown): HookEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const str = (k: string) => (typeof r[k] === 'string' ? (r[k] as string) : '');
  if (agent === 'claude') {
    const event = str('hook_event_name');
    const cwd = str('cwd');
    const base = { agent: 'claude' as const, sessionId: str('session_id'), cwd, project: basename(cwd) || 'Claude Code' };
    if (event === 'Stop') {
      // A Stop hook that itself asked Claude to go on: not the end of the work.
      if (r.stop_hook_active === true) return null;
      return { ...base, kind: 'done', text: clip(str('last_assistant_message').trim(), 400) };
    }
    if (event === 'Notification') {
      const type = str('notification_type');
      // Sign-in messages and the like are not about the work.
      if (type && !['permission_prompt', 'idle_prompt', 'agent_needs_input', 'elicitation_dialog'].includes(type)) return null;
      return { ...base, kind: 'needs-you', text: clip(str('message').trim() || 'מחכה לך', 300) };
    }
    return null;
  }
  if (agent === 'codex') {
    if (str('type') !== 'agent-turn-complete') return null;
    const cwd = str('cwd');
    return {
      agent: 'codex',
      kind: 'done',
      sessionId: str('thread-id') || str('turn-id'),
      cwd,
      project: basename(cwd) || 'Codex',
      text: clip(str('last-assistant-message').trim(), 400),
    };
  }
  return null;
}

const MARK = HOOK_PATH;

/** The shell command Claude Code runs: the event's JSON on stdin goes to Brain; failures never bother Claude. */
export function claudeCommand(port: number, secret: string): string {
  return `curl -s -m 5 -X POST 'http://127.0.0.1:${port}${HOOK_PATH}?agent=claude' -H 'x-brain-hook: ${secret}' -H 'content-type: application/json' --data-binary @- >/dev/null 2>&1 || true`;
}

/** Codex adds the event's JSON as the last argument. */
export function codexNotify(port: number, secret: string): string[] {
  return ['curl', '-s', '-m', '5', '-X', 'POST', `http://127.0.0.1:${port}${HOOK_PATH}?agent=codex`, '-H', `x-brain-hook: ${secret}`, '-H', 'content-type: application/json', '--data-binary'];
}

type ClaudeSettings = { hooks?: Record<string, { matcher?: string; hooks?: { type?: string; command?: string }[] }[]> } & Record<string, unknown>;

/** Adds (or refreshes) Brain's Stop and Notification hooks, leaving every other setting and hook as it was. */
export function withClaudeHooks(settings: ClaudeSettings, command: string): ClaudeSettings {
  const hooks = { ...(settings.hooks ?? {}) };
  for (const event of ['Stop', 'Notification']) {
    const groups = (hooks[event] ?? [])
      .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !h.command?.includes(MARK)) }))
      .filter((g) => g.hooks.length);
    groups.push({ hooks: [{ type: 'command', command }] });
    hooks[event] = groups;
  }
  return { ...settings, hooks };
}

export function hasClaudeHooks(settings: ClaudeSettings): boolean {
  return ['Stop', 'Notification'].every((e) => (settings.hooks?.[e] ?? []).some((g) => (g.hooks ?? []).some((h) => h.command?.includes(MARK))));
}

/**
 * Puts Brain's `notify` at the top of config.toml (it must come before any [table]). An existing notify of
 * someone else is left alone: Codex runs only one, and replacing it is the user's call.
 */
export function withCodexNotify(toml: string, notify: string[]): { toml: string; conflict: boolean } {
  const line = `notify = ${JSON.stringify(notify)}`;
  const lines = toml.split('\n');
  const firstTable = lines.findIndex((l) => /^\s*\[/.test(l));
  const top = firstTable < 0 ? lines.length : firstTable;
  const at = lines.slice(0, top).findIndex((l) => /^\s*notify\s*=/.test(l));
  if (at >= 0) {
    if (!lines[at].includes(MARK)) return { toml, conflict: true };
    lines[at] = line;
    return { toml: lines.join('\n'), conflict: false };
  }
  return { toml: [`# Brain: updates from Codex to the phone`, line, ...lines].join('\n'), conflict: false };
}

export function hasCodexNotify(toml: string): boolean {
  return toml.split('\n').some((l) => /^\s*notify\s*=/.test(l) && l.includes(MARK));
}

export interface HookInstallResult {
  claude: 'installed' | 'already' | 'missing' | 'error';
  codex: 'installed' | 'already' | 'missing' | 'conflict' | 'error';
  error?: string;
}

/** Status and installation in the user's own files (a backup is kept next to each before the first change). */
export function createHookFiles(o: { home: string; port: number; secret: () => string }) {
  const claudeFile = join(o.home, '.claude', 'settings.json');
  const codexFile = join(o.home, '.codex', 'config.toml');

  async function readJson(file: string): Promise<ClaudeSettings> {
    if (!existsSync(file)) return {};
    const text = await readFile(file, 'utf8');
    return text.trim() ? (JSON.parse(text) as ClaudeSettings) : {};
  }
  async function backup(file: string) {
    const copy = `${file}.before-brain`;
    if (existsSync(file) && !existsSync(copy)) await copyFile(file, copy);
  }

  return {
    async status() {
      const claudeThere = existsSync(join(o.home, '.claude'));
      const codexThere = existsSync(join(o.home, '.codex'));
      let claude = false;
      let codex = false;
      try {
        claude = claudeThere && hasClaudeHooks(await readJson(claudeFile));
      } catch { /* unreadable: shown as not connected */ }
      try {
        codex = codexThere && existsSync(codexFile) && hasCodexNotify(await readFile(codexFile, 'utf8'));
      } catch { /* same */ }
      return { claude: claudeThere ? claude : null, codex: codexThere ? codex : null };
    },

    async install(): Promise<HookInstallResult> {
      const out: HookInstallResult = { claude: 'missing', codex: 'missing' };
      if (existsSync(join(o.home, '.claude'))) {
        try {
          const before = await readJson(claudeFile);
          const command = claudeCommand(o.port, o.secret());
          const after = withClaudeHooks(before, command);
          if (JSON.stringify(after) === JSON.stringify(before)) out.claude = 'already';
          else {
            await backup(claudeFile);
            await mkdir(dirname(claudeFile), { recursive: true });
            await writeFile(claudeFile, `${JSON.stringify(after, null, 2)}\n`);
            out.claude = 'installed';
          }
        } catch (err) {
          out.claude = 'error';
          out.error = `~/.claude/settings.json: ${(err as Error).message}`;
        }
      }
      if (existsSync(join(o.home, '.codex'))) {
        try {
          const before = existsSync(codexFile) ? await readFile(codexFile, 'utf8') : '';
          const { toml, conflict } = withCodexNotify(before, codexNotify(o.port, o.secret()));
          if (conflict) out.codex = 'conflict';
          else if (toml === before) out.codex = 'already';
          else {
            await backup(codexFile);
            await writeFile(codexFile, toml.endsWith('\n') ? toml : `${toml}\n`);
            out.codex = 'installed';
          }
        } catch (err) {
          out.codex = 'error';
          out.error = `${out.error ? `${out.error}; ` : ''}~/.codex/config.toml: ${(err as Error).message}`;
        }
      }
      return out;
    },
  };
}

/**
 * Seconds since the keyboard or mouse of this Mac were last used. Updates come to the phone only when you
 * aren't at the Mac (when you are, you see the agent yourself).
 */
export async function macIdleSeconds(exec: Exec): Promise<number | null> {
  try {
    const { stdout } = await exec('/usr/sbin/ioreg', ['-c', 'IOHIDSystem', '-d', '4', '-r', '-k', 'HIDIdleTime']);
    const m = stdout.match(/"HIDIdleTime"\s*=\s*(\d+)/);
    return m ? Number(m[1]) / 1e9 : null;
  } catch {
    return null;
  }
}
