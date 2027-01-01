// Kominictví Klimesch – hlavní soubor aplikace (menu, přepínání obrazovek, start)
import { openDb, requestPersistence, purgeTrash } from './db.js';
import { loadSettings, settings } from './settings.js';
import { seedIfEmpty } from './seed.js';
import { html, icon, toast, installModalClose, copyText } from './ui.js';
import * as dnes from './views/dnes.js';
import * as nastaveni from './views/nastaveni.js';
import * as soon from './views/soon.js';
import * as zakaznici from './views/zakaznici.js';
import * as karta from './views/karta.js';
import * as zakaznikForm from './views/zakaznik-form.js';
import * as navsteva from './views/navsteva.js';
import * as poptavky from './views/poptavky.js';
import * as kalendar from './views/kalendar.js';
import * as mapa from './views/mapa.js';
import * as historie from './views/historie.js';
import * as finance from './views/finance.js';
import * as nabidka from './views/nabidka.js';

import { initLock } from './lock.js';
import { autoBackup } from './backup.js';
import { backgroundSync } from './sync.js';
import { APP_VERSION } from './version.js';
export { APP_VERSION };

const MENU = [
  { id: 'dnes', label: 'Dnes', icon: 'today', view: dnes },
  { id: 'poptavky', label: 'Poptávky', icon: 'inbox', view: poptavky },
  { id: 'kalendar', label: 'Kalendář', icon: 'calendar', view: kalendar },
  { id: 'zakaznici', label: 'Zákazníci', icon: 'users', view: zakaznici },
  { id: 'mapa', label: 'Mapa', icon: 'map', view: mapa },
  { id: 'historie', label: 'Historie', icon: 'history', view: historie },
  { id: 'finance', label: 'Finance', icon: 'finance', view: finance },
];
const SETTINGS_ITEM = { id: 'nastaveni', label: 'Nastavení', icon: 'settings', view: nastaveni };
// Podstránky bez vlastní položky v menu (zvýrazní se jejich rodič)
const SUBPAGES = [
  { id: 'karta', parent: 'zakaznici', view: karta },
  { id: 'zakaznik', parent: 'zakaznici', view: zakaznikForm },
  { id: 'navsteva', parent: 'dnes', view: navsteva },
  { id: 'nabidka', parent: 'poptavky', view: nabidka },
];
const ALL = [...MENU, SETTINGS_ITEM, ...SUBPAGES];

