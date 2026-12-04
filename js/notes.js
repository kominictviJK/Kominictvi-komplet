// Poznámky pro úpravy aplikace: co tě v praxi zarazilo nebo napadlo (text, diktování, snímky obrazovky)
import { all, put, del, uid } from './db.js';
import { APP_VERSION } from './version.js';
import { html, icon, toast, fmtDate } from './ui.js';

const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
const SCREEN = { dnes: 'Dnes', poptavky: 'Poptávky', kalendar: 'Kalendář', zakaznici: 'Zákazníci', karta: 'Karta zákazníka', zakaznik: 'Úprava zákazníka', navsteva: 'Návštěva / zpráva', mapa: 'Mapa', historie: 'Historie', finance: 'Finance', nabidka: 'Nabídka', nastaveni: 'Nastavení' };
export const screenName = (route) => SCREEN[(route || '').replace(/^#/, '').split(/[-/]/)[0]] || 'Dnes';

async function shrink(file) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
  const sc = Math.min(1, 1400 / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.75);
}

export async function openNoteForm() {
  const route = location.hash || '#dnes';
  const st = { text: '', photos: [] };
  const root = document.getElementById('modal-root');
  const draw = () => {
    root.innerHTML = String(html`<div class="modal-back"><div class="modal" role="dialog" aria-modal="true" aria-label="Poznámka pro úpravy">
      <h2>Poznámka pro úpravy</h2>
      <p class="sub" style="margin-top:-4px">Co tě zarazilo nebo napadlo – obrazovka: <b>${screenName(route)}</b>. Pošleš mi to pak všechno najednou.</p>
      <label class="field"><textarea id="nt-text" rows="5" placeholder="Např. nemohl jsem najít zákazníka, chybí kolonka na…">${st.text}</textarea></label>
      <div class="row-btns" style="margin-top:8px">
        ${SpeechRec ? html`<button type="button" class="btn soft" data-act="dict">${icon('mic')} Diktovat</button>` : ''}
        <label class="btn soft">Přiložit snímek obrazovky<input type="file" accept="image/*" multiple id="nt-img" hidden></label>
      </div>
      ${st.photos.length ? html`<div class="note-thumbs">${st.photos.map((p, i) => html`<span><img src="${p}" alt="Snímek ${i + 1}"><button type="button" data-rm="${i}" aria-label="Odebrat">✕</button></span>`)}</div>` : ''}
      <p class="sub" style="margin:8px 0 0">Snímek obrazovky: tlačítko napájení + zesílení hlasitosti, pak ho tu vybereš z Fotek.</p>
      <div class="actions"><button class="btn" data-cancel>Zrušit</button><button class="btn primary" data-save>Uložit poznámku</button></div>
    </div></div>`);
    const ta = root.querySelector('#nt-text');
    ta.addEventListener('input', () => { st.text = ta.value; });
    root.querySelector('[data-cancel]').addEventListener('click', () => { root.innerHTML = ''; });
    root.querySelector('#nt-img').addEventListener('change', async (e) => { for (const f of e.target.files) st.photos.push(await shrink(f)); draw(); });
    root.querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', () => { st.photos.splice(Number(b.dataset.rm), 1); draw(); }));
    root.querySelector('[data-act="dict"]')?.addEventListener('click', (e) => {
      const b = e.currentTarget;
      if (b._rec) { b._rec.stop(); return; }
      const base = ta.value ? `${ta.value.trim()} ` : '';
      const rec = new SpeechRec(); rec.lang = 'cs-CZ'; rec.continuous = true; rec.interimResults = true; b._rec = rec;
      rec.onresult = (ev) => { ta.value = base + [...ev.results].map((r) => r[0].transcript).join(' '); st.text = ta.value; };
      rec.onend = () => { b._rec = null; b.classList.remove('primary'); };
      rec.onerror = () => toast('Diktování nešlo – použij mikrofon na klávesnici');
      rec.start(); b.classList.add('primary');
    });
    root.querySelector('[data-save]').addEventListener('click', async () => {
      if (!st.text.trim() && !st.photos.length) { toast('Napiš aspoň pár slov'); return; }
      await put('notes', { id: uid('nt_'), text: st.text.trim(), photos: st.photos, route, screen: screenName(route), version: APP_VERSION, createdAt: new Date().toISOString(), done: false });
      root.innerHTML = '';
      toast('Poznámka uložená – najdeš ji v Nastavení → Poznámky pro úpravy');
    });
  };
  draw();
  setTimeout(() => root.querySelector('#nt-text')?.focus(), 50);
}

export async function listNotes() {
  return (await all('notes')).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

// Sdílet nevyřízené poznámky (text + snímky) – na iPadu přes nabídku Sdílet rovnou do aplikace Claude
export async function shareNotes(notes) {
  const open = notes.filter((n) => !n.done);
  if (!open.length) { toast('Žádné nevyřízené poznámky'); return false; }
  const text = [`Poznámky z praxe – Kominictví Komplet ${APP_VERSION} (${open.length})`, '',
    ...open.map((n, i) => `${i + 1}. [${fmtDate(new Date(n.createdAt))}, ${n.screen}] ${n.text || '(jen snímek)'}${n.photos?.length ? ` – snímky: ${n.photos.length}` : ''}`)].join('\n');
  const files = [];
  open.forEach((n, i) => (n.photos || []).forEach((p, j) => {
    const bin = atob(p.split(',')[1]); const u = new Uint8Array(bin.length); for (let k = 0; k < bin.length; k++) u[k] = bin.charCodeAt(k);
    files.push(new File([u], `poznamka-${i + 1}-${j + 1}.jpg`, { type: 'image/jpeg' }));
  }));
  try {
    if (navigator.canShare?.({ text, files }) && files.length) { await navigator.share({ text, files }); return true; }
    if (navigator.share) { await navigator.share({ text }); return true; }
  } catch (e) { if (e.name === 'AbortError') return false; }
  await navigator.clipboard?.writeText(text);
  toast('Text zkopírován – vlož ho do chatu');
  return true;
}
export const markNote = async (n, done) => put('notes', { ...n, done });
export const deleteNote = (id) => del('notes', id);
