// Pure: turns noisy OCR readings of a card into a ranked list of TCGdex card briefs.
// Number-first (collector number + printed set total narrows to a few cards), ranked by fuzzy
// similarity of each card's name to the OCR'd name text; falls back to a name search when the
// number is unreadable or none of its cards fit the name. The API is injected, so this is testable.

export const MAX_SHOWN = 12;        // most cards ever shown in the picker
const MAX_NUMBER_READINGS = 3;      // number searches per scan
const MAX_TERMS = 3;                // name searches per scan
const GOOD_NAME = 0.75;             // name similarity that counts as "this is the card"
const OK_NAME = 0.65;               // worth showing in the picker
const CLEAR_LEAD = 0.1;             // how far the top card must lead to be returned alone
const NUMBER_WEIGHT = 0.25;

// Card-frame words that sit near the name but are never what we want to search for.
const FRAME_WORDS = new Set(['evolves', 'from', 'stage', 'basic', 'item', 'trainer', 'supporter',
  'stadium', 'tool', 'pokemon', 'energy', 'tera', 'ability', 'card', 'onto', 'your']);

function letters(s) {
  return String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');
}

// 0..1: how well p appears anywhere in t (approximate substring match, Sellers' edit distance).
export function substringScore(p, t) {
  if (!p || !t) return 0;
  let prev = new Array(t.length + 1).fill(0); // a match may start anywhere in the text
  for (let i = 1; i <= p.length; i++) {
    const cur = [i];
    for (let j = 1; j <= t.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (p[i - 1] === t[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return Math.max(0, 1 - Math.min(...prev) / p.length);
}

// The same for a card's name, ignoring case, accents, spaces and punctuation.
export const nameSimilarity = (cardName, text) => substringScore(letters(cardName), letters(text));

function bestNameScore(cardName, texts) {
  return texts.reduce((best, t) => Math.max(best, nameSimilarity(cardName, t)), 0);
}

// Words worth a name search: capitalised, 4+ letters, not card-frame words, longest first.
// OCR often glues junk to the front of a name ("afMiraidon"), so split at a lower->upper change.
export function nameSearchTerms(texts, max = MAX_TERMS) {
  const seen = new Map();
  for (const text of Array.isArray(texts) ? texts : []) {
    if (typeof text !== 'string') continue;
    for (const run of text.match(/[A-Za-zÀ-ÿ]+/g) || []) {
      for (const word of run.replace(/([a-zß-ÿ])(?=[A-ZÀ-Þ])/g, '$1 ').split(' ')) {
        const key = letters(word);
        if (word.length < 4 || !/^[A-ZÀ-Þ]/.test(word) || FRAME_WORDS.has(key) || seen.has(key)) continue;
        seen.set(key, word);
      }
    }
  }
  return [...seen.values()].sort((a, b) => b.length - a.length).slice(0, max);
}

const setOf = (id) => String(id).slice(0, String(id).lastIndexOf('-'));
const digits = (n) => String(n ?? '').toLowerCase().replace(/^0+(?=.)/, '');

// Same length, at most one character different: a likely misread of the same number.
function nearNumber(a, b) {
  const x = digits(a); const y = digits(b);
  if (x.length !== y.length || x === y) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) diff++;
  return diff <= 1;
}

// reading: { nameTexts: string[], numbers: [{ number, total, votes }] } (from scan.js readCard).
// api: { searchCards, getSetTotals } (js/tcgdex.js). Search errors propagate to the caller.
// Returns { cards: brief[] (0..MAX_SHOWN, best first), guess: name for the manual box, sure: the one card is certain }.
export async function findCards(reading, api) {
  const nameTexts = Array.isArray(reading?.nameTexts) ? reading.nameTexts.filter((t) => typeof t === 'string') : [];
  const numbers = (Array.isArray(reading?.numbers) ? reading.numbers : [])
    .filter((n) => n && typeof n.number === 'string' && n.number).slice(0, MAX_NUMBER_READINGS);
  const terms = nameSearchTerms(nameTexts);
  const guess = terms[0] ?? null;

  const totals = numbers.some((n) => n.total) ? await api.getSetTotals().catch(() => null) : null;
  // 1 = number matches, total unknown; 2 = number and printed total match; 0 = total disagrees.
  const totalScore = (brief, total) => {
    const setTotal = totals?.get(setOf(brief.id));
    if (!total || setTotal == null) return 1;
    return String(setTotal) === String(total) ? 2 : 0;
  };

  const pool = new Map();
  const add = (brief, numberScore) => {
    const prev = pool.get(brief.id);
    if (prev && prev.numberScore >= numberScore) return;
    pool.set(brief.id, { brief, numberScore, nameScore: prev?.nameScore ?? bestNameScore(brief.name, nameTexts) });
  };

  // One request per distinct number (a number-only search is big); every reading that shares it
  // is scored against its own printed total.
  const distinct = [...new Set(numbers.map((n) => n.number))];
  const found = new Map(await Promise.all(distinct.map(async (num) => [num, await api.searchCards({ number: num })])));
  for (const n of numbers) {
    for (const b of found.get(n.number)) add(b, totalScore(b, n.total));
  }

  // Name search unless a card already fits both the number (and total, if read) and the name.
  if (![...pool.values()].some((e) => e.nameScore >= GOOD_NAME && e.numberScore >= 1)) {
    const byTerm = await Promise.all(terms.map((term) => api.searchCards({ name: term })));
    for (const briefs of byTerm) {
      for (const b of briefs) {
        // A one-digit misread of the number, in a set with the read total, still counts for a little.
        const near = numbers.some((n) => nearNumber(b.number, n.number) && totalScore(b, n.total) === 2);
        add(b, near ? 0.5 : 0);
      }
    }
  }

  const ranked = [...pool.values()]
    .map((e) => ({ ...e, score: e.nameScore + NUMBER_WEIGHT * e.numberScore }))
    .sort((a, b) => b.score - a.score);
  const [top, second] = ranked;
  if (top && top.nameScore >= GOOD_NAME && top.numberScore >= 1 && (!second || top.score - second.score >= CLEAR_LEAD)) {
    return { cards: [top.brief], guess, sure: true };
  }
  const named = ranked.filter((e) => e.nameScore >= OK_NAME);
  const shown = named.length ? named : ranked.filter((e) => e.numberScore >= 1);
  return { cards: shown.slice(0, MAX_SHOWN).map((e) => e.brief), guess, sure: false };
}
