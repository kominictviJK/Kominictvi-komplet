// Cenová nabídka – položky Práce / Materiál / Doprava, přirážka „jen pro tebe“, fotky, PDF a odeslání
import { get, put, del, uid } from '../db.js';
import { openPdfViewer } from '../pdfview.js';
import { settings } from '../settings.js';
import { displayName, salutation } from '../customers.js';
import { createOffer, numberOffer, offerTotals, customerUnitPrice } from '../finance.js';
import { createInquiry, updateInquiry, KIND_LABEL } from '../planning.js';
import { buildOfferPdf } from '../pdf.js';
import { podpis, sendOut } from '../share.js';
import { pickCustomer, photoData } from './finance.js';
import { hasAi, readReceipt } from '../ai.js';
import { html, toast, modal, parseIso, fmtDate, fmtMoney } from '../ui.js';

const GROUPS = [['prace', 'Práce'], ['material', 'Materiál'], ['doprava', 'Doprava']];

export async function render(el, { args, go }) {
  if (args[0] === 'nova') {
    // #nabidka-nova (vybrat zákazníka) nebo #nabidka-nova-<id zákazníka> (z karty)
    const c = args[1] ? await get('customers', args[1]) : await pickCustomer('Nabídka pro');
    if (!c) { go('poptavky/nabidky'); return; }
    const o = await startOffer({ customer: c });
    go(`nabidka/${o.id}`);
    return;
  }
  const o = await get('offers', args[0]);
  if (!o) { el.innerHTML = String(html`<div class="card empty">Nabídka nenalezena.</div>`); return; }
  const c = await get('customers', o.customerId);
  draw(el, o, c, go);
}

