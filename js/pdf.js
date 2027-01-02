// Tvorba PDF: Zpráva o provedení čištění a kontroly spalinové cesty a Příjmový pokladní doklad
import { PDFDocument, rgb, fontkit } from '../vendor/pdf.mjs';
import { label, CONCLUSIONS, elbowsText } from './catalog.js';
import { defectsText, recsText } from './visit.js';
import { paymentTotal, METHOD_LABEL } from './payment.js';
import { FUEL_LABEL, intervalMonths } from './lhuty.js';
import { displayName } from './customers.js';
import { parseIso, fmtDate } from './ui.js';
import { protocolDefects, effectiveProtocol, consentText, PURPOSES, P_LINERS, CLEANING } from './protocol.js';
import { objectLine, placeTxt, applianceLine, flueLine, chimneyBullets, airLine, accessBullets, chimneyTitle } from './reporttext.js';
import { HIDDEN_PARTS_TEXT } from './catalog.js';

const W = 595.28, H = 841.89, M = 40;
const C = {
  ink: rgb(0.122, 0.102, 0.082), muted: rgb(0.42, 0.373, 0.322), bronze: rgb(0.541, 0.373, 0.09),
  bronze2: rgb(0.663, 0.478, 0.122), line: rgb(0.902, 0.851, 0.749), soft: rgb(0.969, 0.949, 0.91),
  dark: rgb(0.122, 0.102, 0.082), white: rgb(1, 1, 1), stamp: rgb(0.243, 0.361, 0.604),
};

let assetCache = null;
async function assets() {
  if (assetCache) return assetCache;
  const load = (p) => fetch(p).then((r) => { if (!r.ok) throw new Error(`Chybí soubor ${p}`); return r.arrayBuffer(); });
  const [r, s, b, h, logo] = await Promise.all([
    load('fonts/SourceSans3-Regular.ttf'), load('fonts/SourceSans3-SemiBold.ttf'), load('fonts/SourceSans3-Bold.ttf'),
    load('fonts/Oswald-SemiBold.ttf'), load('icons/logo.png'),
  ]);
  assetCache = { r, s, b, h, logo };
  return assetCache;
}

const dataUrlBytes = (u) => Uint8Array.from(atob(u.split(',')[1]), (ch) => ch.charCodeAt(0));
// znaky, které písmo nemá
const clean = (t) => String(t ?? '').replace(/⌀/g, 'Ø').replace(/[✂✓✔]/g, '').replace(/ /g, ' ');

class Ctx {
  constructor(doc, f, header) { this.doc = doc; this.f = f; this.header = header; this.pages = []; this.dry = false; }
  page() { this.p = this.doc.addPage([W, H]); this.pages.push(this.p); this.y = M; this.header?.(this, this.pages.length > 1); }
  text(t, x, y, { font = this.f.r, size = 10, color = C.ink } = {}) {
    if (!this.dry) this.p.drawText(clean(t), { x, y: H - y - size * 0.8, size, font, color });
  }
  width(t, font = this.f.r, size = 10) { return font.widthOfTextAtSize(clean(t), size); }
  wrap(t, maxW, font = this.f.r, size = 10) {
    const out = [];
    for (const para of clean(t).split('\n')) {
      let line = '';
      for (const word of para.split(' ')) {
        const test = line ? `${line} ${word}` : word;
        if (font.widthOfTextAtSize(test, size) > maxW && line) { out.push(line); line = word; } else line = test;
      }
      out.push(line);
    }
    return out;
  }
  para(t, x, maxW, opts = {}) {
    const size = opts.size || 10, lh = opts.lh || size * 1.3;
    for (const l of this.wrap(t, maxW, opts.font || this.f.r, size)) { this.text(l, x, this.y, opts); this.y += lh; }
  }
  // řádkový text s více písmy (popisek + hodnota), zalamuje po slovech
  rich(parts, x, maxW, { size = 10, lh = size * 1.28 } = {}) {
    const words = parts.flatMap(({ t, font = this.f.r, color = C.ink, size: sz = size }) => clean(t).split(' ').filter(Boolean).map((w) => ({ w, font, color, sz })));
    let cx = x;
    for (const wd of words) {
      const ww = wd.font.widthOfTextAtSize(wd.w, wd.sz), sp = wd.font.widthOfTextAtSize(' ', wd.sz);
      if (cx > x && cx + ww > x + maxW) { this.y += lh; cx = x; }
      this.text(wd.w, cx, this.y + (size - wd.sz) * 0.8, { font: wd.font, size: wd.sz, color: wd.color });
      cx += ww + sp;
    }
    this.y += lh;
  }
  rect(x, y, w, h, o = {}) { if (!this.dry) this.p.drawRectangle({ x, y: H - y - h, width: w, height: h, ...o }); }
  line(x1, y, x2, o = {}) { if (!this.dry) this.p.drawLine({ start: { x: x1, y: H - y }, end: { x: x2, y: H - y }, thickness: 0.8, color: C.line, ...o }); }
  ellipse(x, y, xs, ys, o = {}) { if (!this.dry) this.p.drawEllipse({ x, y: H - y, xScale: xs, yScale: ys, ...o }); }
  image(img, x, y, w, h) { if (!this.dry) this.p.drawImage(img, { x, y: H - y - h, width: w, height: h }); }
  // vykreslí blok, a když se nevejde, začne novou stranu
  block(fn, reserve = 60) {
    const y0 = this.y; this.dry = true; fn(); const h = this.y - y0; this.y = y0; this.dry = false;
    if (this.y + h > H - M - reserve) this.page();
    fn();
  }
  sectionTitle(t) {
    this.text(t, M, this.y, { font: this.f.h, size: 9.5, color: C.bronze });
    this.y += 11.5; this.line(M, this.y, W - M); this.y += 4;
  }
}

async function setup(title) {
  const a = await assets();
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(title); doc.setAuthor('Kominictví JK – Jan Klimesch'); doc.setCreator('Kominictví Komplet');
  const f = {
    r: await doc.embedFont(a.r), s: await doc.embedFont(a.s), b: await doc.embedFont(a.b), h: await doc.embedFont(a.h),
  };
  const logo = await doc.embedPng(a.logo);
  return { doc, f, logo };
}

