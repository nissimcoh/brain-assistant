/**
 * Routines: things Brain does by itself on a schedule (the Routines screen).
 * Everything here is plain logic; app.ts gathers the data and sends the notifications.
 */
import type { AgentSession } from './agents.ts';
import { formatChange, formatUsd, type Price } from './coins.ts';

export interface RoutineSettings {
  /** The morning summary: weather, calendar, reminders, mail, coins and rates, as a notification. `city`: for the weather (Home too). */
  morning: { on: boolean; time: string; city: string };
  /** A coin moved more than `threshold` percent in 24 hours. */
  coinAlert: { on: boolean; threshold: number };
  /** A request to Claude Code / Codex stopped by the usage limit goes on by itself when it resets. */
  autoResume: { on: boolean };
  /** A coding agent finished or stopped and has been waiting for you for `minutes`. */
  agentWaiting: { on: boolean; minutes: number; onlyAway: boolean };
  /** New mail that Gmail marks important, outside the quiet hours (what came at night arrives together in the morning). */
  importantMail: { on: boolean; quietFrom: string; quietTo: string };
}

/** What the routines remember between runs, so nothing is sent twice. */
export interface RoutineState {
  /** Israel date of the last morning summary. */
  morning?: string;
  /** symbol → "date:up|down" of the last alert. */
  coins?: Record<string, string>;
  /** session id → updatedAt it was reported at. */
  agents?: Record<string, number>;
  /** Important mail already seen (newest first), and whether the first look (which only learns them) was done. */
  mail?: string[];
  mailPrimed?: boolean;
  /** When each routine last sent something (ms), and when mail was last checked: shown on the Routines tab. */
  last?: { morning?: number; coins?: number; agents?: number; mail?: number; mailChecked?: number };
}

export const DEFAULT_ROUTINES: RoutineSettings = {
  morning: { on: true, time: '08:00', city: 'ירושלים' },
  coinAlert: { on: true, threshold: 5 },
  autoResume: { on: true },
  agentWaiting: { on: true, minutes: 10, onlyAway: true },
  importantMail: { on: true, quietFrom: '22:00', quietTo: '07:00' },
};

/** Stored settings merged over the defaults, with anything invalid replaced. */
export function routineSettings(raw: unknown): RoutineSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof RoutineSettings, Record<string, unknown>>>;
  const on = (k: keyof RoutineSettings) => (typeof r[k]?.on === 'boolean' ? (r[k]!.on as boolean) : DEFAULT_ROUTINES[k].on);
  const hhmm = (v: unknown, d: string) => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : d);
  const time = hhmm(r.morning?.time, DEFAULT_ROUTINES.morning.time);
  const num = (v: unknown, min: number, max: number, d: number) => (typeof v === 'number' && v >= min && v <= max ? v : d);
  return {
    morning: {
      on: on('morning'),
      time,
      city: typeof r.morning?.city === 'string' && r.morning.city.trim() && r.morning.city.trim().length <= 60 ? r.morning.city.trim() : DEFAULT_ROUTINES.morning.city,
    },
    coinAlert: { on: on('coinAlert'), threshold: num(r.coinAlert?.threshold, 1, 50, DEFAULT_ROUTINES.coinAlert.threshold) },
    autoResume: { on: on('autoResume') },
    agentWaiting: {
      on: on('agentWaiting'),
      minutes: num(r.agentWaiting?.minutes, 1, 240, DEFAULT_ROUTINES.agentWaiting.minutes),
      onlyAway: typeof r.agentWaiting?.onlyAway === 'boolean' ? (r.agentWaiting.onlyAway as boolean) : true,
    },
    importantMail: {
      on: on('importantMail'),
      quietFrom: hhmm(r.importantMail?.quietFrom, DEFAULT_ROUTINES.importantMail.quietFrom),
      quietTo: hhmm(r.importantMail?.quietTo, DEFAULT_ROUTINES.importantMail.quietTo),
    },
  };
}

/** Israel's date and clock now: { ymd: "2026-12-03", hm: "08:00" }. */
export function israelClock(now = new Date()): { ymd: string; hm: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  return { ymd: `${parts.year}-${parts.month}-${parts.day}`, hm: `${parts.hour}:${parts.minute}` };
}

const minutes = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));

/**
 * The morning summary is due: its time came today and it wasn't sent yet. If the Mac was asleep,
 * it still goes out up to 4 hours late, and not after that.
 */
