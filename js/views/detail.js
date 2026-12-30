// Detail view: big image, card facts, per-variant prices, and the owned entries with editing.
import { getCard } from '../cards.js';
import { gameOf } from '../games.js';
import { loadList } from '../lists.js';
import { ownPhoto } from '../photo.js';
import { photoButton } from './add.js';
import { getCachedCard, putCachedCard, getPhoto, putPhoto, deleteCard, listEntries, putEntry, deleteEntry, listFolders } from '../store.js';
import {
  el, cardImageUrl, formatMoney, VARIANT_LABELS, CONDITIONS, stepper,
  confirmDialog, field, showConfirmSheet, saveNewEntry, toast, lookupErrorText,
} from '../app.js';
import { findStack, mergeStacks, parseMoney } from '../collection.js';

function backBar() {
  return el('header', { class: 'top' },
    el('button', { class: 'back', type: 'button', text: '‹ Back', onclick: () => (history.length > 1 ? history.back() : (location.hash = '#/binder')) }));
}

function fact(label, value) {
  return value ? el('div', { class: 'fact' }, el('dt', { text: label }), el('dd', { text: String(value) })) : null;
}

const shortDate = (iso) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });

// Naruto prices belong to one version, so only that version is shown with its evidence.
function narutoPriceBlock(card) {
  const info = card.priceInfo;
  const body = [];
  if (info) {
    const one = info.low === info.high;
    const range = one ? formatMoney(info.low, 'USD') : `${formatMoney(info.low, 'USD')} – ${formatMoney(info.high, 'USD')}`;
    const when = info.date ? ` ${shortDate(info.date)}` : '';
    const note = info.sales === 1 ? `Last sold${when} · one sale` : [info.sales && `${info.sales} recent sales`, when && `latest${when}`].filter(Boolean).join(' · ');
    body.push(el('div', { class: 'price-row' }, el('span', { text: info.version }), el('strong', { text: range })),
      el('p', { class: 'muted small', text: `${note ? `${note} · ` : ''}ungraded, from jonin.cards. Other versions can be worth much more or less.` }));
  } else if (card.priceLink) {
    body.push(el('a', { class: 'btn block', href: card.priceLink, target: '_blank', rel: 'noopener noreferrer', text: 'Check price on NarutoDB' }),
      el('p', { class: 'muted small', text: 'Then type it as “My value” on your copy below.' }));
  } else {
    body.push(el('p', { class: 'muted small', text: 'No price available. Type your own as “My value” on your copy below.' }));
  }
  return el('section', {}, el('h2', { text: 'Price' }), body);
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

// Edits run one at a time, and a redraw waits for them, so neither can work from an outdated copy.
let saving = Promise.resolve();

function entryRow(entry, folders, refresh) {
  // Persist an edit; if it now matches another stack, fold this entry into that stack.
  // The patch goes onto the stored entry, not this row's copy, which may be older.
  const applyEdit = async (patch) => {
    const all = await listEntries();
    const stored = all.find((e) => e.entryId === entry.entryId);
    if (!stored) return;
    const next = { ...stored, ...patch };
    const twin = findStack(all.filter((e) => e !== stored), next, { exact: true });
    if (twin) {
      await putEntry(mergeStacks(twin, next));
      await deleteEntry(entry.entryId);
      toast('Combined with an identical stack');
      setTimeout(refresh); // after this edit has finished, since a redraw waits for edits
    } else {
      await putEntry(next);
    }
  };
  const save = (patch) => {
    Object.assign(entry, patch);
    saving = saving.then(() => applyEdit(patch)).catch(() => toast('Could not save — please try again'));
  };
  const qty = stepper(entry.quantity, (q) => save({ quantity: q }));
  const cond = el('select', { 'aria-label': 'Condition', onchange: (e) => save({ condition: e.target.value }) },
    CONDITIONS.map((c) => el('option', { value: c, text: c, selected: c === entry.condition })));
  const folderSel = el('select', { 'aria-label': 'Folder', onchange: (e) => save({ folder: e.target.value || null }) },
    el('option', { value: '', text: 'No folder' }),
    folders.map((f) => el('option', { value: f, text: f, selected: f === entry.folder })));
  const valueText = () => (typeof entry.myValue === 'number' ? String(entry.myValue) : '');
  const value = el('input', {
    type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: 'Not set', value: valueText(), 'aria-label': 'My value in dollars, each',
    onchange: () => {
      const amount = parseMoney(value.value);
      if (amount === undefined) { toast('Type a price like 12.50'); value.value = valueText(); return; }
      save({ myValue: amount ?? undefined });
      value.value = valueText();
    },
  });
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
    field('My value (US$ each)', value),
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
      mine.map((e) => entryRow(e, folders, redraw))) : null,
  ].filter(Boolean));
}

