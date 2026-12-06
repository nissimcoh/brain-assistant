/**
 * Public information with no key and no account: the weather (Open-Meteo) and the Bank of Israel's
 * representative exchange rates. Nothing about the user is sent, only a place name or its coordinates.
 */
import { heDay } from './google.ts';

export interface Place {
  name: string;
  lat: number;
  lon: number;
}

export interface WeatherNow {
  temp: number;
  feels: number;
  humidity: number;
  /** km/h */
  wind: number;
  /** mm in the last hour */
  rain: number;
  code: number;
}

export interface WeatherDay {
  /** YYYY-MM-DD, Israel time */
  date: string;
  max: number;
  min: number;
  /** Chance of rain, percent. */
  rainChance: number;
  /** mm */
  rainMm: number;
  code: number;
  sunrise: string;
  sunset: string;
  uv: number;
}

export interface WeatherHour {
  /** HH:MM */
  time: string;
  temp: number;
  rainChance: number;
  code: number;
}

export interface Weather {
  place: string;
  now: WeatherNow;
  /** Today first, 7 days. */
  days: WeatherDay[];
  /** The next 12 hours, every 3 hours. */
  hours: WeatherHour[];
}

export interface Rate {
  /** USD, EUR… */
  code: string;
  /** Shekels for one unit of the currency. */
  ils: number;
  /** Change from the previous representative rate, percent. */
  change: number;
  /** YYYY-MM-DD of the rate. */
  date: string;
}

export class InfoError extends Error {}

/** Israel's cities, so the usual places need no lookup (and Hebrew names always work). */
const CITIES: [string[], Place][] = [
  [['ירושלים', 'jerusalem', 'י-ם'], { name: 'ירושלים', lat: 31.7683, lon: 35.2137 }],
  [['תל אביב', 'תל-אביב', 'תל אביב יפו', 'תא', 'ת"א', 'tel aviv'], { name: 'תל אביב', lat: 32.0853, lon: 34.7818 }],
  [['חיפה', 'haifa'], { name: 'חיפה', lat: 32.794, lon: 34.9896 }],
  [['באר שבע', 'באר-שבע', 'ב"ש', 'beer sheva', "be'er sheva"], { name: 'באר שבע', lat: 31.252, lon: 34.7915 }],
  [['אילת', 'eilat'], { name: 'אילת', lat: 29.5577, lon: 34.9519 }],
  [['נתניה', 'netanya'], { name: 'נתניה', lat: 32.3215, lon: 34.8532 }],
  [['ראשון לציון', 'ראשל"צ', 'rishon lezion'], { name: 'ראשון לציון', lat: 31.973, lon: 34.7925 }],
  [['פתח תקווה', 'פתח תקוה', 'פ"ת', 'petah tikva'], { name: 'פתח תקווה', lat: 32.0871, lon: 34.8875 }],
  [['אשדוד', 'ashdod'], { name: 'אשדוד', lat: 31.8014, lon: 34.6435 }],
  [['אשקלון', 'ashkelon'], { name: 'אשקלון', lat: 31.6688, lon: 34.5743 }],
  [['חולון', 'holon'], { name: 'חולון', lat: 32.0158, lon: 34.7874 }],
  [['בת ים', 'bat yam'], { name: 'בת ים', lat: 32.0171, lon: 34.7454 }],
  [['בני ברק', 'bnei brak'], { name: 'בני ברק', lat: 32.0807, lon: 34.8338 }],
  [['רמת גן', 'ramat gan'], { name: 'רמת גן', lat: 32.0684, lon: 34.8248 }],
  [['הרצליה', 'herzliya'], { name: 'הרצליה', lat: 32.1624, lon: 34.8447 }],
  [['כפר סבא', 'kfar saba'], { name: 'כפר סבא', lat: 32.175, lon: 34.9069 }],
  [['רעננה', 'raanana'], { name: 'רעננה', lat: 32.1848, lon: 34.8713 }],
  [['מודיעין', 'modiin'], { name: 'מודיעין', lat: 31.8969, lon: 35.0095 }],
  [['רחובות', 'rehovot'], { name: 'רחובות', lat: 31.8928, lon: 34.8113 }],
  [['בית שמש', 'beit shemesh'], { name: 'בית שמש', lat: 31.747, lon: 34.9881 }],
  [['מעלה אדומים', "ma'ale adumim"], { name: 'מעלה אדומים', lat: 31.777, lon: 35.298 }],
  [['טבריה', 'tiberias'], { name: 'טבריה', lat: 32.7922, lon: 35.5312 }],
  [['נצרת', 'nazareth'], { name: 'נצרת', lat: 32.6996, lon: 35.3035 }],
  [['עפולה', 'afula'], { name: 'עפולה', lat: 32.6078, lon: 35.2897 }],
  [['צפת', 'safed', 'tzfat'], { name: 'צפת', lat: 32.9646, lon: 35.496 }],
  [['קריית שמונה', 'קרית שמונה', 'kiryat shmona'], { name: 'קריית שמונה', lat: 33.2073, lon: 35.5704 }],
  [['עכו', 'acre', 'akko'], { name: 'עכו', lat: 32.9281, lon: 35.0818 }],
  [['נהריה', 'nahariya'], { name: 'נהריה', lat: 33.0059, lon: 35.0941 }],
  [['ים המלח', 'dead sea'], { name: 'ים המלח', lat: 31.2, lon: 35.37 }],
];