export function morningDue(s: RoutineSettings, state: RoutineState, now = new Date()): boolean {
  if (!s.morning.on) return false;
  const { ymd, hm } = israelClock(now);
  if (state.morning === ymd) return false;
  const late = minutes(hm) - minutes(s.morning.time);
  return late >= 0 && late < 240;
}

/** Coins that moved past the threshold and weren't reported today in that direction. */
export function coinAlerts(prices: Price[], s: RoutineSettings, state: RoutineState, now = new Date()): { price: Price; key: string }[] {
  if (!s.coinAlert.on) return [];
  const { ymd } = israelClock(now);
  const out: { price: Price; key: string }[] = [];
  for (const p of prices) {
    if (Math.abs(p.change24h) < s.coinAlert.threshold) continue;
    const key = `${ymd}:${p.change24h > 0 ? 'up' : 'down'}`;
    if (state.coins?.[p.symbol] !== key) out.push({ price: p, key });
  }
  return out;
}

const QUIET_AFTER_MS = 6 * 3600_000;

/**
 * Agent conversations that stopped and have waited for you long enough, each reported once per stop.
 * Not ones Brain itself sent a message into (those already notify when they end), and not old ones.
 */
export function waitingAgents(
  sessions: AgentSession[],
  s: RoutineSettings,
  state: RoutineState,
  sentByBrain: (sessionId: string) => boolean,
  now = Date.now(),
): AgentSession[] {
  if (!s.agentWaiting.on) return [];
  return sessions.filter((x) => {
    if (x.state === 'working') return false;
    const waited = now - x.updatedAt;
    if (waited < s.agentWaiting.minutes * 60_000 || waited > QUIET_AFTER_MS) return false;
    if (state.agents?.[x.id] === x.updatedAt) return false;
    return !sentByBrain(x.id);
  });
}

export interface BriefData {
  events: { title: string; time: string }[];
  reminders: string[];
  mail: { label: string; unread: number; more: boolean }[];
  coins: Price[];
  /** One line each (info.ts), when available. */
  weather?: string;
  rates?: string;
}

/** The morning summary, written from a template: fast, free, and never sent to a model. */
export function morningBrief(d: BriefData): { title: string; body: string } {
  const lines: string[] = [];
  if (d.weather) lines.push(d.weather);
  if (d.events.length) {
    const first = d.events[0];
    const more = d.events.length > 1 ? ` (ועוד ${d.events.length - 1})` : '';
    lines.push(`${first.time ? `${first.time} ` : ''}${first.title}${more}`);
  } else lines.push('אין אירועים ביומן היום');
  if (d.reminders.length) lines.push(d.reminders.length === 1 ? `תזכורת: ${d.reminders[0]}` : `${d.reminders.length} תזכורות להיום`);
  const mail = d.mail.filter((m) => m.unread > 0).map((m) => `${m.unread}${m.more ? '+' : ''} ${m.label}`);
  if (mail.length) lines.push(`מיילים: ${mail.join(' · ')}`);
  if (d.coins.length) lines.push(d.coins.map((c) => `${c.symbol} ${formatUsd(c.usd)} (${formatChange(c.change24h)})`).join(' · '));
  if (d.rates) lines.push(d.rates);
  return { title: 'בוקר טוב', body: lines.join('\n') };
}

/** Inside the quiet hours (they may cross midnight, like 22:00–07:00). */
export function quietNow(from: string, to: string, now = new Date()): boolean {
  if (from === to) return false;
  const t = minutes(israelClock(now).hm);
  const a = minutes(from);
  const b = minutes(to);
  return a < b ? t >= a && t < b : t >= a || t < b;
}

export interface MailLike {
  id: string;
  from: string;
  subject: string;
  account: string;
}

/** "Dana Cohen <dana@x.com>" → "Dana Cohen"; a bare address stays as is. */
export function senderName(from: string): string {
  const name = from.replace(/<[^>]*>/, '').replace(/"/g, '').trim();
  return name || from.replace(/[<>]/g, '').trim();
}

/** The notification for important mail that just arrived. */
export function mailAlert(fresh: MailLike[]): { title: string; body: string } {
  if (fresh.length === 1) {
    const m = fresh[0];
    return { title: `מייל חשוב · ${senderName(m.from)}`, body: m.subject || '(בלי נושא)' };
  }
  return {
    title: `${fresh.length} מיילים חשובים`,
    body: fresh.slice(0, 4).map((m) => `${senderName(m.from)}: ${m.subject || '(בלי נושא)'}`).join('\n'),
  };
}
