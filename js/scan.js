// Camera + OCR plumbing for the Scan view. Browser-only (needs getUserMedia, canvas, Tesseract).
import { voteNumbers } from './parse.js';

const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.esm.min.js';

// Starts the rear camera in videoEl. Resolves with stop(), which releases the camera.
export async function startCamera(videoEl) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw Object.assign(new Error('Camera not available in this browser'), { code: 'nocamera' });
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    audio: false,
  });
  const stop = () => {
    for (const track of stream.getTracks()) track.stop();
    if (videoEl.srcObject === stream) videoEl.srcObject = null;
  };
  try {
    videoEl.setAttribute('playsinline', '');
    videoEl.muted = true;
    videoEl.srcObject = stream;
    await videoEl.play();
  } catch (err) {
    stop();
    throw err;
  }
  return stop;
}

function sourceSize(source) {
  return { w: source.videoWidth || source.naturalWidth || source.width, h: source.videoHeight || source.naturalHeight || source.height };
}

// Where text sits on a card, as fractions of the card (guide) rectangle. Same for every card.
// Name line, leaving out the HP on the right. Two slightly different crops: Tesseract's read of
// stylised titles swings with the crop edge, so reading both is more robust than tuning one.
const NAME_BOXES = [
  { x: 0.03, y: 0.02, w: 0.72, h: 0.11 },
  { x: 0.02, y: 0.02, w: 0.68, h: 0.11 },
];
const NUMBER_BOXES = [
  { x: 0, y: 0.9, w: 0.4, h: 0.1 },                              // modern cards: bottom-left
  { x: 0.6, y: 0.9, w: 0.4, h: 0.1 },                            // older cards: bottom-right
];
// Upscale so the card would be this many pixels tall: digits ~40-50px tall, name text ~half that.
const NAME_CARD_HEIGHT = 1650;
const NUMBER_CARD_HEIGHT = 3300;
const NUMBER_WHITELIST = '0123456789/ABCDEFGHIJKLMNOPQRSTUVWXYZ';

// Otsu threshold of a greyscale histogram.
function otsu(hist, n) {
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sumB = 0; let wB = 0; let best = -1; let thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = n - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const between = wB * wF * ((sumB / wB) - (sum - sumB) / wF) ** 2;
    if (between > best) { best = between; thr = t; }
  }
  return thr;
}

// Crops box (fractions of the guide), upscales to cardHeight, and returns two versions for OCR:
// greyscale and Otsu-binarised. Both are flipped to dark-on-light when the crop is mostly dark.
function cropVersions(source, g, box, cardHeight) {
  const sx = g.x + box.x * g.w; const sy = g.y + box.y * g.h;
  const sw = box.w * g.w; const sh = box.h * g.h;
  const scale = Math.min(6, Math.max(1, cardHeight / g.h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(sw * scale));
  canvas.height = Math.max(1, Math.round(sh * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  const n = d.length / 4;
  const grey = new Uint8ClampedArray(n);
  const hist = new Array(256).fill(0);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const v = Math.round((d[4 * i] * 299 + d[4 * i + 1] * 587 + d[4 * i + 2] * 114) / 1000);
    grey[i] = v; hist[v]++; total += v;
  }
  const thr = otsu(hist, n);
  let dark = 0;
  for (let i = 0; i < n; i++) if (grey[i] <= thr) dark++;
  const invertBinary = dark > n / 2;          // light text on a dark background
  const invertGrey = total / n < 128;
  const render = (value) => {
    const out = ctx.createImageData(canvas.width, canvas.height);
    for (let i = 0; i < n; i++) {
      const v = value(i);
      out.data[4 * i] = out.data[4 * i + 1] = out.data[4 * i + 2] = v;
      out.data[4 * i + 3] = 255;
    }
    const c = document.createElement('canvas');
    c.width = canvas.width; c.height = canvas.height;
    c.getContext('2d').putImageData(out, 0, 0);
    return c;
  };
  const versions = [
    render((i) => (invertGrey ? 255 - grey[i] : grey[i])),
    render((i) => ((grey[i] > thr) !== invertBinary ? 255 : 0)),
  ];
  canvas.width = canvas.height = 0; // free the scratch bitmap now (iOS caps total canvas memory)
  return versions;
}

// guideRect is {x, y, w, h} in the source's own pixels (video frame or image), or omitted
// to treat the whole source as the card.
export function captureRegions(source, guideRect) {
  const { w, h } = sourceSize(source);
  const g = guideRect || { x: 0, y: 0, w, h };
  return {
    nameCanvases: NAME_BOXES.flatMap((box) => cropVersions(source, g, box, NAME_CARD_HEIGHT)),
    numberCanvases: NUMBER_BOXES.flatMap((box) => cropVersions(source, g, box, NUMBER_CARD_HEIGHT)),
  };
}

let workerPromise = null;
// Loads the OCR engine (about 15 MB the first time). A failure is not cached, so a later call retries.
export function getWorker() {
  if (!workerPromise) {
    workerPromise = import(/* webpackIgnore: true */ TESSERACT_URL)
      .then((mod) => (mod.createWorker || mod.default.createWorker)('eng'))
      .catch((err) => { workerPromise = null; throw err; }); // allow a retry after a failed load
  }
  return workerPromise;
}

// Page segmentation: 6 = one block of text, 11 = sparse text. Each catches lines the other misses.
const SEGMENTATIONS = ['6', '11'];

async function recognizeAll(worker, canvases, whitelist) {
  const texts = [];
  for (const canvas of canvases) {
    for (const psm of SEGMENTATIONS) {
      await worker.setParameters({ tessedit_pageseg_mode: psm, tessedit_char_whitelist: whitelist });
      texts.push((await worker.recognize(canvas)).data.text);
    }
  }
  return texts;
}

// OCRs the regions several ways. Returns { nameTexts, numbers } for js/match.js findCards:
// every OCR text of the name area, and the number readings voted across all number passes.
export async function readCard({ nameCanvases, numberCanvases }) {
  let worker;
  try {
    worker = await getWorker();
  } catch (err) {
    for (const c of [...nameCanvases, ...numberCanvases]) c.width = c.height = 0;
    throw Object.assign(new Error('Text reader could not be loaded'), { code: 'reader', cause: err });
  }
  try {
    const nameTexts = await recognizeAll(worker, nameCanvases, '');
    const numberTexts = await recognizeAll(worker, numberCanvases, NUMBER_WHITELIST);
    return { nameTexts, numbers: voteNumbers(numberTexts) };
  } finally {
    for (const c of [...nameCanvases, ...numberCanvases]) c.width = c.height = 0;
    await worker.setParameters({ tessedit_pageseg_mode: '3', tessedit_char_whitelist: '' }).catch(() => {});
  }
}
