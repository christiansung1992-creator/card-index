// Camera + OCR plumbing for the Scan view. Browser-only (needs getUserMedia, canvas, Tesseract).
import { voteNumbers } from './parse.js';
import { THUMB } from './steady.js';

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

// Where text sits on a Pokémon card, as fractions of the card (guide) rectangle.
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
// Per game: boxes to read, the size to read them at, and which cleaned-up copies to make of each box:
// 'grey', 'binary' (black and white), 'white' (only near-white print kept, for white print on artwork).
// Settings measured on official pictures, see docs/scan-test.md. A whitelist makes the reader force symbols
// next to a Naruto number into digits, so only Pokémon has one.
const PLAIN = ['grey', 'binary'];
const REGIONS = {
  pokemon: {
    name: { boxes: NAME_BOXES, height: NAME_CARD_HEIGHT, looks: PLAIN },
    number: { boxes: NUMBER_BOXES, height: NUMBER_CARD_HEIGHT, looks: PLAIN },
    whitelist: NUMBER_WHITELIST,
  },
  bandai: {
    // Middle panel; full-art cards print the name along the top.
    name: { boxes: [{ x: 0.12, y: 0.61, w: 0.66, h: 0.13 }, { x: 0.16, y: 0, w: 0.66, h: 0.1 }], height: NAME_CARD_HEIGHT, looks: PLAIN },
    number: { boxes: [{ x: 0.01, y: 0.955, w: 0.26, h: 0.045 }, { x: 0.035, y: 0.96, w: 0.125, h: 0.035 }], height: 2200, looks: PLAIN },
    whitelist: '',
  },
  kayou: {
    name: { boxes: [], height: NAME_CARD_HEIGHT, looks: PLAIN }, // placed differently on every design, often sideways
    number: { boxes: [0, 0.32, 0.64].map((x) => ({ x, y: 0.925, w: 0.36, h: 0.065 })), height: 2000, looks: ['grey', 'white'], white: 150 },
    whitelist: '',
    // The common cards are landscape, so they lie sideways in the frame, and print a title above the code.
    sideways: {
      name: { boxes: [{ x: 0.01, y: 0.77, w: 0.5, h: 0.155 }], height: 1100, looks: ['grey'] },
      number: { boxes: [{ x: 0.01, y: 0.9, w: 0.3, h: 0.07 }, { x: 0.33, y: 0.87, w: 0.26, h: 0.07 }], height: 1430, looks: ['grey', 'white'], white: 150 },
    },
  },
  mythos: {
    name: { boxes: [{ x: 0.15, y: 0.04, w: 0.7, h: 0.13 }], height: NAME_CARD_HEIGHT, looks: PLAIN },
    number: { boxes: [{ x: 0.1, y: 0.935, w: 0.32, h: 0.05 }, { x: 0.03, y: 0.925, w: 0.42, h: 0.07 }], height: 1700, looks: ['white', 'grey'], white: 205 },
    whitelist: '',
    sideways: { // missions and places
      name: { boxes: [{ x: 0.15, y: 0.75, w: 0.65, h: 0.11 }], height: 1100, looks: ['grey'] },
      number: { boxes: [{ x: 0.03, y: 0.905, w: 0.24, h: 0.07 }], height: 1200, looks: ['white', 'grey'], white: 205 },
    },
  },
};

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

// Crops box (fractions of the guide), upscales so the card would be `height` tall, and returns one canvas per
// look, all dark-on-light: grey and binary are flipped when the crop is mostly dark.
function cropVersions(source, g, box, { height, looks, white }) {
  const sx = g.x + box.x * g.w; const sy = g.y + box.y * g.h;
  const sw = box.w * g.w; const sh = box.h * g.h;
  const scale = Math.min(6, Math.max(1, height / g.h));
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
  const looksLike = {
    grey: (i) => (invertGrey ? 255 - grey[i] : grey[i]),
    binary: (i) => ((grey[i] > thr) !== invertBinary ? 255 : 0),
    white: (i) => 255 - Math.max(0, Math.min(255, (Math.min(d[4 * i], d[4 * i + 1], d[4 * i + 2]) - white + 40) * 255 / 80)),
  };
  const versions = looks.map((look) => render(looksLike[look]));
  canvas.width = canvas.height = 0; // free the scratch bitmap now (iOS caps total canvas memory)
  return versions;
}

// The guide's part of the picture, turned a quarter to the left (-1) or right (1).
function turned(source, g, way) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(g.h); canvas.height = Math.round(g.w);
  const ctx = canvas.getContext('2d');
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(way * Math.PI / 2);
  ctx.drawImage(source, g.x, g.y, g.w, g.h, -g.w / 2, -g.h / 2, g.w, g.h);
  return canvas;
}

