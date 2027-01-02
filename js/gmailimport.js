// Fotky a zprávy z Gmailu (nebo ze souboru) rovnou do karty zákazníka – a hned s nimi pracovat:
// načíst údaje o komínu ze zprávy (AI), založit zakázku s fotkami, použít fotky ve zprávě.
import { get, put, uid } from './db.js';
import { callHelper, hasHelper, base64ToBlob } from './google.js';
import { displayName } from './customers.js';
import { hasAi, readOldReport, readInquiry } from './ai.js';
import { shrinkPhoto } from './zakazky.js';
import { html, modal, toast, fmtDate } from './ui.js';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
export const blobToDataUrl = (b) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(b); });
const kb = (n) => (n > 1e6 ? `${(n / 1e6).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(n / 1000))} kB`);

// ---------- Gmail přes pomocníka Google ----------
let oldHelper = false; // starší pomocník bez mailSearch → náhradní hledání (jen 2 přílohy z posledního e-mailu vlákna)
export async function searchMail(query, max = 25) {
  try {
    const r = await callHelper('mailSearch', { query, max });
    oldHelper = false;
    return r;
  } catch (e) {
    if (!/Neznámá akce/.test(e.message)) throw e;
    oldHelper = true;
    const items = await callHelper('scanGmail', { queries: [{ kind: 'karta', query, max: Math.min(max, 10), withAttachments: true }] });
    return items.map((m) => ({ ...m, snippet: (m.text || '').replace(/\s+/g, ' ').slice(0, 220), inline: true, attachments: m.attachments.map((a, idx) => ({ ...a, idx, size: Math.round((a.base64?.length || 0) * 0.75) })) }));
  }
}
export const helperIsOld = () => oldHelper;
async function getMail(item) {
  if (item.inline) return item;
  return callHelper('mailGet', { id: item.id }, { timeout: 120000 });
}

export function defaultQuery(c) {
  if (c.email) return `from:${c.email} OR to:${c.email}`;
  const name = c.lastName || displayName(c).split(' ').slice(-1)[0] || '';
  return name ? `"${name}" has:attachment` : 'has:attachment newer_than:30d';
}

