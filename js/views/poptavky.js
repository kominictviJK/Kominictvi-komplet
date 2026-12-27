// Poptávky a zakázky – přehled nahoře + Oslovit · Čeká na odpověď · Zakázky · Cenové nabídky · Výjezdy
import { all, get, put, del } from '../db.js';
import { displayName, matches, listCustomers, saveCustomer, emptyCustomer, norm, findDuplicates } from '../customers.js';
import { hasAi, readInquiry } from '../ai.js';
import { pending } from '../sync.js';
import { photoData } from './finance.js';
import { DUE_TAG } from '../lhuty.js';
import {
  contactCandidates, groupByCity, createInquiry, listInquiries, updateInquiry, scheduleAppointment, createTrip, upcomingTrips,
  KIND_LABEL, PREFS, TRIP_TYPES, appointmentsBetween, addDays,
} from '../planning.js';
import { pickTermin } from '../termin.js';
import { offerTotals, OFFER_STATE } from '../finance.js';
import { PERIOD_TYPES, SEASONS, MONTHS, periodRange, defaultYear, periodState, periodLabel, shrinkPhoto, photoStrip, wirePhotoClicks } from '../zakazky.js';
import { smsQueue } from '../smsqueue.js';
import { fill, dayPhrase, blockPhrase } from '../texts.js';
import { html, icon, toast, modal, isoDate, parseIso, fmtDayLong, fmtDateShort, fmtPhone, fmtMoney, monthName, monthShort } from '../ui.js';

const state = { tab: 'zakazky', kind: 'vse', ofilter: 'aktivni', selected: new Set() };
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

export async function render(el, { args, go }) {
  if (args[0]) state.tab = args[0] === 'poptavky' ? 'zakazky' : args[0];
  const today = isoDate(new Date());
  const [cands, waiting, open, offers, trips, appts, mails] = await Promise.all([
    contactCandidates(), listInquiries(['waiting']), listInquiries(['open']), all('offers'),
    upcomingTrips(), appointmentsBetween(today, addDays(today, 60)), pending('mail'),
  ]);
  const customers = new Map((await all('customers')).map((c) => [c.id, c]));
  const offerById = new Map(offers.map((o) => [o.id, o]));
  const sentOffers = offers.filter((o) => o.status === 'sent');
  const jobs = splitJobs(open, offerById);
  const days = dayList(trips, appts, customers);
  const draftOffers = offers.filter((o) => o.status === 'draft');
  const nextDay = days[0];
  const tiles = [
    ['oslovit', 'Oslovit', cands.length, 'lhůta končí do 3 měsíců'],
    ['ceka', 'Čeká na odpověď', waiting.length + sentOffers.length, [waiting.length ? `${waiting.length} ${plural(waiting.length, 'pozvánka', 'pozvánky', 'pozvánek')}` : '', sentOffers.length ? `${sentOffers.length} ${plural(sentOffers.length, 'nabídka', 'nabídky', 'nabídek')}` : ''].filter(Boolean).join(' · ') || 'nikdo'],
    ['zakazky', 'Zakázky', open.length, jobs.now.length ? `${jobs.now.length} teď na řadě` : open.length ? 'nic nehoří' : 'žádné otevřené'],
    ['nabidky', 'Cenové nabídky', draftOffers.length + sentOffers.length, [draftOffers.length ? `${draftOffers.length} ${plural(draftOffers.length, 'koncept', 'koncepty', 'konceptů')}` : '', sentOffers.length ? `${sentOffers.length} odesláno` : ''].filter(Boolean).join(' · ') || `${offers.length} celkem`],
    ['vyjezdy', 'Výjezdy a dny', days.length, nextDay ? `nejbližší ${fmtDateShort(parseIso(nextDay.date))}` : 'nic domluveno'],
  ];
  el.innerHTML = String(html`
    <div class="page-head">
      <h1>Poptávky a zakázky</h1>
      <span class="grow"></span>
      ${hasAi() ? html`<button class="btn soft" data-act="ai">${icon('mic')} Ze zprávy / hlasem</button>` : ''}
      <button class="btn soft" data-act="offer">+ Cenová nabídka</button>
      <button class="btn primary" data-act="new">${icon('plus')} Nová poptávka</button>
    </div>
    <div class="ptiles">${tiles.map(([k, l, n, sub]) => html`<button class="ptile ${state.tab === k ? 'on' : ''} ${k === 'zakazky' && jobs.now.length ? 'hot' : ''}" data-tab="${k}">
      <span class="pt-label">${l}</span><span class="pt-big">${n}</span><span class="pt-sub">${sub}</span></button>`)}</div>
    <div id="tab"></div>`);
  const rerender = () => render(el, { args: [], go });
  el.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { state.tab = b.dataset.tab; rerender(); }));
  el.querySelector('[data-act="new"]').addEventListener('click', () => newInquiry(rerender, go));
  el.querySelector('[data-act="offer"]').addEventListener('click', () => go('nabidka/nova'));
  el.querySelector('[data-act="ai"]')?.addEventListener('click', () => fromMessage(rerender, go));
  const box = el.querySelector('#tab');
  if (state.tab === 'oslovit') tabContact(box, cands, rerender);
  else if (state.tab === 'ceka') tabWaiting(box, waiting, sentOffers, customers, rerender);
  else if (state.tab === 'nabidky') tabOffers(box, offers, customers, go);
  else if (state.tab === 'vyjezdy') tabTrips(box, days, rerender);
  else { state.tab = 'zakazky'; await tabJobs(box, jobs, customers, offerById, mails, rerender, go); }
}

const plural = (n, one, few, many) => (n === 1 ? one : n > 1 && n < 5 ? few : many);

// Rozdělení otevřených zakázek: teď na řadě · čeká na odpověď k nabídce · později · bez termínu
function splitJobs(open, offerById) {
  const out = { now: [], offer: [], later: [], none: [] };
  for (const q of open) {
    const of = q.offerId ? offerById.get(q.offerId) : null;
    const ps = periodState(q);
    if (of?.status === 'sent' && !q.offerAccepted) out.offer.push(q);
    else if (ps || q.offerAccepted || of?.status === 'draft') out.now.push(q);
    else if (q.desiredDate || q.periodFrom) out.later.push(q);
    else if (q.kind === 'kontrola') out.now.push(q);
    else out.none.push(q);
  }
  return out;
}

