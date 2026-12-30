// Binder view: owned-card grid with total value, sort, filters, game and folder chips, and text search.
import { listEntries, allCachedCards, listFolders } from '../store.js';
import { GAMES } from '../games.js';
import { totalsByCurrency, copyValue, hasMyValue, sortEntries, filterEntries } from '../collection.js';
import { el, cardTile, formatMoney, openSheet } from '../app.js';

const SORTS = [
  ['added', 'Recently added'], ['name', 'Name'], ['value', 'Value'],
  ['set', 'Set'], ['number', 'Number'], ['rarity', 'Rarity'],
];

// Survives navigating away and back within the session.
const state = { sort: 'added', text: '', game: null, setId: '', type: '', rarity: '', folder: null };

const uniq = (xs) => [...new Set(xs.filter(Boolean))].sort((a, b) => a.localeCompare(b));

export async function render(root) {
  const [entries, cards, folders] = await Promise.all([listEntries(), allCachedCards(), listFolders()]);

  const header = el('header', { class: 'top' }, el('h1', { text: 'Binder' }));
  const total = el('div', { class: 'total' });
  const games = el('div', { class: 'chips', role: 'group', 'aria-label': 'Games' });
  const chips = el('div', { class: 'chips', role: 'group', 'aria-label': 'Folders' });
  const grid = el('div', { class: 'grid' });
  const count = el('p', { class: 'muted status' });

  if (!entries.length) {
    root.replaceChildren(header, el('div', { class: 'empty' },
      el('p', { class: 'big', text: 'Your binder is empty' }),
      el('p', { class: 'muted', text: 'Scan a card to add your first one.' }),
      el('a', { class: 'btn primary', href: '#/scan', text: 'Scan a card' }),
      el('a', { class: 'link', href: '#/search', text: 'or search by name' })));
    return;
  }

    if (state.folder && !folders.includes(state.folder)) state.folder = null;

  const search = el('input', {
    type: 'search', placeholder: 'Search your cards', value: state.text, autocomplete: 'off', 'aria-label': 'Search your cards',
    oninput: (e) => { state.text = e.target.value; draw(); },
  });
  const sort = el('select', { 'aria-label': 'Sort', onchange: (e) => { state.sort = e.target.value; draw(); } },
    SORTS.map(([v, label]) => el('option', { value: v, text: `Sort: ${label}`, selected: v === state.sort })));
  const filterBtn = el('button', { class: 'btn', type: 'button', onclick: openFilters });

  const activeFilters = () => [state.setId, state.type, state.rarity].filter(Boolean).length;

  function openFilters() {
    // Filter options come from owned cards of the chosen game only.
    const owned = filterEntries(entries, cards, { game: state.game }).map((e) => cards.get(e.cardId)).filter(Boolean);
    const setOpts = new Map(owned.filter((c) => c.setId).map((c) => [c.setId, c.setName || c.setId]));
    const typeOpts = uniq(owned.flatMap((c) => c.types || []));
    const rarityOpts = uniq(owned.map((c) => c.rarity));
    openSheet('Filter', (close) => {
      const sel = (label, value, options, key) => el('label', { class: 'field' },
        el('span', { class: 'field-label', text: label }),
        el('select', { 'aria-label': label, onchange: (e) => { state[key] = e.target.value; draw(); } },
          el('option', { value: '', text: 'Any' }),
          options.map(([v, t]) => el('option', { value: v, text: t, selected: v === value }))));
      return el('div', { class: 'sheet-body' },
        sel('Set', state.setId, [...setOpts].sort((a, b) => a[1].localeCompare(b[1])), 'setId'),
        sel('Type', state.type, typeOpts.map((t) => [t, t]), 'type'),
        sel('Rarity', state.rarity, rarityOpts.map((r) => [r, r]), 'rarity'),
        el('div', { class: 'row gap' },
          el('button', { class: 'btn', type: 'button', text: 'Clear', onclick: () => { state.setId = state.type = state.rarity = ''; draw(); close(null); } }),
          el('button', { class: 'btn primary', type: 'button', text: 'Done', onclick: () => close(null) })));
    });
  }

  function drawChips() {
    const chip = (label, on, pick) => el('button', {
      class: `chip${on ? ' on' : ''}`, type: 'button', text: label, 'aria-pressed': String(on),
      onclick: () => { pick(); draw(); },
    });
    // Sets, types and rarities belong to one game, so switching game drops those filters.
    const gameChip = (label, id) => chip(label, state.game === id, () => {
      if (state.game !== id) Object.assign(state, { game: id, setId: '', type: '', rarity: '' });
    });
    games.replaceChildren(gameChip('All', null), ...GAMES.map((g) => gameChip(g.label, g.id)));
    const folderChip = (label, value) => chip(label, state.folder === value, () => { state.folder = value; });
    chips.replaceChildren(folderChip('All folders', null), ...folders.map((f) => folderChip(f, f)));
    chips.classList.toggle('hidden', !folders.length);
  }

  function draw() {
    const shown = sortEntries(filterEntries(entries, cards, state), cards, state.sort);
    const sums = totalsByCurrency(shown, cards);
    const usd = formatMoney(sums.USD, 'USD', '$0.00');
    total.replaceChildren(
      el('span', { class: 'total-amt', text: sums.EUR > 0 ? `${usd} + ${formatMoney(sums.EUR, 'EUR')}` : usd }),
      el('span', { class: 'muted', text: `${shown.reduce((n, e) => n + e.quantity, 0)} cards` }));
    filterBtn.textContent = activeFilters() ? `Filter (${activeFilters()})` : 'Filter';
    count.textContent = shown.length ? '' : 'No cards match your filters';
    drawChips();
    grid.replaceChildren(...shown.map((e) => {
      const c = cards.get(e.cardId);
      return cardTile({
        image: c?.image, photoId: e.cardId, name: c?.name, href: `#/card/${encodeURIComponent(e.cardId)}`,
        badge: `×${e.quantity}`, caption: c?.name || 'Unknown card',
        sub: hasMyValue(e) ? formatMoney(e.myValue, 'USD', '$0.00') : formatMoney(copyValue(e, c), c?.currency),
      });
    }));
  }

  root.replaceChildren(header, total, el('div', { class: 'toolbar' }, search),
    el('div', { class: 'toolbar' }, sort, filterBtn), games, chips, count, grid);
  draw();
}
