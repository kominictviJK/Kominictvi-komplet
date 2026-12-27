// Poptávky – dvě dráhy: Kontroly a čištění (Oslovit → Čeká → Domluvit termín) a Práce a nabídky (poptávka → nabídka → domluveno → naplánováno) + Výjezdy
import { all, get, put, del } from '../db.js';
import { displayName, salutation, matches, listCustomers, saveCustomer, emptyCustomer, norm, findDuplicates } from '../customers.js';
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

const state = { tab: 'kontroly', ktab: null, ofilter: 'aktivni', selected: new Set(), ksel: new Set() };
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

export async function render(el, { args, go }) {
  if (args[0]) {
    const a = args[0];
    if (['oslovit', 'ceka', 'domluvit'].includes(a)) { state.tab = 'kontroly'; state.ktab = a; }
    else if (a === 'poptavky' || a === 'kontroly') state.tab = 'kontroly';
    else if (a === 'zakazky' || a === 'prace') state.tab = 'prace';
    else state.tab = a;
  }
  const today = isoDate(new Date());
  await ensureOfferJobs();
  const [cands, waiting, open, done, offers, trips, appts, mails] = await Promise.all([
    contactCandidates(), listInquiries(['waiting']), listInquiries(['open']), listInquiries(['done']), all('offers'),
    upcomingTrips(), appointmentsBetween(today, addDays(today, 120)), pending('mail'),
  ]);
  const customers = new Map((await all('customers')).map((c) => [c.id, c]));
  const offerById = new Map(offers.map((o) => [o.id, o]));
  const apById = new Map(appts.map((a) => [a.id, a]));
  const toSchedule = open.filter((q) => q.kind === 'kontrola');
  const work = workSteps(open.filter((q) => q.kind !== 'kontrola'), done.filter((q) => q.kind !== 'kontrola'), offerById, apById);
  const days = dayList(trips, appts.filter((a) => a.date <= addDays(today, 60)), customers);
  const ctx = { customers, offerById, apById, days, today, go };
  if (!state.ktab) state.ktab = toSchedule.length ? 'domluvit' : waiting.length ? 'ceka' : 'oslovit';
  const workOpen = work.poptavka.length + work.nabidka.length + work.domluveno.length;
  const waitOffers = work.nabidka.filter((q) => offerById.get(q.offerId)?.status === 'sent').length;
  const tiles = [
    ['kontroly', 'Kontroly a čištění', toSchedule.length + waiting.length, [`${toSchedule.length} domluvit`, `${waiting.length} čeká`, `${cands.length} oslovit`].join(' · '), toSchedule.length > 0],
    ['prace', 'Práce a nabídky', workOpen, [work.poptavka.length ? `${work.poptavka.length} nové` : '', work.nabidka.length ? `${work.nabidka.length} nabídky${waitOffers ? ` (${waitOffers} čeká)` : ''}` : '', work.domluveno.length ? `${work.domluveno.length} naplánovat` : '', work.naplanovano.length ? `${work.naplanovano.length} v plánu` : ''].filter(Boolean).join(' · ') || 'nic otevřeného', work.poptavka.length + work.domluveno.length > 0],
    ['vyjezdy', 'Výjezdy a dny', days.length, days[0] ? `nejbližší ${fmtDayLong(parseIso(days[0].date)).toLowerCase()}` : 'nic domluveno', false],
  ];
  const tabKey = state.tab === 'nabidky' ? 'prace' : state.tab;
  el.innerHTML = String(html`
    <div class="page-head">
      <h1>Poptávky</h1>
      <span class="grow"></span>
      <button class="btn primary" data-act="add">${icon('plus')} Přidat</button>
    </div>
    <div class="ptiles three">${tiles.map(([k, l, n, sub, hot]) => html`<button class="ptile ${tabKey === k ? 'on' : ''} ${hot ? 'hot' : ''}" data-tab="${k}">
      <span class="pt-label">${l}</span><span class="pt-big">${n}</span><span class="pt-sub">${sub}</span></button>`)}</div>
    ${mails.length && state.tab !== 'vyjezdy' ? html`<div class="card" style="border-left:4px solid var(--gold);margin-bottom:12px">
      <div class="card-title"><h3>Z e-mailu (${mails.length})</h3><span class="sub">zprávy z KominictviJK@gmail.com, které vypadají jako poptávka</span></div>
      ${mails.slice(0, 8).map((m) => html`<div class="kv"><span>${fmtDateShort(parseIso(m.date))}</span><span style="flex-grow:1"><b>${m.parsed?.isMayorConfirmation ? 'Potvrzení termínu od obce' : m.title || '(bez předmětu)'}</b><br><small class="sub">${(m.from || '').replace(/<.*>/, '').trim()}${m.parsed?.note ? ` · ${m.parsed.note}` : ''}</small></span><button class="btn small primary" data-mail="${m.id}">Zpracovat</button><button class="btn small" data-mailno="${m.id}">Není poptávka</button></div>`)}
    </div>` : ''}
    <div id="tab"></div>`);
  const rerender = () => render(el, { args: [], go });
  ctx.rerender = rerender;
  el.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { state.tab = b.dataset.tab; rerender(); }));
  el.querySelector('[data-act="add"]').addEventListener('click', async () => {
    const v = await modal({ title: 'Přidat', body: '<p class="sub" style="margin-top:0">Co chceš přidat?</p>', actions: [
      { label: 'Novou poptávku (napsat)', value: 'new', kind: 'primary' },
      ...(hasAi() ? [{ label: 'Poptávku ze zprávy nebo screenshotu', value: 'ai' }, { label: 'Poptávku hlasem', value: 'voice' }] : []),
      { label: 'Cenovou nabídku', value: 'offer' },
      { label: 'Výjezd do obcí', value: 'trip' },
    ] });
    if (v === 'new') newInquiry(rerender, go);
    else if (v === 'ai' || v === 'voice') fromMessage(rerender, go, { voice: v === 'voice' });
    else if (v === 'offer') go('nabidka/nova');
    else if (v === 'trip') newTrip(rerender);
  });
  el.querySelectorAll('[data-mail]').forEach((b) => b.addEventListener('click', async () => {
    const m = mails.find((x) => x.id === b.dataset.mail);
    let parsed = m.parsed;
    if (!parsed && hasAi()) { b.textContent = 'Čtu…'; try { parsed = await readInquiry({ text: `${m.title}\n${m.from}\n${m.text}` }); } catch (e) { toast(e.message); } }
    const ok = await applyParsed(parsed || { note: m.title }, rerender, m.text);
    if (ok) { await del('queue', m.id); rerender(); }
  }));
  el.querySelectorAll('[data-mailno]').forEach((b) => b.addEventListener('click', async () => { await del('queue', b.dataset.mailno); toast('Vyřazeno'); rerender(); }));
  const box = el.querySelector('#tab');
  if (state.tab === 'nabidky') tabOffers(box, offers, customers, () => { state.tab = 'prace'; rerender(); });
  else if (state.tab === 'vyjezdy') tabTrips(box, days, rerender);
  else if (state.tab === 'prace') tabWork(box, work, ctx, offers.length);
  else { state.tab = 'kontroly'; tabChecks(box, { cands, waiting, toSchedule }, ctx); }
}

