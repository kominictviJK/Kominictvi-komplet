// Návštěva: rozpracovaná zpráva (koncept) → dokončená zpráva / doklad s číslem
import { get, put, all, byIndex, uid } from './db.js';
import { settings } from './settings.js';
import { nextVisitNumber } from './numbering.js';
import { displayName } from './customers.js';
import { isoDate } from './ui.js';
import { label, DEFECTS, RECOMMENDATIONS, APPLIANCE_KINDS } from './catalog.js';
import { emptyProtocol, protocolMissing, effectiveProtocol, hasRevize, REVIZE_ITEM, EXTRA_DEFAULTS, PURPOSES } from './protocol.js';

export const KINDS = {
  zprava: 'Zpráva o kontrole a čištění',
  protokol: 'Výchozí revize – nový komín',
  doklad: 'Jen doklad (frézování, ostatní práce)',
};

function emptyFlue() { return { material: '', materialOther: '', diameter: '', length: '', elbows: { e90: 0, e45: 0, flex: 0, none: false }, separate: 'samostatný', opening: '', reduction: '' }; }
const flueFrom = (f) => ({ ...emptyFlue(), ...structuredClone(f), elbows: { ...emptyFlue().elbows, ...(f.elbows || {}) } });

function applianceFrom(a = {}) {
  // vlastní druhy spotřebiče se ukládají přímo (z „+ vlastní“)
  return {
    kind: a.kind || 'kotel', kindOther: a.kindOther || '', brand: a.brand || '', kw: a.kw || '',
    floor: /pp/i.test(a.floor || '') ? 'PP' : 'NP', placement: a.placement || [], placementOther: '',
    flue: a.flue ? flueFrom(a.flue) : emptyFlue(),
  };
}

export const DETAIL_DEFAULTS = {
  bodyMaterial: '', bodyMaterialOther: '', flues: 1, flueNo: 1, otherFlues: '', flueSize: '', milled: false,
  founded: '', outlet: '', buildHeight: '', pathType: 'individuální', layers: '', air: '', cleanFrom: [], access: [], ashDoor: '', descOverride: '',
  fuelTypes: [], termination: '', damper: [], pressure: '', moisture: '', operation: '',
};
export const DETAIL_KEYS = Object.keys(DETAIL_DEFAULTS);
const SITE_KEYS = ['objType', 'pp', 'np', 'roof', 'owner', 'place', 'part'];
export function siteFrom(obj, prev) {
  const guess = { RD: 'rodinný dům', BD: 'bytový dům' }[obj.type] || '';
  const site = { objType: obj.objType || guess, pp: obj.pp ?? '', np: obj.np ?? '', roof: obj.roof || '', owner: obj.owner || '', place: obj.place || '', part: obj.part || '', hidden: true, notes: [], noteText: '' };
  if (prev) for (const k of SITE_KEYS) if (!site[k] && prev[k]) site[k] = prev[k];
  return site;
}

// Komín ve zprávě – předvyplněný z karty zákazníka (a z minulé zprávy, pokud existuje)
export function chimneyFrom(k, prev) {
  const base = {
    id: k.id, label: k.label, fuel: k.fuel || 'tuha', ut: true, condensing: !!k.condensing,
    appliances: (k.appliances?.length ? k.appliances : [{}]).map(applianceFrom),
    body: k.body || [], liner: k.liner || { material: '', materialOther: '', diameter: '' },
    revisionNo: k.revisionNo || '', revisionMissing: !k.revisionNo, height: k.height || '',
    fixed: { noDefects: true, camera: false, text: '' },
    defects: [], defectOther: '', deadline: { mode: '', date: '' },
    recs: [], recOther: '', conclusion: '',
  };
  // podrobný popis komínu (vzor dle přílohy č. 3) – z karty, příště se jen převezme
  for (const key of DETAIL_KEYS) base[key] = structuredClone(k[key] ?? DETAIL_DEFAULTS[key]);
  if (prev) {
    // převzít technický popis z minulé zprávy, výsledek kontroly je nový
    Object.assign(base, structuredClone({ fuel: prev.fuel, ut: prev.ut, condensing: prev.condensing, appliances: prev.appliances.map((a) => ({ ...a, flue: flueFrom(a.flue || {}) })), body: prev.body, liner: prev.liner, revisionNo: prev.revisionNo, revisionMissing: prev.revisionMissing, height: prev.height }));
    for (const key of DETAIL_KEYS) if (prev[key] !== undefined && k[key] === undefined) base[key] = structuredClone(prev[key]);
  }
  return base;
}

