// Pure collection maths: value, sort, filter, merge, backup validation.
// No I/O, no DOM, never mutates its inputs.

const VARIANTS = ['normal', 'holo', 'reverse', 'firstEdition'];
const CONDITIONS = ['NM', 'LP', 'MP', 'HP', 'DMG'];

function getCard(cardsById, id) {
  if (!cardsById) return undefined;
  return cardsById instanceof Map ? cardsById.get(id) : cardsById[id];
}

const isPrice = (n) => typeof n === 'number' && Number.isFinite(n) && n > 0;

export function entryValue(entry, card) {
  if (!entry || !card || !card.prices) return 0;
  const qty = Number.isFinite(entry.quantity) ? entry.quantity : 0;
  let price = card.prices[entry.variant];
  if (!isPrice(price)) price = Object.values(card.prices).find(isPrice);
  return isPrice(price) ? price * qty : 0;
}

export function totalValue(entries, cardsById) {
  return (entries || []).reduce((sum, e) => sum + entryValue(e, getCard(cardsById, e.cardId)), 0);
}

// Value per currency: USD and EUR prices are never added together.
export function totalsByCurrency(entries, cardsById) {
  const sums = { USD: 0, EUR: 0 };
  for (const e of entries || []) {
    const card = getCard(cardsById, e.cardId);
    sums[card?.currency === 'EUR' ? 'EUR' : 'USD'] += entryValue(e, card);
  }
  return sums;
}

const text = (s) => (typeof s === 'string' ? s : '');
const collate = (a, b) => text(a).localeCompare(text(b), 'en', { numeric: true, sensitivity: 'base' });

// Rarest first. Keyed on lower-cased TCGdex rarity strings; unknown rarities sort after known ones.
const RARITY_RANK = Object.fromEntries([
  'hyper rare', 'secret rare', 'rainbow rare', 'special illustration rare', 'illustration rare',
  'shiny ultra rare', 'ultra rare', 'full art', 'shiny rare', 'double rare', 'ace spec rare',
  'amazing rare', 'radiant rare', 'rare holo vmax', 'rare holo vstar', 'rare holo v', 'rare holo gx',
  'rare holo ex', 'rare prime', 'legend', 'holo rare', 'rare holo', 'rare', 'classic collection',
  'promo', 'uncommon', 'common', 'none',
].map((r, i) => [r, i]));
const rarityRank = (r) => {
  const k = text(r).trim().toLowerCase();
  if (Object.hasOwn(RARITY_RANK, k)) return RARITY_RANK[k];
  return Object.keys(RARITY_RANK).length + (k ? 0 : 1); // unnamed rarity after named unknowns
};

// Each comparator gets (entry, card) pairs; entries with no card always sort last.
const COMPARATORS = {
  added: (a, b) => text(b.e.addedAt).localeCompare(text(a.e.addedAt)), // newest first
  name: (a, b) => collate(a.c.name, b.c.name),
  set: (a, b) => collate(a.c.setName, b.c.setName) || collate(a.c.number, b.c.number),
  number: (a, b) => collate(a.c.number, b.c.number),
  value: (a, b) => entryValue(b.e, b.c) - entryValue(a.e, a.c), // highest first
  rarity: (a, b) => {
    const ra = rarityRank(a.c.rarity), rb = rarityRank(b.c.rarity);
    // Unknown rarities (rank = table size) tie-break alphabetically, after all known ones.
    return ra - rb || collate(a.c.rarity, b.c.rarity);
  },
};

export function sortEntries(entries, cardsById, key) {
  const cmp = COMPARATORS[key];
  const rows = (entries || []).map((e, i) => ({ e, c: getCard(cardsById, e.cardId), i }));
  if (!cmp) return rows.map((r) => r.e);
  rows.sort((a, b) => {
    // 'added' needs no card; every other key pushes missing cards last.
    if (key !== 'added' && (!a.c || !b.c)) {
      if (!a.c && !b.c) return a.i - b.i;
      return a.c ? -1 : 1;
    }
    return cmp(a, b) || a.i - b.i;
  });
  return rows.map((r) => r.e);
}

