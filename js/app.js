// App shell: hash router, tab bar, shared UI helpers (el, toast, sheets, price formatting)
// and the add-to-binder confirm sheet.
import * as binder from './views/binder.js';
import * as detail from './views/detail.js';
import * as search from './views/search.js';
import * as scan from './views/scan.js';
import * as review from './views/review.js';
import * as settings from './views/settings.js';
import { listFolders, putFolder, listEntries, putEntry, putCachedCard, requestPersistence } from './store.js';
import { getCard } from './cards.js';
import { findStack, mergeStacks } from './collection.js';
import { cardGame } from './games.js';
import { ownPhoto } from './photo.js';
import './install.js'; // loaded early: Android announces the install prompt once, soon after launch

export const VARIANT_LABELS = { normal: 'Normal', holo: 'Holo', reverse: 'Reverse holo', firstEdition: '1st Edition' };
export const CONDITIONS = ['NM', 'LP', 'MP', 'HP', 'DMG'];

// DOM builder. Strings become text nodes (never parsed as HTML), so API/user text is safe.
export function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') node[k] = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === undefined || c === null || c === false) continue;
    node.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return node;
}

// Pokémon images are a base path; Naruto images are { low, high } links.
export const cardImageUrl = (image, size = 'low') => (typeof image === 'string' && image ? `${image}/${size}.webp` : image?.[size] ?? null);

// "N-547 · Set name". Pokémon search results carry no set name, only the id it is part of.
export const cardLine = (c) => (c.facts || c.setName ? [c.number, c.setName].filter(Boolean).join(' · ') : `#${c.number} · ${c.id.split('-')[0]}`);

export function formatMoney(amount, currency, none = '—') {
  if (!(amount > 0)) return none;
  const n = amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency === 'EUR' ? `€${n} EUR` : `$${n}`;
}

let toastTimer;
export function toast(message) {
  const t = document.getElementById('toast');
  t.textContent = message;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

// Bottom sheet. build(close) returns the body element; close(value) resolves the promise.
// Tapping the backdrop or the grab handle resolves with null.
export function openSheet(title, build) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    let done = false;
    const close = (value) => {
      if (done) return;
      done = true;
      backdrop.remove();
      document.body.classList.remove('sheet-open');
      prevFocus?.focus?.();
      resolve(value ?? null);
    };
    const sheet = el('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      el('button', { class: 'sheet-grab', type: 'button', 'aria-label': 'Close', onclick: () => close(null) }),
      el('h2', { text: title }),
      build(close));
    const backdrop = el('div', { class: 'backdrop', onclick: (e) => { if (e.target === backdrop) close(null); } }, sheet);
    document.body.append(backdrop);
    document.body.classList.add('sheet-open');
  });
}

export function confirmDialog(message, confirmLabel = 'Confirm') {
  return openSheet('Are you sure?', (close) => el('div', { class: 'sheet-body' },
    el('p', { class: 'muted', text: message }),
    el('div', { class: 'row gap' },
      el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => close(false) }),
      el('button', { class: 'btn danger', type: 'button', text: confirmLabel, onclick: () => close(true) }))))
    .then((v) => v === true);
}

// Grid tile: fixed 63:88 box so lazy-loading images never shift the layout. A card with no picture
// shows your own photo of it (photoId = card id), else its name.
export function cardTile({ image, photoId, name, href, button, badge, caption, sub }) {
  const url = cardImageUrl(image, 'low');
  const box = el('div', { class: 'card-img' },
    url ? el('img', { class: typeof image === 'object' ? 'fit' : '', src: url, alt: name || 'Card', loading: 'lazy', decoding: 'async', width: '63', height: '88' })
      : ownPhoto(photoId, name),
    badge ? el('span', { class: 'badge', text: badge }) : null);
  const meta = [el('span', { class: 'tile-name', text: caption || '' }), sub ? el('span', { class: 'tile-sub', text: sub }) : null];
  return href ? el('a', { class: 'tile', href }, box, meta) : el('button', { class: 'tile', type: 'button', onclick: button }, box, meta);
}

export function stepper(initial, onChange) {
  let value = initial;
  const out = el('output', { class: 'step-val', text: String(value) });
  const set = (v) => { value = Math.max(1, Math.min(999, v)); out.textContent = String(value); onChange?.(value); };
  const node = el('div', { class: 'stepper' },
    el('button', { type: 'button', 'aria-label': 'Decrease quantity', text: '−', onclick: () => set(value - 1) }),
    out,
    el('button', { type: 'button', 'aria-label': 'Increase quantity', text: '+', onclick: () => set(value + 1) }));
  return { node, get value() { return value; } };
}

const NEW_FOLDER = '__new__';

// Folder <select> with a "New folder…" option. Returns {node, resolve()} where resolve()
// yields the chosen folder name (creating it in the store) or null for no folder.
export function folderPicker(folders, current) {
  const select = el('select', { 'aria-label': 'Folder' },
    el('option', { value: '', text: 'No folder' }),
    folders.map((f) => el('option', { value: f, text: f, selected: f === current })),
    el('option', { value: NEW_FOLDER, text: 'New folder…' }));
  const input = el('input', { type: 'text', placeholder: 'Folder name', maxlength: '40', class: 'hidden', 'aria-label': 'New folder name' });
  select.addEventListener('change', () => {
    input.classList.toggle('hidden', select.value !== NEW_FOLDER);
    if (select.value === NEW_FOLDER) input.focus();
  });
  return {
    node: el('div', { class: 'stack' }, select, input),
    async resolve() {
      if (select.value !== NEW_FOLDER) return select.value || null;
      const name = input.value.trim();
      if (!name) return null;
      await putFolder(name);
      return name;
    },
  };
}

