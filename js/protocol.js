// Výchozí revize spalinové cesty – protokol pro revizního technika (nový formulář technika od 2. 1. 2027)
// Dva případy: (a) zpráva o kontrole a čištění + protokol (komín se už používal) – technické údaje se převezmou ze zprávy,
//              (b) jen protokol (nový komín, ještě se netopilo) – dokument druhu „protokol“.
import { label, DEFECTS, elbowsText } from './catalog.js';
import { FUEL_LABEL } from './lhuty.js';

export const PURPOSES = [['novy', 'po instalaci nového spotřebiče'], ['kolaudace', 'ke kolaudaci'], ['vyvlozkovani', 'po vyvložkování']];
export const P_FLUES = ['ocelový', 'nerezový', 'plastový'];
export const P_LINERS = ['šamotová', 'nerezová/flexi', 'nerezová/pevná', 'plastová', 'cihlová', 'komín jednovrstvý'];
export const CLEANING = ['z půdy', 'ze střechy', 'z vybíracího otvoru', 'od spotřebiče z rev. otv.'];
export const ROOFS = ['sedlová', 'valbová', 'jiná'];
export const CONTRACTORS = ['svépomocí', 'firma'];
export const REVIZE_ITEM = 'Příprava podkladů a zajištění revize spalinové cesty';

// Povinná fotodokumentace podle požadavků revizního technika
export const REQUIRED_PHOTOS = [
  { label: 'vybírací otvor', tags: ['vybírací otvor'] },
  { label: 'spotřebič a jeho štítek', tags: ['štítek'] },
  { label: 'přívod vzduchu (u digestoře externí přívod)', tags: ['přívod vzduchu'] },
  { label: 'kouřovod s revizním otvorem', tags: ['kouřovod'] },
  { label: 'čisticí otvor na půdě', tags: ['půda', 'revizní dvířka'] },
  { label: 'komín nad střechou', tags: ['ústí komína', 'střecha'] },
  { label: 'hořlavé konstrukce (5 cm od komína)', tags: ['hořlavé konstrukce'] },
];
export function photoChecklist(photos = []) {
  const tags = new Set(photos.map((p) => p.tag).filter(Boolean));
  return REQUIRED_PHOTOS.map((r) => ({ label: r.label, ok: r.tags.some((t) => tags.has(t)) }));
}

const cm = (mm) => (mm ? String(Number(String(mm).replace(',', '.')) / 10).replace('.', ',') : '');
const emptyElbows = () => ({ e90: 0, e45: 0, flex: 0, none: false });

// údaje, které zpráva nemá – u obou případů se doplňují ručně
export const EXTRA_DEFAULTS = {
  purpose: '', applianceIdx: 0, liner: '', openingPlace: '', plastered: true, plasteredWhere: '', manufacturer: '',
  contractor: '', contractorName: '', safeDistance: true, safeDistanceWhere: '', fan: false, fanWhat: '',
};

export function emptyProtocol(chimney) {
  const a = chimney?.appliances?.[0] || {};
  const fl = a.flue || {};
  return {
    ...structuredClone(EXTRA_DEFAULTS),
    brand: a.brand || '', kw: a.kw || '',
    fuelText: chimney?.fuel === 'plyn' ? 'zemní plyn' : chimney?.fuel === 'tuha' ? 'dřevo' : '', placementText: [a.floor, ...(a.placement || [])].filter(Boolean).join(', '),
    flue: { material: flueMat(fl.material).material, materialOther: flueMat(fl.material).other, diameterCm: cm(fl.diameter), length: fl.length || '', elbows: fl.elbows ? structuredClone(fl.elbows) : emptyElbows() },
    buildHeight: chimney?.buildHeight || '', effHeight: chimney?.height || '', linerDiameterCm: cm(chimney?.liner?.diameter),
    liner: linerOf(chimney?.liner?.material),
    cleaning: cleaningOf(chimney?.cleanFrom), openingPlace: chimney?.ashDoor && chimney.ashDoor !== 'není' ? chimney.ashDoor : '',
    building: 'rodinný dům', roof: '', roofOther: '', airSupply: chimney?.air || '',
    defects: [], defectOther: '',
  };
}

function flueMat(m) {
  if (!m) return { material: '', other: '' };
  if (['ocel', 'smaltovaný'].includes(m)) return { material: 'ocelový', other: '' };
  if (['nerez', 'flexi'].includes(m)) return { material: 'nerezový', other: '' };
  if (m === 'plast') return { material: 'plastový', other: '' };
  return { material: 'jiný', other: m === 'jiný' ? '' : m };
}
function linerOf(m) {
  return { keramika: 'šamotová', 'flexibilní nerez': 'nerezová/flexi', nerez: 'nerezová/pevná', plast: 'plastová', 'sklolaminát': 'plastová', 'cihlová': 'cihlová', 'není': 'komín jednovrstvý' }[m] || '';
}
function cleaningOf(arr = []) {
  const map = { 'z ústí komína ze střechy': 'ze střechy', 'z komínové lávky': 'ze střechy', 'komínovými dvířky na půdě': 'z půdy', 'komínovými dvířky v místnosti': 'z vybíracího otvoru', 'ze sklepa (spodem)': 'z vybíracího otvoru', 'kontrolním otvorem kouřovodu': 'od spotřebiče z rev. otv.' };
  return [...new Set((arr || []).map((x) => map[x]).filter(Boolean))];
}