// 1) vybrat e-mail
async function pickMail(c) {
  let list = [];
  return modal({
    title: 'Fotky a zprávy z Gmailu',
    body: `<div class="inline"><input class="input" id="gm-q" value="${esc(defaultQuery(c))}" style="flex:1" autocomplete="off" autocapitalize="off" spellcheck="false"><button type="button" class="btn" id="gm-go">Hledat</button></div>
      <p class="sub" style="margin:6px 0 10px">Hledá v Gmailu KominictviJK. Např. <b>from:novak@seznam.cz</b>, <b>"Novák" has:attachment</b>, <b>revize newer_than:30d</b>.</p>
      <div id="gm-list" class="gm-list"><p class="sub">Hledám…</p></div>`,
    actions: [{ label: 'Zavřít', value: null }, { label: 'Otevřít', kind: 'primary hidden-act', value: (root) => list[Number(root.dataset.pick)] || null }],
    onOpen: (root) => {
      const box = root.querySelector('#gm-list');
      const run = async () => {
        box.innerHTML = '<p class="sub">Hledám…</p>';
        try {
          list = await searchMail(root.querySelector('#gm-q').value.trim());
          box.innerHTML = list.length ? String(html`${oldHelper ? html`<p class="note-box" style="margin:0 0 8px">Pomocník Google je starší verze – ukážu jen poslední e-mail z vlákna a nejvýš 2 přílohy. Aktualizuj ho v Nastavení → Propojení.</p>` : ''}
            ${list.map((m, i) => html`<button type="button" class="gm-item" data-pick="${i}"><b>${m.subject || '(bez předmětu)'}</b><span class="sub">${fmtDate(new Date(m.date))} · ${m.from}</span><span class="sub">${m.snippet || ''}</span>${m.attachments.length ? html`<span class="tag">${m.attachments.length} ${m.attachments.length === 1 ? 'příloha' : m.attachments.length < 5 ? 'přílohy' : 'příloh'}: ${m.attachments.map((a) => a.name).slice(0, 3).join(', ')}</span>` : ''}</button>`)}`)
            : '<p class="sub">Nic nenalezeno. Zkus jiné hledání.</p>';
          box.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', () => { root.dataset.pick = b.dataset.pick; root.querySelector('.hidden-act').click(); }));
        } catch (e) { box.innerHTML = `<p class="note-box bad-box">${esc(e.message)}</p>`; }
      };
      root.querySelector('#gm-go').addEventListener('click', run);
      root.querySelector('#gm-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });
      run();
    },
  });
}

// 2) e-mail: co uložit
async function pickParts(mail) {
  const atts = mail.attachments.filter((a) => a.base64);
  const skipped = mail.attachments.filter((a) => a.skipped);
  const res = await modal({
    title: mail.subject || 'E-mail',
    body: `<p class="sub" style="margin-top:0">${esc(fmtDate(new Date(mail.date)))} · ${esc(mail.from)}</p>
      ${mail.text?.trim() ? `<div class="gm-text">${esc(mail.text.trim().slice(0, 3000))}</div>
        <label class="chip" style="margin:8px 0"><input type="checkbox" id="gm-savetext" checked> uložit i text e-mailu</label>` : ''}
      ${atts.length ? `<div class="gm-atts">${atts.map((a) => `<label class="gm-att"><input type="checkbox" data-att="${a.idx}" checked>${a.type.startsWith('image/') ? `<img src="data:${a.type};base64,${a.base64}" alt="">` : '<span class="gm-pdf">PDF</span>'}<span class="sub">${esc(a.name)} · ${kb(a.size)}</span></label>`).join('')}</div>` : '<p class="sub">Bez fotek a PDF.</p>'}
      ${skipped.length ? `<p class="sub">Příliš velké (nestáhlo se): ${skipped.map((a) => esc(a.name)).join(', ')}</p>` : ''}`,
    actions: [{ label: 'Zrušit', value: null }, { label: 'Uložit do karty', kind: 'primary', value: (root) => ({ text: !!root.querySelector('#gm-savetext')?.checked, idx: [...root.querySelectorAll('[data-att]:checked')].map((x) => Number(x.dataset.att)) }) }],
  });
  if (!res) return null;
  return { text: res.text, atts: atts.filter((a) => res.idx.includes(a.idx)) };
}

// uložení do karty: fotky zmenšené (jako ostatní fotky), PDF celé, text e-mailu jako záznam
export async function saveFiles(customerId, entries) {
  const c = await get('customers', customerId);
  c.files = [...(c.files || []), ...entries];
  await put('customers', { ...c, updatedAt: new Date().toISOString() });
  return c;
}
export async function fileEntry(blob, { name = '', source = 'soubor', subject = '', from = '', date = null } = {}) {
  const base = { id: uid('f_'), name, source, subject, from, date: date || new Date().toISOString(), addedAt: new Date().toISOString(), note: '' };
  if (blob.type === 'application/pdf') return { ...base, type: 'pdf', blob };
  return { ...base, type: 'photo', data: await shrinkPhoto(blob) };
}

export async function importFromGmail(c) {
  if (!hasHelper()) { toast('Nejdřív nastav pomocníka Google (Nastavení → Propojení)'); return null; }
  const item = await pickMail(c);
  if (!item) return null;
  toast('Stahuji e-mail…');
  let mail;
  try { mail = await getMail(item); } catch (e) { toast(e.message); return null; }
  const parts = await pickParts(mail);
  if (!parts) return null;
  const meta = { source: 'gmail', subject: mail.subject, from: mail.from, date: mail.date };
  const entries = [];
  for (const a of parts.atts) {
    try { entries.push(await fileEntry(base64ToBlob(a.base64, a.type), { ...meta, name: a.name })); } catch { toast(`Přílohu ${a.name} se nepodařilo načíst`); }
  }
  if (parts.text && mail.text?.trim()) entries.push({ id: uid('f_'), type: 'text', ...meta, name: mail.subject || 'e-mail', text: mail.text.trim(), addedAt: new Date().toISOString() });
  if (!entries.length) return null;
  const fresh = await saveFiles(c.id, entries);
  return { customer: fresh, entries, mail };
}

// ---------- Hned s tím pracovat ----------
// Co dál po uložení: načíst údaje ze zprávy / založit zakázku s fotkami
export async function afterImport({ customer, entries, mail }, { go, reload }) {
  const docs = entries.filter((e) => e.type !== 'text');
  const photos = entries.filter((e) => e.type === 'photo');
  const v = await modal({
    title: 'Uloženo do karty',
    body: String(html`<p>${photos.length ? `${photos.length} ${photos.length === 1 ? 'fotka' : photos.length < 5 ? 'fotky' : 'fotek'}` : ''}${entries.some((e) => e.type === 'pdf') ? `${photos.length ? ', ' : ''}${entries.filter((e) => e.type === 'pdf').length} PDF` : ''}${entries.some((e) => e.type === 'text') ? `${docs.length ? ' a ' : ''}text e-mailu` : ''}. Co s tím?</p>`),
    actions: [
      ...(hasAi() && docs.length ? [{ label: 'Načíst údaje o komínu ze zprávy', value: 'read' }] : []),
      { label: 'Založit zakázku s fotkami', value: 'job' },
      { label: 'Hotovo', value: null, kind: 'primary' },
    ],
  });
  if (v === 'read') {
    const file = docs.length === 1 ? docs[0] : await pickFile(docs);
    if (file) await readReportIntoCard(customer.id, file);
  } else if (v === 'job') {
    await jobFromEntries(customer, entries, mail?.text || entries.find((e) => e.type === 'text')?.text || '', { go, reload });
    return;
  }
  reload?.();
}

async function pickFile(docs) {
  return modal({ title: 'Která je zpráva?', body: '<p class="sub">Vyber fotku nebo PDF se zprávou o kontrole či revizi.</p>', actions: [...docs.map((d) => ({ label: `${d.type === 'pdf' ? 'PDF' : 'Fotka'} – ${d.name || fmtDate(new Date(d.date))}`, value: d })), { label: 'Zrušit', value: null }] });
}

export async function jobFromEntries(customer, entries, text, { go, reload }) {
  let preset = { customer, kind: 'ostatni', photos: entries.filter((e) => e.type === 'photo').map((e) => e.data) };
  if (hasAi() && text.trim()) {
    try {
      toast('Čtu e-mail…');
      const p = await readInquiry({ text });
      preset = { ...preset, kind: ['kontrola', 'revize', 'frezovani'].includes(p.kind) ? p.kind : 'ostatni', note: p.note || '', original: text };
    } catch (e) { toast(e.message); }
  }
  const { newInquiry } = await import('./views/poptavky.js');
  await newInquiry(reload, go, preset);
}

// Zpráva (PDF nebo fotka) → AI → údaje o komínu do karty (ukáže, co se změní)
const SHOW = [['fuel', 'Palivo'], ['brand', 'Spotřebič'], ['kw', 'Výkon kW'], ['flueMaterial', 'Kouřovod'], ['flueDiameter', 'Kouřovod Ø mm'], ['flueLength', 'Délka kouřovodu m'], ['linerMaterial', 'Vložka'], ['linerDiameter', 'Vložka Ø mm'], ['height', 'Účinná výška m'], ['buildHeight', 'Stavební výška m'], ['revisionNo', 'Číslo revizní zprávy'], ['lastDate', 'Datum kontroly']];
export async function readReportIntoCard(customerId, file) {
  const c = await get('customers', customerId);
  const chimneys = c.objects.flatMap((o) => o.chimneys.map((k) => ({ o, k })));
  toast('Čtu zprávu…');
  let r;
  try { r = await readOldReport(file.type === 'pdf' ? await blobToDataUrl(file.blob) : file.data); } catch (e) { toast(e.message); return false; }
  const rows = SHOW.filter(([key]) => r[key] !== null && r[key] !== undefined && r[key] !== '').map(([key, l]) => [l, key === 'fuel' ? { tuha: 'tuhá paliva', plyn: 'plyn', kapalna: 'kapalná paliva' }[r[key]] || r[key] : String(r[key])]);
  if (!rows.length) { toast('Ve zprávě jsem nenašel údaje o komínu'); return false; }
  const target = await modal({
    title: 'Údaje ze zprávy',
    body: String(html`<ul>${rows.map(([l, v]) => html`<li>${l}: <b>${v}</b></li>`)}</ul><p class="sub">${chimneys.length > 1 ? 'Ke kterému komínu je uložit?' : 'Uloží se ke komínu v kartě a převezmou se do příští zprávy.'}</p>`),
    actions: [{ label: 'Zrušit', value: null }, ...(chimneys.length ? chimneys.map(({ o, k }, i) => ({ label: chimneys.length > 1 ? `${k.label} – ${o.address?.street || ''}` : 'Uložit do karty', value: String(i), kind: chimneys.length > 1 ? '' : 'primary' })) : [{ label: 'Uložit jako nový komín', value: 'new', kind: 'primary' }])],
  });
  if (!target) return false;
  let ck;
  if (target === 'new') { ck = { id: uid('k_'), label: 'Komín 1', fuel: 'tuha', appliances: [{}] }; c.objects[0].chimneys.push(ck); } else ck = chimneys[Number(target)].k;
  applyReport(ck, r);
  let revDone = false;
  if (r.revisionNo && ck.revisionPending) { delete ck.revisionPending; ck.revisionDone = new Date().toISOString().slice(0, 10); revDone = true; }
  if (file.id) { const f = (c.files || []).find((x) => x.id === file.id); if (f) { f.note = `údaje načteny ke komínu ${ck.label}`; f.tag = 'zpráva'; } }
  await put('customers', { ...c, updatedAt: new Date().toISOString() });
  toast(revDone ? `Údaje uloženy – revize ${r.revisionNo} označena jako hotová` : 'Údaje ze zprávy uloženy do karty');
  return true;
}

function applyReport(ck, r) {
  const set = (obj, key, v) => { if (v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)) obj[key] = v; };
  set(ck, 'fuel', r.fuel); if (r.condensing !== undefined && r.condensing !== null) ck.condensing = !!r.condensing; set(ck, 'fuelTypes', r.fuelTypes);
  ck.appliances = ck.appliances?.length ? ck.appliances : [{}];
  const a = ck.appliances[0];
  set(a, 'kind', r.applianceKind); set(a, 'brand', r.brand); if (r.kw) a.kw = String(r.kw).replace('.', ','); set(a, 'floor', r.floor); set(a, 'placement', r.placement);
  a.flue = { material: '', materialOther: '', diameter: '', length: '', elbows: { e90: 0, e45: 0, flex: 0, none: false }, ...(a.flue || {}) };
  set(a.flue, 'material', r.flueMaterial); set(a.flue, 'diameter', r.flueDiameter && String(r.flueDiameter)); set(a.flue, 'length', r.flueLength && String(r.flueLength));
  if (r.elbows90 || r.elbows45) a.flue.elbows = { ...a.flue.elbows, e90: Number(r.elbows90) || 0, e45: Number(r.elbows45) || 0, none: false };
  set(ck, 'body', r.body); set(ck, 'bodyMaterial', r.bodyMaterial);
  ck.liner = { material: '', materialOther: '', diameter: '', ...(ck.liner || {}) };
  set(ck.liner, 'material', r.linerMaterial); set(ck.liner, 'diameter', r.linerDiameter && String(r.linerDiameter));
  if (Number(r.flues) > 0) ck.flues = Number(r.flues); if (Number(r.flueNo) > 0) ck.flueNo = Number(r.flueNo);
  set(ck, 'height', r.height && String(r.height).replace('.', ',')); set(ck, 'buildHeight', r.buildHeight && String(r.buildHeight).replace('.', ',')); set(ck, 'outlet', r.outlet && String(r.outlet).replace('.', ','));
  if (r.revisionNo) ck.revisionNo = String(r.revisionNo);
  set(ck, 'air', r.air);
  if (/^\d{4}-\d{2}-\d{2}$/.test(r.lastDate || '') && (!ck.lastCheck || r.lastDate > ck.lastCheck)) ck.lastCheck = r.lastDate;
}
