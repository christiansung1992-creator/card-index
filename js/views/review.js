// Review list: every scanned card. Uncertain ones on top, to be settled by a tap or a search; the rest
// with quantity and version. Only "Add" writes to the binder, and only the identified ones.
import { MAX_RESULTS } from '../tcgdex.js';
import { getCard, searchGame } from '../cards.js';
import { sortRows } from '../review.js';
import { addAll, edit, loadPile, onPile, pick, remove, rows } from '../pile.js';
import { listFolders } from '../store.js';
import {
  el, cardImageUrl, cardLine, cardTile, CONDITIONS, field, folderPicker, lookupErrorText, openSheet, stepper, toast, VARIANT_LABELS,
} from '../app.js';
import { addByHand } from './add.js';
import { HINTS } from './search.js';

const BY_HAND = 'by-hand';

// Search sheet for one row. Resolves with the tapped card, BY_HAND, or null.
function findCard(row) {
  return openSheet('Find the card', (close) => {
    const [nameHint, numberHint] = HINTS[row.game];
    const name = el('input', { type: 'search', autocomplete: 'off', autocapitalize: 'words', enterkeyhint: 'search', placeholder: nameHint, 'aria-label': 'Card name', value: row.guess ?? '' });
    const number = el('input', { type: 'text', autocomplete: 'off', enterkeyhint: 'search', placeholder: numberHint, 'aria-label': 'Card number', value: row.number ?? '' });
    const status = el('p', { class: 'muted status' });
    const results = el('div', { class: 'grid' });
    let seq = 0;
    async function run(e) {
      e?.preventDefault();
      const n = name.value.trim(); const num = number.value.trim();
      if (n.length < 2 && !num) { status.textContent = 'Enter at least 2 letters of a name, or a card number.'; return; }
      const mine = ++seq;
      status.textContent = 'Searching…';
      results.replaceChildren();
      try {
        const wanted = { name: n.length >= 2 ? n : undefined, number: num || undefined };
        let { cards } = await searchGame(row.game, wanted);
        if (!cards.length && wanted.name && num) ({ cards } = await searchGame(row.game, { name: wanted.name })); // the number was misread
        if (mine !== seq) return;
        status.textContent = cards.length ? `${cards.length} found${cards.length > MAX_RESULTS ? `, first ${MAX_RESULTS} shown` : ''} — tap yours` : 'No cards found. Try only the name, or only the number.';
        results.replaceChildren(...cards.slice(0, MAX_RESULTS).map((c) => cardTile({
          image: c.image, photoId: c.id, name: c.name, caption: c.name, sub: cardLine(c), button: () => close(c),
        })));
      } catch (err) {
        if (mine === seq) status.textContent = lookupErrorText(err);
      }
    }
    return el('div', { class: 'sheet-body' },
      row.photo ? el('img', { class: 'find-photo', src: row.photo, alt: 'Your scan' }) : null,
      el('form', { onsubmit: run },
        el('div', { class: 'searchbar' }, name),
        el('div', { class: 'searchbar' }, number, el('button', { class: 'btn primary', type: 'submit', text: 'Search' }))),
      status, results,
      el('button', { class: 'btn', type: 'button', text: 'Can’t find it? Add by hand', onclick: () => close(BY_HAND) }));
  });
}

async function settleBy(row, brief) {
  let card;
  try { card = await getCard(brief.id); } catch (err) { toast(lookupErrorText(err)); return; }
  await pick(row.id, card);
}

async function searchFor(row) {
  const found = await findCard(row);
  if (found === BY_HAND) {
    if (await addByHand({ game: row.game, name: row.guess ?? '', photo: row.photo, quantity: row.quantity })) await remove(row.id);
  } else if (found) {
    await settleBy(row, found);
  }
}

const removeButton = (row) => el('button', { class: 'btn danger small', type: 'button', text: 'Remove', onclick: () => remove(row.id) });

function unsureRow(row) {
  const times = row.quantity > 1 ? ` (×${row.quantity})` : '';
  const title = row.reading ? 'Reading…' : row.matches.length ? `Which card is this?${times}` : `Couldn’t read this one${times}`;
  return el('div', { class: 'entry review-row unsure' },
    el('div', { class: 'pic' }, el('img', { src: row.photo, alt: 'Your scan' })),
    el('div', { class: 'body' },
      el('div', { class: 'review-title', text: title }),
      row.matches.length ? el('div', { class: 'matches' }, row.matches.map((m) => cardTile({
        image: m.image, photoId: m.id, name: m.name, caption: m.name, sub: cardLine(m), button: () => settleBy(row, m),
      }))) : null,
      el('div', { class: 'row gap' },
        el('button', { class: 'btn small', type: 'button', text: 'Search', onclick: () => searchFor(row) }), removeButton(row))));
}

