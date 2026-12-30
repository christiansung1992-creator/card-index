// One door to every game's cards. Errors carry a code: 'offline' or 'notfound'.
import * as tcgdex from './tcgdex.js';
import { cardGame, gameOf } from './games.js';
import { loadList } from './lists.js';
import { searchList } from './naruto.js';
import { allCachedCards, getCachedCard } from './store.js';

export async function getCard(id) {
  const game = gameOf(id);
  if (game === 'pokemon') return tcgdex.getCard(id);
  const card = game === 'custom' ? await getCachedCard(id) : (await loadList(game)).find((c) => c.id === id);
  if (!card) throw Object.assign(new Error('Not found'), { code: 'notfound' });
  return card;
}

const handAdded = async (game) => [...(await allCachedCards()).values()].filter((c) => gameOf(c.id) === 'custom' && cardGame(c.id, c) === game);

// Every card of a Naruto game, hand-added ones first.
export const allCards = async (game) => (await Promise.all([handAdded(game), loadList(game)])).flat();

// { cards, error }: hand-added cards of that game first, then the game's own list. If the list cannot be
// reached, matching hand-added cards still come back, with the error; with none of those, it throws.
export async function searchGame(game, query) {
  const cards = searchList(await handAdded(game), query);
  try {
    const found = game === 'pokemon' ? await tcgdex.searchCards(query) : searchList(await loadList(game), query);
    return { cards: [...cards, ...found], error: null };
  } catch (error) {
    if (!cards.length) throw error;
    return { cards, error };
  }
}