// Dny s domluvenými návštěvami a výjezdy
function dayList(trips, appts, customers) {
  const days = new Map();
  for (const t of trips) days.set(t.date, { date: t.date, trip: t, appts: [] });
  for (const a of appts.filter((x) => x.status === 'planned')) { if (!days.has(a.date)) days.set(a.date, { date: a.date, trip: null, appts: [] }); days.get(a.date).appts.push(a); }
  const list = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
  for (const d of list) d.cities = [...new Set([...(d.trip?.villages || []), ...d.appts.map((a) => customers.get(a.customerId)?.objects.find((o) => o.id === a.objectId)?.address.city).filter(Boolean)])];
  return list;
}

// ---------- Oslovit ----------
function tabContact(box, cands, rerender) {
  if (!cands.length) { box.innerHTML = String(html`<div class="card empty">Nikomu teď nekončí lhůta v příštích 3 měsících. 👍</div>`); return; }
  const groups = groupByCity(cands);
  box.innerHTML = String(html`
    <p class="sub" style="margin-top:0">Zákazníci, kterým lhůta končí do 3 měsíců (nebo už propadla) a ještě nemají domluveno. Vyber obec nebo lidi, zvol den výjezdu a aplikace připraví pozvánky.</p>
    ${groups.map(([city, items]) => html`
      <div class="card" style="margin-top:10px">
        <div class="card-title">
          <span><h3 style="display:inline">${city}</h3> <span class="sub">${items.length} ${items.length === 1 ? 'zákazník' : items.length < 5 ? 'zákazníci' : 'zákazníků'}</span></span>
          <span style="display:flex;gap:8px"><button class="btn small" data-selall="${city}">Vybrat všechny</button><button class="btn small primary" data-invite="${city}">Pozvat vybrané</button></span>
        </div>
        ${items.map(({ customer, object, due }) => {
          const key = `${customer.id}|${object.id}`;
          return html`<label class="row selrow">
            <input type="checkbox" data-sel="${key}" ${state.selected.has(key) ? 'checked' : ''}>
            <span class="main"><span class="title">${displayName(customer)}</span><span class="meta">${object.address.street} · ${(customer.phones || [])[0] ? fmtPhone(customer.phones[0]) : 'bez telefonu'}</span></span>
            <span class="tag ${DUE_TAG[due.state]}">${due.label}</span>
          </label>`;
        })}
      </div>`)}`);
  box.querySelectorAll('[data-sel]').forEach((c) => c.addEventListener('change', () => { if (c.checked) state.selected.add(c.dataset.sel); else state.selected.delete(c.dataset.sel); }));
  box.querySelectorAll('[data-selall]').forEach((b) => b.addEventListener('click', () => {
    const items = groups.find(([c]) => c === b.dataset.selall)[1];
    items.forEach(({ customer, object }) => state.selected.add(`${customer.id}|${object.id}`));
    box.querySelectorAll('[data-sel]').forEach((c) => { c.checked = state.selected.has(c.dataset.sel); });
  }));
  box.querySelectorAll('[data-invite]').forEach((b) => b.addEventListener('click', async () => {
    const items = groups.find(([c]) => c === b.dataset.invite)[1].filter(({ customer, object }) => state.selected.has(`${customer.id}|${object.id}`));
    if (!items.length) { toast('Nejdřív zaškrtni, koho pozvat'); return; }
    const t = await pickTermin({ title: `Pozvánka – ${b.dataset.invite}`, withTrips: true });
    if (!t) return;
    const d = parseIso(t.date);
    const queue = items.map(({ customer, object, due }) => ({
      name: displayName(customer), phone: customer.phones?.[0],
      body: fill('pozvanka', { obec: object.address.city, den: dayPhrase(d), posledni: lastText(object) }, customer),
      onSent: async () => {
        await createInquiry({ customerId: customer.id, objectId: object.id, stage: 'waiting', desiredDate: t.date, tripId: t.tripId, invitedAt: new Date().toISOString(), note: `Pozvánka na ${dayPhrase(d)} (lhůta ${due.label})` });
        state.selected.delete(`${customer.id}|${object.id}`);
      },
    }));
    await smsQueue({ title: `Pozvánky – ${b.dataset.invite}`, items: queue, note: 'Každá SMS se otevře ve Zprávách, stačí ťuknout na Odeslat. Odeslaní se přesunou do „Čeká na odpověď“.' });
    rerender();
  }));
}

function lastText(object) {
  const last = object.chimneys.map((k) => k.lastCheck).filter(Boolean).sort().pop();
  if (!last) return 'neznámo';
  const d = parseIso(last);
  return `${monthName(d.getMonth())} ${d.getFullYear()}`;
}