export function filterEntries(entries, cardsById, criteria) {
  const { text: q, setId, type, rarity, folder } = criteria || {};
  const needle = typeof q === 'string' ? q.trim().toLowerCase() : '';
  const needsCard = Boolean(needle || setId || type || rarity);
  return (entries || []).filter((e) => {
    if (folder !== undefined && folder !== null && (e.folder ?? null) !== folder) return false;
    if (!needsCard) return true;
    const c = getCard(cardsById, e.cardId);
    if (!c) return false;
    if (needle && !text(c.name).toLowerCase().includes(needle)) return false;
    if (setId && c.setId !== setId) return false;
    if (type && !(Array.isArray(c.types) && c.types.includes(type))) return false;
    if (rarity && c.rarity !== rarity) return false;
    return true;
  });
}

const sameStack = (a, b) =>
  a.cardId === b.cardId && a.variant === b.variant && a.condition === b.condition
  && (a.folder ?? null) === (b.folder ?? null);

// First entry in the same stack as `entry` (card + variant + condition + folder; null/undefined folder alike).
export function findStack(entries, entry) {
  return (entries || []).find((e) => sameStack(e, entry));
}

export function addOrMerge(entries, newEntry) {
  const out = (entries || []).map((e) => ({ ...e }));
  const hit = out.find((e) => sameStack(e, newEntry));
  if (hit) hit.quantity += newEntry.quantity;
  else out.push({ ...newEntry });
  return out;
}

function entryError(e, i) {
  const at = `Entry ${i + 1}`;
  if (!e || typeof e !== 'object' || Array.isArray(e)) return `${at} is not an object`;
  if (typeof e.cardId !== 'string' || !e.cardId) return `${at} has no cardId`;
  if (!Number.isInteger(e.quantity) || e.quantity < 1) return `${at} has an invalid quantity`;
  if (typeof e.entryId !== 'string' || !e.entryId) return `${at} has no entryId`;
  if (e.folder !== undefined && e.folder !== null && typeof e.folder !== 'string') return `${at} has an invalid folder`;
  if (!VARIANTS.includes(e.variant)) return `${at} has an invalid variant`;
  if (!CONDITIONS.includes(e.condition)) return `${at} has an invalid condition`;
  return null;
}

export function validateBackup(obj) {
  try {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, error: 'Not a PokéBinder backup file' };
    if (obj.app !== 'pokebinder') return { ok: false, error: 'Not a PokéBinder backup file' };
    if (obj.version !== 1) return { ok: false, error: 'Unsupported backup version' };
    if (!Array.isArray(obj.entries)) return { ok: false, error: 'Backup has no entries list' };
    let folders = [];
    if (obj.folders !== undefined) {
      if (!Array.isArray(obj.folders) || !obj.folders.every((f) => typeof f === 'string')) {
        return { ok: false, error: 'Backup folders are invalid' };
      }
      folders = [...obj.folders];
    }
    for (let i = 0; i < obj.entries.length; i++) {
      const err = entryError(obj.entries[i], i);
      if (err) return { ok: false, error: err };
    }
    return { ok: true, entries: obj.entries.map((e) => ({ ...e, folder: e.folder ?? null })), folders };
  } catch {
    return { ok: false, error: 'Backup could not be read' };
  }
}

// Union by entryId only: existing entries are kept as-is, unseen incoming ones are appended.
export function mergeBackup(existing, incoming) {
  const out = (existing || []).map((e) => ({ ...e }));
  const seen = new Set(out.map((e) => e.entryId));
  for (const e of incoming || []) {
    if (seen.has(e.entryId)) continue;
    seen.add(e.entryId);
    out.push({ ...e });
  }
  return out;
}
