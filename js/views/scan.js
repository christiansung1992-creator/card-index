// Scan view: live camera (or chosen photos) -> which card is it?
// One card: straight to the confirm sheet, or a picker. Rapid: card after card, each onto the review list.
// A scan never saves to the binder by itself.
import { MAX_RESULTS } from '../tcgdex.js';
import { searchGame } from '../cards.js';
import { GAMES, isGame } from '../games.js';
import { identify } from '../identify.js';
import { loadPhoto } from '../photo.js';
import { capture, loadPile, MAX_WAITING, onPile, rows, waiting } from '../pile.js';
import { startCamera, getWorker, thumbOf } from '../scan.js';
import { createGate } from '../steady.js';
import { el, cardLine, cardTile, addCardFromBrief, lookupErrorText, OFFLINE_MESSAGE, toast } from '../app.js';

const SAMPLE_EVERY = 150; // ms between looks at the frame in Rapid
const gate = createGate(); // kept while other screens are open, so a card left lying there is not counted again
const IDLE = {
  one: 'Fit the card inside the frame, then tap Scan.',
  rapid: 'Tap Start, then put one card after another in the frame. Each is read once it lies still.',
};
const NOTES = {
  kayou: 'Kayou codes are tiny: fill the frame and avoid glare. Lay landscape cards sideways.',
  mythos: 'Lay landscape cards (missions, places) sideways in the frame.',
};
const LOADING_STATUS = 'Downloading text reader (one time)…';

// The last game and mode, remembered on this phone. Private windows may refuse storage; then it is just not remembered.
function recall(key, valid, fallback) {
  try { const v = localStorage.getItem(key); return valid(v) ? v : fallback; } catch { return fallback; }
}
function remember(key, value) {
  try { localStorage.setItem(key, value); } catch { /* not available */ }
}

