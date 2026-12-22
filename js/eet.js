// EET 2.0 – evidence tržeb (rozhraní Finanční správy v4.1, SOAP 1.1 + WS-Security)
// Sestavení datové zprávy, podpis pokladním certifikátem (Exclusive C14N, SHA-256, RSA-SHA256),
// odeslání přímo z prohlížeče (rozhraní EET podporuje CORS) a rozbor odpovědi.
// Kanonický tvar XML se skládá přímo jako text – zprávy mají pevnou strukturu, takže otisk
// i podpis přesně odpovídají tomu, co si spočítá server. Ověřeno proti vzorové zprávě FS.
// Funguje v prohlížeči i v Node (testy): používá jen globalThis.crypto, fetch a TextEncoder.

export const NS = {
  soap: 'http://schemas.xmlsoap.org/soap/envelope/',
  v4: 'http://fs.gov.cz/eet/schema/v4',
  wsse: 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd',
  wsu: 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd',
  ds: 'http://www.w3.org/2000/09/xmldsig#',
  ec: 'http://www.w3.org/2001/10/xml-exc-c14n#',
};
const ALG = {
  c14n: 'http://www.w3.org/2001/10/xml-exc-c14n#',
  rsa: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
  sha: 'http://www.w3.org/2001/04/xmlenc#sha256',
};
const BST_ENC = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary';
const BST_VT = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-x509-token-profile-1.0#X509v3';
export const SOAP_ACTION = 'http://fs.gov.cz/eet/OdeslaniTrzby';
export const URLS = {
  playground: 'https://pg.trzbyeet.gov.cz/eet/services/EETServiceSOAP/v4',
  produkce: 'https://trzbyeet.gov.cz/eet/services/EETServiceSOAP/v4',
};
export const MIN_TIMEOUT_MS = 2000; // zákon: mezní doba odezvy nejméně 2 s

// Kódy chyb a varování podle Popisu rozhraní v1.2
export const ERRORS = {
  '-1': 'Dočasná technická chyba – zpráva se odešle znovu',
  0: 'Ověřovací mód – zpráva je v pořádku (nic se neeviduje)',
  2: 'Chybné kódování XML',
  3: 'Zpráva neodpovídá schématu',
  4: 'Neplatný podpis zprávy',
  6: 'Chybné EIČ poplatníka',
  7: 'Zpráva je příliš velká',
  8: 'Zprávu nešlo zpracovat (technická nebo datová chyba)',
};
export const WARNINGS = {
  1: 'EIČ ve zprávě nesouhlasí s certifikátem',
  2: 'Chybný formát EIČ pověřujícího poplatníka',
  4: 'Datum tržby je novější než datum přijetí',
  5: 'Datum tržby je výrazně v minulosti',
  6: 'Číslo evidenční jednotky neodpovídá přidělenému formátu',
  7: 'EIČ pověřujícího je stejné jako EIČ poplatníka',
};
export const TEMPORARY = (kod) => kod === '-1';

// ---------- pomocné ----------
const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
  .replace(/\t/g, '&#x9;').replace(/\n/g, '&#xA;').replace(/\r/g, '&#xD;');
const attrs = (obj) => Object.keys(obj).filter((k) => obj[k] !== undefined && obj[k] !== null && obj[k] !== '')
  .sort().map((k) => ` ${k}="${esc(obj[k])}"`).join('');
const hex = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
export const b64 = (bytes) => { let s = ''; const u = new Uint8Array(bytes); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
export const unb64 = (s) => { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
const sha256b64 = async (text) => b64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));

