// Search view: game + name and/or number -> result grid -> add to binder via the confirm sheet.
import { MAX_RESULTS } from '../tcgdex.js';
import { searchGame } from '../cards.js';
import { GAMES } from '../games.js';
import { el, cardLine, cardTile, addCardFromBrief, lookupErrorText as errorText } from '../app.js';
import { addByHand } from './add.js';

export const HINTS = {
  pokemon: ['Card name (e.g. Charizard)', 'Number (e.g. 4)'],
  bandai: ['Card name', 'Number (e.g. 625 or N-625)'],
  kayou: ['Card name', 'Code (e.g. SE-002)'],
  mythos: ['Card name', 'Number (e.g. 104 or 104 A)'],
};
const state = { game: 'pokemon' }; // survives navigating away and back within the session

export function render(root) {
  const game = el('select', { 'aria-label': 'Game', onchange: () => { state.game = game.value; reset(); } },
    GAMES.map((g) => el('option', { value: g.id, text: g.label, selected: g.id === state.game })));
  const name = el('input', { type: 'search', autocomplete: 'off', autocapitalize: 'words', enterkeyhint: 'search', 'aria-label': 'Card name' });
  const number = el('input', { type: 'text', autocomplete: 'off', enterkeyhint: 'search', 'aria-label': 'Card number' });
  const status = el('p', { class: 'muted status' });
  const results = el('div', { class: 'grid' });
  const byHand = el('button', {
    class: 'btn block', type: 'button', text: 'Can’t find it? Add by hand',
    onclick: () => addByHand({ game: state.game, name: name.value.trim(), number: number.value.trim() }),
  });
  let seq = 0;

  function reset() {
    seq++; // a search still running for the previous game must not land here
    [name.placeholder, number.placeholder] = HINTS[state.game];
    number.inputMode = state.game === 'pokemon' ? 'numeric' : 'text';
    status.textContent = 'Search by name, number, or both.';
    results.replaceChildren();
  }

  async function run(e) {
    e.preventDefault();
    const n = name.value.trim();
    const num = number.value.trim();
    if (n.length < 2 && !num) {
      status.textContent = 'Enter at least 2 letters of a name, or a card number.';
      results.replaceChildren();
      return;
    }
    const mine = ++seq;
    status.textContent = state.game === 'bandai' ? 'Searching… (the first search each day loads the card list)' : 'Searching…';
    results.replaceChildren();
    try {
      const { cards: all, error } = await searchGame(state.game, { name: n.length >= 2 ? n : undefined, number: num || undefined });
      const briefs = all.slice(0, MAX_RESULTS); // a number-only search can match thousands of cards
      if (mine !== seq) return;
      const narrow = !num ? 'a number' : n.length < 2 ? 'a name' : 'more of the name';
      status.textContent = briefs.length ? `${briefs.length} result${briefs.length === 1 ? '' : 's'}${all.length > briefs.length ? ` (of ${all.length}, add ${narrow} to narrow)` : ''} — tap a card to add it${error ? '. Only your hand-added cards are shown: no connection' : ''}` : 'No cards found';
      results.replaceChildren(...briefs.map((b) => cardTile({
        image: b.image, photoId: b.id, name: b.name, caption: b.name,
        sub: cardLine(b),
        button: () => addCardFromBrief(b),
      })));
    } catch (err) {
      if (mine !== seq) return;
      status.textContent = errorText(err);
    }
  }

  reset();
  root.replaceChildren(
    el('header', { class: 'top' }, el('h1', { text: 'Search' })),
    el('form', { onsubmit: run },
      el('div', { class: 'searchbar' }, el('div', { class: 'game-pick' }, game), name),
      el('div', { class: 'searchbar' }, number, el('button', { class: 'btn primary', type: 'submit', text: 'Search' }))),
    status, results, byHand);
}