// Adresa obrazovky: #dnes, #nastaveni-firma, #karta-<id> …
function parseRoute() {
  const parts = (location.hash.replace(/^#\/?/, '') || 'dnes').split(/[-/]/);
  return { id: parts[0], args: parts.slice(1) };
}

export function go(path) { location.hash = '#' + path.replace(/\//g, '-'); }

let navWired = false;
function wireNav() {
  if (navWired) return; navWired = true;
  document.getElementById('nav').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-nav]');
    if (!b) return;
    if (b.dataset.nav === 'search') (await import('./search.js')).openSearch();
    if (b.dataset.nav === 'note') (await import('./notes.js')).openNoteForm();
  });
}
function renderNav(activeId) {
  wireNav();
  const s = settings();
  const item = (m) => html`<a href="#${m.id}" class="${m.id === activeId ? 'on' : ''}" aria-current="${m.id === activeId ? 'page' : 'false'}">${icon(m.icon)}<span>${m.label}</span></a>`;
  document.getElementById('nav').innerHTML = String(html`
    <div class="logo"><img src="icons/logo.png" alt="Kominictví JK"></div>
    <button type="button" class="nav-btn" data-nav="search">${icon('search')}<span>Hledat</span></button>
    ${MENU.map(item)}
    <div class="spacer"></div>
    <button type="button" class="nav-btn" data-nav="note">${icon('idea')}<span>Poznámka</span></button>
    ${s.rezim.zkusebni ? html`<div class="trial">ZKUŠEBNÍ<br>REŽIM</div>` : ''}
    ${item(SETTINGS_ITEM)}
  `);
}

// ---------- Krok zpět a návrat na stejné místo ----------
// Vlastní zásobník obrazovek: „‹ Zpět“ vrátí o jednu obrazovku (ne na hlavní seznam) a obnoví, kam jsi byl odscrollovaný.
const NAV_KEY = 'kk-nav-stack';
const nav = { stack: JSON.parse(sessionStorage.getItem(NAV_KEY) || '[]'), scroll: {}, back: false, menu: false, current: null };
const curHash = () => location.hash || '#dnes';
function saveStack() { sessionStorage.setItem(NAV_KEY, JSON.stringify(nav.stack.slice(-40))); }
export function goBack() {
  if (nav.stack.length < 2) return false;
  nav.back = true;
  location.hash = nav.stack[nav.stack.length - 2];
  return true;
}
function wireBack() {
  if (wireBack.done) return;
  wireBack.done = true;
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-copy]');
    if (!b) return;
    e.preventDefault(); e.stopPropagation();
    copyText(b.dataset.copy, b.dataset.copyWhat || 'Text');
  }, true);
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a');
    if (a && a.closest('#nav')) { nav.menu = true; return; }
    if (!a || !a.closest('#view .page-head') || !/^\s*‹/.test(a.textContent)) return;
    if (a.dataset.act === 'cancel' && a.closest('form, [data-dirty]')) return;
    if (goBack()) e.preventDefault();
  }, true);
}
function beforeRender() {
  const h = curHash();
  const el = document.getElementById('view');
  if (nav.current) nav.scroll[nav.current] = el.scrollTop;
  let restore = false;
  if (nav.menu) { nav.stack = [h]; }
  else if (nav.back) { while (nav.stack.length && nav.stack[nav.stack.length - 1] !== h) nav.stack.pop(); if (!nav.stack.length) nav.stack = [h]; restore = true; }
  else {
    const i = nav.stack.lastIndexOf(h);
    if (i >= 0) { nav.stack = nav.stack.slice(0, i + 1); restore = true; } // návrat na obrazovku, kde už jsi byl (např. po uložení)
    else if (nav.stack[nav.stack.length - 1] !== h) {
      // přechodné obrazovky (nová nabídka, začátek návštěvy, formulář zákazníka po uložení) se při kroku zpět přeskočí
      if (/^#(nabidka-nova|navsteva-zacit|navsteva-zakaznik|zakaznik-novy|zakaznik-upravit)/.test(nav.stack[nav.stack.length - 1] || '')) nav.stack.pop();
      nav.stack.push(h);
    }
  }
  nav.back = false; nav.menu = false; nav.current = h;
  saveStack();
  return restore ? nav.scroll[h] || 0 : 0;
}
function afterRender(scrollTo) {
  const el = document.getElementById('view');
  el.scrollTop = scrollTo;
  if (scrollTo) requestAnimationFrame(() => { el.scrollTop = scrollTo; setTimeout(() => { if (el.scrollTop < scrollTo - 5) el.scrollTop = scrollTo; }, 250); });
  // tlačítko zpět vede na předchozí obrazovku → popisek „‹ Zpět“
  if (nav.stack.length > 1) {
    el.querySelectorAll('.page-head a').forEach((a) => { if (/^\s*‹/.test(a.textContent) && a.dataset.act !== 'cancel') a.textContent = '‹ Zpět'; });
  }
}

async function renderView() {
  wireBack();
  const scrollTo = beforeRender();
  const { id, args } = parseRoute();
  const entry = ALL.find((m) => m.id === id) || MENU[0];
  // nový zákazník se zakládá z Poptávek → Přidat, proto svítí Poptávky
  renderNav(id === 'zakaznik' && args[0] === 'novy' ? 'poptavky' : entry.parent || entry.id);
  const el = document.getElementById('view');
  try {
    await entry.view.render(el, { args, entry, go });
  } catch (err) {
    console.error(err);
    el.innerHTML = String(html`<div class="soon"><h2>Něco se pokazilo</h2><p>${err.message}</p></div>`);
  }
  afterRender(scrollTo);
}

async function start() {
  if (!('indexedDB' in window)) {
    document.getElementById('view').textContent = 'Tento prohlížeč neumí ukládat data. Otevři aplikaci v Safari.';
    return;
  }
  await openDb();
  await loadSettings();
  installModalClose();
  initLock();
  const seeded = settings().rezim.zkusebni ? await seedIfEmpty() : false;
  purgeTrash().catch(() => {});
  import('./trzby.js').then((m) => m.startEetQueue()).catch(() => {}); // EET: odeslat čekající tržby
  requestPersistence().catch(() => {});
  window.addEventListener('hashchange', renderView);
  await renderView();
  if (seeded) toast('Vítej! Aplikace běží ve zkušebním režimu s ukázkovými zákazníky.');

  // Na pozadí: Google Kalendář, Gmail, banka a denní záloha (když je nastavený pomocník)
  setTimeout(async () => {
    await backgroundSync().catch(() => {});
    await autoBackup().catch(() => {});
  }, 4000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) backgroundSync().catch(() => {}); });

  // Offline režim: service worker (jen na vlastní adrese aplikace, ne v náhledu)
  if ('serviceWorker' in navigator && location.protocol === 'https:' && !location.hostname.endsWith('claude.ai') && !location.hostname.endsWith('claudeusercontent.com')) {
    navigator.serviceWorker.register('sw.js').then((reg) => reg.update()).catch(() => {});
    // nová verze aplikace → jednou obnovit obrazovku
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloaded) return;
      reloaded = true;
      // když je zrovna zamčeno, obnoví se až po odemčení (jinak by se Face ID ptalo dvakrát)
      if (document.querySelector('.lockscreen')) window.__kkPendingReload = true; else location.reload();
    });
  }
}

start();