export async function lastFinalDocument(customerId, objectId) {
  const docs = (await byIndex('documents', 'customerId', customerId)).filter((d) => d.status === 'final' && d.kind === 'zprava' && (!objectId || d.objectId === objectId));
  return docs.sort((a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt))[0] || null;
}

export async function createDraft({ customerId, objectId, appointmentId = null, kind = 'zprava', sameAsLast = false, revize = false }) {
  const s = settings();
  const c = await get('customers', customerId);
  const obj = c.objects.find((o) => o.id === objectId) || c.objects[0];
  const last = await lastFinalDocument(c.id, obj.id);
  const prevBy = new Map((last?.chimneys || []).map((k) => [k.id, k]));
  const chimneys = kind === 'zprava' ? obj.chimneys.map((k) => chimneyFrom(k, prevBy.get(k.id))) : [];
  if (sameAsLast && last) {
    // „Beze změn jako loni“ – převezme i loňský výsledek; zkontroluje se jen závěr a cena
    chimneys.forEach((k, i) => {
      const p = prevBy.get(k.id);
      if (p) Object.assign(chimneys[i], structuredClone({ ...p, deadline: { mode: '', date: '' } }));
    });
  }
  const price = s.cenik.kontrola[1] || s.cenik.kontrola[0] || 500;
  const draft = {
    id: uid('d_'), status: 'draft', kind, customerId: c.id, objectId: obj.id, appointmentId,
    date: isoDate(), createdAt: new Date().toISOString(), trial: !!s.rezim.zkusebni,
    sameAsLast: !!(sameAsLast && last), basedOn: last?.id || null,
    chimneys, site: siteFrom(obj, last?.site), note: '', purpose: kind === 'doklad' ? 'frézování komínového průduchu' : '',
    payment: {
      items: kind === 'doklad'
        ? [{ id: uid('i_'), label: 'Frézování komínového průduchu', qty: 1, unit: 'm', price: s.cenik.frezovaniZaMetr }]
        : kind === 'protokol'
          ? [{ id: uid('i_'), label: REVIZE_ITEM, qty: 1, unit: 'ks', price: s.cenik.revize }]
          : [{ id: uid('i_'), label: 'Kontrola a čištění spalinové cesty', qty: Math.max(1, chimneys.length), unit: 'ks', price }],
      method: c.type && c.type !== 'osoba' ? 'faktura' : 'namiste', paid: false,
    },
    signature: null,
  };
  if (kind === 'protokol') {
    draft.protocolChimneyId = obj.chimneys[0]?.id || null;
    draft.protocol = emptyProtocol(obj.chimneys[0]);
  }
  if (kind === 'zprava' && revize) setRevize(draft, true);
  await put('documents', draft);
  return draft;
}

// Zpráva + výchozí revize: k zprávě se připne protokol pro technika a na doklad položka za přípravu podkladů
export function setRevize(d, on) {
  const s = settings();
  d.revize = !!on;
  d.payment.items = d.payment.items.filter((i) => i.label !== REVIZE_ITEM);
  if (on) {
    d.protocol = { ...structuredClone(EXTRA_DEFAULTS), ...(d.protocol || {}) };
    d.protocolChimneyId ||= d.chimneys[0]?.id || null;
    d.payment.items.push({ id: uid('i_'), label: REVIZE_ITEM, qty: 1, unit: 'ks', price: s.cenik.revize });
  }
  return d;
}

