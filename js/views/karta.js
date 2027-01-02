// Karta zákazníka – kontakty, poznámka, objekty a komíny s lhůtami, sousedé, historie
import { all, byIndex } from '../db.js';
import { draftsPanel, wireDrafts } from '../docactions.js';
import { rememberCustomer } from '../search.js';
import { KIND_LABEL } from '../planning.js';
import { offerTotals, OFFER_STATE } from '../finance.js';
import { periodState, photoStrip, wirePhotoClicks } from '../zakazky.js';
import { getCustomer, saveCustomer, archiveCustomer, confirmDeleteCustomer, displayName, neighbours, salutation, TYPES, DELIVERY } from '../customers.js';
import { dueState, nextCheck, DUE_TAG, FUEL_LABEL } from '../lhuty.js';
import { hasAi } from '../ai.js';
import { html, icon, fmtPhone, fmtDate, fmtMoney, parseIso, toast, modal, copyBtn } from '../ui.js';

export async function render(el, { args, go }) {
  const c = await getCustomer(args[0]);
  if (!c) { el.innerHTML = String(html`<div class="card empty">Zákazník nenalezen. <a href="#zakaznici">Zpět na zákazníky</a></div>`); return; }
  const [everyone, docs, inqAll, apAll, offAll] = await Promise.all([all('customers'), byIndex('documents', 'customerId', c.id), all('inquiries'), byIndex('appointments', 'customerId', c.id), all('offers')]);
  const offers = offAll.filter((o) => o.customerId === c.id).sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt));
  const offerById = new Map(offers.map((o) => [o.id, o]));
  // zakázky a poptávky zákazníka: otevřené / čekající + domluvené termíny
  const key = (q) => q.desiredDate || q.periodFrom || q.createdAt;
  const jobs = inqAll.filter((q) => q.customerId === c.id && ['open', 'waiting'].includes(q.stage)).sort((a, b) => key(a).localeCompare(key(b)));
  const todayIso = new Date().toISOString().slice(0, 10);
  const planned = apAll.filter((a) => a.status === 'planned' && a.date >= todayIso).sort((a, b) => a.date.localeCompare(b.date));
  rememberCustomer(c.id);
  const today = new Date();
  const drafts = docs.filter((d) => d.status === 'draft');
  const dNames = new Map([[c.id, displayName(c)]]);

  el.innerHTML = String(html`
    <div class="page-head">
      <a class="btn small" href="#zakaznici">‹ Zákazníci</a>
      <h1>${displayName(c)}</h1>
      ${c.type !== 'osoba' ? html`<span class="tag">${TYPES[c.type]}</span>` : ''}
      ${c.isNew ? html`<span class="tag new">NOVÝ</span>` : html`<span class="tag">stálý</span>`}
      ${c.archived ? html`<span class="tag bad">archiv</span>` : ''}
      ${(c.tags || []).map((t) => html`<span class="tag">${t}</span>`)}
      <span class="grow"></span>
      <a class="btn" href="#zakaznik-upravit-${c.id}">Upravit</a>
      <button class="btn more" data-act="more" aria-label="Další">⋯</button>
      <button class="btn primary" data-act="visit">${icon('plus')} Nová návštěva</button>
    </div>
    ${draftsPanel(drafts, dNames, { title: 'Rozpracovaná zpráva', note: 'nedokončená – pokračuj v ní místo zakládání nové' })}

    <div class="grid c2" style="align-items:start">
      <div class="card">
        <div class="card-title"><h3>Kontakt</h3><span class="sub">${DELIVERY[c.delivery] ? `zprávy posílat: ${DELIVERY[c.delivery]}` : ''}</span><span class="grow"></span><button type="button" class="btn small soft" data-copy="${allInfo(c)}" data-copy-what="Všechny údaje">${icon('copy')} Kopírovat vše</button></div>
        <div class="kv"><span>Jméno</span><b class="grow">${displayName(c)}</b>${copyBtn(displayName(c), 'Jméno')}</div>
        ${(c.phones || []).filter(Boolean).map((p) => html`<div class="kv"><span>Telefon</span><a class="phone grow" href="tel:${p.replace(/\s/g, '')}">${fmtPhone(p)}</a>${copyBtn(fmtPhone(p), 'Telefon')}</div>`)}
        ${c.email ? html`<div class="kv"><span>E-mail</span><b class="grow">${c.email}</b><button type="button" class="btn small soft" data-act="mail">Napsat e-mail</button>${copyBtn(c.email, 'E-mail')}</div>`
          : html`<div class="kv"><span>E-mail</span><span class="sub grow">není</span><button type="button" class="btn small soft" data-act="mail">Napsat e-mail</button></div>`}
        ${c.ico ? html`<div class="kv"><span>IČO</span><b class="grow">${c.ico}</b>${copyBtn(c.ico, 'IČO')}</div>` : ''}
        ${c.source ? html`<div class="kv"><span>Zdroj</span><b>${c.source}</b></div>` : ''}
        <div class="kv"><span>Oslovení v SMS</span><span class="sub">${salutation(c)}</span></div>
        ${(c.contacts || []).map((p) => html`<div class="kv"><span>${p.role || 'Kontakt'}</span><span style="flex-grow:1"><b>${p.name || ''}</b>${p.phone ? html` · <a class="phone" href="tel:${p.phone.replace(/\s/g, '')}">${fmtPhone(p.phone)}</a> ${copyBtn(fmtPhone(p.phone), 'Telefon')}` : ''}${p.note ? html`<br><small class="sub">${p.note}</small>` : ''}</span></div>`)}
        ${c.driveFolder ? html`<div class="kv"><span>Archiv</span><a class="btn small soft" href="${driveUrl(c.driveFolder)}" target="_blank" rel="noopener">Fotky a zprávy na Google Disku ›</a></div>` : ''}
      </div>
      <div class="card">
        <div class="card-title"><h3>Poznámka</h3><span class="sub">jen pro tebe, na dokumenty se netiskne</span></div>
        <div class="field"><textarea id="note" placeholder="Např. pes na dvoře, volat předem, klíče u sousedky…">${c.note || ''}</textarea></div>
      </div>
    </div>

    <div class="card jobs-card" style="margin-top:12px">
      <div class="card-title"><h3>Zakázky, poptávky a nabídky</h3><span style="display:flex;gap:8px"><button class="btn small soft" data-act="new-offer">+ Cenová nabídka</button><button class="btn small primary" data-act="new-job">+ Nová zakázka</button></span></div>
      ${planned.map((a) => html`<div class="kv"><span><b>${fmtDate(parseIso(a.date))}${a.time ? ` · ${a.time}` : a.block ? ` · ${a.block}` : ''}</b><br><span class="sub">domluveno – ${KIND_LABEL[a.kind] || 'návštěva'}${a.note ? ` · ${a.note}` : ''}</span></span><span class="tag ok">v plánu</span></div>`)}
      ${jobs.map((q) => html`<div class="job-row" data-job="${q.id}">
        <div class="job-head"><span class="main"><b>${KIND_LABEL[q.kind] || q.kind}</b> ${q.desiredDate ? html`<span class="tag">${fmtDate(parseIso(q.desiredDate))}</span>` : q.periodLabel ? html`<span class="tag">${q.periodLabel}</span>` : ''}${periodState(q) === 'brzy' ? html` <span class="tag warn">čas domluvit termín</span>` : periodState(q) === 'po' ? html` <span class="tag bad">termín už minul</span>` : ''}${q.stage === 'waiting' ? html` <span class="tag">čeká na odpověď</span>` : ''}${q.price ? html` <span class="tag">${fmtMoney(q.price)}</span>` : ''}
          ${q.note || offerById.get(q.offerId)?.subject ? html`<br><span class="sub" style="white-space:pre-wrap">${q.note || offerById.get(q.offerId).subject}</span>` : ''}</span>
          <span style="display:flex;gap:6px">${!q.offerId && q.kind !== 'kontrola' ? html`<button class="btn small soft" data-job-offer="${q.id}">+ Nabídka</button>` : ''}<button class="btn small" data-edit-job="${q.id}">Upravit</button></span></div>
        ${photoStrip(q.photos, { small: true })}
        ${q.offerId && offerById.get(q.offerId) ? offerMini(offerById.get(q.offerId)) : ''}
      </div>`)}
      ${(() => { const shown = new Set(jobs.map((q) => q.offerId).filter(Boolean)); const rest = offers.filter((o) => !shown.has(o.id)); return rest.length ? html`<div class="sub" style="margin:10px 0 0;font-weight:700">Další cenové nabídky</div>${rest.map(offerMini)}` : ''; })()}
      ${!planned.length && !jobs.length && !offers.length ? html`<p class="sub" style="margin:0">Nic domluveného. Zakázku na později (např. vložka na jaro i s fotkami) nebo cenovou nabídku přidáš tlačítky nahoře.</p>` : ''}
    </div>

    <h2 style="margin:20px 0 10px">Objekty a komíny</h2>
    ${(c.objects || []).map((o) => objectCard(c, o, everyone, today))}

    <div class="card" style="margin-top:12px">
      <div class="card-title"><h3>Historie</h3><span class="sub">zprávy, protokoly, doklady, faktury</span></div>
      ${docs.length ? docs.sort((a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt)).map((d) => html`<a class="kv" href="#navsteva-${d.id}" style="text-decoration:none;color:inherit"><span>${fmtDate(parseIso(d.date))}</span><b style="flex-grow:1">${d.status === 'final' ? `${{ doklad: 'Doklad', protokol: 'Protokol' }[d.kind] || 'Zpráva'} ${d.no}` : 'Rozpracovaná návštěva'}</b><span class="sub">${d.title || ''}</span>${d.status === 'final' ? '' : html`<span class="tag warn">dokončit</span>`}<span class="chev">›</span></a>`)
        : (c.history || []).length ? '' : html`<p class="sub" style="margin:0">Zatím žádné dokumenty. Po první návštěvě se tu objeví zprávy a doklady.</p>`}
      ${(c.mails || []).length ? html`<div class="sub" style="margin:10px 0 4px;font-weight:700">Napsané e-maily</div>
        ${[...c.mails].reverse().map((m) => html`<div class="kv"><span>${fmtDate(new Date(m.date))}</span><span class="grow"><b>${m.subject || '(bez předmětu)'}</b><br><small class="sub">${m.to} · ${m.how}</small></span></div>`)}` : ''}
      ${(c.history || []).length ? html`<div class="sub" style="margin:10px 0 4px;font-weight:700">Dřívější návštěvy (před aplikací)</div>
        ${[...c.history].sort((a, b) => (b.date || '').localeCompare(a.date || '')).map((h) => html`<div class="kv" style="align-items:flex-start"><span>${h.date ? fmtDate(parseIso(h.date)) : '—'}</span><span style="flex-grow:1;white-space:pre-wrap">${h.text}${h.source ? html`<br><small class="sub">${h.source}</small>` : ''}</span></div>`)}` : ''}
    </div>
    ${(() => {
      const withPh = docs.filter((d) => d.status === 'final' && d.photos?.length).sort((a, b) => b.date.localeCompare(a.date))[0]
        || ((c.lastPhotos || []).length ? { date: c.lastPhotos[0].date, photos: c.lastPhotos } : null);
      return withPh ? html`<div class="card" style="margin-top:12px">
        <div class="card-title"><h3>Fotky z poslední kontroly</h3><span class="sub">${fmtDate(parseIso(withPh.date))} · ${withPh.photos.length} ${withPh.photos.length === 1 ? 'fotka' : withPh.photos.length < 5 ? 'fotky' : 'fotek'}</span></div>
        <div class="photo-grid">${[...withPh.photos].sort((a, b) => (a.tag || 'ž').localeCompare(b.tag || 'ž', 'cs')).map((ph) => html`<figure><img src="${ph.data}" alt="${ph.tag || 'fotka'}" data-phview style="cursor:zoom-in"><figcaption><b>${ph.tag || 'bez štítku'}</b>${ph.note ? html`<span class="sub" style="width:100%">${ph.note}</span>` : ''}</figcaption></figure>`)}</div>
      </div>` : '';
    })()}

    ${reportsCard(c, docs)}
    ${filesCard(c)}

    <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:16px">
      <button class="btn soft" data-act="archive">${c.archived ? 'Vrátit z archivu' : 'Archivovat'}</button>
      <button class="btn danger" data-act="delete">Smazat</button>
    </div>
  `);

  wireDrafts(el, drafts, dNames, () => render(el, { args, go }));
  const reload = () => render(el, { args, go });
  el.querySelector('[data-act="new-offer"]').addEventListener('click', () => go(`nabidka/nova/${c.id}`));
  el.querySelectorAll('[data-job-offer]').forEach((b) => b.addEventListener('click', async () => {
    const { startOffer } = await import('./nabidka.js');
    const o = await startOffer({ customer: c, inquiry: jobs.find((q) => q.id === b.dataset.jobOffer) });
    go(`nabidka/${o.id}`);
  }));
  el.querySelector('[data-act="new-job"]').addEventListener('click', async () => {
    const { newInquiry } = await import('./poptavky.js');
    await newInquiry(reload, go, { customer: c, kind: 'ostatni' });
  });
  el.querySelectorAll('[data-edit-job]').forEach((b) => b.addEventListener('click', async () => {
    const { newInquiry } = await import('./poptavky.js');
    await newInquiry(reload, go, { existing: jobs.find((q) => q.id === b.dataset.editJob) });
  }));
  wirePhotoClicks(el.querySelector('.jobs-card'), (img) => jobs.find((q) => q.id === img.closest('[data-job]')?.dataset.job)?.photos);
  const note = el.querySelector('#note');
  note.addEventListener('change', async () => { c.note = note.value.trim(); await saveCustomer(c); toast('Poznámka uložena'); });
  el.querySelectorAll('[data-phview]').forEach((img) => img.addEventListener('click', () => modal({ title: img.alt, body: `<img src="${img.src}" alt="" style="width:100%;max-height:70vh;object-fit:contain;border-radius:8px">` })));
  el.querySelector('[data-act="visit"]').addEventListener('click', async () => {
    let objectId = c.objects[0]?.id;
    if (c.objects.length > 1) {
      objectId = await modal({ title: 'Který objekt?', body: '<p>Vyber adresu, kde je návštěva.</p>', actions: [...c.objects.map((o) => ({ label: o.address.street || o.address.city, value: o.id })), { label: 'Zrušit', value: null }] });
      if (!objectId) return;
    }
    go(`navsteva/zakaznik/${c.id}/${objectId}`);
  });
  el.querySelector('[data-act="archive"]').addEventListener('click', async () => {
    await archiveCustomer(c.id, !c.archived);
    toast(c.archived ? 'Vráceno z archivu' : 'Archivováno');
    render(el, { args, go });
  });
  el.querySelector('[data-act="delete"]').addEventListener('click', async () => {
    if (!(await confirmDeleteCustomer(c, modal))) return;
    toast('Zákazník smazán (do 30 dní ho vrátíš z koše)');
    go('zakaznici');
  });
  // výchozí revize: technik poslal revizní zprávu → číslo se uloží ke komínu a převezme se do dalších zpráv
  wireFiles(el, c, go, docs);
  el.querySelectorAll('[data-rev-done]').forEach((b) => b.addEventListener('click', async () => {
    const [oid, kid] = b.dataset.revDone.split('|');
    const no = await modal({ title: 'Revize hotová', body: '<label class="field"><span>Číslo revizní zprávy (od technika)</span><input class="input" id="rv-no" autocomplete="off" placeholder="např. 12/2027"></label><p class="sub">Číslo se objeví v dalších zprávách o kontrole.</p>', actions: [{ label: 'Zrušit', value: null }, { label: 'Uložit', kind: 'primary', value: (root) => root.querySelector('#rv-no').value.trim() || '—' }], onOpen: (root) => setTimeout(() => root.querySelector('#rv-no').focus(), 50) });
    if (!no) return;
    const fresh = await getCustomer(c.id);
    const ck = fresh.objects.find((x) => x.id === oid)?.chimneys.find((x) => x.id === kid);
    if (!ck) return;
    if (no !== '—') ck.revisionNo = no;
    ck.revisionDone = new Date().toISOString().slice(0, 10);
    delete ck.revisionPending;
    await saveCustomer(fresh);
    toast('Revize označena jako hotová');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }));
  el.querySelector('[data-act="mail"]').addEventListener('click', async () => {
    const { composeEmail } = await import('../share.js');
    const r = await composeEmail(c);
    if (!r) return;
    const fresh = await getCustomer(c.id);
    if (!fresh.email && r.to) fresh.email = r.to; // adresa zadaná při psaní se uloží do karty
    fresh.mails = [...(fresh.mails || []), { date: new Date().toISOString(), to: r.to, subject: r.subject, how: r.sent ? 'odesláno z aplikace' : 'otevřeno v Mailu' }].slice(-50);
    await saveCustomer(fresh);
    if (!c.email && r.to) toast(`E-mail ${r.to} uložen do karty`);
    window.dispatchEvent(new HashChangeEvent('hashchange')); // překreslit kartu (záznam v Historii), stejné místo
  });
  el.querySelector('[data-act="more"]').addEventListener('click', async () => {
    const v = await modal({ title: displayName(c), actions: [{ label: 'Upravit údaje', value: 'edit' }, { label: c.archived ? 'Vrátit z archivu' : 'Archivovat', value: 'archive' }, { label: 'Smazat zákazníka', value: 'delete', kind: 'danger' }] });
    if (v === 'edit') go(`zakaznik/upravit/${c.id}`);
    else if (v) el.querySelector(`[data-act="${v}"]`).click();
  });
}