function drawHeader(ctx, { logo, title, sub, no, date, cont, contact }) {
  const top = ctx.y;
  ctx.rect(M, top, 46, 51, { color: C.dark });
  const lw = 40, lh = lw * logo.height / logo.width;
  ctx.image(logo, M + 3, top + (51 - Math.min(lh, 47)) / 2, Math.min(lw, 47 * logo.width / logo.height), Math.min(lh, 47));
  const tx = M + 58;
  const lines = title.split('\n');
  lines.forEach((l, i) => ctx.text(l, tx, top + 2 + i * 17, { font: ctx.f.h, size: 14.5 }));
  ctx.text(cont ? `${sub} · pokračování` : sub, tx, top + 6 + lines.length * 17, { size: 8.5, color: C.muted });
  if (contact) {
    // vpravo kontakt a QR na web (místo rámečku s číslem – číslo a data jsou pod hlavičkou)
    const f = contact;
    const web = (f.web || '').trim();
    const qs = 51, qx = W - M - qs;
    let rx = W - M;
    if (web && !f.noQr) { drawQr(ctx, /^https?:/.test(web) ? web : `https://${web}`, qx, top, qs); rx = qx - 10; }
    const lines = [[f.znacka || f.jmeno, ctx.f.b, 9.5, C.ink], [`tel. ${f.telefon}`, ctx.f.s, 9, C.ink], [f.email, ctx.f.r, 8.5, C.ink], ...(web ? [[web.replace(/^https?:\/\//, ''), ctx.f.b, 8.5, C.bronze]] : [])];
    lines.forEach(([t, font, size, color], i) => ctx.text(t, rx - ctx.width(t, font, size), top + 3 + i * 12, { font, size, color }));
  } else {
    const bw = 132, bx = W - M - bw;
    if (!ctx.dry) ctx.p.drawRectangle({ x: bx, y: H - top - 51, width: bw, height: 51, borderColor: C.bronze2, borderWidth: 1.4 });
    ctx.text(no.label, bx + 9, top + 6, { font: ctx.f.b, size: 7, color: C.bronze });
    ctx.text(no.value, bx + 9, top + 15, { font: ctx.f.h, size: 13.5 });
    ctx.text('DATUM', bx + 9, top + 33, { font: ctx.f.b, size: 7, color: C.bronze });
    ctx.text(date, bx + 9, top + 41, { font: ctx.f.b, size: 9.5 });
  }
  ctx.y = top + 56;
  ctx.line(M, ctx.y, W - M, { thickness: 2, color: C.bronze2 });
  ctx.y += 8;
}

function parties(ctx, s, customer, object, rightTitle = 'OBJEDNATEL') {
  const colW = (W - 2 * M - 16) / 2;
  const firma = s.firma;
  const left = [
    [firma.jmeno, ctx.f.b, 10.5], [firma.opravneni, ctx.f.r, 7.5, C.muted], [firma.adresa], [`IČO: ${firma.ico}`],
    [`tel. ${firma.telefon} · ${firma.email}`],
  ];
  const a = object?.address || {};
  const right = [
    [displayName(customer), ctx.f.b, 10.5],
    ...(customer.ico ? [[`IČO: ${customer.ico}`]] : []),
    ...(customer.phones?.length ? [[`tel. ${customer.phones.join(', ')}`]] : []),
    ...(customer.email && rightTitle === 'ZADAVATEL' ? [[`e-mail: ${customer.email}`]] : []),
    ...(object ? [['Adresa objektu', ctx.f.r, 7.5, C.muted], [[object.part ? `${a.street} – ${object.part}` : a.street, [a.zip, a.city].filter(Boolean).join(' '), rightTitle === 'ZADAVATEL' && a.district ? `okres ${a.district}` : ''].filter(Boolean).join(', ')]] : []),
  ];
  const top = ctx.y;
  const col = (x, title, rows) => {
    ctx.y = top;
    ctx.text(title, x, ctx.y, { font: ctx.f.h, size: 9.5, color: C.bronze }); ctx.y += 13;
    ctx.line(x, ctx.y, x + colW); ctx.y += 4;
    for (const [t, font = ctx.f.r, size = 9, color = C.ink] of rows) ctx.para(t, x, colW, { font, size, color, lh: size * 1.32 });
    return ctx.y;
  };
  const y1 = col(M, 'OPRÁVNĚNÁ OSOBA', left);
  const y2 = col(M + colW + 16, rightTitle, right);
  ctx.y = Math.max(y1, y2) + 8;
}

function specRows(k) {
  const rows = [['Palivo', `${FUEL_LABEL[k.fuel] || ''}${k.condensing ? ' · kondenzační kotel' : ''} · ústřední topení ${k.ut ? 'ano' : 'ne'}`]];
  k.appliances.forEach((a, i) => {
    const n = k.appliances.length > 1 ? ` ${i + 1}` : '';
    const kind = a.kind === 'jiný' ? a.kindOther : a.kind;
    const place = [...(a.placement || []).filter((p) => p !== 'jiné'), a.placement?.includes('jiné') ? a.placementOther : ''].filter(Boolean).join(', ');
    rows.push([`Spotřebič${n}`, [kind, a.brand, a.kw ? `${a.kw} kW` : '', a.floor].filter(Boolean).join(' · ')]);
    if (place) rows.push([`Umístění${n}`, place]);
    const fl = a.flue || {};
    const mat = fl.material === 'jiný' ? fl.materialOther : fl.material;
    const flue = [mat, fl.diameter ? `Ø ${fl.diameter} mm` : '', fl.length ? `${String(fl.length).replace('.', ',')} m` : '', elbowsText(fl.elbows)].filter(Boolean).join(' · ');
    if (flue) rows.push([`Kouřovod${n}`, flue]);
  });
  if (k.body?.length) rows.push(['Komínové těleso', k.body.join(', ')]);
  const lin = k.liner || {};
  const linMat = lin.material === 'jiná' ? lin.materialOther : lin.material;
  if (linMat) rows.push(['Vložka', [linMat, lin.diameter ? `Ø ${lin.diameter} mm` : ''].filter(Boolean).join(' · ')]);
  rows.push(['Revizní zpráva č.', k.revisionMissing || !k.revisionNo ? 'nedoloženo' : k.revisionNo]);
  if (k.height) rows.push(['Účinná výška', `${String(k.height).replace('.', ',')} m`]);
  return rows;
}

function chimneyBlock(ctx, k, idx, total, stampImgs) {
  const mark = total > 1 ? `${idx + 1}) ` : '';
  ctx.sectionTitle(`${mark}SPECIFIKACE SPALINOVÉ CESTY, U KTERÉ BYLA PROVEDENA KONTROLA A ČIŠTĚNÍ`);
  const rows = specRows(k);
  const colW = (W - 2 * M - 16) / 2;
  const labelW = 84;
  // dvousloupcová mřížka
  for (let i = 0; i < rows.length; i += 2) {
    const top = ctx.y; let bottom = top;
    [rows[i], rows[i + 1]].forEach((r, j) => {
      if (!r) return;
      const x = M + j * (colW + 16);
      ctx.y = top;
      ctx.text(r[0], x, ctx.y, { size: 8.5, color: C.muted });
      ctx.para(r[1], x + labelW, colW - labelW, { font: ctx.f.s, size: 9, lh: 11.5 });
      bottom = Math.max(bottom, ctx.y);
    });
    ctx.y = bottom + 1;
    ctx.line(M, ctx.y, M + colW, { thickness: 0.4 }); ctx.line(M + colW + 16, ctx.y, W - M, { thickness: 0.4 });
    ctx.y += 2.5;
  }
  ctx.y += 4;

  ctx.sectionTitle(`${mark}ZJIŠTĚNÉ NEDOSTATKY`);
  const kv = (l, v) => { const top = ctx.y; ctx.text(l, M, top, { size: 8.5, color: C.muted }); ctx.para(v, M + 130, W - 2 * M - 130, { font: ctx.f.s, size: 9, lh: 11.5 }); ctx.y = Math.max(ctx.y, top + 11.5) + 1; };
  const fixed = [k.fixed.noDefects ? 'bez viditelných závad' : '', k.fixed.text.trim(), k.fixed.camera ? 'provedena prohlídka inspekční kamerou' : ''].filter(Boolean).join(' · ');
  kv('Odstraněné na místě', fixed || '—');
  const defects = defectsText(k);
  kv('Neodstraněné na místě', defects.length ? defects.join(' · ') : 'nebyly zjištěny');
  if (defects.length) kv('Termín odstranění', k.deadline.mode === 'neprodlene' ? 'neprodleně' : k.deadline.mode === 'datum' && k.deadline.date ? `do ${fmtDate(parseIso(k.deadline.date))}` : 'nebyl stanoven');
  ctx.y += 4;

  const recs = recsText(k);
  if (recs.length) {
    ctx.sectionTitle(`${mark}DALŠÍ DOPORUČENÍ Z HLEDISKA PROTIPOŽÁRNÍ BEZPEČNOSTI A SNÍŽENÍ RIZIKA OTRAVY DLE ČSN 73 4201`);
    ctx.para(recs.join(' · '), M, W - 2 * M, { font: ctx.f.s, size: 9, lh: 11.5 });
    ctx.y += 4;
  }

  // závěr s razítkem a podpisem vpravo
  const top = ctx.y, h = 58;
  ctx.rect(M, top, W - 2 * M, h, { color: C.soft });
  ctx.text(`${mark}ZÁVĚR – SPALINOVÁ CESTA Z HLEDISKA BEZPEČNÉHO PROVOZU`, M + 12, top + 9, { font: ctx.f.h, size: 9.5, color: C.bronze });
  const concl = label(CONCLUSIONS, k.conclusion);
  const cw = ctx.width(concl, ctx.f.h, 13) + 20;
  if (!ctx.dry) ctx.p.drawRectangle({ x: M + 12, y: H - top - 50, width: cw, height: 22, borderColor: C.ink, borderWidth: 1.4 });
  ctx.text(concl, M + 22, top + 32, { font: ctx.f.h, size: 13 });
  stampAndSign(ctx, W - M - 150, top + 1, stampImgs, 'razítko a podpis oprávněné osoby');
  ctx.y = top + h + 6;
}

function stampAndSign(ctx, x, y, { stamp, sign, combined }, caption, { below = false, maxH = 78 } = {}) {
  if (stamp && combined && below) {
    // na dokladu: razítko celé pod částkou (nic nepřekrývá), popisek pod ním; vrací spodní okraj
    const k = Math.min(150 / stamp.width, maxH / stamp.height), w = stamp.width * k, h = stamp.height * k;
    ctx.image(stamp, x + 75 - w / 2, y, w, h);
    if (caption) ctx.text(caption, x + 75 - ctx.width(caption, ctx.f.r, 7) / 2, y + h + 5, { size: 7, color: C.muted });
    return y + h + 13;
  }
  if (stamp && combined) {
    // razítko s podpisem vcelku (jak je na skenu) – podpis smí přesahovat nahoru i dolů
    const k = Math.min(150 / stamp.width, 92 / stamp.height), w = stamp.width * k, h = stamp.height * k;
    ctx.image(stamp, x + 75 - w / 2, y + 24 - h / 2, w, h);
    ctx.text(caption, x + 75 - ctx.width(caption, ctx.f.r, 7) / 2, y + 51, { size: 7, color: C.muted });
    return;
  }
  if (stamp) {
    // vejít se do 140 × 46 bodů, na střed nad popiskem
    const k = Math.min(140 / stamp.width, 46 / stamp.height), w = stamp.width * k, h = stamp.height * k;
    ctx.image(stamp, x + 75 - w / 2, y + 2 + (46 - h) / 2, w, h);
  } else {
    ctx.ellipse(x + 75, y + 30, 55, 25, { borderColor: C.stamp, borderWidth: 1.3 });
    ctx.text('KOMINICTVÍ', x + 75 - ctx.width('KOMINICTVÍ', ctx.f.b, 7) / 2, y + 17, { font: ctx.f.b, size: 7, color: C.stamp });
    ctx.text('JAN KLIMESCH', x + 75 - ctx.width('JAN KLIMESCH', ctx.f.b, 7) / 2, y + 26, { font: ctx.f.b, size: 7, color: C.stamp });
    ctx.text('(razítko doplníš v Nastavení)', x + 75 - ctx.width('(razítko doplníš v Nastavení)', ctx.f.r, 6) / 2, y + 36, { size: 6, color: C.stamp });
  }
  if (sign) {
    // podpis přes razítko jako při ručním podpisu: max 120 × 50 bodů
    const k = Math.min(120 / sign.width, 50 / sign.height), w = sign.width * k, h = sign.height * k;
    ctx.image(sign, x + 75 - w / 2, y + (stamp ? 0 : 14) + (50 - h) / 2, w, h);
  }
  ctx.text(caption, x + 75 - ctx.width(caption, ctx.f.r, 7) / 2, y + 51, { size: 7, color: C.muted });
}

function receipt(ctx, d, customer, s, payerSign, stampImgs, standalone) {
  const items = d.payment.items;
  const total = paymentTotal(items);
  if (!standalone) {
    ctx.y += 4;
    if (!ctx.dry) ctx.p.drawLine({ start: { x: M, y: H - ctx.y }, end: { x: W - M, y: H - ctx.y }, thickness: 0.9, color: C.bronze2, dashArray: [4, 3] });
    ctx.text('odstřihnout', W - M - ctx.width('odstřihnout', ctx.f.r, 6.5), ctx.y + 2, { size: 6.5, color: C.muted });
    ctx.y += 9;
    ctx.text('PŘÍJMOVÝ POKLADNÍ DOKLAD', M, ctx.y, { font: ctx.f.h, size: 12.5 });
    const right = `č. ${d.no}  ze dne ${fmtDate(parseIso(d.date))}`;
    ctx.text(right, W - M - ctx.width(right, ctx.f.b, 9.5), ctx.y + 3, { font: ctx.f.b, size: 9.5 });
    ctx.y += 17;
  }
  if (d.kind === 'doklad' && d.purpose) { ctx.text('Účel platby', M, ctx.y, { size: 8.5, color: C.muted }); ctx.para(d.purpose, M + 90, W - 2 * M - 90, { font: ctx.f.s, size: 9.5 }); ctx.y += 2; }
  // položky
  for (const it of items) {
    const sum = (Number(it.qty) || 0) * (Number(it.price) || 0);
    const qty = `${String(it.qty).replace('.', ',')} ${it.unit || 'ks'} × ${Number(it.price).toLocaleString('cs-CZ')} Kč`;
    const amount = `${sum.toLocaleString('cs-CZ')} Kč`;
    ctx.text(it.label, M, ctx.y, { size: 9.5 });
    ctx.text(qty, W - M - 170, ctx.y, { size: 9, color: C.muted });
    ctx.text(amount, W - M - ctx.width(amount, ctx.f.b, 9.5), ctx.y, { font: ctx.f.b, size: 9.5 });
    ctx.y += 12;
  }
  ctx.line(M, ctx.y, W - M); ctx.y += 4;
  const paid = d.payment.method === 'faktura' ? 'fakturou – faktura bude zaslána zvlášť' : d.payment.method === 'namiste' ? 'hotově nebo převodem (QR)' : d.payment.method === 'karta' ? 'platební kartou' : (METHOD_LABEL[d.payment.method] || '').toLowerCase();
  ctx.text(`Přijato od: ${displayName(customer)}`, M, ctx.y, { size: 9.5 });
  const tot = `Celkem ${total.toLocaleString('cs-CZ')} Kč`;
  ctx.text(tot, W - M - ctx.width(tot, ctx.f.h, 13), ctx.y - 2, { font: ctx.f.h, size: 13, color: C.bronze });
  ctx.y += 13;
  ctx.text(`Způsob platby: ${paid}`, M, ctx.y, { size: 9.5 });
  ctx.text(s.firma.dph, W - M - ctx.width(s.firma.dph, ctx.f.r, 8), ctx.y + 1, { size: 8, color: C.muted });
  ctx.y += 12;
  const top = ctx.y;
  if (d.payment.method !== 'faktura') {
    if (payerSign) { const h = 34, w = Math.min(150, h * payerSign.width / payerSign.height); ctx.image(payerSign, M + 20, top, w, w * payerSign.height / payerSign.width); }
    ctx.line(M, top + 40, M + 190, { color: C.muted });
    ctx.text('podpis plátce', M + 95 - ctx.width('podpis plátce', ctx.f.r, 7) / 2, top + 43, { size: 7, color: C.muted });
  }
  if (['qr', 'namiste'].includes(d.payment.method) && s.firma.ucet) {
    const spd = spdString({ account: s.firma.ucet, amount: total, vs: d.vs, message: `Kominictvi ${d.no}` });
    if (spd) {
      const qx = M + 222, size = 56;
      drawQr(ctx, spd, qx, top - 10, size);
      ctx.text('QR platba', qx + size + 8, top - 6, { font: ctx.f.b, size: 8, color: C.bronze });
      ctx.text(`VS ${d.vs || ''}`, qx + size + 8, top + 5, { size: 8 });
      ctx.text(`účet ${s.firma.ucet}`, qx + size + 8, top + 15, { size: 7.5, color: C.muted });
    }
  }
  const bottom = stampAndSign(ctx, W - M - 150, top + 8, stampImgs, `přijal: ${s.firma.jmeno.split('–')[0].trim()}`, { below: true });
  ctx.y = Math.max(top + 62, bottom || 0);
}

// Příloha: fotodokumentace (6 fotek na stranu, se štítkem a poznámkou)
async function photoPages(ctx, doc, photos) {
  if (!photos.length) return;
  const cols = 2, cw = (W - 2 * M - 14) / cols, ch = 190;
  let i = 0;
  for (const ph of photos) {
    if (i % 6 === 0) { ctx.page(); ctx.text('FOTODOKUMENTACE', M, ctx.y, { font: ctx.f.h, size: 12, color: C.bronze }); ctx.y += 18; }
    const col = i % cols, rowY = ctx.y + Math.floor((i % 6) / cols) * (ch + 34);
    try {
      const bytes = dataUrlBytes(ph.data);
      const img = ph.data.startsWith('data:image/png') ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
      const sc = Math.min(cw / img.width, ch / img.height);
      const w = img.width * sc, h = img.height * sc, x = M + col * (cw + 14);
      ctx.image(img, x + (cw - w) / 2, rowY + (ch - h) / 2, w, h);
      ctx.text(`${i + 1}. ${ph.tag || 'fotka'}`, x, rowY + ch + 4, { font: ctx.f.b, size: 9 });
      if (ph.note) ctx.text(ph.note.slice(0, 80), x, rowY + ch + 16, { size: 8, color: C.muted });
    } catch { /* poškozená fotka se přeskočí */ }
    i++;
  }
}

// ---------- Zpráva dle vzoru přílohy č. 3 (podrobný popis, 2 strany) ----------
const CONCL_ALL = [['vyhovuje', 'VYHOVUJE'], ['poodstraneni', 'VYHOVUJE PO ODSTRANĚNÍ ZJIŠTĚNÝCH NEDOSTATKŮ'], ['nevyhovuje', 'NEVYHOVUJE']];
const deadlineTxt = (k) => (k.deadline.mode === 'neprodlene' ? 'neprodleně' : k.deadline.mode === 'datum' && k.deadline.date ? `do ${fmtDate(parseIso(k.deadline.date))}` : 'nebyl stanoven');

function reportBody(ctx, d, customer, object, s, imgs, { breakFindings = false, compact = false } = {}) {
  const site = d.site || {};
  const many = d.chimneys.length > 1;
  const full = W - 2 * M;
  const sec = (t) => {
    ctx.y += compact ? 7 : 2;
    ctx.para(t, M, full, { font: ctx.f.h, size: 9.5, color: C.bronze, lh: 11.5 });
    ctx.line(M, ctx.y, W - M); ctx.y += 4;
  };
  // zákonný popisek (malý) a hodnota pod ním
  const legal = (lbl, val, mark = '') => ctx.block(() => {
    if (compact) {
      // jako ve vzoru: popisek a hned za ním hodnota
      const lines = String(val).split('\n');
      ctx.rich([{ t: `${lbl}${mark}:`, size: 8.3, color: C.muted }, { t: lines[0], font: ctx.f.s, size: 9.6 }], M, full, { size: 9.6, lh: 11.6 });
      lines.slice(1).forEach((l) => ctx.para(l, M, full, { font: ctx.f.s, size: 9.6, lh: 11.6 }));
      ctx.y += 2.5;
      return;
    }
    ctx.para(`${lbl}${mark}:`, M, full, { size: 8.2, color: C.muted, lh: 10 });
    ctx.para(val, M, full, { font: ctx.f.s, size: 10, lh: 12.6 });
    ctx.y += 5;
  }, 30);
  const LW = 92;
  const row = (lbl, val) => {
    if (!val || (Array.isArray(val) && !val.length)) return;
    ctx.block(() => {
      const top = ctx.y;
      ctx.text(lbl, M, top, { size: 9.3, color: C.muted });
      if (Array.isArray(val)) {
        ctx.y = top;
        for (const b of val) {
          const y0 = ctx.y;
          ctx.text('–', M + LW, y0, { size: compact ? 9.6 : 10 });
          ctx.para(b, M + LW + 10, full - LW - 10, { size: compact ? 9.6 : 10, lh: compact ? 11.8 : 12.8 });
        }
      } else { ctx.y = top; ctx.para(val, M + LW, full - LW, { size: compact ? 9.6 : 10, lh: compact ? 11.8 : 12.8 }); }
      ctx.y = Math.max(ctx.y, top + 12) + (compact ? 1.8 : 3.5);
    }, 24);
  };

  // čísla a data
  const issued = d.finalizedAt ? isoOf(d.finalizedAt) : new Date().toISOString().slice(0, 10);
  const cols = [['Číslo zprávy', d.no || '—'], ['Datum vystavení zprávy', fmtDate(parseIso(issued))], ['Datum provedení čištění a kontroly', fmtDate(parseIso(d.date))]];
  const cw = full / 3, top0 = ctx.y;
  cols.forEach(([l, v], i) => { ctx.text(l, M + i * cw, top0, { size: 7.8, color: C.muted }); ctx.text(v, M + i * cw, top0 + 10, { font: ctx.f.b, size: 10.5 }); });
  ctx.y = top0 + 28;

  // údaje o oprávněné osobě, objednateli a objektu
  sec('ÚDAJE O OPRÁVNĚNÉ OSOBĚ A OBJEDNATELI');
  const f = s.firma;
  legal('Název, sídlo a IČ právnické nebo podnikající fyzické osoby, jméno a příjmení oprávněné osoby nebo jejího zástupce, provádějící čištění a kontrolu spalinové cesty',
    [f.jmeno, f.adresa, `IČO ${f.ico}`, f.zastupce ? `odpovědný zástupce: ${f.zastupce}` : ''].filter(Boolean).join(', '));
  const a = object?.address || {};
  const part = (site.part ?? object?.part ?? '').trim();
  const addr = [a.street, [a.zip, a.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const objAddr = [part ? `${a.street} – ${part}` : a.street, [a.zip, a.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  legal('Název, sídlo a IČ, případně jméno a příjmení objednatele', [displayName(customer), customer.billingAddress || addr, customer.ico ? `IČO ${customer.ico}` : ''].filter(Boolean).join(', '));
  if (site.owner?.trim()) legal('Název, sídlo a IČ, případně jméno a příjmení vlastníka objektu', site.owner.trim(), ' **)');
  if (site.place?.trim()) legal('Název, sídlo a IČ právnické nebo podnikající fyzické osoby, případně jméno a příjmení fyzické osoby, u které bylo provedeno čištění a kontrola spalinové cesty', site.place.trim(), ' **)');
  legal('Adresa objektu, ve kterém bylo provedeno čištění a kontrola spalinové cesty', objAddr);

  // specifikace
  ctx.block(() => sec('SPECIFIKACE SPALINOVÉ CESTY, U KTERÉ BYLO PROVEDENO ČIŠTĚNÍ A KONTROLA, VČETNĚ DRUHU PALIVA A DRUHU, TYPU, PROVEDENÍ A VÝKONU PŘIPOJENÉHO SPOTŘEBIČE PALIV'), 120);
  row('Objekt', objectLine(site));
  d.chimneys.forEach((k, i) => {
    if (many) ctx.block(() => { ctx.y += 3; ctx.text(`${i + 1}. komín – ${chimneyTitle(k)}`, M, ctx.y, { font: ctx.f.b, size: 10, color: C.bronze }); ctx.y += 14; }, 90);
    k.appliances.forEach((ap, ai) => {
      const nn = k.appliances.length > 1 ? ` ${ai + 1}` : '';
      row(`Umístění${nn}`, placeTxt(ap));
      row(`Spotřebič${nn}`, applianceLine(k, ap));
      row(`Kouřovod${nn}`, flueLine(ap, k));
    });
    row('Komín', chimneyBullets(k, site));
    row('Přívod vzduchu', airLine(k));
    row('Přístup', accessBullets(k));
  });
  if (site.hidden !== false) ctx.block(() => { ctx.y += 2; ctx.para(HIDDEN_PARTS_TEXT, M, full, { size: compact ? 8 : 8.5, color: C.muted, lh: compact ? 9.8 : 10.8 }); ctx.y += compact ? 2 : 4; }, 30);

  // zjištění
  if (breakFindings) ctx.page();
  ctx.block(() => sec('ZJIŠTĚNÍ PŘI ČIŠTĚNÍ A KONTROLE'), 80);
  const per = (fn) => (many ? d.chimneys.map((k, i) => `${i + 1}. komín: ${fn(k)}`).join('\n') : fn(d.chimneys[0]));
  legal('Číslo zprávy o revizi spalinové cesty (je-li k dispozici)', per((k) => (k.revisionMissing || !k.revisionNo ? 'nebyla předložena' : k.revisionNo)));
  legal('Zjištěné nedostatky, které byly odstraněny na místě', per((k) => {
    const t = [k.fixed.text.trim(), k.fixed.camera ? 'provedena prohlídka inspekční kamerou' : ''].filter(Boolean);
    return t.length ? `${cap1(t.join('; '))}.` : 'Nebyly zjištěny žádné nedostatky.';
  }));
  legal('Zjištěné nedostatky, které nebyly odstraněny na místě', per((k) => { const t = defectsText(k); return t.length ? `${cap1(t.join('; '))}.` : 'Nebyly zjištěny žádné nedostatky.'; }));
  const anyDef = d.chimneys.some((k) => defectsText(k).length);
  legal('Termín odstranění zjištěných nedostatků', anyDef ? per((k) => (defectsText(k).length ? deadlineTxt(k) : '—')) : '—');
  const nextTxt = (k) => { const x = parseIso(d.date); x.setMonth(x.getMonth() + intervalMonths(k, s)); return `${String(x.getMonth() + 1).padStart(2, '0')}/${x.getFullYear()}`; };
  const recs = d.chimneys.map((k, i) => [i, recsText(k)]).filter(([, r]) => r.length);
  if (recs.length) legal('Další doporučení z hlediska protipožární bezpečnosti a snížení rizika otravy (ČSN 73 4201)', recs.map(([i, r]) => `${many ? `${i + 1}. komín: ` : ''}${cap1(r.join('; '))}.`).join('\n'));

  if (s.dokumenty?.pristiKontrola !== false) legal('Příští kontrola spalinové cesty nejpozději', per(nextTxt));
  // závěr + razítko a podpis
  const same = d.chimneys.every((k) => k.conclusion === d.chimneys[0].conclusion);
  ctx.block(() => {
    ctx.y += 4;
    const top = ctx.y, h0 = same ? (compact ? 80 : 92) : 46 + d.chimneys.length * 15;
    // razítko s podpisem vcelku: pod nápisem, celé uvnitř rámečku (rámeček se případně trochu zvětší)
    const h = imgs.combined && imgs.stamp ? Math.max(h0, 22 + 64 + 8) : h0;
    ctx.rect(M, top, full, h, { color: C.soft });
    ctx.text('ZÁVĚR', M + 14, top + 9, { font: ctx.f.h, size: 11, color: C.bronze });
    ctx.text('Spalinová cesta z hlediska bezpečného provozu:', M + 14, top + 24, { font: ctx.f.s, size: 9.5 });
    let y = top + (compact ? 37 : 40);
    if (same) {
      for (const [v, t] of CONCL_ALL) {
        const on = d.chimneys[0].conclusion === v;
        ctx.text(t, M + 14, y, { font: on ? ctx.f.h : ctx.f.r, size: on ? 12.5 : 9.5, color: on ? C.ink : C.muted });
        if (!on) { const w = ctx.width(t, ctx.f.r, 9.5); ctx.line(M + 13, y + 5, M + 15 + w, { thickness: 0.9, color: C.muted }); }
        if (!on && v === 'nevyhovuje') ctx.text('*)', M + 17 + ctx.width(t, ctx.f.r, 9.5), y - 1, { size: 7, color: C.muted });
        y += on ? (compact ? 15 : 17) : (compact ? 11.5 : 13);
      }
    } else {
      d.chimneys.forEach((k, i) => { ctx.text(`${i + 1}. komín – ${(CONCL_ALL.find(([v]) => v === k.conclusion) || [, '—'])[1]}`, M + 14, y, { font: ctx.f.h, size: 11 }); y += 15; });
    }
    ctx.text('Podpis a razítko oprávněné osoby:', W - M - 165, top + 9, { font: ctx.f.s, size: 8.5 });
    if (imgs.combined && imgs.stamp) stampAndSign(ctx, W - M - 160, top + 22, imgs, '', { below: true, maxH: 64 });
    else stampAndSign(ctx, W - M - 160, top + 22, imgs, '');
    ctx.y = top + h + 6;
  }, 20);

  // poznámky a vysvětlivky
  const notes = [...(site.notes || []), site.noteText?.trim()].filter(Boolean);
  if (notes.length) ctx.block(() => { ctx.text('Poznámky:', M, ctx.y, { font: ctx.f.b, size: 9 }); ctx.y += 12; notes.forEach((t) => { ctx.text('–', M, ctx.y, { size: 9 }); ctx.para(t, M + 10, full - 10, { size: 9, lh: 11.5 }); }); ctx.y += 3; }, 20);
  const foot = [same ? '*) Nehodící se škrtne.' : '', site.owner?.trim() || site.place?.trim() ? '**) Uvede se pouze v případě, že údaje nejsou shodné s předchozími.' : '', 'Zpráva vydána v souladu s vyhláškou č. 34/2016 Sb., o čištění, kontrole a revizi spalinové cesty, příloha č. 3.'].filter(Boolean);
  ctx.block(() => {
    if (compact) { ctx.para(foot.join('  '), M, full, { size: 7.2, color: C.muted, lh: 8.8 }); ctx.y += 2; return; }
    foot.forEach((t) => { ctx.text(t, M, ctx.y, { size: 7.5, color: C.muted }); ctx.y += 9.5; }); ctx.y += 4;
  }, 10);
}
const cap1 = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);
const isoOf = (iso) => { const x = new Date(iso); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };

function footers(ctx, s, no) {
  const n = ctx.pages.length;
  ctx.pages.forEach((p, i) => {
    const y = 26;
    p.drawLine({ start: { x: M, y: y + 12 }, end: { x: W - M, y: y + 12 }, thickness: 0.6, color: C.line });
    p.drawText(clean(`${s.firma.znacka} · tel. ${s.firma.telefon} · ${s.firma.email}${s.firma.web ? ` · ${s.firma.web}` : ''}`), { x: M, y, size: 7.5, font: ctx.f.r, color: C.muted });
    const right = n > 1 ? `${no} · list ${i + 1} z ${n}` : no;
    p.drawText(clean(right), { x: W - M - ctx.f.r.widthOfTextAtSize(clean(right), 7.5), y, size: 7.5, font: ctx.f.r, color: C.muted });
  });
}

async function images(doc, d, s) {
  const emb = async (u) => (u ? doc.embedPng(dataUrlBytes(u)) : null);
  if (s.firma.razitkoSPodpisem) return { stamp: await emb(s.firma.razitkoSPodpisem), sign: null, combined: true, payer: await emb(d.signature) };
  return { stamp: await emb(s.firma.razitko), sign: await emb(s.firma.podpis), payer: await emb(d.signature) };
}

// ---------- Výchozí revize: protokol na formuláři revizního technika (stejná pole a pořadí jako jeho formulář) ----------
const addrOf = (o) => { const a = o?.address || {}; return [[a.street, o?.part].filter(Boolean).join(' – '), [a.zip, a.city].filter(Boolean).join(' ')].filter(Boolean).join(', '); };

// řádek formuláře: text, zaškrtávací políčka a vyplněné hodnoty (podtržené), zalamuje po slovech
function formLine(ctx, segs, { size = 10, lh = 19.5 } = {}) {
  let x = M;
  const maxX = W - M;
  const y0 = () => ctx.y;
  const put = (w) => { if (x > M && x + w > maxX) { ctx.y += lh; x = M; } };
  for (const sg of segs) {
    if (sg.box !== undefined) {
      const tw = ctx.width(sg.t, ctx.f.r, size), bw = size * 0.82;
      put(bw + 4 + tw);
      const by = y0() + 0.5;
      if (!ctx.dry) {
        ctx.p.drawRectangle({ x, y: H - by - bw, width: bw, height: bw, borderColor: C.ink, borderWidth: 0.9 });
        if (sg.box) {
          ctx.p.drawLine({ start: { x: x + 1.6, y: H - by - 1.6 }, end: { x: x + bw - 1.6, y: H - by - bw + 1.6 }, thickness: 1.4, color: C.ink });
          ctx.p.drawLine({ start: { x: x + bw - 1.6, y: H - by - 1.6 }, end: { x: x + 1.6, y: H - by - bw + 1.6 }, thickness: 1.4, color: C.ink });
        }
      }
      x += bw + 3;
      ctx.text(sg.t, x, y0(), { size, font: sg.box ? ctx.f.b : ctx.f.r });
      x += tw + 9;
    } else if (sg.v !== undefined) {
      const words = clean(String(sg.v || '').trim()).split(/\s+/).filter(Boolean);
      const min = sg.min ?? 60;
      if (!words.length) {
        const w = x + min > maxX && maxX - x >= 40 ? maxX - x : min; // prázdné pole: raději kratší linka na stejném řádku
        put(w); ctx.line(x, y0() + size + 1.5, x + w, { color: C.muted, thickness: 0.6 }); x += w + 6; continue;
      }
      let first = true, startX = null;
      for (const w of words) {
        const ww = ctx.width(w, ctx.f.s, size) + (first ? 0 : ctx.width(' ', ctx.f.s, size));
        if (x > M && x + ww > maxX) { if (startX !== null) ctx.line(startX, y0() + size + 1.5, x, { color: C.muted, thickness: 0.6 }); ctx.y += lh; x = M; startX = null; first = true; }
        if (startX === null) startX = x;
        ctx.text(first ? w : ` ${w}`, x, y0(), { size, font: ctx.f.s, color: C.ink });
        x += first ? ctx.width(w, ctx.f.s, size) : ww; first = false;
      }
      const endX = Math.max(x + 4, startX + Math.min(min, maxX - startX));
      ctx.line(startX, y0() + size + 1.5, endX, { color: C.muted, thickness: 0.6 });
      x = endX + 6;
    } else {
      const font = sg.bold ? ctx.f.b : ctx.f.r;
      for (const w of clean(sg.t).split(' ').filter(Boolean)) {
        const ww = ctx.width(w, font, size);
        put(ww);
        ctx.text(w, x, y0(), { size, font });
        x += ww + ctx.width(' ', font, size);
      }
      x += 2;
    }
  }
  ctx.y += lh;
}

function drawProtocol(ctx, d, customer, s, imgs, p, object) {
  const opt = (list, cur) => list.map((t) => ({ box: Array.isArray(cur) ? cur.includes(t) : cur === t, t }));
  const num = (v) => String(v ?? '').replace('.', ',');
  const fl = p.flue || {};
  // hlavička: nadpis formuláře vlevo, kdo zapsal vpravo
  const top = ctx.y;
  ctx.text('PROTOKOL – Revize spalinové cesty', M, top + 2, { font: ctx.f.h, size: 17 });
  const right = [[s.firma.znacka, ctx.f.b, 9], [`tel. ${s.firma.telefon} · IČO ${s.firma.ico}`, ctx.f.r, 8.5], [d.kind === 'zprava' ? `ke zprávě o kontrole a čištění č. ${d.no || '—'}` : `protokol č. ${d.no || '—'}`, ctx.f.r, 8.5]];
  right.forEach(([t, font, size], i) => ctx.text(t, W - M - ctx.width(t, font, size), top + i * 11.5, { font, size, color: i ? C.muted : C.ink }));
  ctx.y = top + 36; ctx.line(M, ctx.y, W - M, { thickness: 1.6, color: C.bronze2 }); ctx.y += 12;

  const home = customer.objects?.[0];
  formLine(ctx, [{ t: 'Objednavatel:' }, { v: displayName(customer), min: 250 }, { t: 'Datum:' }, { v: fmtDate(parseIso(d.date)), min: 90 }]);
  formLine(ctx, [{ v: addrOf(home), min: W - 2 * M - 10 }]);
  formLine(ctx, [{ t: 'Tel:' }, { v: (customer.phones || []).filter(Boolean).join(', '), min: 170 }, { t: 'Email:' }, { v: customer.email || '', min: 180 }]);
  formLine(ctx, [{ t: 'Adresa kontrolovaného objektu:' }, { v: addrOf(object) + (p.chimneyLabel ? ` (${p.chimneyLabel})` : ''), min: 300 }]);
  ctx.y += 3;
  formLine(ctx, [{ t: 'Určení Revize:', bold: true }, ...PURPOSES.map(([v, l]) => ({ box: p.purpose === v, t: l }))]);
  formLine(ctx, [{ t: 'Údaje o spotřebiči: Značka/typ:' }, { v: p.brand, min: 190 }, { t: 'Výkon:' }, { v: num(p.kw), min: 50 }, { t: 'kW' }]);
  formLine(ctx, [{ t: 'Druh paliva:' }, { v: p.fuelText, min: 130 }, { t: 'Umístění spotřebiče/patro:' }, { v: p.placementText, min: 140 }]);
  formLine(ctx, [{ t: 'Specifikace kouřovodu:' }, ...opt(['ocelový', 'nerezový', 'plastový'], fl.material).map((o) => ({ ...o, t: o.t[0].toUpperCase() + o.t.slice(1) })), { box: fl.material === 'jiný', t: 'Jiný' }, { v: fl.material === 'jiný' ? fl.materialOther : '', min: 110 }]);
  formLine(ctx, [{ t: 'Průměr' }, { v: fl.diameterCm, min: 50 }, { t: 'cm v Délce' }, { v: num(fl.length), min: 50 }, { t: 'm Koleno' }, { v: elbowsText(fl.elbows) || '', min: 150 }]);
  formLine(ctx, [{ t: 'Stavební výška:' }, { v: num(p.buildHeight), min: 50 }, { t: 'm, Účinná výška:' }, { v: num(p.effHeight), min: 50 }, { t: 'm, Průměr vložky:' }, { v: p.linerDiameterCm, min: 50 }, { t: 'cm.' }]);
  formLine(ctx, [{ t: 'Vložka:' }, ...opt(P_LINERS, p.liner)]);
  formLine(ctx, [{ t: 'Čištění komína se provádí:' }, ...opt(CLEANING, p.cleaning)]);
  formLine(ctx, [{ t: 'Vybírací otvor je umístěn:' }, { v: p.openingPlace, min: 300 }]);
  formLine(ctx, [{ t: 'Komín je po celé délce:' }, { box: !!p.plastered, t: 'omítnutý' }, { box: !p.plastered, t: 'není, kde:' }, { v: p.plastered ? '' : p.plasteredWhere, min: 200 }]);
  formLine(ctx, [{ t: 'Výrobce komína, komponentů či vložek:' }, { v: p.manufacturer, min: 250 }]);
  formLine(ctx, [{ t: 'Zhotovitel konstrukce spalinové cesty:' }, { box: p.contractor === 'svépomocí', t: 'svépomocí' }, { box: p.contractor === 'firma', t: 'firma:' }, { v: p.contractor === 'firma' ? p.contractorName : '', min: 150 }]);
  formLine(ctx, [{ t: 'Popis stavby:' }, { v: p.building, min: 140 }, { t: 'Typ střechy:' }, ...opt(['sedlová', 'valbová'], p.roof), { box: p.roof === 'jiná', t: 'jiná:' }, { v: p.roof === 'jiná' ? p.roofOther : '', min: 70 }]);
  formLine(ctx, [{ t: 'Je komínové těleso v bezpečné vzdálenosti (5 cm) od spalných konstrukcí?' }, { box: !!p.safeDistance, t: 'ano' }, { box: !p.safeDistance, t: 'NENÍ, kde:' }, { v: p.safeDistance ? '' : p.safeDistanceWhere, min: 160 }]);
  formLine(ctx, [{ t: 'Přívod vzduchu pro spotřebič je zajištěn z:' }, { v: p.airSupply, min: 250 }]);
  formLine(ctx, [{ t: 'Je v prostoru spotřebiče nainstalován další ventilátor:' }, { box: !!p.fan, t: 'ano, jaký/kde:' }, { v: p.fan ? p.fanWhat : '', min: 110 }, { box: !p.fan, t: 'ne' }]);
  const defects = protocolDefects(p);
  formLine(ctx, [{ t: 'Zjištěné závady, které nebyly odstraněny na místě:' }, { v: defects.length ? defects.join('; ') : 'žádné', min: 200 }]);
  ctx.y += 8;
  ctx.para(consentText(s, d.payment?.method), M, W - 2 * M, { size: 9.5, lh: 12.5 });
  ctx.y += 10;
  // Zapsal (razítko s podpisem) a podpis objednavatele
  const st = ctx.y;
  ctx.text('Zapsal:', M, st, { font: ctx.f.b, size: 10 });
  const bottom = stampAndSign(ctx, M + 40, st + 4, imgs, '', { below: true, maxH: 70 }) || st + 64;
  ctx.text('Podpis objednavatele:', W - M - 230, st, { font: ctx.f.b, size: 10 });
  const sig = imgs.protocolSign;
  if (sig) { const h = 42, w = Math.min(190, h * sig.width / sig.height); ctx.image(sig, W - M - 200, st + 14, w, w * sig.height / sig.width); }
  ctx.line(W - M - 210, st + 62, W - M, { color: C.muted });
  ctx.text(displayName(customer), W - M - 105 - ctx.width(displayName(customer), ctx.f.r, 7.5) / 2, st + 65, { size: 7.5, color: C.muted });
  ctx.y = Math.max(bottom, st + 80);
}

async function protocolImages(doc, d, s) {
  const imgs = await images(doc, d, s);
  imgs.protocolSign = d.protocolSignature ? await doc.embedPng(dataUrlBytes(d.protocolSignature)) : null;
  return imgs;
}

// Pro revizního technika: protokol + fotodokumentace
export async function buildProtocolPdf(d, customer, s, { photos = true } = {}) {
  const object = customer.objects.find((o) => o.id === d.objectId) || customer.objects[0];
  const { doc, f } = await setup(`Protokol – revize spalinové cesty ${d.no || ''}`);
  const imgs = await protocolImages(doc, d, s);
  const ctx = new Ctx(doc, f, null);
  ctx.page();
  drawProtocol(ctx, d, customer, s, imgs, effectiveProtocol(d), object);
  if (photos) await photoPages(ctx, doc, d.photos || []);
  footers(ctx, s, d.no || '');
  return new Blob([await doc.save()], { type: 'application/pdf' });
}

export async function buildVisitPdf(d, customer, s) {
  const object = customer.objects.find((o) => o.id === d.objectId) || customer.objects[0];
  if (d.kind === 'protokol') {
    // nový komín: zákazník dostane kopii protokolu a příjmový doklad (technik protokol s fotkami zvlášť)
    const { doc, f, logo } = await setup(`Výchozí revize ${d.no}`);
    const imgs = await protocolImages(doc, d, s);
    const ctx = new Ctx(doc, f, null);
    ctx.page();
    drawProtocol(ctx, d, customer, s, imgs, effectiveProtocol(d), object);
    ctx.header = (c) => drawHeader(c, { logo, title: 'PŘÍJMOVÝ\nPOKLADNÍ DOKLAD', sub: s.firma.dph, no: { label: 'DOKLAD Č.', value: d.no }, date: fmtDate(parseIso(d.date)) });
    ctx.page();
    parties(ctx, s, customer, object);
    ctx.sectionTitle('POLOŽKY');
    receipt(ctx, d, customer, s, imgs.payer, imgs, true);
    footers(ctx, s, d.no);
    return new Blob([await doc.save()], { type: 'application/pdf' });
  }
  if (d.kind === 'zprava') {
    const sep = !!s.dokumenty?.dokladZvlast;
    // víc komínů: 1. list = údaje a popis komínů, 2. list = zjištění, závěr a pod ním doklad (vyvážené, max. 2 listy)
    if (d.chimneys.length > 1) {
      const s2 = { ...s, dokumenty: { ...s.dokumenty, dokladZvlast: false } };
      for (const compact of [false, true]) {
        const v = await renderVisit(d, customer, s2, object, true, compact);
        if (v.pages === 2) return v.blob;
      }
    }
    // jeden komín: zpráva na jeden list, doklad zvlášť na druhý
    const c = await renderVisit(d, customer, s, object, false, !sep);
    if (c.pages === (sep ? 2 : 1)) return c.blob;
    if (sep) {
      const c2 = await renderVisit(d, customer, s, object, false, true);
      if (c2.pages === 2) return c2.blob;
      // nevejde-li se zpráva na 1 list: raději 2 listy celkem (doklad pod závěrem na 2. listu) než 3
      const s2 = { ...s, dokumenty: { ...s.dokumenty, dokladZvlast: false } };
      const c3 = await renderVisit(d, customer, s2, object, false, true);
      if (c3.pages === 2) return c3.blob;
      const c4 = await renderVisit(d, customer, s2, object, true, true);
      if (c4.pages === 2) return c4.blob;
    }
    // zkusit bez zalomení; když je víc stran, zalomit před „Zjištění“ (jako vzor: 1. strana popis, 2. strana výsledek)
    const a = await renderVisit(d, customer, s, object, false);
    if (a.pages === 1 || sep) return a.blob;
    const b = await renderVisit(d, customer, s, object, true);
    return b.pages <= a.pages ? b.blob : a.blob;
  }
  return (await renderVisit(d, customer, s, object, false)).blob;
}

async function renderVisit(d, customer, s, object, breakFindings, compact = false) {
  const separateReceipt = d.kind === 'zprava' && !!s.dokumenty?.dokladZvlast;
  const isReport = d.kind !== 'doklad';
  const title = isReport ? `Zpráva ${d.no}` : `Doklad ${d.no}`;
  const { doc, f, logo } = await setup(title);
  const imgs = await images(doc, d, s);
  const header = (ctx, cont) => drawHeader(ctx, {
    logo, cont,
    title: isReport ? 'ZPRÁVA O PROVEDENÍ ČIŠTĚNÍ\nA KONTROLY SPALINOVÉ CESTY' : 'PŘÍJMOVÝ\nPOKLADNÍ DOKLAD',
    sub: isReport ? 'dle vyhlášky č. 34/2016 Sb., příloha č. 3' : s.firma.dph,
    no: { label: isReport ? 'ZPRÁVA Č.' : 'DOKLAD Č.', value: d.no }, date: fmtDate(parseIso(d.date)),
    contact: isReport ? s.firma : null,
  });
  const ctx = new Ctx(doc, f, header);
  ctx.page();
  if (!isReport) parties(ctx, s, customer, null);
  if (isReport) {
    reportBody(ctx, d, customer, object, s, imgs, { breakFindings, compact });
    // platební část jen na poslední straně, ukotvená dole (pod ✂); volitelně vždy na samostatném listu
    const y0 = ctx.y; ctx.dry = true; receipt(ctx, d, customer, s, imgs.payer, imgs, false); const h = ctx.y - y0; ctx.y = y0; ctx.dry = false;
    const bottom = H - M - 22;
    if (separateReceipt) {
      // samostatný list jen s platbou – vlastní hlavička (bez nadpisu zprávy)
      ctx.header = (c) => drawHeader(c, { logo, title: 'PŘÍJMOVÝ\nPOKLADNÍ DOKLAD', sub: s.firma.dph, contact: { ...s.firma, noQr: true } });
      ctx.page();
      const cols = [['Číslo dokladu', d.no], ['Datum', fmtDate(parseIso(d.date))], ['K zprávě o čištění a kontrole spalinové cesty', `č. ${d.no}`]];
      const cw = (W - 2 * M) / 3, t0 = ctx.y;
      cols.forEach(([l, v], i) => { ctx.text(l, M + i * cw, t0, { size: 7.8, color: C.muted }); ctx.text(v, M + i * cw, t0 + 10, { font: ctx.f.b, size: 10.5 }); });
      ctx.y = t0 + 30; ctx.line(M, ctx.y, W - M); ctx.y += 10;
      receipt(ctx, d, customer, s, imgs.payer, imgs, true);
    } else {
      if (ctx.y + h > bottom) ctx.page();
      ctx.y = Math.max(ctx.y, bottom - h);
      receipt(ctx, d, customer, s, imgs.payer, imgs, false);
    }
  } else {
    ctx.sectionTitle('POLOŽKY');
    receipt(ctx, d, customer, s, imgs.payer, imgs, true);
  }
  footers(ctx, s, d.no);
  const bytes = await doc.save();
  return { blob: new Blob([bytes], { type: 'application/pdf' }), pages: ctx.pages.length };
}

export function pdfFileName(d, customerName) {
  const safe = (t) => String(t).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  return `${{ doklad: 'Doklad', protokol: 'Protokol-revize' }[d.kind] || 'Zprava'}-${safe(d.no)}-${safe(customerName)}.pdf`;
}

// ---------- Faktura a cenová nabídka ----------
import qrcode from '../vendor/qrcode.mjs';
import { spdString } from './payment.js';
import { offerTotals, customerUnitPrice } from './finance.js';

function drawQr(ctx, text, x, y, size) {
  const qr = qrcode(0, 'M'); qr.addData(text); qr.make();
  const n = qr.getModuleCount(); const cell = size / n;
  ctx.rect(x - 4, y - 4, size + 8, size + 8, { color: C.white });
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) ctx.rect(x + c * cell, y + r * cell, cell + 0.15, cell + 0.15, { color: C.ink });
}

function boxes(ctx, s, customer, rightTitle, extraRight = []) {
  const colW = (W - 2 * M - 14) / 2;
  const top = ctx.y;
  const left = [[s.firma.jmeno, ctx.f.b, 10.5], [s.firma.adresa], [`IČO: ${s.firma.ico} · ${s.firma.dph}`], [`tel. ${s.firma.telefon} · ${s.firma.email}`]];
  const a = customer.objects?.[0]?.address || {};
  const right = [[displayName(customer), ctx.f.b, 10.5], ...(a.street ? [[[a.street, [a.zip, a.city].filter(Boolean).join(' ')].filter(Boolean).join(', ')]] : []), ...(customer.ico ? [[`IČO: ${customer.ico}`]] : []), ...(customer.email ? [[customer.email]] : []), ...extraRight];
  const draw = (x, title, rows, fill) => {
    ctx.y = top + 8;
    const h0 = ctx.y;
    ctx.text(title, x + 10, ctx.y, { font: ctx.f.b, size: 7.5, color: C.bronze }); ctx.y += 12;
    for (const [t, font = ctx.f.r, size = 9.5] of rows) ctx.para(t, x + 10, colW - 20, { font, size, lh: size * 1.32 });
    return ctx.y + 8 - h0 + 8;
  };
  ctx.dry = true; const h1 = draw(M, 'DODAVATEL', left); const h2 = draw(M + colW + 14, rightTitle, right); ctx.dry = false;
  const h = Math.max(h1, h2);
  ctx.rect(M, top, colW, h, { color: C.soft });
  if (!ctx.dry) ctx.p.drawRectangle({ x: M + colW + 14, y: H - top - h, width: colW, height: h, borderColor: C.line, borderWidth: 1.2 });
  draw(M, 'DODAVATEL', left); draw(M + colW + 14, rightTitle, right);
  ctx.y = top + h + 12;
}

function table(ctx, head, rows, groups) {
  const cols = [W - 2 * M - 270, 70, 90, 110];
  const xs = [M, M + cols[0], M + cols[0] + cols[1], M + cols[0] + cols[1] + cols[2]];
  ctx.rect(M, ctx.y, W - 2 * M, 18, { color: C.bronze2 });
  head.forEach((h, i) => {
    const x = i === 0 ? xs[0] + 8 : xs[i] + cols[i] - 8 - ctx.width(h, ctx.f.b, 7.5);
    ctx.text(h, x, ctx.y + 5, { font: ctx.f.b, size: 7.5, color: C.white });
  });
  ctx.y += 22;
  const drawRow = (r) => {
    const top = ctx.y;
    ctx.para(r[0], xs[0] + 8, cols[0] - 12, { size: 9.5, lh: 12 });
    if (r.sub) ctx.para(r.sub, xs[0] + 8, cols[0] - 12, { size: 8, color: C.muted, lh: 10 });
    [r[1], r[2], r[3]].forEach((t, j) => { const i = j + 1; ctx.text(t, xs[i] + cols[i] - 8 - ctx.width(t, i === 3 ? ctx.f.b : ctx.f.r, 9.5), top, { size: 9.5, font: i === 3 ? ctx.f.b : ctx.f.r, color: i === 3 ? C.ink : C.muted }); });
    ctx.y = Math.max(ctx.y, top + 12) + 3;
    ctx.line(M, ctx.y, W - M, { thickness: 0.5 }); ctx.y += 4;
  };
  if (groups) for (const g of groups) { if (!g.rows.length) continue; ctx.text(g.title, M + 8, ctx.y, { font: ctx.f.b, size: 7.5, color: C.bronze }); ctx.y += 12; g.rows.forEach(drawRow); }
  else rows.forEach(drawRow);
}

const kc = (n) => `${Math.round(n).toLocaleString('cs-CZ').replace(/ /g, ' ')} Kč`;
const kcu = (n) => `${Number(n).toLocaleString('cs-CZ', { maximumFractionDigits: 2 }).replace(/ /g, ' ')} Kč`;

export async function buildInvoicePdf(inv, customer, s, docs = []) {
  const { doc, f, logo } = await setup(`Faktura ${inv.no}`);
  const imgs = await images(doc, {}, s);
  const header = (ctx, cont) => drawHeader(ctx, { logo, cont, title: 'FAKTURA', sub: s.firma.dph, no: { label: 'FAKTURA Č.', value: inv.no }, date: fmtDate(parseIso(inv.date)) });
  const ctx = new Ctx(doc, f, header);
  ctx.page();
  boxes(ctx, s, customer, 'ODBĚRATEL');
  // údaje
  const facts = [['Datum vystavení', fmtDate(parseIso(inv.date))], ['Datum splatnosti', fmtDate(parseIso(inv.due))], ['Variabilní symbol', inv.vs], ['Forma úhrady', 'převodem'], ['K úhradě', kc(inv.total)]];
  const fw = (W - 2 * M) / 5;
  if (!ctx.dry) ctx.p.drawRectangle({ x: M, y: H - ctx.y - 34, width: W - 2 * M, height: 34, borderColor: C.line, borderWidth: 1.2 });
  ctx.rect(M + fw * 4, ctx.y, fw, 34, { color: C.soft });
  facts.forEach(([l, v], i) => { ctx.text(l.toUpperCase(), M + fw * i + 8, ctx.y + 6, { font: ctx.f.b, size: 6.5, color: C.bronze }); ctx.text(v, M + fw * i + 8, ctx.y + 17, { font: ctx.f.b, size: 10 }); });
  ctx.y += 46;
  table(ctx, ['OZNAČENÍ DODÁVKY', 'POČET', 'CENA / J.', 'CELKEM'], inv.items.map((i) => Object.assign([i.label, `${String(i.qty).replace('.', ',')} ${i.unit || 'ks'}`, kcu(i.price), kc((Number(i.qty) || 0) * (Number(i.price) || 0))], { sub: i.sub || '' })));
  ctx.y += 8;
  // QR a platba
  const top = ctx.y;
  const spd = spdString({ account: s.firma.ucet, amount: inv.total, vs: inv.vs, message: `Faktura ${inv.no}` });
  ctx.rect(M, top, 300, 108, { color: C.soft });
  if (spd) { drawQr(ctx, spd, M + 12, top + 12, 78); ctx.text('QR Platba', M + 30, top + 94, { font: ctx.f.b, size: 7.5, color: C.muted }); }
  const px = M + (spd ? 104 : 12);
  ctx.text('PLATEBNÍ ÚDAJE', px, top + 12, { font: ctx.f.b, size: 7.5, color: C.bronze });
  ctx.text(`Číslo účtu: ${s.firma.ucet || 'doplň v Nastavení → Firma a já'}`, px, top + 26, { size: 9.5, font: ctx.f.s });
  ctx.text(`Variabilní symbol: ${inv.vs}`, px, top + 40, { size: 9.5, font: ctx.f.s });
  ctx.text('Způsob platby: převodem', px, top + 54, { size: 9.5 });
  if (spd) { ctx.text('Naskenujte QR kód v bankovní aplikaci –', px, top + 72, { size: 8, color: C.muted }); ctx.text('částka, účet i VS se vyplní samy.', px, top + 82, { size: 8, color: C.muted }); }
  const tl = 'Celkem k úhradě';
  ctx.text(tl, W - M - ctx.width(tl, ctx.f.b, 10.5), top + 24, { font: ctx.f.b, size: 10.5 });
  ctx.text(kc(inv.total), W - M - ctx.width(kc(inv.total), ctx.f.h, 24), top + 40, { font: ctx.f.h, size: 24, color: C.bronze });
  const dl = `splatnost do ${fmtDate(parseIso(inv.due))}`;
  ctx.text(dl, W - M - ctx.width(dl, ctx.f.r, 8.5), top + 72, { size: 8.5, color: C.muted });
  ctx.y = top + 122;
  const nos = docs.map((d) => d.no);
  const allDoklad = docs.length && docs.every((d) => d.kind === 'doklad');
  const txt = inv.note || (nos.length ? `Fakturuji Vám za provedené ${allDoklad ? 'kominické práce' : 'kontroly a čištění spalinových cest'}. ${nos.length === 1 ? `${allDoklad ? 'Doklad' : 'Zpráva'} č. ${nos[0]} je přiložen${allDoklad ? '' : 'a'}` : `Dokumenty č. ${nos.join(', ')} jsou přiloženy`} k této faktuře. Dodavatel není plátcem DPH.` : 'Dodavatel není plátcem DPH.');
  ctx.para(txt, M, W - 2 * M, { size: 9.5, color: C.muted });
  const sy = H - M - 120;
  ctx.y = Math.max(ctx.y + 10, sy);
  ctx.text('Fyzická osoba zapsaná v živnostenském rejstříku.', M, ctx.y + 30, { size: 8.5, color: C.muted });
  ctx.text('Děkuji za důvěru a těším se na další spolupráci.', M, ctx.y + 42, { size: 8.5, color: C.muted });
  stampAndSign(ctx, W - M - 150, ctx.y, imgs, `vystavil: ${s.firma.jmeno.split('–')[0].trim()}`);
  footers(ctx, s, inv.no);
  return new Blob([await doc.save()], { type: 'application/pdf' });
}

export async function buildOfferPdf(o, customer, s) {
  const { doc, f, logo } = await setup(`Cenová nabídka ${o.no}`);
  const imgs = await images(doc, {}, s);
  const header = (ctx, cont) => drawHeader(ctx, { logo, cont, title: 'CENOVÁ NABÍDKA', sub: s.firma.slogan, no: { label: 'NABÍDKA Č.', value: o.no }, date: fmtDate(parseIso(o.date)) });
  const ctx = new Ctx(doc, f, header);
  ctx.page();
  boxes(ctx, s, customer, 'PRO', [[`platnost do ${fmtDate(parseIso(o.validUntil))}`, ctx.f.b, 9.5]]);
  ctx.text('PŘEDMĚT NABÍDKY', M, ctx.y, { font: ctx.f.b, size: 7.5, color: C.bronze }); ctx.y += 11;
  ctx.para(o.subject || 'Kominické práce', M, W - 2 * M, { font: ctx.f.h, size: 15, lh: 19 });
  if (o.description) { ctx.y += 2; ctx.para(o.description, M, W - 2 * M, { size: 9.5, color: C.muted, lh: 12.5 }); }
  ctx.y += 10;
  const grp = (g, title) => ({ title, rows: o.items.filter((i) => i.group === g).map((i) => { const up = customerUnitPrice(o, i); return [i.label, `${String(i.qty).replace('.', ',')} ${i.unit || 'ks'}`, i.unit === 'paušál' ? 'paušál' : kcu(up), kc(Math.round((Number(i.qty) || 0) * up))]; }) });
  table(ctx, ['POLOŽKA', 'MNOŽSTVÍ', 'CENA / J.', 'CELKEM'], null, [grp('prace', 'PRÁCE'), grp('material', 'MATERIÁL'), grp('doprava', 'DOPRAVA')]);
  const t = offerTotals(o);
  ctx.y += 4;
  const tl = 'Celková cena';
  ctx.text(tl, W - M - 120 - ctx.width(tl, ctx.f.b, 10.5), ctx.y + 8, { font: ctx.f.b, size: 10.5 });
  ctx.text(kc(t.total), W - M - ctx.width(kc(t.total), ctx.f.h, 20), ctx.y, { font: ctx.f.h, size: 20, color: C.bronze });
  ctx.y += 26;
  const nd = `${s.firma.dph} · cena je konečná`;
  ctx.text(nd, W - M - ctx.width(nd, ctx.f.r, 8), ctx.y, { size: 8, color: C.muted });
  ctx.y += 16;
  if (o.photos?.length) {
    ctx.block(() => {
      ctx.text('FOTODOKUMENTACE', M, ctx.y, { font: ctx.f.b, size: 7.5, color: C.bronze }); ctx.y += 12;
      ctx.y += 100;
    }, 0);
    ctx.y -= 100;
    const pw = (W - 2 * M - 20) / 3;
    for (let i = 0; i < Math.min(3, o.photos.length); i++) {
      try {
        const bytes = dataUrlBytes(o.photos[i]);
        const img = o.photos[i].startsWith('data:image/png') ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
        const h = Math.min(92, pw * img.height / img.width); const w = h * img.width / img.height;
        ctx.image(img, M + i * (pw + 10) + (pw - w) / 2, ctx.y, w, h);
      } catch { /* nepodporovaný formát fotky */ }
    }
    ctx.y += 104;
  }
  const sy = Math.max(ctx.y + 10, H - M - 100);
  ctx.y = sy;
  ctx.para(o.terms || 'Termín realizace po dohodě, zpravidla do 3 týdnů od přijetí nabídky. Nabídku stačí potvrdit telefonicky, SMS nebo e-mailem. Rád zodpovím jakékoli dotazy.', M, 300, { size: 8.5, color: C.muted, lh: 11.5 });
  stampAndSign(ctx, W - M - 150, sy - 8, imgs, s.firma.jmeno.split('–')[0].trim());
  footers(ctx, s, o.no);
  return new Blob([await doc.save()], { type: 'application/pdf' });
}
