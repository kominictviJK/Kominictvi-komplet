// Odeslání dokumentu: nabídka Sdílet iPadu (WhatsApp, Mail, Tisk…)
import { settings } from './settings.js';
import { salutation, displayName } from './customers.js';
import { pdfFileName } from './pdf.js';
import { fmtDate, parseIso, toast, modal, html } from './ui.js';
import { hasHelper, sendEmail } from './google.js';
import { nextCheck } from './lhuty.js';

export function podpis() {
  const f = settings().firma;
  return `${f.znacka}, tel. ${f.telefon}`;
}

// Text k zaslané zprávě (text č. 8 z knihy aplikace)
export function reportMessage(doc, customer) {
  if (doc.kind === 'protokol') {
    return `${salutation(customer)} v příloze posílám kopii protokolu k výchozí revizi spalinové cesty a příjmový doklad č. ${doc.no}. Podklady předávám reviznímu technikovi, který Vám revizní zprávu vystaví a zašle. Děkuji za důvěru, ${podpis()}`;
  }
  if (doc.kind === 'doklad') {
    return `${salutation(customer)} v příloze posílám příjmový doklad č. ${doc.no} ze dne ${fmtDate(parseIso(doc.date))}. Děkuji za důvěru, ${podpis()}`;
  }
  const obj = customer.objects.find((o) => o.id === doc.objectId) || customer.objects[0];
  const nexts = (obj?.chimneys || []).map(nextCheck).filter(Boolean).sort((a, b) => a - b);
  const when = nexts[0] ? `v ${MONTH_LOC[nexts[0].getMonth()]} ${nexts[0].getFullYear()}` : '';
  return `${salutation(customer)} v příloze posílám zprávu o provedení kontroly a čištění spalinové cesty č. ${doc.no}. Zprávu si prosím uschovejte, může ji po Vás chtít například pojišťovna.${doc.revize ? ' Podklady k výchozí revizi předávám reviznímu technikovi, který Vám revizní zprávu vystaví a zašle.' : ''}${when ? ` Příští kontrola Vás čeká ${when}, včas se Vám ozvu.` : ''} Děkuji za důvěru, ${podpis()}`;
}

export function reportSubject(doc) {
  if (doc.kind === 'protokol') return `Výchozí revize spalinové cesty – protokol a doklad č. ${doc.no}`;
  return doc.kind === 'doklad' ? `Příjmový doklad č. ${doc.no}` : `Zpráva o kontrole a čištění komínu č. ${doc.no}`;
}

export function pdfFile(doc, customer) {
  return new File([doc.pdf], pdfFileName(doc, displayName(customer)), { type: 'application/pdf' });
}

// how: 'whatsapp' | 'email' | 'tisk' – všechno jde přes nabídku Sdílet; text se přiloží, kde to aplikace umí
export async function shareDocument(doc, customer, how = 'whatsapp') {
  const file = pdfFile(doc, customer);
  if (how === 'email' && hasHelper() && customer.email) {
    try { return await emailDirect({ to: customer.email, subject: reportSubject(doc), text: reportMessage(doc, customer), files: [file] }); } catch (e) { toast(`${e.message} – otevírám Sdílet`); }
  }
  const data = { files: [file] };
  if (how !== 'tisk') { data.text = reportMessage(doc, customer); data.title = reportSubject(doc); }
  if (navigator.canShare?.(data)) {
    try { await navigator.share(data); return true; } catch (e) { if (e.name === 'AbortError') return false; }
  }
  // záloha (např. počítač): otevřít PDF v nové kartě
  const url = URL.createObjectURL(doc.pdf);
  window.open(url, '_blank');
  if (how !== 'tisk') {
    try { await navigator.clipboard.writeText(reportMessage(doc, customer)); toast('PDF otevřeno, text zprávy je ve schránce'); } catch { toast('PDF otevřeno v nové kartě'); }
  }
  return true;
}