// ---------- Čeká na odpověď (pozvánky + odeslané nabídky) ----------
function tabWaiting(box, waiting, sentOffers, customers, rerender) {
  if (!waiting.length && !sentOffers.length) { box.innerHTML = String(html`<div class="card empty">Nikdo nečeká na odpověď. Pozvánky pošleš v záložce Oslovit, nabídky v záložce Cenové nabídky.</div>`); return; }
  const daysAgo = (d) => d ? Math.floor((Date.now() - new Date(d).getTime()) / 86400000) : null;
  box.innerHTML = String(html`
    ${waiting.length ? html`<div class="card-title" style="margin:4px 2px 8px"><h3>Pozvánky na kontrolu <span class="count">${waiting.length}</span></h3><span class="sub">až zákazník odpoví, potvrď termín</span></div>
    <div class="list">${waiting.map((q) => {
    const c = customers.get(q.customerId); if (!c) return '';
    const o = c.objects.find((x) => x.id === q.objectId) || c.objects[0];
    return html`<div class="row">
      <span class="main"><span class="title">${displayName(c)}</span><span class="meta">${o.address.street}, ${o.address.city} · ${(c.phones || [])[0] ? fmtPhone(c.phones[0]) : ''}</span><span class="meta">${q.note}${q.invitedAt ? ` · pozváno ${fmtDateShort(new Date(q.invitedAt))}` : ''}</span></span>
      <span style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end">
        <button class="btn small primary" data-confirm="${q.id}">Potvrdil</button>
        <button class="btn small" data-reschedule="${q.id}">Jiný termín</button>
        <button class="btn small danger" data-lost="${q.id}">Nemá zájem</button>
      </span></div>`;
  })}</div>` : ''}
    ${sentOffers.length ? html`<div class="card-title" style="margin:18px 2px 8px"><h3>Odeslané cenové nabídky <span class="count">${sentOffers.length}</span></h3><span class="sub">ozval se? označ, jak to dopadlo</span></div>
    <div class="list">${sentOffers.map((of) => { const c = customers.get(of.customerId) || {}; const ago = daysAgo(of.sentAt); return html`<div class="row">
      <span class="main"><a class="title" href="#nabidka-${of.id}" style="color:inherit">${of.no || 'nabídka'} · ${displayName(c)}</a><span class="meta">${of.subject || 'bez předmětu'} · ${fmtMoney(offerTotals(of).total)}${(c.phones || [])[0] ? ` · ${fmtPhone(c.phones[0])}` : ''}</span>
        <span class="meta">${ago != null ? html`<span class="tag ${ago >= 7 ? 'warn' : ''}">${ago === 0 ? 'odesláno dnes' : `odesláno před ${ago} ${ago === 1 ? 'dnem' : 'dny'}`}${ago >= 7 ? ' – připomeň se' : ''}</span>` : ''}${of.validUntil && of.validUntil < isoDate(new Date()) ? html`<span class="tag bad">platnost vypršela</span>` : ''}</span></span>
      <span style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end">
        <button class="btn small primary" data-oacc="${of.id}">Přijal</button>
        <button class="btn small danger" data-orej="${of.id}">Odmítl</button>
      </span></div>`; })}</div>` : ''}`);
  const setSt = async (id, st) => {
    const { setOfferStatus } = await import('./nabidka.js');
    await setOfferStatus(await get('offers', id), st);
    rerender();
  };
  box.querySelectorAll('[data-oacc]').forEach((b) => b.addEventListener('click', () => setSt(b.dataset.oacc, 'accepted')));
  box.querySelectorAll('[data-orej]').forEach((b) => b.addEventListener('click', () => setSt(b.dataset.orej, 'rejected')));
  const handle = async (id, ask) => {
    const q = await get('inquiries', id); const c = customers.get(q.customerId);
    const t = await pickTermin({ title: `Termín – ${displayName(c)}`, date: ask ? '' : q.desiredDate, prefer: q.prefer });
    if (!t) return;
    const a = await scheduleAppointment({ customerId: q.customerId, objectId: q.objectId, date: t.date, block: t.block, time: t.time, kind: q.kind, prefer: q.prefer, tripId: t.tripId || q.tripId, inquiryId: q.id });
    await offerConfirmation(a, c);
    rerender();
  };
  box.querySelectorAll('[data-confirm]').forEach((b) => b.addEventListener('click', () => handle(b.dataset.confirm, false)));
  box.querySelectorAll('[data-reschedule]').forEach((b) => b.addEventListener('click', () => handle(b.dataset.reschedule, true)));
  box.querySelectorAll('[data-lost]').forEach((b) => b.addEventListener('click', async () => { await updateInquiry(b.dataset.lost, { stage: 'lost' }); toast('Odebráno'); rerender(); }));
}

export async function offerConfirmation(a, c) {
  const o = c.objects.find((x) => x.id === a.objectId) || c.objects[0];
  await smsQueue({
    title: 'Potvrzení termínu', note: 'Pošli zákazníkovi potvrzení, nebo zavři, pokud jste se domluvili jinak.',
    items: [{ name: displayName(c), phone: c.phones?.[0], body: fill('potvrzeni', { den: dayPhrase(parseIso(a.date)), cas: blockPhrase(a.block, a.time), adresa: `${o.address.street}, ${o.address.city}` }, c), onSent: () => put('appointments', { ...a, confirmedAt: new Date().toISOString() }) }],
  });
}