export const saveDraft = (d) => put('documents', { ...d, updatedAt: new Date().toISOString() });

// Číslo se přidělí nejpozději při dokončení; dřív jen když je potřeba VS pro QR platbu
export async function reserveNumber(d) {
  if (d.no) return d;
  const num = await nextVisitNumber(new Date(), !!d.trial);
  d.no = num.no; d.vs = num.vs;
  await saveDraft(d);
  return d;
}

export async function openDraftForAppointment(appointmentId) {
  const docs = await all('documents');
  return docs.find((d) => d.appointmentId === appointmentId && d.status === 'draft') || null;
}

// Navržený závěr podle nedostatků
export function suggestConclusion(k) {
  const hasDefects = k.defects.length || k.defectOther.trim();
  return hasDefects ? 'poodstraneni' : 'vyhovuje';
}

// Kontrola před podpisem – co chybí
export function missing(d, customer) {
  const out = hasRevize(d) ? protocolMissing(effectiveProtocol(d)) : [];
  d.chimneys.forEach((k, i) => {
    const n = d.chimneys.length > 1 ? `${i + 1}) ` : '';
    if (!k.fuel) out.push(`${n}palivo`);
    k.appliances.forEach((a, ai) => { if (!a.kind || (a.kind === 'jiný' && !a.kindOther.trim())) out.push(`${n}druh spotřebiče ${ai + 1}`); });
    if (!k.body.length) out.push(`${n}komínové těleso`);
    if (!k.height) out.push(`${n}účinná výška`);
    if ((k.defects.length || k.defectOther.trim()) && !k.deadline.mode) out.push(`${n}termín odstranění nedostatků`);
    if (!k.conclusion) out.push(`${n}závěr`);
  });
  if (!d.payment.method) out.push('způsob platby');
  if (!d.payment.items.length || d.payment.items.some((i) => !(Number(i.price) >= 0) || !i.label.trim())) out.push('položky platby');
  if (customer.delivery === 'email' && !customer.email) out.push('e-mail zákazníka (zprávy se mají posílat e-mailem)');
  return out;
}

// Upozornění na věci, které k sobě nesedí (neblokuje, jen se zeptá)
export const REVISION_NOTE = 'Zpráva o revizi spalinové cesty nebyla předložena – doporučeno ji doložit.';
export function warnings(d) {
  const out = [];
  const nn = (v) => Number(String(v ?? '').replace(',', '.')) || 0;
  d.chimneys?.forEach((k, i) => {
    const pre = d.chimneys.length > 1 ? `${i + 1}. komín: ` : '';
    const lin = k.liner?.material || '';
    if (k.condensing && (!lin || lin === 'není') && (k.body || []).includes('zděné')) out.push({ text: `${pre}kondenzační kotel a zděný komín bez vložky – opravdu?` });
    if (k.fuel === 'tuha' && /plast|hliník/.test(lin)) out.push({ text: `${pre}vložka „${lin}“ u tuhých paliv – opravdu?` });
    if (k.fuel === 'tuha' && k.appliances.some((a) => a.flue?.material === 'plast')) out.push({ text: `${pre}plastový kouřovod u tuhých paliv – opravdu?` });
    if (nn(k.height) && nn(k.buildHeight) && nn(k.height) > nn(k.buildHeight)) out.push({ text: `${pre}účinná výška je větší než stavební` });
    if (k.condensing && k.moisture === 'suchý provoz') out.push({ text: `${pre}kondenzační kotel se suchým provozem komínu – opravdu?` });
    if ((k.revisionMissing || !k.revisionNo) && !(d.site?.notes || []).includes(REVISION_NOTE)) out.push({ text: `${pre}chybí číslo zprávy o revizi`, action: 'revnote', label: 'Přidat poznámku „doložit revizi“' });
  });
  const seen = new Set();
  return out.filter((w) => (w.action ? (seen.has(w.action) ? false : seen.add(w.action)) : true));
}

