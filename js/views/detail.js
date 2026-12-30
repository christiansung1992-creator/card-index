// Detail view: big image, card facts, per-variant prices, and the owned entries with editing.
import { getCard } from '../tcgdex.js';
import { getCachedCard, putCachedCard, listEntries, putEntry, deleteEntry, listFolders } from '../store.js';
import {
  el, cardImageUrl, formatMoney, VARIANT_LABELS, CONDITIONS, stepper,
  confirmDialog, showConfirmSheet, saveNewEntry, toast, lookupErrorText,
} from '../app.js';
import { findStack } from '../collection.js';

function backBar() {
  return el('header', { class: 'top' },
    el('button', { class: 'back', type: 'button', text: '‹ Back', onclick: () => (history.length > 1 ? history.back() : (location.hash = '#/binder')) }));
}

function fact(label, value) {
  return value ? el('div', { class: 'fact' }, el('dt', { text: label }), el('dd', { text: String(value) })) : null;
}

function pricesBlock(card) {
  const variants = card.variants?.length ? card.variants : Object.keys(card.prices || {});
  const rows = (variants.length ? variants : ['normal']).map((v) =>
    el('div', { class: 'price-row' }, el('span', { text: VARIANT_LABELS[v] || v }),
      el('strong', { text: formatMoney(card.prices?.[v], card.currency) })));
  const date = card.priceUpdated ? new Date(card.priceUpdated) : null;
  const note = date && !Number.isNaN(date.getTime())
    ? `Updated ${date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}${card.currency === 'EUR' ? ' · Cardmarket trend (EUR)' : ' · TCGplayer market'}`
    : 'Price date unavailable';
  return el('section', {}, el('h2', { text: 'Price' }), rows, el('p', { class: 'muted small', text: note }));
}

function attacksBlock(card) {
  if (!card.attacks?.length) return null;
  return el('section', {}, el('h2', { text: 'Attacks' }), card.attacks.map((a) =>
    el('div', { class: 'attack' },
      el('div', { class: 'attack-head' }, el('strong', { text: a.name }), a.damage ? el('span', { text: a.damage }) : null),
      a.text ? el('p', { class: 'muted small', text: a.text }) : null)));
}

function entryRow(entry, folders, others, refresh) {
  // Persist an edit; if it now matches another stack, fold this entry into that stack.
  const save = async (patch) => {
    Object.assign(entry, patch);
    const twin = findStack(others, entry);
    if (twin) {
      await putEntry({ ...twin, quantity: twin.quantity + entry.quantity });
      await deleteEntry(entry.entryId);
      toast('Combined with an identical stack');
      refresh();
    } else {
      await putEntry(entry);
    }
  };
  const qty = stepper(entry.quantity, (q) => save({ quantity: q }));
  const cond = el('select', { 'aria-label': 'Condition', onchange: (e) => save({ condition: e.target.value }) },
    CONDITIONS.map((c) => el('option', { value: c, text: c, selected: c === entry.condition })));
  const folderSel = el('select', { 'aria-label': 'Folder', onchange: (e) => save({ folder: e.target.value || null }) },
    el('option', { value: '', text: 'No folder' }),
    folders.map((f) => el('option', { value: f, text: f, selected: f === entry.folder })));
  const remove = el('button', {
    class: 'btn danger small', type: 'button', text: 'Remove',
    onclick: async () => {
      if (!(await confirmDialog('Remove this copy from your binder?', 'Remove'))) return;
      await deleteEntry(entry.entryId);
      toast('Removed');
      refresh();
    },
  });
  return el('div', { class: 'entry' },
    el('div', { class: 'entry-title', text: VARIANT_LABELS[entry.variant] || entry.variant }),
    el('div', { class: 'entry-grid' }, qty.node, cond, folderSel),
    remove);
}

// Shown when the card itself could not be loaded: the error, plus any copies you own so an
// orphaned entry (card data never cached) can still be removed.
async function renderLoadError(root, id, err) {
  const [all, folders] = await Promise.all([listEntries(), listFolders()]);
  const mine = all.filter((e) => e.cardId === id);
  const redraw = () => renderLoadError(root, id, err);
  root.replaceChildren(...[
    backBar(),
    el('div', { class: 'empty' },
      el('p', { text: lookupErrorText(err) }),
      el('button', { class: 'btn', type: 'button', text: 'Try again', onclick: () => render(root, { id }) })),
    mine.length ? el('section', {}, el('h2', { text: 'In your binder' }),
      mine.map((e) => entryRow(e, folders, mine.filter((o) => o !== e), redraw))) : null,
  ].filter(Boolean));
}

export async function render(root, { id }) {
  let card = await getCachedCard(id);
  let offline = false;
  let justFetched = false;
  if (!card) {
    root.replaceChildren(backBar(), el('p', { class: 'muted status', text: 'Loading…' }));
    try {
      card = await getCard(id);
      await putCachedCard(card);
      justFetched = true;
    } catch (err) {
      await renderLoadError(root, id, err);
      return;
    }
  }

  async function draw() {
    const [all, folders] = await Promise.all([listEntries(), listFolders()]);
    const mine = all.filter((e) => e.cardId === card.id);
    const img = cardImageUrl(card.image, 'high');
    const facts = el('dl', { class: 'facts' },
      fact('Set', card.setName),
      fact('Number', card.number && (card.setTotal ? `${card.number}/${card.setTotal}` : card.number)),
      fact('Rarity', card.rarity), fact('HP', card.hp),
      fact('Types', card.types?.join(', ')), fact('Artist', card.artist));
    root.replaceChildren(...[
      backBar(),
      el('div', { class: 'detail-img' }, img ? el('img', { src: img, alt: card.name, width: '63', height: '88' }) : el('span', { class: 'noimg', text: card.name })),
      el('h1', { class: 'card-title', text: card.name }),
      offline ? el('p', { class: 'muted small', text: 'Showing saved data (offline)' }) : null,
      facts, pricesBlock(card), attacksBlock(card),
      el('section', {},
        el('h2', { text: 'In your binder' }),
        mine.length ? mine.map((e) => entryRow(e, folders, mine.filter((o) => o !== e), draw)) : el('p', { class: 'muted', text: 'You don’t own this card yet.' }),
        el('button', {
          class: 'btn primary block', type: 'button', text: 'Add a copy',
          onclick: async () => {
            const entry = await showConfirmSheet(card);
            if (!entry) return;
            if (!(await saveNewEntry(entry))) return;
            draw();
          },
        })),
    ].filter(Boolean)); // replaceChildren would render a null child as the text "null"
  }
  await draw();

  // Refresh from the network in the background so prices stay current; offline keeps the cached copy.
  if (root.isConnected && !justFetched) {
    try {
      const fresh = await getCard(id);
      await putCachedCard(fresh);
      if (root.isConnected && JSON.stringify(fresh) !== JSON.stringify(card)) { card = fresh; await draw(); }
    } catch { offline = true; if (root.isConnected) await draw(); }
  }
}
