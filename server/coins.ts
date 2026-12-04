/**
 * Crypto prices for the watch list (Home, the morning summary, price alerts).
 * Public CoinGecko prices, no key and no account: Brain never knows what you hold, only which coins to watch.
 */

export interface Coin {
  /** As shown: BTC, ETH… */
  symbol: string;
  /** CoinGecko's id: bitcoin, ethereum… */
  id: string;
}

export interface Price extends Coin {
  usd: number;
  /** Change over the last 24 hours, in percent. */
  change24h: number;
}

export const DEFAULT_COINS: Coin[] = [
  { symbol: 'BTC', id: 'bitcoin' },
  { symbol: 'ETH', id: 'ethereum' },
  { symbol: 'SOL', id: 'solana' },
];

/** The usual coins, so most of the list needs no lookup. */
const KNOWN: Record<string, string> = {
  BTC: 'bitcoin', ETH: 'ethereum', SOL: 'solana', XRP: 'ripple', ADA: 'cardano', DOGE: 'dogecoin',
  BNB: 'binancecoin', DOT: 'polkadot', AVAX: 'avalanche-2', LINK: 'chainlink', MATIC: 'matic-network',
  POL: 'polygon-ecosystem-token', LTC: 'litecoin', TRX: 'tron', TON: 'the-open-network', SHIB: 'shiba-inu',
  ATOM: 'cosmos', XLM: 'stellar', NEAR: 'near', APT: 'aptos', SUI: 'sui', ARB: 'arbitrum', OP: 'optimism',
  USDT: 'tether', USDC: 'usd-coin', PEPE: 'pepe', UNI: 'uniswap', HBAR: 'hedera-hashgraph', KAS: 'kaspa',
};

const API = 'https://api.coingecko.com/api/v3';
const CACHE_MS = 5 * 60_000;
export const MAX_COINS = 15;

export class CoinError extends Error {}

export function createCoins(o: { fetch?: typeof fetch; now?: () => number } = {}) {
  const doFetch = o.fetch ?? fetch;
  const now = o.now ?? Date.now;
  let cache: { key: string; at: number; prices: Price[] } | null = null;

  async function get<T>(url: string): Promise<T> {
    const res = await doFetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) }).catch(() => {
      throw new CoinError('אין חיבור למחירי המטבעות כרגע.');
    });
    if (res.status === 429) throw new CoinError('יותר מדי בקשות למחירים. ננסה שוב בעוד דקה.');
    if (!res.ok) throw new CoinError(`מחירי המטבעות לא זמינים (${res.status}).`);
    return (await res.json()) as T;
  }

  /** "btc", "Ethereum", "kas" → a coin, or null when there's no such coin. */
  async function resolve(input: string): Promise<Coin | null> {
    const raw = input.trim();
    if (!raw) return null;
    const upper = raw.toUpperCase();
    if (KNOWN[upper]) return { symbol: upper, id: KNOWN[upper] };
    const found = await get<{ coins?: { id: string; symbol: string; name: string; market_cap_rank?: number | null }[] }>(
      `${API}/search?${new URLSearchParams({ query: raw })}`,
    );
    const list = found.coins ?? [];
    const exact =
      list.find((c) => c.symbol.toUpperCase() === upper) ??
      list.find((c) => c.name.toLowerCase() === raw.toLowerCase()) ??
      list[0];
    return exact ? { symbol: exact.symbol.toUpperCase(), id: exact.id } : null;
  }

  /** Prices for the list, in its order. Coins with no price are left out. Cached for 5 minutes. */
  async function prices(coins: Coin[]): Promise<Price[]> {
    if (!coins.length) return [];
    const key = coins.map((c) => c.id).join(',');
    if (cache && cache.key === key && now() - cache.at < CACHE_MS) return cache.prices;
    const data = await get<Record<string, { usd?: number; usd_24h_change?: number }>>(
      `${API}/simple/price?${new URLSearchParams({ ids: key, vs_currencies: 'usd', include_24hr_change: 'true' })}`,
    );
    const out: Price[] = [];
    for (const c of coins) {
      const p = data[c.id];
      if (typeof p?.usd === 'number') out.push({ ...c, usd: p.usd, change24h: Math.round((p.usd_24h_change ?? 0) * 100) / 100 });
    }
    cache = { key, at: now(), prices: out };
    return out;
  }

  return { resolve, prices };
}

export type Coins = ReturnType<typeof createCoins>;

/** $97,412 · $3,105.20 · $0.1834 — enough digits for the price's size. */
export function formatUsd(usd: number): string {
  const digits = usd >= 1000 ? 0 : usd >= 1 ? 2 : 4;
  return `$${usd.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export function formatChange(pct: number): string {
  // Rounded first, so a tiny move reads "0.0%" and not "−0.0%".
  const r = Math.round(pct * 10) / 10;
  return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r).toFixed(1)}%`;
}
