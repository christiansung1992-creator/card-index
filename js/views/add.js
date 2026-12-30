// "Add by hand": for a card none of the lists have (promos, new sets). Nothing is saved until the
// confirm sheet that follows is accepted.
import { GAMES } from '../games.js';
import { customCard } from '../naruto.js';
import { shrinkPhoto } from '../photo.js';
import { putCachedCard, putPhoto, deleteCard } from '../store.js';
import { el, field, openSheet, saveNewEntry, showConfirmSheet, toast } from '../app.js';

export function photoButton(label, onPhoto) {
  const input = el('input', {
    type: 'file', accept: 'image/*', 'aria-label': label,
    onchange: async () => {
      const file = input.files?.[0];
      input.value = '';
      if (!file) return;
      let data;
      try { data = await shrinkPhoto(file); } catch { toast("Couldn't open that photo"); return; }
      await onPhoto(data);
    },
  });
  const caption = el('span', { text: label });
  return { node: el('label', { class: 'btn file-btn' }, caption, input), setLabel: (t) => { caption.textContent = t; } };
}

function askDetails(preset) {
  return openSheet('Add by hand', (close) => {
    let photo = null;
    const game = el('select', { 'aria-label': 'Game' }, GAMES.map((g) => el('option', { value: g.id, text: g.label, selected: g.id === preset.game })));
    const box = (value, attrs) => el('input', { type: 'text', autocomplete: 'off', maxlength: '80', value: value || '', ...attrs });
    const name = box(preset.name, { 'aria-label': 'Card name', required: true, autocapitalize: 'words' });
    const number = box(preset.number, { 'aria-label': 'Card number', placeholder: 'Optional', autocapitalize: 'characters' });
    const setName = box('', { 'aria-label': 'Set', placeholder: 'Optional' });
    const preview = el('div', { class: 'thumb ph' });
    const usePhoto = (data) => {
      photo = data;
      preview.replaceChildren(el('img', { class: 'thumb', src: data, alt: 'Your photo' }));
      pick.setLabel('Change photo');
    };
    const pick = photoButton('Add photo', usePhoto);
    if (preset.photo) usePhoto(preset.photo);
    return el('form', {
      class: 'sheet-body',
      onsubmit: (e) => {
        e.preventDefault();
        if (!name.value.trim()) { toast('Give the card a name'); name.focus(); return; }
        close({
          card: customCard({ uuid: crypto.randomUUID(), game: game.value, name: name.value, number: number.value, setName: setName.value }),
          photo,
        });
      },
    }, field('Game', game), field('Name', name), field('Number', number), field('Set', setName),
    el('div', { class: 'sheet-card' }, preview, pick.node),
    el('div', { class: 'row gap' },
      el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => close(null) }),
      el('button', { class: 'btn primary', type: 'submit', text: 'Next' })));
  });
}

export async function addByHand(preset = {}) {
  const made = await askDetails(preset);
  if (!made) return false;
  const { card, photo } = made;
  const entry = await showConfirmSheet(card, photo, preset.quantity);
  if (!entry) return false;
  try {
    await putCachedCard(card);
    if (photo) await putPhoto(card.id, photo);
  } catch {
    await deleteCard(card.id).catch(() => {});
    toast('Could not save on this phone — storage may be full');
    return false;
  }
  if (!(await saveNewEntry(entry))) { await deleteCard(card.id).catch(() => {}); return false; }
  toast(`Added ${card.name} to your binder`);
  return true;
}