// Zpráva + revize: technické údaje ze zprávy (zvolený komín a spotřebič), zbytek z doplněných údajů
export function protocolFromReport(d) {
  const k = d.chimneys.find((x) => x.id === d.protocolChimneyId) || d.chimneys[0];
  if (!k) return { ...emptyProtocol(null), ...d.protocol };
  const x = d.protocol || {};
  const a = k.appliances[x.applianceIdx || 0] || k.appliances[0] || {};
  const fl = a.flue || {};
  const fm = flueMat(fl.material === 'jiný' ? fl.materialOther || 'jiný' : fl.material);
  const site = d.site || {};
  const roof = ['sedlová', 'valbová'].includes(site.roof) ? site.roof : site.roof ? 'jiná' : '';
  return {
    ...structuredClone(EXTRA_DEFAULTS), ...structuredClone(x),
    brand: a.brand || '', kw: a.kw || '',
    fuelText: [(k.fuelTypes || []).length ? k.fuelTypes.join(', ') : FUEL_LABEL[k.fuel] || '', k.condensing ? 'kondenzační kotel' : ''].filter(Boolean).join(', '),
    placementText: [a.floor, ...(a.placement || [])].filter(Boolean).join(', '),
    flue: { material: fm.material, materialOther: fm.other, diameterCm: cm(fl.diameter), length: fl.length || '', elbows: fl.elbows || emptyElbows() },
    buildHeight: k.buildHeight || '', effHeight: k.height || '', linerDiameterCm: cm(k.liner?.diameter),
    liner: x.liner || linerOf(k.liner?.material),
    cleaning: cleaningOf(k.cleanFrom),
    openingPlace: x.openingPlace || (k.ashDoor && k.ashDoor !== 'není' ? k.ashDoor : ''),
    building: [site.objType, site.np ? `${site.np} NP` : '', site.pp ? `${site.pp} PP` : ''].filter(Boolean).join(', '),
    roof, roofOther: roof === 'jiná' ? site.roof : '',
    airSupply: k.air || '',
    defects: [...(k.defects || [])], defectOther: k.defectOther || '',
    chimneyLabel: d.chimneys.length > 1 ? k.label : '',
  };
}

// starší protokoly (před 2. 1. 2027) měly jiné volby
function normalize(p) {
  const out = { ...structuredClone(EXTRA_DEFAULTS), ...p };
  out.liner = { 'nerezová': 'nerezová/pevná' }[out.liner] || out.liner;
  out.cleaning = (out.cleaning || []).map((c) => (c === 'od spotřebiče' ? 'od spotřebiče z rev. otv.' : c));
  if (out.contractor === 'odborná firma') out.contractor = 'firma';
  out.flue = { materialOther: '', elbows: emptyElbows(), ...(out.flue || {}) };
  out.defects ||= []; out.defectOther ||= '';
  return out;
}

export const hasRevize = (d) => d.kind === 'protokol' || (d.kind === 'zprava' && !!d.revize);
export function effectiveProtocol(d) {
  return normalize(d.kind === 'protokol' ? d.protocol : protocolFromReport(d));
}

export function protocolDefects(p) {
  return [...(p.defects || []).map((x) => label(DEFECTS, x)), (p.defectOther || '').trim()].filter(Boolean);
}
export const flueText = (fl) => [fl.diameterCm ? `průměr ${fl.diameterCm} cm` : '', fl.length ? `délka ${String(fl.length).replace('.', ',')} m` : '', elbowsText(fl.elbows)].filter(Boolean).join(', ');

export function protocolMissing(p) {
  const out = [];
  if (!p.purpose) out.push('určení revize');
  if (!p.brand) out.push('značka/typ spotřebiče');
  if (!p.flue.material) out.push('kouřovod (materiál)');
  if (!p.effHeight) out.push('účinná výška');
  if (!p.liner) out.push('druh vložky');
  if (!p.cleaning.length) out.push('odkud se komín čistí');
  if (!p.openingPlace) out.push('kde je vybírací otvor');
  if (!p.contractor) out.push('zhotovitel spalinové cesty');
  if (!p.airSupply) out.push('přívod vzduchu');
  return out.map((x) => `protokol: ${x}`);
}

// Text nad podpisy (upravitelný v Nastavení → Výchozí revize)
export const CONSENT_DEFAULT = 'Objednavatel (majitel objektu) stvrzuje svým podpisem, že souhlasí s předáním informací reviznímu technikovi spalinových cest, který revizi vystaví a předá objednavateli. Za přípravu podkladů a zajištění revize {uhrazeno} {moje} ({firma}). Za vystavení revizní zprávy vyfakturuje revizní technik {doplatek}.';
export function consentText(s, method) {
  const money = (n) => `${Number(n || 0).toLocaleString('cs-CZ')} Kč`;
  return String(s.revize?.text || CONSENT_DEFAULT)
    .replaceAll('{uhrazeno}', method === 'faktura' ? 'bude vyfakturováno' : 'uhrazeno')
    .replaceAll('{moje}', money(s.cenik.revize))
    .replaceAll('{doplatek}', money(s.cenik.revizeDoplatek))
    .replaceAll('{firma}', s.firma.znacka);
}