// ---------- Zakázky ----------
async function tabJobs(box, jobs, customers, offerById, mails, rerender, go) {
  const kindOk = (q) => state.kind === 'vse' || (state.kind === 'kontrola' ? q.kind === 'kontrola' : q.kind !== 'kontrola');
  const all3 = [...jobs.now, ...jobs.later, ...jobs.none, ...jobs.offer];
  const row = (q) => {
    const c = customers.get(q.customerId); if (!c) return '';
    const o = c.objects.find((x) => x.id === q.objectId) || c.objects[0];
    const of = q.offerId ? offerById.get(q.offerId) : null;
    const ps = periodState(q);
    return html`<div class="row job" style="align-items:flex-start">
      <span class="main">
        <span class="title">${displayName(c)} ${c.isNew ? html`<span class="tag new">NOVÝ</span>` : ''} <span class="sub" style="font-weight:500">· ${KIND_LABEL[q.kind] || q.kind}</span></span>
        <span class="meta">${o ? `${o.address.street}, ${o.address.city}` : ''}${(c.phones || [])[0] ? ` · ${fmtPhone(c.phones[0])}` : ''}</span>
        <span class="meta tags">${q.offerAccepted ? html`<span class="tag ok">nabídka přijata</span>` : ''}${ps === 'brzy' && !q.offerAccepted ? html`<span class="tag warn">čas domluvit termín</span>` : ps === 'po' ? html`<span class="tag bad">termín už minul</span>` : ''}${of?.status === 'draft' ? html`<span class="tag warn">dokončit nabídku</span>` : ''}${q.desiredDate ? html`<span class="tag">chce ${fmtDateShort(parseIso(q.desiredDate))}</span>` : q.periodLabel ? html`<span class="tag">${q.periodLabel}</span>` : ''}${q.prefer ? html`<span class="tag">hodí se: ${q.prefer}</span>` : ''}${q.price ? html`<span class="tag">${fmtMoney(q.price)}</span>` : ''}</span>
        ${q.note || of?.subject ? html`<span class="meta note">${q.note || of.subject}</span>` : ''}
        ${photoStrip(q.photos, { small: true })}
      </span>
      <span class="job-acts">
        <button class="btn small primary" data-plan="${q.id}">Naplánovat</button>
        <span style="display:flex;gap:6px">${of ? html`<a class="btn small soft" href="#nabidka-${of.id}">Nabídka ${of.no || '(koncept)'}</a>` : q.kind !== 'kontrola' ? html`<button class="btn small soft" data-offer="${q.id}">+ Nabídka</button>` : ''}<button class="btn small" data-edit="${q.id}">Upravit</button><button class="btn small" data-drop="${q.id}">Smazat</button></span>
      </span></div>`;
  };
  const group = (title, sub, items, cls = '') => {
    const list = items.filter(kindOk);
    return list.length ? html`<div class="jobgroup ${cls}"><div class="card-title" style="margin:16px 2px 8px"><h3>${title} <span class="count">${list.length}</span></h3><span class="sub">${sub}</span></div><div class="list">${list.map(row)}</div></div>` : '';
  };
  const byWhen = (a, b) => (a.desiredDate || a.periodFrom || 'z').localeCompare(b.desiredDate || b.periodFrom || 'z');
  const shown = all3.filter(kindOk).length;
  box.innerHTML = String(html`
    ${mails.length ? html`<div class="card" style="border-left:4px solid var(--gold);margin-bottom:12px">
      <div class="card-title"><h3>Z e-mailu (${mails.length})</h3><span class="sub">zprávy z KominictviJK@gmail.com, které vypadají jako poptávka</span></div>
      ${mails.slice(0, 8).map((m) => html`<div class="kv"><span>${fmtDateShort(parseIso(m.date))}</span><span style="flex-grow:1"><b>${m.parsed?.isMayorConfirmation ? 'Potvrzení termínu od obce' : m.title || '(bez předmětu)'}</b><br><small class="sub">${(m.from || '').replace(/<.*>/, '').trim()}${m.parsed?.note ? ` · ${m.parsed.note}` : ''}</small></span><button class="btn small primary" data-mail="${m.id}">Zpracovat</button><button class="btn small" data-mailno="${m.id}">Není poptávka</button></div>`)}
    </div>` : ''}
    <div class="chips">${[['vse', 'Vše'], ['kontrola', 'Kontrola a čištění'], ['ostatni', 'Ostatní práce']].map(([k, l]) => html`<button class="chip ${state.kind === k ? 'on' : ''}" data-kind="${k}">${l}</button>`)}</div>
    ${shown ? html`
      ${group('Teď na řadě', 'domluvit termín, dokončit nabídku nebo už přijato', [...jobs.now].sort(byWhen), 'hot')}
      ${group('Čeká na odpověď k nabídce', 'nabídka odeslána – až se ozve, označ v Nabídce Přijato', jobs.offer)}
      ${group('Později', 'domluvené období (např. jaro 2027) – připomene se měsíc předem', [...jobs.later].sort(byWhen))}
      ${group('Bez termínu', 'zatím bez období – doplň ho přes Upravit', jobs.none)}`
    : html`<div class="card empty" style="margin-top:12px">Žádné otevřené zakázky${state.kind !== 'vse' ? ' v tomhle filtru' : ''}. Novou přidáš tlačítkem nahoře nebo z karty zákazníka.</div>`}`);
  box.querySelectorAll('[data-kind]').forEach((b) => b.addEventListener('click', () => { state.kind = b.dataset.kind; rerender(); }));
  box.querySelectorAll('[data-plan]').forEach((b) => b.addEventListener('click', async () => {
    const q = await get('inquiries', b.dataset.plan); const c = customers.get(q.customerId);
    const t = await pickTermin({ title: `Naplánovat – ${displayName(c)}`, date: q.desiredDate, prefer: q.prefer });
    if (!t) return;
    const a = await scheduleAppointment({ customerId: q.customerId, objectId: q.objectId, date: t.date, block: t.block, time: t.time, kind: q.kind, prefer: q.prefer, note: q.note, tripId: t.tripId, inquiryId: q.id });
    await offerConfirmation(a, c);
    rerender();
  }));
  box.querySelectorAll('[data-offer]').forEach((b) => b.addEventListener('click', async () => {
    const q = await get('inquiries', b.dataset.offer);
    const { startOffer } = await import('./nabidka.js');
    const o = await startOffer({ customer: customers.get(q.customerId), inquiry: q });
    go(`nabidka/${o.id}`);
  }));
  box.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', async () => {
    const q = await get('inquiries', b.dataset.edit);
    await newInquiry(rerender, null, { existing: q });
  }));
  wirePhotoClicks(box, (img) => all3.find((q) => q.id === img.closest('.row')?.querySelector('[data-edit]')?.dataset.edit)?.photos);
  box.querySelectorAll('[data-drop]').forEach((b) => b.addEventListener('click', async () => {
    const ok = await modal({ title: 'Smazat zakázku?', actions: [{ label: 'Zrušit', value: false }, { label: 'Smazat', value: true, kind: 'danger' }] });
    if (ok) { await updateInquiry(b.dataset.drop, { stage: 'lost' }); rerender(); }
  }));
  box.querySelectorAll('[data-mail]').forEach((b) => b.addEventListener('click', async () => {
    const m = mails.find((x) => x.id === b.dataset.mail);
    let parsed = m.parsed;
    if (!parsed && hasAi()) { b.textContent = 'Čtu…'; try { parsed = await readInquiry({ text: `${m.title}\n${m.from}\n${m.text}` }); } catch (e) { toast(e.message); } }
    const done = await applyParsed(parsed || { note: m.title }, rerender, m.text);
    if (done) { await del('queue', m.id); rerender(); }
  }));
  box.querySelectorAll('[data-mailno]').forEach((b) => b.addEventListener('click', async () => { await del('queue', b.dataset.mailno); toast('Vyřazeno'); rerender(); }));
}