function draw(el, o, c, go) {
  const s = settings();
  const t = offerTotals(o);
  const save = () => put('offers', { ...o, pdf: null, updatedAt: new Date().toISOString() });
  el.innerHTML = String(html`
    <div class="page-head">
      <a class="btn small" href="#poptavky-prace">‹ Práce a nabídky</a>
      <h1>Nabídka ${o.no || '(koncept)'}</h1>
      <a class="sub" href="#karta-${c.id}">${displayName(c)} ›</a>
      <span class="grow"></span>
      ${!o.no ? html`<button class="btn small" data-act="drop">Smazat koncept</button>` : ''}
      <button class="btn soft" data-act="preview">Náhled PDF</button>
      <button class="btn primary" data-act="send">Odeslat</button>
    </div>
    <div class="grid split" style="grid-template-columns:minmax(0,1fr) 320px;align-items:start">
      <div>
        <div class="card">
          <label class="field"><span>Předmět nabídky</span><input class="input" id="o-subject" value="${o.subject}" placeholder="např. Vložkování komínu nerezovou vložkou Ø 150 mm"></label>
          <label class="field" style="margin-top:10px"><span>Popis (co nabídka zahrnuje)</span><textarea id="o-desc" rows="3" placeholder="Na základě prohlídky inspekční kamerou navrhuji…">${o.description}</textarea></label>
        </div>
        ${GROUPS.map(([g, label]) => html`
          <div class="card">
            <div class="card-title"><h3>${label}</h3><span class="sub" data-sum="${g}">${fmtMoney(g === 'material' ? t.material : g === 'doprava' ? t.doprava : t.prace)}${g === 'material' && t.materialNakup ? ` (nákup ${fmtMoney(t.materialNakup)})` : ''}</span></div>
            ${o.items.map((it, i) => (it.group !== g ? '' : html`
              <div class="pitem">
                <div class="inline"><input class="input" data-it="${i}.label" value="${it.label}" style="flex:1 1 auto"><button class="btn small" data-del="${i}" aria-label="Odebrat">✕</button></div>
                <div class="inline" style="margin-top:6px">
                  <input class="input" data-it="${i}.qty" value="${it.qty}" inputmode="decimal" style="width:80px"><input class="input" data-it="${i}.unit" value="${it.unit}" style="width:90px"><span class="sub">×</span>
                  <input class="input" data-it="${i}.price" value="${it.price}" inputmode="decimal" style="width:120px"><span class="sub" data-cu="${i}">Kč${g === 'material' ? ` nákup → zákazník ${fmtMoney(customerUnitPrice(o, it))}/j.` : ''}</span>
                </div>
              </div>`))}
            <div class="chips" style="margin-top:8px">
              ${g === 'prace' ? html`<button class="chip" data-add="prace|Práce celkem (paušál)|1|paušál|0">+ paušál za práci</button><button class="chip" data-add="prace|Frézování komínového průduchu|1|m|${s.cenik.frezovaniZaMetr}">+ frézování (m)</button><button class="chip" data-add="prace|Jiná práce|1|ks|0">+ jiná práce</button>` : ''}
              ${g === 'material' ? html`<button class="chip" data-add="material|Materiál|1|ks|0">+ položka materiálu</button><label class="chip">+ načíst fakturu za materiál (foto)<input type="file" accept="image/*" capture="environment" id="mat-photo" hidden></label>` : ''}
              ${g === 'doprava' ? html`<button class="chip" data-add="doprava|Doprava Šternberk a zpět|0|km|${s.cenik.dopravaZaKm}">+ doprava (km × ${s.cenik.dopravaZaKm} Kč)</button>` : ''}
            </div>
            ${g === 'material' && o.materialInvoice ? html`<p class="sub" style="margin-bottom:0">Faktura za materiál je přiložená – položky z ní načetla AI jako nákupní ceny, zkontroluj je. Zapsat ji i do nákladů můžeš ve Financích → Náklady.</p>` : ''}
          </div>`)}
        <div class="card">
          <div class="card-title"><h3>Fotodokumentace</h3><span class="sub">až 3 fotky do PDF</span></div>
          <div style="display:flex;gap:10px;flex-wrap:wrap">${o.photos.map((p, i) => html`<span class="ph"><img src="${p}" alt="Foto ${i + 1}"><button class="btn small" data-delph="${i}" aria-label="Odebrat fotku">✕</button></span>`)}
            ${o.photos.length < 3 ? html`<label class="btn soft">+ Přidat fotku<input type="file" accept="image/*" id="o-photo" hidden></label>` : ''}</div>
        </div>
      </div>
      <div>
        <div class="card kpi dark"><span class="label">Celková cena pro zákazníka</span><span class="big" data-total>${fmtMoney(t.total)}</span><span class="sub">${s.firma.dph} · platnost do ${fmtDate(parseIso(o.validUntil))}</span></div>
        <div class="card pocket">
          <h3>Jen pro tebe</h3>
          <label class="field"><span>Přirážka na materiál (%)</span><input class="input" id="o-markup" value="${o.markupPct}" inputmode="decimal"></label>
          <div class="kv"><span>Práce</span><b data-p="prace">${fmtMoney(t.prace)}</b></div>
          <div class="kv"><span>Doprava</span><b data-p="doprava">${fmtMoney(t.doprava)}</b></div>
          <div class="kv"><span>Přirážka na materiálu</span><b data-p="prirazka">${fmtMoney(t.prirazka)}</b></div>
          <div class="kv"><span><b>V kapse</b></span><b data-p="vKapse" style="font-size:20px;color:var(--ok)">${fmtMoney(t.vKapse)}</b></div>
          <p class="sub" style="font-size:12px;margin-bottom:0">Přirážka se v nabídce pro zákazníka nezobrazuje – materiál má rovnou vyšší jednotkovou cenu.</p>
        </div>
        <div class="card">
          <h3 style="margin-bottom:8px">Stav nabídky</h3>
          <div class="chips">${[['draft', 'koncept'], ['sent', 'odesláno'], ['accepted', 'přijato'], ['rejected', 'odmítnuto']].map(([k, l]) => html`<button class="chip ${o.status === k ? 'on' : ''}" data-status="${k}">${l}</button>`)}</div>
          ${o.status === 'accepted' ? html`<p class="sub">Zakázka je v Poptávky → Práce a nabídky → ③ Domluveno, odtud ji naplánuješ. Po práci v návštěvě zvol „Doklad podle nabídky“.</p>` : ''}
          <label class="field" style="margin-top:10px"><span>Platnost do</span><input class="input" type="date" id="o-valid" value="${o.validUntil}"></label>
        </div>
      </div>
    </div>`);
  const redraw = () => { const y = el.scrollTop; draw(el, o, c, go); el.scrollTop = y; };
  const setIt = (path, v) => { const [i, k] = path.split('.'); o.items[Number(i)][k] = ['qty', 'price'].includes(k) ? (Number(String(v).replace(',', '.')) || 0) : v; };
  // součty se přepočítají bez překreslení (aby se neztratil kurzor v dalším políčku)
  const refresh = () => {
    const x = offerTotals(o);
    el.querySelector('[data-total]').textContent = fmtMoney(x.total);
    for (const k of ['prace', 'doprava', 'prirazka', 'vKapse']) el.querySelector(`[data-p="${k}"]`).textContent = fmtMoney(x[k]);
    el.querySelector('[data-sum="prace"]').textContent = fmtMoney(x.prace);
    el.querySelector('[data-sum="doprava"]').textContent = fmtMoney(x.doprava);
    el.querySelector('[data-sum="material"]').textContent = `${fmtMoney(x.material)}${x.materialNakup ? ` (nákup ${fmtMoney(x.materialNakup)})` : ''}`;
    o.items.forEach((it, i) => { const sp = el.querySelector(`[data-cu="${i}"]`); if (sp && it.group === 'material') sp.textContent = `Kč nákup → zákazník ${fmtMoney(customerUnitPrice(o, it))}/j.`; });
  };
  el.querySelectorAll('[data-it]').forEach((inp) => {
    inp.addEventListener('input', () => { setIt(inp.dataset.it, inp.value); save(); refresh(); });
  });
  el.querySelector('#o-subject').addEventListener('input', (e) => { o.subject = e.target.value; save(); });
  el.querySelector('#o-desc').addEventListener('input', (e) => { o.description = e.target.value; save(); });
  el.querySelector('#o-markup').addEventListener('input', (e) => { o.markupPct = Number(e.target.value.replace(',', '.')) || 0; save(); refresh(); });
  el.querySelector('#o-valid').addEventListener('change', (e) => { o.validUntil = e.target.value; save(); });
  el.querySelectorAll('[data-add]').forEach((b) => b.addEventListener('click', async () => {
    const [group, label, qty, unit, price] = b.dataset.add.split('|');
    o.items.push({ id: uid('i_'), group, label, qty: Number(qty), unit, price: Number(price) });
    await save(); redraw();
  }));
  el.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => { o.items.splice(Number(b.dataset.del), 1); await save(); redraw(); }));
  el.querySelectorAll('[data-delph]').forEach((b) => b.addEventListener('click', async () => { o.photos.splice(Number(b.dataset.delph), 1); await save(); redraw(); }));
  el.querySelector('#o-photo')?.addEventListener('change', async (e) => { const f = e.target.files?.[0]; if (!f) return; o.photos.push(await photoData(f)); await save(); redraw(); });
  el.querySelector('#mat-photo')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    o.materialInvoice = await photoData(f); await save();
    if (!hasAi()) { toast('Faktura za materiál přiložena'); redraw(); return; }
    toast('Čtu fakturu za materiál…');
    try {
      const r = await readReceipt(o.materialInvoice);
      const items = (r.items || []).filter((i) => i.label && Number(i.price) > 0);
      items.forEach((i) => o.items.push({ id: uid('i_'), group: 'material', label: i.label, qty: Number(i.qty) || 1, unit: i.unit || 'ks', price: Math.round(Number(i.price) * 100) / 100 }));
      await save();
      toast(items.length ? `Načteno ${items.length} položek materiálu (nákupní ceny, přirážka se přičte sama)` : 'Položky se nepodařilo přečíst – doplň ručně');
    } catch (err) { toast(err.message); }
    redraw();
  });
  el.querySelectorAll('[data-status]').forEach((b) => b.addEventListener('click', async () => {
    await save();
    Object.assign(o, await setOfferStatus(o, b.dataset.status));
    redraw();
  }));
  const makePdf = async () => {
    await numberOffer(o);
    const pdf = await buildOfferPdf(o, c, settings());
    o.pdf = pdf;
    await put('offers', o);
    return pdf;
  };
  el.querySelector('[data-act="drop"]')?.addEventListener('click', async () => {
    const ok = await modal({ title: 'Smazat koncept nabídky?', body: '<p>Nabídka ještě nemá číslo, nic se nepřečísluje.</p>', actions: [{ label: 'Zrušit', value: false }, { label: 'Smazat', value: true, kind: 'danger' }] });
    if (!ok) return;
    await dropOffer(o);
    toast('Koncept smazán');
    go('poptavky/nabidky');
  });
  el.querySelector('[data-act="preview"]').addEventListener('click', async () => {
    const pdf = await makePdf();
    openPdfViewer(pdf, `Nabídka ${o.no || '(koncept)'}`);
    redraw();
  });
  el.querySelector('[data-act="send"]').addEventListener('click', async () => {
    const pdf = await makePdf();
    const t2 = offerTotals(o);
    const text = `${salutation(c)} na základě prohlídky Vám v příloze posílám cenovou nabídku č. ${o.no}${o.subject ? ` na ${o.subject.charAt(0).toLowerCase()}${o.subject.slice(1)}` : ''}. Celková cena činí ${fmtMoney(t2.total)} a nabídka platí do ${fmtDate(parseIso(o.validUntil))}. Pokud budete mít jakékoli dotazy, rád je zodpovím. Pro potvrzení stačí odpovědět na tuto zprávu nebo zavolat. ${podpis()}`;
    const file = new File([pdf], `Nabidka-${o.no.replace('/', '-')}.pdf`, { type: 'application/pdf' });
    if (await sendOut({ files: [file], text, title: `Cenová nabídka č. ${o.no}`, customer: c })) { o.status = o.status === 'draft' ? 'sent' : o.status; o.sentAt = new Date().toISOString(); await put('offers', o); }
    redraw();
  });
}