// ---------- Kopie zpráv (náhledy) a fotky / dokumenty od zákazníka (Gmail, Fotky, soubory) ----------
const isReportFile = (f) => f.type === 'pdf' || f.tag === 'zpráva';
const day = (x) => String(x || '').slice(0, 10);
function reportItems(c, docs) {
  const KIND = { zprava: 'Zpráva', protokol: 'Protokol', doklad: 'Doklad' };
  const app = docs.filter((d) => d.status === 'final' && !d.storno && KIND[d.kind]).map((d) => ({ key: `d:${d.id}`, kind: 'doc', id: d.id, date: day(d.date), title: `${KIND[d.kind]} ${d.no}`, sub: 'z aplikace', thumb: d.thumb || '' }));
  const files = (c.files || []).filter(isReportFile).map((f) => ({ key: `f:${f.id}`, kind: f.type, id: f.id, date: day(f.date), title: f.name || 'zpráva', sub: { gmail: 'z Gmailu', poptavky: 'kopie z Poptávek' }[f.source] || 'ze souboru', thumb: f.type === 'photo' ? f.data : f.thumb || '', file: true }));
  return [...app, ...files].sort((a, b) => b.date.localeCompare(a.date));
}
function reportsCard(c, docs) {
  const items = reportItems(c, docs);
  if (!items.length) return '';
  return html`<div class="card" style="margin-top:12px">
    <div class="card-title"><h3>Kopie zpráv</h3><span class="sub">${items.length} · ťukni pro zvětšení</span></div>
    <div class="rep-grid">${items.map((it) => html`<figure class="rep" data-rep="${it.key}">
      <div class="rep-img">${it.thumb ? html`<img src="${it.thumb}" alt="${it.title}">` : html`<span class="sub">${it.kind === 'photo' ? '' : 'připravuji náhled…'}</span>`}</div>
      <figcaption><b>${it.title}</b><span class="sub">${it.date ? fmtDate(parseIso(it.date)) : ''} · ${it.sub}</span>${it.file ? html`<button type="button" class="btn small" data-file-del="${it.id}" aria-label="Odebrat z karty">✕</button>` : ''}</figcaption>
    </figure>`)}</div>
  </div>`;
}

