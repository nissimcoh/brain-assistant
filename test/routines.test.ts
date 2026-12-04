import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCoins, formatChange, formatUsd } from '../server/coins.ts';
import { coinAlerts, DEFAULT_ROUTINES, israelClock, morningBrief, morningDue, routineSettings, waitingAgents } from '../server/routines.ts';
import type { AgentSession } from '../server/agents.ts';
import { loadConfig } from '../server/config.ts';
import { openDb } from '../server/db.ts';
import { createApp } from '../server/app.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('coins: known symbols need no lookup, prices keep the list order and are cached', async () => {
  const urls: string[] = [];
  const coins = createCoins({
    fetch: (async (url: string) => {
      urls.push(url);
      return json({ ethereum: { usd: 3105.2, usd_24h_change: -1.234 }, bitcoin: { usd: 97412.4, usd_24h_change: 2.1 } });
    }) as typeof fetch,
  });
  assert.deepEqual(await coins.resolve(' btc '), { symbol: 'BTC', id: 'bitcoin' });
  const list = [{ symbol: 'BTC', id: 'bitcoin' }, { symbol: 'ETH', id: 'ethereum' }, { symbol: 'XYZ', id: 'nothing' }];
  const prices = await coins.prices(list);
  assert.deepEqual(prices.map((p) => p.symbol), ['BTC', 'ETH']);
  assert.equal(prices[1].change24h, -1.23);
  await coins.prices(list);
  assert.equal(urls.length, 1, 'second call comes from the cache');
});

test('coins: an unknown symbol is looked up by its exact symbol', async () => {
  const coins = createCoins({
    fetch: (async () => json({ coins: [{ id: 'kaspa-fake', symbol: 'kasx', name: 'Other' }, { id: 'kaspa', symbol: 'kas', name: 'Kaspa' }] })) as typeof fetch,
  });
  assert.deepEqual(await coins.resolve('KASPA'), { symbol: 'KAS', id: 'kaspa' });
  assert.deepEqual(await coins.resolve('kasx'), { symbol: 'KASX', id: 'kaspa-fake' });
  const none = createCoins({ fetch: (async () => json({ coins: [] })) as typeof fetch });
  assert.equal(await none.resolve('zzzz'), null);
});

test('coins: formatting', () => {
  assert.equal(formatUsd(97412.4), '$97,412');
  assert.equal(formatUsd(3105.2), '$3,105');
  assert.equal(formatUsd(12.5), '$12.50');
  assert.equal(formatUsd(0.18341), '$0.1834');
  assert.equal(formatChange(2.14), '+2.1%');
  assert.equal(formatChange(-0.04), '0.0%');
  assert.equal(formatChange(-0.06), '−0.1%');
});

test('routines: settings fall back to defaults when invalid', () => {
  assert.deepEqual(routineSettings(null), DEFAULT_ROUTINES);
  const s = routineSettings({ morning: { on: false, time: '25:00' }, coinAlert: { threshold: 0 } });
  assert.equal(s.morning.on, false);
  assert.equal(s.morning.time, '08:00');
  assert.equal(s.coinAlert.threshold, 5);
});

test('routines: morning summary once a day, at its time, up to 4 hours late', () => {
  const s = DEFAULT_ROUTINES;
  const at = (iso: string) => new Date(iso);
  assert.equal(israelClock(at('2026-12-03T06:00:00Z')).hm, '08:00');
  assert.equal(morningDue(s, {}, at('2026-12-03T05:59:00Z')), false);
  assert.equal(morningDue(s, {}, at('2026-12-03T06:00:00Z')), true);
  assert.equal(morningDue(s, { morning: '2026-12-03' }, at('2026-12-03T06:30:00Z')), false);
  assert.equal(morningDue(s, {}, at('2026-12-03T09:59:00Z')), true);
  assert.equal(morningDue(s, {}, at('2026-12-03T10:00:00Z')), false);
  assert.equal(morningDue({ ...s, morning: { on: false, time: '08:00' } }, {}, at('2026-12-03T06:00:00Z')), false);
});

