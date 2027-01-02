// Návštěva: šablona → formulář zprávy → platba → podpis → hotovo (odeslání)
import { get, put } from '../db.js';
import { openPdfViewer } from '../pdfview.js';
import { settings } from '../settings.js';
import { displayName } from '../customers.js';
import { FUEL_LABEL } from '../lhuty.js';
import {
  FUELS, APPLIANCE_KINDS, PLACEMENTS, FLOORS, BODY_TYPES, LINERS, FLUES, DEFECTS, RECOMMENDATIONS, CONCLUSIONS, elbowsText, label,
  OBJECT_TYPES, ROOFS as OBJ_ROOFS, BODY_MATERIALS, FOUNDED, OTHER_FLUES, PATH_TYPES, LAYERS, AIR_SUPPLY, CLEAN_FROM, ACCESS, ASH_DOOR, NOTE_CHIPS,
  FUEL_TYPES, TERMINATION, DAMPERS, PRESSURE, MOISTURE, OPERATION,
  HOUSE_PARTS,
} from '../catalog.js';
import { saveSettings } from '../settings.js';
import { chimneyBullets, accessBullets, objectLine } from '../reporttext.js';
import {
  KINDS, createDraft, saveDraft, openDraftForAppointment, lastFinalDocument, chimneyFrom, suggestConclusion, missing, finalize, reserveNumber,
  DETAIL_DEFAULTS, siteFrom, warnings, REVISION_NOTE, setRevize,
} from '../visit.js';
import { buildVisitPdf } from '../pdf.js';
import { spdString, qrSvg, paymentTotal, METHODS, METHOD_LABEL } from '../payment.js';
import { signSheet } from '../signature.js';
import { openDrafts, draftsPanel, wireDrafts, reopenDoc } from '../docactions.js';
import { eetSettings, docEetState, retryRecord, STATE_LABEL } from '../trzby.js';
import { shareDocument, sendToTechnician } from '../share.js';
import { html, raw, icon, toast, modal, fmtMoney, fmtDate, parseIso } from '../ui.js';
import { uid } from '../db.js';
import { hasAi, readLabel, tagPhoto, PHOTO_TAGS, readOldReport } from '../ai.js';
import { allPresets, applyPreset, savePreset } from '../presets.js';
import { hasHelper } from '../google.js';
import { photoData } from './finance.js';
import { all } from '../db.js';
import { offerTotals, customerUnitPrice } from '../finance.js';
import { KIND_LABEL } from '../planning.js';
import { PURPOSES, P_FLUES, P_LINERS, CLEANING, ROOFS, CONTRACTORS, hasRevize, effectiveProtocol, photoChecklist, protocolDefects, flueText } from '../protocol.js';

const STEPS = [['formular', 'Zpráva'], ['platba', 'Platba'], ['podpis', 'Podpis'], ['hotovo', 'Odeslání']];

export async function render(el, { args, go }) {
  // #navsteva-zacit-<appointmentId> | #navsteva-zakaznik-<customerId>[-<objectId>] | #navsteva-<draftId>
  if (args[0] === 'zacit' || args[0] === 'zakaznik') return chooseTemplate(el, args, go);
  const d = await get('documents', args[0]);
  if (!d) { el.innerHTML = String(html`<div class="card empty">Návštěva nenalezena. <a href="#dnes">Zpět na Dnes</a></div>`); return; }
  const customer = await get('customers', d.customerId);
  if (d.status === 'final') d.step = 'hotovo';
  // ukázková / obnovená data: PDF se vytvoří až při prvním otevření
  if (d.status === 'final' && !d.pdf) {
    el.innerHTML = '<div class="card empty">Připravuji PDF…</div>';
    try { d.pdf = await buildVisitPdf(d, customer, settings()); await put('documents', d); } catch (e) { console.error(e); }
  }
  if (!d.step) d.step = d.kind === 'doklad' ? 'platba' : 'formular';
  if (d.status !== 'final' && d.kind === 'zprava') {
    // starší koncepty: doplnit nová pole podrobného popisu
    d.site ||= siteFrom(customer.objects.find((o) => o.id === d.objectId) || customer.objects[0]);
    for (const k of d.chimneys) {
      for (const [key, v] of Object.entries(DETAIL_DEFAULTS)) if (k[key] === undefined) k[key] = structuredClone(v);
      for (const a of k.appliances) a.flue = { separate: 'samostatný', opening: '', reduction: '', ...a.flue };
    }
  }
  const ctx = { el, d, customer, go };
  draw(ctx);
}

