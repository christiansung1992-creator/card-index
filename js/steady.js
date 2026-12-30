// Pure: rapid scan's eye. From small grey pictures of the card frame it decides when a new card is
// holding still, and whether the card before it was seen to leave.

export const THUMB = { w: 24, h: 34 };
const REACH = 2;           // pixels a held card may drift and still line up (about 8% of its width)
const PUSHED = 4;          // pixels a card may be pushed along the table without counting as gone
const STILL_SAMPLES = 3;   // this many alike in a row = holding still
const GONE_SAMPLES = 2;    // this many unlike the last card in a row = it left
const STILL = 0.97;
const SAME = 0.85;
const GONE = 0.6;
const FLAT = 8;            // brightness spread below this = nothing there

// Correlation of the overlap of a and b, with b moved by (dx, dy). 0 when either part is flat.
function correlate(a, b, dx, dy) {
  const { w, h } = THUMB;
  let n = 0; let sa = 0; let sb = 0; let aa = 0; let bb = 0; let ab = 0;
  for (let y = Math.max(0, -dy); y < Math.min(h, h - dy); y++) {
    for (let x = Math.max(0, -dx); x < Math.min(w, w - dx); x++) {
      const p = a[y * w + x]; const q = b[(y + dy) * w + x + dx];
      n++; sa += p; sb += q; aa += p * p; bb += q * q; ab += p * q;
    }
  }
  const va = aa / n - (sa / n) ** 2; const vb = bb / n - (sb / n) ** 2;
  if (va < FLAT ** 2 || vb < FLAT ** 2) return 0;
  return (ab / n - (sa / n) * (sb / n)) / Math.sqrt(va * vb);
}

// How alike two pictures are, allowing a small drift and any change of light: about 1 = the same card.
export function likeness(a, b, reach = REACH) {
  let best = -1;
  for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) best = Math.max(best, correlate(a, b, dx, dy));
  return best;
}

export function isBlank(thumb) {
  let sum = 0; let squares = 0;
  for (const v of thumb) { sum += v; squares += v * v; }
  return squares / thumb.length - (sum / thumb.length) ** 2 < FLAT ** 2;
}

export function createGate() {
  let read = null;     // the picture last captured
  let previous = null;
  let still = 0;
  let unlike = 0;
  let left = true;     // nothing captured yet, so nothing can be counted twice

  function look(thumb) {
    const like = read ? likeness(read, thumb) : 0;
    unlike = like < GONE && !(read && likeness(read, thumb, PUSHED) >= GONE) ? unlike + 1 : 0;
    if (unlike >= GONE_SAMPLES) left = true;
    still = previous && !isBlank(thumb) && likeness(previous, thumb) >= STILL ? still + 1 : 1;
    previous = thumb;
    return like;
  }
  function take(thumb) {
    const result = left;
    read = thumb;
    left = false;
    unlike = 0;
    return result;
  }
  return {
    // One sample. Returns { left } when this picture should be read, else null.
    push(thumb) {
      const like = look(thumb);
      if (still < STILL_SAMPLES || isBlank(thumb)) return null;
      return left || like < SAME ? { left: take(thumb) } : null;
    },
    // One sample while no more pictures can be taken: only notices whether the card leaves.
    watch(thumb) { look(thumb); },
    // "Read now": same = this is the picture that was read last, still in place.
    force(thumb) {
      const same = !left && Boolean(read) && look(thumb) >= SAME;
      return { left: take(thumb), same };
    },
    // The picture just captured could not be kept: whatever lies there is new again.
    forget() { read = null; left = true; unlike = 0; },
  };
}