// guideRect is {x, y, w, h} in the source's own pixels (video frame or image), or omitted
// to treat the whole source as the card. Returns the pictures to read, for readCard.
export function captureRegions(source, guideRect, game = 'pokemon') {
  const { w, h } = sourceSize(source);
  const g = guideRect || { x: 0, y: 0, w, h };
  const { name, number, whitelist, sideways } = REGIONS[game];
  const crop = (src, rect, part) => part.boxes.flatMap((box) => cropVersions(src, rect, box, part));
  const groups = [{ names: crop(source, g, name), numbers: crop(source, g, number) }];
  for (const way of sideways ? [1, -1] : []) {
    const flat = turned(source, g, way);
    const rect = { x: 0, y: 0, w: flat.width, h: flat.height };
    groups.push({ names: crop(flat, rect, sideways.name), numbers: crop(flat, rect, sideways.number) });
    flat.width = flat.height = 0;
  }
  return { groups, whitelist };
}

const CARD_HEIGHT = 1400; // tallest copy kept while a card waits to be read: more than a phone camera gives

// The guide's part of the picture as its own canvas, so the camera can move on.
export function copyCard(source, guideRect) {
  const { w, h } = sourceSize(source);
  const g = guideRect || { x: 0, y: 0, w, h };
  const scale = Math.min(1, CARD_HEIGHT / g.h);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(g.w * scale); canvas.height = Math.round(g.h * scale);
  canvas.getContext('2d').drawImage(source, g.x, g.y, g.w, g.h, 0, 0, canvas.width, canvas.height);
  return canvas;
}

// Tiny grey picture of the guide area, for js/steady.js.
let tiny = null;
export function thumbOf(source, g) {
  if (!tiny) {
    const canvas = Object.assign(document.createElement('canvas'), { width: THUMB.w, height: THUMB.h });
    tiny = canvas.getContext('2d', { willReadFrequently: true });
    tiny.imageSmoothingQuality = 'high';
  }
  tiny.drawImage(source, g.x, g.y, g.w, g.h, 0, 0, THUMB.w, THUMB.h);
  const { data } = tiny.getImageData(0, 0, THUMB.w, THUMB.h);
  return Uint8Array.from({ length: THUMB.w * THUMB.h }, (_, i) => (data[4 * i] * 299 + data[4 * i + 1] * 587 + data[4 * i + 2] * 114) / 1000);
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
const BLOCK = '6';
const SPARSE = '11';

async function recognizeAll(worker, canvases, psm, whitelist) {
  const texts = [];
  if (canvases.length) await worker.setParameters({ tessedit_pageseg_mode: psm, tessedit_char_whitelist: whitelist });
  for (const canvas of canvases) texts.push((await worker.recognize(canvas)).data.text);
  return texts;
}

let lastRead = Promise.resolve(); // one reader, one card at a time: its settings are shared

// OCRs the regions several ways. Returns { nameTexts, numberTexts, numbers }: every OCR text of the name and
// number areas, and the "4/102" readings voted across all number passes (for js/match.js findCards).
// With judge(reading) (async) it returns the judge's answer instead, asking after each round and
// skipping the rest once that answer is `sure`.
export function readCard(regions, judge) {
  const run = lastRead.then(() => readNow(regions, judge));
  lastRead = run.catch(() => {});
  return run;
}

async function readNow({ groups, whitelist }, judge) {
  const free = () => { for (const c of groups.flatMap((g) => [...g.names, ...g.numbers])) c.width = c.height = 0; };
  let worker;
  try {
    worker = await getWorker();
  } catch (err) {
    free();
    throw Object.assign(new Error('Text reader could not be loaded'), { code: 'reader', cause: err });
  }
  try {
    const nameTexts = []; const numberTexts = [];
    let answer;
    for (const [psm, group] of [BLOCK, SPARSE].flatMap((mode) => groups.map((g) => [mode, g]))) {
      nameTexts.push(...await recognizeAll(worker, group.names, psm, ''));
      numberTexts.push(...await recognizeAll(worker, group.numbers, psm, whitelist));
      if (judge) {
        answer = await judge({ nameTexts, numberTexts, numbers: voteNumbers(numberTexts) });
        if (answer.sure) return answer;
      }
    }
    return judge ? answer : { nameTexts, numberTexts, numbers: voteNumbers(numberTexts) };
  } finally {
    free();
    await worker.setParameters({ tessedit_pageseg_mode: '3', tessedit_char_whitelist: '' }).catch(() => {});
  }
}
