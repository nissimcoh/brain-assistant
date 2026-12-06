import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInfo, currencyCode, knownCity, ratesLine, ratesText, weatherLine, weatherText } from '../server/info.ts';
import { createCoins } from '../server/coins.ts';
import { morningBrief, routineSettings } from '../server/routines.ts';
import { ALL_TOOLS, type ToolContext } from '../server/tools.ts';
import { INTENTS } from '../server/agent.ts';
import { loadConfig } from '../server/config.ts';
import { openDb } from '../server/db.ts';
import { createApp } from '../server/app.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** What Open-Meteo answers, shortened to two days and a few hours. */
const FORECAST = {
  current: { time: '2026-12-06T11:30', temperature_2m: 14.4, apparent_temperature: 12.2, relative_humidity_2m: 71, precipitation: 0, weather_code: 2, wind_speed_10m: 15.3 },
  hourly: {
    time: Array.from({ length: 24 }, (_, h) => `2026-12-06T${String(h).padStart(2, '0')}:00`),
    temperature_2m: Array.from({ length: 24 }, (_, h) => 8 + h / 2),
    precipitation_probability: Array.from({ length: 24 }, (_, h) => (h === 15 ? 40 : 0)),
    weather_code: Array.from({ length: 24 }, (_, h) => (h === 15 ? 61 : 2)),
  },
  daily: {
    time: ['2026-12-06', '2026-12-07'],
    weather_code: [61, 0],
    temperature_2m_max: [17.4, 18.1],
    temperature_2m_min: [9.2, 10],
    precipitation_probability_max: [40, 0],
    precipitation_sum: [2.44, 0],
    sunrise: ['2026-12-06T06:21', '2026-12-07T06:22'],
    sunset: ['2026-12-06T16:37', '2026-12-07T16:37'],
    uv_index_max: [3.2, 4],
  },
};

const BOI = {
  exchangeRates: [
    { key: 'USD', currentExchangeRate: 3.291, currentChange: 0.6422, unit: 1, lastUpdate: '2026-12-04T10:22:05Z' },
    { key: 'EUR', currentExchangeRate: 3.83, currentChange: -0.21, unit: 1, lastUpdate: '2026-12-04T10:22:05Z' },
    { key: 'GBP', currentExchangeRate: 4.2617, currentChange: 0.46, unit: 1, lastUpdate: '2026-12-04T10:22:05Z' },
    { key: 'JPY', currentExchangeRate: 2.24, currentChange: 0, unit: 100, lastUpdate: '2026-12-04T10:22:05Z' },
  ],
};

function fakeNet(urls: string[] = []) {
  return (async (url: string) => {
    urls.push(String(url));
    const u = new URL(String(url));
    if (u.hostname === 'api.open-meteo.com') return json(FORECAST);
    if (u.hostname === 'geocoding-api.open-meteo.com') {
      const name = u.searchParams.get('name');
      return json(name === 'לונדון' ? { results: [{ name: 'לונדון', latitude: 51.5, longitude: -0.12, country: 'בריטניה' }] } : {});
    }
    if (u.hostname === 'boi.org.il') return json(BOI);
    if (u.hostname === 'api.coingecko.com') return json({ bitcoin: { usd: 97412, usd_24h_change: 2.1 } });
    return json({}, 404);
  }) as typeof fetch;
}

test('info: cities and currencies by their Hebrew names', () => {
  assert.equal(knownCity('בירושלים')?.name, 'ירושלים');
  assert.equal(knownCity('Tel Aviv')?.name, 'תל אביב');
  assert.equal(knownCity('ת״א')?.name, 'תל אביב');
  assert.equal(knownCity('אטלנטיס'), undefined);
  assert.equal(currencyCode('הדולר'), 'USD');
  assert.equal(currencyCode('€'), 'EUR');
  assert.equal(currencyCode('ליש״ט'), 'GBP');
  assert.equal(currencyCode('chf'), 'CHF');
});