test('routines: a coin alert once per day and direction', () => {
  const now = new Date('2026-12-03T10:00:00Z');
  const p = [
    { symbol: 'BTC', id: 'bitcoin', usd: 1, change24h: 6 },
    { symbol: 'ETH', id: 'ethereum', usd: 1, change24h: -2 },
  ];
  const first = coinAlerts(p, DEFAULT_ROUTINES, {}, now);
  assert.deepEqual(first.map((a) => a.price.symbol), ['BTC']);
  assert.deepEqual(coinAlerts(p, DEFAULT_ROUTINES, { coins: { BTC: first[0].key } }, now), []);
  const down = [{ ...p[0], change24h: -7 }];
  assert.equal(coinAlerts(down, DEFAULT_ROUTINES, { coins: { BTC: first[0].key } }, now).length, 1);
});

test('routines: agents waiting for you, once per stop, not ones Brain sent to', () => {
  const now = 10 * 3600_000;
  const s = (id: string, state: AgentSession['state'], agoMin: number) =>
    ({ id, state, updatedAt: now - agoMin * 60_000, agent: 'claude', project: 'p', title: '', turns: [], touched: [], file: '', cwd: '' }) as AgentSession;
  const list = [s('a', 'finished', 15), s('b', 'working', 30), s('c', 'finished', 5), s('d', 'stopped', 400), s('e', 'limited', 20)];
  const got = waitingAgents(list, DEFAULT_ROUTINES, { agents: { e: list[4].updatedAt } }, () => false, now).map((x) => x.id);
  assert.deepEqual(got, ['a']);
  assert.deepEqual(waitingAgents(list, DEFAULT_ROUTINES, {}, (id) => id === 'a', now).map((x) => x.id), ['e']);
});

test('routines: the morning summary text', () => {
  const b = morningBrief({
    events: [{ title: 'פגישה', time: '10:00' }, { title: 'אחר', time: '12:00' }],
    reminders: ['לשלם ארנונה'],
    mail: [{ label: 'אישי', unread: 3, more: false }, { label: 'עבודה', unread: 0, more: false }],
    coins: [{ symbol: 'BTC', id: 'bitcoin', usd: 97412, change24h: 2.1 }],
  });
  assert.equal(b.title, 'בוקר טוב');
  assert.equal(b.body, '10:00 פגישה (ועוד 1)\nתזכורת: לשלם ארנונה\nמיילים: 3 אישי\nBTC $97,412 (+2.1%)');
  assert.match(morningBrief({ events: [], reminders: [], mail: [], coins: [] }).body, /אין אירועים/);
});

