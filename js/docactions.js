// Akce s dokumenty návštěv: smazání omylem vytvořené, úprava vydané (stejné číslo), rozpracované koncepty
import { all, put, get, update, moveToTrash } from './db.js';
import { paymentTotal } from './payment.js';
import { displayName } from './customers.js';
import { syncDocument } from './trzby.js';
import { html, toast, modal, parseIso, fmtDate, fmtMoney } from './ui.js';

const KIND = { zprava: 'Zpráva', protokol: 'Protokol', doklad: 'Doklad' };
const STEP = { formular: 'formulář', platba: 'platba', podpis: 'podpis', hotovo: 'odeslání' };

// Všechny rozpracované (nedokončené) zprávy, nejnovější první
export async function openDrafts(customerId = null) {
  return (await all('documents'))
    .filter((d) => d.status === 'draft' && (!customerId || d.customerId === customerId))
    .sort((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || ''));
}
export const draftLabel = (d) => `${d.editing ? `Úprava ${KIND[d.kind].toLowerCase()} č. ${d.no}` : `${KIND[d.kind]}${d.no ? ` č. ${d.no}` : ''}`} · založeno ${fmtDate(parseIso((d.createdAt || d.date).slice(0, 10)))} · krok: ${STEP[d.step] || 'formulář'}`;

// Úprava už vytvořené zprávy se stejným číslem – otevře se znovu formulář, po dokončení se PDF vytvoří znovu
export async function reopenDoc(d) {
  if (d.invoiceId) {
    await modal({ title: 'Nejde upravit', body: String(html`<p>${KIND[d.kind]} ${d.no} je na faktuře ${d.invoiceNo || ''}. Použij „Opravit (storno + nový)“, nebo nejdřív stornuj fakturu.</p>`) });
    return false;
  }
  const ok = await modal({
    title: `Upravit ${KIND[d.kind].toLowerCase()} ${d.no}?`,
    body: String(html`<p>Otevře se znovu formulář. Číslo ${d.no} i datum provedení zůstanou, po dokončení se vytvoří nové PDF.</p>
      ${d.sent?.length ? html`<p><b>Zákazník už původní verzi dostal</b> – na konci mu pošli opravenou.</p>` : ''}
      <p class="sub">Dokud úpravu nedokončíš, je zpráva mezi rozpracovanými (Dnes nahoře). Úpravu jde i zrušit – vrátí se původní verze.</p>`),
    actions: [{ label: 'Zpět', value: false }, { label: 'Upravit', value: true, kind: 'primary' }],
  });
  if (!ok) return false;
  const orig = structuredClone(d);
  await put('documents', { ...d, status: 'draft', editing: { at: new Date().toISOString() }, editOrig: orig, step: d.kind === 'doklad' ? 'platba' : 'formular', updatedAt: new Date().toISOString() });
  return true;
}

// Zahodit rozpracovanou zprávu (u úpravy: vrátit původní verzi)
export async function discardDraft(d, name) {
  if (d.editing && d.editOrig) {
    const ok = await modal({ title: 'Zrušit úpravu?', body: String(html`<p>Vrátí se původní verze ${KIND[d.kind].toLowerCase()} ${d.no}, změny se zahodí.</p>`), actions: [{ label: 'Zpět', value: false }, { label: 'Zrušit úpravu', value: true, kind: 'danger' }] });
    if (!ok) return false;
    await put('documents', d.editOrig);
    toast('Vrácena původní verze');
    return true;
  }
  if (d.no) return deleteDoc(d, name); // číslo už je přidělené – hlídat číselnou řadu
  const ok = await modal({ title: 'Zahodit rozpracovanou zprávu?', body: String(html`<p>${name} · ${draftLabel(d)}</p><p class="sub">Bude 30 dní v koši.</p>`), actions: [{ label: 'Zpět', value: false }, { label: 'Zahodit', value: true, kind: 'danger' }] });
  if (!ok) return false;
  await moveToTrash('documents', d.id, `Rozpracovaná ${KIND[d.kind].toLowerCase()} – ${name}`);
  toast('Zahozeno');
  return true;
}

