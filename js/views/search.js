// Search view: name (+ optional number) -> result grid -> add to binder via the confirm sheet.
import { searchCards, MAX_RESULTS } from '../tcgdex.js';
import { el, cardTile, addCardFromBrief, lookupErrorText as errorText } from '../app.js';

export function render(root) {
  const name = el('input', { type: 'search', placeholder: 'Card name (e.g. Charizard)', autocomplete: 'off', autocapitalize: 'words', enterkeyhint: 'search', 'aria-label': 'Card name' });
  const number = el('input', { type: 'text', placeholder: 'No.', inputmode: 'numeric', autocomplete: 'off', 'aria-label': 'Card number', class: 'num' });
  const status = el('p', { class: 'muted status', text: 'Search by name, number, or both.' });
  const results = el('div', { class: 'grid' });
  let seq = 0;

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
    status.textContent = 'Searching…';
    results.replaceChildren();
    try {
      const all = await searchCards({ name: n.length >= 2 ? n : undefined, number: num || undefined });
      const briefs = all.slice(0, MAX_RESULTS); // a number-only search can match thousands of cards
      if (mine !== seq) return;
      status.textContent = briefs.length ? `${briefs.length} result${briefs.length === 1 ? '' : 's'}${all.length > briefs.length ? ` (of ${all.length}, add a name to narrow)` : ''} — tap a card to add it` : 'No cards found';
      results.replaceChildren(...briefs.map((b) => cardTile({
        image: b.image, name: b.name, caption: b.name, sub: `#${b.number} · ${b.id.split('-')[0]}`,
        button: () => addCardFromBrief(b),
      })));
    } catch (err) {
      if (mine !== seq) return;
      status.textContent = errorText(err);
    }
  }

  root.replaceChildren(
    el('header', { class: 'top' }, el('h1', { text: 'Search' })),
    el('form', { class: 'searchbar', onsubmit: run },
      name, number, el('button', { class: 'btn primary', type: 'submit', text: 'Search' })),
    status, results);
}
