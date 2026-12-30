// TCGdex API client: fetch + normalize cards and prices. Runs in browser and Node (global fetch).
const API = 'https://api.tcgdex.net/v2/en';
const POCKET_ID = /^(A\d|B\d|P-[A-Z])/;
const VARIANT_ORDER = ['normal', 'holo', 'reverse', 'firstEdition'];
export const MAX_RESULTS = 60;
let fetchTimeoutMs = 15000;

// Test hook: shortens the request timeout; returns the previous value.
export function setFetchTimeout(ms) {
  const prev = fetchTimeoutMs;
  fetchTimeoutMs = ms;
  return prev;
}

function stripZeros(s) {
  const t = String(s ?? '').trim().toLowerCase().replace(/^0+/, '');
  return t === '' && String(s ?? '').trim() !== '' ? '0' : t;
}

export function matchesNumber(brief, number) {
  return stripZeros(brief?.number) === stripZeros(number);
}

function tcgplayerVariant(key) {
  if (key === 'normal') return 'normal';
  if (key === 'holofoil') return 'holo';
  if (key === 'reverseHolofoil') return 'reverse';
  if (key.startsWith('1stEdition')) return 'firstEdition';
  return null;
}

const positive = (n) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null);

export function pickPrices(raw) {
  // Top-level pricing first, then each detailed variant; first price seen per variant wins.
  const sources = [raw?.pricing, ...(raw?.variants_detailed ?? []).map((v) => v?.pricing)].filter(Boolean);

  const prices = {};
  let updated = null;
  for (const src of sources) {
    const tp = src.tcgplayer;
    if (!tp) continue;
    for (const [key, entry] of Object.entries(tp)) {
      const variant = tcgplayerVariant(key);
      if (!variant || !entry || typeof entry !== 'object' || variant in prices) continue;
      const price = positive(entry.marketPrice) ?? positive(entry.midPrice);
      if (price === null) continue;
      prices[variant] = price;
      updated = updated ?? tp.updated ?? null;
    }
  }
  if (Object.keys(prices).length) return { prices, currency: 'USD', priceUpdated: updated };

  for (const src of sources) {
    const trend = positive(src.cardmarket?.trend);
    if (trend === null) continue;
    const own = VARIANT_ORDER.find((v) => raw?.variants?.[v]) ?? 'normal';
    return { prices: { [own]: trend }, currency: 'EUR', priceUpdated: src.cardmarket.updated ?? null };
  }
  return { prices: {}, currency: null, priceUpdated: null };
}

export function normalizeCard(raw) {
  const { prices, currency, priceUpdated } = pickPrices(raw);
  return {
    id: raw.id,
    name: raw.name,
    number: String(raw.localId ?? ''),
    setId: raw.set?.id ?? null,
    setName: raw.set?.name ?? null,
    setTotal: raw.set?.cardCount?.official ?? null,
    rarity: raw.rarity ?? null,
    types: raw.types ?? [],
    hp: raw.hp ?? null,
    artist: raw.illustrator ?? null,
    image: raw.image ?? null,
    attacks: (raw.attacks ?? []).map((a) => ({
      name: a.name,
      damage: a.damage == null ? '' : String(a.damage),
      text: a.effect ?? '',
    })),
    variants: VARIANT_ORDER.filter((v) => raw.variants?.[v]),
    prices,
    currency,
    priceUpdated,
  };
}

function apiError(code, message) {
  return Object.assign(new Error(message), { code });
}

// One timer covers the whole request, headers and body; a stalled connection counts as offline.
async function getJson(path) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), fetchTimeoutMs);
  try {
    let res;
    try {
      res = await fetch(API + path, { signal: controller.signal });
    } catch {
      throw apiError('offline', 'No connection');
    }
    if (res.status === 404) throw apiError('notfound', 'Not found');
    if (!res.ok) throw apiError('offline', `TCGdex unavailable (${res.status})`);
    try {
      return await res.json();
    } catch {
      throw apiError('offline', 'TCGdex returned an unreadable response');
    }
  } finally {
    clearTimeout(timer);
  }
}

export async function getCard(id) {
  return normalizeCard(await getJson(`/cards/${encodeURIComponent(id)}`));
}

// Set id -> official printed total (the "/198" on the card). Fetched once per session; a failed
// fetch is not cached, so the next call retries.
let setTotalsPromise = null;
export function getSetTotals() {
  if (!setTotalsPromise) {
    setTotalsPromise = getJson('/sets').then((sets) => new Map((Array.isArray(sets) ? sets : [])
      .filter((s) => s?.id && Number.isFinite(s.cardCount?.official))
      .map((s) => [s.id, s.cardCount.official])));
    setTotalsPromise.catch(() => { setTotalsPromise = null; });
  }
  return setTotalsPromise;
}

export async function searchCards({ name, number } = {}) {
  const params = [];
  if (name) params.push(`name=${encodeURIComponent(name)}`);
  if (number) params.push(`localId=${encodeURIComponent(number)}`);
  const list = await getJson(`/cards${params.length ? `?${params.join('&')}` : ''}`);
  let briefs = (Array.isArray(list) ? list : [])
    .filter((b) => b && !POCKET_ID.test(b.id))
    .map((b) => ({ id: b.id, name: b.name, number: String(b.localId ?? ''), image: b.image ?? null }));
  // Number searches stay uncapped: the scan matcher scores them all, and the Search view caps what it shows.
  if (number) briefs = briefs.filter((b) => matchesNumber(b, number));
  else if (name) briefs = briefs.slice(0, MAX_RESULTS);
  return briefs;
}