test('info: the weather is read, rounded, cached, and looked up for places not on the list', async () => {
  const urls: string[] = [];
  const info = createInfo({ fetch: fakeNet(urls) });
  const w = await info.weather('ירושלים');
  assert.equal(w.place, 'ירושלים');
  assert.equal(w.now.temp, 14);
  assert.deepEqual(w.days[0], { date: '2026-12-06', max: 17, min: 9, rainChance: 40, rainMm: 2.4, code: 61, sunrise: '06:21', sunset: '16:37', uv: 3 });
  assert.deepEqual(w.hours.map((h) => h.time), ['12:00', '15:00', '18:00', '21:00']);
  assert.equal(w.hours[1].rainChance, 40);
  await info.weather('בירושלים');
  assert.equal(urls.length, 1, 'the same place comes from the cache');

  const text = weatherText(w);
  assert.match(text, /עכשיו: 14° \(מרגיש 12°\), מעונן חלקית/);
  assert.match(text, /היום \(יום ראשון, 6\.12\): 9°–17°, גשם קל, סיכוי לגשם 40% \(2\.4 מ"מ\), זריחה 06:21/);
  assert.match(text, /מחר \(יום שני, 7\.12\): 10°–18°, בהיר$/);
  assert.equal(weatherLine(w), '🌧️ ירושלים 9°–17° · גשם קל · סיכוי לגשם 40%');

  const london = await info.weather('בלונדון');
  assert.equal(london.place, 'לונדון, בריטניה');
  await assert.rejects(info.weather('אטלנטיס'), /לא מצאתי מקום בשם "אטלנטיס"/);
});

test('info: Bank of Israel rates, per unit, with a readable line', async () => {
  const info = createInfo({ fetch: fakeNet() });
  const rates = await info.rates();
  assert.equal(rates.find((r) => r.code === 'JPY')?.ils, 0.0224);
  assert.equal(rates[0].date, '2026-12-04');
  assert.equal(ratesLine(rates), 'דולר ₪3.291 · יורו ₪3.830 · לירה שטרלינג ₪4.262');
  const text = ratesText(rates, ['USD', 'XYZ']);
  assert.match(text, /דולר \(USD\): ₪3\.291 \(\+0\.6% מהשער הקודם\)/);
  assert.match(text, /לא מפרסם שער ל: XYZ/);
  const down = createInfo({ fetch: (async () => { throw new Error('offline'); }) as typeof fetch });
  await assert.rejects(down.rates(), /אין חיבור לשערי בנק ישראל/);
});

test('info: the weather and prices tools', async () => {
  const net = fakeNet();
  const info = createInfo({ fetch: net });
  const coins = createCoins({ fetch: net });
  const ctx = {
    info,
    coins: { prices: coins.prices, resolve: coins.resolve, list: () => [{ symbol: 'BTC', id: 'bitcoin' }] },
    homeCity: () => 'חיפה',
  } as unknown as ToolContext;
  const weather = ALL_TOOLS.find((t) => t.name === 'weather')!;
  const prices = ALL_TOOLS.find((t) => t.name === 'prices')!;
  assert.equal(weather.group, 'info');
  assert.equal(weather.requiresApproval, false);
  assert.match(String(await weather.run({}, ctx)), /^מזג האוויר בחיפה/);
  assert.equal(weather.summarize({}, ctx), 'בדק את מזג האוויר בחיפה');

  const all = String(await prices.run({}, ctx));
  assert.match(all, /המטבעות ברשימת המעקב/);
  assert.match(all, /BTC: \$97,412 \(≈ ₪320,583\), \+2\.1% ב־24 שעות/);
  assert.match(all, /יורו \(EUR\): ₪3\.830/);
  const one = String(await prices.run({ currencies: 'דולר, JPY' }, ctx));
  assert.doesNotMatch(one, /BTC/);
  assert.match(one, /ין יפני \(JPY\): ₪0\.0224/);
  assert.doesNotMatch(one, /יורו/);
  await assert.rejects(weather.run({}, {} as ToolContext), /לא זמין/);
});

test('info: words that bring the weather and prices tools', () => {
  for (const s of ['מה מזג האוויר מחר?', 'יירד גשם היום?', 'כמה הדולר?', 'מה המחיר של ביטקוין', 'weather in London', 'כמה מעלות בחוץ']) {
    assert.ok(INTENTS.info.test(s), s);
  }
  assert.ok(!INTENTS.info.test('תשלח לדני שאני מאחר'));
});

test('routines: the morning summary with the weather and rates, and the city setting', () => {
  const b = morningBrief({ events: [], reminders: [], mail: [], coins: [], weather: '☀️ ירושלים 9°–17° · בהיר', rates: 'דולר ₪3.291' });
  assert.equal(b.body, '☀️ ירושלים 9°–17° · בהיר\nאין אירועים ביומן היום\nדולר ₪3.291');
  assert.equal(routineSettings({}).morning.city, 'ירושלים');
  assert.equal(routineSettings({ morning: { city: ' חיפה ' } }).morning.city, 'חיפה');
  assert.equal(routineSettings({ morning: { city: '' } }).morning.city, 'ירושלים');
  assert.equal(routineSettings({ morning: { city: 7 } }).morning.city, 'ירושלים');
});

test('API: Home shows the weather of the chosen city and the rates', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'brain-info-'));
  const config = loadConfig({ dataDir, ollamaUrl: 'http://127.0.0.1:9', localModel: 'test-model', port: 0 });
  const db = openDb(join(dataDir, 'brain.db'));
  const urls: string[] = [];
  const app = createApp(config, db, { google: null, apple: null, agents: null, coins: null, info: createInfo({ fetch: fakeNet(urls) }), autoWarm: false });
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
    const patch = await fetch(`${base}/api/routines`, { method: 'PATCH', headers, body: JSON.stringify({ morning: { city: 'תל אביב' } }) });
    assert.equal(patch.status, 200);
    type Home = {
      infoEnabled: boolean;
      weather: { ok: boolean; value: { place: string; now: { temp: number; text: string; icon: string }; today: { min: number; max: number }; next: unknown[]; hours: unknown[] } };
      rates: { ok: boolean; value: { code: string; name: string; price: string }[] };
    };
    const home = (await (await fetch(`${base}/api/home`, { headers })).json()) as Home;
    assert.equal(home.infoEnabled, true);
    assert.equal(home.weather.ok, true);
    assert.equal(home.weather.value.place, 'תל אביב');
    assert.equal(home.weather.value.now.text, 'מעונן חלקית');
    assert.equal(home.weather.value.next.length, 1);
    assert.deepEqual(home.rates.value.map((r) => `${r.name} ${r.price}`), ['דולר ₪3.291', 'יורו ₪3.830', 'לירה שטרלינג ₪4.262']);
    assert.ok(urls.some((u) => u.includes('latitude=32.0853')), 'the weather of the chosen city');
  } finally {
    server.close();
    db.close();
  }
});