export function defectsText(k) {
  return [...k.defects.map((x) => label(DEFECTS, x)), k.defectOther.trim()].filter(Boolean);
}
export function recsText(k) {
  return [...k.recs.map((x) => label(RECOMMENDATIONS, x)), k.recOther.trim()].filter(Boolean);
}

// Dokončení: přidělí číslo, uloží, propíše údaje do karty zákazníka, označí návštěvu jako hotovou
export async function finalize(draft, pdfBuilder) {
  const s = settings();
  const date = new Date();
  const num = draft.no ? { no: draft.no, vs: draft.vs } : await nextVisitNumber(date, !!draft.trial);
  // úprava už vydané zprávy: stejné číslo i datum provedení, záloha původní verze se zahodí
  const doc = { ...draft, status: 'final', no: num.no, vs: num.vs, date: draft.editing ? draft.date : isoDate(date), finalizedAt: date.toISOString() };
  if (draft.editing) { doc.editedAt = date.toISOString(); delete doc.editing; delete doc.editOrig; }
  doc.payment.paid = ['hotove', 'qr', 'namiste', 'karta'].includes(doc.payment.method) ? (['hotove', 'karta'].includes(doc.payment.method) || doc.payment.paid) : false;
  const customer = await get('customers', doc.customerId);
  doc.customerName = displayName(customer);
  doc.title = doc.kind === 'doklad' ? doc.purpose : doc.kind === 'protokol' ? 'výchozí revize – protokol' : `${doc.chimneys.length} ${doc.chimneys.length === 1 ? 'komín' : doc.chimneys.length < 5 ? 'komíny' : 'komínů'}${doc.revize ? ' + výchozí revize' : ''}`;
  doc.pdf = await pdfBuilder(doc, customer, s);
  delete doc.thumb; // náhled v kartě se vytvoří znovu
  // protokol pro revizního technika (s fotodokumentací) – samostatné PDF
  if (hasRevize(doc)) { const { buildProtocolPdf } = await import('./pdf.js'); doc.protocolPdf = await buildProtocolPdf(doc, customer, s); } else delete doc.protocolPdf;
  await put('documents', doc);

  // protokol: údaje z protokolu se uloží do karty (nový nebo vyvložkovaný komín)
  if (doc.kind === 'protokol') {
    const obj = customer.objects.find((o) => o.id === doc.objectId);
    const ck = obj.chimneys.find((x) => x.id === doc.protocolChimneyId) || obj.chimneys[0];
    const p = doc.protocol;
    if (ck) {
      const cm = (v) => (v ? String(Math.round(Number(String(v).replace(',', '.')) * 10)) : '');
      ck.height = p.effHeight || ck.height;
      if (p.buildHeight) ck.buildHeight = p.buildHeight;
      ck.liner = { material: { 'šamotová': 'keramika', 'nerezová/flexi': 'flexibilní nerez', 'nerezová/pevná': 'nerez', 'nerezová': 'nerez', 'plastová': 'plast', 'cihlová': 'cihlová', 'komín jednovrstvý': 'není' }[p.liner] || ck.liner?.material || '', materialOther: '', diameter: cm(p.linerDiameterCm) || ck.liner?.diameter || '' };
      const a = ck.appliances?.[0] || (ck.appliances = [{}])[0];
      a.brand = p.brand || a.brand; a.kw = p.kw || a.kw;
      a.flue = { material: { 'ocelový': 'ocel', 'nerezový': 'nerez', 'plastový': 'plast' }[p.flue.material] || (p.flue.material === 'jiný' ? 'jiný' : ''), materialOther: p.flue.materialOther || '', diameter: cm(p.flue.diameterCm), length: p.flue.length, elbows: p.flue.elbows };
      if (p.airSupply) ck.air = p.airSupply;
      ck.revisionPrepared = doc.date;
    }
  }
  // karta zákazníka: poslední kontrola a technické údaje
  if (doc.kind === 'zprava') {
    const obj = customer.objects.find((o) => o.id === doc.objectId);
    for (const k of doc.chimneys) {
      let ck = obj.chimneys.find((x) => x.id === k.id);
      if (!ck) { ck = { id: k.id, label: k.label }; obj.chimneys.push(ck); }
      delete ck.intervalMonths; // platnost z importu platí jen do první kontroly v aplikaci
      Object.assign(ck, {
        fuel: k.fuel, condensing: k.condensing, lastCheck: doc.date, body: k.body, liner: k.liner,
        revisionNo: k.revisionMissing ? '' : k.revisionNo, height: k.height,
        appliances: k.appliances.map((a) => ({ kind: a.kind === 'jiný' ? a.kindOther : a.kind, brand: a.brand, kw: a.kw, floor: a.floor, placement: a.placement, flue: a.flue })),
        ...Object.fromEntries(DETAIL_KEYS.filter((key) => key !== 'descOverride').map((key) => [key, structuredClone(k[key])])),
      });
    }
    if (doc.site) for (const key of SITE_KEYS) obj[key] = doc.site[key];
  }
  // výchozí revize: u komínu „čeká na revizní zprávu“, dokud ji technik nepošle (v kartě se označí jako hotová)
  if (hasRevize(doc)) {
    const obj = customer.objects.find((o) => o.id === doc.objectId);
    const ck = obj?.chimneys.find((x) => x.id === doc.protocolChimneyId) || obj?.chimneys[0];
    if (ck) { ck.revisionPending = { date: doc.date, docId: doc.id, no: doc.no, purpose: label(PURPOSES, effectiveProtocol(doc).purpose) }; ck.revisionPrepared = doc.date; }
  }
  customer.isNew = false;
  await put('customers', customer);

  if (doc.appointmentId) {
    const ap = await get('appointments', doc.appointmentId);
    if (ap) await put('appointments', { ...ap, status: 'done', documentId: doc.id });
  }
  // doklad podle nabídky / zakázky: nabídka a zakázka jsou hotové (podruhé se doklad z nich nenabídne)
  if (doc.fromOfferId) { const o = await get('offers', doc.fromOfferId); if (o) await put('offers', { ...o, doneDocId: doc.id, doneAt: new Date().toISOString() }); }
  if (doc.fromInquiryId) { const q = await get('inquiries', doc.fromInquiryId); if (q) await put('inquiries', { ...q, stage: 'done', documentId: doc.id }); }
  // EET 2.0: platba na místě se zaeviduje hned (bez signálu jde do fronty); u úpravy se pošle jen rozdíl částky
  try { const { syncDocument } = await import('./trzby.js'); await syncDocument(doc); } catch (e) { console.warn('EET', e); }
  return doc;
}

// Měření délky návštěvy: od otevření formuláře po dokončení zprávy; průměr podle druhu topení
export function visitDurations(docs) {
  const groups = { tuha: [], plyn: [], kondenzacni: [], ostatni: [] };
  for (const d of docs) {
    if (d.status !== 'final' || d.storno || !d.createdAt || !d.finalizedAt) continue;
    const min = (new Date(d.finalizedAt) - new Date(d.createdAt)) / 60000;
    if (min < 5 || min > 180) continue;
    const k = d.chimneys?.[0];
    const g = d.kind !== 'zprava' ? 'ostatni' : k?.fuel === 'plyn' ? (k.condensing ? 'kondenzacni' : 'plyn') : k?.fuel === 'tuha' ? 'tuha' : 'ostatni';
    groups[g].push(min);
  }
  const LBL = { tuha: 'tuhá paliva', plyn: 'plyn', kondenzacni: 'kondenzační', ostatni: 'ostatní' };
  return Object.entries(groups).filter(([, v]) => v.length).map(([g, v]) => ({ group: g, label: LBL[g], count: v.length, avg: Math.round(v.reduce((a, b) => a + b, 0) / v.length) }));
}
