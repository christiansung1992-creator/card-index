// Pure: the review list. Every scanned card is a row; a row is identified once it has a card.
// Functions return what to save and what to delete, and never change their inputs.
import { findStack, mergeStacks } from './collection.js';

const MAX_QUANTITY = 999;

export const newRow = ({ id, game, photo, at }) => (
  { id, game, at, photo, reading: true, card: null, matches: [], guess: null, number: null, variant: null, quantity: 1 });

const identified = (row, card) => ({ ...row, card, variant: card.variants?.[0] ?? 'normal', reading: false, matches: [] });

// Puts a card on a row, or adds the row's copies to one that already holds the same card and version.
function place(rows, row, card) {
  const next = identified(row, card);
  const twin = rows.find((r) => r.id !== row.id && r.card?.id === card.id && r.variant === next.variant);
  if (!twin) return { put: [next], remove: [] };
  return { put: [moreOf(twin, row.quantity)], remove: [row.id] };
}

const moreOf = (row, n) => ({ ...row, quantity: Math.min(MAX_QUANTITY, row.quantity + n) });

// A reading has finished for a row.
// result: { cards, sure, guess, number }. left: the card before was seen to leave the frame.
// same: it is the very picture read before. previous: { rowId, cardId } of the camera picture before, or null.
// alike: { rowId } of an earlier uncertain picture, still on the list, that looks the same, or null.
export function settle(rows, id, result, { left, same, previous, alike = null }) {
  const found = rows.find((r) => r.id === id);
  if (!found || found.card) return { put: [], remove: [], outcome: 'gone' }; // removed or fixed by hand meanwhile
  const skip = { put: [], remove: [id], outcome: 'skipped' };
  const card = result.sure ? result.cards[0] : null;
  if (card && !left && previous?.cardId === card.id) return skip;

  const before = same ? rows.find((r) => r.id === previous?.rowId && !r.card) : null;
  const replaced = before ? [before.id] : [];
  const row = before ? { ...found, quantity: before.quantity } : found;
  if (card) {
    const { put, remove } = place(rows, row, card);
    return { put, remove: [...remove, ...replaced], outcome: remove.length ? 'more' : 'added' };
  }
  const last = rows.find((r) => r.id === previous?.rowId);
  if (!same && !left && last && !last.card && result.cards.length && last.matches[0]?.id === result.cards[0].id) return skip;
  if (!before && alike) {
    const twin = rows.find((r) => r.id === alike.rowId && r.id !== id);
    if (twin && !twin.card && twin.matches[0]?.id === result.cards[0]?.id) {
      return !left && previous?.rowId === twin.id ? skip : { put: [moreOf(twin, 1)], remove: [id], outcome: 'more' };
    }
  }
  const { cards: matches, guess, number } = result;
  return { put: [{ ...row, matches, guess, number, reading: false }], remove: replaced, outcome: 'unsure' };
}

// The card was picked by hand.
export function choose(rows, id, card) {
  const row = rows.find((r) => r.id === id);
  return row ? place(rows, row, card) : { put: [], remove: [] };
}

export const sortRows = (rows) => [...rows].sort((a, b) => Boolean(a.card) - Boolean(b.card) || b.at.localeCompare(a.at));

// "Add all": the binder entries to write (new, or existing stacks with the copies folded in), the cards and
// photos that go with them, and the rows that are done. Rows without a card stay.
export function buildAdds(entries, rows, { condition, folder, now, uuid }) {
  const all = [...entries]; const changed = new Map(); const cards = new Map(); const photos = new Map();
  const done = [];
  for (const row of rows) {
    if (!row.card) continue;
    const entry = { entryId: uuid(), cardId: row.card.id, variant: row.variant, condition, quantity: row.quantity, folder: folder ?? null, addedAt: now };
    const stack = findStack(all, entry);
    const saved = stack ? mergeStacks(stack, entry) : entry;
    if (stack) all[all.indexOf(stack)] = saved; else all.push(saved);
    changed.set(saved.entryId, saved);
    cards.set(row.card.id, row.card);
    if (!row.card.image && row.photo && !photos.has(row.card.id)) photos.set(row.card.id, { id: row.card.id, data: row.photo });
    done.push(row.id);
  }
  return { entries: [...changed.values()], cards: [...cards.values()], photos: [...photos.values()], done };
}
