// Scan view: live camera (or a chosen photo) -> OCR name/number -> lookup -> confirm sheet or picker.
// A scan never saves by itself; every path ends on the confirm sheet or a picker.
import { searchCards, getSetTotals } from '../tcgdex.js';
import { startCamera, captureRegions, readCard, getWorker } from '../scan.js';
import { findCards } from '../match.js';
import { el, cardTile, addCardFromBrief, lookupErrorText, OFFLINE_MESSAGE } from '../app.js';

const IDLE_STATUS = 'Fit the card inside the frame, then tap Scan.';
const LOADING_STATUS = 'Downloading text reader (one time)…';

// Decodes a chosen photo. createImageBitmap is preferred; some Safari versions reject it, so fall
// back to an <img> on an object URL. release() frees whichever was used.
async function loadPhoto(file) {
  try {
    const bitmap = await createImageBitmap(file);
    return { source: bitmap, release: () => bitmap.close?.() };
  } catch { /* fall through to <img> */ }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return { source: img, release: () => URL.revokeObjectURL(url) };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

export function render(root) {
  let disposed = false;
  let stopCamera = null;
  let cameraTicket = 0;
  let busy = false;
  let seq = 0;

  const video = el('video', { class: 'scan-video', playsinline: '', muted: '', autoplay: '' });
  const guide = el('div', { class: 'scan-guide', 'aria-hidden': 'true' });
  const stage = el('div', { class: 'scan-stage' }, video, guide);
  const camNote = el('p', { class: 'muted small cam-note hidden' });
  const status = el('p', { class: 'muted status', text: IDLE_STATUS });
  const results = el('div', { class: 'grid' });
  const nameBox = el('input', { type: 'search', placeholder: 'Card name', autocomplete: 'off', autocapitalize: 'words', enterkeyhint: 'search', 'aria-label': 'Card name' });
  let lastNumber = null;
  const manual = el('form', { class: 'searchbar hidden', onsubmit: (e) => { e.preventDefault(); lookupTyped(nameBox.value, lastNumber); } },
    nameBox, el('button', { class: 'btn primary', type: 'submit', text: 'Search' }));
  const scanBtn = el('button', { class: 'btn primary', type: 'button', text: 'Scan', onclick: () => scanFromCamera() });
  const fileInput = el('input', { type: 'file', accept: 'image/*', 'aria-label': 'Choose photo', onchange: () => scanFromPhoto() });
  const fileBtn = el('label', { class: 'btn file-btn' }, 'Choose photo', fileInput);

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
  const loaded = () => { if (!disposed && status.textContent === LOADING_STATUS) status.textContent = IDLE_STATUS; };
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
  async function lookup(find, fallbackName) {
    const mine = ++seq;
    setBusy(true, 'Searching…');
    results.replaceChildren();
    try {
      const { cards: briefs, guess } = await find();
      if (disposed || mine !== seq) return;
      if (!briefs.length) { showFailure("Couldn't read that card — check the name and retry", guess ?? fallbackName); return; }
      manual.classList.add('hidden');
      if (briefs.length === 1) {
        status.textContent = 'Found it';
        setBusy(false);
        await addCardFromBrief(briefs[0]);
        if (!disposed && mine === seq) status.textContent = IDLE_STATUS;
        return;
      }
      status.textContent = `${briefs.length} possible cards — tap yours`;
      results.replaceChildren(...briefs.map((b) => cardTile({
        image: b.image, name: b.name, caption: b.name, sub: `#${b.number} · ${b.id.split('-')[0]}`,
        button: () => addCardFromBrief(b),
      })));
    } catch (err) {
      if (disposed || mine !== seq) return;
      showFailure(lookupErrorText(err), fallbackName);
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
      let cards = await searchCards(query);
      if (!cards.length && query.name && query.number) cards = await searchCards({ name: query.name }); // number misread
      return { cards, guess: name };
    }, name);
  }

  async function identify(source, guideRect) {
    if (busy) return;
    manual.classList.add('hidden');
    results.replaceChildren();
    setBusy(true, 'Reading card…');
    let reading;
    try {
      reading = await readCard(captureRegions(source, guideRect));
    } catch (err) {
      if (disposed) return;
      setBusy(false);
      // The text reader comes from a CDN: if it could not load, the cause is the connection, not the card.
      showFailure(err?.code === 'reader' || !navigator.onLine ? OFFLINE_MESSAGE : "Couldn't read that card", '');
      return;
    }
    if (disposed) return;
    setBusy(false);
    lastNumber = reading.numbers[0]?.number ?? null;
    await lookup(() => findCards(reading, { searchCards, getSetTotals }), '');
  }

  function scanFromCamera() {
    if (!stopCamera || !video.videoWidth) return;
    identify(video, guideInVideoPixels());
  }

  async function scanFromPhoto() {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file || busy) return;
    setBusy(true, 'Reading card…');
    let photo;
    try {
      photo = await loadPhoto(file);
    } catch {
      setBusy(false);
      showFailure("Couldn't open that photo", '');
      return;
    }
    setBusy(false);
    try {
      await identify(photo.source); // whole image is the card
    } finally {
      photo.release();
    }
  }

  root.replaceChildren(
    el('header', { class: 'top' }, el('h1', { text: 'Scan' })),
    stage, camNote,
    el('div', { class: 'row gap scan-actions' }, scanBtn, fileBtn),
    el('p', { class: 'muted small', text: 'Choose photo: crop the photo to the card’s edges for the best read.' }),
    status, manual, results);

  return () => {
    disposed = true;
    document.removeEventListener('visibilitychange', onVisibility);
    releaseCamera();
  };
}
