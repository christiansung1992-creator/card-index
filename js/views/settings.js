// Settings view: JSON backup export/import, price refresh, install hint.
import { listEntries, listFolders, importAll, allCachedCards, allPhotos, getCachedCard, putCachedCard } from '../store.js';
import { getCard } from '../cards.js';
import { gameOf } from '../games.js';
import { loadList } from '../lists.js';
import { install, isInstalled, onInstallable } from '../install.js';
import { validateBackup, mergeBackup } from '../collection.js';
import { el, toast, lookupErrorText } from '../app.js';

const CONCURRENCY = 4;

// Runs fn(id) for every id, CONCURRENCY at a time. Returns [{ id, err }] for the ids that threw.
async function forEachLimited(ids, fn, onProgress) {
  const failed = [];
  let next = 0;
  let done = 0;
  async function worker() {
    while (next < ids.length) {
      const id = ids[next++];
      try { await fn(id); } catch (err) { failed.push({ id, err }); }
      onProgress?.(++done, ids.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, ids.length) }, worker));
  return failed;
}

// Why the failed cards failed, in plain words ("Card not found" if every one was, else the connection message).
const failureReason = (failed) => (failed.every((f) => f.err?.code === 'notfound')
  ? lookupErrorText({ code: 'notfound' }) : lookupErrorText(failed.find((f) => f.err?.code !== 'notfound')?.err)).toLowerCase();

const fetchAndCache = async (id) => { await putCachedCard(await getCard(id)); };