test('API: home, routines and the coin list', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'brain-routines-'));
  const config = loadConfig({ dataDir, ollamaUrl: 'http://127.0.0.1:9', localModel: 'test-model', port: 0 });
  const db = openDb(join(dataDir, 'brain.db'));
  const coins = createCoins({
    fetch: (async (url: string) =>
      url.includes('/search') ? json({ coins: [] }) : json({ bitcoin: { usd: 97412, usd_24h_change: 2.1 }, kaspa: { usd: 0.12, usd_24h_change: -3 } })) as typeof fetch,
  });
  const app = createApp(config, db, { google: null, apple: null, agents: null, coins, autoWarm: false });
  const server: Server = app.server;
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const { code } = app.auth.newPairingCode();
    const pair = await fetch(`${base}/api/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: `${code.slice(0, 4)}-${code.slice(4)}`, deviceName: 'בדיקה' }),
    });
    const { token } = (await pair.json()) as { token: string };
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

    const put = await fetch(`${base}/api/coins`, { method: 'PUT', headers, body: JSON.stringify({ symbols: ['btc', 'KAS', 'BTC'] }) });
    assert.equal(put.status, 200);
    assert.deepEqual(((await put.json()) as { coins: { symbol: string }[] }).coins.map((c) => c.symbol), ['BTC', 'KAS']);
    const bad = await fetch(`${base}/api/coins`, { method: 'PUT', headers, body: JSON.stringify({ symbols: ['zzzz'] }) });
    assert.equal(bad.status, 400);

    const home = (await (await fetch(`${base}/api/home`, { headers })).json()) as {
      greeting: string; pending: { count: number }; coins: { ok: boolean; value: { symbol: string; price: string; changeText: string }[] }; events: { ok: boolean };
    };
    assert.ok(home.greeting);
    assert.equal(home.pending.count, 0);
    assert.equal(home.events.ok, true);
    assert.deepEqual(home.coins.value.map((c) => `${c.symbol} ${c.price} ${c.changeText}`), ['BTC $97,412 +2.1%', 'KAS $0.1200 −3.0%']);

    const patch = await fetch(`${base}/api/routines`, { method: 'PATCH', headers, body: JSON.stringify({ morning: { on: false }, coinAlert: { threshold: 8 } }) });
    assert.equal(patch.status, 200);
    const got = (await (await fetch(`${base}/api/routines`, { headers })).json()) as { routines: typeof DEFAULT_ROUTINES };
    assert.equal(got.routines.morning.on, false);
    assert.equal(got.routines.morning.time, '08:00');
    assert.equal(got.routines.coinAlert.threshold, 8);
    const unknown = await fetch(`${base}/api/routines`, { method: 'PATCH', headers, body: JSON.stringify({ nope: { on: true } }) });
    assert.equal(unknown.status, 400);

    const tasks = (await (await fetch(`${base}/api/tasks`, { headers })).json()) as { pending: unknown[]; agentsAvailable: boolean };
    assert.deepEqual(tasks.pending, []);
    assert.equal(tasks.agentsAvailable, false);
  } finally {
    server.close();
    db.close();
  }
});

test('important mail: quiet hours across midnight, and the alert text', async () => {
  const { quietNow, mailAlert, senderName } = await import('../server/routines.ts');
  const at = (hhmmUtc: string) => new Date(`2026-12-04T${hhmmUtc}:00Z`); // Israel is UTC+2 in December
  assert.equal(quietNow('22:00', '07:00', at('20:30')), true); // 22:30
  assert.equal(quietNow('22:00', '07:00', at('04:59')), true); // 06:59
  assert.equal(quietNow('22:00', '07:00', at('05:00')), false); // 07:00
  assert.equal(quietNow('13:00', '15:00', at('12:00')), true); // 14:00
  assert.equal(quietNow('08:00', '08:00', at('06:00')), false);
  assert.equal(senderName('"Dana Cohen" <dana@x.com>'), 'Dana Cohen');
  assert.equal(senderName('<bank@x.com>'), 'bank@x.com');
  assert.deepEqual(mailAlert([{ id: '1', from: 'רואה חשבון <a@b.c>', subject: 'דוח שנתי', account: 'אישי' }]), { title: 'מייל חשוב · רואה חשבון', body: 'דוח שנתי' });
  const many = mailAlert([
    { id: '1', from: 'A <a@x>', subject: 's1', account: '' },
    { id: '2', from: 'B <b@x>', subject: '', account: '' },
  ]);
  assert.equal(many.title, '2 מיילים חשובים');
  assert.equal(many.body, 'A: s1\nB: (בלי נושא)');
  assert.deepEqual(routineSettings({ importantMail: { quietFrom: '25:00' } }).importantMail, { on: true, quietFrom: '22:00', quietTo: '07:00' });
});

test('guard mode: pictures are collected, kept to a limit, and watching pauses for the camera and starts again', async () => {
  const { createGuard } = await import('../server/guard.ts');
  const { mkdirSync, writeFileSync, existsSync: has } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'brain-guard-'));
  const runs: string[] = [];
  const seen: { id: string; people: number }[] = [];
  let on = true;
  let shot = 1_790_000_000_000;
  const guard = createGuard({
    dir,
    pollMs: 30,
    keep: 3,
    settings: () => ({ on, mode: 'person' as const }),
    onEvent: (e) => seen.push({ id: e.id, people: e.people }),
    run: async (work, opts) => {
      runs.push(opts.mode);
      // A fake helper: a picture with one person every 40 ms, until told to stop.
      while (!has(join(work, 'stop'))) {
        const id = String(shot++);
        mkdirSync(join(work, 'events'), { recursive: true });
        writeFileSync(join(work, 'events', `${id}.jpg`), 'jpg');
        writeFileSync(join(work, 'events', `${id}.json`), '{"people":1,"changed":0.2}');
        await new Promise((r) => setTimeout(r, 40));
      }
    },
  });
  await guard.apply();
  for (let i = 0; i < 100 && seen.length < 5; i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(seen.length >= 5);
  assert.equal(seen[0].people, 1);
  assert.equal(guard.status().running, true);

  await guard.pause();
  assert.equal(guard.status().running, false, 'the camera is free while paused');
  const kept = readdirSync(join(dir, 'snapshots'));
  assert.ok(kept.length <= 3, 'only the newest pictures stay');
  assert.ok(guard.picture(kept.at(-1)!.replace('.jpg', '')));
  assert.equal(guard.picture('../etc'), null);

  guard.resume();
  for (let i = 0; i < 50 && runs.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(runs.length, 2, 'watching starts again after the pause');

  on = false;
  await guard.apply();
  assert.equal(guard.status().running, false);
  assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith('run-')), [], 'working folders are removed');
  await guard.clear();
  assert.equal(has(join(dir, 'snapshots')), false);
});

test('API: guard mode without the camera says so', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'brain-guard-api-'));
  const db = openDb(join(dataDir, 'brain.db'));
  const app = createApp(loadConfig({ dataDir, ollamaUrl: 'http://127.0.0.1:9', localModel: 'm', port: 0 }), db, { google: null, apple: null, agents: null, coins: null, autoWarm: false });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  try {
    const { code } = app.auth.newPairingCode();
    const { token } = (await (await fetch(`${base}/api/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, deviceName: 'x' }) })).json()) as { token: string };
    const H = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const g = (await (await fetch(`${base}/api/guard`, { headers: H })).json()) as { available: boolean; settings: { on: boolean } };
    assert.deepEqual([g.available, g.settings.on], [false, false]);
    assert.equal((await fetch(`${base}/api/guard`, { method: 'PATCH', headers: H, body: JSON.stringify({ on: true }) })).status, 503);
    assert.equal((await fetch(`${base}/api/guard/pictures/1790000000000`, { headers: H })).status, 404);
  } finally {
    app.server.close();
    db.close();
  }
});

