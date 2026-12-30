// Pure: which game a card belongs to, and how typed names and numbers are compared.

export const GAMES = [
  { id: 'pokemon', label: 'Pokémon' },
  { id: 'bandai', label: 'Bandai' },
  { id: 'kayou', label: 'Kayou' },
  { id: 'mythos', label: 'Mythos' },
];
export const isGame = (id) => GAMES.some((g) => g.id === id);

// Naruto and hand-added ids carry a prefix; every id without one is a Pokémon (TCGdex) id.
export function gameOf(id) {
  const prefix = /^(bandai|kayou|mythos|custom):/.exec(String(id ?? ''));
  return prefix ? prefix[1] : 'pokemon';
}

// The game a card is listed under. A hand-added card remembers the one it was added to.
export function cardGame(id, card) {
  const game = gameOf(id);
  return game === 'custom' && isGame(card?.game) ? card.game : game;
}

// Lower case, no accents, plain apostrophes.
export const fold = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’‘`]/g, "'").toLowerCase();

// "N-US-071" -> ['n', 'us', '71']
const groups = (s) => (fold(s).match(/[a-z]+|\d+/g) || []).map((g) => g.replace(/^0+(?=\d)/, ''));

// Digits alone compare with the card's own number; anything more must appear in the code, in order.
export function numberMatches(number, query) {
  const q = groups(String(query ?? '').replace(/\/\s*\d+/, ' ')); // "104/130 A" -> "104 A"
  if (!q.length) return false;
  if (q.length === 1 && /^\d/.test(q[0])) {
    const digits = groups(String(number ?? '').replace(/(\d)L\d$/i, '$1')).filter((g) => /^\d/.test(g)); // drop a Kayou tier (L5)
    return digits.at(-1) === q[0];
  }
  const n = groups(number);
  return n.some((_, i) => q.every((g, j) => n[i + j] === g));
}
