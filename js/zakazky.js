// Zakázky na později: přibližný termín (jaro 2027, duben, co nejdřív), domluvená cena a fotodokumentace u poptávky
import { html } from './ui.js';

const MONTHS = ['leden', 'únor', 'březen', 'duben', 'květen', 'červen', 'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'];
export const SEASONS = {
  jaro: { label: 'jaro', from: [3, 1], to: [5, 31], hint: 'březen–květen' },
  leto: { label: 'léto', from: [6, 1], to: [8, 31], hint: 'červen–srpen' },
  podzim: { label: 'podzim', from: [9, 1], to: [11, 30], hint: 'září–listopad' },
  zima: { label: 'zima', from: [12, 1], to: [2, 28], hint: 'prosinec–únor' },
};
export const PERIOD_TYPES = [['asap', 'co nejdřív'], ['jaro', 'jaro'], ['leto', 'léto'], ['podzim', 'podzim'], ['zima', 'zima'], ['month', 'měsíc'], ['date', 'přesné datum']];

const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const lastDay = (y, m) => new Date(y, m, 0).getDate();

// Nejbližší rok, kdy dané období ještě neskončilo
export function defaultYear(type, month, today = new Date()) {
  const y = today.getFullYear();
  if (SEASONS[type]) { const [tm, td] = SEASONS[type].to; const endY = type === 'zima' ? y + 1 : y; return new Date(endY, tm - 1, td) < today ? y + 1 : y; }
  if (type === 'month' && month) return month < today.getMonth() + 1 ? y + 1 : y;
  return y;
}

// { type, year, month, date } → { from, to, label } (ISO data)
export function periodRange(p, today = new Date()) {
  if (!p?.type) return null;
  if (p.type === 'asap') {
    const t = new Date(today); const e = new Date(today); e.setDate(e.getDate() + 30);
    return { from: iso(t.getFullYear(), t.getMonth() + 1, t.getDate()), to: iso(e.getFullYear(), e.getMonth() + 1, e.getDate()), label: 'co nejdřív' };
  }
  if (p.type === 'date' && p.date) { const [y, m, d] = p.date.split('-').map(Number); return { from: p.date, to: p.date, label: `${d}. ${m}. ${y}` }; }
  const y = Number(p.year) || defaultYear(p.type, p.month, today);
  if (SEASONS[p.type]) {
    const s = SEASONS[p.type];
    const toY = p.type === 'zima' ? y + 1 : y;
    return { from: iso(y, ...s.from), to: iso(toY, s.to[0], s.to[0] === 2 ? lastDay(toY, 2) : s.to[1]), label: p.type === 'zima' ? `zima ${y}/${String(y + 1).slice(2)}` : `${s.label} ${y}` };
  }
  if (p.type === 'month' && p.month) return { from: iso(y, p.month, 1), to: iso(y, p.month, lastDay(y, p.month)), label: `${MONTHS[p.month - 1]} ${y}` };
  return null;
}

// Stav zakázky vůči dnešku: 'brzy' (do 30 dní začne nebo už běží), 'po' (období minulo), null
export function periodState(q, today = new Date()) {
  if (q.period?.type === 'asap') return 'brzy';
  const from = q.desiredDate || q.periodFrom, to = q.desiredDate || q.periodTo;
  if (!from) return null;
  const t = iso(today.getFullYear(), today.getMonth() + 1, today.getDate());
  const soon = new Date(today); soon.setDate(soon.getDate() + 30);
  const s = iso(soon.getFullYear(), soon.getMonth() + 1, soon.getDate());
  if (to && to < t) return 'po';
  if (from <= s) return 'brzy';
  return null;
}
export const periodLabel = (q) => q.desiredDate ? (() => { const [y, m, d] = q.desiredDate.split('-').map(Number); return `${d}. ${m}. ${y}`; })() : q.periodLabel || '';

// Fotka zmenšená na rozumnou velikost (cca 0,3 MB)
export async function shrinkPhoto(file, max = 1600) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
  const sc = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.78);
}

// Náhledy fotek (ťuknutím zvětšit)
export const photoStrip = (photos = [], { remove = false, small = false } = {}) => photos.length
  ? html`<div class="note-thumbs ${small ? 'small' : ''}">${photos.map((p, i) => html`<span><img src="${p}" alt="Fotka ${i + 1}" data-photo="${i}">${remove ? html`<button type="button" data-rm-photo="${i}" aria-label="Odebrat">✕</button>` : ''}</span>`)}</div>`
  : '';

// Fotka přes celou obrazovku, šipkami / přejetím další
export function openPhotos(photos, start = 0) {
  let i = start;
  const el = document.createElement('div');
  el.className = 'photo-overlay';
  const draw = () => {
    el.innerHTML = `<button type="button" class="pdf-close" aria-label="Zavřít">✕</button>
      <img src="${photos[i]}" alt="Fotka ${i + 1}">
      ${photos.length > 1 ? `<button type="button" class="ph-nav prev" aria-label="Předchozí">‹</button><button type="button" class="ph-nav next" aria-label="Další">›</button><span class="ph-count">${i + 1} / ${photos.length}</span>` : ''}`;
    el.querySelector('.pdf-close').onclick = () => el.remove();
    el.querySelector('.prev')?.addEventListener('click', () => { i = (i - 1 + photos.length) % photos.length; draw(); });
    el.querySelector('.next')?.addEventListener('click', () => { i = (i + 1) % photos.length; draw(); });
  };
  let x0 = null;
  el.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
  el.addEventListener('touchend', (e) => {
    if (x0 === null || photos.length < 2) return;
    const dx = e.changedTouches[0].clientX - x0; x0 = null;
    if (Math.abs(dx) > 60) { i = (i + (dx < 0 ? 1 : -1) + photos.length) % photos.length; draw(); }
  });
  draw();
  document.body.append(el);
}
export function wirePhotoClicks(root, getPhotos) {
  root.querySelectorAll('[data-photo]').forEach((img) => img.addEventListener('click', () => {
    const photos = getPhotos(img);
    if (photos?.length) openPhotos(photos, Number(img.dataset.photo));
  }));
}
export { MONTHS };
