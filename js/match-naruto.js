// Pure: what the text reader saw on a Naruto card -> the cards it could be, best first, and whether one
// of them is certain. A wrong card marked sure is worse than asking, so every doubt means "ask".
import { MAX_SHOWN, nameSearchTerms, nameSimilarity, substringScore } from './match.js';
import { narutoDbCode } from './naruto.js';

const GOOD_NAME = 0.75;
const OK_NAME = 0.65;
const SHORT_NAME = 4;    // names this short turn up in noise, so they must be read exactly
const OK_CODE = 0.8;
const NUMBER_WEIGHT = 0.5;
const COPYRIGHT_YEARS = ['2002', '2007'];
const looksLikeYear = (n) => COPYRIGHT_YEARS.some((year) => closeness(n, year) >= 0.75);

const trimZeros = (n) => n.replace(/^0+(?=\d)/, '');
const tally = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
const mostRead = (votes) => [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

// How well each card's name was read; the same name is only compared once.
function nameScorer(nameTexts) {
  const known = new Map();
  return (name) => {
    if (!known.has(name)) known.set(name, Math.max(0, ...nameTexts.map((t) => nameSimilarity(name, t))));
    return known.get(name);
  };
}
const nameFits = (name, score, bar = GOOD_NAME) => score >= (name.replace(/[^A-Za-z]/g, '').length <= SHORT_NAME ? 1 : bar);

// 0..1: how close two numbers look, so a one-digit misread lists near numbers first.
function closeness(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  return [...a].filter((c, i) => c === b[i]).length / a.length;
}

// Shared ranking for the two games that print a readable name. rows: { card, name, digits, votes, doubtful }.
// doubtful: the number may come from something else on the card, so it is offered but settles nothing.
function rank(rows, nameTexts, number) {
  const score = nameScorer(nameTexts);
  const most = Math.max(1, ...rows.map((r) => r.votes));
  const ranked = rows.map((r) => ({ ...r, nameScore: score(r.name) }))
    .filter((r) => r.votes || nameFits(r.name, r.nameScore, OK_NAME))
    .map((r) => ({ ...r, score: r.nameScore + (r.votes ? NUMBER_WEIGHT + 0.1 * (r.votes / most) : 0.1 * closeness(r.digits, number)) }))
    .sort((a, b) => b.score - a.score);
  const fits = ranked.filter((r) => r.votes && !r.doubtful && nameFits(r.name, r.nameScore)).sort((a, b) => b.votes - a.votes);
  const clear = fits.length && (fits.length === 1 || fits[0].votes > fits[1].votes) ? fits[0] : null;
  // Read once, the number may be a misread one, and other cards of that name would fit it just as well.
  const winner = clear && (clear.votes >= 2 || !rows.some((r) => r.card !== clear.card && r.name === clear.name)) ? clear : null;
  return { ranked: winner ? [winner, ...ranked.filter((r) => r.card !== winner.card)] : ranked, winner };
}

// Prints digits only ("547", "008"), or US or PR and digits ("US071", "PR027"). Always 3 or 4 digits: a lone digit is a symbol
// misread. The copyright line follows.
function matchBandai(cards, nameTexts, numberTexts) {
  const reads = []; // one per number seen in a text: { digits, mark }
  for (const text of numberTexts) {
    const seen = new Set();
    for (const [, mark, raw] of text.toUpperCase().replace(/(US|PR)[OQ](?=\d)/g, '$10').matchAll(/(US|PR)?\s?(?<!\d)(\d{3,4})(?!\d)/g)) {
      const digits = trimZeros(raw);
      if (COPYRIGHT_YEARS.includes(digits) || seen.has(digits)) continue;
      seen.add(digits);
      reads.push({ digits, mark });
    }
  }
  const votes = new Map();
  for (const r of reads) tally(votes, r.digits);
  const number = mostRead(votes);
  const rows = cards.map((card) => {
    const digits = trimZeros(/(\d+)\D*$/.exec(card.number)?.[1] ?? '');
    return { card, name: card.name, digits, doubtful: looksLikeYear(digits), votes: reads.filter((r) => r.digits === digits && (!r.mark || card.number.includes(r.mark))).length };
  });
  const { ranked, winner } = rank(rows, nameTexts, number);
  return { cards: ranked.map((r) => r.card), sure: Boolean(winner), number };
}

// Prints "7/140", "108/130 A" (Rare Art, its own card) or "114/140 V" (another version of the base card).
function matchMythos(cards, nameTexts, numberTexts) {
  const totals = [...new Set(cards.map((c) => c.setTotal).filter(Boolean))];
  // The slash is often read as 7, 1 or a bar.
  const printed = new RegExp(`(?<!\\d)(\\d{1,3}?) ?[/\\\\|71I] ?(${totals.join('|') || 'x'})(?!\\d)(?: ?([AV])(?![A-Z0-9]))?`, 'g');
  const votes = new Map(); const marks = new Map();
  for (const text of numberTexts) {
    const seen = new Set();
    for (const [, n, total, mark] of text.toUpperCase().matchAll(printed)) {
      const key = `${trimZeros(n)}/${total}`;
      if (seen.has(key)) continue;
      seen.add(key);
      tally(votes, key);
      if (mark) tally(marks, `${key}${mark}`);
    }
  }
  const keyOf = (c) => (c.setTotal ? `${trimZeros(c.number.replace(/A$/, ''))}/${c.setTotal}` : null);
  const twins = new Set(cards.filter((c) => /\dA$/.test(c.number)).map(keyOf));
  const rows = cards.map((card) => {
    const key = keyOf(card);
    const art = marks.get(`${key}A`) ?? 0;
    // Once an A was read, it is the Rare Art; the base card stays on offer but no longer competes.
    const out = twins.has(key) && art > 0 && !/A$/.test(card.number);
    return { card, name: card.name.split(' - ')[0], digits: key?.split('/')[0] ?? '', votes: out ? 0 : votes.get(key) ?? 0 };
  });
  const number = mostRead(votes);
  const { ranked, winner } = rank(rows, nameTexts, number?.split('/')[0]);
  const key = winner && keyOf(winner.card);
  const sure = Boolean(winner) && !marks.has(`${key}V`) && marks.has(`${key}A`) === twins.has(key);
  return { cards: ranked.map((r) => r.card), sure, number };
}

// Prints the whole code, tiny. Letters and digits that look alike count as equal.
const LOOKS = { O: '0', Q: '0', D: '0', I: '1', L: '1', S: '5', B: '8', Z: '2' };
const foldCode = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/[OQDILSBZ]/g, (c) => LOOKS[c]);

