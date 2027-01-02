// Import zákazníků a poptávek ze souboru (převod z Poptávek na Macu a z tržeb).
// Import se PŘIDÁ k tomu, co v aplikaci je – nic nemaže. Každý import má svou značku (set),
// takže ho jde celý smazat a nahrát opravenou verzi. Ve zkušebním režimu je vše zkušební
// a při přepnutí na ostrý provoz s volbou „ponechat vlastní zákazníky“ zůstane.
import { all, get, put, putMany, del } from './db.js';
import { settings } from './settings.js';
import { periodRange } from './zakazky.js';

export const IMPORT_FORMAT = 'kominictvi-import';

export async function readImportFile(file) {
  const text = await file.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('Soubor nejde přečíst – není to soubor importu'); }
  if (data.format !== IMPORT_FORMAT) throw new Error('Tohle není soubor importu pro aplikaci');
  if (!data.set || !Array.isArray(data.customers)) throw new Error('Soubor importu je neúplný');
  return data;
}

// Doplnění k existujícím zákazníkům (kopie zpráv, fotky) – zákazníky nezakládá, jen k nim přidá soubory
export const isAttach = (data) => data.kind === 'doplneni' && Array.isArray(data.attach);
export async function attachSummary(data) {
  const have = new Set((await all('customers')).map((c) => c.id));
  const hit = data.attach.filter((a) => have.has(a.customerId));
  const files = hit.flatMap((a) => a.files);
  return { customers: hit.length, missing: data.attach.length - hit.length, photos: files.filter((f) => f.type === 'photo').length, pdfs: files.filter((f) => f.type === 'pdf').length };
}
const b64ToBlob = (b64, type) => { const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Blob([u], { type }); };
export async function applyAttach(data) {
  let customers = 0, files = 0;
  for (const a of data.attach) {
    const c = await get('customers', a.customerId);
    if (!c) continue; // zákazník v aplikaci není (smazaný nebo nenaimportovaný) – přeskočí se
    const add = a.files.map((f) => {
      const { pdf64, ...rest } = f;
      return { ...rest, importSet: data.set, ...(pdf64 ? { blob: b64ToBlob(pdf64, 'application/pdf') } : {}) };
    });
    c.files = [...(c.files || []).filter((f) => f.importSet !== data.set), ...add];
    await put('customers', { ...c, updatedAt: new Date().toISOString() });
    customers++; files += add.length;
  }
  const list = (await listImports()).filter((x) => x.set !== data.set);
  list.push({ set: data.set, label: data.label || data.set, at: new Date().toISOString(), customers, inquiries: 0, files, kind: 'doplneni', trial: !!settings().rezim.zkusebni });
  await put('settings', { key: 'imports', value: list });
  return { customers, files };
}

export function importSummary(data) {
  const inq = data.inquiries || [];
  const tags = (t) => data.customers.filter((c) => (c.tags || []).includes(t)).length;
  return {
    customers: data.customers.length,
    withCheck: data.customers.filter((c) => (c.objects || []).some((o) => (o.chimneys || []).some((k) => k.lastCheck))).length,
    jobs: inq.filter((q) => q.kind !== 'kontrola').length,
    checks: inq.filter((q) => q.kind === 'kontrola').length,
    revize: tags('výchozí revize'),
    obce: data.customers.filter((c) => c.type === 'obec').length,
    verify: tags('k ověření'),
    photos: data.customers.reduce((s, c) => s + (c.lastPhotos || []).length, 0) + inq.reduce((s, q) => s + (q.photos || []).length, 0),
  };
}

// Kolik záznamů už v aplikaci je z dřívějšího importu se stejnou značkou
export async function existingImport(set) {
  const [cs, qs] = await Promise.all([all('customers'), all('inquiries')]);
  return { customers: cs.filter((c) => c.importSet === set).length, inquiries: qs.filter((q) => q.importSet === set).length };
}

export async function listImports() { return (await get('settings', 'imports'))?.value || []; }

// Smaže všechno z jednoho importu (zákazníky, jejich poptávky a termíny, které vznikly z importu)
export async function removeImport(set) {
  const ids = new Set();
  // doplněné soubory (kopie zpráv) se jen odeberou z karet, zákazníci zůstanou
  for (const c of await all('customers')) {
    if (c.importSet !== set && (c.files || []).some((f) => f.importSet === set)) await put('customers', { ...c, files: c.files.filter((f) => f.importSet !== set) });
  }
  for (const c of await all('customers')) if (c.importSet === set) { ids.add(c.id); await del('customers', c.id); }
  for (const q of await all('inquiries')) if (q.importSet === set || ids.has(q.customerId)) await del('inquiries', q.id);
  for (const a of await all('appointments')) if (a.importSet === set) await del('appointments', a.id);
  const list = (await listImports()).filter((x) => x.set !== set);
  await put('settings', { key: 'imports', value: list });
  return ids.size;
}