const plural = (n, one, few, many) => (n === 1 ? one : n > 1 && n < 5 ? few : many);
const daysAgo = (d) => (d ? Math.floor((Date.now() - new Date(d).getTime()) / 86400000) : null);
const NEEDS_OFFER = ['vlozkovani', 'oprava', 'ostatni'];
const byWhen = (a, b) => (a.desiredDate || a.periodFrom || 'z').localeCompare(b.desiredDate || b.periodFrom || 'z');

// Starší nabídky bez zakázky (z dřívějška) dostanou svou zakázku, ať je všechno na jednom místě
async function ensureOfferJobs() {
  for (const o of await all('offers')) {
    if (o.inquiryId || !['draft', 'sent'].includes(o.status)) continue;
    const q = await createInquiry({ customerId: o.customerId, objectId: o.objectId, kind: 'ostatni', stage: 'open', note: o.subject || '', offerId: o.id, viaOffer: true, trial: o.trial });
    await put('offers', { ...o, inquiryId: q.id });
  }
}

// Práce (vše kromě kontrol) podle kroku: ① nová poptávka ② nabídka ③ domluveno – naplánovat ④ naplánováno
function workSteps(open, done, offerById, apById) {
  const out = { poptavka: [], nabidka: [], domluveno: [], naplanovano: [] };
  for (const q of open) {
    const of = q.offerId ? offerById.get(q.offerId) : null;
    if (q.offerAccepted || (q.price && (!of || of.status === 'accepted'))) out.domluveno.push(q);
    else if (of && ['draft', 'sent'].includes(of.status)) out.nabidka.push(q);
    else out.poptavka.push(q);
  }
  for (const q of done) { const a = q.appointmentId && apById.get(q.appointmentId); if (a && a.status === 'planned') out.naplanovano.push({ ...q, _ap: a }); }
  out.poptavka.sort(byWhen); out.domluveno.sort(byWhen);
  out.nabidka.sort((a, b) => (offerById.get(a.offerId)?.status || '').localeCompare(offerById.get(b.offerId)?.status || ''));
  out.naplanovano.sort((a, b) => a._ap.date.localeCompare(b._ap.date));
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

// Menu ⋯ – vedlejší akce v okně (✕ zavře, nic se nestane)
async function moreMenu(title, items) {
  const v = await modal({ title, actions: items.map((it, i) => ({ label: it.label, value: i, kind: it.kind || '' })) });
  if (v != null) await items[v].run();
}
const custLink = (c) => html`<a class="title" href="#karta-${c.id}" style="color:inherit;text-decoration:none">${displayName(c)}</a>`;
const objOf = (c, q) => c.objects.find((x) => x.id === q.objectId) || c.objects[0];
const whenTags = (q) => html`${periodState(q) === 'brzy' ? html`<span class="tag warn">čas domluvit termín</span>` : periodState(q) === 'po' ? html`<span class="tag bad">termín už minul</span>` : ''}${q.desiredDate ? html`<span class="tag">chce ${fmtDateShort(parseIso(q.desiredDate))}</span>` : q.periodLabel ? html`<span class="tag">${q.periodLabel}</span>` : ''}${q.prefer ? html`<span class="tag">hodí se: ${q.prefer}</span>` : ''}`;

async function planOne(q, ctx) {
  const c = ctx.customers.get(q.customerId);
  const sug = suggestDay(objOf(c, q)?.address.city, ctx.days);
  const t = await pickTermin({ title: `Naplánovat – ${displayName(c)}`, date: q.desiredDate || sug?.date || '', prefer: q.prefer });
  if (!t) return;
  const a = await scheduleAppointment({ customerId: q.customerId, objectId: q.objectId, date: t.date, block: t.block, time: t.time, kind: q.kind, prefer: q.prefer, note: q.note, tripId: t.tripId || q.tripId, inquiryId: q.id });
  await offerConfirmation(a, c);
  ctx.rerender();
}
async function editJob(q, ctx) { await newInquiry(ctx.rerender, null, { existing: await get('inquiries', q.id) }); }
async function dropJob(q, ctx, what = 'poptávku') {
  const ok = await modal({ title: `Smazat ${what}?`, actions: [{ label: 'Zrušit', value: false }, { label: 'Smazat', value: true, kind: 'danger' }] });
  if (ok) { await updateInquiry(q.id, { stage: 'lost' }); ctx.rerender(); }
}

// Nejbližší den, kdy už jede do té obce (výjezd nebo domluvené návštěvy)
function suggestDay(city, days) {
  if (!city) return null;
  return days.find((d) => d.cities.includes(city)) || null;
}

// ---------- Kontroly a čištění: ① Oslovit → ② Čeká na odpověď → ③ Domluvit termín ----------
function tabChecks(box, { cands, waiting, toSchedule }, ctx) {
  const steps = [['oslovit', '① Oslovit', cands.length], ['ceka', '② Čeká na odpověď', waiting.length], ['domluvit', '③ Domluvit termín', toSchedule.length]];
  box.innerHTML = String(html`<div class="seg" style="margin-bottom:12px">${steps.map(([k, l, n]) => html`<button class="${state.ktab === k ? 'on' : ''}" data-ktab="${k}">${l} <span class="count">${n}</span></button>`)}</div><div id="ktab"></div>`);
  box.querySelectorAll('[data-ktab]').forEach((b) => b.addEventListener('click', () => { state.ktab = b.dataset.ktab; tabChecks(box, { cands, waiting, toSchedule }, ctx); }));
  const inner = box.querySelector('#ktab');
  if (state.ktab === 'oslovit') tabContact(inner, cands, ctx.rerender);
  else if (state.ktab === 'ceka') tabWaiting(inner, waiting, ctx);
  else tabSchedule(inner, toSchedule, ctx);
}

// ③ Domluvit termín – po obcích, výběr více lidí, návrh dne, kdy už tam jede
function tabSchedule(box, list, ctx) {
  if (!list.length) { box.innerHTML = String(html`<div class="card empty">Všechny kontroly mají termín. Nové přibudou z pozvánek (Potvrdil) nebo z poptávek.</div>`); return; }
  const groups = new Map();
  for (const q of list) { const c = ctx.customers.get(q.customerId); if (!c) continue; const city = objOf(c, q)?.address.city || 'bez obce'; if (!groups.has(city)) groups.set(city, []); groups.get(city).push(q); }
  const sorted = [...groups].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], 'cs'));
  box.innerHTML = String(html`
    <p class="sub" style="margin-top:0">Kontroly, které chtějí termín, seskupené po obcích. Zaškrtni víc lidí a naplánuj je najednou – aplikace nabídne den, kdy už do obce jedeš, a připraví potvrzovací SMS.</p>
    ${sorted.map(([city, qs]) => {
      const sug = suggestDay(city, ctx.days);
      return html`<div class="card" style="margin-top:10px">
        <div class="card-title">
          <span><h3 style="display:inline">${city}</h3> <span class="sub">${qs.length} ${plural(qs.length, 'zákazník', 'zákazníci', 'zákazníků')}</span></span>
          <span style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end">${qs.length > 1 ? html`<button class="btn small" data-kall="${city}">Vybrat všechny</button>` : ''}<button class="btn small primary" data-kplan="${city}">Naplánovat vybrané</button></span>
        </div>
        ${sug ? html`<button class="sug-day" data-ksug="${city}">${icon('calendar')} Do obce ${city} jedeš <b>${fmtDayLong(parseIso(sug.date)).toLowerCase()}</b>${sug.trip ? ` (${TRIP_TYPES[sug.trip.type]})` : ` (${sug.appts.length} ${plural(sug.appts.length, 'návštěva', 'návštěvy', 'návštěv')})`} – přidat vybrané do tohoto dne ›</button>` : ''}
        ${qs.map((q) => { const c = ctx.customers.get(q.customerId); const o = objOf(c, q); return html`<div class="row selrow">
          <label class="selbox"><input type="checkbox" data-ksel="${q.id}" ${state.ksel.has(q.id) ? 'checked' : ''}></label>
          <span class="main">${custLink(c)} ${c.isNew ? html`<span class="tag new">NOVÝ</span>` : ''}<span class="meta">${o.address.street} · ${(c.phones || [])[0] ? fmtPhone(c.phones[0]) : 'bez telefonu'}</span>
            <span class="meta tags">${whenTags(q)}</span>${q.note ? html`<span class="meta note">${q.note}</span>` : ''}</span>
          <span class="job-acts row-dir"><button class="btn small primary" data-kone="${q.id}">Naplánovat</button><button class="btn small more" data-kmore="${q.id}" aria-label="Další">⋯</button></span>
        </div>`; })}
      </div>`;
    })}`);
  const byId = new Map(list.map((q) => [q.id, q]));
  box.querySelectorAll('[data-ksel]').forEach((c) => c.addEventListener('change', () => { if (c.checked) state.ksel.add(c.dataset.ksel); else state.ksel.delete(c.dataset.ksel); }));
  box.querySelectorAll('[data-kall]').forEach((b) => b.addEventListener('click', () => {
    groups.get(b.dataset.kall).forEach((q) => state.ksel.add(q.id));
    box.querySelectorAll('[data-ksel]').forEach((c) => { c.checked = state.ksel.has(c.dataset.ksel); });
  }));
  const bulk = async (city, useSug) => {
    let qs = groups.get(city).filter((q) => state.ksel.has(q.id));
    if (!qs.length && groups.get(city).length === 1) qs = groups.get(city);
    if (!qs.length) { toast('Nejdřív zaškrtni, koho naplánovat'); return; }
    const sug = suggestDay(city, ctx.days);
    let t;
    if (useSug && sug) t = { date: sug.date, block: '', time: '', tripId: sug.trip?.id || null };
    else t = await pickTermin({ title: `Naplánovat – ${city} (${qs.length})`, date: sug?.date || '' });
    if (!t) return;
    const made = [];
    for (const q of qs) {
      const a = await scheduleAppointment({ customerId: q.customerId, objectId: q.objectId, date: t.date, block: t.block, time: t.time, kind: q.kind, prefer: q.prefer, note: q.note, tripId: t.tripId || q.tripId, inquiryId: q.id });
      made.push([a, ctx.customers.get(q.customerId)]); state.ksel.delete(q.id);
    }
    toast(`${made.length} ${plural(made.length, 'kontrola naplánována', 'kontroly naplánovány', 'kontrol naplánováno')} na ${fmtDateShort(parseIso(t.date))}`);
    if (!t.block && !t.time) toast('Časy jim nastavíš v Dnes / Kalendáři přetažením, potvrzení pošli potom');
    else await confirmMany(made);
    ctx.rerender();
  };
  box.querySelectorAll('[data-kplan]').forEach((b) => b.addEventListener('click', () => bulk(b.dataset.kplan, false)));
  box.querySelectorAll('[data-ksug]').forEach((b) => b.addEventListener('click', () => bulk(b.dataset.ksug, true)));
  box.querySelectorAll('[data-kone]').forEach((b) => b.addEventListener('click', () => planOne(byId.get(b.dataset.kone), ctx)));
  box.querySelectorAll('[data-kmore]').forEach((b) => b.addEventListener('click', () => {
    const q = byId.get(b.dataset.kmore);
    moreMenu(displayName(ctx.customers.get(q.customerId)), [
      { label: 'Upravit poptávku', run: () => editJob(q, ctx) },
      { label: 'Karta zákazníka', run: () => ctx.go(`karta/${q.customerId}`) },
      { label: 'Smazat poptávku', kind: 'danger', run: () => dropJob(q, ctx) },
    ]);
  }));
}

