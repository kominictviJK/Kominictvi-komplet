// Evidence tržeb v aplikaci: kdy se tržba eviduje, fronta odesílání, opakování bez signálu,
// storno a opravy. Tržba = peníze přijaté na místě (hotově, QR, kartou). Faktury se neevidují.
// Každá změna částky u dokladu (storno, smazání, úprava) se pošle jako rozdíl – záporná nebo kladná tržba.
import { all, get, put, uid } from './db.js';
import { settings } from './settings.js';
import { paymentTotal } from './payment.js';
import { fmtAmount, fmtDate, cleanId, validate, signedEnvelope, post, importKey, readP12, URLS, ERRORS, WARNINGS } from './eet.js';

export const ONSITE = ['namiste', 'karta', 'hotove', 'qr']; // kontaktní platby → evidovat
const CERT_KEY = 'eetCert';
const PLAYGROUND = { file: 'vendor/eet-playground.p12', password: 'aaaa1111' }; // veřejný testovací certifikát Finanční správy
export const DEADLINE_H = 48; // zákon: bez spojení odeslat nejpozději do 48 hodin

export const eetSettings = () => ({ zapnuto: true, prostredi: 'playground', overeni: false, idJednotky: '', idPokl: 'iPad', timeoutMs: 6000, ...(settings().eet || {}) });

// ---------- certifikát ----------
let forgePromise = null;
function loadForge() {
  if (globalThis.forge) return Promise.resolve(globalThis.forge);
  forgePromise ||= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'vendor/forge.min.js';
    s.onload = () => res(globalThis.forge);
    s.onerror = () => rej(new Error('Nepodařilo se načíst knihovnu pro certifikát'));
    document.head.append(s);
  });
  return forgePromise;
}
export async function importCertificate(file, password) {
  const forge = await loadForge();
  const info = readP12(forge, await file.arrayBuffer(), password);
  await importKey(info.pkcs8); // ověří, že klíč jde použít k podpisu
  const rec = { key: CERT_KEY, value: { ...info, fileName: file.name, importedAt: new Date().toISOString() } };
  await put('settings', rec);
  keyCache.clear();
  return rec.value;
}
export async function ownCertificate() { return (await get('settings', CERT_KEY))?.value || null; }
export async function removeCertificate() { await put('settings', { key: CERT_KEY, value: null }); keyCache.clear(); }

let pgCert = null;
async function playgroundCertificate() {
  if (pgCert) return pgCert;
  const forge = await loadForge();
  const buf = await (await fetch(PLAYGROUND.file)).arrayBuffer();
  pgCert = { ...readP12(forge, buf, PLAYGROUND.password), fileName: 'testovací certifikát Finanční správy' };
  return pgCert;
}
// Certifikát pro dané prostředí: ostrý jen vlastní (ne testovací), na zkušebním serveru vlastní testovací, jinak veřejný testovací
export async function certificateFor(env) {
  const own = await ownCertificate();
  if (env === 'produkce') return own && !own.playground ? own : null;
  return own && own.playground ? own : playgroundCertificate();
}
const keyCache = new Map();
async function signingKey(cert) {
  if (!keyCache.has(cert.cert)) keyCache.set(cert.cert, await importKey(cert.pkcs8));
  return keyCache.get(cert.cert);
}

// ---------- kdy evidovat ----------
const docAmount = (d) => (d.status === 'final' && !d.storno && !d.deleted && ONSITE.includes(d.payment?.method) ? paymentTotal(d.payment.items) : 0);
const counted = (r) => r.state !== 'zruseno' && !r.overeni; // ověřovací mód nic neeviduje
const round2 = (n) => Math.round(n * 100) / 100;

export async function recordsFor(docId) { return (await all('trzby')).filter((r) => r.docId === docId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)); }