test('agent hooks: what Claude Code and Codex send is understood; installing keeps the user\'s own settings', async () => {
  const { parseHook, withClaudeHooks, hasClaudeHooks, withCodexNotify, hasCodexNotify, claudeCommand, codexNotify } = await import('../server/hooks.ts');
  assert.deepEqual(parseHook('claude', { hook_event_name: 'Stop', session_id: 's1', cwd: '/Users/n/Projects/brain', last_assistant_message: 'All tests pass.' }), {
    agent: 'claude', kind: 'done', sessionId: 's1', cwd: '/Users/n/Projects/brain', project: 'brain', text: 'All tests pass.',
  });
  assert.equal(parseHook('claude', { hook_event_name: 'Stop', stop_hook_active: true }), null);
  assert.equal(parseHook('claude', { hook_event_name: 'Notification', notification_type: 'auth_success', message: 'x' }), null);
  assert.equal(parseHook('claude', { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash', session_id: 's', cwd: '/a/b' })!.kind, 'needs-you');
  assert.equal(parseHook('codex', { type: 'agent-turn-complete', 'thread-id': 't', cwd: '/x/mortgage', 'last-assistant-message': 'Done' })!.project, 'mortgage');
  assert.equal(parseHook('other', {}), null);

  const mine = { model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }], PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'x' }] }] } };
  const once = withClaudeHooks(mine, claudeCommand(8787, 'secret'));
  const twice = withClaudeHooks(once, claudeCommand(8787, 'secret'));
  assert.deepEqual(twice, once, 'installing again changes nothing');
  assert.equal(hasClaudeHooks(once), true);
  assert.equal(once.model, 'opus');
  assert.equal(once.hooks!.Stop!.length, 2, 'the user\'s own Stop hook stays');
  assert.deepEqual(once.hooks!.PreToolUse, mine.hooks.PreToolUse);

  const toml = 'model = "gpt-5"\n\n[tui]\nnotifications = true\n';
  const added = withCodexNotify(toml, codexNotify(8787, 's'));
  assert.equal(added.conflict, false);
  assert.ok(added.toml.indexOf('notify =') < added.toml.indexOf('[tui]'), 'notify goes before the first table');
  assert.equal(hasCodexNotify(added.toml), true);
  assert.equal(withCodexNotify(added.toml, codexNotify(8787, 's')).toml, added.toml);
  assert.equal(withCodexNotify('notify = ["say"]\n', codexNotify(8787, 's')).conflict, true, 'someone else\'s notify is left alone');
});