// Nová nabídka – vždy patří k zakázce (poptávce). Ze zakázky převezme předmět, popis a fotky;
// bez zakázky (z karty / Nabídek) se zakázka založí sama, ať je všechno na jednom místě.
export async function startOffer({ customer, inquiry = null }) {
  let q = inquiry;
  if (!q) q = await createInquiry({ customerId: customer.id, objectId: customer.objects[0]?.id, kind: 'ostatni', stage: 'open', note: '', photos: [], viaOffer: true });
  const subject = q.kind && q.kind !== 'ostatni' && q.kind !== 'kontrola' ? KIND_LABEL[q.kind] : '';
  const o = await createOffer({ customerId: q.customerId, objectId: q.objectId, inquiryId: q.id, subject, description: q.note || '', photos: (q.photos || []).slice(0, 3) });
  await updateInquiry(q.id, { offerId: o.id });
  return o;
}

// Změna stavu nabídky a dopad na zakázku: přijato → zakázka připravená k naplánování; odmítnuto → zakázku lze zrušit
export async function setOfferStatus(o, status) {
  const prev = o.status;
  const upd = { ...o, status, updatedAt: new Date().toISOString() };
  if (status === 'sent' && !upd.sentAt) upd.sentAt = new Date().toISOString();
  await put('offers', upd);
  const total = offerTotals(upd).total;
  if (status === 'accepted' && prev !== 'accepted') {
    if (upd.inquiryId && await get('inquiries', upd.inquiryId)) await updateInquiry(upd.inquiryId, { stage: 'open', offerAccepted: true, price: total, offerId: upd.id });
    else {
      const q = await createInquiry({ customerId: upd.customerId, objectId: upd.objectId, kind: 'ostatni', stage: 'open', note: `${upd.subject || 'Zakázka'} – nabídka ${upd.no || ''} přijata`, offerId: upd.id, offerAccepted: true, price: total });
      upd.inquiryId = q.id; await put('offers', upd);
    }
    toast('Nabídka přijata – zakázku naplánuješ v Poptávky → Práce a nabídky');
  }
  if (status !== 'accepted' && prev === 'accepted' && upd.inquiryId) await updateInquiry(upd.inquiryId, { offerAccepted: false });
  if (status === 'rejected' && prev !== 'rejected' && upd.inquiryId) {
    const drop = await modal({ title: 'Nabídka odmítnuta', body: '<p>Zrušit i zakázku? (Když se zákazník může ještě rozmyslet, nech ji.)</p>', actions: [{ label: 'Nechat zakázku', value: false }, { label: 'Zrušit zakázku', value: true, kind: 'danger' }] });
    if (drop) await updateInquiry(upd.inquiryId, { stage: 'lost', offerAccepted: false });
  }
  return upd;
}

// Smazání konceptu: zakázku založenou jen kvůli nabídce (bez popisu a fotek) zruší, jinak ji jen odpojí
export async function dropOffer(o) {
  await del('offers', o.id);
  const q = o.inquiryId && await get('inquiries', o.inquiryId);
  if (!q) return;
  if (q.viaOffer && !q.note && !(q.photos || []).length && !q.price) await updateInquiry(q.id, { stage: 'lost', offerId: null });
  else await updateInquiry(q.id, { offerId: null });
}