// ② Čeká na odpověď – pozvánky
function tabWaiting(box, waiting, ctx) {
  if (!waiting.length) { box.innerHTML = String(html`<div class="card empty">Nikdo nečeká na odpověď. Pozvánky pošleš v kroku ① Oslovit.</div>`); return; }
  box.innerHTML = String(html`<p class="sub" style="margin-top:0">Pozvaní zákazníci. Až odpoví, ťukni Potvrdil (termín z pozvánky), jinou možnost najdeš pod ⋯.</p>
    <div class="list">${waiting.map((q) => {
      const c = ctx.customers.get(q.customerId); if (!c) return '';
      const o = objOf(c, q); const ago = daysAgo(q.invitedAt);
      return html`<div class="row">
        <span class="main">${custLink(c)}<span class="meta">${o.address.street}, ${o.address.city} · ${(c.phones || [])[0] ? fmtPhone(c.phones[0]) : ''}</span>
          <span class="meta tags">${q.desiredDate ? html`<span class="tag">pozván na ${fmtDateShort(parseIso(q.desiredDate))}</span>` : ''}${ago != null ? html`<span class="tag ${ago >= 5 ? 'warn' : ''}">${ago === 0 ? 'pozván dnes' : `pozván před ${ago} ${ago === 1 ? 'dnem' : 'dny'}`}</span>` : ''}</span></span>
        <span class="job-acts row-dir"><button class="btn small primary" data-confirm="${q.id}">Potvrdil</button><button class="btn small more" data-wmore="${q.id}" aria-label="Další">⋯</button></span></div>`;
    })}</div>`);
  const handle = async (id, ask) => {
    const q = await get('inquiries', id); const c = ctx.customers.get(q.customerId);
    const t = await pickTermin({ title: `Termín – ${displayName(c)}`, date: ask ? '' : q.desiredDate, prefer: q.prefer });
    if (!t) return;
    const a = await scheduleAppointment({ customerId: q.customerId, objectId: q.objectId, date: t.date, block: t.block, time: t.time, kind: q.kind, prefer: q.prefer, tripId: t.tripId || q.tripId, inquiryId: q.id });
    await offerConfirmation(a, c);
    ctx.rerender();
  };
  box.querySelectorAll('[data-confirm]').forEach((b) => b.addEventListener('click', () => handle(b.dataset.confirm, false)));
  box.querySelectorAll('[data-wmore]').forEach((b) => b.addEventListener('click', () => {
    const q = waiting.find((x) => x.id === b.dataset.wmore);
    moreMenu(displayName(ctx.customers.get(q.customerId)), [
      { label: 'Chce jiný termín', run: () => handle(q.id, true) },
      { label: 'Ozval se, termín domluvím později', run: async () => { await updateInquiry(q.id, { stage: 'open', desiredDate: '' }); toast('Přesunuto do ③ Domluvit termín'); ctx.rerender(); } },
      { label: 'Karta zákazníka', run: () => ctx.go(`karta/${q.customerId}`) },
      { label: 'Nemá zájem', kind: 'danger', run: async () => { await updateInquiry(q.id, { stage: 'lost' }); toast('Odebráno'); ctx.rerender(); } },
    ]);
  }));
}