// ---------- Cenové nabídky ----------
function tabOffers(box, offers, customers, go) {
  const F = [['aktivni', 'Rozpracované a odeslané'], ['accepted', 'Přijaté'], ['rejected', 'Odmítnuté'], ['vse', 'Vše']];
  if (!F.some(([k]) => k === state.ofilter)) state.ofilter = 'aktivni';
  const list = offers.filter((o) => state.ofilter === 'vse' || (state.ofilter === 'aktivni' ? ['draft', 'sent'].includes(o.status) : o.status === state.ofilter))
    .sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt));
  const sum = (st) => offers.filter((o) => o.status === st).reduce((s2, o) => s2 + offerTotals(o).total, 0);
  box.innerHTML = String(html`
    <div class="chips">${F.map(([k, l]) => html`<button class="chip ${state.ofilter === k ? 'on' : ''}" data-of="${k}">${l}</button>`)}
      <span class="grow"></span><span class="sub">odesláno za ${fmtMoney(sum('sent'))} · přijato za ${fmtMoney(sum('accepted'))}</span></div>
    ${list.length ? html`<div class="list" style="margin-top:10px">${list.map((o) => { const c = customers.get(o.customerId) || {}; const [l, t] = OFFER_STATE[o.status] || ['?', '']; return html`<a class="row" href="#nabidka-${o.id}">
      <span class="main"><span class="title">${o.no || 'koncept'} · ${displayName(c)}</span><span class="meta">${o.subject || 'bez předmětu'} · ${fmtDateShort(parseIso(o.date))}${o.status === 'sent' && o.validUntil ? ` · platí do ${fmtDateShort(parseIso(o.validUntil))}` : ''}</span></span>
      <span class="tag ${t}">${l}</span><b>${fmtMoney(offerTotals(o).total)}</b><span class="chev">›</span></a>`; })}</div>`
    : html`<div class="card empty" style="margin-top:10px">Žádné nabídky v tomhle filtru. Novou uděláš tlačítkem „+ Cenová nabídka“ nahoře, u zakázky nebo v kartě zákazníka.</div>`}`);
  box.querySelectorAll('[data-of]').forEach((b) => b.addEventListener('click', () => { state.ofilter = b.dataset.of; tabOffers(box, offers, customers, go); }));
}

// ---------- Výjezdy a domluvené dny ----------
function tabTrips(box, days, rerender) {
  box.innerHTML = String(html`
    <div class="card-title" style="margin:4px 2px 10px"><span class="sub">Výjezdy do obcí a dny s domluvenými návštěvami (60 dní dopředu). Ťuknutím otevřeš den v kalendáři.</span><button class="btn small primary" data-act="trip">+ Nový výjezd</button></div>
    ${days.length ? html`<div class="grid c2">${days.map((d) => html`<a class="card daycard" href="#kalendar-${d.date}">
      <span class="dc-date"><b>${parseIso(d.date).getDate()}.</b><span>${monthShort(parseIso(d.date).getMonth())}</span></span>
      <span class="main"><b>${fmtDayLong(parseIso(d.date))}</b><span class="sub">${d.cities.join(', ') || 'bez obcí'}</span></span>
      <span style="display:flex;flex-direction:column;align-items:flex-end;gap:4px">${d.trip ? html`<span class="tag new">${TRIP_TYPES[d.trip.type]}</span>` : ''}<span class="tag">${d.appts.length} ${plural(d.appts.length, 'návštěva', 'návštěvy', 'návštěv')}</span></span>
    </a>`)}</div>` : html`<div class="card empty">Zatím žádné výjezdy ani domluvené dny.</div>`}`);
  box.querySelector('[data-act="trip"]').addEventListener('click', () => newTrip(rerender));
}


// Poptávka ze zprávy: vložený text nebo screenshot (SMS, WhatsApp, Messenger…) → AI vyplní
async function fromMessage(done, go) {
  const r = await modal({
    title: 'Poptávka ze zprávy nebo hlasem',
    body: String(html`<p class="sub" style="margin-top:0">Vlož text zprávy, přidej screenshot, nebo poptávku nadiktuj („Novák, Hnojice 45, kotel na uhlí, chce odpoledne příští týden, 777 123 456“). Aplikace najde jméno, adresu, telefon a co zákazník chce. Potvrzení termínu od obce rovnou založí výjezd.</p>
      <label class="field"><span>Text zprávy</span><textarea id="fm-t" rows="5" placeholder="Dobrý den, potřeboval bych vyčistit komín…"></textarea></label>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:10px">
        ${SpeechRec ? html`<button type="button" class="btn soft" id="fm-mic">${icon('mic')} Diktovat</button>` : ''}
        <label class="btn soft">Přidat screenshot<input type="file" accept="image/*" id="fm-i" hidden></label> <span class="sub" id="fm-n">${SpeechRec ? '' : 'Diktovat jde i mikrofonem na klávesnici.'}</span>
      </div>`),
    actions: [{ label: 'Zrušit', value: null }, { label: 'Přečíst', kind: 'primary', value: async (root) => ({ text: root.querySelector('#fm-t').value.trim(), file: root.querySelector('#fm-i').files?.[0] || null }) }],
    onOpen: (root) => {
      root.querySelector('#fm-i').addEventListener('change', (e) => { root.querySelector('#fm-n').textContent = e.target.files?.[0] ? '✓ screenshot přidán' : ''; });
      const mic = root.querySelector('#fm-mic');
      if (!mic) return;
      let rec = null;
      mic.addEventListener('click', () => {
        if (rec) { rec.stop(); return; }
        const ta = root.querySelector('#fm-t');
        const base = ta.value ? `${ta.value.trim()} ` : '';
        rec = new SpeechRec(); rec.lang = 'cs-CZ'; rec.continuous = true; rec.interimResults = true;
        rec.onresult = (e) => { ta.value = base + [...e.results].map((r) => r[0].transcript).join(' '); };
        rec.onend = () => { rec = null; mic.classList.remove('primary'); mic.lastChild.textContent = ' Diktovat'; };
        rec.onerror = (e) => { root.querySelector('#fm-n').textContent = e.error === 'not-allowed' ? 'Povol mikrofon v nastavení Safari.' : 'Diktování nešlo – zkus mikrofon na klávesnici.'; };
        rec.start(); mic.classList.add('primary'); mic.lastChild.textContent = ' Hotovo';
      });
    },
  });
  if (!r || (!r.text && !r.file)) return;
  toast('Čtu zprávu…');
  try {
    const parsed = await readInquiry({ text: r.text, image: r.file ? await photoData(r.file) : null });
    await applyParsed(parsed, done, r.text);
  } catch (e) { toast(e.message); }
}