// Smazání omylem vytvořené zprávy / protokolu / dokladu.
// Poslední číslo v měsíční řadě se smaže a uvolní (dostane ho další zpráva); jinak by v řadě vznikla mezera,
// takže se nabídne storno s důvodem „vytvořeno omylem“ (zůstane přeškrtnutá, do tržeb se nepočítá).
export async function deleteDoc(d, name) {
  if (d.invoiceId) {
    await modal({ title: 'Nejde smazat', body: String(html`<p>${KIND[d.kind]} ${d.no} je na faktuře ${d.invoiceNo || ''}. Nejdřív stornuj fakturu ve Financích, pak ji můžeš smazat.</p>`) });
    return false;
  }
  const m = (d.no || '').match(/^(\d+)\/(\d+)\/(\d+)$/);
  const key = m ? `${d.trial ? 'trial:' : ''}visit:${m[3]}-${m[2].padStart(2, '0')}` : null;
  const counter = key ? await get('counters', key) : null;
  const isLast = !!m && counter?.last === Number(m[1]);
  if (!isLast) {
    const ok = await modal({
      title: `Smazat ${KIND[d.kind].toLowerCase()} ${d.no}?`,
      body: String(html`<p>${name} · ${fmtDate(parseIso(d.date))}</p>
        <p>Číslo ${d.no} není poslední v řadě – po smazání by v číselné řadě vznikla mezera, a to u dokladů nejde.</p>
        <p>Proto ji <b>stornuji s důvodem „vytvořeno omylem“</b>: v Historii zůstane přeškrtnutá, do tržeb se nepočítá a řada zůstane v pořádku.</p>`),
      actions: [{ label: 'Zpět', value: false }, { label: 'Stornovat jako omyl', value: true, kind: 'danger' }],
    });
    if (!ok) return false;
    await put('documents', { ...d, status: 'final', storno: { reason: d.status === 'draft' ? 'nedokončeno – zahozeno' : 'vytvořeno omylem (duplicitní)', at: new Date().toISOString() } });
    if (d.status === 'final') await syncDocument({ ...d, storno: { reason: 'omyl' } });
    toast(`${d.no} stornováno jako omyl`);
    return true;
  }
  const ok = await modal({
    title: `Smazat ${KIND[d.kind].toLowerCase()} ${d.no}?`,
    body: String(html`<p>${name} · ${fmtDate(parseIso(d.date))} · ${fmtMoney(paymentTotal(d.payment.items))}</p>
      <p>Je to poslední číslo v řadě, takže se smaže úplně a <b>číslo ${d.no} dostane příští zpráva</b>.</p>
      <p class="sub">Smazaná zpráva je 30 dní v koši (Nastavení → Data a bezpečnost) – dá se obnovit, dokud číslo nedostane jiná zpráva. Pokud jsi ji už zákazníkovi poslal, raději ji stornuj.</p>`),
    actions: [{ label: 'Zpět', value: false }, { label: 'Smazat', value: true, kind: 'danger' }],
  });
  if (!ok) return false;
  if (d.status === 'final') await syncDocument(d, { deleted: true }); // zaevidovanou tržbu vyrovná záporná
  await moveToTrash('documents', d.id, `${KIND[d.kind]} ${d.no} – ${name}`);
  await update('counters', key, (cur) => ({ ...cur, key, last: Math.max(0, (cur?.last || 1) - 1) }));
  // návštěva v plánu: přepojit na jinou zprávu téhož dne, jinak vrátit k vyřízení
  for (const ap of await all('appointments')) {
    if (ap.documentId !== d.id) continue;
    const other = (await all('documents')).find((x) => x.customerId === d.customerId && x.date === d.date && x.status === 'final' && !x.storno);
    await put('appointments', other ? { ...ap, documentId: other.id } : { ...ap, documentId: null, status: 'planned' });
  }
  toast(`${d.no} smazána`);
  return true;
}

// Panel „Rozpracované“ (Dnes, karta zákazníka, výběr šablony)
export function draftsPanel(drafts, names, { title = 'Rozpracované zprávy', note = '' } = {}) {
  if (!drafts.length) return '';
  return html`
    <div class="card drafts-card">
      <div class="card-title"><h3>${title}</h3><span class="sub">${note}</span></div>
      ${drafts.map((d) => html`
        <div class="draft-row">
          <span class="main"><b>${names.get(d.customerId) || ''}</b><span class="sub">${draftLabel(d)}</span></span>
          <button class="btn small soft" data-draft-del="${d.id}">${d.editing ? 'Zrušit úpravu' : 'Zahodit'}</button>
          <a class="btn small primary" href="#navsteva-${d.id}">Pokračovat ›</a>
        </div>`)}
    </div>`;
}
export function wireDrafts(el, drafts, names, rerender) {
  el.querySelectorAll('[data-draft-del]').forEach((b) => b.addEventListener('click', async () => {
    const d = drafts.find((x) => x.id === b.dataset.draftDel);
    if (d && await discardDraft(d, names.get(d.customerId) || '')) rerender();
  }));
}
export async function draftNames(drafts) {
  const m = new Map();
  for (const d of drafts) if (!m.has(d.customerId)) { const c = await get('customers', d.customerId); m.set(d.customerId, c ? displayName(c) : ''); }
  return m;
}