const norm = (s: string) => s.trim().toLowerCase().replace(/[״"׳']/g, '"').replace(/\s+/g, ' ');
const CITY_INDEX = new Map<string, Place>();
for (const [names, place] of CITIES) for (const n of names) CITY_INDEX.set(norm(n), place);

/** "ירושלים", "בירושלים", "Tel Aviv" → a known city, or undefined. */
export function knownCity(name: string): Place | undefined {
  const n = norm(name);
  return CITY_INDEX.get(n) ?? (/^[בל]/.test(n) ? CITY_INDEX.get(n.slice(1)) : undefined);
}

/** The weather's WMO codes in Hebrew, with an icon. */
export function weatherWords(code: number): { text: string; icon: string } {
  if (code === 0) return { text: 'בהיר', icon: '☀️' };
  if (code === 1) return { text: 'בהיר ברובו', icon: '🌤️' };
  if (code === 2) return { text: 'מעונן חלקית', icon: '⛅' };
  if (code === 3) return { text: 'מעונן', icon: '☁️' };
  if (code === 45 || code === 48) return { text: 'ערפל', icon: '🌫️' };
  if (code >= 51 && code <= 57) return { text: 'טפטוף', icon: '🌦️' };
  if (code === 61) return { text: 'גשם קל', icon: '🌧️' };
  if (code === 63 || code === 66) return { text: 'גשם', icon: '🌧️' };
  if (code === 65 || code === 67) return { text: 'גשם חזק', icon: '🌧️' };
  if (code >= 71 && code <= 77) return { text: 'שלג', icon: '❄️' };
  if (code === 80 || code === 81) return { text: 'ממטרים', icon: '🌦️' };
  if (code === 82) return { text: 'ממטרים חזקים', icon: '⛈️' };
  if (code === 85 || code === 86) return { text: 'ממטרי שלג', icon: '❄️' };
  if (code === 95) return { text: 'סופת רעמים', icon: '⛈️' };
  if (code === 96 || code === 99) return { text: 'סופת רעמים עם ברד', icon: '⛈️' };
  return { text: 'לא ידוע', icon: '🌡️' };
}

const CURRENCY_NAMES: Record<string, string> = {
  USD: 'דולר', EUR: 'יורו', GBP: 'לירה שטרלינג', JPY: 'ין יפני', CHF: 'פרנק שווייצרי', CAD: 'דולר קנדי',
  AUD: 'דולר אוסטרלי', JOD: 'דינר ירדני', EGP: 'לירה מצרית', SEK: 'כתר שוודי', NOK: 'כתר נורווגי',
  DKK: 'כתר דני', ZAR: 'ראנד', LBP: 'לירה לבנונית',
};
export const currencyName = (code: string) => CURRENCY_NAMES[code] ?? code;
/** The rates shown by default (Home, the morning summary). */
export const MAIN_CURRENCIES = ['USD', 'EUR', 'GBP'];

/** "הדולר", "dollars", "€" → USD; unknown → undefined. */
export function currencyCode(raw: string): string | undefined {
  const s = raw.trim().replace(/^ה(?=[א-ת])/, '').toLowerCase();
  if (/^[a-z]{3}$/.test(s)) return s.toUpperCase();
  const words: [RegExp, string][] = [
    [/^(\$|דולר|dollars?|usd)$/, 'USD'], [/^(€|יורו|euros?)$/, 'EUR'], [/^(£|ליש"ט|לירה שטרלינג|שטרלינג|פאונד|pounds?)$/, 'GBP'],
    [/^(ין|yen)$/, 'JPY'], [/^(פרנק|פרנק שווייצרי|franc)$/, 'CHF'], [/^(דינר|דינר ירדני)$/, 'JOD'],
    [/^(דולר קנדי)$/, 'CAD'], [/^(דולר אוסטרלי)$/, 'AUD'],
  ];
  return words.find(([re]) => re.test(s.replace(/[״"׳']/g, '"')))?.[1];
}

const FORECAST = 'https://api.open-meteo.com/v1/forecast';
const GEOCODE = 'https://geocoding-api.open-meteo.com/v1/search';
const BOI = 'https://boi.org.il/PublicApi/GetExchangeRates';
const WEATHER_MS = 15 * 60_000;
const RATES_MS = 30 * 60_000;

export function createInfo(o: { fetch?: typeof fetch; now?: () => number } = {}) {
  const doFetch = o.fetch ?? fetch;
  const now = o.now ?? Date.now;
  const weatherCache = new Map<string, { at: number; value: Weather }>();
  const placeCache = new Map<string, Place | null>();
  let ratesCache: { at: number; value: Rate[] } | null = null;

  async function get<T>(url: string, what: string): Promise<T> {
    const res = await doFetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) }).catch(() => {
      throw new InfoError(`אין חיבור ל${what} כרגע.`);
    });
    if (!res.ok) throw new InfoError(`${what} לא זמין כרגע (${res.status}).`);
    return (await res.json()) as T;
  }

  /** A city or place by name: Israel's cities from the list, anything else from Open-Meteo's geocoding. */
  async function place(name: string): Promise<Place> {
    const known = knownCity(name);
    if (known) return known;
    const key = norm(name);
    if (!placeCache.has(key)) {
      const tries = [name.trim(), ...(/^[בל][א-ת]/.test(name.trim()) ? [name.trim().slice(1)] : [])];
      let found: Place | null = null;
      for (const q of tries) {
        const r = await get<{ results?: { name: string; latitude: number; longitude: number; country?: string }[] }>(
          `${GEOCODE}?${new URLSearchParams({ name: q, count: '1', language: 'he', format: 'json' })}`,
          'שירות מזג האוויר',
        );
        const hit = r.results?.[0];
        if (hit) {
          found = { name: hit.country && hit.country !== 'ישראל' ? `${hit.name}, ${hit.country}` : hit.name, lat: hit.latitude, lon: hit.longitude };
          break;
        }
      }
      placeCache.set(key, found);
    }
    const p = placeCache.get(key);
    if (!p) throw new InfoError(`לא מצאתי מקום בשם "${name}".`);
    return p;
  }

  /** Now, the next 12 hours and 7 days. Cached for 15 minutes per place. */
  async function weather(name: string): Promise<Weather> {
    const p = await place(name);
    const key = `${p.lat},${p.lon}`;
    const hit = weatherCache.get(key);
    if (hit && now() - hit.at < WEATHER_MS) return hit.value;
    const params = new URLSearchParams({
      latitude: String(p.lat),
      longitude: String(p.lon),
      current: 'temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m',
      hourly: 'temperature_2m,precipitation_probability,weather_code',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,sunrise,sunset,uv_index_max',
      timezone: 'Asia/Jerusalem',
      forecast_days: '7',
    });
    type Data = {
      current?: Record<string, number | string>;
      hourly?: { time?: string[]; temperature_2m?: number[]; precipitation_probability?: (number | null)[]; weather_code?: number[] };
      daily?: {
        time?: string[]; weather_code?: number[]; temperature_2m_max?: number[]; temperature_2m_min?: number[];
        precipitation_probability_max?: (number | null)[]; precipitation_sum?: (number | null)[]; sunrise?: string[]; sunset?: string[]; uv_index_max?: (number | null)[];
      };
    };
    const d = await get<Data>(`${FORECAST}?${params}`, 'שירות מזג האוויר');
    const c = d.current;
    if (!c || typeof c.temperature_2m !== 'number' || !d.daily?.time?.length) throw new InfoError('שירות מזג האוויר החזיר תשובה לא מוכרת.');
    const r = (v: unknown) => Math.round(Number(v ?? 0));
    const dl = d.daily;
    const days: WeatherDay[] = dl.time!.map((date, i) => ({
      date,
      max: r(dl.temperature_2m_max?.[i]),
      min: r(dl.temperature_2m_min?.[i]),
      rainChance: r(dl.precipitation_probability_max?.[i]),
      rainMm: Math.round(Number(dl.precipitation_sum?.[i] ?? 0) * 10) / 10,
      code: r(dl.weather_code?.[i]),
      sunrise: String(dl.sunrise?.[i] ?? '').slice(11, 16),
      sunset: String(dl.sunset?.[i] ?? '').slice(11, 16),
      uv: Math.round(Number(dl.uv_index_max?.[i] ?? 0)),
    }));
    // The current hour in Israel is in `current.time` ("2026-12-06T11:30"); hours start from the next one.
    const nowTime = String(c.time ?? '').slice(0, 13);
    const ht = d.hourly?.time ?? [];
    const start = Math.max(0, ht.findIndex((t) => t.slice(0, 13) > nowTime));
    const hours: WeatherHour[] = [];
    for (let i = start; i < ht.length && hours.length < 4; i += 3) {
      hours.push({ time: ht[i].slice(11, 16), temp: r(d.hourly?.temperature_2m?.[i]), rainChance: r(d.hourly?.precipitation_probability?.[i]), code: r(d.hourly?.weather_code?.[i]) });
    }
    const value: Weather = {
      place: p.name,
      now: { temp: r(c.temperature_2m), feels: r(c.apparent_temperature), humidity: r(c.relative_humidity_2m), wind: r(c.wind_speed_10m), rain: Number(c.precipitation ?? 0), code: r(c.weather_code) },
      days,
      hours,
    };
    weatherCache.set(key, { at: now(), value });
    return value;
  }

  /** The Bank of Israel's representative rates (all it publishes), cached for 30 minutes. */
  async function rates(): Promise<Rate[]> {
    if (ratesCache && now() - ratesCache.at < RATES_MS) return ratesCache.value;
    const d = await get<{ exchangeRates?: { key?: string; currentExchangeRate?: number; currentChange?: number | string; unit?: number; lastUpdate?: string }[] }>(
      BOI,
      'שערי בנק ישראל',
    );
    const value: Rate[] = [];
    for (const x of d.exchangeRates ?? []) {
      if (!x.key || typeof x.currentExchangeRate !== 'number') continue;
      const unit = x.unit && x.unit > 0 ? x.unit : 1;
      value.push({
        code: x.key,
        ils: Math.round((x.currentExchangeRate / unit) * 1e6) / 1e6,
        change: Math.round(Number(x.currentChange ?? 0) * 100) / 100,
        date: israelDate(x.lastUpdate),
      });
    }
    if (!value.length) throw new InfoError('שערי בנק ישראל לא זמינים כרגע.');
    ratesCache = { at: now(), value };
    return value;
  }

  return { place, weather, rates };
}

export type Info = ReturnType<typeof createInfo>;

function israelDate(iso?: string): string {
  const t = iso ? new Date(iso) : null;
  if (!t || Number.isNaN(t.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
}

/** ₪3.291 · ₪0.0224 */
export function formatIls(v: number): string {
  const digits = v >= 100 ? 0 : v >= 1 ? 3 : 4;
  return `₪${v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

const signed = (pct: number) => {
  const r = Math.round(pct * 10) / 10;
  return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r).toFixed(1)}%`;
};

/** One line for the morning summary: "⛅ ירושלים 12°–19° · מעונן חלקית · גשם 40%". */
export function weatherLine(w: Weather): string {
  const t = w.days[0];
  const words = weatherWords(t.code);
  return `${words.icon} ${w.place} ${t.min}°–${t.max}° · ${words.text}${t.rainChance >= 20 ? ` · סיכוי לגשם ${t.rainChance}%` : ''}`;
}

/** One line of rates: "דולר ₪3.291 · יורו ₪3.830". */
export function ratesLine(rates: Rate[], codes = MAIN_CURRENCIES): string {
  return codes
    .map((c) => rates.find((r) => r.code === c))
    .filter((r): r is Rate => !!r)
    .map((r) => `${currencyName(r.code)} ${formatIls(r.ils)}`)
    .join(' · ');
}

/** The weather for the model: what's happening, the next hours, and the week. */
export function weatherText(w: Weather): string {
  const n = w.now;
  const nw = weatherWords(n.code);
  const lines = [
    `מזג האוויר ב${w.place} (Open-Meteo):`,
    `עכשיו: ${n.temp}° (מרגיש ${n.feels}°), ${nw.text}, לחות ${n.humidity}%, רוח ${n.wind} קמ"ש${n.rain > 0 ? `, יורד גשם (${n.rain} מ"מ בשעה)` : ''}`,
  ];
  if (w.hours.length) {
    lines.push(`השעות הקרובות: ${w.hours.map((h) => `${h.time} ${h.temp}° ${weatherWords(h.code).text}${h.rainChance >= 20 ? ` (גשם ${h.rainChance}%)` : ''}`).join(' · ')}`);
  }
  w.days.forEach((d, i) => {
    const words = weatherWords(d.code);
    const when = i === 0 ? `היום (${heDay(d.date)})` : i === 1 ? `מחר (${heDay(d.date)})` : heDay(d.date);
    const rain = d.rainChance >= 10 ? `, סיכוי לגשם ${d.rainChance}%${d.rainMm >= 1 ? ` (${d.rainMm} מ"מ)` : ''}` : '';
    const extra = i === 0 ? `, זריחה ${d.sunrise}, שקיעה ${d.sunset}, UV ${d.uv}` : '';
    lines.push(`${when}: ${d.min}°–${d.max}°, ${words.text}${rain}${extra}`);
  });
  return lines.join('\n');
}

/** Rates for the model. */
export function ratesText(rates: Rate[], codes: string[]): string {
  const rows = codes
    .map((c) => rates.find((r) => r.code === c))
    .filter((r): r is Rate => !!r)
    .map((r) => `${currencyName(r.code)} (${r.code}): ${formatIls(r.ils)} (${signed(r.change)} מהשער הקודם)`);
  const missing = codes.filter((c) => !rates.some((r) => r.code === c));
  const date = rates[0]?.date;
  return [
    `שערים יציגים של בנק ישראל${date ? ` (${date.split('-').reverse().join('.')})` : ''}:`,
    ...rows,
    ...(missing.length ? [`בנק ישראל לא מפרסם שער ל: ${missing.join(', ')}.`] : []),
    'השער היציג מתעדכן פעם ביום; בבנק ובצ\'יינג\' השער שונה מעט.',
  ].join('\n');
}