// Výsledek AI → výjezd (potvrzení obce) nebo předvyplněná poptávka
async function applyParsed(p, done, original = '') {
  if (p.isMayorConfirmation && p.villageDate) {
    const ok = await modal({ title: 'Potvrzení termínu od obce', body: String(html`<p>Založit <b>den v obci ${p.village || ''}</b> na <b>${fmtDayLong(parseIso(p.villageDate))}</b>?</p>`), actions: [{ label: 'Zrušit', value: false }, { label: 'Založit výjezd', value: true, kind: 'primary' }] });
    if (!ok) return false;
    await createTrip({ date: p.villageDate, type: 'obec', villages: p.village ? [p.village] : [], note: 'Potvrzeno obcí' });
    toast('Výjezd založen'); done(); return true;
  }
  const customers = await listCustomers();
  const digits = (x) => String(x || '').replace(/\D/g, '').slice(-9);
  const ph = digits(p.phone);
  let customer = (ph && customers.find((c) => (c.phones || []).some((x) => digits(x) === ph)))
    || (p.lastName && customers.find((c) => norm(c.lastName) === norm(p.lastName) && (!p.city || c.objects.some((o) => norm(o.address.city) === norm(p.city))))) || null;
  const preset = { kind: ['kontrola', 'revize', 'frezovani'].includes(p.kind) ? p.kind : 'ostatni', prefer: PREFS.includes(p.prefer) ? p.prefer : '', note: [p.prefer && !PREFS.includes(p.prefer) ? `hodí se ${p.prefer}` : '', p.note].filter(Boolean).join(' · '), desiredDate: /^\d{4}-\d{2}-\d{2}$/.test(p.desiredDate || '') ? p.desiredDate : '' };
  if (!customer && (p.lastName || p.phone)) preset.newCustomer = p;
  return newInquiry(done, null, { ...preset, customer, original });
}

async function newTrip(done) {
  const r = await modal({
    title: 'Nový výjezd',
    body: String(html`
      <label class="field"><span>Datum</span><input class="input" type="date" id="tr-date" value="${isoDate(new Date())}"></label>
      <div class="field" style="margin-top:10px"><span>Typ</span><div class="chips"><label class="chip"><input type="radio" name="tr-type" value="obec" checked> Den v obci</label><label class="chip"><input type="radio" name="tr-type" value="okruzni"> Okružní výjezd</label></div></div>
      <label class="field" style="margin-top:10px"><span>Obce (oddělit čárkou)</span><input class="input" id="tr-v" placeholder="např. Hnojice, Šternberk"></label>
      <p class="sub">Den v obci = obec vyhlásí termín. Okružní = víc obcí za sebou (časy jízdy doplní Mapy.cz v etapě 5).</p>`),
    actions: [{ label: 'Zrušit', value: null }, { label: 'Vytvořit výjezd', kind: 'primary', value: (root) => ({ date: root.querySelector('#tr-date').value, type: root.querySelector('input[name="tr-type"]:checked').value, villages: root.querySelector('#tr-v').value.split(',').map((x) => x.trim()).filter(Boolean) }) }],
  });
  if (!r?.date) return;
  await createTrip(r);
  toast('Výjezd vytvořen');
  done();
}