// E-mail rovnou z KominictviJK@gmail.com přes pomocníka Google
export async function emailDirect({ to, subject, text, files }) {
  const ok = await modal({
    title: 'Poslat e-mailem',
    body: String(html`<p>Komu: <b>${to}</b><br>Předmět: ${subject}</p><p class="sub">Odejde z ${settings().firma.email} s přílohou ${files.map((f) => f.name).join(', ')}.</p>`),
    actions: [{ label: 'Zrušit', value: false }, { label: 'Odeslat', value: true, kind: 'primary' }],
  });
  if (!ok) return false;
  toast('Odesílám…');
  await sendEmail({ to, subject, body: text, files });
  toast(`Odesláno na ${to}`);
  return true;
}

// Faktura, nabídka…: e-mailem (když má zákazník e-mail a je nastavený pomocník), jinak nabídka Sdílet
export async function sendOut({ files, text, title, customer }) {
  if (hasHelper() && customer?.email) {
    const how = await modal({ title, body: '<p class="sub">Jak poslat?</p>', actions: [{ label: 'Zrušit', value: null }, { label: 'Sdílet (WhatsApp, tisk…)', value: 'share' }, { label: `E-mailem na ${customer.email}`, value: 'email', kind: 'primary' }] });
    if (!how) return false;
    if (how === 'email') { try { return await emailDirect({ to: customer.email, subject: title, text, files }); } catch (e) { toast(e.message); return false; } }
  }
  const data = { files, text, title };
  if (navigator.canShare?.(data)) { try { await navigator.share(data); return true; } catch { return false; } }
  window.open(URL.createObjectURL(files[0]), '_blank');
  return false;
}

// Měsíce v 6. pádu („v říjnu 2027“)
export const MONTH_LOC = ['lednu', 'únoru', 'březnu', 'dubnu', 'květnu', 'červnu', 'červenci', 'srpnu', 'září', 'říjnu', 'listopadu', 'prosinci'];

// ---------- Napsat vlastní e-mail zákazníkovi (z karty) ----------
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
export function mailtoUrl(to, subject, body) {
  return `mailto:${encodeURIComponent(to || '')}?subject=${encodeURIComponent(subject || '')}&body=${encodeURIComponent(body || '')}`;
}
// Vrací { to, subject, body } když se e-mail odeslal / otevřel, jinak null
export async function composeEmail(customer, { subject = '', body = null } = {}) {
  const start = body ?? `${salutation(customer)}\n\n\n\nS pozdravem\n${podpis()}`;
  const helper = hasHelper();
  const read = (root) => ({
    to: root.querySelector('#m-to').value.trim(),
    subject: root.querySelector('#m-subj').value.trim(),
    body: root.querySelector('#m-body').value,
    files: [...(root.querySelector('#m-files')?.files || [])],
  });
  const res = await modal({
    title: 'Napsat e-mail',
    body: `
      <label class="field"><span>Komu</span><input id="m-to" type="email" inputmode="email" autocomplete="off" value="${esc(customer.email)}" placeholder="e-mail zákazníka"></label>
      <label class="field" style="margin-top:10px"><span>Předmět</span><input id="m-subj" value="${esc(subject)}" placeholder="např. Termín kontroly komínu"></label>
      <label class="field" style="margin-top:10px"><span>Text</span><textarea id="m-body" style="min-height:220px">${esc(start)}</textarea></label>
      ${helper ? `<label class="field" style="margin-top:10px"><span>Příloha (fotky, PDF – nepovinné)</span><input id="m-files" type="file" multiple accept="image/*,application/pdf"></label>
      <p class="sub" style="margin:8px 0 0">Odejde z ${esc(settings().firma.email)}.</p>` : '<p class="sub" style="margin:8px 0 0">Otevře se v aplikaci Mail, kde e-mail odešleš. (Přímé odesílání z aplikace jde po nastavení pomocníka Google.)</p>'}`,
    onOpen: (root) => {
      const t = root.querySelector('#m-body');
      const pos = start.indexOf('\n\n') + 2; // kurzor pod oslovení
      if (!root.querySelector('#m-to').value) root.querySelector('#m-to').focus();
      else { t.focus(); t.setSelectionRange(pos, pos); }
    },
    actions: [
      { label: 'Zrušit', value: null },
      ...(helper ? [{ label: 'Otevřít v Mailu', value: (r) => ({ ...read(r), how: 'mail' }) }] : []),
      { label: helper ? 'Odeslat' : 'Otevřít v Mailu', value: (r) => ({ ...read(r), how: helper ? 'send' : 'mail' }), kind: 'primary' },
    ],
  });
  if (!res) return null;
  if (!res.to || !/^\S+@\S+\.\S+$/.test(res.to)) { toast('Chybí nebo nesedí e-mailová adresa'); return composeEmail({ ...customer, email: res.to }, { subject: res.subject, body: res.body }); }
  if (res.how === 'send') {
    try {
      toast('Odesílám…');
      await sendEmail({ to: res.to, subject: res.subject || `${settings().firma.znacka}`, body: res.body, files: res.files });
      toast(`Odesláno na ${res.to}`);
      return { ...res, sent: true };
    } catch (e) {
      const again = await modal({ title: 'E-mail se nepodařilo odeslat', body: `<p>${esc(e.message)}</p><p class="sub">Třeba není signál. Můžeš ho otevřít v aplikaci Mail (přílohy tam přidáš ručně).</p>`, actions: [{ label: 'Zavřít', value: false }, { label: 'Otevřít v Mailu', value: true, kind: 'primary' }] });
      if (!again) return null;
      res.how = 'mail';
    }
  }
  location.href = mailtoUrl(res.to, res.subject, res.body);
  return { ...res, sent: false };
}