// ---------- Výběr šablony ----------
async function chooseTemplate(el, args, go) {
  let appointment = null, customerId, objectId;
  if (args[0] === 'zacit') {
    appointment = await get('appointments', args[1]);
    if (!appointment) { el.innerHTML = String(html`<div class="card empty">Návštěva nenalezena.</div>`); return; }
    const existing = await openDraftForAppointment(appointment.id);
    if (existing) { go(`navsteva/${existing.id}`); return; }
    customerId = appointment.customerId; objectId = appointment.objectId;
  } else { customerId = args[1]; objectId = args[2]; }
  const c = await get('customers', customerId);
  const obj = c.objects.find((o) => o.id === objectId) || c.objects[0];
  const last = await lastFinalDocument(c.id, obj.id);
  const drafts = await openDrafts(c.id);
  const dNames = new Map([[c.id, displayName(c)]]);
  const job = await jobForVisit(c, appointment);
  const apQ = appointment?.inquiryId ? await get('inquiries', appointment.inquiryId) : null;
  const revJob = apQ?.kind === 'revize' ? apQ : null;
  const tile = (kind, title, sub, extra = '') => html`
    <button class="template ${extra}" data-kind="${kind}">
      <b>${title}</b><span>${sub}</span>
    </button>`;
  el.innerHTML = String(html`
    <div class="page-head">
      <a class="btn small" href="${appointment ? '#dnes' : `#karta-${c.id}`}">‹ Zpět</a>
      <h1>${displayName(c)}</h1>
      <span class="sub">${obj.address.street}${obj.part ? ` – ${obj.part}` : ''}, ${obj.address.city}</span>
    </div>
    ${draftsPanel(drafts, dNames, { title: 'Pozor – už tu máš rozpracovanou zprávu', note: 'pokračuj v ní, ať nevznikne druhá' })}
    <h2 style="margin-bottom:12px">${drafts.length ? 'Nebo založit novou:' : 'Co budeš vyplňovat?'}</h2>
    ${job ? html`<div class="grid c3" style="margin-bottom:12px">${job.offer
      ? tile('fromjob', `Doklad podle nabídky ${job.offer.no || ''}`, `${job.offer.subject || KIND_LABEL[job.q?.kind] || 'práce'} – ${fmtMoney(offerTotals(job.offer).total)}. Položky a cena se převezmou, nic nepřepisuješ.`, 'accent')
      : tile('fromjob', `Doklad za zakázku – ${KIND_LABEL[job.q.kind] || 'práce'}`, `${job.q.note ? `${job.q.note.slice(0, 60)} – ` : ''}domluveno ${fmtMoney(job.q.price)}. Cena se převezme.`, 'accent')}</div>` : ''}
    <div class="grid c3">
      ${last ? tile('same', 'Beze změn jako loni', `Převezme celou zprávu ${last.no}. Zkontroluješ jen závěr a cenu.`, 'accent') : ''}
      ${tile('zprava', 'Zpráva o kontrole a čištění', last ? 'Předvyplní se technický popis z minulé zprávy' : `${obj.chimneys.length} ${obj.chimneys.length === 1 ? 'komín' : 'komíny'} z karty zákazníka`)}
      ${tile('doklad', 'Jen doklad', 'Frézování, prohlídka kamerou, ostatní práce – doklad s podpisem')}
      ${tile('revize', 'Výchozí revize', 'Protokol pro revizního technika – s kontrolou a čištěním, nebo u nového komínu jen protokol', revJob ? 'accent' : '')}
    </div>
  `);
  wireDrafts(el, drafts, dNames, () => chooseTemplate(el, args, go));
  el.querySelectorAll('[data-kind]').forEach((b) => b.addEventListener('click', async () => {
    let k = b.dataset.kind;
    let revize = false;
    if (k === 'revize') {
      const used = await modal({ title: 'Výchozí revize', body: '<p>Topilo se už v komíně?</p><p class="sub">Když ano, uděláš běžnou zprávu o kontrole a čištění a protokol se z ní vyplní sám. U nového komínu se dělá jen protokol.</p>', actions: [{ label: 'Zrušit', value: null }, { label: 'Ne – nový komín, jen protokol', value: 'novy' }, { label: 'Ano – i kontrola a čištění', value: 'topilo', kind: 'primary' }] });
      if (!used) return;
      k = used === 'topilo' ? 'zprava' : 'protokol';
      revize = used === 'topilo';
    }
    const d = await createDraft({ customerId: c.id, objectId: obj.id, appointmentId: appointment?.id, kind: k === 'same' ? 'zprava' : k === 'fromjob' ? 'doklad' : k, sameAsLast: k === 'same', revize });
    if (revJob && (revize || k === 'protokol')) d.fromInquiryId = revJob.id;
    if (k === 'same') d.step = 'platba';
    if (k === 'fromjob') Object.assign(d, docFromJob(job, d));
    await saveDraft(d);
    go(`navsteva/${d.id}`);
  }));
}

// Zakázka k návštěvě: z termínu (poptávka → nabídka), jinak přijatá nabídka / domluvená zakázka zákazníka, která ještě nemá doklad
async function jobForVisit(c, appointment) {
  const usable = (o) => o && o.status !== 'rejected' && !o.doneDocId && o.items?.length;
  let q = appointment?.inquiryId ? await get('inquiries', appointment.inquiryId) : null;
  if (q?.kind === 'kontrola' || q?.kind === 'revize') return null;
  let offer = q?.offerId ? await get('offers', q.offerId) : null;
  if (!q && !appointment) {
    const offers = (await all('offers')).filter((o) => o.customerId === c.id && o.status === 'accepted' && usable(o));
    offer = offers.sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt))[0] || null;
    if (offer?.inquiryId) q = await get('inquiries', offer.inquiryId);
    if (!offer) q = (await all('inquiries')).find((x) => x.customerId === c.id && x.kind !== 'kontrola' && x.price && !x.offerId && ['open', 'done'].includes(x.stage) && !x.documentId) || null;
  }
  if (usable(offer)) return { q, offer };
  if (q && q.price && !q.documentId) return { q, offer: null };
  return null;
}

// Položky dokladu z nabídky: práce a doprava po řádcích, materiál (už s přirážkou) jedním řádkem
function docFromJob(job, d) {
  const { q, offer } = job;
  if (!offer) {
    return { purpose: (KIND_LABEL[q.kind] || 'ostatní práce').toLowerCase(), fromInquiryId: q.id, step: 'platba',
      payment: { ...d.payment, items: [{ id: uid('i_'), label: q.note ? `${KIND_LABEL[q.kind] || 'Práce'} – ${q.note.split('\n')[0].slice(0, 70)}` : KIND_LABEL[q.kind] || 'Práce', qty: 1, unit: 'ks', price: Number(q.price) || 0 }] } };
  }
  const t = offerTotals(offer);
  const mats = offer.items.filter((i) => i.group === 'material');
  const items = offer.items.filter((i) => i.group === 'prace').map((i) => ({ id: uid('i_'), label: i.label, qty: Number(i.qty) || 1, unit: i.unit || 'ks', price: Number(i.price) || 0 }));
  if (mats.length === 1) items.push({ id: uid('i_'), label: mats[0].label, qty: Number(mats[0].qty) || 1, unit: mats[0].unit || 'ks', price: customerUnitPrice(offer, mats[0]) });
  else if (mats.length) items.push({ id: uid('i_'), label: `Materiál dle cenové nabídky č. ${offer.no || ''}`.trim(), qty: 1, unit: 'ks', price: t.material });
  offer.items.filter((i) => i.group === 'doprava').forEach((i) => items.push({ id: uid('i_'), label: i.label, qty: Number(i.qty) || 1, unit: i.unit || 'km', price: Number(i.price) || 0 }));
  return { purpose: `${offer.subject || 'práce'} dle cenové nabídky č. ${offer.no || ''}`.trim(), fromOfferId: offer.id, fromInquiryId: q?.id || offer.inquiryId || null, step: 'platba', payment: { ...d.payment, items } };
}

// ---------- Společné ----------
function draw(ctx) {
  const { el, d, customer } = ctx;
  const obj = customer.objects.find((o) => o.id === d.objectId) || customer.objects[0];
  const steps = d.kind === 'doklad' ? STEPS.slice(1) : d.kind === 'protokol' ? [['formular', 'Protokol'], ...STEPS.slice(1)] : STEPS;
  const idx = steps.findIndex(([k]) => k === d.step);
  el.innerHTML = String(html`
    <div class="page-head" style="margin-bottom:10px">
      <a class="btn small" href="#dnes">‹ Dnes</a>
      <h1>${displayName(customer)}</h1>
      <span class="sub">${obj.address.street}${obj.part ? ` – ${obj.part}` : ''}, ${obj.address.city} · ${KINDS[d.kind]}${d.no ? ` · č. ${d.no}` : ''}</span>
      ${d.trial ? html`<span class="tag warn">zkušební</span>` : ''}
      ${d.editing ? html`<span class="tag warn">úprava vydané zprávy – po dokončení nové PDF</span>` : ''}
      ${d.status === 'draft' ? html`<span class="grow"></span><button class="btn" data-act="save-leave">Uložit a odejít</button>` : ''}
    </div>
    <div class="stepper">${steps.map(([k, l], i) => html`<span class="${i < idx ? 'done' : i === idx ? 'on' : ''}">${i < idx ? '✓ ' : `${i + 1} `}${l}</span>`)}</div>
    <div id="step"></div>
  `);
  el.querySelector('[data-act="save-leave"]')?.addEventListener('click', async () => {
    await saveDraft(ctx.d);
    toast('Uloženo – zprávu najdeš v Dnes nahoře (Rozpracované)');
    ctx.go('dnes');
  });
  const box = el.querySelector('#step');
  ({ formular: d.kind === 'protokol' ? stepProtocol : stepForm, platba: stepPayment, podpis: stepSign, hotovo: stepDone })[d.step](box, ctx);
}

async function goStep(ctx, step) {
  ctx.d.step = step;
  await saveDraft(ctx.d);
  draw(ctx);
  ctx.el.scrollTop = 0;
}

const getPath = (o, p) => p.split('.').reduce((x, k) => x?.[k], o);
const setPath = (o, p, v) => { const ks = p.split('.'); const last = ks.pop(); ks.reduce((x, k) => x[k], o)[last] = v; };

// chip (jedna volba / více voleb)
const chipOne = (path, value, text, cur) => html`<button type="button" class="chip ${cur === value ? 'on' : ''}" data-set="${path}" data-v="${JSON.stringify(value)}">${text}</button>`;
const chipBool = (path, cur, text) => html`<button type="button" class="chip ${cur ? 'on' : ''}" data-set="${path}" data-v="${JSON.stringify(!cur)}">${text}</button>`;
const chipMany = (path, value, text, arr) => html`<button type="button" class="chip ${(arr || []).includes(value) ? 'on' : ''}" data-toggle="${path}" data-v="${JSON.stringify(value)}">${text}</button>`;
const inp = (path, value, { ph = '', type = 'text', mode = 'text', w = '' } = {}) => html`<input id="i-${path.replace(/\./g, '-')}" class="input" data-bind="${path}" value="${value ?? ''}" placeholder="${ph}" type="${type}" inputmode="${mode}" style="${w ? `width:${w}` : ''}">`;

// volby s „+ vlastní“: základní seznam + vlastní volby z nastavení + aktuální hodnota (když v seznamu není)
const OTHERS = ['jiný', 'jiné', 'jiná'];
const opts = (key, base, current) => {
  const arr = [...base.filter((x) => !OTHERS.includes(x)), ...(settings().vlastni?.[key] || [])];
  for (const c of [].concat(current || [])) if (c && typeof c === 'string' && !arr.includes(c) && !OTHERS.includes(c)) arr.push(c);
  return arr;
};
const addCustom = (path, key, many = false) => html`<button type="button" class="chip add-custom" data-custom="${path}|${key}|${many ? 1 : 0}">+ vlastní</button>`;
const one = (path, key, base, cur, text = (x) => x) => html`${opts(key, base, cur).map((x) => chipOne(path, x, text(x), cur))}${addCustom(path, key)}`;
const many = (path, key, base, cur) => html`${opts(key, base, cur).map((x) => chipMany(path, x, x, cur))}${addCustom(path, key, true)}`;

// vazby kliknutí pro aktuální krok; po změně překreslí krok a zachová posun
function wire(box, ctx, redraw) {
  const { d } = ctx;
  const save = () => saveDraft(d);
  const keep = () => { const y = ctx.el.scrollTop; redraw(); ctx.el.scrollTop = y; };

  box.querySelectorAll('[data-bind]').forEach((i) => i.addEventListener('input', () => { setPath(d, i.dataset.bind, i.value); save(); }));
  box.querySelectorAll('[data-set]').forEach((b) => b.addEventListener('click', () => {
    const v = JSON.parse(b.dataset.v);
    setPath(d, b.dataset.set, getPath(d, b.dataset.set) === v && typeof v !== 'boolean' ? '' : v);
    afterChange(d, b.dataset.set); save(); keep();
  }));
  box.querySelectorAll('[data-toggle]').forEach((b) => b.addEventListener('click', () => {
    const v = JSON.parse(b.dataset.v);
    const arr = getPath(d, b.dataset.toggle) || [];
    setPath(d, b.dataset.toggle, arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
    afterChange(d, b.dataset.toggle); save(); keep();
  }));
  box.querySelector('[data-act="show-part"]')?.addEventListener('click', () => { d.site.__showPart = true; keep(); });
  box.querySelectorAll('[data-custom]').forEach((b) => b.addEventListener('click', async () => {
    const [path, key, isMany] = b.dataset.custom.split('|');
    const v = await modal({ title: 'Vlastní volba', body: '<label class="field"><span>Napiš volbu – příště už bude v nabídce</span><input class="input" id="cv" autocomplete="off"></label>', actions: [{ label: 'Zrušit', value: null }, { label: 'Přidat', kind: 'primary', value: (root) => root.querySelector('#cv').value.trim() }], onOpen: (root) => setTimeout(() => root.querySelector('#cv').focus(), 50) });
    if (!v) return;
    const list = settings().vlastni?.[key] || [];
    if (!list.includes(v)) await saveSettings({ vlastni: { [key]: [...list, v] } });
    if (isMany === '1') { const arr = getPath(d, path) || []; if (!arr.includes(v)) setPath(d, path, [...arr, v]); } else setPath(d, path, v);
    afterChange(d, path); save(); keep();
  }));
  box.querySelectorAll('[data-cnt]').forEach((b) => b.addEventListener('click', () => {
    const [p, delta, min, max] = b.dataset.cnt.split('|');
    setPath(d, p, Math.min(Number(max), Math.max(Number(min), (Number(getPath(d, p)) || 0) + Number(delta))));
    save(); keep();
  }));
  box.querySelectorAll('[data-inc]').forEach((b) => b.addEventListener('click', () => {
    const [p, delta] = b.dataset.inc.split('|');
    const v = Math.max(0, (Number(getPath(d, p)) || 0) + Number(delta));
    setPath(d, p, v);
    const e = getPath(d, p.split('.').slice(0, -1).join('.'));
    if (v > 0 && e) e.none = false;
    save(); keep();
  }));
  return { save, keep };
}

// automatický návrh závěru, dokud ho uživatel sám nezmění
function afterChange(d, path) {
  const m = path.match(/^chimneys\.(\d+)\.(\w+)/);
  if (!m) return;
  const k = d.chimneys[Number(m[1])];
  if (m[2] === 'conclusion') { k.conclusionManual = true; return; }
  if (m[2] === 'fuel') k.fuelTypes = (k.fuelTypes || []).filter((t) => (FUEL_TYPES[k.fuel] || []).includes(t) || (settings().vlastni?.fuelType || []).includes(t));
  if (['defects', 'defectOther'].includes(m[2]) && !k.conclusionManual) k.conclusion = suggestConclusion(k);
  if (m[2] === 'defects' && k.defects.length) k.fixed.noDefects = k.fixed.noDefects && false;
}

// ---------- 1) Formulář zprávy ----------
function stepForm(box, ctx) {
  const { d } = ctx;
  box.innerHTML = String(html`
    ${d.sameAsLast ? html`<div class="note-box" style="margin-bottom:12px">Převzato z minulé zprávy beze změn. Projdi hlavně nedostatky a závěr.</div>` : ''}
    ${siteForm(d.site)}
    ${d.chimneys.map((k, i) => chimneyForm(k, i, d.chimneys.length, d.site))}
    ${reportForm(d.site)}
    ${d.revize ? revizeCard(d) : ''}
    <div style="display:flex;gap:10px;justify-content:space-between;margin-top:14px;flex-wrap:wrap">
      <span style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn soft" data-act="add-ch">+ další komín</button>${d.revize ? '' : html`<button class="btn soft" data-act="add-rev">+ Výchozí revize</button>`}</span>
      <button class="btn primary" data-act="next">Pokračovat na platbu ›</button>
    </div>
    ${photoCard(d, undefined, !!d.revize)}
    <div class="card" style="margin-top:12px">
      <label class="field"><span>Interní poznámka (netiskne se)</span><textarea id="i-note" data-bind="note" placeholder="Jen pro tebe, např. co nabídnout příště">${d.note}</textarea></label>
    </div>
  `);
  const redraw = () => stepForm(box, ctx);
  wire(box, ctx, redraw);
  box.querySelector('[data-act="add-rev"]')?.addEventListener('click', async () => {
    setRevize(d, true); await saveDraft(d); redraw();
    box.querySelector('.revize-card')?.scrollIntoView({ block: 'start' });
    toast(`Výchozí revize přidána – na dokladu ${fmtMoney(settings().cenik.revize)}`);
  });
  box.querySelector('[data-act="del-rev"]')?.addEventListener('click', async () => {
    const ok = await modal({ title: 'Odebrat výchozí revizi?', body: '<p>Protokol pro technika se nevytvoří a z dokladu zmizí položka za revizi.</p>', actions: [{ label: 'Zpět', value: false }, { label: 'Odebrat', value: true, kind: 'danger' }] });
    if (!ok) return;
    setRevize(d, false); await saveDraft(d); redraw();
  });
  box.querySelector('[data-act="add-ch"]').addEventListener('click', async () => {
    const n = d.chimneys.length + 1;
    d.chimneys.push(chimneyFrom({ id: uid('k_'), label: `Komín ${n}`, fuel: 'tuha', appliances: [{}] }));
    const item = d.payment.items.find((x) => /kontrola a čištění/i.test(x.label));
    if (item) item.qty = d.chimneys.length;
    await saveDraft(d); redraw();
  });
  box.querySelectorAll('[data-del-ch]').forEach((b) => b.addEventListener('click', async () => {
    d.chimneys.splice(Number(b.dataset.delCh), 1);
    const item = d.payment.items.find((x) => /kontrola a čištění/i.test(x.label));
    if (item) item.qty = Math.max(1, d.chimneys.length);
    await saveDraft(d); redraw();
  }));
  box.querySelectorAll('[data-add-ap]').forEach((b) => b.addEventListener('click', async () => {
    d.chimneys[Number(b.dataset.addAp)].appliances.push(chimneyFrom({ appliances: [{}] }).appliances[0]);
    await saveDraft(d); redraw();
  }));
  box.querySelectorAll('[data-del-ap]').forEach((b) => b.addEventListener('click', async () => {
    const [ki, ai] = b.dataset.delAp.split('.').map(Number);
    d.chimneys[ki].appliances.splice(ai, 1);
    await saveDraft(d); redraw();
  }));
  box.querySelectorAll('[data-label]').forEach((inpEl) => inpEl.addEventListener('change', async () => {
    const f = inpEl.files?.[0]; if (!f) return;
    const [ki, ai] = inpEl.dataset.label.split('.').map(Number);
    const lbl = inpEl.closest('label'); lbl.firstChild.textContent = 'Čtu štítek…';
    try {
      const r = await readLabel(await photoData(f));
      const k = d.chimneys[ki], a = k.appliances[ai];
      if (APPLIANCE_KINDS.includes(r.kind)) a.kind = r.kind;
      if (r.brand) a.brand = r.brand;
      if (r.kw) a.kw = String(r.kw).replace('.', ',');
      if (r.flueDiameter && !a.flue.diameter) a.flue.diameter = String(r.flueDiameter);
      if (ai === 0 && ['tuha', 'plyn', 'kapalna'].includes(r.fuel)) { k.fuel = r.fuel; if (r.fuel === 'plyn') k.condensing = !!r.condensing; }
      await saveDraft(d); redraw();
      toast('Štítek přečten – zkontroluj údaje');
    } catch (e) { toast(e.message); lbl.firstChild.textContent = 'Vyfotit štítek'; }
  }));
  wirePhotos(box, d, redraw);
  box.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', async () => {
    const list = allPresets();
    const id = await modal({ title: 'Předvolba komínu', body: '<p class="sub">Vyplní typické údaje. Značku, výkon, výšky a výsledek kontroly doplníš.</p>', actions: [...list.map((pv) => ({ label: pv.name, value: pv.id })), { label: 'Zrušit', value: null }] });
    if (!id) return;
    const k = d.chimneys[Number(b.dataset.preset)];
    applyPreset(k, list.find((x) => x.id === id).data);
    await saveDraft(d); redraw(); toast('Předvolba použita – zkontroluj údaje');
  }));
  box.querySelectorAll('[data-savepreset]').forEach((b) => b.addEventListener('click', async () => {
    const name = await modal({ title: 'Uložit jako předvolbu', body: '<label class="field"><span>Název předvolby</span><input class="input" id="pvn" placeholder="např. Krbová vložka – nerezový komín"></label>', actions: [{ label: 'Zrušit', value: null }, { label: 'Uložit', kind: 'primary', value: (root) => root.querySelector('#pvn').value.trim() }] });
    if (!name) return;
    await savePreset(name, d.chimneys[Number(b.dataset.savepreset)]);
    toast('Předvolba uložena');
  }));
  box.querySelectorAll('[data-oldrep]').forEach((inpEl) => inpEl.addEventListener('change', async () => {
    const f = inpEl.files?.[0]; if (!f) return;
    const k = d.chimneys[Number(inpEl.dataset.oldrep)];
    const lbl = inpEl.closest('label'); lbl.firstChild.textContent = 'Čtu zprávu…';
    try {
      const url = f.type === 'application/pdf' ? await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(f); }) : await photoData(f);
      const r = await readOldReport(url);
      const a = k.appliances[0];
      const set = (obj, key, v) => { if (v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)) obj[key] = v; };
      set(k, 'fuel', r.fuel); if (r.condensing !== undefined && r.condensing !== null) k.condensing = !!r.condensing; set(k, 'fuelTypes', r.fuelTypes);
      set(a, 'kind', r.applianceKind); set(a, 'brand', r.brand); if (r.kw) a.kw = String(r.kw).replace('.', ','); set(a, 'floor', r.floor); set(a, 'placement', r.placement);
      set(a.flue, 'material', r.flueMaterial); set(a.flue, 'diameter', r.flueDiameter && String(r.flueDiameter)); set(a.flue, 'length', r.flueLength && String(r.flueLength));
      if (r.elbows90 || r.elbows45) a.flue.elbows = { ...a.flue.elbows, e90: Number(r.elbows90) || 0, e45: Number(r.elbows45) || 0, none: false };
      set(k, 'body', r.body); set(k, 'bodyMaterial', r.bodyMaterial); set(k.liner, 'material', r.linerMaterial); set(k.liner, 'diameter', r.linerDiameter && String(r.linerDiameter));
      if (Number(r.flues) > 0) k.flues = Number(r.flues); if (Number(r.flueNo) > 0) k.flueNo = Number(r.flueNo);
      set(k, 'height', r.height && String(r.height).replace('.', ',')); set(k, 'buildHeight', r.buildHeight && String(r.buildHeight).replace('.', ',')); set(k, 'outlet', r.outlet && String(r.outlet).replace('.', ','));
      if (r.revisionNo) { k.revisionNo = String(r.revisionNo); k.revisionMissing = false; }
      set(k, 'air', r.air);
      await saveDraft(d); redraw();
      toast('Údaje ze staré zprávy načteny – zkontroluj je');
    } catch (e) { toast(e.message); lbl.firstChild.textContent = 'Načíst ze staré zprávy'; }
  }));
  box.querySelectorAll('[data-desc-edit]').forEach((b) => b.addEventListener('click', async () => {
    const k = d.chimneys[Number(b.dataset.descEdit)];
    k.descOverride = chimneyBullets({ ...k, descOverride: '' }, d.site).map((x) => `– ${x}`).join('\n');
    await saveDraft(d); redraw();
  }));
  box.querySelectorAll('[data-desc-auto]').forEach((b) => b.addEventListener('click', async () => { d.chimneys[Number(b.dataset.descAuto)].descOverride = ''; await saveDraft(d); redraw(); }));
  box.querySelector('[data-act="next"]').addEventListener('click', () => goStep(ctx, 'platba'));
}


// ---------- Fotodokumentace (zpráva i protokol) ----------
function photoCard(d, hint = 'Nefotí se do zprávy, jen do karty zákazníka.', checklist = false) {
  const list = checklist ? photoChecklist(d.photos) : [];
  return html`<div class="card" style="margin-top:12px">
      <div class="card-title"><h3>Fotodokumentace</h3>${checklist ? html`<span class="sub">${list.filter((x) => x.ok).length} z ${list.length} povinných pro technika</span>` : ''}<span class="grow"></span><label class="btn small soft">+ Vyfotit<input type="file" accept="image/*" capture="environment" id="v-photo" hidden></label><label class="btn small soft">Z Fotek<input type="file" accept="image/*" multiple id="v-photo-lib" hidden></label><button type="button" class="btn small soft" data-act="photos-card">Z karty</button></div>
      ${checklist ? html`<div class="photo-check">${list.map((x) => html`<span class="tag ${x.ok ? 'ok' : 'warn'}">${x.ok ? '✓ ' : ''}${x.label}</span>`)}</div>
        <p class="sub" style="margin:0 0 8px">Technik převezme revizi jen s kompletní fotodokumentací. Štítek fotky se vybere sám${hasAi() ? '' : ' (bez AI ho vybereš)'}, případně ho oprav. Fotky se přidají do protokolu pro technika.</p>` : ''}
      ${(d.photos || []).length ? html`<div class="photo-grid">${d.photos.map((ph, i) => html`<figure data-pid="${ph.id}"><img src="${ph.data}" alt="${ph.tag || 'fotka'}"><figcaption>
        <select data-ptag="${i}" aria-label="Štítek fotky">${['', ...PHOTO_TAGS].map((t) => html`<option value="${t}" ${ph.tag === t ? 'selected' : ''}>${t || (ph.pending ? 'označuji…' : '— štítek —')}</option>`)}</select>
        <button class="btn small" data-pdel="${i}" aria-label="Smazat fotku">✕</button>
        ${ph.note ? html`<span class="sub" style="width:100%">${ph.note}</span>` : ''}</figcaption></figure>`)}</div>`
        : html`<p class="sub" style="margin:0">Štítek, kouřovod, ústí, závady… ${hasAi() ? 'Fotky se samy označí.' : 'Štítek fotce vybereš.'} ${hint}</p>`}
    </div>`;
}
function refreshChecklist(box, d) {
  const el = box.querySelector('.photo-check');
  if (!el) return;
  const list = photoChecklist(d.photos);
  el.innerHTML = String(html`${list.map((x) => html`<span class="tag ${x.ok ? 'ok' : 'warn'}">${x.ok ? '✓ ' : ''}${x.label}</span>`)}`);
  const cnt = el.closest('.card').querySelector('.card-title .sub');
  if (cnt) cnt.textContent = `${list.filter((x) => x.ok).length} z ${list.length} povinných pro technika`;
}
function wirePhotos(box, d, redraw) {
  const add = async (files) => {
    d.photos = d.photos || [];
    const added = [];
    for (const f of files) {
      const ph = { id: uid('p_'), data: await photoData(f), tag: '', note: '', at: new Date().toISOString(), pending: hasAi() };
      d.photos.push(ph); added.push(ph);
    }
    await saveDraft(d); redraw();
    if (!hasAi()) return;
    for (const ph of added) {
      try { const r = await tagPhoto(ph.data); ph.tag = PHOTO_TAGS.includes(r.tag) ? r.tag : 'jiné'; ph.note = r.note || ''; } catch { /* štítek vybere ručně */ }
      ph.pending = false; await saveDraft(d);
      // bez překreslení celé stránky (ať se nepřeruší psaní jinde)
      const fig = box.querySelector(`[data-pid="${ph.id}"]`);
      if (fig) {
        const sel = fig.querySelector('select'); sel.options[0].textContent = '— štítek —'; sel.value = ph.tag;
        if (ph.note) { const sp = document.createElement('span'); sp.className = 'sub'; sp.style.width = '100%'; sp.textContent = ph.note; fig.querySelector('figcaption').appendChild(sp); }
      }
      refreshChecklist(box, d);
    }
  };
  box.querySelector('#v-photo').addEventListener('change', (ev) => { if (ev.target.files?.length) add([...ev.target.files]); });
  // fotky uložené v kartě zákazníka (z Gmailu, od zákazníka) → do této návštěvy
  box.querySelector('[data-act="photos-card"]')?.addEventListener('click', async () => {
    const c = await get('customers', d.customerId);
    const have = new Set((d.photos || []).map((p) => p.fromFile).filter(Boolean));
    const list = (c.files || []).filter((f) => f.type === 'photo' && !have.has(f.id));
    if (!list.length) { toast('V kartě zákazníka nejsou žádné další fotky (přidáš je v kartě → Fotky a dokumenty → Z Gmailu)'); return; }
    const pick = await modal({
      title: 'Fotky z karty zákazníka',
      body: `<div class="gm-atts">${list.map((f) => `<label class="gm-att"><input type="checkbox" data-pf="${f.id}" ${f.tag === 'zpráva' ? '' : 'checked'}><img src="${f.data}" alt=""><span class="sub">${String(f.name || '').replace(/</g, '&lt;')}</span></label>`).join('')}</div>`,
      actions: [{ label: 'Zrušit', value: null }, { label: 'Přidat vybrané', kind: 'primary', value: (root) => [...root.querySelectorAll('[data-pf]:checked')].map((x) => x.dataset.pf) }],
    });
    if (!pick?.length) return;
    d.photos = d.photos || [];
    const added = [];
    for (const f of list.filter((x) => pick.includes(x.id))) { const ph = { id: uid('p_'), data: f.data, tag: '', note: f.name || '', at: new Date().toISOString(), pending: hasAi(), fromFile: f.id }; d.photos.push(ph); added.push(ph); }
    await saveDraft(d); redraw();
    if (!hasAi()) return;
    for (const ph of added) {
      try { const r = await tagPhoto(ph.data); ph.tag = PHOTO_TAGS.includes(r.tag) ? r.tag : 'jiné'; ph.note = r.note || ph.note; } catch { /* vybere ručně */ }
      ph.pending = false; await saveDraft(d);
      const fig = box.querySelector(`[data-pid="${ph.id}"]`);
      if (fig) { const sel = fig.querySelector('select'); sel.options[0].textContent = '— štítek —'; sel.value = ph.tag; }
      refreshChecklist(box, d);
    }
  });
  box.querySelector('#v-photo-lib')?.addEventListener('change', (ev) => { if (ev.target.files?.length) add([...ev.target.files]); });
  box.querySelectorAll('[data-ptag]').forEach((sel) => sel.addEventListener('change', async () => { d.photos[Number(sel.dataset.ptag)].tag = sel.value; await saveDraft(d); refreshChecklist(box, d); }));
  box.querySelectorAll('[data-pdel]').forEach((b) => b.addEventListener('click', async () => { d.photos.splice(Number(b.dataset.pdel), 1); await saveDraft(d); redraw(); }));
}

const frow = (title, content) => html`<div class="frow"><span class="flabel">${title}</span><div class="fval">${content}</div></div>`;
const counter = (path, value, min, max, unit = '') => html`<span class="counter"><button type="button" data-cnt="${path}|-1|${min}|${max}" aria-label="ubrat">−</button><b>${value ?? 0}${unit}</b><button type="button" data-cnt="${path}|1|${min}|${max}" aria-label="přidat">+</button></span>`;

function siteForm(site) {
  const line = objectLine(site);
  return html`
    <div class="card fcard">
      <div class="card-title"><h2>Objekt</h2><span class="sub">${line || 'typ, podlaží, střecha'}</span></div>
      ${frow('Typ objektu', html`<div class="chips">${one('site.objType', 'objType', OBJECT_TYPES, site.objType)}</div>`)}
      ${frow('Podlaží', html`<div class="inline"><span class="sub">podzemní</span>${counter('site.pp', site.pp || 0, 0, 3, ' PP')}<span class="sub">nadzemní</span>${counter('site.np', site.np || 0, 0, 12, ' NP')}</div>`)}
      ${frow('Střecha', html`<div class="chips">${one('site.roof', 'roof', OBJ_ROOFS, site.roof)}</div>`)}
      ${frow('Část domu', site.part || site.__showPart ? html`<div class="chips">${HOUSE_PARTS.map((x) => chipOne('site.part', x, x, site.part))}</div>
        <div style="margin-top:8px">${inp('site.part', site.part, { ph: 'jen když je dům rozdělený – např. pravá polovina domu' })}</div>`
        : html`<button type="button" class="btn small soft" data-act="show-part">+ Upřesnit část domu</button> <span class="sub">jen u domu rozděleného mezi víc majitelů</span>`)}
      ${frow('Vlastník objektu', html`${inp('site.owner', site.owner, { ph: 'jen když se liší od objednatele (jméno, adresa, IČO)' })}`)}
      ${frow('U koho provedeno', html`${inp('site.place', site.place, { ph: 'jen když se liší – např. byt pí Nováková, 2. NP' })}`)}
    </div>`;
}

function reportForm(site) {
  return html`
    <div class="card fcard" style="margin-top:12px">
      <div class="card-title"><h2>Na zprávě</h2></div>
      ${frow('Zakryté části', html`<div class="chips">${chipBool('site.hidden', site.hidden !== false, 'Odstavec o nepřístupných prostupech konstrukcemi')}</div>
        <p class="sub" style="margin:6px 0 0">Vypni jen u venkovního komínu viditelného celého nebo u hrubé stavby.</p>`)}
      ${frow('Poznámky', html`<div class="chips">${many('site.notes', 'notes', NOTE_CHIPS, site.notes)}</div>
        <div class="inline" style="margin-top:8px">${inp('site.noteText', site.noteText, { ph: 'vlastní poznámka na zprávu (tiskne se)' })}</div>`)}
    </div>`;
}

function chimneyForm(k, i, total, site = {}) {
  const p = `chimneys.${i}`;
  const row = (title, content) => html`<div class="frow"><span class="flabel">${title}</span><div class="fval">${content}</div></div>`;
  return html`
    <div class="card fcard">
      <div class="card-title"><h2>${total > 1 ? `${i + 1}) ` : ''}${k.label}</h2>${total > 1 ? html`<button class="btn small danger" data-del-ch="${i}">Odebrat komín</button>` : ''}</div>
      <div class="preset-bar">
        <button type="button" class="btn small soft" data-preset="${i}">Předvolba…</button>
        ${hasAi() ? html`<label class="btn small soft">Načíst ze staré zprávy<input type="file" accept="image/*,application/pdf" data-oldrep="${i}" hidden></label>` : ''}
        <button type="button" class="btn small" data-savepreset="${i}">Uložit jako předvolbu</button>
      </div>
      ${row('Palivo', html`<div class="chips">${FUELS.map(([v, l]) => chipOne(`${p}.fuel`, v, l, k.fuel))}
        ${k.fuel === 'plyn' ? chipBool(`${p}.condensing`, k.condensing, 'kondenzační kotel') : ''}</div>
        <div class="chips" style="margin-top:8px"><span class="sub">druh:</span>${many(`${p}.fuelTypes`, 'fuelType', FUEL_TYPES[k.fuel] || [], k.fuelTypes)}</div>`)}
      ${row('Provoz', html`<div class="chips">${OPERATION.map((x) => chipOne(`${p}.operation`, x, x, k.operation))}</div>`)}
      ${row('Ústřední topení', html`<div class="chips">${chipOne(`${p}.ut`, true, 'Ano', k.ut)}${chipOne(`${p}.ut`, false, 'Ne', k.ut)}</div>`)}

      ${k.appliances.map((a, ai) => {
        const ap = `${p}.appliances.${ai}`;
        const n = k.appliances.length > 1 ? ` ${ai + 1}` : '';
        const e = a.flue.elbows;
        return html`
          <div class="subcard">
            <div class="card-title"><h3>Spotřebič${n}</h3><span style="display:flex;gap:8px">${hasAi() ? html`<label class="btn small soft">Vyfotit štítek<input type="file" accept="image/*" capture="environment" data-label="${i}.${ai}" hidden></label>` : ''}${k.appliances.length > 1 ? html`<button class="btn small" data-del-ap="${i}.${ai}">Odebrat</button>` : ''}</span></div>
            ${row('Druh', html`<div class="chips">${one(`${ap}.kind`, 'kind', APPLIANCE_KINDS, a.kind === 'jiný' ? a.kindOther : a.kind)}</div>`)}
            ${row('Značka a výkon', html`<div class="inline">${inp(`${ap}.brand`, a.brand, { ph: 'značka / typ', w: '260px' })}${inp(`${ap}.kw`, a.kw, { ph: 'kW', mode: 'decimal', w: '90px' })}
              <span class="chips">${FLOORS.map((x) => chipOne(`${ap}.floor`, x, x, a.floor))}</span></div>`)}
            ${row('Umístění', html`<div class="chips">${many(`${ap}.placement`, 'placement', PLACEMENTS, a.placement)}</div>`)}
            ${row('Kouřovod', html`<div class="chips">${one(`${ap}.flue.material`, 'flueMaterial', FLUES, a.flue.material === 'jiný' ? a.flue.materialOther : a.flue.material)}</div>
              <div class="inline" style="margin-top:8px">${inp(`${ap}.flue.diameter`, a.flue.diameter, { ph: 'Ø mm', mode: 'numeric', w: '100px' })}${inp(`${ap}.flue.length`, a.flue.length, { ph: 'délka m', mode: 'decimal', w: '110px' })}</div>`)}
            ${row('Kolena', html`<div class="inline">
              ${[['e90', '90°'], ['e45', '45°'], ['flex', 'flexi']].map(([key, l]) => html`<span class="counter"><button type="button" data-inc="${ap}.flue.elbows.${key}|-1" aria-label="ubrat">−</button><b>${e[key] || 0}× ${l}</b><button type="button" data-inc="${ap}.flue.elbows.${key}|1" aria-label="přidat">+</button></span>`)}
              ${chipBool(`${ap}.flue.elbows.none`, e.none, 'bez kolen')}
              <span class="sub">${elbowsText(e)}</span></div>`)}
            ${row('Kouřovod – další', html`<div class="chips">${['samostatný', 'společný'].map((x) => chipOne(`${ap}.flue.separate`, x, x, a.flue.separate))}
              ${chipOne(`${ap}.flue.opening`, true, 'kontrolní otvor ano', a.flue.opening)}${chipOne(`${ap}.flue.opening`, false, 'kontrolní otvor ne', a.flue.opening)}</div>
              <div class="inline" style="margin-top:8px">${inp(`${ap}.flue.reduction`, a.flue.reduction, { ph: 'redukce, např. 130/160', w: '200px' })}<span class="sub">mm (jen když je)</span></div>`)}
          </div>`;
      })}
      ${k.appliances.length < 2 ? html`<button class="btn small soft" data-add-ap="${i}" style="margin:6px 0 4px">+ druhý spotřebič na tento komín</button>` : ''}

      ${row('Komínové těleso', html`<div class="chips">${many(`${p}.body`, 'body', BODY_TYPES, k.body)}</div>`)}
      ${row('Materiál tělesa', html`<div class="chips">${one(`${p}.bodyMaterial`, 'bodyMaterial', BODY_MATERIALS, k.bodyMaterial === 'jiný' ? k.bodyMaterialOther : k.bodyMaterial)}</div>`)}
      ${row('Průduchy', html`<div class="inline">${html`<span class="sub">počet</span>`}${counter(`${p}.flues`, k.flues || 1, 1, 12)}
        ${(k.flues || 1) > 1 ? html`<span class="sub">napojen do č.</span>${counter(`${p}.flueNo`, k.flueNo || 1, 1, k.flues || 1)}` : ''}</div>
        ${(k.flues || 1) > 1 ? html`<div class="chips" style="margin-top:8px"><span class="sub">ostatní průduchy:</span>${one(`${p}.otherFlues`, 'otherFlues', OTHER_FLUES, k.otherFlues)}</div>` : ''}`)}
      ${row('Založení a ústí', html`<div class="chips">${one(`${p}.founded`, 'founded', FOUNDED, k.founded, (x) => (FOUNDED.includes(x) ? `založen ${x === 'na půdě' ? x : `v ${x}`}` : x))}</div>
        <div class="inline" style="margin-top:8px">${inp(`${p}.outlet`, k.outlet, { ph: 'nad střechou m', mode: 'decimal', w: '150px' })}<span class="sub">m nad střechou</span></div>`)}
      ${row('Vložka', html`<div class="chips">${one(`${p}.liner.material`, 'liner', LINERS, k.liner.material === 'jiná' ? k.liner.materialOther : k.liner.material)}</div>
        <div class="inline" style="margin-top:8px">${inp(`${p}.liner.diameter`, k.liner.diameter, { ph: 'světlost Ø mm', mode: 'numeric', w: '150px' })}
          ${k.liner.material === 'není' ? inp(`${p}.flueSize`, k.flueSize, { ph: 'průduch např. 150×150', w: '190px' }) : chipBool(`${p}.milled`, k.milled, 'průduch rozšířen frézou')}</div>`)}
      ${row('Revizní zpráva', html`<div class="inline">${inp(`${p}.revisionNo`, k.revisionNo, { ph: 'číslo revizní zprávy', w: '220px' })}${chipBool(`${p}.revisionMissing`, k.revisionMissing, 'nedoloženo')}</div>`)}
      ${row('Výška', html`<div class="inline"><span class="sub">stavební</span>${inp(`${p}.buildHeight`, k.buildHeight, { ph: 'm', mode: 'decimal', w: '90px' })}<span class="sub">účinná</span>${inp(`${p}.height`, k.height, { ph: 'm', mode: 'decimal', w: '90px' })}<span class="sub">metrů</span></div>`)}
      ${row('Spalinová cesta', html`<div class="chips">${PATH_TYPES.map((x) => chipOne(`${p}.pathType`, x, x, k.pathType))}${LAYERS.map((x) => chipOne(`${p}.layers`, x, x, k.layers))}</div>
        <div class="chips" style="margin-top:8px">${PRESSURE.map((x) => chipOne(`${p}.pressure`, x, x, k.pressure))}${MOISTURE.map((x) => chipOne(`${p}.moisture`, x, x, k.moisture))}</div>`)}
      ${row('Ukončení komínu', html`<div class="chips">${one(`${p}.termination`, 'termination', TERMINATION, k.termination)}</div>`)}
      ${row('Klapka v kouřovodu', html`<div class="chips">${DAMPERS.map((x) => chipMany(`${p}.damper`, x, x, k.damper))}</div>`)}
      ${row('Přívod vzduchu', html`<div class="chips">${one(`${p}.air`, 'air', AIR_SUPPLY, k.air)}</div>`)}
      ${row('Čištění', html`<div class="chips">${many(`${p}.cleanFrom`, 'cleanFrom', CLEAN_FROM, k.cleanFrom)}</div>`)}
      ${row('Přístup', html`<div class="chips">${many(`${p}.access`, 'access', ACCESS, k.access)}</div>`)}
      ${row('Vybírací otvor', html`<div class="chips">${one(`${p}.ashDoor`, 'ashDoor', ASH_DOOR, k.ashDoor)}</div>`)}
      <div class="desc-preview">
        <div class="card-title"><h3>Popis komínu na zprávě</h3>${k.descOverride ? html`<button class="btn small" data-desc-auto="${i}">Vrátit automatický</button>` : html`<button class="btn small soft" data-desc-edit="${i}">Upravit ručně</button>`}</div>
        ${k.descOverride
          ? html`<textarea class="input" rows="6" data-bind="${p}.descOverride">${k.descOverride}</textarea><div class="inline" style="margin-top:4px"><span class="sub">Každý řádek = jedna odrážka. Ruční text se příště převezme.</span></div>`
          : html`<ul>${chimneyBullets(k, site).map((x) => html`<li>${x}</li>`)}${accessBullets(k).map((x) => html`<li class="sub">${x}</li>`)}</ul>`}
      </div>

      <h3 class="fsec">Zjištěné nedostatky</h3>
      ${row('Odstraněné na místě', html`<div class="chips">${chipBool(`${p}.fixed.noDefects`, k.fixed.noDefects, 'bez viditelných závad')}${chipBool(`${p}.fixed.camera`, k.fixed.camera, 'prohlídka inspekční kamerou')}</div>
        <div style="margin-top:8px">${inp(`${p}.fixed.text`, k.fixed.text, { ph: 'co jsi odstranil na místě (nepovinné)' })}</div>`)}
      ${row('Neodstraněné', html`<div class="chips">${DEFECTS.map(([v, l]) => chipMany(`${p}.defects`, v, l, k.defects))}</div>
        <div style="margin-top:8px">${inp(`${p}.defectOther`, k.defectOther, { ph: 'jiná závada – dopiš' })}</div>`)}
      ${k.defects.length || k.defectOther.trim() ? row('Termín odstranění', html`<div class="inline">
        ${chipOne(`${p}.deadline.mode`, 'neprodlene', 'neprodleně', k.deadline.mode)}${chipOne(`${p}.deadline.mode`, 'nestanoven', 'nebyl stanoven', k.deadline.mode)}${chipOne(`${p}.deadline.mode`, 'datum', 'do data', k.deadline.mode)}
        ${k.deadline.mode === 'datum' ? inp(`${p}.deadline.date`, k.deadline.date, { type: 'date', w: '180px' }) : ''}</div>`) : ''}

      <h3 class="fsec">Doporučení</h3>
      ${row('', html`<div class="chips">${RECOMMENDATIONS.map(([v, l]) => chipMany(`${p}.recs`, v, l, k.recs))}</div>
        <div style="margin-top:8px">${inp(`${p}.recOther`, k.recOther, { ph: 'jiné doporučení – dopiš' })}</div>`)}

      <h3 class="fsec">Závěr</h3>
      <div class="chips conclusion">${CONCLUSIONS.map(([v, l]) => chipOne(`${p}.conclusion`, v, l, k.conclusion))}</div>
      ${!k.conclusionManual && k.conclusion ? html`<p class="sub" style="margin:6px 0 0">Navrženo podle nedostatků – můžeš změnit.</p>` : ''}
    </div>`;
}

// ---------- 1b) Výchozí revize – protokol pro revizního technika ----------
// řádky, které zpráva nemá (společné pro zprávu s revizí i pro nový komín)
function revRows(q, p, ep) {
  const row = frow;
  return {
    purpose: () => row('Určení revize', html`<div class="chips">${PURPOSES.map(([v, l]) => chipOne(`${q}.purpose`, v, l, p.purpose))}</div>`),
    liner: () => row('Vložka', html`<div class="chips">${P_LINERS.map((x) => chipOne(`${q}.liner`, x, x, ep.liner))}</div>`),
    opening: () => row('Vybírací otvor je umístěn', inp(`${q}.openingPlace`, p.openingPlace || ep.openingPlace, { ph: 'např. v patě komína v 1. NP' })),
    plastered: () => row('Komín po celé délce', html`<div class="inline">${chipOne(`${q}.plastered`, true, 'omítnutý', p.plastered)}${chipOne(`${q}.plastered`, false, 'není omítnutý', p.plastered)}${!p.plastered ? inp(`${q}.plasteredWhere`, p.plasteredWhere, { ph: 'kde není', w: '240px' }) : ''}</div>`),
    manufacturer: () => row('Výrobce komína, komponentů či vložek', inp(`${q}.manufacturer`, p.manufacturer, { ph: 'např. Schiedel, Komínservis, nezjištěn' })),
    contractor: () => row('Zhotovitel spalinové cesty', html`<div class="inline">${CONTRACTORS.map((x) => chipOne(`${q}.contractor`, x, x, p.contractor))}${p.contractor === 'firma' ? inp(`${q}.contractorName`, p.contractorName, { ph: 'název firmy', w: '260px' }) : ''}</div>`),
    distance: () => row('5 cm od spalných konstrukcí', html`<div class="inline">${chipOne(`${q}.safeDistance`, true, 'ano', p.safeDistance)}${chipOne(`${q}.safeDistance`, false, 'NENÍ', p.safeDistance)}${!p.safeDistance ? inp(`${q}.safeDistanceWhere`, p.safeDistanceWhere, { ph: 'kde není', w: '240px' }) : ''}</div>`),
    fan: () => row('Další ventilátor v prostoru spotřebiče', html`<div class="inline">${chipOne(`${q}.fan`, true, 'ano', p.fan)}${chipOne(`${q}.fan`, false, 'ne', p.fan)}${p.fan ? inp(`${q}.fanWhat`, p.fanWhat, { ph: 'jaký / kde, např. digestoř v kuchyni', w: '280px' }) : ''}</div>`),
  };
}

// údaje převzaté ze zprávy – náhled, ať je vidět, co v protokolu bude a co chybí
function derivedList(ep) {
  const num = (v) => String(v ?? '').replace('.', ',');
  const fm = ep.flue.material === 'jiný' ? ep.flue.materialOther || 'jiný' : ep.flue.material;
  return [
    ['Spotřebič – značka/typ, výkon', [ep.brand, ep.kw ? `${num(ep.kw)} kW` : ''].filter(Boolean).join(', ')],
    ['Druh paliva', ep.fuelText], ['Umístění / patro', ep.placementText],
    ['Kouřovod', [fm, flueText(ep.flue)].filter(Boolean).join(', ')],
    ['Stavební / účinná výška', ep.buildHeight || ep.effHeight ? `${num(ep.buildHeight) || '?'} m / ${num(ep.effHeight) || '?'} m` : ''],
    ['Průměr vložky', ep.linerDiameterCm ? `${ep.linerDiameterCm} cm` : ''],
    ['Čištění se provádí', ep.cleaning.join(', ')],
    ['Popis stavby, střecha', [ep.building, ep.roof === 'jiná' ? ep.roofOther : ep.roof].filter(Boolean).join(' · ')],
    ['Přívod vzduchu', ep.airSupply],
    ['Neodstraněné závady', protocolDefects(ep).join('; ') || 'žádné'],
  ];
}

function revizeCard(d) {
  const q = 'protocol';
  const p = d.protocol;
  const ep = effectiveProtocol(d);
  const R = revRows(q, p, ep);
  const k = d.chimneys.find((x) => x.id === d.protocolChimneyId) || d.chimneys[0];
  return html`<div class="card fcard revize-card" style="margin-top:12px">
    <div class="card-title"><h2>Výchozí revize – protokol pro technika</h2><button class="btn small" data-act="del-rev">Odebrat revizi</button></div>
    <p class="sub" style="margin:0 0 8px">Technické údaje se převezmou ze zprávy výše. Tady doplň jen to, co zpráva nemá. Protokol bude na formuláři revizního technika, s tvým razítkem a podpisem objednavatele.</p>
    ${d.chimneys.length > 1 ? frow('Komín', html`<div class="chips">${d.chimneys.map((x, i) => chipOne('protocolChimneyId', x.id, `${i + 1}) ${x.label}`, k?.id))}</div>`) : ''}
    ${k && k.appliances.length > 1 ? frow('Spotřebič', html`<div class="chips">${k.appliances.map((a, i) => chipOne(`${q}.applianceIdx`, i, `${i + 1}. ${a.kind === 'jiný' ? a.kindOther : a.kind}${a.brand ? ` ${a.brand}` : ''}`, p.applianceIdx || 0))}</div>`) : ''}
    ${R.purpose()}${R.liner()}${R.opening()}${R.plastered()}${R.manufacturer()}${R.contractor()}${R.distance()}${R.fan()}
    <div class="desc-preview">
      <div class="card-title"><h3>Převezme se ze zprávy</h3></div>
      <ul>${derivedList(ep).map(([l, v]) => html`<li>${l}: ${v ? html`<b>${v}</b>` : html`<span class="tag warn">chybí – doplň ve zprávě</span>`}</li>`)}</ul>
    </div>
  </div>`;
}

// nový komín (ještě se netopilo): jen protokol, vyplní se celý tady
function stepProtocol(box, ctx) {
  const { d, customer } = ctx;
  const p = d.protocol;
  const q = 'protocol';
  const ep = effectiveProtocol(d);
  const R = revRows(q, p, ep);
  const obj = customer.objects.find((o) => o.id === d.objectId) || customer.objects[0];
  const row = frow;
  const e = p.flue.elbows;
  box.innerHTML = String(html`
    <div class="card fcard">
      <div class="card-title"><h2>Výchozí revize – protokol</h2><span class="sub">nový komín · na formuláři revizního technika</span></div>
      ${obj.chimneys.length > 1 ? row('Komín', html`<div class="chips">${obj.chimneys.map((k) => chipOne('protocolChimneyId', k.id, k.label, d.protocolChimneyId))}</div>`) : ''}
      ${R.purpose()}
      ${row('Spotřebič – značka/typ', html`<div class="inline">${inp(`${q}.brand`, p.brand, { ph: 'značka / typ', w: '280px' })}${inp(`${q}.kw`, p.kw, { ph: 'kW', mode: 'decimal', w: '90px' })}<span class="sub">kW</span></div>`)}
      ${row('Druh paliva', html`<div class="chips">${['dřevo', 'uhlí', 'pelety', 'zemní plyn', 'propan (LPG)', 'topný olej'].map((x) => chipOne(`${q}.fuelText`, x, x, p.fuelText))}</div><div style="margin-top:8px">${inp(`${q}.fuelText`, p.fuelText, { ph: 'nebo napiš', w: '280px' })}</div>`)}
      ${row('Umístění spotřebiče / patro', inp(`${q}.placementText`, p.placementText, { ph: 'např. 1. NP, obývací pokoj' }))}
      ${row('Kouřovod', html`<div class="chips">${[...P_FLUES, 'jiný'].map((x) => chipOne(`${q}.flue.material`, x, x, p.flue.material))}${p.flue.material === 'jiný' ? inp(`${q}.flue.materialOther`, p.flue.materialOther, { ph: 'jaký', w: '200px' }) : ''}</div>
        <div class="inline" style="margin-top:8px">${inp(`${q}.flue.diameterCm`, p.flue.diameterCm, { ph: 'průměr cm', mode: 'decimal', w: '120px' })}${inp(`${q}.flue.length`, p.flue.length, { ph: 'délka m', mode: 'decimal', w: '110px' })}</div>
        <div class="inline" style="margin-top:8px">${[['e90', '90°'], ['e45', '45°'], ['flex', 'flexi']].map(([key, l]) => html`<span class="counter"><button type="button" data-inc="${q}.flue.elbows.${key}|-1" aria-label="ubrat">−</button><b>${e[key] || 0}× ${l}</b><button type="button" data-inc="${q}.flue.elbows.${key}|1" aria-label="přidat">+</button></span>`)}
        ${chipBool(`${q}.flue.elbows.none`, e.none, 'bez kolen')}<span class="sub">${elbowsText(e)}</span></div>`)}
      ${row('Výšky a vložka', html`<div class="inline"><span class="sub">stavební</span>${inp(`${q}.buildHeight`, p.buildHeight, { ph: 'm', mode: 'decimal', w: '90px' })}<span class="sub">účinná</span>${inp(`${q}.effHeight`, p.effHeight, { ph: 'm', mode: 'decimal', w: '90px' })}<span class="sub">průměr vložky</span>${inp(`${q}.linerDiameterCm`, p.linerDiameterCm, { ph: 'cm', mode: 'decimal', w: '90px' })}<span class="sub">cm</span></div>`)}
      ${R.liner()}
      ${row('Čištění komína se provádí', html`<div class="chips">${CLEANING.map((x) => chipMany(`${q}.cleaning`, x, x, p.cleaning))}</div>`)}
      ${R.opening()}${R.plastered()}${R.manufacturer()}${R.contractor()}
      ${row('Popis stavby', html`<div class="chips">${['rodinný dům', 'novostavba RD', 'bytový dům', 'chata / chalupa', 'provozovna'].map((x) => chipOne(`${q}.building`, x, x, p.building))}</div><div style="margin-top:8px">${inp(`${q}.building`, p.building, { ph: 'nebo napiš', w: '280px' })}</div>`)}
      ${row('Typ střechy', html`<div class="inline">${ROOFS.map((x) => chipOne(`${q}.roof`, x, x, p.roof))}${p.roof === 'jiná' ? inp(`${q}.roofOther`, p.roofOther, { ph: 'jaká', w: '200px' }) : ''}</div>`)}
      ${R.distance()}
      ${row('Přívod vzduchu je zajištěn z', html`<div class="chips">${one(`${q}.airSupply`, 'air', AIR_SUPPLY, p.airSupply)}</div>`)}
      ${R.fan()}
      ${row('Závady neodstraněné na místě', html`<div class="chips">${DEFECTS.map(([v, l]) => chipMany(`${q}.defects`, v, l, p.defects))}</div><div style="margin-top:8px">${inp(`${q}.defectOther`, p.defectOther, { ph: 'jiná závada – dopiš' })}</div>`)}
    </div>
    ${photoCard(d, 'Fotky se přidají do protokolu pro technika.', true)}
    <div style="display:flex;justify-content:flex-end;margin-top:14px"><button class="btn primary" data-act="next">Pokračovat na platbu ›</button></div>
  `);
  wire(box, ctx, () => stepProtocol(box, ctx));
  wirePhotos(box, d, () => stepProtocol(box, ctx));
  box.querySelector('[data-act="next"]').addEventListener('click', () => goStep(ctx, 'platba'));
}

// ---------- 2) Platba ----------
function stepPayment(box, ctx) {
  const { d } = ctx;
  if (['namiste', 'karta'].includes(d.payment.method) && !d.vs && !d.no) { reserveNumber(d).then(() => saveDraft(d)).then(() => stepPayment(box, ctx)); return; }
  const s = settings();
  const total = paymentTotal(d.payment.items);
  const qrText = ['qr', 'namiste'].includes(d.payment.method) && d.vs ? spdString({ account: s.firma.ucet, amount: total, vs: d.vs, message: `Kominictvi ${d.no}` }) : null;
  box.innerHTML = String(html`
    <div class="grid c2" style="align-items:start">
      <div class="card">
        <div class="card-title"><h2>Položky</h2><span class="big-total">${fmtMoney(total)}</span></div>
        ${d.kind === 'doklad' ? html`<label class="field" style="margin-bottom:10px"><span>Účel platby</span>${inp('purpose', d.purpose, { ph: 'např. frézování komínového průduchu' })}</label>` : ''}
        ${d.payment.items.map((it, i) => html`
          <div class="pitem">
            <div class="inline">${inp(`payment.items.${i}.label`, it.label, { w: '100%' })}<button class="btn small" data-del-item="${i}" aria-label="Odebrat položku">✕</button></div>
            <div class="inline" style="margin-top:6px">
              ${inp(`payment.items.${i}.qty`, it.qty, { mode: 'decimal', w: '80px' })}<span class="sub">${it.unit} ×</span>${inp(`payment.items.${i}.price`, it.price, { mode: 'numeric', w: '110px' })}<span class="sub">Kč</span>
              ${/kontrola a čištění/i.test(it.label) ? html`<span class="chips">${s.cenik.kontrola.map((c) => html`<button type="button" class="chip ${Number(it.price) === c ? 'on' : ''}" data-price="${i}|${c}">${c}</button>`)}</span>` : ''}
            </div>
          </div>`)}
        <div class="chips" style="margin-top:10px">
          <button class="chip" data-add-item="kamera">+ prohlídka kamerou</button>
          <button class="chip" data-add-item="frezovani">+ frézování (m)</button>
          <button class="chip" data-add-item="jine">+ jiná položka</button>
        </div>
      </div>
      <div class="card">
        <h2 style="margin-bottom:10px">Způsob platby</h2>
        <div class="paymethods">
          ${Object.entries(METHODS).map(([k, l]) => html`<button class="paym ${d.payment.method === k ? 'on' : ''}" data-method="${k}">${l}</button>`)}
        </div>
        ${['qr', 'namiste'].includes(d.payment.method) ? html`
          <div class="qrbox">
            ${qrText ? raw(qrSvg(qrText, 230)) : html`<div class="note-box">${s.firma.ucet ? 'Číslo účtu nemá správný tvar (např. 2001234567/2010).' : 'QR kód půjde vytvořit, až doplníš číslo účtu v Nastavení → Firma a já.'}</div>`}
            <div><b style="font-size:24px;font-family:var(--head)">${fmtMoney(total)}</b><br><span class="sub">VS ${d.vs || '—'} · zaplatí hotově, nebo naskenuje QR v bankovní aplikaci</span></div>
          </div>
          <button class="chip ${d.payment.paid ? 'on' : ''}" data-set="payment.paid" data-v="${JSON.stringify(!d.payment.paid)}" style="margin-top:10px">${d.payment.paid ? '✓ Zaplaceno' : 'Označit jako zaplaceno'}</button>` : ''}

        ${d.payment.method === 'karta' ? html`
          <div class="cardpay">
            <div class="cardpay-amount">${fmtMoney(total)}</div>
            <ol class="steps-list">
              <li>Na iPhonu otevři <b>SumUp</b> a naťukej <b>${fmtMoney(total)}</b>.</li>
              <li>Zákazník přiloží kartu (nebo telefon, hodinky) k iPhonu.</li>
              <li>Až SumUp ukáže, že platba proběhla, ťukni sem:</li>
            </ol>
            <button class="btn ${d.payment.paid ? 'primary' : ''} big" data-set="payment.paid" data-v="${JSON.stringify(!d.payment.paid)}">${d.payment.paid ? '✓ Zaplaceno kartou' : 'Zaplaceno kartou'}</button>
            ${d.payment.paid ? '' : html`<p class="sub" style="margin:8px 0 0">Když platba neprojde, zvol jiný způsob platby.</p>`}
          </div>` : ''}
        ${['namiste', 'karta'].includes(d.payment.method) ? (() => { const es = eetSettings(); return es.zapnuto
          ? html`<p class="sub eet-hint">EET: tržba se po dokončení sama zaeviduje${es.prostredi === 'playground' ? ' (zkušební server)' : es.overeni ? ' (ověřovací mód – neeviduje se)' : ''}.</p>`
          : html`<p class="sub eet-hint">EET není zapnuté – <a href="#nastaveni-eet">Nastavení → EET</a>.</p>`; })() : ''}
        ${d.payment.method === 'faktura' ? html`<p class="sub">Zákazník nic nepodepisuje. Faktura se připraví ve Financích (etapa 6) a pošle se se zprávou.</p>` : ''}
      </div>
    </div>
    <div style="display:flex;justify-content:space-between;margin-top:14px">
      ${d.kind !== 'doklad' ? html`<button class="btn" data-act="back">‹ Zpět na zprávu</button>` : html`<span></span>`}
      <button class="btn primary" data-act="next" ${d.payment.method && !(d.payment.method === 'karta' && !d.payment.paid) ? '' : 'disabled'}>Pokračovat k podpisu ›</button>
    </div>
  `);
  const redraw = () => stepPayment(box, ctx);
  const { keep } = wire(box, ctx, redraw);
  // celková částka se přepočítá hned, bez překreslení
  box.querySelectorAll('[data-bind^="payment.items"]').forEach((i) => i.addEventListener('input', () => {
    const tot = d.payment.items.reduce((s2, it) => s2 + (Number(String(it.qty).replace(',', '.')) || 0) * (Number(String(it.price).replace(',', '.')) || 0), 0);
    box.querySelector('.big-total').textContent = fmtMoney(tot);
  }));
  box.querySelectorAll('[data-price]').forEach((b) => b.addEventListener('click', async () => {
    const [i, c] = b.dataset.price.split('|').map(Number); d.payment.items[i].price = c; await saveDraft(d); keep();
  }));
  box.querySelectorAll('[data-del-item]').forEach((b) => b.addEventListener('click', async () => { d.payment.items.splice(Number(b.dataset.delItem), 1); await saveDraft(d); keep(); }));
  box.querySelectorAll('[data-add-item]').forEach((b) => b.addEventListener('click', async () => {
    const t = b.dataset.addItem;
    d.payment.items.push(t === 'kamera' ? { id: uid('i_'), label: 'Prohlídka inspekční kamerou', qty: 1, unit: 'ks', price: s.cenik.kamera || 0 }
      : t === 'frezovani' ? { id: uid('i_'), label: 'Frézování komínového průduchu', qty: 1, unit: 'm', price: s.cenik.frezovaniZaMetr }
        : { id: uid('i_'), label: 'Jiná práce', qty: 1, unit: 'ks', price: 0 });
    await saveDraft(d); keep();
  }));
  box.querySelectorAll('[data-method]').forEach((b) => b.addEventListener('click', async () => {
    d.payment.method = b.dataset.method;
    d.payment.paid = false;
    if (['namiste', 'karta'].includes(d.payment.method)) await reserveNumber(d);
    await saveDraft(d); keep();
  }));
  box.querySelector('[data-act="back"]')?.addEventListener('click', () => goStep(ctx, 'formular'));
  box.querySelector('[data-act="next"]').addEventListener('click', () => {
    d.payment.items.forEach((it) => { it.qty = Number(String(it.qty).replace(',', '.')) || 0; it.price = Number(String(it.price).replace(',', '.')) || 0; });
    goStep(ctx, 'podpis');
  });
}

// ---------- 3) Kontrola a podpis ----------
function stepSign(box, ctx) {
  const { d, customer } = ctx;
  const gaps = d.kind === 'doklad' ? (d.payment.method ? [] : ['způsob platby']) : missing(d, customer);
  const needsSign = d.payment.method !== 'faktura';
  const total = paymentTotal(d.payment.items);
  const warns = d.kind === 'zprava' ? warnings(d) : [];
  const rev = hasRevize(d);
  if (rev) {
    const miss = photoChecklist(d.photos).filter((x) => !x.ok).map((x) => x.label);
    if (miss.length) warns.unshift({ text: `Fotky pro revizního technika chybí: ${miss.join(', ')}. Bez kompletní fotodokumentace revizi nepřevezme.` });
  }
  box.innerHTML = String(html`
    ${gaps.length ? html`<div class="card warnbox">
      <h3>Než to zákazník podepíše – chybí:</h3>
      <ul>${gaps.map((g) => html`<li>${g}</li>`)}</ul>
      <div style="display:flex;gap:10px"><button class="btn" data-act="fix">Doplnit</button><span class="sub" style="align-self:center">nebo pokračuj, pokud to tak má být</span></div>
    </div>` : html`<div class="note-box ok-box" style="margin-bottom:12px">✓ Vše vyplněno.</div>`}
    ${warns.length ? html`<div class="card warnbox soft-warn">
      <h3>Zkontroluj, jestli to tak má být:</h3>
      <ul>${warns.map((w) => html`<li>${w.text} ${w.action ? html`<button class="btn small soft" data-warn="${w.action}">${w.label}</button>` : ''}</li>`)}</ul>
    </div>` : ''}
    <div class="grid c2" style="align-items:start">
      <div class="card">
        <h3 style="margin-bottom:8px">Souhrn</h3>
        ${rev ? html`<div class="kv"><span>Výchozí revize</span><b>${label(PURPOSES, effectiveProtocol(d).purpose) || '— určení nevybráno —'}<br><span class="sub">${effectiveProtocol(d).brand} · ${(d.photos || []).length} fotek</span></b></div>` : ''}
        ${d.chimneys.map((k, i) => html`<div class="kv"><span>${d.chimneys.length > 1 ? `${i + 1}) ` : ''}${k.label}</span><span><b>${label(CONCLUSIONS, k.conclusion) || '— závěr nevybrán —'}</b><br><span class="sub">${FUEL_LABEL[k.fuel]} · ${k.appliances.map((a) => (a.kind === 'jiný' ? a.kindOther : a.kind)).join(' + ')}</span></span></div>`)}
        <div class="kv"><span>Platba</span><b>${fmtMoney(total)} · ${METHOD_LABEL[d.payment.method] || '—'}</b></div>
      </div>
      <div class="card">
        ${needsSign ? html`
          <div class="card-title"><h3>Podpis zákazníka</h3>${d.signature ? html`<button class="btn small" data-act="clear">Smazat</button>` : ''}</div>
          <button type="button" class="sig-tile" data-act="sign">${d.signature ? html`<img src="${d.signature}" alt="Podpis zákazníka">` : html`<span><span class="big-hint">Ťukni a podepiš</span><br>otevře se velké pole přes celou obrazovku</span>`}</button>
          <p class="sub" style="margin:6px 0 0">${displayName(customer)} podepisuje příjmový doklad (platbu ${fmtMoney(total)}).</p>`
        : html`<h3>Bez podpisu zákazníka</h3><p class="sub">Při platbě fakturou zákazník nic nepodepisuje. Na zprávě bude jen tvoje razítko a podpis.</p>`}
        ${rev ? html`
          <div class="card-title" style="margin-top:14px"><h3>Podpis pod protokolem</h3>${d.protocolSignature ? html`<button class="btn small" data-act="clear-proto">Smazat</button>` : ''}</div>
          <button type="button" class="sig-tile" data-act="sign-proto">${d.protocolSignature ? html`<img src="${d.protocolSignature}" alt="Podpis objednavatele pod protokolem">` : html`<span><span class="big-hint">Ťukni a podepiš protokol</span><br>souhlas s předáním údajů reviznímu technikovi</span>`}</button>
          <p class="sub" style="margin:6px 0 0">Bez podpisu objednavatele technik protokol nepřevezme.</p>` : ''}
      </div>
    </div>
    <div style="display:flex;justify-content:space-between;margin-top:14px">
      <button class="btn" data-act="back">‹ Zpět na platbu</button>
      <button class="btn primary" data-act="finish">${icon('check')} Dokončit a vytvořit ${{ doklad: 'doklad', protokol: 'protokol' }[d.kind] || (d.revize ? 'zprávu a protokol' : 'zprávu')}</button>
    </div>
  `);
  if (needsSign) {
    box.querySelector('[data-act="sign"]').addEventListener('click', async () => {
      const png = await signSheet({ title: `Podpis – ${displayName(customer)}`, sub: `Podepisuje příjmový doklad (platbu ${fmtMoney(total)}). Podpis se sám zmenší do dokladu.` });
      if (!png) return;
      d.signature = png; await saveDraft(d); stepSign(box, ctx);
    });
    box.querySelector('[data-act="clear"]')?.addEventListener('click', async () => { d.signature = null; await saveDraft(d); stepSign(box, ctx); });
  }
  box.querySelector('[data-act="sign-proto"]')?.addEventListener('click', async () => {
    const png = await signSheet({ title: `Podpis pod protokolem – ${displayName(customer)}`, sub: 'Objednavatel souhlasí s předáním informací reviznímu technikovi, který revizi vystaví a předá objednavateli.' });
    if (!png) return;
    d.protocolSignature = png; await saveDraft(d); stepSign(box, ctx);
  });
  box.querySelector('[data-act="clear-proto"]')?.addEventListener('click', async () => { d.protocolSignature = null; await saveDraft(d); stepSign(box, ctx); });
  box.querySelector('[data-act="fix"]')?.addEventListener('click', () => goStep(ctx, d.kind === 'doklad' ? 'platba' : 'formular'));
  box.querySelectorAll('[data-warn]').forEach((btn) => btn.addEventListener('click', async () => {
    if (btn.dataset.warn === 'revnote') { d.site = d.site || {}; d.site.notes = [...(d.site.notes || []), REVISION_NOTE]; await saveDraft(d); toast('Poznámka přidána'); stepSign(box, ctx); }
  }));
  box.querySelector('[data-act="back"]').addEventListener('click', () => goStep(ctx, 'platba'));
  box.querySelector('[data-act="finish"]').addEventListener('click', async (e) => {
    if (needsSign && !d.signature) {
      const ok = await modal({ title: 'Bez podpisu zákazníka?', body: '<p>Zákazník se zatím nepodepsal. Chceš dokončit i tak?</p>', actions: [{ label: 'Zpět k podpisu', value: false }, { label: 'Dokončit bez podpisu', value: true, kind: 'primary' }] });
      if (!ok) return;
    }
    if (rev && !d.protocolSignature) {
      const ok = await modal({ title: 'Protokol bez podpisu?', body: '<p>Objednavatel ještě nepodepsal protokol. Revizní technik převezme jen podepsaný protokol.</p>', actions: [{ label: 'Zpět k podpisu', value: false }, { label: 'Dokončit i tak', value: true, kind: 'primary' }] });
      if (!ok) return;
    }
    e.target.disabled = true;
    e.target.textContent = ['namiste', 'karta'].includes(d.payment.method) && eetSettings().zapnuto ? 'Vytvářím PDF a eviduji tržbu…' : 'Vytvářím PDF…';
    try {
      const doc = await finalize(d, buildVisitPdf);
      ctx.d = doc; ctx.customer = await get('customers', doc.customerId);
      ctx.d.step = 'hotovo';
      draw(ctx);
      toast(`Hotovo – č. ${doc.no}`);
    } catch (err) {
      console.error(err);
      e.target.disabled = false; e.target.textContent = 'Zkusit znovu';
      toast(`PDF se nepodařilo vytvořit: ${err.message}`);
    }
  });
}

// ---------- 4) Hotovo – odeslání ----------
function stepDone(box, ctx) {
  const { d, customer } = ctx;
  const pref = customer.delivery;
  const btn = (how, text, ic) => html`<button class="btn ${pref === how ? 'primary' : ''} big" data-share="${how}">${ic ? icon(ic) : ''}${text}</button>`;
  box.innerHTML = String(html`
    <div class="card done-card">
      <div class="done-head">
        <span class="done-check">${icon('check')}</span>
        <div><h2>${{ doklad: 'Doklad', protokol: 'Protokol' }[d.kind] || 'Zpráva'} č. ${d.no}</h2><span class="sub">${fmtDate(parseIso(d.date))} · ${fmtMoney(paymentTotal(d.payment.items))} · ${METHODS[d.payment.method]}</span></div>
      </div>
      <p class="sub">Odeslat zákazníkovi: otevře se nabídka Sdílet, kde vybereš WhatsApp, Mail nebo Tisk. Text zprávy se přiloží sám.${hasHelper() && customer.email ? ' E-mail odejde rovnou z KominictviJK@gmail.com.' : ''}</p>
      <div class="share-row">
        ${btn('whatsapp', 'WhatsApp')}
        ${btn('email', 'E-mail')}
        ${btn('tisk', 'Tisk')}
        <button class="btn big soft" data-act="preview">Náhled PDF</button>
      </div>
      ${customer.phones?.[0] ? html`<p class="sub">Telefon: ${customer.phones[0]}${customer.email ? ` · e-mail: ${customer.email}` : ''}</p>` : ''}
    </div>
    ${hasRevize(d) ? (() => {
      const t = settings().revize || {};
      const last = (d.techSent || []).at(-1);
      return html`<div class="card" style="margin-top:12px">
        <div class="card-title"><h3>Revizní technik</h3><span class="sub">${t.technik || html`<a href="#nastaveni-revize">doplň v Nastavení → Výchozí revize</a>`}${t.email ? ` · ${t.email}` : ''}</span></div>
        <p class="sub" style="margin:0 0 10px">Protokol podepsaný objednavatelem s fotodokumentací (${(d.photos || []).length} fotek)${d.kind === 'zprava' ? ' a zpráva o kontrole a čištění' : ''}. ${last ? html`<b>Odesláno ${fmtDate(new Date(last.at))} (${last.how}).</b>` : 'Zatím neodesláno.'}</p>
        <div class="share-row">
          <button class="btn big ${last ? '' : 'primary'}" data-tech="email" ${hasHelper() && t.email ? '' : 'disabled'}>E-mailem technikovi</button>
          <button class="btn big" data-tech="share">WhatsApp / Sdílet</button>
          <button class="btn big soft" data-act="proto-preview">Náhled protokolu</button>
        </div>
        ${hasHelper() && t.email ? '' : html`<p class="sub" style="margin:8px 0 0">${t.email ? 'E-mail rovnou z aplikace jde po nastavení pomocníka Google.' : 'E-mail technika doplň v Nastavení → Výchozí revize.'}</p>`}
      </div>`;
    })() : ''}
    <div id="eet-state"></div>
    <div id="preview"></div>
    <div style="display:flex;justify-content:space-between;margin-top:14px">
      <span style="display:flex;gap:8px"><a class="btn" href="#karta-${customer.id}">Karta zákazníka</a><button class="btn" data-act="edit">Upravit ${{ doklad: 'doklad', protokol: 'protokol' }[d.kind] || 'zprávu'}</button></span>
      <a class="btn dark" href="#dnes">Zpět na Dnes ›</a>
    </div>
  `);
  box.querySelectorAll('[data-share]').forEach((b) => b.addEventListener('click', async () => {
    const ok = await shareDocument(d, customer, b.dataset.share);
    if (ok) { d.sent = [...(d.sent || []), { how: b.dataset.share, at: new Date().toISOString() }]; await saveDraft(d); }
  }));
  renderEetState(box.querySelector('#eet-state'), d);
  box.querySelectorAll('[data-tech]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      const how = await sendToTechnician(d, customer, b.dataset.tech);
      if (how) { d.techSent = [...(d.techSent || []), { how, at: new Date().toISOString() }]; }
      await saveDraft(d);
      if (how) { toast('Podklady technikovi odeslány'); stepDone(box, ctx); }
    } catch (err) { toast(err.message); } finally { b.disabled = false; }
  }));
  box.querySelector('[data-act="proto-preview"]')?.addEventListener('click', async () => {
    if (!d.protocolPdf) { const { buildProtocolPdf } = await import('../pdf.js'); d.protocolPdf = await buildProtocolPdf(d, customer, settings()); await saveDraft(d); }
    openPdfViewer(d.protocolPdf, `Protokol – revize ${d.no}`);
  });
  box.querySelector('[data-act="edit"]').addEventListener('click', async () => {
    if (await reopenDoc(d)) { ctx.d = await get('documents', d.id); draw(ctx); }
  });
  box.querySelector('[data-act="preview"]').addEventListener('click', () => {
    openPdfViewer(d.pdf, `${{ doklad: 'Doklad', protokol: 'Protokol' }[d.kind] || 'Zpráva'} č. ${d.no}`);
  });
}


// Stav evidence tržby (EET) u dokončeného dokladu
export async function renderEetState(el, d) {
  if (!el) return;
  const st = await docEetState(d.id);
  if (!st) { el.innerHTML = ''; return; }
  const cls = { ok: 'ok-box', overeno: 'ok-box', pending: '', error: 'bad-box' }[st.state] || '';
  const last = st.recs.at(-1);
  el.innerHTML = String(html`<div class="note-box eet-box ${cls}">
    <b>EET: ${STATE_LABEL[st.state]}</b>
    ${st.state === 'ok' ? html`<span class="sub">POK ${st.pok}${st.test ? ' · zkušební server (neplatí)' : ''}</span>` : ''}
    ${st.state === 'pending' ? html`<span class="sub">${st.error || 'odešle se samo'} – aplikace to zkouší znovu každou minutu, zákon dává 48 hodin.</span>` : ''}
    ${st.state === 'error' ? html`<span class="sub">${st.error}</span>` : ''}
    ${last?.varovani?.length ? html`<span class="sub">${last.varovani.join(' · ')}</span>` : ''}
    <span class="grow"></span>
    ${['pending', 'error'].includes(st.state) ? html`<button class="btn small" data-eet-retry>Odeslat znovu</button>` : ''}
  </div>`);
  el.querySelector('[data-eet-retry]')?.addEventListener('click', async (e) => {
    e.target.disabled = true; e.target.textContent = 'Odesílám…';
    for (const r of st.recs.filter((x) => ['pending', 'error'].includes(x.state))) await retryRecord(r.id);
    renderEetState(el, d);
  });
}