// Nová poptávka / zakázka: existující zákazník (hledání) nebo nový; s preset.existing = úprava uložené poptávky
export async function newInquiry(done, go, preset = {}) {
  const customers = await listCustomers();
  const ex = preset.existing || null;
  const st = { q: '', customer: null, objectId: null, kind: 'kontrola', prefer: '', note: '', newCustomer: null, price: '', photos: [], period: null, ...preset };
  if (ex) {
    Object.assign(st, { customer: customers.find((c) => c.id === ex.customerId) || (await get('customers', ex.customerId)), objectId: ex.objectId, kind: ex.kind, prefer: ex.prefer || '', note: ex.note || '', price: ex.price || '', photos: [...(ex.photos || [])] });
    st.period = ex.period || (ex.desiredDate ? { type: 'date', date: ex.desiredDate } : null);
  } else if (preset.desiredDate) st.period = { type: 'date', date: preset.desiredDate };
  if (st.customer && !st.objectId) st.objectId = st.customer.objects.find((o) => !preset.newCustomer?.city || norm(o.address.city) === norm(preset.newCustomer.city))?.id || st.customer.objects[0]?.id;
  if (!KIND_LABEL[st.kind]) st.kind = Object.keys(KIND_LABEL).includes('ostatni') ? 'ostatni' : 'kontrola';
  let resolveDone;
  const finished = new Promise((r) => { resolveDone = r; });
  const root = document.getElementById('modal-root');
  const nc = st.newCustomer;
  // zákazník z poptávky (AI, zpráva) – nemáme ho už? telefon, e-mail, jméno v obci nebo stejná adresa
  const likely = nc ? (() => {
    const cand = { firstName: nc.firstName || '', lastName: nc.lastName || '', type: 'osoba', phones: [nc.phone || ''], email: nc.email || '', objects: [{ address: { street: nc.street || '', city: nc.city || '' } }] };
    const byAddr = nc.street && nc.city ? customers.filter((c) => c.objects.some((o) => norm(o.address.street) === norm(nc.street) && norm(o.address.city) === norm(nc.city))) : [];
    return [...new Set([...findDuplicates(cand, customers), ...byAddr])].slice(0, 3);
  })() : [];
  const thisYear = new Date().getFullYear();
  const draw = () => {
    const found = st.q.length >= 2 ? customers.filter((c) => matches(c, st.q)).slice(0, 6) : [];
    const pt = st.period?.type || '';
    const range = periodRange(st.period);
    root.innerHTML = String(html`<div class="modal-back"><div class="modal wide" role="dialog" aria-modal="true" aria-label="${ex ? 'Upravit zakázku' : 'Nová poptávka'}">
      <h2>${ex ? 'Upravit poptávku / zakázku' : 'Nová poptávka / zakázka'}</h2>
      ${st.customer ? html`<div class="card" style="padding:10px 14px;display:flex;justify-content:space-between;align-items:center"><b>${displayName(st.customer)}</b>${ex ? '' : html`<button class="btn small" data-clear>Změnit</button>`}</div>
        ${st.customer.objects.length > 1 ? html`<div class="chips">${st.customer.objects.map((o) => html`<button class="chip ${st.objectId === o.id ? 'on' : ''}" data-obj="${o.id}">${o.address.street}</button>`)}</div>` : ''}`
      : html`<label class="search">${icon('search')}<input id="nq-q" value="${st.q}" placeholder="Hledej zákazníka – jméno, obec, telefon…" autocomplete="off"></label>
        ${found.map((c) => html`<button class="row pick" data-pick="${c.id}"><span class="main"><span class="title">${displayName(c)}</span><span class="meta">${c.objects[0]?.address.street}, ${c.objects[0]?.address.city}</span></span></button>`)}
        ${likely.length && !st.q ? html`<div class="dup-hint"><b>Asi už ho máš:</b>${likely.map((c) => html`<button class="row pick" data-pick="${c.id}"><span class="main"><span class="title">${displayName(c)}</span><span class="meta">${c.objects[0]?.address.street}, ${c.objects[0]?.address.city}${c.phones?.[0] ? ` · ${fmtPhone(c.phones[0])}` : ''}</span></span><span class="btn small primary">Použít</span></button>`)}</div>` : ''}
        ${nc ? html`<button class="btn ${likely.length ? 'soft' : 'primary'}" data-create>+ Založit zákazníka: ${[nc.firstName, nc.lastName].filter(Boolean).join(' ')}${nc.street || nc.city ? `, ${[nc.street, nc.city].filter(Boolean).join(', ')}` : ''}${nc.phone ? `, ${fmtPhone(nc.phone)}` : ''}</button>` : ''}
        <a class="btn soft" href="#zakaznik-novy" data-newc>+ Nový zákazník (formulář)</a>`}
      ${st.original ? html`<details class="sub"><summary>Původní zpráva</summary><p style="white-space:pre-wrap">${st.original.slice(0, 1500)}</p></details>` : ''}
      <div class="field"><span>Co chce</span><div class="chips">${Object.entries(KIND_LABEL).map(([k, l]) => html`<button class="chip ${st.kind === k ? 'on' : ''}" data-k="${k}">${l}</button>`)}</div></div>
      <div class="field"><span>Kdy přibližně</span>
        <div class="chips">${PERIOD_TYPES.map(([k, l]) => html`<button class="chip ${pt === k ? 'on' : ''}" data-pt="${k}">${l}</button>`)}</div>
        ${SEASONS[pt] || pt === 'month' ? html`<div class="chips" style="margin-top:8px">
          ${pt === 'month' ? html`<select class="input" id="nq-month" style="width:auto">${MONTHS.map((m, i) => html`<option value="${i + 1}" ${Number(st.period.month) === i + 1 ? 'selected' : ''}>${m}</option>`)}</select>` : ''}
          ${[thisYear, thisYear + 1, thisYear + 2].map((y) => html`<button class="chip ${Number(st.period.year) === y ? 'on' : ''}" data-year="${y}">${SEASONS[pt] && pt === 'zima' ? `${y}/${String(y + 1).slice(2)}` : y}</button>`)}
          ${SEASONS[pt] ? html`<span class="sub" style="align-self:center">${SEASONS[pt].hint}</span>` : ''}</div>` : ''}
        ${pt === 'date' ? html`<input class="input" type="date" id="nq-date" value="${st.period.date || ''}" style="margin-top:8px;max-width:220px">` : ''}
        ${range ? html`<span class="sub">Uloží se: <b>${range.label}</b>${pt !== 'date' && pt !== 'asap' ? ' · měsíc předem se ukáže „čas domluvit termín“' : ''}</span>` : ''}
      </div>
      <div class="field"><span>Kdy se mu hodí (den)</span><div class="chips">${PREFS.map((p) => html`<button class="chip ${st.prefer === p ? 'on' : ''}" data-p="${p}">${p}</button>`)}</div></div>
      <div class="grid c2" style="grid-template-columns:minmax(0,2fr) minmax(0,1fr)">
        <label class="field"><span>Popis / poznámka</span><textarea class="input" id="nq-note" rows="3" placeholder="např. vložka nerez 150 mm, 9 m, kouřovod 2 kolena; volat manželce">${st.note}</textarea></label>
        <label class="field"><span>Domluvená cena (nepovinné)</span><input class="input" id="nq-price" inputmode="numeric" value="${st.price}" placeholder="Kč"></label>
      </div>
      <div class="field"><span>Fotodokumentace</span>
        <div class="row-btns" style="max-width:420px">
          <label class="btn soft">Vyfotit<input type="file" accept="image/*" capture="environment" id="nq-cam" hidden></label>
          <label class="btn soft">Z Fotek<input type="file" accept="image/*" multiple id="nq-img" hidden></label>
        </div>
        ${photoStrip(st.photos, { remove: true })}
      </div>
      <div class="actions"><button class="btn" data-cancel>Zrušit</button><button class="btn primary" data-save ${st.customer ? '' : 'disabled'}>${ex ? 'Uložit změny' : 'Uložit'}</button></div>
    </div></div>`);
    const q = root.querySelector('#nq-q');
    if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); q.addEventListener('input', () => { st.q = q.value; draw(); }); }
    root.querySelector('#nq-note').addEventListener('input', (e) => { st.note = e.target.value; });
    root.querySelector('#nq-price').addEventListener('input', (e) => { st.price = e.target.value.replace(/[^\d]/g, ''); });
    root.querySelector('#nq-date')?.addEventListener('change', (e) => { st.period = { type: 'date', date: e.target.value }; draw(); });
    root.querySelector('#nq-month')?.addEventListener('change', (e) => { const m = Number(e.target.value); st.period = { type: 'month', month: m, year: defaultYear('month', m) }; draw(); });
    root.querySelectorAll('[data-pt]').forEach((b) => b.addEventListener('click', () => {
      const t = b.dataset.pt;
      if (st.period?.type === t) st.period = null;
      else if (t === 'month') { const m = new Date().getMonth() + 2 > 12 ? 1 : new Date().getMonth() + 2; st.period = { type: 'month', month: m, year: defaultYear('month', m) }; }
      else if (t === 'date') st.period = { type: 'date', date: '' };
      else st.period = { type: t, year: SEASONS[t] ? defaultYear(t) : undefined };
      draw();
    }));
    root.querySelectorAll('[data-year]').forEach((b) => b.addEventListener('click', () => { st.period = { ...st.period, year: Number(b.dataset.year) }; draw(); }));
    const addPhotos = async (e) => { for (const f of e.target.files || []) st.photos.push(await shrinkPhoto(f)); draw(); };
    root.querySelector('#nq-cam').addEventListener('change', addPhotos);
    root.querySelector('#nq-img').addEventListener('change', addPhotos);
    root.querySelectorAll('[data-rm-photo]').forEach((b) => b.addEventListener('click', () => { st.photos.splice(Number(b.dataset.rmPhoto), 1); draw(); }));
    wirePhotoClicks(root, () => st.photos);
    root.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', () => { st.customer = customers.find((c) => c.id === b.dataset.pick); st.objectId = st.customer.objects[0]?.id; draw(); }));
    root.querySelector('[data-clear]')?.addEventListener('click', () => { st.customer = null; draw(); });
    root.querySelectorAll('[data-obj]').forEach((b) => b.addEventListener('click', () => { st.objectId = b.dataset.obj; draw(); }));
    root.querySelectorAll('[data-k]').forEach((b) => b.addEventListener('click', () => { st.kind = b.dataset.k; draw(); }));
    root.querySelectorAll('[data-p]').forEach((b) => b.addEventListener('click', () => { st.prefer = st.prefer === b.dataset.p ? '' : b.dataset.p; draw(); }));
    root.querySelector('[data-newc]')?.addEventListener('click', () => { root.innerHTML = ''; resolveDone(false); });
    root.querySelector('[data-create]')?.addEventListener('click', async () => {
      const c = emptyCustomer();
      Object.assign(c, { firstName: nc.firstName || '', lastName: nc.lastName || '', phones: [nc.phone || ''], email: nc.email || '', source: 'zpráva', delivery: nc.email && !nc.phone ? 'email' : 'whatsapp' });
      Object.assign(c.objects[0].address, { street: nc.street || '', city: nc.city || '' });
      if (nc.fuel === 'plyn') c.objects[0].chimneys[0].fuel = 'plyn';
      try { const { completeAddress } = await import('../mapy.js'); await completeAddress(c.objects[0]); } catch { /* doplní se později */ }
      st.customer = await saveCustomer(c); st.objectId = c.objects[0].id; customers.push(st.customer);
      toast('Zákazník založen – detaily doplníš v kartě'); draw();
    });
    root.querySelector('[data-cancel]').addEventListener('click', () => { root.innerHTML = ''; resolveDone(false); });
    root.querySelector('[data-save]').addEventListener('click', async () => {
      if (!ex) {
        const busy = await openWork(st.customer.id);
        if (busy.length) {
          const ok = await modal({ title: 'Tenhle zákazník už něco má', body: String(html`<p><b>${displayName(st.customer)}</b>:</p><ul>${busy.map((x) => html`<li>${x}</li>`)}</ul><p>Opravdu založit další poptávku?</p>`), actions: [{ label: 'Zpět', value: false }, { label: 'Přesto uložit', value: true, kind: 'primary' }] });
          if (!ok) { draw(); return; }
        }
      }
      const r = periodRange(st.period);
      const data = {
        customerId: st.customer.id, objectId: st.objectId, kind: st.kind, prefer: st.prefer, note: st.note.trim(),
        price: st.price ? Number(st.price) : '', photos: st.photos,
        period: st.period?.type === 'date' ? null : (st.period || null),
        desiredDate: st.period?.type === 'date' ? st.period.date || '' : '',
        periodFrom: r && st.period?.type !== 'date' ? r.from : '', periodTo: r && st.period?.type !== 'date' ? r.to : '', periodLabel: r && st.period?.type !== 'date' ? r.label : '',
      };
      if (ex) await updateInquiry(ex.id, data);
      else await createInquiry({ ...data, stage: 'open' });
      root.innerHTML = '';
      toast(ex ? 'Uloženo' : 'Poptávka uložena');
      state.tab = 'zakazky';
      done?.();
      resolveDone(true);
    });
  };
  draw();
  return finished;
}

// Co už zákazník rozjeté má: otevřená poptávka, domluvený termín, rozpracovaná zpráva
async function openWork(customerId) {
  const [inqs, aps, docs] = await Promise.all([all('inquiries'), all('appointments'), all('documents')]);
  const today = isoDate();
  const out = [];
  for (const q of inqs) if (q.customerId === customerId && !['done', 'lost'].includes(q.stage)) out.push(`otevřená poptávka (${KIND_LABEL[q.kind] || q.kind})`);
  for (const a of aps) if (a.customerId === customerId && a.status === 'planned' && a.date >= today) out.push(`domluvený termín ${fmtDayLong(parseIso(a.date))}`);
  for (const d of docs) if (d.customerId === customerId && d.status === 'draft') out.push('rozpracovaná zpráva – pokračuj v ní (Dnes nahoře)');
  return out;
}