function knownRow(row, save) {
  const { card } = row;
  const qty = stepper(row.quantity, (quantity) => save({ quantity }));
  const variants = card.variants?.length ? card.variants : ['normal'];
  const version = el('select', { 'aria-label': 'Version', onchange: () => save({ variant: version.value }) },
    variants.map((v) => el('option', { value: v, text: VARIANT_LABELS[v] || v, selected: v === row.variant })));
  return el('div', { class: 'entry review-row' },
    el('div', { class: 'pic' }, el('img', { src: cardImageUrl(card.image) || row.photo, alt: card.name, loading: 'lazy' })),
    el('div', { class: 'body' },
      el('div', {}, el('div', { class: 'review-title', text: card.name }), el('div', { class: 'muted small', text: cardLine(card) })),
      el('div', { class: 'review-controls' }, qty.node, version),
      el('div', { class: 'row gap' },
        el('button', { class: 'btn small', type: 'button', text: 'Wrong card?', onclick: () => searchFor(row) }), removeButton(row))));
}

const keyOf = (r) => JSON.stringify([r.card?.id, r.variant, r.quantity, r.reading, r.matches.map((m) => m.id)]);

export async function render(root) {
  await loadPile();
  const folders = await listFolders();
  const note = el('p', { class: 'muted status' });
  const listBox = el('div', {});
  const condition = el('select', { 'aria-label': 'Condition' }, CONDITIONS.map((c) => el('option', { value: c, text: c })));
  const folder = folderPicker(folders, null);
  const add = el('button', { class: 'btn primary block', type: 'button', onclick: () => addNow() });
  const footer = el('section', {}, el('h2', { text: 'Add to binder' }), el('div', { class: 'stack' },
    field('Condition (for all of these)', condition), field('Folder (for all of these)', folder.node)), add);
  const empty = el('div', { class: 'empty' }, el('p', { class: 'big', text: 'Nothing to review' }),
    el('p', { class: 'muted', text: 'Cards you scan in Rapid mode wait here until you add them.' }),
    el('a', { class: 'btn primary link', href: '#/scan', text: 'Scan cards' }));
  const nodes = new Map(); // row id -> { key, node }: a row that did not change keeps its node, so nothing in use is redrawn
  let adding = false;

  function draw() {
    const shown = sortRows(rows());
    for (const id of [...nodes.keys()]) if (!shown.some((r) => r.id === id)) { nodes.get(id).node.remove(); nodes.delete(id); }
    shown.forEach((row, i) => {
      const key = keyOf(row);
      let slot = nodes.get(row.id);
      if (slot?.key !== key) {
        const save = (patch) => {
          const now = rows().find((r) => r.id === row.id);
          if (!now) return;
          nodes.get(row.id).key = keyOf({ ...now, ...patch }); // the control already shows it
          edit(row.id, patch);
        };
        const node = row.card ? knownRow(row, save) : unsureRow(row);
        slot?.node.replaceWith(node);
        slot = { key, node };
        nodes.set(row.id, slot);
      }
      if (listBox.children[i] !== slot.node) listBox.insertBefore(slot.node, listBox.children[i] ?? null);
    });
    const known = shown.filter((r) => r.card);
    const count = known.reduce((n, r) => n + r.quantity, 0);
    const open = shown.length - known.length;
    note.textContent = open ? `${open} need${open === 1 ? 's' : ''} a look. ${open === 1 ? 'It stays' : 'They stay'} here until you pick the card.` : 'Check the versions, then add them all.';
    note.classList.toggle('hidden', !shown.length);
    empty.classList.toggle('hidden', shown.length > 0);
    footer.classList.toggle('hidden', !shown.length);
    add.textContent = count ? `Add ${count} card${count === 1 ? '' : 's'} to binder` : 'No identified cards yet';
    add.disabled = adding || !count;
  }

  async function addNow() {
    if (adding) return;
    adding = true;
    draw();
    try {
      const count = await addAll({ condition: condition.value, folder: await folder.resolve() });
      toast(`Added ${count} card${count === 1 ? '' : 's'} to your binder`);
    } catch {
      toast('Could not save — nothing was added. Storage may be full');
    } finally {
      adding = false;
      draw();
    }
  }

  root.replaceChildren(
    el('header', { class: 'top' }, el('a', { class: 'back link', href: '#/scan', text: '‹ Scan' }), el('h1', { text: 'Review' })),
    note, listBox, empty, footer);
  draw();
  return onPile(({ error }) => {
    if (error === 'storage') toast('Could not save the list on this phone — storage may be full');
    draw();
  });
}
