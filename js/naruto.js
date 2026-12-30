// Pure: turns each Naruto source into the app's Card shape, and searches those lists.
import { fold, numberMatches } from './games.js';

const text = (s) => (typeof s === 'string' ? s.trim() : '');
const httpsUrl = (u) => (/^https:\/\//.test(text(u)) ? u : null);
const strings = (xs) => (Array.isArray(xs) ? xs.filter((x) => typeof x === 'string').map((x) => x.trim()) : []);

function makeCard(card) {
  return {
    setTotal: null, rarity: null, types: [], image: null, variants: ['Standard'], prices: {}, currency: 'USD',
    priceUpdated: null, priceInfo: null, priceLink: null, facts: [], ...card,
  };
}
const facts = (...pairs) => pairs.filter(([, value]) => value);

// ---- Bandai (jonin.cards) ----
const versionName = (finish, edition) => (edition ? `${edition} · ${finish}` : finish);

function bandaiPrice(raw) {
  const [low, high] = Array.isArray(raw.pr) ? raw.pr : [];
  const [finish, edition] = text(raw.prv).split('·').map((s) => s.trim()); // "Wavy foil · Unlimited"
  if (!Number.isFinite(low) || !Number.isFinite(high) || low <= 0 || high < low || !finish) return null;
  return { version: versionName(finish, edition), low, high, sales: Number.isInteger(raw.prn) ? raw.prn : null, date: text(raw.prd) || null };
}

export function normalizeBandai(data) {
  const rows = Array.isArray(data?.cards) ? data.cards : [];
  const setNames = new Map((Array.isArray(data?.sets) ? data.sets : []).map((s) => [String(s?.id), text(s?.name)]));
  const out = [];
  for (const raw of rows) {
    const set = text(raw?.s); const number = text(raw?.n); const name = text(raw?.name);
    if (!set || !number || !name) continue;
    const finishes = strings(raw.v).filter(Boolean);
    const editions = strings(raw.ed);
    const variants = (editions.length ? editions : ['']).flatMap((e) => finishes.map((f) => versionName(f, e)));
    const price = bandaiPrice(raw);
    if (price && !variants.includes(price.version)) variants.push(price.version);
    const high = httpsUrl(raw.img); const low = httpsUrl(raw.th) || high;
    const setName = setNames.get(set) || `Set ${set}`;
    out.push(makeCard({
      id: `bandai:${set}-${number}`, game: 'bandai', name, number, setId: `bandai:${set}`, setName,
      rarity: text(raw.r) || null, types: text(raw.el) ? [text(raw.el)] : [],
      image: low ? { low, high: high || low } : null,
      variants: variants.length ? [...new Set(variants)] : ['Standard'],
      prices: price ? { [price.version]: (price.low + price.high) / 2 } : {},
      priceInfo: price, priceUpdated: price?.date ?? null,
      facts: facts(['Set', setName], ['Number', number], ['Rarity', text(raw.r)], ['Card type', text(raw.t)], ['Element', text(raw.el)]),
    }));
  }
  return out;
}

// ---- Kayou English (data/kayou.json) ----
const KAYOU_IMAGES = 'https://static-sg.kayouofficial.com/overseas/website/';
const NARUTODB = 'https://narutodb.com/kayou';
// NarutoDB adds a tier to Ninja Age codes that Kayou's own site leaves out.
const NINJA_AGE_TIER = { SP: 'L4', MR: 'L4', PTR: 'L3', UR: 'L3', SSR: 'L3', QR: 'L5', XR: 'L5', '◇QR': 'L5', '◇MR': 'L5', '◇XR': 'L5' };

// Kayou's code -> the code NarutoDB files the card under.
export function narutoDbCode(series, code) {
  let out = code.replace(/^NRSA-01-/, 'NRSA01-').replace(/^NRI01-/, series === 'es3' ? 'NREA03-' : 'NREA01-')
    .replace(/-(\d\d)(L\d)$/, '-0$1$2');
  if (series === 'na' && !/L\d$/.test(out)) out += NINJA_AGE_TIER[out.split('-')[1]] ?? '';
  return out;
}

export function normalizeKayou(data) {
  const doubt = new Set(data.doubt); // code and name disagree with NarutoDB: link to the set, not a card
  return data.series.flatMap((series) => series.cards.map(([code, name, rarity, image]) => {
    const id = `kayou:${series.id}:${code}`;
    const dbCode = narutoDbCode(series.id, code);
    const size = (w) => `${KAYOU_IMAGES}${image}?x-oss-process=image/resize,w_${w}/format,webp`;
    return makeCard({
      id, game: 'kayou', name, number: code, setId: `kayou:${series.id}`, setName: series.name, rarity,
      image: { low: size(240), high: size(720) },
      priceLink: doubt.has(id) ? `${NARUTODB}/sets/${dbCode.split('-')[0]}` : `${NARUTODB}/cards/${encodeURIComponent(dbCode)}`,
      facts: facts(['Set', series.name], ['Number', code], ['Rarity', rarity]),
    });
  }));
}

// ---- Mythos (data/mythos.json) ----
const RARE_ART = 'Rare Art';

export function normalizeMythos(data) {
  return data.sets.flatMap((set) => set.cards.flatMap(([number, name, rarities]) => {
    const card = (num, versions) => makeCard({
      id: `mythos:${set.id}-${num}`, game: 'mythos', name, number: num, setId: `mythos:${set.id}`, setName: set.name,
      setTotal: set.total && /^\d/.test(num) ? set.total : null, rarity: versions[0], variants: versions,
      facts: facts(['Set', set.name], ['Number', num], ['Rarity', versions[0]]),
    });
    const base = rarities.filter((r) => r !== RARE_ART);
    return base.length < rarities.length ? [card(number, base), card(`${number}A`, [RARE_ART])] : [card(number, base)];
  }));
}

// ---- Added by hand ----
export function customCard({ uuid, game, name, number, setName }) {
  const set = text(setName) || null; const num = text(number);
  return makeCard({
    id: `custom:${uuid}`, game, name: text(name), number: num, setId: set && `custom:${set}`, setName: set,
    facts: facts(['Set', set], ['Number', num]),
  });
}

// Every typed word must appear in the name; a number, if given, must match too.
export function searchList(cards, { name, number } = {}) {
  const words = fold(name).split(/\s+/).filter(Boolean);
  if (!words.length && !number) return [];
  return cards.filter((c) => {
    const n = fold(c.name);
    return words.every((w) => n.includes(w)) && (!number || numberMatches(c.number, number));
  });
}