// ---------- Práce a nabídky: ① Nové poptávky ② Nabídky ③ Domluveno – naplánovat ④ Naplánováno ----------
function tabWork(box, work, ctx, offerCount) {
  const { customers, offerById } = ctx;
  const row = (q, step) => {
    const c = customers.get(q.customerId); if (!c) return '';
    const o = objOf(c, q);
    const of = q.offerId ? offerById.get(q.offerId) : null;
    const ago = of?.status === 'sent' ? daysAgo(of.sentAt) : null;
    let primary;
    if (step === 'poptavka') primary = NEEDS_OFFER.includes(q.kind) ? html`<button class="btn small primary" data-wo="${q.id}">Udělat nabídku</button>` : html`<button class="btn small primary" data-wp="${q.id}">Naplánovat</button>`;
    else if (step === 'nabidka') primary = of.status === 'draft' ? html`<a class="btn small primary" href="#nabidka-${of.id}">Dokončit nabídku</a>` : html`<button class="btn small primary" data-wacc="${of.id}">Přijal</button>`;
    else if (step === 'domluveno') primary = html`<button class="btn small primary" data-wp="${q.id}">Naplánovat</button>`;
    else primary = html`<a class="btn small soft" href="#kalendar-${q._ap.date}">Den v kalendáři</a>`;
    return html`<div class="row job" style="align-items:flex-start">
      <span class="main">
        <span>${custLink(c)} <span class="sub" style="font-weight:600">· ${KIND_LABEL[q.kind] || q.kind}</span></span>
        <span class="meta">${o ? `${o.address.street}, ${o.address.city}` : ''}${(c.phones || [])[0] ? ` · ${fmtPhone(c.phones[0])}` : ''}</span>
        <span class="meta tags">${step === 'naplanovano' ? html`<span class="tag ok">${fmtDayLong(parseIso(q._ap.date))}${q._ap.time ? ` · ${q._ap.time}` : q._ap.block ? ` · ${q._ap.block}` : ''}</span>` : whenTags(q)}${q.offerAccepted ? html`<span class="tag ok">nabídka přijata</span>` : ''}${of && step === 'nabidka' ? html`<span class="tag ${of.status === 'draft' ? 'warn' : ''}">${of.status === 'draft' ? 'koncept nabídky' : `nabídka ${of.no || ''} odeslána${ago != null ? (ago === 0 ? ' dnes' : ` před ${ago} ${ago === 1 ? 'dnem' : 'dny'}`) : ''}`}</span>${ago >= 7 ? html`<span class="tag warn">připomeň se</span>` : ''}` : ''}${(of ? offerTotals(of).total : q.price) ? html`<span class="tag">${fmtMoney(of && offerTotals(of).total ? offerTotals(of).total : q.price)}</span>` : ''}</span>
        ${q.note || of?.subject ? html`<span class="meta note">${q.note || of.subject}</span>` : ''}
        ${photoStrip(q.photos, { small: true })}
      </span>
      <span class="job-acts row-dir">${primary}${step !== 'naplanovano' ? html`<button class="btn small more" data-wmore="${q.id}" data-step="${step}" aria-label="Další">⋯</button>` : ''}</span></div>`;
  };
  const group = (key, title, sub) => work[key].length ? html`<div class="jobgroup ${key === 'domluveno' || key === 'poptavka' ? 'hot' : ''}"><div class="card-title" style="margin:16px 2px 8px"><h3>${title} <span class="count">${work[key].length}</span></h3><span class="sub">${sub}</span></div><div class="list">${work[key].map((q) => row(q, key))}</div></div>` : '';
  const any = Object.values(work).some((l) => l.length);
  box.innerHTML = String(html`
    <div class="card-title" style="margin:0 2px"><span class="sub">Vložkování, opravy, frézování, revize a ostatní práce – od poptávky přes nabídku po termín.</span><button class="btn small soft" data-act="alloffers">Všechny nabídky (${offerCount})</button></div>
    ${any ? html`
      ${group('poptavka', '① Nové poptávky', 'udělej nabídku, nebo rovnou naplánuj')}
      ${group('nabidka', '② Nabídky', 'koncept dokonči, u odeslané označ, jak to dopadlo')}
      ${group('domluveno', '③ Domluveno – naplánovat', 'přijatá nabídka nebo domluvená cena')}
      ${group('naplanovano', '④ Naplánováno', 'má termín – po práci uděláš doklad podle nabídky')}`
    : html`<div class="card empty" style="margin-top:12px">Žádné otevřené práce. Novou přidáš tlačítkem Přidat nebo z karty zákazníka.</div>`}`);
  const allQ = new Map([...work.poptavka, ...work.nabidka, ...work.domluveno, ...work.naplanovano].map((q) => [q.id, q]));
  box.querySelector('[data-act="alloffers"]').addEventListener('click', () => { state.tab = 'nabidky'; ctx.rerender(); });
  const startOfferFor = async (q) => { const { startOffer } = await import('./nabidka.js'); const o = await startOffer({ customer: customers.get(q.customerId), inquiry: await get('inquiries', q.id) }); ctx.go(`nabidka/${o.id}`); };
  const setSt = async (id, st) => { const { setOfferStatus } = await import('./nabidka.js'); await setOfferStatus(await get('offers', id), st); ctx.rerender(); };
  box.querySelectorAll('[data-wo]').forEach((b) => b.addEventListener('click', () => startOfferFor(allQ.get(b.dataset.wo))));
  box.querySelectorAll('[data-wp]').forEach((b) => b.addEventListener('click', () => planOne(allQ.get(b.dataset.wp), ctx)));
  box.querySelectorAll('[data-wacc]').forEach((b) => b.addEventListener('click', () => setSt(b.dataset.wacc, 'accepted')));
  box.querySelectorAll('[data-wmore]').forEach((b) => b.addEventListener('click', () => {
    const q = allQ.get(b.dataset.wmore); const step = b.dataset.step;
    const of = q.offerId ? offerById.get(q.offerId) : null;
    const items = [];
    if (step === 'poptavka') items.push(NEEDS_OFFER.includes(q.kind) ? { label: 'Naplánovat bez nabídky', run: () => planOne(q, ctx) } : { label: 'Udělat cenovou nabídku', run: () => startOfferFor(q) });
    if (step === 'nabidka' && of.status === 'sent') items.push({ label: 'Odmítl', kind: 'danger', run: () => setSt(of.id, 'rejected') }, { label: 'Připomenout se (SMS)', run: () => remindOffer(of, customers.get(q.customerId)) });
    if (step === 'nabidka' && of.status === 'draft') items.push({ label: 'Naplánovat bez nabídky', run: () => planOne(q, ctx) });
    if (of) items.push({ label: `Otevřít nabídku ${of.no || '(koncept)'}`, run: () => ctx.go(`nabidka/${of.id}`) });
    items.push({ label: 'Upravit poptávku', run: () => editJob(q, ctx) }, { label: 'Karta zákazníka', run: () => ctx.go(`karta/${q.customerId}`) }, { label: 'Smazat', kind: 'danger', run: () => dropJob(q, ctx, 'zakázku') });
    moreMenu(`${displayName(customers.get(q.customerId))} · ${KIND_LABEL[q.kind] || ''}`, items);
  }));
  wirePhotoClicks(box, (img) => allQ.get(img.closest('.row')?.querySelector('[data-wmore]')?.dataset.wmore)?.photos);
}

