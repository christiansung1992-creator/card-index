// The live review list and the queue of pictures still to be read. It belongs to no screen, so cards keep
// being read while the user looks at the list, and every change is saved at once: a card is on the list, with
// its photo, from the moment it is captured.
import { getCard } from './cards.js';
import { gameOf } from './games.js';
import { identify } from './identify.js';
import { smallJpeg } from './photo.js';
import { buildAdds, choose, newRow, settle } from './review.js';
import { copyCard, thumbOf } from './scan.js';
import { likeness } from './steady.js';
import { commitReview, listReview, saveReview } from './store.js';

export const MAX_WAITING = 6;  // pictures held in memory at once
const ALIKE = 0.93;            // two pictures of the same card or table
const MAX_PICTURES = 60;       // uncertain pictures remembered this session

let list = [];
let loading = null;
let busy = Promise.resolve();  // changes run one at a time, so none works from an outdated list
const queue = [];
let reading = false;
const seen = [];               // the last camera pictures, newest last: { rowId, cardId } once each is read
const unsaved = { put: new Set(), remove: new Set() }; // row ids the phone could not store yet
const pictures = [];           // uncertain ones: { thumb, rowId, card } (card once it was picked by hand)
const listeners = new Set();

const tell = (event = {}) => { for (const fn of [...listeners]) fn(event); };
export function onPile(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export const rows = () => list;
export const waiting = () => queue.length + (reading ? 1 : 0);

export function loadPile() {
  loading ??= listReview().then((saved) => {
    // Still marked as reading: the app was closed before it got to them. Their photo is what is left.
    list = [...saved.map((r) => ({ ...r, reading: false })), ...list];
  }).catch((err) => { loading = null; throw err; });
  return loading;
}

// Writes what the phone does not have yet, including what an earlier, failed save left behind.
async function store() {
  const put = list.filter((r) => unsaved.put.has(r.id)); const remove = [...unsaved.remove];
  if (!put.length && !remove.length) return;
  await saveReview({ put, remove });
  unsaved.put.clear(); unsaved.remove.clear();
}

// make(list) returns { put, remove }, worked out from the list as it is when its turn comes.
function change(make) {
  const run = busy.then(async () => {
    await loadPile();
    const { put = [], remove = [], ...rest } = make(list);
    if (put.length || remove.length) {
      const fresh = new Map(put.map((r) => [r.id, r]));
      list = list.filter((r) => !remove.includes(r.id)).map((r) => fresh.get(r.id) ?? r);
      for (const r of put) if (!list.includes(r)) list = [...list, r];
      for (const r of put) unsaved.put.add(r.id);
      for (const id of remove) { unsaved.put.delete(id); unsaved.remove.add(id); }
      // Kept on screen even if the phone is full, and said so.
      await store().catch(() => tell({ error: 'storage' }));
    }
    return { put, remove, ...rest };
  });
  busy = run.catch(() => {});
  return run;
}

// Takes a picture of the guide area (or a whole photo) onto the list and queues it for reading.
// Returns false when too many are waiting. left and same come from js/steady.js, and are about the camera
// picture before this one; a chosen photo (no rect) has none.
export function capture({ game, source, rect, left = true, same = false }) {
  if (waiting() >= MAX_WAITING) return false;
  const canvas = copyCard(source, rect);
  const row = newRow({ id: crypto.randomUUID(), game, photo: smallJpeg(canvas), at: new Date().toISOString() });
  const thumb = thumbOf(canvas, { x: 0, y: 0, w: canvas.width, h: canvas.height });
  const here = { rowId: row.id, cardId: null };
  queue.push({ row, canvas, thumb, left, same, here, previous: rect ? seen.at(-1) ?? null : null });
  if (rect) seen.push(here);
  if (seen.length > MAX_WAITING + 2) seen.shift();
  change(() => ({ put: [row] })).then(() => tell(), () => tell({ error: 'storage' }));
  readNext();
  return true;
}

async function readNext() {
  if (reading) return;
  const job = queue.shift();
  if (!job) return;
  reading = true;
  let event;
  try {
    event = await read(job);
  } catch {
    event = { error: 'unknown' };
  }
  job.canvas.width = job.canvas.height = 0;
  reading = false;
  tell(event);
  readNext();
}

async function read({ row, canvas, thumb, left, same, here, previous }) {
  let result; let error;
  try {
    result = await identify(row.game, canvas);
  } catch (err) {
    result = { cards: [], sure: false, guess: null, number: null };
    error = err?.code ?? 'unknown';
  }
  const known = error ? null : pictures.find((p) => (p.card || list.some((r) => r.id === p.rowId)) && likeness(p.thumb, thumb) >= ALIKE);
  if (!result.sure && known?.card) {
    // Named by hand before. Printings can share a picture, so the reading has to agree; with none, it is only offered.
    const agrees = result.cards.some((c) => c.id === known.card.id);
    if (agrees || !result.cards.length) result = { ...result, cards: [known.card], sure: agrees };
  }
  if (result.sure && gameOf(result.cards[0].id) === 'pokemon') {
    // A search result is only an outline; the versions come with the full card.
    try { result.cards = [await getCard(result.cards[0].id)]; } catch { result.sure = false; }
  }
  const done = await change((now) => settle(now, row.id, result, { left, same, previous, alike: known ? { rowId: known.rowId } : null }));
  if (done.outcome === 'gone') return {};
  const kept = done.put[0] ?? null;
  // Skipped means: still the card before.
  if (kept) Object.assign(here, { rowId: kept.id, cardId: kept.card?.id ?? null });
  else Object.assign(here, { rowId: previous?.rowId ?? null, cardId: previous?.cardId ?? null });
  if (done.outcome === 'unsure' && !error) {
    pictures.push({ thumb, rowId: row.id, card: null });
    if (pictures.length > MAX_PICTURES) pictures.shift();
  }
  return { outcome: done.outcome, row: kept, error };
}

export const edit = (id, patch) => change((now) => ({ put: now.filter((r) => r.id === id).map((r) => ({ ...r, ...patch })) })).then(() => tell());
export const remove = (id) => change(() => ({ remove: [id] })).then(() => tell());

// The card was picked by hand. The same picture will be known from now on.
export async function pick(id, card) {
  const { put } = await change((now) => choose(now, id, card));
  for (const p of pictures) if (p.rowId === id) p.card = card;
  for (const s of seen) if (s.rowId === id) Object.assign(s, { rowId: put[0]?.id ?? id, cardId: card.id });
  tell();
}

// Saves every identified row to the binder and takes it off the list. Resolves with how many cards; throws,
// with nothing changed, if it could not be saved.
export function addAll({ condition, folder }) {
  const run = busy.then(async () => {
    await loadPile();
    const ids = list.filter((r) => r.card).map((r) => r.id);
    if (!ids.length) return 0;
    await store();
    // Only rows still in storage count (another tab may have added them already), but as they are here.
    const done = await commitReview(ids, (entries, saved) => buildAdds(entries, saved.map((r) => list.find((x) => x.id === r.id)), {
      condition, folder, now: new Date().toISOString(), uuid: () => crypto.randomUUID(),
    }));
    const copies = list.reduce((n, r) => n + (done.includes(r.id) ? r.quantity : 0), 0);
    list = list.filter((r) => !done.includes(r.id));
    return copies;
  });
  busy = run.catch(() => {});
  return run.then((n) => { tell(); return n; });
}