export function render(root) {
  let game = recall('scan-game', isGame, 'pokemon');
  let mode = recall('scan-mode', (v) => v in IDLE, 'one');
  let running = null; // Rapid's timer while it is on
  let awake = null;   // keeps the screen on meanwhile
  let disposed = false;
  let stopCamera = null;
  let cameraTicket = 0;
  let busy = false;
  let seq = 0;

  const video = el('video', { class: 'scan-video', playsinline: '', muted: '', autoplay: '' });
  const guide = el('div', { class: 'scan-guide', 'aria-hidden': 'true' });
  const stage = el('div', { class: 'scan-stage' }, video, guide);
  const camNote = el('p', { class: 'muted small cam-note hidden' });
  const status = el('p', { class: 'muted status', text: IDLE[mode] });
  const results = el('div', { class: 'grid' });
  const nameBox = el('input', { type: 'search', placeholder: 'Card name', autocomplete: 'off', autocapitalize: 'words', enterkeyhint: 'search', 'aria-label': 'Card name' });
  let lastNumber = null;
  const manual = el('form', { class: 'searchbar hidden', onsubmit: (e) => { e.preventDefault(); lookupTyped(nameBox.value, lastNumber); } },
    nameBox, el('button', { class: 'btn primary', type: 'submit', text: 'Search' }));
  const gameSel = el('select', { 'aria-label': 'Game', onchange: () => { game = gameSel.value; remember('scan-game', game); reset(); } },
    GAMES.map((g) => el('option', { value: g.id, text: g.label, selected: g.id === game })));
  const modeBtns = [['one', 'One card'], ['rapid', 'Rapid']].map(([id, label]) => el('button', {
    class: 'chip', type: 'button', text: label, 'data-mode': id, onclick: () => { mode = id; remember('scan-mode', id); reset(); },
  }));
  const scanBtn = el('button', { class: 'btn primary', type: 'button', onclick: () => (mode === 'rapid' ? toggleRapid() : scanFromCamera()) });
  const nowBtn = el('button', { class: 'btn hidden', type: 'button', text: 'Read now', onclick: () => readNow() });
  const fileInput = el('input', { type: 'file', accept: 'image/*', 'aria-label': 'Choose photo', onchange: () => scanFromPhotos() });
  const fileBtn = el('label', { class: 'btn file-btn' }, 'Choose photo', fileInput);
  const gameNote = el('p', { class: 'muted small' });
  const listLink = el('a', { class: 'btn block hidden', href: '#/review' });

  // Puts the controls in line with the game, the mode and whether Rapid is on.
  function showControls() {
    for (const b of modeBtns) {
      b.classList.toggle('on', b.dataset.mode === mode);
      b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
    }
    scanBtn.textContent = mode === 'one' ? 'Scan' : running ? 'Pause' : 'Start';
    nowBtn.classList.toggle('hidden', !running);
    fileBtn.classList.toggle('hidden', Boolean(running));
    fileInput.multiple = mode === 'rapid';
    gameNote.textContent = NOTES[game] ?? '';
    gameNote.classList.toggle('hidden', !NOTES[game]);
    const n = rows().reduce((sum, r) => sum + r.quantity, 0);
    listLink.textContent = `Review list (${n})`;
    listLink.classList.toggle('hidden', !n);
  }

  function reset() {
    seq++; // a lookup still running for the previous game or mode must not land here
    stopRapid();
    setBusy(false, IDLE[mode]);
    manual.classList.add('hidden');
    results.replaceChildren();
    showControls();
  }

  function setBusy(on, message) {
    busy = on;
    scanBtn.disabled = on || !stopCamera;
    fileInput.disabled = on;
    fileBtn.classList.toggle('disabled', on);
    stage.classList.toggle('reading', on);
    if (message) status.textContent = message;
  }

  async function launchCamera() {
    if (disposed || stopCamera) return;
    const ticket = ++cameraTicket;
    try {
      const stop = await startCamera(video);
      if (disposed || ticket !== cameraTicket) { stop(); return; }
      stopCamera = stop;
      camNote.classList.add('hidden');
      stage.classList.remove('nocam');
      scanBtn.disabled = busy;
    } catch (err) {
      if (disposed || ticket !== cameraTicket) return;
      stage.classList.add('nocam');
      scanBtn.disabled = true;
      camNote.textContent = err?.name === 'NotAllowedError'
        ? 'Camera access was denied. Allow it in Settings, or choose a photo of the card instead.'
        : 'Camera not available here (it needs HTTPS and a camera). Choose a photo of the card instead.';
      camNote.classList.remove('hidden');
    }
  }

  function releaseCamera() {
    stopRapid();
    cameraTicket++; // invalidates any start still in flight
    stopCamera?.();
    stopCamera = null;
    // A start may be mid-flight (stream attached, play() pending): stop whatever the video holds now.
    video.srcObject?.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
    scanBtn.disabled = true;
  }

  const onVisibility = () => { if (document.hidden) releaseCamera(); else launchCamera(); };
  document.addEventListener('visibilitychange', onVisibility);
  scanBtn.disabled = true;
  launchCamera();

  // Start the one-time OCR download now, so the first scan does not wait on it. Failure here changes
  // nothing: the manual box still works and the next scan retries the load.
  status.textContent = LOADING_STATUS;
  const loaded = () => { if (!disposed && status.textContent === LOADING_STATUS) status.textContent = IDLE[mode]; };
  try { getWorker().then(loaded, loaded); } catch { loaded(); }

  // The guide's rectangle expressed in the video frame's own pixels (video is object-fit: cover).
  function guideInVideoPixels() {
    const v = video.getBoundingClientRect();
    const g = guide.getBoundingClientRect();
    const scale = Math.max(v.width / video.videoWidth, v.height / video.videoHeight);
    const offX = (video.videoWidth * scale - v.width) / 2;
    const offY = (video.videoHeight * scale - v.height) / 2;
    return {
      x: (g.left - v.left + offX) / scale, y: (g.top - v.top + offY) / scale,
      w: g.width / scale, h: g.height / scale,
    };
  }

  function showFailure(message, name) {
    results.replaceChildren();
    status.textContent = message;
    nameBox.value = name || '';
    manual.classList.remove('hidden');
  }

  // Shows the lookup's outcome: confirm sheet (1 card), a picker (several) or the manual box (none).
  // find() resolves to { cards, guess }; guess pre-fills the manual box.
  async function lookup(find, fallbackName, message = 'Searching…') {
    const mine = ++seq;
    setBusy(true, message);
    results.replaceChildren();
    try {
      const { cards: all, guess, number } = await find();
      const briefs = all.slice(0, MAX_RESULTS);
      if (disposed || mine !== seq) return;
      if (number !== undefined) lastNumber = number;
      if (!briefs.length) { showFailure("Couldn't read that card — check the name and retry", guess ?? fallbackName); return; }
      manual.classList.add('hidden');
      if (briefs.length === 1) {
        status.textContent = 'Found it';
        setBusy(false);
        await addCardFromBrief(briefs[0]);
        if (!disposed && mine === seq) status.textContent = IDLE[mode];
        return;
      }
      status.textContent = `${briefs.length} possible cards — tap yours`;
      results.replaceChildren(...briefs.map((b) => cardTile({
        image: b.image, name: b.name, caption: b.name, photoId: b.id, sub: cardLine(b),
        button: () => addCardFromBrief(b),
      })));
    } catch (err) {
      if (disposed || mine !== seq) return;
      if (err?.number) lastNumber = err.number;
      showFailure(err?.code || !navigator.onLine ? lookupErrorText(err) : "Couldn't read that card", fallbackName);
    } finally {
      if (!disposed && mine === seq) setBusy(false);
    }
  }

  // Manual box: the typed name, plus the scanned number if one was read.
  function lookupTyped(rawName, number) {
    const name = (rawName || '').trim();
    if (name.length < 2 && !number) { showFailure("Couldn't read that card", name); return; }
    lookup(async () => {
      const query = { name: name.length >= 2 ? name : undefined, number: number || undefined };
      let { cards } = await searchGame(game, query);
      if (!cards.length && query.name && query.number) ({ cards } = await searchGame(game, { name: query.name })); // number misread
      return { cards, guess: name };
    }, name);
  }

  async function scanOne(source, guideRect) {
    if (busy) return;
    manual.classList.add('hidden');
    lastNumber = null;
    await lookup(async () => {
      const found = await identify(game, source, guideRect);
      return found.sure ? { ...found, cards: found.cards.slice(0, 1) } : found;
    }, '', 'Reading card…');
  }

  function scanFromCamera() {
    if (!stopCamera || !video.videoWidth) return;
    scanOne(video, guideInVideoPixels());
  }

  // Whole photo = the card. In Rapid several can be chosen; they all go on the list.
  async function scanFromPhotos() {
    const files = [...(fileInput.files ?? [])];
    fileInput.value = '';
    if (!files.length || busy) return;
    const toList = mode === 'rapid'; const forGame = game;
    let failed = 0;
    if (toList) status.textContent = 'Reading photos…';
    for (const file of files) {
      let photo;
      try {
        photo = await loadPhoto(file);
        if (toList) while (!capture({ game: forGame, source: photo.source })) await new Promise((r) => setTimeout(r, 300));
        else await scanOne(photo.source);
      } catch {
        failed++;
      } finally {
        photo?.release();
      }
    }
    if (!failed) return;
    if (toList) toast(`Couldn't open ${failed} photo${failed === 1 ? '' : 's'}`);
    else if (!disposed) showFailure("Couldn't open that photo", '');
  }

  // ---- Rapid ----
  function take(rect, { left, same }) {
    try {
      capture({ game, source: video, rect, left, same });
    } catch {
      gate.forget();
      status.textContent = 'That picture could not be taken — trying again';
      return;
    }
    navigator.vibrate?.(40);
    stage.classList.remove('captured');
    void stage.offsetWidth; // restarts the flash
    stage.classList.add('captured');
    status.textContent = 'Got it — next card';
  }

  function sample() {
    if (!stopCamera || !video.videoWidth) return;
    const rect = guideInVideoPixels();
    const thumb = thumbOf(video, rect);
    if (waiting() >= MAX_WAITING) {
      gate.watch(thumb);
      status.textContent = 'Catching up — hold the next card for a moment';
      return;
    }
    const ready = gate.push(thumb);
    if (ready) take(rect, { ...ready, same: false });
  }

  function readNow() {
    if (!running || !stopCamera || !video.videoWidth || waiting() >= MAX_WAITING) return;
    const rect = guideInVideoPixels();
    take(rect, gate.force(thumbOf(video, rect)));
  }

  function toggleRapid() {
    if (running) { stopRapid(); status.textContent = 'Paused'; return; }
    if (!stopCamera) return;
    running = setInterval(sample, SAMPLE_EVERY);
    status.textContent = 'Put a card in the frame and let it lie still';
    navigator.wakeLock?.request('screen').then((lock) => { if (running) awake = lock; else lock.release(); }).catch(() => {});
    showControls();
  }

  function stopRapid() {
    if (!running) return;
    clearInterval(running);
    running = null;
    awake?.release().catch(() => {});
    awake = null;
    showControls();
  }

  const SAID = {
    added: (row) => `✓ ${row.card.name} · ${row.card.number}`,
    more: (row) => `✓ ${row.card?.name ?? 'Another like one on the list'} ×${row.quantity}`,
    unsure: () => 'Not sure about that one — it is on the review list',
    skipped: () => 'Same picture again — not counted',
  };
  const stopListening = onPile(({ outcome, row, error }) => {
    if (error === 'storage') toast('Could not save the list on this phone — storage may be full');
    showControls();
    if (mode !== 'rapid') return;
    if (error === 'reader' || error === 'offline') {
      stopRapid();
      status.textContent = `${OFFLINE_MESSAGE}. The cards are on the review list with their photos.`;
    } else if (outcome) {
      status.textContent = SAID[outcome](row) + (waiting() ? ` (${waiting()} still to read)` : '');
    }
  });
  loadPile().then(() => { if (!disposed) showControls(); }, () => toast('The review list could not be opened'));

  root.replaceChildren(
    el('header', { class: 'top' }, el('h1', { text: 'Scan' })),
    el('div', { class: 'row gap modes' }, el('div', { class: 'game-pick' }, gameSel), modeBtns),
    stage, camNote,
    el('div', { class: 'row gap scan-actions' }, scanBtn, nowBtn, fileBtn),
    status, listLink, manual, results, gameNote,
    el('p', { class: 'muted small', text: 'Choose photo: crop the photo to the card’s edges for the best read.' }));
  showControls();

  return () => {
    disposed = true;
    stopListening();
    document.removeEventListener('visibilitychange', onVisibility);
    releaseCamera();
  };
}