test('API: agent hooks need the secret, install into the home folder, and respect "only when away"', async () => {
  const { mkdirSync, readFileSync, writeFileSync, existsSync: has } = await import('node:fs');
  const dataDir = mkdtempSync(join(tmpdir(), 'brain-hooks-'));
  const home = mkdtempSync(join(tmpdir(), 'brain-home-'));
  mkdirSync(join(home, '.claude'));
  mkdirSync(join(home, '.codex'));
  writeFileSync(join(home, '.claude', 'settings.json'), '{"theme":"dark"}');
  let idle = 600;
  const db = openDb(join(dataDir, 'brain.db'));
  const app = createApp(loadConfig({ dataDir, ollamaUrl: 'http://127.0.0.1:9', localModel: 'm', port: 8787 }), db, {
    google: null, apple: null, agents: null, coins: null, autoWarm: false, home, idleSeconds: async () => idle,
  });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  try {
    const { code } = app.auth.newPairingCode();
    const { token } = (await (await fetch(`${base}/api/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, deviceName: 'x' }) })).json()) as { token: string };
    const H = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

    const installed = (await (await fetch(`${base}/api/agents/hooks`, { method: 'POST', headers: H })).json()) as { result: { claude: string; codex: string } };
    assert.deepEqual([installed.result.claude, installed.result.codex], ['installed', 'installed']);
    const settings = JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'));
    assert.equal(settings.theme, 'dark');
    assert.ok(has(join(home, '.claude', 'settings.json.before-brain')), 'the original is kept');
    const secret = settings.hooks.Stop[0].hooks[0].command.match(/x-brain-hook: (\w+)/)[1];

    const hook = (s: string, body: unknown) =>
      fetch(`${base}/api/agents/hook?agent=claude`, { method: 'POST', headers: { 'x-brain-hook': s, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await hook('wrong', {})).status, 401);
    const stop = { hook_event_name: 'Stop', session_id: 's1', cwd: '/p/brain', last_assistant_message: 'Done.' };
    assert.equal(((await (await hook(secret, stop)).json()) as { result: string }).result, 'sent');
    idle = 5;
    assert.equal(((await (await hook(secret, stop)).json()) as { result: string }).result, 'at-mac');
    await fetch(`${base}/api/routines`, { method: 'PATCH', headers: H, body: JSON.stringify({ agentWaiting: { onlyAway: false } }) });
    assert.equal(((await (await hook(secret, stop)).json()) as { result: string }).result, 'sent');
    assert.equal(((await (await hook(secret, { hook_event_name: 'PreToolUse' })).json()) as { result: string }).result, 'ignored');

    const r = (await (await fetch(`${base}/api/routines`, { headers: H })).json()) as { hooks: { claude: boolean; codex: boolean }; lastHook: { project: string } };
    assert.deepEqual(r.hooks, { claude: true, codex: true });
    assert.equal(r.lastHook.project, 'brain');
  } finally {
    app.server.close();
    db.close();
  }
});
