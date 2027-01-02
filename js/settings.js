// Nastavení aplikace – výchozí hodnoty podle knihy aplikace
import { get, put } from './db.js';
import { applyCatalog } from './catalog.js';

export const DEFAULTS = {
  firma: {
    jmeno: 'Jan Klimesch – Kominictví',
    znacka: 'Kominictví JK – Jan Klimesch',
    slogan: 'Kominické práce a služby se zárukou poctivé práce za férovou cenu',
    opravneni: 'živnostenské oprávnění v oboru kominictví dle zák. č. 455/1991 Sb.',
    adresa: 'Nádražní 1963/10e, 785 01 Šternberk',
    ico: '199 17 881',
    dph: 'nejsem plátce DPH',
    telefon: '702 048 741',
    email: 'KominictviJK@gmail.com',
    web: 'www.kominictvijk.cz',
    ucet: '',
  },
  cenik: {
    kontrola: [450, 500, 600],
    revize: 1000,          // moje část za výchozí revizi (příprava podkladů)
    revizeDoplatek: 2500,  // fakturuje revizní technik sám
    frezovaniZaMetr: 500,
    kamera: 0,
    dopravaZaKm: 7,
    prirazkaMaterial: 10,
    splatnostDni: 14,
  },
  lhuty: {
    tuhaMesice: 12,
    plynMesice: 12,
    kondenzacniMesice: 24,
    oslovitMesicePredem: 3,
    pripominkaTydenPredem: true,
    pripominkaVecerHodina: 18,
    domov: 'Komenského 31, 785 01 Šternberk',
  },
  finance: {
    pausalPasmo: 1,
    upominkaDny: [0, 14],
  },
  dokumenty: { dokladZvlast: true },
  // výchozí revize: kontakt na revizního technika (vyplní se v Nastavení) a text nad podpisy v protokolu ('' = výchozí)
  revize: { technik: '', email: '', telefon: '', text: '' },
  rezim: {
    zkusebni: true,        // zkušební režim do přepnutí na ostrý provoz
    ostryOd: null,
  },
  bezpecnost: {
    zamekMinuty: 15,
  },
  // EET 2.0: prostredi 'playground' (zkušební server) nebo 'produkce'; overeni = jen ověřit, neevidovat
  eet: { zapnuto: true, prostredi: 'playground', overeni: false, idJednotky: '', idPokl: 'iPad', timeoutMs: 6000 },
};

let cache = null;

export async function loadSettings() {
  const rec = await get('settings', 'app');
  cache = deepMerge(structuredClone(DEFAULTS), rec?.value || {});
  // jednorázové doplnění: web kominictvijk.cz běží od 27. 12. 2026 (prázdné pole z dřívějška se vyplní, ruční změna zůstane)
  const done = cache.migrace || [];
  if (!done.includes('web-2026-12')) {
    if (!cache.firma.web) cache.firma.web = DEFAULTS.firma.web;
    cache.migrace = [...done, 'web-2026-12'];
    await put('settings', { key: 'app', value: cache, updatedAt: new Date().toISOString() });
  }
  // jednorázově: web se píše s www
  if (!(cache.migrace || []).includes('web-www')) {
    if (!cache.firma.web || cache.firma.web === 'kominictvijk.cz') cache.firma.web = DEFAULTS.firma.web;
    cache.migrace = [...(cache.migrace || []), 'web-www'];
    await put('settings', { key: 'app', value: cache, updatedAt: new Date().toISOString() });
  }
  // jednorázově: značka sjednocená s webem (Kominictví JK – Jan Klimesch); vlastní upravené texty se přepíšou taky
  if (!(cache.migrace || []).includes('znacka-jk')) {
    const OLD = 'Kominictví Klimesch';
    if (cache.firma.znacka === OLD) cache.firma.znacka = DEFAULTS.firma.znacka;
    const fix = (o) => { for (const [k, v] of Object.entries(o || {})) { if (typeof v === 'string' && v.includes(OLD)) o[k] = v.split(OLD).join(cache.firma.znacka); else if (v && typeof v === 'object') fix(v); } };
    fix(cache.texty);
    cache.migrace = [...(cache.migrace || []), 'znacka-jk'];
    await put('settings', { key: 'app', value: cache, updatedAt: new Date().toISOString() });
  }
  // jednorázově: od 2. 1. 2027 je za revizi moje část 1 000 Kč, technik si 2 500 Kč fakturuje sám
  if (!(cache.migrace || []).includes('revize-2027')) {
    if (Number(cache.cenik.revize) === 1500) cache.cenik.revize = 1000;
    cache.migrace = [...(cache.migrace || []), 'revize-2027'];
    await put('settings', { key: 'app', value: cache, updatedAt: new Date().toISOString() });
  }
  applyCatalog(cache.katalog);
  return cache;
}

export function settings() {
  if (!cache) throw new Error('Nastavení ještě není načtené');
  return cache;
}

export async function saveSettings(patch) {
  cache = deepMerge(cache || structuredClone(DEFAULTS), patch);
  applyCatalog(cache.katalog);
  await put('settings', { key: 'app', value: cache, updatedAt: new Date().toISOString() });
  return cache;
}

function deepMerge(target, src) {
  for (const [k, v] of Object.entries(src || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object') deepMerge(target[k], v);
    else target[k] = v;
  }
  return target;
}

// Průvodce nastavením: co je hotové
export function guideSteps(s = settings()) {
  return [
    { label: 'Údaje firmy', done: !!(s.firma.jmeno && s.firma.ico && s.firma.adresa) },
    { label: 'Logo', done: true },
    { label: 'Razítko', done: !!s.firma.razitko },
    { label: 'Podpis', done: !!s.firma.podpis },
    { label: 'Číslo účtu', done: !!s.firma.ucet },
    { label: 'Ceník', done: true },
    { label: 'Pomocník Google', done: !!s.propojeni?.googleUrl },
    { label: 'Mapy.cz', done: !!s.propojeni?.mapyKey },
    { label: 'AI (Claude)', done: !!s.propojeni?.aiKey },
    { label: 'Import zákazníků', done: !!s.importHotovo },
  ];
}
