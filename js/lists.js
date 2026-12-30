// The three Naruto card lists. Kayou and Mythos ship with the app; Bandai's is read from jonin.cards
// at most once a day and kept on the phone, so it works offline and survives that site going away.
import { normalizeBandai, normalizeKayou, normalizeMythos } from './naruto.js';
import { getList, putList } from './store.js';

const BANDAI_URL = 'https://jonin.cards/cards.json';
const MAX_AGE = 24 * 3600e3;
const RETRY_AFTER = 10 * 60e3; // after a failed refresh, keep using the old list this long before asking again
const TIMEOUT = 45000;         // the Bandai list is 3 MB

const offlineError = (message) => Object.assign(new Error(message), { code: 'offline' });

async function fetchJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(String(res.status));
    return await res.json();
  } catch {
    throw offlineError('Card list unavailable');
  } finally {
    clearTimeout(timer);
  }
}

export function createListLoader(io) {
  const bundled = new Map(); // game -> cards
  const pending = new Map(); // game -> promise, so two callers share one request
  let bandai = null;         // { fetchedAt, cards }
  let retryAt = 0;

  async function loadBandai() {
    bandai ??= await io.getList('bandai').catch(() => null);
    const kept = bandai?.cards?.length ? bandai : null;
    if (kept && (io.now() - kept.fetchedAt < MAX_AGE || io.now() < retryAt)) return kept.cards;
    try {
      const cards = normalizeBandai(await io.fetchJson(BANDAI_URL));
      if (!cards.length) throw offlineError('Card list came back empty');
      bandai = { id: 'bandai', fetchedAt: io.now(), cards };
      await io.putList(bandai).catch(() => {}); // full storage: still usable for this session
      return cards;
    } catch (err) {
      if (!kept) throw err;
      retryAt = io.now() + RETRY_AFTER;
      return kept.cards;
    }
  }

  async function loadBundled(game, normalize) {
    if (!bundled.has(game)) bundled.set(game, normalize(await io.fetchJson(`./data/${game}.json`)));
    return bundled.get(game);
  }

  const loaders = {
    bandai: loadBandai,
    kayou: () => loadBundled('kayou', normalizeKayou),
    mythos: () => loadBundled('mythos', normalizeMythos),
  };

  function load(game) {
    if (!pending.has(game)) pending.set(game, loaders[game]().finally(() => pending.delete(game)));
    return pending.get(game);
  }
  // When the Bandai list in use was fetched, if it is overdue because refreshing failed; else null.
  load.staleSince = () => (bandai && io.now() - bandai.fetchedAt >= MAX_AGE ? bandai.fetchedAt : null);
  return load;
}

export const loadList = createListLoader({ fetchJson, getList, putList, now: () => Date.now() });
