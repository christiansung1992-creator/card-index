// Picture of a card -> which card it is, for any game. Browser-only.
import { captureRegions, readCard } from './scan.js';
import { findCards } from './match.js';
import { matchNaruto } from './match-naruto.js';
import { allCards } from './cards.js';
import { searchCards, getSetTotals } from './tcgdex.js';

// { cards (best first), sure, guess, number }. Throws with code 'reader' (the text reader could not
// load) or 'offline' (the card list could not).
export async function identify(game, source, guideRect) {
  const regions = captureRegions(source, guideRect, game);
  let list = null; // loaded while the reader works
  if (game !== 'pokemon') { list = allCards(game); list.catch(() => {}); }
  return readCard(regions, async (reading) => {
    const number = reading.numbers[0]?.number ?? null;
    try {
      const found = game === 'pokemon' ? await findCards(reading, { searchCards, getSetTotals }) : matchNaruto(game, await list, reading);
      return { number, ...found };
    } catch (err) {
      throw Object.assign(err, { number }); // so a search by hand can still use what was read
    }
  });
}