function kayouSpellings(card) {
  const codes = [card.number, narutoDbCode(card.setId?.split(':')[1], card.number)];
  // The diamond is either skipped by the reader or read as a round letter.
  return [...new Set(codes.flatMap((c) => [c, c.replace('◇', 'O')]).map(foldCode))].filter((c) => c.length >= 6);
}

// With no name to check against, one misread digit would name another real card: the exact code must be read twice.
const KAYOU_READS = 2;

function matchKayou(cards, nameTexts, numberTexts) {
  const codes = numberTexts.map(foldCode).filter(Boolean);
  const titleScore = nameScorer(nameTexts);
  const rows = cards.map((card) => {
    const spellings = kayouSpellings(card);
    const perText = codes.map((t) => Math.max(0, ...spellings.map((code) => substringScore(code, t))));
    // Landscape cards print a title, shared by the cards of one scene: good for a shortlist, never for certainty.
    const title = / /.test(card.name) && titleScore(card.name) >= GOOD_NAME ? titleScore(card.name) : 0;
    const best = Math.max(0, ...perText);
    return { card, exact: perText.filter((s) => s === 1).length, best, score: best + title, offer: best >= OK_CODE || title > 0 };
  }).filter((r) => r.offer).sort((a, b) => b.exact - a.exact || b.score - a.score);
  const sure = rows[0]?.exact >= KAYOU_READS && !rows[1]?.exact;
  return { cards: rows.map((r) => r.card), sure, number: sure ? rows[0].card.number : null };
}

const texts = (list) => (Array.isArray(list) ? list.filter((t) => typeof t === 'string') : []);

// reading: { nameTexts, numberTexts } from scan.js. guess and number pre-fill the search when it has to be done by hand.
export function matchNaruto(game, cards, reading) {
  const nameTexts = texts(reading?.nameTexts); const numberTexts = texts(reading?.numberTexts);
  const found = game === 'kayou' ? matchKayou(cards, nameTexts, numberTexts)
    : (game === 'mythos' ? matchMythos : matchBandai)(cards, nameTexts, numberTexts);
  return { cards: found.cards.slice(0, MAX_SHOWN), sure: found.sure, guess: nameSearchTerms(nameTexts)[0] ?? null, number: found.number };
}
