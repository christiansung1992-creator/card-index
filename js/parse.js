// Pure: noisy OCR text from a card photo -> { name, number, total }.
// Never throws; anything unparseable comes back as null.

const FRACTION = /([A-Z]{0,4}[0-9OlI]{1,3}[a-z]?)\s*\/\s*([A-Z]{0,4}[0-9OlI]{1,3})/gi;
const PROMO = /\b[A-Z]{2,5}\d{2,3}\b/g;
const NOISE_WORDS = /\b(?:BASIC|STAGE ?[12]|HP ?\d+|\d+ ?HP)\b/gi;

// Fix OCR confusions (O->0, l/I->1) in the digit part of a number token only.
// A prefix made purely of O/I/l ("O04") is really digits, not a set prefix.
function cleanNumberToken(token) {
  if (!/[0-9]/.test(token)) return null; // all-O/I/l tokens are words, not numbers
  const [, prefixRaw, rest] = /^([A-Z]*?)([0-9OlI].*)$/i.exec(token);
  const prefix = /^[OIl]*$/.test(prefixRaw) ? '' : prefixRaw.toUpperCase();
  const digits = ((/^[OIl]*$/.test(prefixRaw) ? prefixRaw : '') + rest)
    .replace(/[Oo]/g, '0').replace(/[lI]/g, '1');
  return prefix + digits;
}

function stripLeadingZeros(n) {
  return n.replace(/^0+(?=\d)/, '');
}

// Every number reading in one OCR text: all fractions, or when there is no fraction, promo codes.
// Real prefixed numbers carry the prefix on both sides (TG11/TG30). A prefix on the number alone is
// neighbouring text glued on by OCR ("Wizards. 4/102" -> "W4/102"), so it is dropped; a prefix on the
// total alone means the reading is junk.
const VALID_TOKEN = /^[A-Z]*\d+[a-z]?$/;
function numberReadings(text) {
  const found = [];
  let sawFraction = false;
  for (const m of text.matchAll(FRACTION)) {
    sawFraction = true;
    let number = cleanNumberToken(m[1]);
    const total = cleanNumberToken(m[2]);
    if (!VALID_TOKEN.test(number ?? '') || !VALID_TOKEN.test(total ?? '')) continue; // e.g. "1B1E086"
    const numberPrefixed = /^[A-Z]/.test(number);
    const totalPrefixed = /^[A-Z]/.test(total);
    if (totalPrefixed && !numberPrefixed) continue;
    if (numberPrefixed && !totalPrefixed) number = number.replace(/^[A-Z]+/, '');
    found.push({ number: stripLeadingZeros(number), total: stripLeadingZeros(total) });
  }
  if (sawFraction) return found; // a fraction was there, just unreadable: its digits are not a promo code
  for (const m of text.matchAll(PROMO)) {
    if (!m[0].startsWith('HP')) found.push({ number: m[0], total: null });
  }
  return found;
}

// Last fraction in the text, else the first promo code.
function parseNumber(text) {
  const found = numberReadings(text);
  const pick = found[0]?.total === null ? found[0] : found[found.length - 1];
  return pick ?? { number: null, total: null };
}

// Pure: several OCR passes over the number corners -> distinct readings, most-read first
// (ties keep first-seen order). Each: { number, total, votes }.
export function voteNumbers(texts) {
  const tally = new Map();
  for (const text of Array.isArray(texts) ? texts : []) {
    if (typeof text !== 'string') continue;
    for (const r of numberReadings(text)) {
      const key = `${r.number}/${r.total}`;
      const seen = tally.get(key);
      if (seen) seen.votes++;
      else tally.set(key, { ...r, votes: 1 });
    }
  }
  return [...tally.values()].sort((a, b) => b.votes - a.votes); // stable sort keeps first-seen order
}

function parseName(text) {
  for (const line of text.split(/\r?\n/)) {
    const name = line
      .replace(NOISE_WORDS, ' ')
      .replace(/[^A-Za-zÀ-ÿ.'\- ]/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[.'\- ]+|[.'\- ]+$/g, '');
    if ((name.match(/[A-Za-zÀ-ÿ]/g) || []).length >= 3) return name;
  }
  return null;
}

export function parseScanText(text) {
  if (typeof text !== 'string') text = '';
  const { number, total } = parseNumber(text);
  return { name: parseName(text), number, total };
}