export async function render(root, { id }) {
  let card = await getCachedCard(id);
  let staleNote = null;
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

  async function savePhoto(data) {
    try { await putPhoto(card.id, data); } catch { toast('Could not save the photo — storage may be full'); return; }
    await draw();
  }

  async function forget() {
    if (!(await confirmDialog(`Delete ${card.name} and its photo? This cannot be undone.`, 'Delete'))) return;
    await deleteCard(card.id);
    toast('Deleted');
    location.hash = '#/binder';
  }

  async function draw() {
    await saving;
    const [all, folders] = await Promise.all([listEntries(), listFolders()]);
    const mine = all.filter((e) => e.cardId === card.id);
    const img = cardImageUrl(card.image, 'high');
    const hasPhoto = !img && Boolean(await getPhoto(card.id).catch(() => null));
    const facts = card.facts ? el('dl', { class: 'facts' }, card.facts.map(([label, value]) => fact(label, value))) : el('dl', { class: 'facts' },
      fact('Set', card.setName),
      fact('Number', card.number && (card.setTotal ? `${card.number}/${card.setTotal}` : card.number)),
      fact('Rarity', card.rarity), fact('HP', card.hp),
      fact('Types', card.types?.join(', ')), fact('Artist', card.artist));
    root.replaceChildren(...[
      backBar(),
      el('div', { class: 'detail-img' }, img ? el('img', { class: typeof card.image === 'object' ? 'fit' : '', src: img, alt: card.name, width: '63', height: '88' }) : ownPhoto(card.id, card.name)),
      img ? null : el('div', { class: 'photo-actions' }, photoButton(hasPhoto ? 'Change photo' : 'Add your photo', savePhoto).node),
      el('h1', { class: 'card-title', text: card.name }),
      staleNote ? el('p', { class: 'muted small', text: staleNote }) : null,
      facts, card.facts ? narutoPriceBlock(card) : pricesBlock(card), attacksBlock(card),
      el('section', {},
        el('h2', { text: 'In your binder' }),
        mine.length ? mine.map((e) => entryRow(e, folders, draw)) : el('p', { class: 'muted', text: 'You don’t own this card yet.' }),
        el('button', {
          class: 'btn primary block', type: 'button', text: 'Add a copy',
          onclick: async () => {
            const entry = await showConfirmSheet(card);
            if (!entry) return;
            if (!(await saveNewEntry(entry))) return;
            draw();
          },
        }),
        gameOf(card.id) === 'custom' && !mine.length ? el('button', { class: 'btn danger block', type: 'button', text: 'Delete this hand-added card', onclick: forget }) : null),
    ].filter(Boolean)); // replaceChildren would render a null child as the text "null"
  }
  await draw();

  // Redrawing replaces the fields, so wait until none is being used.
  async function drawWhenIdle() {
    const busy = () => root.contains(document.activeElement) && document.activeElement.matches('input, select');
    while (root.isConnected && busy()) await new Promise((r) => root.addEventListener('focusout', () => setTimeout(r), { once: true }));
    if (root.isConnected) await draw();
  }

  // Refresh from the network in the background so prices stay current; offline keeps the cached copy.
  if (root.isConnected && !justFetched) {
    const SAVED = 'Showing saved data (offline)';
    try {
      const fresh = await getCard(id);
      await putCachedCard(fresh);
      const changed = JSON.stringify(fresh) !== JSON.stringify(card);
      if (gameOf(id) === 'bandai' && loadList.staleSince()) staleNote = SAVED; // the list could not be refreshed
      card = fresh;
      if (changed || staleNote) await drawWhenIdle();
    } catch (err) {
      staleNote = err?.code === 'notfound' ? 'Showing saved data (no longer in the online list)' : SAVED;
      await drawWhenIdle();
    }
  }
}