function filesCard(c) {
  const files = [...(c.files || [])].filter((f) => !isReportFile(f)).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const photos = files.filter((f) => f.type === 'photo');
  const other = files.filter((f) => f.type !== 'photo');
  const src = (f) => [f.source === 'gmail' ? 'z Gmailu' : 'ze souboru', f.date ? fmtDate(new Date(f.date)) : '', f.subject || ''].filter(Boolean).join(' · ');
  return html`<div class="card" style="margin-top:12px">
    <div class="card-title"><h3>Fotky a dokumenty</h3><span class="sub">${files.length ? `${files.length} ${files.length === 1 ? 'položka' : files.length < 5 ? 'položky' : 'položek'}` : 'od zákazníka, z e-mailu'}</span><span class="grow"></span>
      <button type="button" class="btn small soft" data-act="files-gmail">+ Z Gmailu</button>
      <label class="btn small soft">+ Z Fotek / souboru<input type="file" accept="image/*,application/pdf" multiple id="files-add" hidden></label></div>
    ${!files.length ? html`<p class="sub" style="margin:0">Fotky a zprávy, které ti zákazník pošle e-mailem (štítek kotle, stará zpráva, revizní zpráva…), si sem ulož. Zprávy a PDF se zařadí do Kopií zpráv, ze zprávy aplikace načte údaje o komínu, z fotek jde založit zakázku a použít je při návštěvě.</p>` : ''}
    ${photos.length ? html`<div class="photo-grid">${photos.map((f) => html`<figure><img src="${f.data}" alt="${f.name || 'fotka'}" data-phview style="cursor:zoom-in"><figcaption><span class="sub" style="width:100%">${src(f)}${f.note ? ` · ${f.note}` : ''}</span>
      <span style="display:flex;gap:6px;width:100%;flex-wrap:wrap"><button type="button" class="btn small soft" data-file-rep="${f.id}">Je to zpráva</button>${hasAi() ? html`<button type="button" class="btn small soft" data-file-read="${f.id}">Načíst údaje</button>` : ''}<button type="button" class="btn small" data-file-del="${f.id}" aria-label="Smazat">✕</button></span></figcaption></figure>`)}</div>` : ''}
    ${other.map((f) => html`<div class="kv" style="align-items:flex-start"><span><b>E-mail</b></span><details class="grow"><summary><b>${f.subject || f.name || 'e-mail'}</b> <small class="sub">${f.date ? fmtDate(new Date(f.date)) : ''}${f.from ? ` · ${f.from}` : ''}</small></summary><div class="gm-text" style="margin-top:6px">${f.text}</div></details>
        <button type="button" class="btn small soft" data-file-job="${f.id}">Založit zakázku</button><button type="button" class="btn small" data-file-del="${f.id}" aria-label="Smazat">✕</button></div>`)}
    ${photos.length ? html`<div style="margin-top:8px"><button type="button" class="btn small soft" data-act="files-job">Založit zakázku s těmito fotkami</button></div>` : ''}
  </div>`;
}

