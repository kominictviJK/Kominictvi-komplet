// Hledání odkudkoli (lupa v menu): zákazníci podle čehokoli, zprávy podle čísla / VS, naposledy otevření
import { all } from './db.js';
import { displayName, matches, norm } from './customers.js';
import { html, icon, fmtDate, parseIso, fmtPhone } from './ui.js';

const RECENT_KEY = 'kk-recent';
const KIND = { zprava: 'Zpráva', protokol: 'Protokol', doklad: 'Doklad' };

export function rememberCustomer(id) {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]').filter((x) => x !== id);
    localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...list].slice(0, 5)));
  } catch { /* bez paměti */ }
}
const recentIds = () => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { return []; } };

export async function openSearch() {
  const [customers, docs] = await Promise.all([all('customers'), all('documents')]);
  const byCust = new Map();
  for (const d of docs) { if (!byCust.has(d.customerId)) byCust.set(d.customerId, []); byCust.get(d.customerId).push(d); }
  const cmap = new Map(customers.map((c) => [c.id, c]));
  const root = document.getElementById('modal-root');
  let q = '';
  const row = (c) => {
    const o = c.objects?.[0];
    const drafts = (byCust.get(c.id) || []).filter((d) => d.status === 'draft').length;
    return html`<a class="row" href="#karta-${c.id}" data-close>
      <span class="main"><span class="title">${displayName(c)}${c.archived ? html` <span class="tag">archiv</span>` : ''}${drafts ? html` <span class="tag warn">rozpracovaná zpráva</span>` : ''}</span>
      <span class="meta">${o ? `${o.address.street}${o.part ? ` – ${o.part}` : ''}, ${o.address.city}` : ''}${c.phones?.[0] ? ` · ${fmtPhone(c.phones[0])}` : ''}</span></span></a>`;
  };
  const docRow = (d) => html`<a class="row" href="#navsteva-${d.id}" data-close>
    <span class="main"><span class="title">${KIND[d.kind] || 'Dokument'} ${d.no || '(rozpracovaná)'}${d.storno ? html` <span class="tag">storno</span>` : ''}</span>
    <span class="meta">${displayName(cmap.get(d.customerId) || {})} · ${fmtDate(parseIso(d.date))}</span></span></a>`;
  const draw = () => {
    const nq = norm(q);
    let body;
    if (nq.length < 2) {
      const rec = recentIds().map((id) => cmap.get(id)).filter(Boolean);
      body = rec.length ? html`<div class="sub" style="margin:4px 0">Naposledy otevření</div>${rec.map(row)}` : html`<p class="sub">Napiš jméno, obec, ulici, telefon nebo číslo zprávy.</p>`;
    } else {
      const found = customers.filter((c) => matches(c, q, byCust.get(c.id) || [])).sort((a, b) => !!a.archived - !!b.archived).slice(0, 8);
      const qd = q.replace(/\s/g, '');
      const ds = docs.filter((d) => d.no && (d.no.startsWith(qd) || (d.vs && d.vs.includes(qd)))).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);
      const docsBlock = ds.length ? html`<div class="sub" style="margin:10px 0 4px">Zprávy a doklady</div>${ds.map(docRow)}` : '';
      const isNo = /^\d+\/\d/.test(qd) || /^\d{9}$/.test(qd); // číslo zprávy nebo VS → zprávy nahoru
      body = html`${isNo ? docsBlock : ''}${(isNo ? found.slice(0, 3) : found).map(row)}${isNo ? '' : docsBlock}${!found.length && !ds.length ? html`<p class="sub">Nic nenalezeno.</p>` : ''}`;
    }
    root.querySelector('#gs-res').innerHTML = String(body);
    root.querySelectorAll('[data-close]').forEach((a) => a.addEventListener('click', () => { root.innerHTML = ''; }));
  };
  root.innerHTML = String(html`<div class="modal-back"><div class="modal wide search-modal" role="dialog" aria-modal="true" aria-label="Hledat">
    <h2>Hledat</h2>
    <label class="search">${icon('search')}<input id="gs-q" placeholder="Jméno, obec, ulice, telefon, číslo zprávy…" autocomplete="off" enterkeyhint="search"></label>
    <div id="gs-res" class="gs-res"></div>
  </div></div>`);
  const input = root.querySelector('#gs-q');
  input.addEventListener('input', () => { q = input.value; draw(); });
  draw();
  setTimeout(() => input.focus(), 50);
}