// Srovná evidenci s dokladem: pošle tolik, kolik chybí (nová tržba, storno = záporná, oprava = rozdíl).
// Vrací nově založený záznam (nebo null, když není co evidovat).
export async function syncDocument(doc, { deleted = false, send = true } = {}) {
  const es = eetSettings();
  if (!es.zapnuto) return null;
  if (doc.trial && es.prostredi === 'produkce' && !es.overeni) return null; // zkoušky do ostrého provozu jen v ověřovacím módu (nic se neeviduje)
  const recs = await recordsFor(doc.id);
  const have = round2(recs.filter(counted).reduce((s, r) => s + r.amount, 0));
  const target = round2(deleted ? 0 : docAmount(doc));
  const diff = round2(target - have);
  if (!diff) return null;
  const n = recs.length + 1;
  const base = cleanId(doc.no || doc.id, 25);
  const rec = {
    id: uid('t_'), docId: doc.id, docNo: doc.no, customerName: doc.customerName || '',
    porad_cis: n === 1 ? base : cleanId(`${base}-${n}`, 25),
    amount: diff, celk_trzba: fmtAmount(diff), dat_trzby: fmtDate(new Date()),
    kind: !have ? 'trzba' : diff < 0 ? 'storno' : 'doplatek',
    env: es.prostredi, overeni: !!es.overeni, trial: !!doc.trial,
    state: 'pending', attempts: 0, createdAt: new Date().toISOString(),
  };
  await put('trzby', rec);
  if (send) await sendRecord(rec);
  return (await get('trzby', rec.id));
}

// ---------- odeslání ----------
let running = null;
export async function sendRecord(rec, { force = false } = {}) {
  const es = eetSettings();
  const cert = await certificateFor(rec.env);
  const now = new Date();
  const base = { ...rec, lastTry: now.toISOString() };
  if (!cert) {
    await put('trzby', { ...base, state: 'pending', lastError: rec.env === 'produkce' ? 'Chybí ostrý pokladní certifikát (Nastavení → EET)' : 'Chybí certifikát' });
    return get('trzby', rec.id);
  }
  // identita se zafixuje při prvním pokusu; po opravě nastavení (force) se vezme znovu
  const id = !force && rec.eic ? rec : { eic: cert.eic, idJednotky: String(es.idJednotky || '').trim(), idPokl: cleanId(es.idPokl || 'iPad', 20) || 'iPad' };
  const values = {
    uuid_zpravy: crypto.randomUUID(), dat_odesl: fmtDate(now), prvni_zaslani: !rec.attempts, overeni: rec.overeni ? true : undefined,
    eic_popl: id.eic, id_jednotky: rec.env === 'playground' && !id.idJednotky ? '1' : id.idJednotky, id_pokl: id.idPokl,
    porad_cis: rec.porad_cis, dat_trzby: rec.dat_trzby, celk_trzba: rec.celk_trzba,
  };
  const bad = validate(values);
  if (bad.length) {
    await put('trzby', { ...base, eic: id.eic, idJednotky: id.idJednotky, idPokl: id.idPokl, state: 'error', lastError: bad.join(' · ') });
    return get('trzby', rec.id);
  }
  const envelope = await signedEnvelope(values, await signingKey(cert), cert.cert);
  const r = await post(URLS[rec.env], envelope, es.timeoutMs);
  const upd = { ...base, eic: id.eic, idJednotky: values.id_jednotky, idPokl: id.idPokl, attempts: (rec.attempts || 0) + 1, lastUuid: values.uuid_zpravy };
  if (r.pok) Object.assign(upd, { state: 'ok', pok: r.pok, test: r.test, prijato: r.datPrij || now.toISOString(), lastError: null, kod: null });
  else if (r.kod === '0') Object.assign(upd, { state: 'overeno', test: r.test, prijato: now.toISOString(), lastError: null, kod: '0' });
  else if (r.temporary) Object.assign(upd, { state: 'pending', lastError: r.chyba || r.fault || ERRORS['-1'], kod: r.kod ?? null });
  else Object.assign(upd, { state: 'error', kod: r.kod ?? null, lastError: r.kod ? `${ERRORS[r.kod] || 'Chyba'} (kód ${r.kod})${r.chyba ? ` – ${r.chyba}` : ''}` : (r.fault || 'Neznámá chyba') });
  upd.varovani = (r.varovani || []).map((w) => `${WARNINGS[w.kod] || w.text} (varování ${w.kod})`);
  await put('trzby', upd);
  return get('trzby', rec.id);
}