// Připomenutí odeslané nabídky – SMS připravená k odeslání
async function remindOffer(of, c) {
  const body = `Dobrý den${salutation(c) ? `, ${salutation(c)}` : ''}, chtěl jsem se zeptat, zda jste měl${c.type === 'osoba' ? '/a' : 'i'} čas projít cenovou nabídku č. ${of.no || ''}${of.subject ? ` na ${of.subject.toLowerCase()}` : ''}. Kdybyste měl${c.type === 'osoba' ? '/a' : 'i'} jakýkoli dotaz, rád ho zodpovím. Kominictví Klimesch, tel. 702 048 741`;
  await smsQueue({ title: 'Připomenout nabídku', note: 'Text si před odesláním můžeš upravit ve Zprávách.', items: [{ name: displayName(c), phone: c.phones?.[0], body, onSent: () => put('offers', { ...of, remindedAt: new Date().toISOString() }) }] });
}

// Potvrzovací SMS pro víc naplánovaných najednou
async function confirmMany(made) {
  await smsQueue({
    title: 'Potvrzení termínů', note: 'Každá SMS se otevře ve Zprávách. Kdo už termín ví, toho přeskoč.',
    items: made.map(([a, c]) => { const o = c.objects.find((x) => x.id === a.objectId) || c.objects[0]; return { name: displayName(c), phone: c.phones?.[0], body: fill('potvrzeni', { den: dayPhrase(parseIso(a.date)), cas: blockPhrase(a.block, a.time), adresa: `${o.address.street}, ${o.address.city}` }, c), onSent: () => put('appointments', { ...a, confirmedAt: new Date().toISOString() }) }; }),
  });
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

export async function offerConfirmation(a, c) {
  const o = c.objects.find((x) => x.id === a.objectId) || c.objects[0];
  await smsQueue({
    title: 'Potvrzení termínu', note: 'Pošli zákazníkovi potvrzení, nebo zavři, pokud jste se domluvili jinak.',
    items: [{ name: displayName(c), phone: c.phones?.[0], body: fill('potvrzeni', { den: dayPhrase(parseIso(a.date)), cas: blockPhrase(a.block, a.time), adresa: `${o.address.street}, ${o.address.city}` }, c), onSent: () => put('appointments', { ...a, confirmedAt: new Date().toISOString() }) }],
  });
}

// ---------- Cenové nabídky ----------
function tabOffers(box, offers, customers, back) {
  const F = [['aktivni', 'Rozpracované a odeslané'], ['accepted', 'Přijaté'], ['rejected', 'Odmítnuté'], ['vse', 'Vše']];
  if (!F.some(([k]) => k === state.ofilter)) state.ofilter = 'aktivni';
  const list = offers.filter((o) => state.ofilter === 'vse' || (state.ofilter === 'aktivni' ? ['draft', 'sent'].includes(o.status) : o.status === state.ofilter))
    .sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt));
  const sum = (st) => offers.filter((o) => o.status === st).reduce((s2, o) => s2 + offerTotals(o).total, 0);
  box.innerHTML = String(html`
    <div class="card-title" style="margin:0 2px 10px"><span style="display:flex;gap:10px;align-items:center"><button class="btn small" data-back>‹ Práce a nabídky</button><h3>Všechny cenové nabídky</h3></span></div>
    <div class="chips">${F.map(([k, l]) => html`<button class="chip ${state.ofilter === k ? 'on' : ''}" data-of="${k}">${l}</button>`)}
      <span class="grow"></span><span class="sub">odesláno za ${fmtMoney(sum('sent'))} · přijato za ${fmtMoney(sum('accepted'))}</span></div>
    ${list.length ? html`<div class="list" style="margin-top:10px">${list.map((o) => { const c = customers.get(o.customerId) || {}; const [l, t] = OFFER_STATE[o.status] || ['?', '']; return html`<a class="row" href="#nabidka-${o.id}">
      <span class="main"><span class="title">${o.no || 'koncept'} · ${displayName(c)}</span><span class="meta">${o.subject || 'bez předmětu'} · ${fmtDateShort(parseIso(o.date))}${o.status === 'sent' && o.validUntil ? ` · platí do ${fmtDateShort(parseIso(o.validUntil))}` : ''}</span></span>
      <span class="tag ${t}">${l}</span><b>${fmtMoney(offerTotals(o).total)}</b><span class="chev">›</span></a>`; })}</div>`
    : html`<div class="card empty" style="margin-top:10px">Žádné nabídky v tomhle filtru. Novou uděláš přes Přidat → Cenovou nabídku, u zakázky nebo v kartě zákazníka.</div>`}`);
  box.querySelectorAll('[data-of]').forEach((b) => b.addEventListener('click', () => { state.ofilter = b.dataset.of; tabOffers(box, offers, customers, back); }));
  box.querySelector('[data-back]').addEventListener('click', back);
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
async function fromMessage(done, go, { voice = false } = {}) {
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
      if (voice) setTimeout(() => mic.click(), 50);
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
      if (!ex) { state.tab = data.kind === 'kontrola' ? 'kontroly' : 'prace'; if (data.kind === 'kontrola') state.ktab = 'domluvit'; }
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
