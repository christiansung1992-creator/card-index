// Android browsers announce when the app can be installed; keep that prompt until Settings offers it.
let prompt = null;
const listeners = new Set();
const changed = (value) => { prompt = value; for (const fn of listeners) fn(Boolean(prompt)); };

addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); changed(e); });
addEventListener('appinstalled', () => changed(null));

export const isInstalled = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

// Calls fn(canInstall) now and on every change. Returns a function that stops it.
export function onInstallable(fn) {
  listeners.add(fn);
  fn(Boolean(prompt));
  return () => listeners.delete(fn);
}

export async function install() {
  const p = prompt;
  if (!p) return;
  changed(null); // a prompt can only be used once
  await p.prompt();
}