// Odešle vše, co čeká (při spuštění, po návratu signálu, každou minutu)
export async function processQueue() {
  if (running) return running;
  running = (async () => {
    let sent = 0;
    for (const r of (await all('trzby')).filter((x) => x.state === 'pending').sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      const res = await sendRecord(r);
      if (res.state === 'pending' && res.lastError && /spojení|odezvy/.test(res.lastError)) break; // bez signálu – zkusit později
      if (res.state !== 'pending') sent++;
    }
    return sent;
  })().finally(() => { running = null; });
  return running;
}
export async function retryRecord(id) {
  const r = await get('trzby', id);
  if (!r) return null;
  return sendRecord({ ...r, state: 'pending' }, { force: true });
}

// Přehled pro Dnes a Nastavení
export async function queueStatus() {
  const recs = await all('trzby');
  const pending = recs.filter((r) => r.state === 'pending');
  const errors = recs.filter((r) => r.state === 'error');
  const oldest = pending.reduce((m, r) => Math.min(m, new Date(r.createdAt).getTime()), Infinity);
  const ageH = Number.isFinite(oldest) ? (Date.now() - oldest) / 3600000 : 0;
  return { pending: pending.length, errors: errors.length, ageH, overdue: ageH >= 24, recs };
}

export function startEetQueue() {
  const tick = () => { if (document.visibilityState === 'visible' && navigator.onLine !== false) processQueue().catch(() => {}); };
  window.addEventListener('online', tick);
  document.addEventListener('visibilitychange', tick);
  setInterval(tick, 60000);
  setTimeout(tick, 3000);
}

// Test spojení: tržba 0,00 Kč v ověřovacím módu – nic se neeviduje
export async function testConnection() {
  const es = eetSettings();
  const cert = await certificateFor(es.prostredi);
  if (!cert) return { ok: false, text: 'Chybí ostrý pokladní certifikát – nahraj ho níže.' };
  const now = new Date();
  const values = {
    uuid_zpravy: crypto.randomUUID(), dat_odesl: fmtDate(now), prvni_zaslani: true, overeni: true,
    eic_popl: cert.eic, id_jednotky: String(es.idJednotky || '').trim() || (es.prostredi === 'playground' ? '1' : ''), id_pokl: cleanId(es.idPokl || 'iPad', 20) || 'iPad',
    porad_cis: `TEST-${now.getTime().toString(36)}`.slice(0, 25), dat_trzby: fmtDate(now), celk_trzba: '0.00',
  };
  const bad = validate(values);
  if (bad.length) return { ok: false, text: bad.join(' · ') };
  const r = await post(URLS[es.prostredi], await signedEnvelope(values, await signingKey(cert), cert.cert), es.timeoutMs);
  const warn = (r.varovani || []).map((w) => `${WARNINGS[w.kod] || w.text} (varování ${w.kod})`);
  if (r.kod === '0') return { ok: true, text: `Spojení funguje – server zprávu přijal a podpis je v pořádku.${r.test ? ' (zkušební server)' : ''}`, warn };
  if (r.network) return { ok: false, text: `${r.chyba}. Zkontroluj internet a zkus to znovu.` };
  return { ok: false, text: r.kod ? `${ERRORS[r.kod] || 'Chyba'} (kód ${r.kod})${r.chyba ? ` – ${r.chyba}` : ''}` : (r.fault || 'Neznámá chyba'), warn };
}

export const STATE_LABEL = { ok: 'zaevidováno', overeno: 'ověřeno (neeviduje se)', pending: 'čeká na odeslání', error: 'chyba', zruseno: 'zrušeno' };
export async function docEetState(docId) {
  const recs = await recordsFor(docId);
  if (!recs.length) return null;
  const worst = recs.find((r) => r.state === 'error') || recs.find((r) => r.state === 'pending') || recs.at(-1);
  return { state: worst.state, recs, pok: recs.filter((r) => r.pok).at(-1)?.pok || null, test: recs.some((r) => r.test), error: worst.lastError };
}