// náhledy PDF se vytvoří jednou a uloží (zprávy z aplikace i PDF z Gmailu)
async function fillThumbs(el, c, docs) {
  const { pdfThumb } = await import('../pdfview.js');
  const { put } = await import('../db.js');
  for (const fig of el.querySelectorAll('.rep')) {
    if (fig.querySelector('img')) continue;
    const [t, id] = fig.dataset.rep.split(':');
    try {
      let thumb = '';
      if (t === 'd') {
        const d = docs.find((x) => x.id === id);
        if (!d?.pdf) continue;
        thumb = await pdfThumb(d.pdf);
        d.thumb = thumb; await put('documents', d);
      } else {
        const fresh = await getCustomer(c.id);
        const f = (fresh.files || []).find((x) => x.id === id);
        if (!f?.blob) continue;
        thumb = await pdfThumb(f.blob);
        f.thumb = thumb; await put('customers', fresh);
      }
      if (!el.isConnected) return;
      fig.querySelector('.rep-img').innerHTML = `<img src="${thumb}" alt="">`;
    } catch (e) { console.warn('náhled', e); }
  }
}

function wireFiles(el, c, go, docs) {
  const reload = () => window.dispatchEvent(new HashChangeEvent('hashchange'));
  fillThumbs(el, c, docs);
  el.querySelectorAll('[data-rep]').forEach((fig) => fig.addEventListener('click', async (e) => {
    if (e.target.closest('[data-file-del]')) return;
    const [t, id] = fig.dataset.rep.split(':');
    const { openPdfViewer, openImageViewer } = await import('../pdfview.js');
    if (t === 'd') {
      const d = docs.find((x) => x.id === id);
      if (d?.pdf) openPdfViewer(d.pdf, fig.querySelector('b').textContent); else go(`navsteva/${id}`);
      return;
    }
    const f = (c.files || []).find((x) => x.id === id);
    if (!f) return;
    if (f.type === 'pdf') openPdfViewer(f.blob, f.name || 'Dokument'); else openImageViewer(f.data, f.name || 'Zpráva');
  }));
  el.querySelectorAll('[data-file-rep]').forEach((b) => b.addEventListener('click', async () => {
    const fresh = await getCustomer(c.id);
    const f = (fresh.files || []).find((x) => x.id === b.dataset.fileRep);
    if (f) { f.tag = 'zpráva'; await saveCustomer(fresh); toast('Přesunuto do Kopií zpráv'); reload(); }
  }));
  const mod = () => import('../gmailimport.js');
  el.querySelector('[data-act="files-gmail"]')?.addEventListener('click', async () => {
    const m = await mod();
    const r = await m.importFromGmail(c);
    if (r) await m.afterImport(r, { go, reload }); else reload();
  });
  el.querySelector('#files-add')?.addEventListener('change', async (e) => {
    const m = await mod();
    const fl = [...(e.target.files || [])];
    if (!fl.length) return;
    const entries = [];
    for (const f of fl) { try { entries.push(await m.fileEntry(f, { name: f.name })); } catch { toast(`${f.name} se nepodařilo načíst`); } }
    const fresh = await m.saveFiles(c.id, entries);
    await m.afterImport({ customer: fresh, entries }, { go, reload });
  });
  const find = (id) => (c.files || []).find((f) => f.id === id);
  el.querySelectorAll('[data-file-del]').forEach((b) => b.addEventListener('click', async () => {
    const ok = await modal({ title: 'Smazat z karty?', body: '<p>Položka se z karty zákazníka odstraní (v Gmailu zůstane).</p>', actions: [{ label: 'Zpět', value: false }, { label: 'Smazat', value: true, kind: 'danger' }] });
    if (!ok) return;
    const fresh = await getCustomer(c.id);
    fresh.files = (fresh.files || []).filter((f) => f.id !== b.dataset.fileDel);
    await saveCustomer(fresh); reload();
  }));
  el.querySelectorAll('[data-file-open]').forEach((b) => b.addEventListener('click', async () => {
    const f = find(b.dataset.fileOpen);
    const { openPdfViewer } = await import('../pdfview.js');
    openPdfViewer(f.blob, f.name || 'Dokument');
  }));
  el.querySelectorAll('[data-file-read]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true; b.textContent = 'Čtu…';
    const m = await mod();
    if (await m.readReportIntoCard(c.id, find(b.dataset.fileRead))) reload(); else { b.disabled = false; b.textContent = 'Načíst údaje'; }
  }));
  el.querySelectorAll('[data-file-job]').forEach((b) => b.addEventListener('click', async () => {
    const m = await mod();
    const f = find(b.dataset.fileJob);
    const near = (c.files || []).filter((x) => x.type === 'photo' && x.subject === f.subject && x.date === f.date);
    await m.jobFromEntries(c, near, f.text || '', { go, reload });
  }));
  el.querySelector('[data-act="files-job"]')?.addEventListener('click', async () => {
    const m = await mod();
    await m.jobFromEntries(c, (c.files || []).filter((x) => x.type === 'photo'), '', { go, reload });
  });
}

