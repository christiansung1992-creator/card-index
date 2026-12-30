// Your own card photos: decode what the phone gives us, shrink it, and show it once its tile is on screen.
import { getPhoto } from './store.js';

const LONG_SIDE = 720; // enough for the card page, about 60-100 KB each in a backup

// Decodes a chosen photo. createImageBitmap is preferred; some Safari versions reject it, so fall
// back to an <img> on an object URL. release() frees whichever was used.
export async function loadPhoto(file) {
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

// Image or canvas -> small JPEG data: URL.
export function smallJpeg(source) {
  const w = source.naturalWidth || source.width;
  const h = source.naturalHeight || source.height;
  const scale = Math.min(1, LONG_SIDE / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  const data = canvas.toDataURL('image/jpeg', 0.8);
  canvas.width = canvas.height = 0;
  if (!data.startsWith('data:image/jpeg;base64,')) throw new Error('Photo could not be converted');
  return data;
}

// The same for a photo file.
export async function shrinkPhoto(file) {
  const { source, release } = await loadPhoto(file);
  try { return smallJpeg(source); } finally { release(); }
}

const waiting = new WeakMap(); // placeholder -> card id
const observer = 'IntersectionObserver' in globalThis ? new IntersectionObserver((hits) => {
  for (const { target, isIntersecting } of hits) {
    if (!isIntersecting && target.isConnected) continue;
    observer.unobserve(target);
    if (isIntersecting) swapIn(target);
  }
}, { rootMargin: '200px' }) : null;

async function swapIn(placeholder) {
  const data = await getPhoto(waiting.get(placeholder)).catch(() => null);
  if (!data) return;
  const img = new Image();
  img.src = data;
  img.alt = placeholder.textContent;
  img.className = 'fit';
  placeholder.replaceWith(img);
}

// The card's name, replaced by your photo of it if there is one.
export function ownPhoto(cardId, name) {
  const node = document.createElement('span');
  node.className = 'noimg';
  node.textContent = name || '?';
  waiting.set(node, cardId);
  if (observer) observer.observe(node); else swapIn(node);
  return node;
}