// Ukázkoví (vymyšlení) zákazníci a všechno jejich – aby se import nepletl s ukázkou
export async function removeDemoCustomers() {
  const ids = new Set();
  for (const c of await all('customers')) if (c.demo === true) { ids.add(c.id); await del('customers', c.id); }
  for (const store of ['appointments', 'documents', 'invoices', 'offers', 'inquiries', 'trzby']) {
    for (const x of await all(store)) if (ids.has(x.customerId)) await del(store, x.id);
  }
  // ukázkové události a výjezd ze základních zkušebních dat
  const SEED = ['Zavolat na obec Hnojice kvůli dni v obci', 'Servis auta', 'Objednat nerezové vložky', 'Zavolat starostovi do Štěpánova kvůli dni v obci', 'Vyzvednout dvířka ve stavebninách', 'Poslat nabídku na vložkování (Kolář)', 'STK auta', 'Seminář CIKO komíny'];
  const cities = new Set((await all('customers')).flatMap((c) => (c.objects || []).map((o) => o.address?.city)).filter(Boolean));
  for (const e of await all('events')) {
    if (!e.trial) continue;
    const orphanTrip = e.kind === 'vyjezd' && (e.villages || []).length && !(e.villages || []).some((v) => cities.has(v));
    if (e.demo || SEED.includes(e.title) || orphanTrip) await del('events', e.id);
  }
  return ids.size;
}

// Vyprázdnit aplikaci od zákazníků (jen ve zkušebním režimu): smaže všechny zákazníky a to, co k nim patří –
// návštěvy a termíny, zprávy a doklady (i rozpracované), faktury, nabídky, poptávky, zkušební tržby EET, výjezdy.
// Zkušební náklady a události kalendáře taky. Nastavení, certifikát, razítko a poznámky pro úpravy zůstanou. Zkušební číselné řady začnou od 1.
export async function removeAllCustomers() {
  if (!settings().rezim.zkusebni) throw new Error('Jen ve zkušebním režimu');
  let n = 0;
  for (const c of await all('customers')) { await del('customers', c.id); n++; }
  for (const store of ['appointments', 'documents', 'invoices', 'offers', 'inquiries', 'trzby']) {
    for (const x of await all(store)) if (x.trial !== false) await del(store, x.id);
  }
  // zkušební náklady a události kalendáře (ukázkové i zkoušky) – při přepnutí na ostrý provoz by zmizely stejně
  for (const store of ['events', 'expenses']) for (const x of await all(store)) if (x.trial !== false) await del(store, x.id);
  for (const c of await all('counters')) if (c.key.startsWith('trial:')) await del('counters', c.key);
  for (const t of await all('trash')) await del('trash', t.id);
  await put('settings', { key: 'noDemoSeed', value: true });
  return n;
}

export async function applyImport(data, { replace = true, removeDemo = false, removeAll = false } = {}) {
  const trial = !!settings().rezim.zkusebni;
  if (replace) await removeImport(data.set);
  if (removeAll && trial) await removeAllCustomers();
  else if (removeDemo) await removeDemoCustomers();
  await put('settings', { key: 'noDemoSeed', value: true });
  const now = new Date().toISOString();
  const customers = data.customers.map((c) => ({
    isNew: false, archived: false, delivery: 'whatsapp', tags: [], phones: [''], email: '', ico: '', note: '', source: 'import',
    ...c, importSet: data.set, trial, demo: false, createdAt: c.createdAt || now, updatedAt: now,
  }));
  const inquiries = (data.inquiries || []).map((q) => {
    const r = q.period && q.period.type !== 'date' ? periodRange(q.period) : null;
    return {
      stage: 'open', prefer: '', desiredDate: '', tripId: null, photos: [], note: '',
      ...q, importSet: data.set, trial, createdAt: q.createdAt || now,
      periodFrom: q.periodFrom || r?.from || '', periodTo: q.periodTo || r?.to || '', periodLabel: q.periodLabel || r?.label || '',
    };
  });
  await putMany('customers', customers);
  await putMany('inquiries', inquiries);
  const list = (await listImports()).filter((x) => x.set !== data.set);
  list.push({ set: data.set, label: data.label || data.set, at: now, customers: customers.length, inquiries: inquiries.length, trial });
  await put('settings', { key: 'imports', value: list });
  return { customers: customers.length, inquiries: inquiries.length };
}