const addrText = (o) => { const a = o.address || {}; return [[a.street, o.part].filter(Boolean).join(' – '), [a.zip, a.city].filter(Boolean).join(' ')].filter(Boolean).join(', '); };
// Všechno najednou – např. pro vložení do e-mailu nebo zprávy technikovi
function allInfo(c) {
  return [displayName(c), ...(c.phones || []).filter(Boolean).map((p) => `tel. ${fmtPhone(p)}`), c.email, c.ico ? `IČO ${c.ico}` : '', ...(c.objects || []).map(addrText)]
    .filter(Boolean).join('\n');
}

function objectCard(c, o, everyone, today) {
  const a = o.address || {};
  const query = [a.street, a.zip, a.city].filter(Boolean).join(', ');
  const mapUrl = a.lat && a.lng ? `https://mapy.com/fnc/v1/showmap?center=${a.lng},${a.lat}&zoom=17&marker=true` : `https://mapy.com/fnc/v1/search?query=${encodeURIComponent(query)}`;
  const nb = neighbours(c, o, everyone);
  return html`
    <div class="card">
      <div class="card-title">
        <span><h3 style="display:inline">${a.street || 'Bez adresy'}</h3>${o.part ? html` <span class="tag">${o.part}</span>` : ''} <span class="sub">${[a.zip, a.city].filter(Boolean).join(' ')}${a.district ? ` · okres ${a.district}` : ''}</span></span>
        <span style="display:flex;gap:8px">${copyBtn(addrText(o), 'Adresa')}<a class="btn small soft" href="${mapUrl}" target="_blank" rel="noopener">${icon('map')} Na mapě</a></span>
      </div>
      ${o.chimneys.map((k) => {
        const due = dueState(k, today);
        const n = nextCheck(k);
        return html`
          <div class="kv" style="align-items:flex-start">
            <span><b style="color:var(--ink)">${k.label}</b><br>${FUEL_LABEL[k.fuel]}${k.condensing ? ' · kondenzační' : ''}</span>
            <span style="flex-grow:1;display:flex;flex-direction:column;gap:3px">
              ${k.appliances.map((ap) => html`<span>${ap.kind}${ap.brand ? ` ${ap.brand}` : ''}${ap.kw ? `, ${ap.kw} kW` : ''}${ap.floor ? ` · ${ap.floor}` : ''}</span>`)}
              <span class="sub" style="font-size:14px">Poslední kontrola: ${k.lastCheck ? fmtDate(parseIso(k.lastCheck)) : 'neznámá'}${n ? ` · další: ${fmtDate(n)}` : ''}${k.revisionNo ? ` · revizní zpráva ${k.revisionNo}` : ''}</span>
              ${k.revisionPending ? html`<span class="inline" style="gap:8px;flex-wrap:wrap"><span class="tag warn">čeká na revizní zprávu</span><span class="sub">výchozí revize ${k.revisionPending.purpose || ''} · protokol ${k.revisionPending.no || ''} z ${fmtDate(parseIso(k.revisionPending.date))}</span><button class="btn small soft" data-rev-done="${o.id}|${k.id}">Revize hotová</button></span>` : ''}
            </span>
            <span class="tag ${DUE_TAG[due.state]}">${due.label}</span>
          </div>`;
      })}
      ${nb.length ? html`<div class="kv"><span>Sousedé na ulici</span><span style="display:flex;flex-wrap:wrap;gap:6px">${nb.map((x) => html`<a class="tag" href="#karta-${x.customer.id}" style="text-decoration:none">${displayName(x.customer)} · ${x.object.address.street}</a>`)}</span></div>` : ''}
    </div>`;
}

// Řádek nabídky v kartě zákazníka
function offerMini(o) {
  const [l, t] = OFFER_STATE[o.status] || ['?', ''];
  return html`<a class="offer-mini" href="#nabidka-${o.id}"><b>Nabídka ${o.no || '(koncept)'}</b><span class="sub" style="flex:1">${o.subject || 'bez předmětu'}</span><span class="tag ${t}">${l}</span><b>${fmtMoney(offerTotals(o).total)}</b><span class="chev">›</span></a>`;
}

// Odkaz na složku zákazníka na Google Disku (KominictviJK): přímý odkaz, nebo hledání podle názvu složky
function driveUrl(f) {
  if (/^https?:/.test(f)) return f;
  return `https://drive.google.com/drive/search?q=${encodeURIComponent(`"${f}"`)}`;
}