export function render(root) {
  const exportStatus = el('p', { class: 'muted status' });
  const importStatus = el('p', { class: 'muted status' });
  const refreshStatus = el('p', { class: 'muted status' });
  let alive = true;
  const say = (node, text) => { if (alive) node.textContent = text; };

  async function doExport() {
    try {
      const [entries, folders, cards, photos] = await Promise.all([listEntries(), listFolders(), allCachedCards(), allPhotos()]);
      const customCards = [...cards.values()].filter((c) => gameOf(c.id) === 'custom'); // the lists can't bring these back
      const exportedAt = new Date().toISOString();
      const data = { app: 'pokebinder', version: 2, exportedAt, entries, folders, customCards, photos };
      const json = JSON.stringify(data, null, 2);
      const name = `pokebinder-backup-${exportedAt.slice(0, 10)}.json`;
      const count = `${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}`;
      // Prefer the share sheet (reliable in a home-screen app on iOS: Save to Files, AirDrop, Mail...).
      try {
        const file = new File([json], name, { type: 'application/json' });
        if (navigator.share && navigator.canShare?.({ files: [file] })) {
          await navigator.share({ files: [file], title: 'PokéBinder backup' });
          say(exportStatus, `Backup shared (${count})`);
          return;
        }
      } catch (err) {
        if (err?.name === 'AbortError') { say(exportStatus, 'Export cancelled — nothing was saved'); return; }
        // any other share failure: fall back to a plain download
      }
      const a = el('a', { href: URL.createObjectURL(new Blob([json], { type: 'application/json' })), download: name });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      say(exportStatus, `Backup file created (${count}) — check Files/Downloads`);
    } catch {
      say(exportStatus, 'Export failed — please try again');
    }
  }

  async function doImport(file) {
    say(importStatus, 'Reading file…');
    let parsed;
    try { parsed = JSON.parse(await file.text()); } catch { parsed = null; }
    const result = validateBackup(parsed);
    if (!result.ok) {
      say(importStatus, `Import cancelled, nothing changed: ${result.error}`);
      return;
    }
    let merged;
    let added;
    try {
      const existing = await listEntries();
      merged = mergeBackup(existing, result.entries);
      added = merged.length - existing.length;
      const folders = new Set([...result.folders, ...result.entries.map((e) => e.folder).filter(Boolean)]);
      await importAll({ entries: merged, cards: result.customCards, photos: result.photos, folders });
    } catch {
      say(importStatus, 'Import failed — your existing data was not changed');
      return;
    }
    // From here the entries are saved; a failure below must not claim otherwise.
    try {
      say(importStatus, `Imported ${added} new entr${added === 1 ? 'y' : 'ies'} (${result.entries.length - added} already present). Fetching card details…`);
      const ids = [...new Set(merged.map((e) => e.cardId))];
      const uncached = [];
      for (const id of ids) if (!(await getCachedCard(id))) uncached.push(id);
      const failed = await forEachLimited(uncached, fetchAndCache, (d, n) => say(importStatus, `Fetching card details… ${d}/${n}`));
      say(importStatus, `Imported ${added} new entr${added === 1 ? 'y' : 'ies'}.` + (failed.length
        ? ` ${failed.length} card${failed.length === 1 ? '' : 's'} could not be loaded (${failureReason(failed)}); use Refresh prices later.` : ''));
    } catch {
      say(importStatus, `Imported ${added} new entr${added === 1 ? 'y' : 'ies'}, but loading card details failed — use Refresh prices later.`);
    }
  }

  let refreshing = false;
  async function doRefresh(button) {
    if (refreshing) return;
    refreshing = true;
    button.disabled = true;
    try {
      const ids = [...new Set((await listEntries()).map((e) => e.cardId))];
      if (!ids.length) { say(refreshStatus, 'No cards to refresh yet'); return; }
      say(refreshStatus, `Refreshing 0/${ids.length}…`);
      const failed = await forEachLimited(ids, fetchAndCache, (d, n) => say(refreshStatus, `Refreshing ${d}/${n}…`));
      const ok = ids.length - failed.length;
      const since = ids.some((id) => gameOf(id) === 'bandai') ? loadList.staleSince() : null;
      say(refreshStatus, `Refreshed ${ok} of ${ids.length} card${ids.length === 1 ? '' : 's'}.` + (failed.length
        ? ` Skipped ${failed.length} (${failed.slice(0, 5).map((f) => f.id).join(', ')}${failed.length > 5 ? '…' : ''}) — ${failureReason(failed)}.` : '')
        + (since ? ` The Bandai list could not be updated: those prices are from ${new Date(since).toLocaleDateString()}.` : ''));
      if (!failed.length && !since) toast('Prices refreshed');
    } catch {
      say(refreshStatus, 'Refresh failed — please try again');
    } finally {
      refreshing = false;
      button.disabled = false;
    }
  }

  const fileInput = el('input', {
    type: 'file', accept: 'application/json,.json', 'aria-label': 'Import backup file',
    onchange: async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (file) await doImport(file);
    },
  });
  const refreshBtn = el('button', { class: 'btn block', type: 'button', text: 'Refresh prices', onclick: () => doRefresh(refreshBtn) });

  const installBtn = el('button', { class: 'btn primary block hidden', type: 'button', text: 'Install PokéBinder', onclick: () => install().catch(() => {}) });

  root.replaceChildren(
    el('header', { class: 'top' }, el('h1', { text: 'Settings' })),
    el('section', { class: 'panel' },
      el('h2', { text: 'Backup' }),
      el('p', { class: 'muted', text: 'Your collection lives only on this phone. Export a backup file now and then (it includes your photos and typed values); importing merges it with what is here and never deletes anything.' }),
      el('button', { class: 'btn primary block', type: 'button', text: 'Export backup', onclick: doExport }), exportStatus,
      el('label', { class: 'btn block file-btn' }, el('span', { text: 'Import backup' }), fileInput), importStatus),
    el('section', { class: 'panel' },
      el('h2', { text: 'Prices' }),
      el('p', { class: 'muted', text: 'Re-fetch the latest card data and prices for every card you own. Bandai prices update once a day; Kayou and Mythos use the value you type.' }),
      refreshBtn, refreshStatus),
    el('section', { class: 'panel' },
      el('h2', { text: 'Install' }),
      isInstalled() ? el('p', { class: 'muted', text: 'PokéBinder is installed on this phone.' }) : [
        el('p', { class: 'muted', text: 'Install it to open PokéBinder like an app, even offline. Do this before adding cards: on iPhone the installed app keeps its own collection.' }),
        installBtn,
        el('p', { class: 'muted', text: 'iPhone: in Safari tap Share, then Add to Home Screen.' }),
        el('p', { class: 'muted', text: 'Android: in Chrome tap the ⋮ menu, then Install app (or Add to Home screen).' })]));
  const stopWatching = onInstallable((can) => installBtn.classList.toggle('hidden', !can));
  return () => { alive = false; stopWatching(); };
}