// ---------- Výchozí revize: podklady revizním technikovi ----------
export async function sendToTechnician(doc, customer, how = 'email') {
  const { effectiveProtocol, PURPOSES } = await import('./protocol.js');
  const { buildProtocolPdf } = await import('./pdf.js');
  const s = settings();
  const t = s.revize || {};
  if (!doc.protocolPdf) doc.protocolPdf = await buildProtocolPdf(doc, customer, s);
  const obj = customer.objects.find((o) => o.id === doc.objectId) || customer.objects[0];
  const a = obj?.address || {};
  const addr = [a.street, a.city].filter(Boolean).join(', ');
  const p = effectiveProtocol(doc);
  const purpose = (PURPOSES.find(([v]) => v === p.purpose) || [])[1] || '';
  const name = displayName(customer);
  const safe = (x) => String(x).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  const files = [new File([doc.protocolPdf], `Protokol-revize-${safe(doc.no)}-${safe(name)}.pdf`, { type: 'application/pdf' })];
  if (doc.kind === 'zprava' && doc.pdf) files.push(pdfFile(doc, customer));
  const subject = `Revize spalinové cesty – ${name}, ${addr}`;
  const text = `Dobrý den, posílám podklady k výchozí revizi spalinové cesty${purpose ? ` (${purpose})` : ''}: ${name}, ${addr}${customer.phones?.[0] ? `, tel. ${customer.phones[0]}` : ''}${customer.email ? `, e-mail ${customer.email}` : ''}. V příloze protokol podepsaný objednavatelem s fotodokumentací (${(doc.photos || []).length} fotek)${files.length > 1 ? ' a zpráva o kontrole a čištění' : ''}. Záloha ${Number(s.cenik.revize).toLocaleString('cs-CZ')} Kč ${doc.payment?.method === 'faktura' ? 'bude vyfakturována' : 'vybrána'}, doplatek ${Number(s.cenik.revizeDoplatek).toLocaleString('cs-CZ')} Kč fakturujete Vy. Děkuji, ${podpis()}`;
  if (how === 'email' && hasHelper() && t.email) {
    const ok = await emailDirect({ to: t.email, subject, text, files });
    return ok ? 'e-mail' : null;
  }
  const data = { files, text, title: subject };
  if (navigator.canShare?.(data)) {
    try { await navigator.share(data); return 'sdílení'; } catch (e) { if (e.name === 'AbortError') return null; }
  }
  window.open(URL.createObjectURL(doc.protocolPdf), '_blank');
  try { await navigator.clipboard.writeText(text); toast('Protokol otevřen, text pro technika je ve schránce'); } catch { toast('Protokol otevřen v nové kartě'); }
  return null;
}