export function field(label, control) {
  return el('label', { class: 'field' }, el('span', { class: 'field-label', text: label }), control);
}

// Saves a freshly created entry: sums into an existing matching stack, else stores it as new.
// Returns true on success; on storage failure shows a toast and returns false.
export async function saveNewEntry(entry) {
  try {
    const stack = findStack(await listEntries(), entry);
    await putEntry(stack ? mergeStacks(stack, entry) : entry);
    return true;
  } catch {
    toast('Could not save — please try again');
    return false;
  }
}

// Add-to-binder sheet. Resolves with a new Entry, or null if dismissed.
export async function showConfirmSheet(card, photo = null, quantity = 1) {
  const versionLabel = cardGame(card.id, card) === 'pokemon' ? 'Variant' : 'Version';
  const folders = await listFolders();
  const variants = card.variants?.length ? card.variants : ['normal'];
  return openSheet('Add to binder', (close) => {
    const qty = stepper(quantity);
    const variant = el('select', { 'aria-label': versionLabel },
      variants.map((v) => el('option', { value: v, text: VARIANT_LABELS[v] || v })));
    const condition = el('select', { 'aria-label': 'Condition' },
      CONDITIONS.map((c) => el('option', { value: c, text: c })));
    const folder = folderPicker(folders, null);
    const add = el('button', {
      class: 'btn primary', type: 'button', text: 'Add to binder',
      onclick: async () => {
        add.disabled = true;
        try {
          close({
            entryId: crypto.randomUUID(), cardId: card.id, variant: variant.value, condition: condition.value,
            quantity: qty.value, folder: await folder.resolve(), addedAt: new Date().toISOString(),
          });
        } catch { add.disabled = false; toast('Could not save folder'); }
      },
    });
    const img = photo || cardImageUrl(card.image);
    return el('div', { class: 'sheet-body' },
      el('div', { class: 'sheet-card' },
        img ? el('img', { class: 'thumb', src: img, alt: '', width: '63', height: '88' }) : el('div', { class: 'thumb ph' }),
        el('div', {}, el('strong', { text: card.name }),
          el('div', { class: 'muted', text: [card.setName, card.number && `#${card.number}`].filter(Boolean).join(' · ') }))),
      field('Quantity', qty.node), field(versionLabel, variant), field('Condition', condition), field('Folder', folder.node),
      el('div', { class: 'row gap' },
        el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => close(null) }), add));
  });
}

// Shared "pick a card" flow for Search and Scan: fetch full card -> cache -> confirm sheet -> save.
export const OFFLINE_MESSAGE = 'No connection — try again when online';
export const lookupErrorText = (err) => (err?.code === 'notfound' ? 'Card not found' : OFFLINE_MESSAGE);

let addingCard = false; // a second tap while the first is still loading must not open a second sheet
export async function addCardFromBrief(brief) {
  if (addingCard) return false;
  addingCard = true;
  try {
    return await addCard(brief);
  } catch {
    toast('Something went wrong — please try again');
    return false;
  } finally {
    addingCard = false;
  }
}

async function addCard(brief) {
  let card;
  try {
    card = await getCard(brief.id);
  } catch (err) {
    toast(lookupErrorText(err));
    return false;
  }
  try {
    await putCachedCard(card);
  } catch {
    toast('Could not save on this phone — storage may be full');
    return false;
  }
  const entry = await showConfirmSheet(card);
  if (!entry) return false;
  if (!(await saveNewEntry(entry))) return false;
  toast(`Added ${card.name} to your binder`);
  return true;
}

// ---- Router ----
const view = document.getElementById('view');

function parseHash() {
  const parts = location.hash.replace(/^#\/?/, '').split('/');
  const name = parts[0] || 'binder';
  const rest = parts.slice(1).join('/');
  let id = rest;
  try { id = decodeURIComponent(rest); } catch { /* keep raw */ }
  return { name, id };
}

const ROUTES = {
  binder: (root) => binder.render(root, {}),
  search: (root) => search.render(root, {}),
  card: (root, { id }) => detail.render(root, { id }),
  scan: (root) => scan.render(root),
  review: (root) => review.render(root),
  settings: (root) => settings.render(root),
};

let routeToken = 0;
let teardown = null; // cleanup returned by the current view's render(), run when the route changes
async function route() {
  const { name, id } = parseHash();
  const handler = ROUTES[name];
  if (!handler) { location.replace('#/binder'); return; }
  const token = ++routeToken;
  teardown?.();
  teardown = null;
  const tab = { card: 'binder', review: 'scan' }[name] ?? name;
  for (const a of document.querySelectorAll('#tabbar a')) {
    a.classList.toggle('active', a.dataset.tab === tab);
    a.toggleAttribute('aria-current', a.dataset.tab === tab);
  }
  // Each route renders into its own fresh container so a slow earlier render cannot clobber a later one.
  const root = el('div', { class: 'screen' });
  view.replaceChildren(root);
  window.scrollTo(0, 0);
  try {
    const cleanup = await handler(root, { id });
    if (typeof cleanup === 'function') {
      if (token === routeToken) teardown = cleanup; else cleanup();
    }
  } catch (err) {
    if (token === routeToken) {
      root.replaceChildren(el('div', { class: 'empty' }, el('p', { text: 'Something went wrong.' }),
        el('p', { class: 'muted', text: String(err?.message || err) })));
    }
  }
}

addEventListener('hashchange', route);
route();
requestPersistence();

if ('serviceWorker' in navigator) {
  addEventListener('load', () => { navigator.serviceWorker.register('./sw.js').catch(() => {}); });
}