export const ALLOWED = /^[0-9a-zA-Z.,:;/#\-_ ]+$/;
// Identifikátor bez diakritiky a nepovolených znaků (id_pokl max 20, porad_cis max 25)
export function cleanId(value, max) {
  const t = String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^0-9a-zA-Z.,:;/#\-_ ]/g, ' ').replace(/\s+/g, ' ').trim();
  return t.slice(0, max).trim();
}

export function fmtAmount(n) {
  const v = Math.round(Number(n) * 100) / 100;
  if (!Number.isFinite(v) || Math.abs(v) >= 1e8) throw new Error(`Částka ${n} je mimo rozsah EET`);
  const t = v.toFixed(2);
  return t === '-0.00' ? '0.00' : t;
}

// Místní čas ČR s posunem: 2027-01-09T04:25:28+01:00
export function fmtDate(date = new Date()) {
  const d = new Date(date);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Prague', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(d).map((x) => [x.type, x.value]));
  const hh = p.hour === '24' ? '00' : p.hour;
  const local = Date.UTC(+p.year, +p.month - 1, +p.day, +hh, +p.minute, +p.second);
  const off = Math.round((local - Math.floor(d.getTime() / 1000) * 1000) / 60000);
  const sign = off >= 0 ? '+' : '-';
  const oh = String(Math.floor(Math.abs(off) / 60)).padStart(2, '0'), om = String(Math.abs(off) % 60).padStart(2, '0');
  return `${p.year}-${p.month}-${p.day}T${hh}:${p.minute}:${p.second}${sign}${oh}:${om}`;
}

// ---------- datová zpráva ----------
// values: uuid_zpravy, dat_odesl, prvni_zaslani, overeni?, eic_popl, id_jednotky, id_pokl, porad_cis, dat_trzby, celk_trzba
// (+ nepovinné eic_poverujiciho, povereni_vice_popl, urceno_cerp_zuct, cerp_zuct)
export function trzbaXml(v) {
  const head = { dat_odesl: v.dat_odesl, prvni_zaslani: v.prvni_zaslani ? 'true' : 'false', uuid_zpravy: v.uuid_zpravy };
  if (v.overeni !== undefined && v.overeni !== null) head.overeni = v.overeni ? 'true' : 'false';
  const data = {
    eic_popl: v.eic_popl, id_jednotky: String(v.id_jednotky), id_pokl: v.id_pokl, porad_cis: v.porad_cis,
    dat_trzby: v.dat_trzby, celk_trzba: v.celk_trzba,
    eic_poverujiciho: v.eic_poverujiciho, povereni_vice_popl: v.povereni_vice_popl ? 'true' : undefined,
    urceno_cerp_zuct: v.urceno_cerp_zuct, cerp_zuct: v.cerp_zuct,
  };
  return `<v4:Trzba><v4:Hlavicka${attrs(head)}></v4:Hlavicka><v4:Data${attrs(data)}></v4:Data></v4:Trzba>`;
}

// Kontrola údajů před odesláním (stejná pravidla jako schéma XSD)
export function validate(v) {
  const err = [];
  if (!/^CZ[0-9]{8,10}$/.test(v.eic_popl || '')) err.push('EIČ musí mít tvar CZ + 8 až 10 číslic');
  if (!/^[1-9][0-9]{0,8}$/.test(String(v.id_jednotky || ''))) err.push('Číslo evidenční jednotky (z DIS+) chybí nebo je chybné');
  if (!v.id_pokl || v.id_pokl.length > 20 || !ALLOWED.test(v.id_pokl)) err.push('Označení pokladny: 1–20 znaků bez diakritiky');
  if (!v.porad_cis || v.porad_cis.length > 25 || !ALLOWED.test(v.porad_cis)) err.push('Pořadové číslo: 1–25 znaků');
  if (!/^((0|-?[1-9]\d{0,7})\.\d\d|-0\.(0[1-9]|[1-9]\d))$/.test(v.celk_trzba || '')) err.push('Částka má chybný formát');
  return err;
}

// Kanonické tvary (Exclusive C14N) podepisovaných částí
export const canonBody = (bodyId, trzba) => `<soapenv:Body xmlns:soapenv="${NS.soap}" xmlns:v4="${NS.v4}" xmlns:wsu="${NS.wsu}" wsu:Id="${bodyId}">${trzba}</soapenv:Body>`;
const signedInfoInner = (bodyId, digest) => `<ds:CanonicalizationMethod Algorithm="${ALG.c14n}"><ec:InclusiveNamespaces xmlns:ec="${NS.ec}" PrefixList="soapenv v4"></ec:InclusiveNamespaces></ds:CanonicalizationMethod>`
  + `<ds:SignatureMethod Algorithm="${ALG.rsa}"></ds:SignatureMethod>`
  + `<ds:Reference URI="#${bodyId}"><ds:Transforms><ds:Transform Algorithm="${ALG.c14n}"><ec:InclusiveNamespaces xmlns:ec="${NS.ec}" PrefixList="v4"></ec:InclusiveNamespaces></ds:Transform></ds:Transforms>`
  + `<ds:DigestMethod Algorithm="${ALG.sha}"></ds:DigestMethod><ds:DigestValue>${digest}</ds:DigestValue></ds:Reference>`;
export const canonSignedInfo = (bodyId, digest) => `<ds:SignedInfo xmlns:ds="${NS.ds}" xmlns:soapenv="${NS.soap}" xmlns:v4="${NS.v4}">${signedInfoInner(bodyId, digest)}</ds:SignedInfo>`;

// Podepsaná SOAP obálka. key = CryptoKey (RSASSA-PKCS1-v1_5, SHA-256), certB64 = pokladní certifikát (DER v base64)
export async function signedEnvelope(values, key, certB64) {
  const trzba = trzbaXml(values);
  const bodyId = `id-${hex()}`, tokId = `X509-${hex()}`;
  const digest = await sha256b64(canonBody(bodyId, trzba));
  const sig = b64(await crypto.subtle.sign({ name: 'RSASSA-PKCS1-v1_5' }, key, new TextEncoder().encode(canonSignedInfo(bodyId, digest))));
  return '<?xml version="1.0" encoding="UTF-8"?>'
    + `<soapenv:Envelope xmlns:soapenv="${NS.soap}" xmlns:v4="${NS.v4}"><soapenv:Header>`
    + `<wsse:Security xmlns:wsse="${NS.wsse}" xmlns:wsu="${NS.wsu}">`
    + `<wsse:BinarySecurityToken EncodingType="${BST_ENC}" ValueType="${BST_VT}" wsu:Id="${tokId}">${certB64}</wsse:BinarySecurityToken>`
    + `<ds:Signature Id="SIG-${hex()}" xmlns:ds="${NS.ds}"><ds:SignedInfo>${signedInfoInner(bodyId, digest)}</ds:SignedInfo><ds:SignatureValue>${sig}</ds:SignatureValue>`
    + `<ds:KeyInfo Id="KI-${hex()}"><wsse:SecurityTokenReference wsu:Id="STR-${hex()}"><wsse:Reference URI="#${tokId}" ValueType="${BST_VT}"/></wsse:SecurityTokenReference></ds:KeyInfo>`
    + '</ds:Signature></wsse:Security></soapenv:Header>'
    + `<soapenv:Body xmlns:wsu="${NS.wsu}" wsu:Id="${bodyId}">${trzba}</soapenv:Body></soapenv:Envelope>`;
}

// Rozbor odpovědi (potvrzení s POK, chyba, varování, SOAP Fault)
export function parseResponse(xml) {
  const r = { fault: null, uuid: null, datPrij: null, datOdmit: null, pok: null, test: false, kod: null, chyba: null, varovani: [] };
  const attr = (tag, name) => { const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`)); return m ? m[1] : null; };
  const unent = (s) => (s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  const fault = xml.match(/<(?:\w+:)?Fault[\s>][\s\S]*?<faultstring[^>]*>([\s\S]*?)<\/faultstring>/);
  if (fault) { r.fault = unent(fault[1]); return r; }
  const head = xml.match(/<(?:\w+:)?Hlavicka\s[^>]*>/);
  if (head) { r.uuid = attr(head[0], 'uuid_zpravy'); r.datPrij = attr(head[0], 'dat_prij'); r.datOdmit = attr(head[0], 'dat_odmit'); }
  const pot = xml.match(/<(?:\w+:)?Potvrzeni\s[^>]*>/);
  if (pot) { r.pok = attr(pot[0], 'pok'); r.test = attr(pot[0], 'test') === 'true'; }
  const ch = xml.match(/<(?:\w+:)?Chyba\s([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?Chyba>)/);
  if (ch) { r.kod = attr(` ${ch[1]}`, 'kod'); r.test = r.test || attr(` ${ch[1]}`, 'test') === 'true'; r.chyba = unent(ch[2]); }
  for (const m of xml.matchAll(/<(?:\w+:)?Varovani\s([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?Varovani>)/g)) {
    r.varovani.push({ kod: attr(` ${m[1]}`, 'kod_varov'), text: unent(m[2]) });
  }
  if (!pot && !ch && !r.fault) r.fault = 'Odpověď neobsahuje potvrzení ani chybu';
  return r;
}

// Odeslání. Vrací { ok, pok, kod, chyba, varovani, test, temporary, network, http }
export async function post(url, envelope, timeoutMs = 6000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), Math.max(MIN_TIMEOUT_MS, timeoutMs));
  try {
    const res = await fetch(url, { method: 'POST', body: envelope, signal: ctl.signal, headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: SOAP_ACTION } });
    const text = await res.text();
    let r;
    try { r = parseResponse(text); } catch { r = { fault: `Nečitelná odpověď (HTTP ${res.status})` }; }
    const temporary = !!r.fault && res.status >= 500 || TEMPORARY(r.kod);
    return { ...r, ok: !!r.pok || r.kod === '0', temporary, network: false, http: res.status };
  } catch (e) {
    // bez signálu, vypršení mezní doby odezvy, výpadek → offline režim (odeslat později, do 48 h)
    return { ok: false, temporary: true, network: true, chyba: e.name === 'AbortError' ? 'Vypršela mezní doba odezvy' : 'Bez spojení se serverem EET' };
  } finally { clearTimeout(t); }
}

// ---------- pokladní certifikát (.p12) ----------
// Načte PKCS#12 přes knihovnu forge (jen při nahrání certifikátu). Vrací údaje k uložení.
export function readP12(forge, bytes, password) {
  const bin = typeof bytes === 'string' ? bytes : String.fromCharCode(...new Uint8Array(bytes));
  let p12;
  try { p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(forge.util.createBuffer(bin)), password); } catch (e) {
    throw new Error(/password|MAC|Invalid/i.test(String(e?.message)) ? 'Špatné heslo k certifikátu' : 'Soubor není platný certifikát .p12');
  }
  const O = forge.pki.oids;
  const keyBag = (p12.getBags({ bagType: O.pkcs8ShroudedKeyBag })[O.pkcs8ShroudedKeyBag] || [])[0] || (p12.getBags({ bagType: O.keyBag })[O.keyBag] || [])[0];
  if (!keyBag?.key) throw new Error('V certifikátu chybí soukromý klíč');
  const certs = (p12.getBags({ bagType: O.certBag })[O.certBag] || []).map((b) => b.cert).filter(Boolean);
  const mod = keyBag.key.n.toString(16);
  const cert = certs.find((c) => c.publicKey?.n?.toString(16) === mod) || certs[0];
  if (!cert) throw new Error('V souboru chybí certifikát');
  const der = (asn1) => forge.asn1.toDer(asn1).getBytes();
  const toB64 = (s) => forge.util.encode64(s);
  const cn = cert.subject.getField('CN')?.value || '';
  return {
    pkcs8: toB64(der(forge.pki.wrapRsaPrivateKey(forge.pki.privateKeyToAsn1(keyBag.key)))),
    cert: toB64(der(forge.pki.certificateToAsn1(cert))),
    eic: cn,
    issuer: cert.issuer.getField('CN')?.value || '',
    validFrom: cert.validity.notBefore.toISOString(),
    validTo: cert.validity.notAfter.toISOString(),
    playground: /playground/i.test(cert.issuer.getField('CN')?.value || ''),
  };
}

export async function importKey(pkcs8B64) {
  return crypto.subtle.importKey('pkcs8', unb64(pkcs8B64), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
}
