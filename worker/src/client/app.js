/* OmniPrint by Mirotech Solutions – dealer panel */
(() => {
'use strict';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (n) => (n === null || n === undefined || n === '' ? '—' : Number(n).toLocaleString('he-IL'));
const DAY = 86400;
const nowS = () => Math.floor(Date.now() / 1000);
const dt = (t) => (t ? new Date(t * 1000).toLocaleString('he-IL', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
const dd = (t) => (t ? new Date(t * 1000).toLocaleDateString('he-IL') : '—');
const ago = (t) => {
  if (!t) return 'אף פעם';
  const s = nowS() - t;
  if (s < 90) return 'עכשיו';
  if (s < 3600) return `לפני ${Math.round(s / 60)} דק׳`;
  if (s < DAY) return `לפני ${Math.round(s / 3600)} שע׳`;
  return `לפני ${Math.round(s / DAY)} ימים`;
};
const COLOR_HE = { black: 'שחור', cyan: 'ציאן', magenta: 'מג׳נטה', yellow: 'צהוב', unknown: 'טונר' };
const TONER = [3, 5, 6, 21];
const SUP_HE = { 3: 'טונר', 4: 'מיכל טונר פסולת', 5: 'דיו', 6: 'מחסנית דיו', 9: 'תוף', 10: 'דבלופר', 11: 'שמן Fuser', 15: 'יחידת קיבוע (Fuser)', 16: 'חוט קורונה', 17: 'פתילת שמן', 18: 'יחידת ניקוי', 19: 'רפידת ניקוי Fuser', 20: 'יחידת העברה', 21: 'מחסנית טונר', 22: 'יחידת שמן Fuser', 29: 'סיכות' };
const SEV_HE = { critical: 'קריטי', warning: 'אזהרה', info: 'מידע' };
const ROLE_HE = { super: 'מנהל ראשי', dealer: 'משכיר', tech: 'טכנאי' };
const PLAN_HE = { trial: 'ניסיון', monthly: 'חודשי', yearly: 'שנתי', free: 'חינם', admin: 'מנהל' };

/*__QR__*/

// ---------- icons & logo ----------
const ICONS = {
  dash: 'M3 13h8V3H3zM13 21h8v-6h-8zM13 3v8h8V3zM3 21h8v-4H3z', customers: 'M3 21V7l9-4 9 4v14M9 21v-6h6v6',
  devices: 'M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v7H6z',
  calls: 'M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.5-2.5z',
  alerts: 'M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0',
  reads: 'M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 5a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2 2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2M9 13h6M9 17h4',
  reports: 'M3 3v18h18M7 15l4-4 3 3 5-6', import: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
  team: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM23 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8',
  audit: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z', settings: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
  billing: 'M1 4h22v16H1zM1 10h22', dealers: 'M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8zM7 7h.01',
  system: 'M2 3h20v14H2zM8 21h8M12 17v4', profiles: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01', walks: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9', menu: 'M3 6h18M3 12h18M3 18h18',
  pin: 'M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0zM12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  phone: 'M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z',
  note: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M16 13H8M16 17H8', user: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  lock: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4', check: 'M20 6L9 17l-5-5', hand: 'M18 11V6a2 2 0 0 0-4 0M14 10V4a2 2 0 0 0-4 0v2M10 10.5V6a2 2 0 0 0-4 0v8M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-6-2.4l-3.6-3.6a2 2 0 0 1 2.8-2.8L7 15',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6', mobile: 'M5 2h14v20H5zM12 18h.01', mail: 'M4 4h16v16H4zM22 6l-10 7L2 6',
};
const I = (name, size = 18) => `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[name] || ''}"/></svg>`;
// OmniPrint icon (printer, blue → orange). bg = optional rounded tile behind it (for light backgrounds).
let _logoN = 0;
const LOGO_ICON = (size = 40, bg = null) => { const n = ++_logoN; const icon = `<defs><linearGradient id="bg${n}" x1="36" y1="80" x2="220" y2="216" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#3898FF"/><stop offset="48%" stop-color="#3898FF"/><stop offset="52%" stop-color="#F9841A"/><stop offset="100%" stop-color="#F9841A"/></linearGradient><linearGradient id="tg${n}" x1="64" y1="156" x2="192" y2="220" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#3898FF"/><stop offset="48%" stop-color="#3898FF"/><stop offset="52%" stop-color="#F9841A"/><stop offset="100%" stop-color="#F9841A"/></linearGradient></defs><path d="M74 36 H158 L182 60 V86 H74 Z" fill="#FFFFFF"/><path d="M158 36 V60 H182 Z" fill="#C4D4E6"/><path d="M56 86 H200 C211.046 86 220 94.9543 220 106 V158 C220 169.046 211.046 178 200 178 H186 V164 H200 C203.314 164 206 161.314 206 158 V106 C206 102.686 203.314 100 200 100 H56 C52.6863 100 50 102.686 50 106 V158 C50 161.314 52.6863 164 56 164 H70 V178 H56 C44.9543 178 36 169.046 36 158 V106 C36 94.9543 44.9543 86 56 86 Z" fill="url(#bg${n})"/><path d="M52 72 H74 V86 H44 V80 C44 75.5817 47.5817 72 52 72 Z" fill="#3898FF"/><path d="M182 72 H204 C208.418 72 212 75.5817 212 80 V86 H182 V72 Z" fill="#F9841A"/><rect x="36" y="114" width="68" height="9" rx="2" fill="#FFFFFF"/><circle cx="192" cy="118.5" r="7.5" fill="#F9841A"/><rect x="64" y="144" width="128" height="8" rx="4" fill="url(#bg${n})"/><path d="M76 152 H180 L190 214 H66 L76 152 Z" fill="#FFFFFF"/><path d="M76 152 H180 L190 214 H66 L76 152 Z" stroke="url(#tg${n})" stroke-width="10" stroke-linejoin="round"/><rect x="92" y="172" width="52" height="7" rx="3.5" fill="#132644"/><rect x="90" y="190" width="76" height="7" rx="3.5" fill="#132644"/>`;
  return `<svg width="${size}" height="${size}" viewBox="0 0 256 256" aria-hidden="true">${bg ? `<rect width="256" height="256" rx="60" fill="${bg}"/><g transform="translate(22 22) scale(.83)">${icon}</g>` : icon}</svg>`; };
// OmniPrint wordmark: "Omni" blue, "Print" orange. On dark backgrounds the blue is lighter for contrast.
const WORDMARK = (color = '#13294B', size = 19) => `<span class="wm${/^#(fff|ffffff|c9d3e3)$/i.test(color) ? ' dk' : ''}" dir="ltr" style="font-size:${size}px"><span class="o">Omni</span><span class="p">Print</span></span>`;

let ME = null;
let DEALERS = [];
let curDealer = localStorage.getItem('dealer') || '';

// ---------- api ----------
async function api(path, opts = {}) {
  let p = path;
  if (ME && ME.user.role === 'super' && curDealer && !p.startsWith('/api/admin') && !p.startsWith('/api/auth')) {
    p += (p.includes('?') ? '&' : '?') + 'dealer=' + curDealer;
  }
  const o = { method: opts.method || 'GET', headers: {}, credentials: 'same-origin' };
  if (opts.body !== undefined) {
    if (typeof opts.body === 'string') { o.body = opts.body; o.headers['content-type'] = 'text/plain'; }
    else { o.body = JSON.stringify(opts.body); o.headers['content-type'] = 'application/json'; }
  }
  const r = await fetch(p, o);
  let j = {};
  try { j = await r.json(); } catch {}
  if (r.status === 401 && !path.startsWith('/api/auth')) { ME = null; go('/login'); throw new Error('נדרשת התחברות'); }
  if (r.status === 402) { renderExpired(j.license); throw new Error(j.error); }
  if (r.status === 403 && j.need_2fa_setup) { if (parseHash().path !== '/settings') { toast(j.error, true); go('/settings'); } throw new Error(j.error); }
  if (!r.ok) { const e = new Error(j.error || 'שגיאה'); e.data = j; throw e; }
  return j;
}
function toast(msg, isErr) {
  const d = document.createElement('div');
  d.textContent = msg;
  if (isErr) d.className = 'e';
  $('#toast').appendChild(d);
  setTimeout(() => d.remove(), isErr ? 6000 : 3500);
}
const fail = (e) => toast(e.message || String(e), true);

function modal(title, inner, onOk, okText = 'שמירה') {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal"><h3>${esc(title)}</h3><div class="mb">${inner}</div>
    <div class="foot">${onOk ? `<button class="btn ok">${esc(okText)}</button>` : ''}<button class="btn sec cancel">${onOk ? 'ביטול' : 'סגירה'}</button></div></div>`;
  document.body.appendChild(bg);
  const close = () => bg.remove();
  bg.addEventListener('click', (e) => { if (e.target === bg) close(); });
  $('.foot .cancel', bg).onclick = close;
  if (onOk) {
    $('.foot .ok', bg).onclick = async () => {
      const b = $('.foot .ok', bg);
      b.disabled = true;
      try { if ((await onOk(bg)) !== false) close(); } catch (e) { fail(e); } finally { b.disabled = false; }
    };
  }
  const f = $('input,select,textarea', bg);
  if (f) f.focus();
  return bg;
}
const confirmBox = (text, okText = 'אישור') => new Promise((res) => {
  const m = modal('אישור', `<p>${esc(text)}</p>`, () => { res(true); }, okText);
  $('.cancel', m).addEventListener('click', () => res(false));
});
const val = (root, name) => { const el = $(`[name="${name}"]`, root); return el ? (el.type === 'checkbox' ? el.checked : el.value.trim()) : undefined; };
const form = (root) => { const o = {}; $$('[name]', root).forEach((el) => { o[el.name] = el.type === 'checkbox' ? el.checked : el.value.trim(); }); return o; };

// ---------- router ----------
function go(p) { if (location.hash !== '#' + p) location.hash = '#' + p; else route(); }
function parseHash() {
  const h = location.hash.slice(1) || '/';
  const [path, qs] = h.split('?');
  return { path, q: new URLSearchParams(qs || '') };
}
const ROUTES = [];
const on = (re, fn, opts = {}) => ROUTES.push({ re, fn, ...opts });
async function route() {
  const { path, q } = parseHash();
  for (const r of ROUTES) {
    const m = path.match(r.re);
    if (!m) continue;
    if (r.public) return r.fn(m, q);
    if (!ME) {
      try { ME = await api('/api/me'); } catch { return go('/login'); }
      if (ME.user.role === 'super') {
        try { DEALERS = (await api('/api/admin/dealers')).dealers; } catch {}
      }
    }
    if (r.role && !r.role.includes(ME.user.role)) return go('/');
    // product admin: the main view is dealers only; customers/calls of a dealer only after choosing him
    if (ME.user.role === 'super' && !curDealer && !/^\/(admin|settings|audit)/.test(path)) return go('/admin/dealers');
    shell(r.nav || '');
    const main = $('#main');
    main.innerHTML = '<div class="boot">טוען…</div>';
    try { await r.fn(m, q, main); } catch (e) { if (e.message !== 'נדרשת התחברות') main.innerHTML = `<div class="card empty">${esc(e.message)}</div>`; }
    return;
  }
  go('/');
}
window.addEventListener('hashchange', route);

// ---------- shell ----------
function shell(active) {
  if (!$('.shell')) {
    const u = ME.user;
    const isSuper = u.role === 'super';
    const navItem = (k, href, icon, text) => `<a href="#${href}" data-k="${k}">${I(icon)}<span>${text}</span></a>`;
    const initials = (u.name || u.email).trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('');
    $('#app').innerHTML = `
    <div class="mobbar"><button id="mb" aria-label="תפריט">${I('menu', 22)}<span id="mbadge" class="mbadge" hidden></span></button>${ME.dealer && ME.dealer.has_logo ? `<img class="mlogo" src="/logo/${ME.dealer.id}?v=${ME.dealer.logo_ver || 0}" alt="${esc(ME.dealer.company)}">` : LOGO_ICON(30) + WORDMARK('#FFFFFF', 17)}</div>
    <div class="shell">
      <aside class="side" id="side">
        ${ME.dealer && ME.dealer.has_logo
          ? `<div class="brand dl"><div class="dlogo"><img src="/logo/${ME.dealer.id}?v=${ME.dealer.logo_ver || 0}" alt="${esc(ME.dealer.company)}"></div><div class="pw" dir="ltr">${LOGO_ICON(16)}${WORDMARK('#C9D3E3', 11)}</div></div>`
          : `<div class="brand">${LOGO_ICON(40)}<div>${WORDMARK('#FFFFFF', 19)}<small dir="ltr">by Mirotech Solutions</small></div></div>`}
        ${isSuper && curDealer ? `<div class="viewas"><span>צפייה במשכיר</span><b>${esc((DEALERS.find((d) => String(d.id) === curDealer) || {}).company || '')}</b>
          <button type="button" id="exitdealer">${I('dealers', 14)} חזרה לניהול המשכירים</button></div>` : ''}
        <nav class="nav">
          ${isSuper && !curDealer ? `
            ${navItem('a-dealers', '/admin/dealers', 'dealers', 'משכירים')}
            ${navItem('a-settings', '/admin/settings', 'system', 'SMTP · סליקה · מערכת')}
            ${navItem('a-profiles', '/admin/profiles', 'profiles', 'פרופילי יצרנים')}
            ${navItem('a-walks', '/admin/walks', 'walks', 'סריקות SNMP')}
            <div class="sep">חשבון</div>
            ${navItem('audit', '/audit', 'audit', 'יומן פעולות')}
            ${navItem('settings', '/settings', 'settings', 'הגדרות')}` : `
          ${navItem('dash', '/', 'dash', 'לוח בקרה')}
          ${navItem('customers', '/customers', 'customers', 'לקוחות')}
          ${navItem('devices', '/devices', 'devices', 'מכשירים')}
          ${navItem('calls', '/calls', 'calls', u.role === 'tech' ? 'הקריאות שלי' : 'קריאות שירות')}
          ${navItem('alerts', '/alerts', 'alerts', 'התרעות')}
          ${navItem('reads', '/reads', 'reads', 'קריאות מונה')}
          ${navItem('reports', '/reports', 'reports', 'דוחות שימוש')}
          ${navItem('import', '/import', 'import', 'ייבוא קובץ אופליין')}
          <div class="sep">חשבון</div>
          ${u.role !== 'tech' ? navItem('team', '/team', 'team', 'צוות וטכנאים') : ''}
          ${u.role !== 'tech' ? navItem('audit', '/audit', 'audit', 'יומן פעולות') : ''}
          ${navItem('settings', '/settings', 'settings', 'הגדרות')}
          ${u.role === 'dealer' ? navItem('billing', '/billing', 'billing', 'מנוי ותשלום') : ''}
          `}
        </nav>
        <div class="me"><div class="av">${esc(initials)}</div><div class="who"><b>${esc(u.name || u.email)}</b><span>${ROLE_HE[u.role]}</span></div>
          <a href="#" id="logout" aria-label="יציאה" title="יציאה">${I('logout')}</a></div>
      </aside>
      <main class="main"><div id="secb"></div><div id="main"></div></main>
    </div>`;
    $('#logout').onclick = async (e) => { e.preventDefault(); await api('/api/auth/logout', { method: 'POST' }).catch(() => {}); ME = null; go('/login'); };
    $('#mb').onclick = () => $('#side').classList.toggle('open');
    const ex = $('#exitdealer');
    if (ex) ex.onclick = () => { curDealer = ''; localStorage.setItem('dealer', ''); $('#app').innerHTML = ''; knownCalls = null; go('/admin/dealers'); };
    if (ME.license && ME.license.plan === 'trial' && ME.license.days <= 7) {
      setTimeout(() => toast(`נותרו ${ME.license.days} ימים לתקופת הניסיון`), 500);
    }
  }
  $$('.nav a[data-k]').forEach((a) => a.classList.toggle('on', a.dataset.k === active));
  $('#side').classList.remove('open');
  $('#secb').innerHTML = ME.user.role === 'super' && !ME.user.totp
    ? '<div class="banner">' + I('lock') + ' חובה להפעיל אימות דו-שלבי לחשבון המנהל הראשי. עד אז ניהול המערכת חסום. <a href="#/settings">להפעלה</a></div>' : '';
  refreshCallsBadge();
  setTimeout(maybeInstallBar, 1500);
}
// Open service calls: badge in the menu, count in the tab title and on the installed app icon,
// and a banner on screen when a new call comes in (checked every 30 seconds while the panel is open).
let knownCalls = null, callsTimer = null;
async function refreshCallsBadge() {
  if (!ME) return;
  if (ME.user.role === 'super' && !curDealer) {   // dealers' service calls are not the product admin's business
    document.title = 'OmniPrint'; try { navigator.clearAppBadge && navigator.clearAppBadge(); } catch {}
    return;
  }
  try {
    const { calls } = await api('/api/calls?status=active');
    const n = calls.length;
    const a = $('.nav a[data-k="calls"]');
    if (a) {
      let b = $('.badge', a);
      if (!n) { if (b) b.remove(); }
      else { if (!b) { b = document.createElement('span'); b.className = 'badge'; a.appendChild(b); } b.textContent = n; }
    }
    const mb = $('#mbadge');
    if (mb) { mb.textContent = n; mb.hidden = !n; }
    document.title = (n ? `(${n}) ` : '') + 'OmniPrint';
    try { if (navigator.setAppBadge) n ? navigator.setAppBadge(n) : navigator.clearAppBadge(); } catch {}
    const ids = new Set(calls.map((c) => c.id));
    if (knownCalls) calls.filter((c) => !knownCalls.has(c.id) && c.status === 'open').slice(0, 3).forEach(callBanner);
    knownCalls = ids;
  } catch {}
  if (!callsTimer) callsTimer = setInterval(() => { if (document.visibilityState === 'visible') refreshCallsBadge(); }, 30000);
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && ME) refreshCallsBadge(); });

function callBanner(c) {
  let box = $('#cbanners');
  if (!box) { box = document.createElement('div'); box.id = 'cbanners'; box.setAttribute('aria-live', 'assertive'); document.body.appendChild(box); }
  const el = document.createElement('div');
  el.className = 'cbanner';
  el.setAttribute('role', 'alert');
  el.innerHTML = `<div class="ci">${I('calls', 22)}</div><div class="ct"><b>לקוח ${esc(c.customer || '')} פתח קריאה</b>
    <span>${esc(c.title || '')}${c.model ? ' · ' + esc(c.model) : ''}${c.reporter ? ' · ' + esc(c.reporter) : ''}</span></div>
    <button class="btn sm" data-a="open">צפייה</button><button class="x" data-a="close" aria-label="סגירה">×</button>`;
  el.querySelector('[data-a="open"]').onclick = () => { el.remove(); go('/calls'); };
  el.querySelector('[data-a="close"]').onclick = () => el.remove();
  box.appendChild(el);
  try { // short two-tone chime (browsers allow it after the user has interacted with the page)
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    [880, 1175].forEach((f, i) => { const o = ac.createOscillator(), g = ac.createGain(); o.frequency.value = f; g.gain.value = 0.06; o.connect(g); g.connect(ac.destination); o.start(ac.currentTime + i * 0.18); o.stop(ac.currentTime + i * 0.18 + 0.15); });
  } catch {}
  setTimeout(() => el.remove(), 20000);
}
function top(title, actions = '', mode = '') {
  return `<div class="top${mode ? ' ' + mode : ''}"><h1>${title}</h1><div class="btns">${actions}</div></div>`;
}

function renderExpired(lic) {
  $('#app').innerHTML = `<div class="auth"><div class="card"><div class="logo">${LOGO_ICON(44, '#13294B')}${WORDMARK('#13294B', 26)}</div>
  <h1>${lic && lic.reason === 'disabled' ? 'החשבון מושבת' : 'תקופת הניסיון / המנוי הסתיימו'}</h1>
  <p class="muted">הנתונים ממשיכים להיאסף מהמדפסות ונשמרים. חידוש המנוי יחזיר את הגישה מיד, כולל כל ההיסטוריה.</p>
  ${ME && ME.user.role === 'dealer' && (!lic || lic.reason !== 'disabled') ? '<a class="btn" href="#/billing" id="tobill">לחידוש המנוי</a>' : ''}
  <div class="links"><a href="#" id="lo">יציאה</a></div></div></div>`;
  $('#lo').onclick = async (e) => { e.preventDefault(); await fetch('/api/auth/logout', { method: 'POST' }); ME = null; go('/login'); };
  const tb = $('#tobill');
  if (tb) tb.onclick = (e) => { e.preventDefault(); $('#app').innerHTML = ''; go('/billing'); };
}

// ---------- widgets ----------
function tonerMini(suppliesJson, threshold = 15) {
  let s = [];
  try { s = JSON.parse(suppliesJson || '[]'); } catch {}
  s = s.filter((x) => TONER.includes(+x.type));
  if (!s.length) return '<span class="muted small">—</span>';
  const order = { black: 0, cyan: 1, magenta: 2, yellow: 3, unknown: 4 };
  s.sort((a, b) => order[a.color] - order[b.color]);
  return `<div class="toners">${s.map((x) => {
    const p = x.pct === null || x.pct === undefined ? (x.level === -3 ? 50 : 0) : x.pct;
    const label = x.pct === null || x.pct === undefined ? (x.level === -3 ? 'יש' : '?') : x.pct + '%';
    return `<div class="tn ${x.pct !== null && x.pct !== undefined && x.pct <= threshold ? 'low' : ''}" title="${COLOR_HE[x.color] || x.name}: ${label}"><i style="height:${p}%;background:var(--c-${x.color})"></i></div>`;
  }).join('')}</div>`;
}
function tonerBars(suppliesJson, forecast = {}) {
  let s = [];
  try { s = JSON.parse(suppliesJson || '[]'); } catch {}
  if (!s.length) return '<div class="muted">אין נתוני חומרים מתכלים</div>';
  const order = { black: 0, cyan: 1, magenta: 2, yellow: 3, unknown: 4 };
  const pctTxt = (x, waste) => x.pct === null || x.pct === undefined ? (x.level === -3 ? (waste ? 'לא מלא' : 'יש מלאי') : 'לא ידוע') : waste ? `${x.pct}% מקום פנוי` : x.pct + '%';
  const row = (x) => {
    const isT = TONER.includes(+x.type), waste = +x.type === 4;
    const cn = x.color && x.color !== 'unknown' ? ' ' + COLOR_HE[x.color] : '';
    const name = isT ? `${SUP_HE[x.type] || 'טונר'}${cn}` : SUP_HE[x.type] ? SUP_HE[x.type] + cn : x.name;
    const p = x.pct;
    const fc = isT && forecast[x.color] !== undefined ? ` · ~${forecast[x.color]} ימים` : '';
    const col = isT ? `var(--c-${x.color})` : p === null || p === undefined ? '#94a3b8' : p <= 10 ? 'var(--bad)' : p <= 25 ? 'var(--warn)' : '#3b6fb6';
    return `<div class="tbar"><div class="name" title="${esc(x.name)}">${esc(name)}</div><div class="bar"><i style="width:${p ?? 0}%;background:${col}"></i></div>
      <div class="pct">${pctTxt(x, waste)}${fc}</div></div>`;
  };
  const toners = s.filter((x) => TONER.includes(+x.type)).sort((a, b) => (order[a.color] ?? 4) - (order[b.color] ?? 4));
  const parts = s.filter((x) => !TONER.includes(+x.type)).sort((a, b) => (+a.type - +b.type) || ((order[a.color] ?? 4) - (order[b.color] ?? 4)));
  return (toners.length ? `<div class="sup-h">טונרים</div>${toners.map(row).join('')}` : '')
    + (parts.length ? `<div class="sup-h">תופים, יחידות ומיכל פסולת</div>${parts.map(row).join('')}` : '');
}
// what is really wrong with a machine, in plain Hebrew – empty / low paper is ignored on purpose
const ALERT_HE = { 8: 'תקיעת נייר', 3: 'דלת / מכסה פתוחים', 5: 'דלת / מכסה פתוחים', 501: 'דלת / מכסה פתוחים', 1101: 'טונר נגמר', 1102: 'טונר נגמר',
  1104: 'טונר נמוך', 1105: 'טונר נמוך', 1115: 'מחסנית טונר חסרה', 1107: 'מיכל פסולת כמעט מלא', 1108: 'מיכל פסולת כמעט מלא', 1109: 'מיכל פסולת מלא',
  1110: 'מיכל פסולת מלא', 1111: 'תוף קרוב לסוף חיים', 1112: 'תוף בסוף חיים', 903: 'מגש היציאה מלא' };
const isPaperAlert = (a) => [807, 808].includes(+a.code) || (+a.code === 13 && +a.group === 8);
function devIssues(d) {
  let st = {}, al = [];
  try { st = JSON.parse(d.status || '{}'); } catch {}
  try { al = typeof d.alerts === 'string' ? JSON.parse(d.alerts || '[]') : (d.alerts || []); } catch {}
  if (!Array.isArray(al)) al = [];
  const real = al.filter((a) => a && a.code !== undefined && !isPaperAlert(a) && +a.sev >= 3);
  const out = [];
  for (const a of real) { const t = ALERT_HE[+a.code] || String(a.desc || '').trim() || 'קוד ' + a.code; if (!out.includes(t)) out.push(t); }
  const e = new Set(st.errors || []);
  if (e.has('jammed') && !out.includes('תקיעת נייר')) out.push('תקיעת נייר');
  if (e.has('doorOpen') && !out.includes('דלת / מכסה פתוחים')) out.push('דלת / מכסה פתוחים');
  if (e.has('noToner') && !out.includes('טונר נגמר')) out.push('טונר נגמר');
  if (!out.length && e.has('serviceRequested') && (!al.length || real.length)) out.push('המכונה מבקשת טכנאי (ללא פירוט)');
  return out;
}
function devStatus(d) {
  let st = {};
  try { st = JSON.parse(d.status || '{}'); } catch {}
  if (st.reachable === false) return '<span class="tag critical">לא מגיב</span>';
  if (d.last_seen && nowS() - d.last_seen > 3 * 3600) return `<span class="tag">לא עודכן ${ago(d.last_seen)}</span>`;
  const iss = devIssues(d);
  if (iss.length) return `<span class="tag warning" title="${esc(iss.join(' · '))}">⚠ ${esc(iss[0])}${iss.length > 1 ? ` +${iss.length - 1}` : ''}</span>`;
  return '<span class="tag ok">תקין</span>';
}
function agentDot(a) {
  if (a.mode === 'offline') return '<span class="tag blue">אופליין</span>';
  if (!a.last_seen) return '<span class="dot off"></span> <span class="muted small">טרם הותקן</span>';
  return a.online ? '<span class="dot ok"></span> <span class="small">מחובר</span>' : `<span class="dot bad"></span> <span class="small">מנותק · ${ago(a.last_seen)}</span>`;
}
function barChart(values, labels, h = 180) {
  const w = 700, pad = 30, max = Math.max(1, ...values);
  const bw = (w - pad) / values.length;
  let bars = '';
  values.forEach((v, i) => {
    const bh = (v / max) * (h - 30);
    const x = w - pad - (i + 1) * bw;
    bars += `<rect x="${x + 1}" y="${h - 20 - bh}" width="${Math.max(1, bw - 2)}" height="${bh}" rx="3" fill="${i === values.length - 1 ? '#F2A900' : '#13294B'}"><title>${labels[i]}: ${fmt(v)}</title></rect>`;
    if (values.length <= 31 && (i % Math.ceil(values.length / 10) === 0)) bars += `<text x="${x + bw / 2}" y="${h - 5}" font-size="10" text-anchor="middle" fill="#6b7684">${labels[i]}</text>`;
  });
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" style="direction:ltr"><line x1="0" x2="${w}" y1="${h - 20}" y2="${h - 20}" stroke="#e3e7ee"/>
    <text x="${w - 2}" y="12" font-size="10" text-anchor="end" fill="#6b7684">${fmt(max)}</text>${bars}</svg>`;
}
function lineChart(points, h = 200) {
  // points: [{t, v}]
  if (points.length < 2) return '<div class="empty">אין מספיק נתונים לגרף</div>';
  const w = 700, padL = 60;
  const t0 = points[0].t, t1 = points[points.length - 1].t;
  const vs = points.map((p) => p.v);
  const vmin = Math.min(...vs), vmax = Math.max(...vs) || 1;
  const X = (t) => padL + ((t - t0) / Math.max(1, t1 - t0)) * (w - padL - 10);
  const Y = (v) => 10 + (1 - (v - vmin) / Math.max(1, vmax - vmin)) * (h - 40);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(p.v).toFixed(1)}`).join(' ');
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" style="direction:ltr">
    <text x="4" y="16" font-size="10" fill="#6b7684">${fmt(vmax)}</text><text x="4" y="${h - 30}" font-size="10" fill="#6b7684">${fmt(vmin)}</text>
    <text x="${padL}" y="${h - 8}" font-size="10" fill="#6b7684">${dd(t0)}</text><text x="${w - 10}" y="${h - 8}" font-size="10" text-anchor="end" fill="#6b7684">${dd(t1)}</text>
    <path d="${d}" fill="none" stroke="#13294B" stroke-width="2.5"/></svg>`;
}

// ---------- export: XLSX (minimal writer) & PDF (print) ----------
const CRC = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (u) => { let c = 0xffffffff; for (let i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(files) {
  const te = new TextEncoder();
  const parts = [], central = [];
  let off = 0;
  for (const [name, content] of files) {
    const nb = te.encode(name), data = te.encode(content), crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, nb.length, true);
    parts.push(new Uint8Array(h.buffer), nb, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, nb.length, true); c.setUint32(42, off, true);
    central.push(new Uint8Array(c.buffer), nb);
    off += 30 + nb.length + data.length;
  }
  const csize = central.reduce((a, b) => a + b.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, csize, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
function xlsx(filename, title, header, rows) {
  const x = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const col = (i) => { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
  const all = [[title], [], header, ...rows];
  const sheetRows = all.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => {
    const ref = col(ci) + (ri + 1);
    const style = ri === 0 ? ' s="2"' : ri === 2 ? ' s="1"' : '';
    if (typeof v === 'number' && isFinite(v)) return `<c r="${ref}"${style}><v>${v}</v></c>`;
    return `<c r="${ref}" t="inlineStr"${style}><is><t>${x(v)}</t></is></c>`;
  }).join('')}</row>`).join('');
  const widths = header.map((h, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.min(40, Math.max(10, String(h).length + 4, ...rows.map((r) => String(r[i] ?? '').length + 2)))}" customWidth="1"/>`).join('');
  const blob = zip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="דוח" sheetId="1" r:id="rId1"/></sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
    ['xl/styles.xml', '<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="3"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Arial"/></font><font><b/><sz val="14"/><name val="Arial"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1F2A37"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf/><xf fontId="1" fillId="2" applyFont="1" applyFill="1"/><xf fontId="2" applyFont="1"/></cellXfs></styleSheet>'],
    ['xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView rightToLeft="1" workbookViewId="0"/></sheetViews><cols>${widths}</cols><sheetData>${sheetRows}</sheetData></worksheet>`],
  ]);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename.replace(/[\\/:*?"<>|]/g, '_') + '.xlsx';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function printPdf(title, header, rows, subtitle = '') {
  const w = window.open('', '_blank');
  if (!w) return toast('יש לאפשר חלונות קופצים', true);
  w.document.write(`<!doctype html><html dir="rtl" lang="he"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
    body{font-family:Heebo,Arial,sans-serif;color:#0F1B2D;margin:24px}h1{font-size:20px;margin:0;color:#13294B}.s{color:#6b7684;margin:4px 0 16px;font-size:13px}
    table{width:100%;border-collapse:collapse;font-size:12px}th{background:#13294B;color:#fff;padding:7px;text-align:right}td{padding:6px 7px;border-bottom:1px solid #ddd}
    tr:nth-child(even) td{background:#f7f8fa}.f{margin-top:18px;color:#8a94a3;font-size:11px}@page{size:A4 landscape;margin:12mm}</style></head><body>
    <h1>${esc(title)}</h1><div class="s">${esc(subtitle)} · הופק ${new Date().toLocaleString('he-IL')}</div>
    <table><thead><tr>${header.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>
    ${rows.map((r) => `<tr>${r.map((v) => `<td>${esc(typeof v === 'number' ? v.toLocaleString('he-IL') : v ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table>
    <div class="f">OmniPrint by Mirotech Solutions · מערכת קריאת מונים</div></body></html>`);
  w.document.close();
  setTimeout(() => { try { w.focus(); w.print(); } catch {} }, 400);
}

function printQrSticker(customer, link) {
  const w = window.open('', '_blank');
  if (!w) return toast('יש לאפשר חלונות קופצים', true);
  const phone = ME.dealer && ME.dealer.phone ? ME.dealer.phone : '';
  const company = ME.dealer ? ME.dealer.company : '';
  const one = `<div class="st"><div class="h">תקלה במכונה?</div><div class="s">סרקו את הקוד לפתיחת קריאת שירות</div>${qrSvg(link, 5)}<div class="c">${esc(customer)}</div>
    <div class="f">${esc(company)}${phone ? ' · <span dir="ltr">' + esc(phone) + '</span>' : ''}</div><div class="b" dir="ltr">Omni<span>Print</span></div></div>`;
  w.document.write(`<!doctype html><html dir="rtl" lang="he"><head><meta charset="utf-8"><title>מדבקת QR – ${esc(customer)}</title><style>
    body{font-family:Heebo,Arial,sans-serif;margin:10mm;color:#0F1B2D}.g{display:grid;grid-template-columns:1fr 1fr;gap:8mm}
    .st{border:2px solid #13294B;border-radius:6mm;padding:6mm;text-align:center;page-break-inside:avoid}.st svg{width:48mm;height:48mm}
    .h{font-size:22pt;font-weight:800;color:#13294B}.s{font-size:11pt;margin:1mm 0 3mm}.c{font-weight:700;font-size:12pt}.f{font-size:10pt;color:#5B6B82}
    .b{font-weight:800;letter-spacing:.5px;font-size:10pt;color:#13294B;margin-top:2mm}.b span{color:#F2A900}@page{size:A4;margin:8mm}</style></head><body>
    <div class="g">${one.repeat(4)}</div></body></html>`);
  w.document.close();
  setTimeout(() => { try { w.focus(); w.print(); } catch {} }, 400);
}

// ---------- auth pages ----------
function authPage(inner) {
  $('#app').innerHTML = `<div class="auth"><div class="logo">${LOGO_ICON(48, '#13294B')}<div>${WORDMARK('#13294B', 30)}<small dir="ltr">by Mirotech Solutions</small></div></div><div class="card">${inner}</div></div>`;
}
on(/^\/login$/, (m, q) => {
  authPage(`<h1>כניסה למערכת</h1><p class="muted">קריאת מונים ומעקב מדפסות</p>
    ${q.get('verified') === '1' ? '<div class="banner blue">המייל אומת בהצלחה! אפשר להיכנס.</div>' : ''}
    ${q.get('verified') === '0' ? '<div class="banner">קישור האימות לא תקין או שכבר נוצל.</div>' : ''}
    <form id="f"><div class="f"><label>מייל</label><input name="email" type="email" required autocomplete="username"></div>
    <div class="f"><label>סיסמה</label><input name="password" type="password" required autocomplete="current-password"></div>
    <button class="btn" style="width:100%;justify-content:center">כניסה</button></form>
    <div class="links"><a href="#/register">הרשמה – 14 יום חינם</a><a href="#/forgot">שכחתי סיסמה</a></div><div id="extra"></div>`);
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    const b = form(e.target);
    try {
      const r = await api('/api/auth/login', { method: 'POST', body: b });
      if (r.need_2fa) return twoFactorPage();
      ME = null; $('#app').innerHTML = ''; go('/');
    } catch (er) {
      fail(er);
      if (er.data && er.data.unverified) {
        $('#extra').innerHTML = '<p class="small" style="margin-top:14px">לא קיבלת מייל אימות? <a href="#" id="rs">שלח שוב</a></p>';
        $('#rs').onclick = async (ev) => { ev.preventDefault(); await api('/api/auth/resend', { method: 'POST', body: { email: b.email } }); toast('נשלח מייל אימות חדש'); };
      }
    }
  };
}, { public: true });
function twoFactorPage() {
  authPage(`<h1>אימות דו-שלבי</h1><p class="muted">הזן את הקוד בן 6 הספרות מאפליקציית האימות (Google / Microsoft Authenticator)</p>
    <form id="f"><div class="f"><input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="11" style="font-size:24px;text-align:center;letter-spacing:6px;direction:ltr" required></div>
    <button class="btn" style="width:100%;justify-content:center">אימות</button></form>
    <p class="small muted" style="margin-top:14px">אין גישה לטלפון? אפשר להזין קוד שחזור (בפורמט xxxxx-xxxxx).</p>
    <div class="links"><a href="#/login" id="back">חזרה</a></div>`);
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    try { await api('/api/auth/2fa', { method: 'POST', body: form(e.target) }); ME = null; $('#app').innerHTML = ''; go('/'); }
    catch (er) { fail(er); if (/פג תוקף/.test(er.message)) go('/login'); }
  };
  $('[name="code"]').focus();
}
on(/^\/register$/, () => {
  authPage(`<h1>הרשמה למשכירים</h1><p class="muted">14 יום ניסיון חינם · ללא כרטיס אשראי</p>
    <form id="f"><div class="f"><label>שם העסק</label><input name="company" required></div>
    <div class="row"><div class="f"><label>שם מלא</label><input name="name" required></div><div class="f"><label>טלפון</label><input name="phone" type="tel"></div></div>
    <div class="f"><label>מייל (יישלח אליו קישור אימות)</label><input name="email" type="email" required></div>
    <div class="f"><label>סיסמה (לפחות 8 תווים)</label><input name="password" type="password" minlength="8" required autocomplete="new-password"></div>
    <button class="btn" style="width:100%;justify-content:center">הרשמה</button></form>
    <div class="links"><a href="#/login">כבר רשום? כניסה</a></div>`);
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await api('/api/auth/register', { method: 'POST', body: form(e.target) });
      authPage(`<h1>כמעט סיימנו</h1><p>שלחנו מייל אימות לכתובת שהזנת. לחץ על הקישור במייל כדי להפעיל את החשבון.</p>${r.warn ? `<div class="banner">${esc(r.warn)}</div>` : ''}<p class="muted small">לא הגיע? בדוק בתיקיית הספאם.</p><a href="#/login">חזרה לכניסה</a>`);
    } catch (er) { fail(er); }
  };
}, { public: true });
on(/^\/forgot$/, () => {
  authPage(`<h1>שכחתי סיסמה</h1><p class="muted">נשלח אליך קישור לבחירת סיסמה חדשה</p>
    <form id="f"><div class="f"><label>מייל</label><input name="email" type="email" required></div><button class="btn" style="width:100%;justify-content:center">שליחת קישור</button></form>
    <div class="links"><a href="#/login">חזרה לכניסה</a></div>`);
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    try { await api('/api/auth/forgot', { method: 'POST', body: form(e.target) }); authPage('<h1>נשלח</h1><p>אם המייל רשום במערכת, יישלח אליו קישור לאיפוס (בתוקף לשעה).</p><a href="#/login">חזרה לכניסה</a>'); } catch (er) { fail(er); }
  };
}, { public: true });
on(/^\/reset$/, (m, q) => {
  const invite = q.get('invite');
  authPage(`<h1>${invite ? 'ברוך הבא! בחר סיסמה' : 'בחירת סיסמה חדשה'}</h1>
    <form id="f"><div class="f"><label>סיסמה חדשה (לפחות 8 תווים)</label><input name="password" type="password" minlength="8" required autocomplete="new-password"></div>
    <div class="f"><label>אימות סיסמה</label><input name="password2" type="password" required></div><button class="btn" style="width:100%;justify-content:center">שמירה</button></form>`);
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    const b = form(e.target);
    if (b.password !== b.password2) return toast('הסיסמאות לא תואמות', true);
    try { await api('/api/auth/reset', { method: 'POST', body: { token: q.get('t'), password: b.password } }); toast('הסיסמה נשמרה'); go('/login'); } catch (er) { fail(er); }
  };
}, { public: true });

// ---------- dashboard ----------
on(/^\/$/, async (m, q, main) => {
  const days = +(q.get('days') || 30);
  const d = await api('/api/dashboard?days=' + days);
  const labels = d.per_day.map((_, i) => { const t = new Date((nowS() - (d.days - 1 - i) * DAY) * 1000); return `${t.getDate()}/${t.getMonth() + 1}`; });
  const maxTop = Math.max(1, ...d.top.map((x) => x.total));
  main.innerHTML = top('לוח בקרה', `<select id="days" style="width:auto">${[7, 30, 90].map((x) => `<option value="${x}" ${x === days ? 'selected' : ''}>${x} ימים</option>`).join('')}</select>`) + `
    ${d.license && d.license.plan === 'trial' ? `<div class="banner blue">תקופת ניסיון: נותרו ${d.license.days} ימים. ${ME.user.role === 'dealer' ? '<a href="#/billing">לרכישת מנוי</a>' : ''}</div>` : ''}
    <div class="grid g4" style="margin-bottom:16px">
      <div class="kpi"><div class="l">לקוחות</div><div class="v">${fmt(d.customers)}</div></div>
      <div class="kpi"><div class="l">מכשירים</div><div class="v">${fmt(d.devices)}</div><div class="s">${fmt(d.devices_seen)} עודכנו ב-3 שעות האחרונות</div></div>
      <div class="kpi"><div class="l">תוכנות מחוברות</div><div class="v">${fmt(d.agents_online)} <span class="muted" style="font-size:16px">/ ${fmt(d.agents - d.agents_offline_mode)}</span></div><div class="s">${d.agents_offline_mode ? fmt(d.agents_offline_mode) + ' בגרסת אופליין' : ' '}</div></div>
      <div class="kpi"><div class="l">התרעות פתוחות</div><div class="v" style="color:${d.alerts.length ? 'var(--bad)' : 'var(--ok)'}">${fmt(d.alerts.length)}</div></div>
    </div>
    <div class="grid g2">
      <div class="card"><h2>עמודים ליום · ${days} ימים</h2>${barChart(d.per_day, labels)}</div>
      <div class="card"><h2>הלקוחות שהדפיסו הכי הרבה</h2>${d.top.length ? d.top.map((x) => `<div class="hbar"><a class="n" href="#/customers/${x.customer_id}">${esc(x.name)}</a><div class="b"><i style="width:${(x.total / maxTop) * 100}%"></i></div><div class="v">${fmt(x.total)}</div></div>`).join('') : '<div class="empty">אין עדיין נתונים</div>'}</div>
    </div>
    <div class="card"><h2>התרעות פתוחות<span class="sp"></span><a class="small" href="#/alerts">לכל ההתרעות</a></h2>${alertsTable(d.alerts)}</div>`;
  $('#days').onchange = (e) => go('/?days=' + e.target.value);
  bindAlerts(main);
});
function alertsTable(list, withCustomer = true) {
  if (!list.length) return '<div class="empty">אין התרעות פתוחות</div>';
  return `<div class="tw"><table><thead><tr><th>חומרה</th>${withCustomer ? '<th>לקוח</th>' : ''}<th>מכשיר</th><th>התרעה</th><th>מאז</th><th></th></tr></thead><tbody>
    ${list.map((a) => `<tr><td><span class="tag ${a.severity}">${SEV_HE[a.severity] || a.severity}</span></td>${withCustomer ? `<td><a href="#/customers/${a.customer_id}">${esc(a.customer)}</a></td>` : ''}
    <td>${a.device_id ? `<a href="#/devices/${a.device_id}">${esc(a.label || a.model || 'מכשיר')}</a> <span class="muted small">${esc(a.ip || '')}</span>` : '<span class="muted">תוכנה</span>'}</td>
    <td>${esc(a.message)}</td><td class="small">${ago(a.started_at)}</td><td>${a.resolved_at ? `<span class="muted small">נסגר ${ago(a.resolved_at)}</span>` : `<div class="btns"><button class="btn sm" data-opencall="${a.id}" data-c="${a.customer_id}" data-d="${a.device_id || ''}" data-m="${esc(a.message)}">פתח קריאה</button><button class="btn sm sec" data-resolve="${a.id}">סגור</button></div>`}</td></tr>`).join('')}</tbody></table></div>`;
}
function bindAlerts(root) {
  $$('[data-opencall]', root).forEach((b) => (b.onclick = () => callDialog({ customer_id: b.dataset.c, device_id: b.dataset.d, alert_id: b.dataset.opencall, title: b.dataset.m })));
  $$('[data-resolve]', root).forEach((b) => (b.onclick = async () => {
    try { await api(`/api/alerts/${b.dataset.resolve}/resolve`, { method: 'POST' }); b.closest('tr').remove(); } catch (e) { fail(e); }
  }));
}

// ---------- customers ----------
function customerForm(c = {}) {
  const isSuper = ME.user.role === 'super';
  return `${isSuper && !c.id ? `<div class="f"><label>משכיר</label><select name="dealer_id">${DEALERS.map((d) => `<option value="${d.id}" ${String(d.id) === curDealer ? 'selected' : ''}>${esc(d.company)}</option>`).join('')}</select></div>` : ''}
    <div class="f"><label>שם הלקוח</label><input name="name" value="${esc(c.name)}" required></div>
    <div class="row"><div class="f"><label>איש קשר</label><input name="contact" value="${esc(c.contact)}"></div><div class="f"><label>טלפון</label><input name="phone" value="${esc(c.phone)}" type="tel"></div></div>
    <div class="f"><label>מייל</label><input name="email" value="${esc(c.email)}" type="email"></div>
    <div class="f"><label>כתובת</label><input name="address" value="${esc(c.address)}"></div>
    <div class="f"><label>הערות</label><input name="notes" value="${esc(c.notes)}"></div>`;
}
on(/^\/customers$/, async (m, q, main) => {
  const { customers } = await api('/api/customers');
  const canEdit = ME.user.role !== 'tech';
  let sort = (ME.prefs && ME.prefs.customers_sort) || 'name';
  const sorters = {
    name: (a, b) => a.name.localeCompare(b.name, 'he'),
    created: (a, b) => (b.created_at || 0) - (a.created_at || 0),
    usage: (a, b) => (b.usage30 || 0) - (a.usage30 || 0) || a.name.localeCompare(b.name, 'he'),
  };
  const render = (filter = '') => {
    const list = customers.filter((c) => !filter || (c.name + ' ' + (c.contact || '') + ' ' + (c.phone || '')).toLowerCase().includes(filter.toLowerCase()))
      .sort(sorters[sort] || sorters.name);
    $('#tbl').innerHTML = list.length ? `<table><thead><tr><th>לקוח</th>${ME.user.role === 'super' && !curDealer ? '<th>משכיר</th>' : ''}<th>איש קשר</th><th>טלפון</th><th class="num">מכשירים</th><th class="num">דפים (30 יום)</th>${sort === 'created' ? '<th>נוצר</th>' : ''}<th>תוכנה</th><th>התרעות</th></tr></thead><tbody>
      ${list.map((c) => `<tr class="click" data-href="/customers/${c.id}"><td><b>${esc(c.name)}</b></td>${ME.user.role === 'super' && !curDealer ? `<td class="small">${esc(c.dealer)}</td>` : ''}<td>${esc(c.contact || '')}</td><td>${esc(c.phone || '')}</td>
      <td class="num">${c.devices}</td><td class="num">${c.usage30 ? fmt(c.usage30) : '<span class="muted">–</span>'}</td>${sort === 'created' ? `<td class="small">${c.created_at ? dt(c.created_at).split(' ')[0] : ''}</td>` : ''}<td>${!c.agents_count ? '<span class="muted small">אין</span>' : c.agent_seen ? (nowS() - c.agent_seen < 900 ? '<span class="dot ok"></span>' : `<span class="dot bad"></span> <span class="small muted">${ago(c.agent_seen)}</span>`) : '<span class="tag blue">אופליין / טרם הותקן</span>'}</td>
      <td>${c.alerts ? `<span class="tag critical">${c.alerts}</span>` : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">אין לקוחות עדיין</div>';
    $$('tr[data-href]').forEach((tr) => (tr.onclick = () => go(tr.dataset.href)));
  };
  main.innerHTML = top('לקוחות', canEdit ? '<button class="btn" id="add">+ לקוח חדש</button>' : '') +
    `<div class="card"><div class="listbar"><div class="f"><input id="flt" placeholder="חיפוש…" aria-label="חיפוש לקוח"></div>
      <div class="f sortf"><label for="srt">מיון</label><select id="srt"><option value="name">א–ב</option><option value="created">חדשים קודם</option><option value="usage">שימוש (30 יום)</option></select></div></div>
      <div class="tw" id="tbl"></div></div>`;
  $('#srt').value = sort;
  render();
  $('#flt').oninput = (e) => render(e.target.value);
  $('#srt').onchange = (e) => {
    sort = e.target.value; render($('#flt').value);
    ME.prefs = { ...(ME.prefs || {}), customers_sort: sort };
    api('/api/me/prefs', { method: 'PUT', body: { customers_sort: sort } }).catch(() => {});   // remembered for this user on every device
  };
  if (canEdit) $('#add').onclick = () => modal('לקוח חדש', customerForm(), async (bg) => {
    const r = await api('/api/customers', { method: 'POST', body: form(bg) });
    go('/customers/' + r.id);
  });
});

on(/^\/customers\/(\d+)$/, async (m, q, main) => {
  const id = m[1];
  const d = await api('/api/customers/' + id);
  const c = d.customer;
  const canEdit = ME.user.role !== 'tech';
  const visible = d.devices.filter((x) => !x.hidden);
  const lastReadTs = d.reads.length ? d.reads[0].ts : null;
  const lastBatch = d.reads.filter((r) => r.ts === lastReadTs);
  main.innerHTML = top(esc(c.name), `${canEdit ? '<button class="btn sec" id="edit">עריכה</button>' : ''}<button class="btn sec" id="qrcall">QR לקריאת שירות</button><button class="btn" id="read">${I('reads', 16)} קרא מונה</button>`, 'center') + `
    <div class="muted sub-c">${[c.contact, c.phone, c.email, c.address].filter(Boolean).map(esc).join(' · ')}</div>
    <div class="card"><h2>תוכנות קריאת מונים<span class="sp"></span>${canEdit ? '<button class="btn sm" id="newc">+ תוכנה מחוברת לענן</button><button class="btn sm sec" id="newo">+ גרסת אופליין</button>' : ''}</h2>
      ${d.agents.length ? `<div class="tw"><table><thead><tr><th>סוג</th><th>מצב</th><th>מחשב</th><th>גרסה</th><th>נוצר</th><th>קישור להתקנה</th></tr></thead><tbody>
      ${d.agents.map((a) => `<tr style="${a.revoked ? 'opacity:.45' : ''}"><td>${a.mode === 'offline' ? 'אופליין' : 'ענן'}${a.label ? ` · ${esc(a.label)}` : ''}</td><td>${a.revoked ? '<span class="tag">בוטל</span>' : agentDot(a)}</td>
        <td>${esc(a.hostname || '—')}${connIssue(a)}${a.dup_host && a.dup_at && nowS() - a.dup_at < 7 * DAY ? `<div class="small" style="margin-top:3px"><span class="tag critical" title="אותו קישור התקנה הותקן על שני מחשבים. מומלץ להסיר מאחד מהם, או ליצור תוכנה נפרדת לכל מחשב.">מותקן גם על ${esc(a.dup_host)}</span></div>` : ''}</td><td class="small">${esc(a.version || '')}</td><td class="small">${dd(a.created_at)}</td>
        <td>${a.revoked ? '' : `<div class="btns"><button class="btn sm sec" data-copy="${esc(a.link)}">העתק קישור</button>
          <a class="btn sm wa" target="_blank" href="https://wa.me/${(c.phone || '').replace(/\D/g, '').replace(/^0/, '972')}?text=${encodeURIComponent(`שלום, זה הקישור להתקנת תוכנת קריאת המונים:\n${a.link}\nמורידים, פותחים ולוחצים "אישור" עד הסוף. תודה!`)}">וואטסאפ</a>
          <button class="btn sm sec" data-mail="${a.id}">מייל</button>${canEdit ? `<button class="btn sm bad" data-revoke="${a.id}">ביטול</button>` : ''}</div>`}</td></tr>`).join('')}</tbody></table></div>`
        : `<div class="empty">עדיין לא נוצרה תוכנה ללקוח הזה.<br><span class="small">צור תוכנה ושלח ללקוח את הקישור בוואטסאפ או במייל – הוא מתקין בלחיצות "אישור".</span></div>`}
    </div>
    <div class="card"><h2>קריאות שירות<span class="sp"></span><button class="btn sm" id="newcall">+ פתח קריאה</button></h2>${callsSection(d.calls)}</div>
    <div class="card"><h2>מכשירים (${visible.length})</h2>${devicesTable(visible, false)}</div>
    ${d.alerts.length ? `<div class="card"><h2>התרעות פתוחות</h2>${alertsTable(d.alerts.map((a) => ({ ...a, customer: c.name, ...(d.devices.find((x) => x.id === a.device_id) || {}), id: a.id })), false)}</div>` : ''}
    <div class="card"><h2>קריאות מונה<span class="sp"></span>${d.reads.length ? '<button class="btn sm sec" id="rx">Excel</button><button class="btn sm sec" id="rp">PDF</button>' : ''}</h2>
      ${lastBatch.length ? `<p class="small muted">קריאה אחרונה: ${dt(lastReadTs)} · סיכום מאז הקריאה הקודמת: <b class="delta">${fmt(lastBatch.reduce((s, r) => s + (r.d_total || 0), 0))}</b> עמודים</p>` : ''}
      ${readsTable(d.reads, false)}</div>
    ${d.devices.some((x) => x.hidden) ? `<div class="card"><h2>מכשירים מוסתרים</h2>${devicesTable(d.devices.filter((x) => x.hidden), false)}</div>` : ''}`;
  $$('tr[data-href]', main).forEach((tr) => (tr.onclick = () => go(tr.dataset.href)));
  bindAlerts(main);
  bindReadsDelete(main);
  $$('[data-copy]', main).forEach((b) => (b.onclick = () => { navigator.clipboard.writeText(b.dataset.copy); toast('הקישור הועתק'); }));
  $$('[data-mail]', main).forEach((b) => (b.onclick = () => modal('שליחת קישור במייל', `<div class="f"><label>מייל הלקוח</label><input name="email" type="email" value="${esc(c.email)}"></div>`, async (bg) => {
    await api(`/api/agents/${b.dataset.mail}/send`, { method: 'POST', body: { email: val(bg, 'email') } }); toast('נשלח');
  }, 'שליחה')));
  $$('[data-revoke]', main).forEach((b) => (b.onclick = async () => {
    if (!(await confirmBox('לבטל את התוכנה? היא תפסיק לשלוח נתונים והקישור יפסיק לעבוד.', 'ביטול התוכנה'))) return;
    await api('/api/agents/' + b.dataset.revoke, { method: 'DELETE' }).catch(fail); route();
  }));
  const newAgent = (mode) => modal(mode === 'offline' ? 'גרסת אופליין (ללא אינטרנט)' : 'תוכנה מחוברת לענן',
    `${mode === 'offline' ? '<p class="small muted">לאתרים מאובטחים: התוכנה לא מתקשרת לאינטרנט בכלל. הלקוח מפיק קובץ דוח מוצפן ושולח לך, ואתה מייבא אותו במסך "ייבוא קובץ אופליין".</p>' : '<p class="small muted">התוכנה תרוץ ברקע במחשב הלקוח ותעדכן את הנתונים אוטומטית. בעבודה עם סטיק – הנתונים נשמרים ונשלחים כשיש חיבור.</p>'}
     <div class="f"><label>תיאור (לא חובה) – למשל "מחשב מזכירות"</label><input name="label"></div>`, async (bg) => {
      await api(`/api/customers/${id}/agents`, { method: 'POST', body: { mode, label: val(bg, 'label') } });
      toast('התוכנה נוצרה – שלח ללקוח את הקישור'); route();
    }, 'יצירה');
  if (canEdit) {
    $('#newc').onclick = () => newAgent('cloud');
    $('#newo').onclick = () => newAgent('offline');
    $('#edit').onclick = () => {
      const bg = modal('עריכת לקוח', customerForm(c) + '<hr style="border:0;border-top:1px solid var(--line);margin:16px 0"><button class="btn sm bad" id="delc">מחיקת הלקוח וכל הנתונים שלו</button>', async (b) => {
        await api('/api/customers/' + id, { method: 'PUT', body: form(b) }); route();
      });
      $('#delc', bg).onclick = async () => {
        bg.remove();
        if (!(await confirmBox(`למחוק את ${c.name} כולל כל המכשירים, ההיסטוריה וקריאות המונה? לא ניתן לשחזר.`, 'מחיקה'))) return;
        await api('/api/customers/' + id, { method: 'DELETE' }); go('/customers');
      };
    };
  }
  $('#read').onclick = () => meterReadDialog(id, visible);
  $('#newcall').onclick = () => callDialog({ customer_id: id });
  $('#qrcall').onclick = () => {
    const bg = modal('QR לפתיחת קריאת שירות', `<p class="small muted">מדפיסים ומדביקים על המכונה. מי שסורק פותח קריאה בלי להתחבר, ואתה מקבל התרעה לטלפון${ME.dealer && ME.dealer.qr_email ? ' ובמייל' : ''}.</p>
      <div style="text-align:center">${qrSvg(d.report_url, 6)}</div><p class="small" style="text-align:center;direction:ltr;word-break:break-all"><a href="${esc(d.report_url)}" target="_blank" rel="noopener">${esc(d.report_url)}</a></p>
      <div class="btns"><button class="btn" id="qrprint">הדפסת מדבקה</button>${ME.user.role !== 'tech' ? '<button class="btn sec" id="qrrot">החלפת קוד</button>' : ''}</div>`);
    $('.modal svg', bg).style.cssText = 'width:220px;height:220px';
    $('#qrprint', bg).onclick = () => printQrSticker(c.name, d.report_url);
    const rot = $('#qrrot', bg);
    if (rot) rot.onclick = async () => { if (!(await confirmBox('להחליף את הקוד? מדבקות ישנות יפסיקו לעבוד ויהיה צריך להדביק חדשות.', 'החלפה'))) return; await api(`/api/customers/${id}/report-token`, { method: 'POST' }); bg.remove(); toast('הקוד הוחלף'); route(); };
  };
  bindCalls(main);
  const exp = (kind) => {
    const h = ['תאריך', 'מכשיר', 'מס׳ סידורי', 'מונה כולל', 'שחור-לבן', 'צבע', 'A3', 'הפרש כולל', 'הפרש ש"ל', 'הפרש צבע', 'הפרש A3', 'הערה'];
    const rows = d.reads.map((r) => [dt(r.ts), r.label || r.model, r.serial, r.total, r.bw, r.color, r.large, r.d_total, r.d_bw, r.d_color, r.d_large, r.note || '']);
    kind === 'x' ? xlsx(`קריאות מונה - ${c.name}`, `קריאות מונה – ${c.name}`, h, rows) : printPdf(`קריאות מונה – ${c.name}`, h, rows);
  };
  if ($('#rx')) { $('#rx').onclick = () => exp('x'); $('#rp').onclick = () => exp('p'); }
});
function meterReadDialog(customerId, devices) {
  if (!devices.length) return toast('אין מכשירים ללקוח', true);
  modal('קריאת מונה', `<p class="small muted">המערכת תשמור את המונים הנוכחיים של כל המכשירים ותחשב את ההפרש מהקריאה הקודמת.</p>
    ${devices.map((x) => `<label class="chk"><input type="checkbox" name="d${x.id}" checked> ${esc(x.label || x.model || x.serial)} <span class="muted small">· ${fmt(x.total)} · עודכן ${ago(x.last_seen)}</span></label>`).join('')}
    <div class="f" style="margin-top:12px"><label>הערה (לא חובה)</label><input name="note" placeholder="למשל: קריאה לחודש נובמבר"></div>`, async (bg) => {
    const ids = devices.filter((x) => $(`[name="d${x.id}"]`, bg).checked).map((x) => x.id);
    if (!ids.length) { toast('לא נבחרו מכשירים', true); return false; }
    const r = await api('/api/meter-reads', { method: 'POST', body: { customer_id: +customerId, device_ids: ids, note: val(bg, 'note') } });
    toast(`נשמרו ${r.count} קריאות`); route();
  }, 'שמירת קריאה');
}
const ISSUE_HE = { dns: 'בעיית DNS', tcp: 'אין חיבור לשרת', tls: 'בעיית תעודת אבטחה', filter_tls: 'הסינון חוסם את תעודת האבטחה', blocked: 'חסום ע״י סינון', proxy: 'בעיית פרוקסי', http: 'תשובה לא צפויה מהשרת', offline: 'אין אינטרנט' };
function connIssue(a) {
  if (!a.conn_issue) return '';
  let i = {};
  try { i = JSON.parse(a.conn_issue); } catch { return ''; }
  const label = (ISSUE_HE[i.category] || 'בעיית חיבור') + (i.filter ? ` (${i.filter})` : '');
  const when = i.since ? `${dt(i.since)}${i.until ? ' – ' + dt(i.until) : ''}` : dt(a.conn_issue_at);
  return `<div class="small" style="margin-top:3px"><span class="tag warning" title="${esc([i.summary, i.detail, i.server].filter(Boolean).join(' · '))}">${esc(label)}</span> <span class="muted">${esc(when)}${i.count > 1 ? ` · ${i.count} ניסיונות` : ''}</span></div>`;
}
function devicesTable(list, withCustomer = true) {
  if (!list.length) return '<div class="empty">אין מכשירים עדיין. ברגע שהתוכנה תותקן אצל הלקוח, המדפסות יופיעו כאן אוטומטית.</div>';
  return `<div class="tw"><table><thead><tr>${withCustomer ? '<th>לקוח</th>' : ''}<th>מכשיר</th><th>מס׳ סידורי</th><th>IP</th><th class="num">מונה כולל</th><th class="num">ש"ל</th><th class="num">צבע</th><th class="num">A3</th><th>טונר</th><th>מצב</th><th>עדכון</th></tr></thead><tbody>
    ${list.map((d) => `<tr class="click" data-href="/devices/${d.id}">${withCustomer ? `<td>${esc(d.customer)}</td>` : ''}
      <td><b>${esc(d.label || d.model || '—')}</b>${d.label ? `<div class="small muted">${esc(d.model || '')}</div>` : `<div class="small muted">${esc(d.manufacturer || '')}${d.location ? ' · ' + esc(d.location) : ''}</div>`}</td>
      <td><span class="code small">${esc(d.serial)}</span></td><td class="small">${esc(d.ip || '')}</td>
      <td class="num">${fmt(d.total)}</td><td class="num">${fmt(d.bw)}</td><td class="num">${d.is_color ? fmt(d.color) : '—'}</td><td class="num">${fmt(d.large)}</td>
      <td>${tonerMini(d.supplies, ME.dealer ? ME.dealer.toner_threshold : 15)}</td><td>${devStatus(d)}</td><td class="small">${ago(d.last_seen)}</td></tr>`).join('')}</tbody></table></div>`;
}
function readsTable(list, withCustomer = true) {
  if (!list.length) return '<div class="empty">עדיין אין קריאות מונה. לחץ "קרא מונה" כדי לשמור קריאה.</div>';
  const canDel = ME.user.role !== 'tech';
  return `<div class="tw"><table><thead><tr><th>תאריך</th>${withCustomer ? '<th>לקוח</th>' : ''}<th>מכשיר</th><th class="num">מונה כולל</th><th class="num">ש"ל</th><th class="num">צבע</th><th class="num">A3</th><th class="num">+ כולל</th><th class="num">+ ש"ל</th><th class="num">+ צבע</th><th class="num">+ A3</th><th>הערה</th>${canDel ? '<th></th>' : ''}</tr></thead><tbody>
  ${list.map((r) => `<tr><td class="small">${dt(r.ts)}</td>${withCustomer ? `<td><a href="#/customers/${r.customer_id}">${esc(r.customer)}</a></td>` : ''}<td>${esc(r.label || r.model || r.serial)}</td>
    <td class="num">${fmt(r.total)}</td><td class="num">${fmt(r.bw)}</td><td class="num">${fmt(r.color)}</td><td class="num">${fmt(r.large)}</td>
    <td class="num delta">${r.prev_id ? fmt(r.d_total) : '<span class="muted small">ראשונה</span>'}</td><td class="num delta">${r.prev_id ? fmt(r.d_bw) : ''}</td><td class="num delta">${r.prev_id ? fmt(r.d_color) : ''}</td><td class="num delta">${r.prev_id ? fmt(r.d_large) : ''}</td>
    <td class="small">${esc(r.note || '')}</td>${canDel ? `<td><button class="btn sm sec" data-delread="${r.id}" title="מחיקה" aria-label="מחיקה">&times;</button></td>` : ''}</tr>`).join('')}</tbody></table></div>`;
}
function bindReadsDelete(root) {
  $$('[data-delread]', root).forEach((b) => (b.onclick = async () => {
    if (!(await confirmBox('למחוק את הקריאה?', 'מחיקה'))) return;
    try { await api('/api/meter-reads/' + b.dataset.delread, { method: 'DELETE' }); route(); } catch (e) { fail(e); }
  }));
}

// ---------- devices ----------
on(/^\/devices$/, async (m, q, main) => {
  const { devices } = await api('/api/devices');
  main.innerHTML = top('מכשירים', '<button class="btn sec" id="x">Excel</button><button class="btn sec" id="p">PDF</button>') +
    `<div class="card"><div class="row" style="max-width:640px;margin-bottom:12px"><input id="flt" placeholder="חיפוש לפי לקוח / דגם / סידורי / IP"><select id="fs"><option value="">כל המצבים</option><option value="alert">עם התרעה / טונר נמוך</option><option value="stale">לא עודכנו</option></select></div><div id="tbl"></div></div>`;
  const th = ME.dealer ? ME.dealer.toner_threshold : 15;
  const filtered = () => {
    const f = $('#flt').value.toLowerCase(), s = $('#fs').value;
    return devices.filter((d) => !d.hidden).filter((d) => !f || [d.customer, d.model, d.serial, d.ip, d.label, d.manufacturer].join(' ').toLowerCase().includes(f)).filter((d) => {
      if (s === 'stale') return !d.last_seen || nowS() - d.last_seen > 3 * 3600;
      if (s === 'alert') { let sup = []; try { sup = JSON.parse(d.supplies || '[]'); } catch {} return sup.some((x) => TONER.includes(+x.type) && x.pct !== null && x.pct <= th) || (d.status || '').includes('"reachable":false'); }
      return true;
    });
  };
  const render = () => { $('#tbl').innerHTML = devicesTable(filtered()); $$('tr[data-href]', main).forEach((tr) => (tr.onclick = () => go(tr.dataset.href))); };
  render();
  $('#flt').oninput = render; $('#fs').onchange = render;
  const exp = (k) => {
    const h = ['לקוח', 'יצרן', 'דגם', 'מס׳ סידורי', 'IP', 'מונה כולל', 'שחור-לבן', 'צבע', 'A3', 'טונרים', 'עדכון אחרון'];
    const rows = filtered().map((d) => { let s = []; try { s = JSON.parse(d.supplies || '[]'); } catch {} return [d.customer, d.manufacturer, d.label || d.model, d.serial, d.ip, d.total, d.bw, d.color, d.large, s.filter((x) => TONER.includes(+x.type)).map((x) => `${COLOR_HE[x.color]} ${x.pct ?? '?'}%`).join(' | '), dt(d.last_seen)]; });
    k === 'x' ? xlsx('מכשירים', 'רשימת מכשירים', h, rows) : printPdf('רשימת מכשירים', h, rows);
  };
  $('#x').onclick = () => exp('x'); $('#p').onclick = () => exp('p');
});
on(/^\/devices\/(\d+)$/, async (m, q, main) => {
  const r = await api('/api/devices/' + m[1]);
  const d = r.device;
  let st = {};
  try { st = JSON.parse(d.status || '{}'); } catch {}
  const pts = r.readings.filter((x) => x.total !== null).map((x) => ({ t: x.ts, v: x.total }));
  main.innerHTML = top(esc(d.label || d.model || d.serial), `<button class="btn sec" id="edit">עריכה</button><button class="btn" id="read">${I('reads', 16)} קריאת מונה</button>`) + `
    <div class="muted" style="margin:-10px 0 16px"><a href="#/customers/${r.customer.id}">${esc(r.customer.name)}</a> · ${esc(d.manufacturer || '')} ${esc(d.model || '')} · ${devStatus(d)}</div>
    <div class="grid g4" style="margin-bottom:16px">
      <div class="kpi"><div class="l">מונה כולל</div><div class="v">${fmt(d.total)}</div></div>
      <div class="kpi"><div class="l">שחור-לבן</div><div class="v">${fmt(d.bw)}</div></div>
      ${d.is_color ? `<div class="kpi"><div class="l">צבע</div><div class="v">${fmt(d.color)}</div></div>` : ''}
      <div class="kpi"><div class="l">A3 / Large</div><div class="v">${fmt(d.large)}</div></div>
    </div>
    <div class="grid g2">
      <div class="card"><h2>חומרים מתכלים</h2>${tonerBars(d.supplies, r.forecast)}${Object.keys(r.forecast).length ? '<p class="small muted">~ימים = הערכה לפי קצב הצריכה בשבועות האחרונים</p>' : ''}</div>
      <div class="card"><h2>פרטי מכשיר</h2><table>
        <tr><td class="muted">מס׳ סידורי</td><td><span class="code">${esc(d.serial)}</span></td></tr><tr><td class="muted">כתובת IP</td><td>${esc(d.ip || '')}</td></tr>
        <tr><td class="muted">MAC</td><td><span class="code">${esc(d.mac || '—')}</span></td></tr><tr><td class="muted">מיקום</td><td>${esc(d.location || '—')}</td></tr>
        <tr><td class="muted">סוג</td><td>${d.is_color ? 'צבעוני' : 'שחור-לבן'}</td></tr><tr><td class="muted">פרופיל קריאה</td><td>${d.profile === 'ipp' ? 'IPP (תקן כללי)' : esc(d.profile || 'generic')}${d.is_color && (!d.profile || d.profile === 'generic') ? ' <span class="tag warning">פיצול צבע/ש"ל לא זמין עדיין</span>' : ''}</td></tr>
        <tr><td class="muted">נראה לראשונה</td><td>${dt(d.first_seen)}</td></tr><tr><td class="muted">עדכון אחרון</td><td>${dt(d.last_seen)} (${ago(d.last_seen)})</td></tr>
        ${devIssues(d).length ? `<tr><td class="muted">בעיות</td><td>${devIssues(d).map(esc).join(' · ')}</td></tr>` : ''}</table>
        ${ME.user.role !== 'tech' ? `<div class="walkreq"><button class="btn sm sec" id="walk" ${d.walk_req ? 'disabled' : ''}>${d.walk_req ? 'סריקת SNMP ממתינה…' : 'בקש סריקת SNMP מלאה'}</button>
          <span class="small muted">למכונה שלא מציגה תופים / מונים נכונים: התוכנה תסרוק אותה בפעם הבאה שהיא מתעדכנת (עד כרבע שעה), והסריקה תישלח לבניית פרופיל.</span></div>` : ''}</div>
    </div>
    <div class="card"><h2>מונה כולל לאורך זמן</h2>${lineChart(pts)}</div>
    <div class="card"><h2>קריאות מונה</h2>${readsTable(r.reads.map((x) => ({ ...x, model: d.model, label: d.label, serial: d.serial })), false)}</div>
    <div class="card"><h2>היסטוריית התרעות</h2>${r.alerts.length ? alertsTable(r.alerts.map((a) => ({ ...a, label: d.label, model: d.model, ip: d.ip })), false) : '<div class="empty">אין התרעות</div>'}</div>`;
  bindAlerts(main);
  bindReadsDelete(main);
  $('#read').onclick = () => meterReadDialog(d.customer_id, [d]);
  if ($('#walk')) $('#walk').onclick = async () => { await api('/api/devices/' + d.id + '/walk', { method: 'POST' }).catch(fail); toast('הבקשה נשלחה – הסריקה תתבצע בעדכון הבא של התוכנה'); route(); };
  $('#edit').onclick = () => {
    const bg = modal('עריכת מכשיר', `<div class="f"><label>שם / תיאור</label><input name="label" value="${esc(d.label)}" placeholder="${esc(d.model)}"></div>
      <div class="f"><label>מיקום</label><input name="location" value="${esc(d.location)}" placeholder="למשל: חדר מורים"></div>
      <label class="chk"><input type="checkbox" name="hidden" ${d.hidden ? 'checked' : ''}> הסתר מכשיר (לא יופיע בדוחות)</label>
      ${ME.user.role !== 'tech' ? '<hr style="border:0;border-top:1px solid var(--line);margin:16px 0"><button class="btn sm bad" id="deld">מחיקת המכשיר וההיסטוריה</button>' : ''}`, async (b) => {
      await api('/api/devices/' + d.id, { method: 'PUT', body: form(b) }); route();
    });
    const del = $('#deld', bg);
    if (del) del.onclick = async () => { bg.remove(); if (!(await confirmBox('למחוק את המכשיר וכל ההיסטוריה שלו?', 'מחיקה'))) return; await api('/api/devices/' + d.id, { method: 'DELETE' }); go('/customers/' + d.customer_id); };
  };
});


// ---------- service calls ----------
const CALL_ST = { open: ['פתוחה', 'warning'], accepted: ['בטיפול', 'blue'], done: ['בוצעה', 'ok'], cancelled: ['בוטלה', ''] };
const QUICK_ACTIONS = ['הוחלף טונר', 'שוחררה תקיעת נייר', 'הוחלף תוף', 'ניקוי המכשיר', 'הוחלפה יחידת Fuser', 'הוחלפו גלגלות הזנה', 'עדכון קושחה', 'הגדרת רשת / סריקה', 'הדרכת משתמש'];
async function callDialog(pre = {}) {
  const isTech = ME.user.role === 'tech';
  const [{ customers }, { users }] = await Promise.all([api('/api/customers'), isTech ? { users: [] } : api('/api/calls/assignees')]);
  const bg = modal('קריאת שירות חדשה', `
    <div class="f"><label>לקוח</label><select name="customer_id">${customers.map((c) => `<option value="${c.id}" ${String(c.id) === String(pre.customer_id) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
    <div class="f"><label>מכשיר (לא חובה)</label><select name="device_id"><option value="">— כללי —</option></select></div>
    <div class="f"><label>נושא</label><input name="title" value="${esc(pre.title || '')}" placeholder="למשל: תקיעת נייר במגש 2" required></div>
    <div class="f"><label>פרטים</label><input name="description" placeholder="איש קשר, שעות, הערות…"></div>
    <div class="row"><div class="f"><label>דחיפות</label><select name="priority"><option value="normal">רגילה</option><option value="urgent">דחופה</option></select></div>
    ${isTech ? '' : `<div class="f"><label>טכנאי</label><select name="assigned_to"><option value="">— ללא שיוך —</option>${users.map((u) => `<option value="${u.id}">${esc(u.name || u.email)}${u.role === 'dealer' ? ' (אני)' : ''}</option>`).join('')}</select></div>`}</div>
    <p class="small muted">${isTech ? 'הקריאה תשויך אליך.' : 'הטכנאי יקבל התרעה לטלפון ומייל עם פרטי הקריאה.'}</p>`, async (b) => {
    const f = form(b);
    if (!f.title) { toast('יש להזין נושא', true); return false; }
    await api('/api/calls', { method: 'POST', body: { ...f, alert_id: pre.alert_id || null } });
    toast('הקריאה נפתחה'); route();
  }, 'פתיחת קריאה');
  const csel = $('[name="customer_id"]', bg), dsel = $('[name="device_id"]', bg);
  const loadDevices = async () => {
    try {
      const { devices } = await api('/api/devices?customer=' + csel.value);
      dsel.innerHTML = '<option value="">— כללי —</option>' + devices.filter((x) => !x.hidden).map((x) => `<option value="${x.id}" ${String(x.id) === String(pre.device_id) ? 'selected' : ''}>${esc(x.label || x.model || x.serial)} · ${esc(x.ip || '')}</option>`).join('');
    } catch {}
  };
  csel.onchange = loadDevices;
  loadDevices();
}
function closeCallDialog(call) {
  const bg = modal(`סגירת קריאה – ${call.customer || ''}`, `
    <p class="small muted">${esc(call.title)}${call.device_label || call.model ? ' · ' + esc(call.device_label || call.model) : ''}</p>
    <div class="f"><label>מה בוצע?</label><textarea name="actions" style="direction:rtl;text-align:right;font-family:inherit" required></textarea></div>
    <div class="btns" style="margin-bottom:10px">${QUICK_ACTIONS.map((q) => `<button type="button" class="btn sm sec" data-q="${esc(q)}">${esc(q)}</button>`).join('')}</div>
    ${call.alert_id ? '<label class="chk"><input type="checkbox" name="resolve_alert" checked> סגור גם את ההתרעה שממנה נפתחה הקריאה</label>' : ''}`, async (b) => {
    const f = form(b);
    if (!f.actions) { toast('יש לפרט מה בוצע', true); return false; }
    await api(`/api/calls/${call.id}/close`, { method: 'POST', body: f });
    toast('הקריאה נסגרה ונשמרה בהיסטוריה'); route();
  }, 'סגירת קריאה');
  const ta = $('[name="actions"]', bg);
  $$('[data-q]', bg).forEach((x) => (x.onclick = () => { ta.value = (ta.value.trim() ? ta.value.trim() + '\n' : '') + x.dataset.q; ta.focus(); }));
}
async function editCallDialog(call) {
  const { users } = await api('/api/calls/assignees');
  modal('עריכת קריאה', `<div class="f"><label>נושא</label><input name="title" value="${esc(call.title)}"></div>
    <div class="f"><label>פרטים</label><input name="description" value="${esc(call.description || '')}"></div>
    <div class="row"><div class="f"><label>דחיפות</label><select name="priority"><option value="normal">רגילה</option><option value="urgent" ${call.priority === 'urgent' ? 'selected' : ''}>דחופה</option></select></div>
    <div class="f"><label>טכנאי</label><select name="assigned_to"><option value="">— ללא שיוך —</option>${users.map((u) => `<option value="${u.id}" ${u.id === call.assigned_to ? 'selected' : ''}>${esc(u.name || u.email)}</option>`).join('')}</select></div></div>`, async (b) => {
    await api('/api/calls/' + call.id, { method: 'PUT', body: form(b) }); toast('נשמר'); route();
  });
}
function callCard(c, withCustomer = true) {
  const [stText, stCls] = CALL_ST[c.status] || [c.status, ''];
  const isTech = ME.user.role === 'tech';
  const mine = c.assigned_to === ME.user.id;
  const dev = c.device_label || c.model;
  return `<div class="card callc" style="margin-bottom:10px;border-inline-start:4px solid ${c.priority === 'urgent' ? 'var(--bad)' : 'var(--pri)'}">
    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <b style="font-size:16px">${esc(c.title)}</b>${c.priority === 'urgent' ? '<span class="tag critical">דחוף</span>' : ''}${c.source === 'qr' ? '<span class="tag blue">נפתחה ע״י הלקוח (QR)</span>' : ''}<span class="tag ${stCls}">${stText}</span>
      <span class="sp" style="flex:1"></span><span class="small muted">#${c.id} · נפתחה ${ago(c.created_at)}</span></div>
    <div class="small" style="margin:8px 0;line-height:1.9">
      ${withCustomer ? `${I('customers', 14)} <a href="#/customers/${c.customer_id}"><b>${esc(c.customer)}</b></a>${c.address ? ' · ' + I('pin', 14) + ' ' + esc(c.address) : ''}${c.customer_phone ? ` · ${I('phone', 14)} <a href="tel:${esc(c.customer_phone)}">${esc(c.customer_phone)}</a>` : ''}${c.contact ? ' · ' + esc(c.contact) : ''}<br>` : ''}
      ${dev ? `${I('devices', 14)} ${c.device_id ? `<a href="#/devices/${c.device_id}">${esc(dev)}</a>` : esc(dev)} ${c.ip ? '· ' + esc(c.ip) : ''}<br>` : ''}
      ${c.description ? `<span style="white-space:pre-line">${I('note', 14)} ${esc(c.description)}</span><br>` : ''}
      ${c.photo_ids ? `<span class="cphotos">${String(c.photo_ids).split(',').map((pid) => `<a href="/api/calls/${c.id}/photos/${+pid}" target="_blank" rel="noopener" title="פתיחת התמונה"><img src="/api/calls/${c.id}/photos/${+pid}" alt="תמונה מהלקוח" loading="lazy"></a>`).join('')}</span><br>` : ''}
      ${c.reporter_phone ? `${I('phone', 14)} מדווח: <a href="tel:${esc(c.reporter_phone)}">${esc(c.reporter_phone)}</a><br>` : ''}
      ${I('user', 14)} ${c.tech_name ? esc(c.tech_name) : '<span class="muted">לא שויך</span>'}${c.accepted_at ? ` · התקבלה ${ago(c.accepted_at)}` : ''}</div>
    <div class="btns">
      ${c.status === 'open' && (mine || !isTech) ? `<button class="btn sm sec" data-accept="${c.id}">${I('hand', 15)} קיבלתי – בטיפול</button>` : ''}
      ${(mine || !isTech) ? `<button class="btn sm" data-close="${c.id}">${I('check', 15)} סגירת קריאה</button>` : ''}
      ${!isTech ? `<button class="btn sm sec" data-editcall="${c.id}">עריכה / שיוך</button><button class="btn sm bad" data-cancel="${c.id}">ביטול</button>` : ''}
    </div></div>`;
}
function callsSection(calls) {
  const active = calls.filter((c) => c.status === 'open' || c.status === 'accepted');
  const done = calls.filter((c) => c.status === 'done' || c.status === 'cancelled');
  window.__calls = calls;
  return `${active.length ? active.map((c) => callCard(c, false)).join('') : '<div class="muted small" style="margin-bottom:10px">אין קריאות פתוחות</div>'}
    <h3 style="font-size:14px;margin:16px 0 8px">היסטוריית קריאות (${done.length})</h3>
    ${done.length ? `<div class="tw"><table><thead><tr><th>נפתחה</th><th>נסגרה</th><th>נושא</th><th>מכשיר</th><th>טכנאי</th><th>מה בוצע</th><th>מונה בסגירה</th><th>סטטוס</th></tr></thead><tbody>
    ${done.map((c) => `<tr><td class="small">${dt(c.created_at)}</td><td class="small">${dt(c.closed_at)}</td><td>${esc(c.title)}</td><td class="small">${esc(c.device_label || c.model || '—')}</td>
      <td>${esc(c.closer_name || c.tech_name || '—')}</td><td style="white-space:pre-line;min-width:220px">${esc(c.actions || '')}</td><td class="num">${fmt(c.counter_at_close)}</td>
      <td><span class="tag ${CALL_ST[c.status][1]}">${CALL_ST[c.status][0]}</span></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">אין עדיין קריאות שנסגרו</div>'}`;
}
function bindCalls(root) {
  const find = (id) => (window.__calls || []).find((c) => String(c.id) === String(id));
  $$('[data-accept]', root).forEach((b) => (b.onclick = async () => { try { await api(`/api/calls/${b.dataset.accept}/accept`, { method: 'POST' }); toast('סומן בטיפול'); route(); } catch (e) { fail(e); } }));
  $$('[data-close]', root).forEach((b) => (b.onclick = () => closeCallDialog(find(b.dataset.close))));
  $$('[data-editcall]', root).forEach((b) => (b.onclick = () => editCallDialog(find(b.dataset.editcall))));
  $$('[data-cancel]', root).forEach((b) => (b.onclick = () => {
    modal('ביטול קריאה', '<div class="f"><label>סיבה</label><input name="reason" placeholder="למשל: הלקוח פתר בעצמו"></div>', async (bg) => {
      await api(`/api/calls/${b.dataset.cancel}/cancel`, { method: 'POST', body: form(bg) }); route();
    }, 'ביטול הקריאה');
  }));
}
on(/^\/calls$/, async (m, q, main) => {
  const isTech = ME.user.role === 'tech';
  const tab = isTech ? 'active' : q.get('tab') || 'active';
  const { calls } = await api('/api/calls?status=' + tab);
  window.__calls = calls;
  main.innerHTML = top(isTech ? 'הקריאות שלי' : 'קריאות שירות', `<button class="btn" id="newcall">+ קריאה חדשה</button>`) + `
    ${isTech ? '<p class="small muted" style="margin-top:-8px">היסטוריית הקריאות של כל לקוח מופיעה בכרטיס הלקוח.</p>' : `<div class="btns" style="margin-bottom:14px"><a class="btn ${tab === 'active' ? '' : 'sec'}" href="#/calls">פתוחות</a><a class="btn ${tab === 'done' ? '' : 'sec'}" href="#/calls?tab=done">סגורות</a></div>`}
    ${tab === 'active'
      ? (calls.length ? calls.map((c) => callCard(c)).join('') : `<div class="card empty">${isTech ? 'אין קריאות פתוחות שמשויכות אליך' : 'אין קריאות פתוחות'}</div>`)
      : `<div class="card"><div class="tw"><table><thead><tr><th>נסגרה</th><th>לקוח</th><th>נושא</th><th>טכנאי</th><th>מה בוצע</th><th>סטטוס</th></tr></thead><tbody>
        ${calls.map((c) => `<tr><td class="small">${dt(c.closed_at)}</td><td><a href="#/customers/${c.customer_id}">${esc(c.customer)}</a></td><td>${esc(c.title)}</td><td>${esc(c.tech_name || '—')}</td><td style="white-space:pre-line;min-width:220px">${esc(c.actions || '')}</td><td><span class="tag ${CALL_ST[c.status][1]}">${CALL_ST[c.status][0]}</span></td></tr>`).join('') || '<tr><td colspan="6" class="empty">אין קריאות סגורות</td></tr>'}
        </tbody></table></div></div>`}`;
  $('#newcall').onclick = () => callDialog({});
  bindCalls(main);
});

// ---------- alerts ----------
on(/^\/alerts$/, async (m, q, main) => {
  const open = q.get('all') !== '1';
  const { alerts } = await api('/api/alerts?open=' + (open ? 1 : 0));
  main.innerHTML = top('התרעות', `<a class="btn sec" href="#/alerts${open ? '?all=1' : ''}">${open ? 'הצג גם סגורות' : 'רק פתוחות'}</a>`) + `<div class="card">${alertsTable(alerts)}</div>`;
  bindAlerts(main);
});

// ---------- meter reads ----------
function dateInput(name, t) { return `<input type="date" name="${name}" value="${new Date(t * 1000).toISOString().slice(0, 10)}">`; }
const fromDate = (s) => Math.floor(new Date(s + 'T00:00:00').getTime() / 1000);
on(/^\/reads$/, async (m, q, main) => {
  const { customers } = await api('/api/customers');
  const from = +(q.get('from') || nowS() - 62 * DAY), to = +(q.get('to') || nowS());
  const cid = q.get('customer') || '';
  const { reads } = await api(`/api/meter-reads?from=${from}&to=${to + DAY}${cid ? '&customer=' + cid : ''}`);
  main.innerHTML = top('קריאות מונה', '<button class="btn sec" id="x">Excel</button><button class="btn sec" id="p">PDF</button>') + `
    <div class="card noprint"><form id="f" class="row"><div><label>לקוח</label><select name="customer"><option value="">כל הלקוחות</option>${customers.map((c) => `<option value="${c.id}" ${String(c.id) === cid ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
      <div><label>מתאריך</label>${dateInput('from', from)}</div><div><label>עד תאריך</label>${dateInput('to', to)}</div><div style="flex:0"><button class="btn">הצג</button></div></form></div>
    <div class="card"><p class="small muted">כל שורה = קריאה ששמרת. העמודות עם + מציגות כמה הודפס מאז הקריאה הקודמת של אותו מכשיר.</p>${readsTable(reads)}</div>`;
  bindReadsDelete(main);
  $('#f').onsubmit = (e) => { e.preventDefault(); const b = form(e.target); go(`/reads?from=${fromDate(b.from)}&to=${fromDate(b.to)}&customer=${b.customer}`); };
  const exp = (k) => {
    const h = ['תאריך', 'לקוח', 'מכשיר', 'מס׳ סידורי', 'מונה כולל', 'שחור-לבן', 'צבע', 'A3', 'הפרש כולל', 'הפרש ש"ל', 'הפרש צבע', 'הפרש A3', 'הערה'];
    const rows = reads.map((r) => [dt(r.ts), r.customer, r.label || r.model, r.serial, r.total, r.bw, r.color, r.large, r.d_total, r.d_bw, r.d_color, r.d_large, r.note || '']);
    const sub = `${dd(from)} – ${dd(to)}`;
    k === 'x' ? xlsx(`קריאות מונה ${sub}`, `קריאות מונה ${sub}`, h, rows) : printPdf('קריאות מונה', h, rows, sub);
  };
  $('#x').onclick = () => exp('x'); $('#p').onclick = () => exp('p');
});

// ---------- reports ----------
on(/^\/reports$/, async (m, q, main) => {
  const { customers } = await api('/api/customers');
  const from = +(q.get('from') || nowS() - 30 * DAY), to = +(q.get('to') || nowS());
  const cid = q.get('customer') || '';
  const r = await api(`/api/reports/usage?from=${from}&to=${to + DAY}${cid ? '&customer=' + cid : ''}`);
  const byC = {};
  for (const x of r.rows) {
    byC[x.customer_id] ||= { name: x.customer, id: x.customer_id, total: 0, bw: 0, color: 0, large: 0, n: 0 };
    const o = byC[x.customer_id];
    o.total += x.total || 0; o.bw += x.bw || 0; o.color += x.color || 0; o.large += x.large || 0; o.n++;
  }
  const custs = Object.values(byC).sort((a, b) => b.total - a.total);
  const mx = Math.max(1, ...custs.map((x) => x.total));
  main.innerHTML = top('דוחות שימוש', '<button class="btn sec" id="x">Excel</button><button class="btn sec" id="p">PDF</button>') + `
    <div class="card noprint"><form id="f" class="row"><div><label>לקוח</label><select name="customer"><option value="">כל הלקוחות</option>${customers.map((c) => `<option value="${c.id}" ${String(c.id) === cid ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
      <div><label>מתאריך</label>${dateInput('from', from)}</div><div><label>עד תאריך</label>${dateInput('to', to)}</div><div style="flex:0"><button class="btn">הצג</button></div></form>
      <p class="small muted" style="margin:10px 0 0">החישוב לפי הפרש המונים בתחילת ובסוף התקופה, מהנתונים שנאספו אוטומטית.</p></div>
    ${!cid ? `<div class="card"><h2>שימוש לפי לקוח</h2>${custs.length ? custs.map((x) => `<div class="hbar"><a class="n" href="#/customers/${x.id}">${esc(x.name)}</a><div class="b"><i style="width:${(x.total / mx) * 100}%"></i></div><div class="v">${fmt(x.total)}</div></div>`).join('') : '<div class="empty">אין נתונים לתקופה</div>'}</div>` : ''}
    <div class="card"><h2>פירוט לפי מכשיר</h2><div class="tw"><table><thead><tr><th>לקוח</th><th>מכשיר</th><th>סידורי</th><th class="num">מונה בתחילה</th><th class="num">מונה בסוף</th><th class="num">סה"כ</th><th class="num">ש"ל</th><th class="num">צבע</th><th class="num">A3</th></tr></thead><tbody>
      ${r.rows.sort((a, b) => (b.total || 0) - (a.total || 0)).map((x) => `<tr class="click" data-href="/devices/${x.id}"><td>${esc(x.customer)}</td><td>${esc(x.label || x.model || '')}</td><td><span class="code small">${esc(x.serial)}</span></td>
        <td class="num">${fmt(x.start_total)}</td><td class="num">${fmt(x.end_total)}</td><td class="num"><b>${fmt(x.total)}</b></td><td class="num">${fmt(x.bw)}</td><td class="num">${x.is_color ? fmt(x.color) : '—'}</td><td class="num">${fmt(x.large)}</td></tr>`).join('')}
      </tbody></table></div></div>`;
  $$('tr[data-href]', main).forEach((tr) => (tr.onclick = () => go(tr.dataset.href)));
  $('#f').onsubmit = (e) => { e.preventDefault(); const b = form(e.target); go(`/reports?from=${fromDate(b.from)}&to=${fromDate(b.to)}&customer=${b.customer}`); };
  const exp = (k) => {
    const h = ['לקוח', 'מכשיר', 'מס׳ סידורי', 'מונה בתחילה', 'מונה בסוף', 'סה"כ עמודים', 'שחור-לבן', 'צבע', 'A3'];
    const rows = r.rows.map((x) => [x.customer, x.label || x.model, x.serial, x.start_total, x.end_total, x.total, x.bw, x.color, x.large]);
    const sub = `${dd(from)} – ${dd(to)}`;
    k === 'x' ? xlsx(`דוח שימוש ${sub}`, `דוח שימוש ${sub}`, h, rows) : printPdf('דוח שימוש', h, rows, sub);
  };
  $('#x').onclick = () => exp('x'); $('#p').onclick = () => exp('p');
});

// ---------- offline import ----------
on(/^\/import$/, async (m, q, main) => {
  main.innerHTML = top('ייבוא קובץ אופליין') + `<div class="card">
    <p>לקוחות עם <b>גרסת אופליין</b> מפיקים מהתוכנה קובץ דוח מוצפן (<span class="code">.mrt</span>) ושולחים לך במייל / וואטסאפ / דיסק-און-קי. גרור אותו לכאן והנתונים ייכנסו לכרטיס הלקוח.</p>
    <div class="drop" id="drop">${I('file', 28)}<div>גרור קבצים לכאן או לחץ לבחירה</div><input type="file" id="file" accept=".mrt,.json" multiple hidden></div><div id="res" style="margin-top:14px"></div></div>`;
  const drop = $('#drop'), file = $('#file');
  const doFiles = async (files) => {
    for (const f of files) {
      const line = document.createElement('div');
      line.className = 'banner blue';
      line.textContent = `${f.name}: מייבא…`;
      $('#res').prepend(line);
      try {
        const r = await api('/api/import', { method: 'POST', body: await f.text() });
        line.innerHTML = `${I('check', 16)} ${esc(f.name)}: יובאו ${r.devices} מכשירים ל<a href="#/customers/${r.customer_id}">${esc(r.customer)}</a>${r.alerts ? ` · ${r.alerts} התרעות חדשות` : ''}`;
      } catch (e) { line.className = 'banner'; line.textContent = `${f.name}: ${e.message}`; }
    }
  };
  drop.onclick = () => file.click();
  file.onchange = () => doFiles(file.files);
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); doFiles(e.dataTransfer.files); };
});

// ---------- team ----------
on(/^\/team$/, async (m, q, main) => {
  if (ME.user.role === 'super' && !curDealer) { main.innerHTML = top('צוות') + '<div class="card empty">בחר משכיר בתפריט כדי לנהל את הצוות שלו</div>'; return; }
  const { users } = await api('/api/team');
  main.innerHTML = top('צוות וטכנאים', '<button class="btn" id="add">+ הוספת טכנאי</button>') + `<div class="card">
    <p class="small muted">טכנאי רואה לקוחות, מכשירים, התרעות וקריאות מונה, ומקבל התרעות לטלפון. הוא לא יכול למחוק לקוחות, ליצור תוכנות או לגשת למנוי.</p>
    <div class="tw"><table><thead><tr><th>שם</th><th>מייל</th><th>טלפון</th><th>תפקיד</th><th>כניסה אחרונה</th><th></th></tr></thead><tbody>
    ${users.map((u) => `<tr><td>${esc(u.name || '')}</td><td>${esc(u.email)}</td><td>${esc(u.phone || '')}</td><td>${ROLE_HE[u.role]}${u.role === 'tech' && !u.last_login ? ' <span class="tag">הוזמן</span>' : ''}</td><td class="small">${ago(u.last_login)}</td>
      <td>${u.role === 'tech' ? `<button class="btn sm bad" data-del="${u.id}">הסרה</button>` : ''}</td></tr>`).join('')}</tbody></table></div></div>`;
  $('#add').onclick = () => modal('הוספת טכנאי', `<div class="f"><label>שם</label><input name="name" required></div><div class="f"><label>מייל</label><input name="email" type="email" required></div><div class="f"><label>טלפון</label><input name="phone"></div><p class="small muted">יישלח לטכנאי מייל עם קישור לבחירת סיסמה.</p>`, async (bg) => {
    const r = await api('/api/team', { method: 'POST', body: form(bg) });
    toast(r.warn || 'הטכנאי נוסף ונשלחה לו הזמנה', !!r.warn); route();
  }, 'הוספה');
  $$('[data-del]', main).forEach((b) => (b.onclick = async () => { if (await confirmBox('להסיר את הטכנאי?', 'הסרה')) { await api('/api/team/' + b.dataset.del, { method: 'DELETE' }); route(); } }));
});

// ---------- settings ----------
async function enablePush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('הדפדפן לא תומך בהתרעות. באייפון: פתח בספארי ← שתף ← "הוסף למסך הבית", ופתח מהאייקון.');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('ההרשאה להתרעות נדחתה');
  const reg = await navigator.serviceWorker.ready;
  const { key } = await api('/api/push/key');
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    const raw = atob(key.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((key.length + 3) % 4));
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, (c) => c.charCodeAt(0)) });
  }
  await api('/api/push/subscribe', { method: 'POST', body: { endpoint: sub.endpoint } });
}
on(/^\/settings$/, async (m, q, main) => {
  const isDealer = ME.user.role === 'dealer';
  const d = ME.dealer ? (await api('/api/dealer/settings')).dealer : null;
  main.innerHTML = top('הגדרות') + `
    <div class="card"><h2>${I('mobile')} התרעות לטלפון</h2>
      <p class="small muted">התקן את המערכת כאפליקציה: באנדרואיד – תפריט כרום ← "התקן אפליקציה". באייפון – ספארי ← שתף ← "הוסף למסך הבית". אחר כך לחץ כאן מתוך האפליקציה:</p>
      <div class="btns"><button class="btn" id="push">הפעל התרעות במכשיר הזה</button><button class="btn sec" id="ptest">שלח התרעת בדיקה</button></div></div>
    ${d && isDealer ? `<div class="card"><h2>לוגו העסק</h2>
      <p class="small muted">הלוגו שלך יוצג בראש התפריט במקום OmniPrint, ו-OmniPrint יוצג בקטן מתחתיו. מומלץ לוגו רחב על רקע שקוף (PNG).</p>
      <div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap">
        <div class="logo-prev">${d.has_logo ? `<img src="/logo/${d.id}?v=${d.logo_ver || 0}" alt="לוגו">` : '<span class="muted small">אין לוגו</span>'}</div>
        <label class="btn sec" style="cursor:pointer">העלאת לוגו<input type="file" id="logofile" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden></label>
        ${d.has_logo ? '<button class="btn bad" id="logodel">הסרה</button>' : ''}
      </div></div>` : ''}
    ${d && isDealer ? `<div class="card"><h2>${I('calls')} קיצורי תקלות בדף פתיחת הקריאה</h2>
      <p class="small muted">אלה הכפתורים שהלקוח רואה אחרי סריקת ה-QR. אפשר לשנות שמות, להוסיף סוגים משלך ולבחור אייקון.</p>
      <div id="iss-list"></div>
      <div class="btns" style="margin-top:12px"><button class="btn sec" id="iss-add">+ הוספת סוג</button><button class="btn" id="iss-save">שמירה</button><button class="btn sec" id="iss-reset">חזרה לברירת מחדל</button></div></div>` : ''}
    ${d ? `<div class="card"><h2>הגדרות העסק</h2><form id="df">
      <div class="row"><div class="f"><label>שם העסק</label><input name="company" value="${esc(d.company)}" ${isDealer ? '' : 'disabled'}></div><div class="f"><label>טלפון</label><input name="phone" value="${esc(d.phone || '')}" ${isDealer ? '' : 'disabled'}></div></div>
      <div class="row"><div class="f"><label>התרעת טונר נמוך מתחת ל- (%)</label><input name="toner_threshold" type="number" min="1" max="50" value="${d.toner_threshold}" ${isDealer ? '' : 'disabled'}></div>
      <div class="f"><label>קריאת מונה אוטומטית בכל חודש ביום</label><select name="auto_read_day" ${isDealer ? '' : 'disabled'}><option value="0">כבוי</option>${Array.from({ length: 28 }, (_, i) => `<option value="${i + 1}" ${d.auto_read_day === i + 1 ? 'selected' : ''}>${i + 1} לחודש</option>`).join('')}</select></div></div>
      <h3 style="margin:18px 0 4px">אילו התרעות לשלוח לטלפון ולמייל</h3>
      <p class="small muted" style="margin:0 0 8px">כל ההתרעות תמיד מופיעות במסך "התרעות". כאן בוחרים רק על מה לקבל הודעה. ברירת המחדל: בלי הודעות.</p>
      <div class="nkinds">${(() => { let nk = []; try { nk = JSON.parse(d.notify_kinds || '[]'); } catch {} return [
        ['toner', 'טונר נמוך / נגמר / חסר'], ['parts', 'תופים, יחידות ומיכל פסולת'], ['faults', 'תקלות: תקיעה, דלת פתוחה, נדרש טכנאי'],
        ['offline', 'מכונה לא מגיבה ברשת'], ['agent', 'התוכנה אצל הלקוח מנותקת'], ['usb', 'מדפסת USB בלי מונה'],
      ].map(([k, t]) => `<label class="chk"><input type="checkbox" name="nk_${k}" ${nk.includes(k) ? 'checked' : ''} ${isDealer ? '' : 'disabled'}> ${t}</label>`).join(''); })()}</div>
      <label class="chk" style="margin-top:8px"><input type="checkbox" name="alert_email" ${d.alert_email ? 'checked' : ''} ${isDealer ? '' : 'disabled'}> את ההתרעות שנבחרו – לשלוח גם במייל (בנוסף לטלפון)</label>
      <label class="chk" style="margin-top:8px"><input type="checkbox" name="qr_email" ${d.qr_email ? 'checked' : ''} ${isDealer ? '' : 'disabled'}> קריאות שלקוחות פותחים ב-QR – שלח גם במייל (התרעה לטלפון נשלחת תמיד)</label>
      ${isDealer ? '<div style="margin-top:14px"><button class="btn">שמירה</button></div>' : ''}</form></div>` : ''}
    <div class="card" id="tfa"><h2>${I('lock')} אימות דו-שלבי</h2>${ME.user.totp
      ? `<p><span class="tag ok">פעיל</span> בכל כניסה יידרש גם קוד מאפליקציית האימות בטלפון.</p>
         <div class="btns"><button class="btn sec" id="tfa-rc">קודי שחזור חדשים</button><button class="btn bad" id="tfa-off">ביטול אימות דו-שלבי</button></div>`
      : `<p class="muted">מוסיף שכבת הגנה: גם מי שישיג את הסיסמה לא יוכל להיכנס בלי הטלפון שלך.${ME.user.role === 'super' ? ' <b>חובה לחשבון המנהל הראשי.</b>' : ' מומלץ מאוד.'}</p>
         <button class="btn" id="tfa-on">הפעלת אימות דו-שלבי</button>`}</div>
    <div class="card"><h2>שינוי סיסמה</h2><form id="pf" class="row"><div><label>סיסמה נוכחית</label><input name="old" type="password" required></div><div><label>סיסמה חדשה</label><input name="password" type="password" minlength="8" required></div><div style="flex:0"><button class="btn">עדכון</button></div></form></div>`;
  if ($('#iss-list')) {
    const ICON_HE = { jam: 'תקיעה', toner: 'טונר', noprint: 'לא מדפיסה', quality: 'איכות', paper: 'נייר', scan: 'סריקה', error: 'שגיאה', network: 'רשת', wrench: 'כלי עבודה', staple: 'סיכות/גימור', phone: 'טלפון', other: 'אחר' };
    let { issues, icons, paths } = await api('/api/dealer/report-issues');
    const tileIcon = (k) => `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[k] || paths.other}"/></svg>`;
    const draw = () => {
      $('#iss-list').innerHTML = issues.map((x, i) => `<div class="row" style="margin-bottom:8px;align-items:center">
        <div style="flex:0 0 32px;min-width:32px;color:var(--pri)">${tileIcon(x.icon)}</div>
        <div style="flex:3"><input data-i="${i}" data-k="label" value="${esc(x.label)}" maxlength="40" aria-label="שם הקיצור"></div>
        <div style="flex:1.4"><select data-i="${i}" data-k="icon" aria-label="אייקון">${icons.map((ic) => `<option value="${ic}" ${ic === x.icon ? 'selected' : ''}>${ICON_HE[ic] || ic}</option>`).join('')}</select></div>
        <div style="flex:0 0 auto;min-width:0" class="btns"><button class="btn sm sec" data-up="${i}" aria-label="למעלה" ${i === 0 ? 'disabled' : ''}>&uarr;</button><button class="btn sm bad" data-del="${i}" aria-label="מחיקה">&times;</button></div></div>`).join('');
      $$('#iss-list [data-k]').forEach((el) => (el.oninput = el.onchange = () => { issues[+el.dataset.i][el.dataset.k] = el.value; if (el.dataset.k === 'icon') draw(); }));
      $$('#iss-list [data-del]').forEach((b) => (b.onclick = () => { issues.splice(+b.dataset.del, 1); draw(); }));
      $$('#iss-list [data-up]').forEach((b) => (b.onclick = () => { const i = +b.dataset.up; [issues[i - 1], issues[i]] = [issues[i], issues[i - 1]]; draw(); }));
    };
    draw();
    $('#iss-add').onclick = () => { if (issues.length >= 16) return toast('עד 16 סוגים', true); issues.push({ label: '', icon: 'wrench' }); draw(); $$('#iss-list input').pop().focus(); };
    $('#iss-save').onclick = async () => { try { issues = (await api('/api/dealer/report-issues', { method: 'PUT', body: { issues } })).issues; draw(); toast('נשמר – הלקוחות יראו את הקיצורים החדשים'); } catch (e) { fail(e); } };
    $('#iss-reset').onclick = async () => { if (!(await confirmBox('לחזור לרשימת ברירת המחדל?'))) return; issues = (await api('/api/dealer/report-issues', { method: 'PUT', body: { reset: true } })).issues; draw(); };
  }
  const lf = $('#logofile');
  if (lf) lf.onchange = async () => {
    const f = lf.files[0];
    if (!f) return;
    try {
      const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('לא ניתן לקרוא את התמונה')); i.src = url; });
      const scale = Math.min(1, 480 / img.width, 160 / img.height);
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.width * scale)); c.height = Math.max(1, Math.round(img.height * scale));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      await api('/api/dealer/logo', { method: 'PUT', body: { data: c.toDataURL('image/png') } });
      ME = await api('/api/me'); $('#app').innerHTML = ''; toast('הלוגו עודכן'); route();
    } catch (e) { fail(e); }
  };
  const ld = $('#logodel');
  if (ld) ld.onclick = async () => { await api('/api/dealer/logo', { method: 'DELETE' }).catch(fail); ME = await api('/api/me'); $('#app').innerHTML = ''; route(); };
  $('#push').onclick = async () => { try { await enablePush(); toast('ההתרעות הופעלו במכשיר הזה ✔'); } catch (e) { fail(e); } };
  $('#ptest').onclick = async () => { try { const r = await api('/api/push/test', { method: 'POST' }); toast(r.sent.length ? 'נשלחה התרעת בדיקה' : 'אין מכשירים רשומים – הפעל התרעות קודם', !r.sent.length); } catch (e) { fail(e); } };
  if (d && isDealer) $('#df').onsubmit = async (e) => { e.preventDefault(); try { await api('/api/dealer/settings', { method: 'PUT', body: form(e.target) }); ME = await api('/api/me'); toast('נשמר'); } catch (er) { fail(er); } };
  const showCodes = (codes) => {
    const bg = modal('קודי שחזור – שמור אותם!', `<p>אם תאבד את הטלפון, כל קוד מאפשר כניסה <b>פעם אחת</b>. שמור אותם במקום בטוח (מודפס או בכספת סיסמאות). הם לא יוצגו שוב.</p>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;direction:ltr;font-family:Consolas,monospace;font-size:16px;background:#f3f5f8;padding:14px;border-radius:10px">${codes.map((c) => `<div>${c}</div>`).join('')}</div>
      <div class="btns" style="margin-top:12px"><button class="btn sec" id="cpy">העתקה</button></div>`);
    $('#cpy', bg).onclick = () => { navigator.clipboard.writeText(codes.join('\n')); toast('הועתק'); };
  };
  const on2 = $('#tfa-on');
  if (on2) on2.onclick = async () => {
    try {
      const r = await api('/api/me/2fa/setup', { method: 'POST' });
      const bg = modal('הפעלת אימות דו-שלבי', `<ol style="padding-right:18px;line-height:1.8;margin-top:0">
        <li>התקן בטלפון <b>Google Authenticator</b> או <b>Microsoft Authenticator</b></li><li>סרוק את הקוד (או הזן ידנית את המפתח)</li><li>הזן את הקוד בן 6 הספרות שמופיע באפליקציה</li></ol>
        <div style="text-align:center">${qrSvg(r.uri, 5)}</div>
        <p class="small" style="text-align:center">מפתח להזנה ידנית:<br><span class="code" style="font-size:14px;letter-spacing:1px">${r.secret.match(/.{1,4}/g).join(' ')}</span></p>
        <div class="f"><label>קוד מהאפליקציה</label><input name="code" inputmode="numeric" maxlength="6" style="font-size:22px;text-align:center;letter-spacing:6px;direction:ltr"></div>`, async (b) => {
        const res = await api('/api/me/2fa/enable', { method: 'POST', body: { code: val(b, 'code') } });
        ME = await api('/api/me');
        toast('האימות הדו-שלבי הופעל ✔');
        route();
        setTimeout(() => showCodes(res.recovery), 300);
      }, 'הפעלה');
      $('.modal svg', bg).style.cssText = 'width:200px;height:200px';
    } catch (e) { fail(e); }
  };
  const off = $('#tfa-off');
  if (off) off.onclick = () => modal('ביטול אימות דו-שלבי', `<p class="muted">לא מומלץ. החשבון יהיה מוגן בסיסמה בלבד.</p>
    <div class="f"><label>סיסמה</label><input name="password" type="password"></div><div class="f"><label>קוד מהאפליקציה (או קוד שחזור)</label><input name="code" style="direction:ltr"></div>`, async (b) => {
    await api('/api/me/2fa/disable', { method: 'POST', body: form(b) }); ME = await api('/api/me'); toast('בוטל'); route();
  }, 'ביטול האימות');
  const rc = $('#tfa-rc');
  if (rc) rc.onclick = () => modal('קודי שחזור חדשים', `<p class="muted small">הקודים הישנים יבוטלו.</p><div class="f"><label>קוד מהאפליקציה</label><input name="code" inputmode="numeric" style="direction:ltr"></div>`, async (b) => {
    const r = await api('/api/me/2fa/recovery', { method: 'POST', body: form(b) }); setTimeout(() => showCodes(r.recovery), 200);
  }, 'יצירה');
  $('#pf').onsubmit = async (e) => { e.preventDefault(); try { await api('/api/me/password', { method: 'POST', body: form(e.target) }); toast('הסיסמה עודכנה'); e.target.reset(); } catch (er) { fail(er); } };
});

// ---------- billing ----------
on(/^\/billing$/, async (m, q, main) => {
  const b = await api('/api/billing');
  const l = b.license;
  const status = l.ok ? (l.plan === 'trial' ? `תקופת ניסיון – נותרו ${l.days} ימים` : l.plan === 'free' ? 'חשבון חינם' : `מנוי ${PLAN_HE[l.plan] || l.plan} בתוקף עד ${dd(l.until)}`) : 'המנוי לא בתוקף';
  main.innerHTML = top('מנוי ותשלום') + `
    ${q.get('paid') ? '<div class="banner blue">תודה! התשלום מתעדכן – זה יכול לקחת דקה. רענן את הדף.</div>' : ''}
    <div class="card"><h2>סטטוס</h2><p style="font-size:18px"><span class="tag ${l.ok ? 'ok' : 'critical'}" style="font-size:14px">${l.ok ? 'פעיל' : 'לא בתוקף'}</span> ${status}</p></div>
    <div class="grid g2">
      <div class="card"><h2>מנוי חודשי</h2><div class="kpi" style="border:0;padding:0"><div class="v">${b.prices.monthly ? '₪' + esc(b.prices.monthly) : '—'}</div><div class="l">לחודש · מתחדש אוטומטית</div></div><div style="margin-top:14px"><button class="btn" data-plan="monthly" ${b.enabled ? '' : 'disabled'}>לתשלום</button></div></div>
      <div class="card"><h2>מנוי שנתי</h2><div class="kpi" style="border:0;padding:0"><div class="v">${b.prices.yearly ? '₪' + esc(b.prices.yearly) : '—'}</div><div class="l">לשנה · תשלום מראש</div></div><div style="margin-top:14px"><button class="btn" data-plan="yearly" ${b.enabled ? '' : 'disabled'}>לתשלום</button></div></div>
    </div>
    ${!b.enabled ? '<div class="banner">הסליקה עדיין לא הופעלה במערכת. לחידוש פנה למנהל המערכת.</div>' : ''}
    <div class="card"><h2>היסטוריית תשלומים</h2>${b.payments.length ? `<table><thead><tr><th>תאריך</th><th>מסלול</th><th>סכום</th><th>סטטוס</th></tr></thead><tbody>${b.payments.map((p) => `<tr><td>${dd(p.created_at)}</td><td>${PLAN_HE[p.plan] || p.plan}</td><td>₪${esc(p.amount)}</td><td>${p.status === 'paid' ? '<span class="tag ok">שולם</span>' : '<span class="tag critical">נכשל</span>'}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">אין תשלומים</div>'}</div>`;
  $$('[data-plan]', main).forEach((btn) => (btn.onclick = async () => {
    btn.disabled = true;
    try { const r = await api('/api/billing/checkout', { method: 'POST', body: { plan: btn.dataset.plan } }); location.href = r.url; } catch (e) { fail(e); btn.disabled = false; }
  }));
}, { role: ['dealer'], nav: 'billing' });

// ---------- admin ----------
on(/^\/admin\/dealers$/, async (m, q, main) => {
  const { dealers } = await api('/api/admin/dealers');
  DEALERS = dealers;
  const lic = (d) => d.license.ok ? (d.license.plan === 'trial' ? `<span class="tag blue">ניסיון · ${d.license.days} ימים</span>` : `<span class="tag ok">${PLAN_HE[d.license.plan] || d.license.plan}${d.license.until ? ' עד ' + dd(d.license.until) : ''}</span>`) : `<span class="tag critical">${d.license.reason === 'disabled' ? 'מושבת' : 'פג תוקף'}</span>`;
  main.innerHTML = top('משכירים', '<button class="btn" id="add">+ משכיר חדש</button>') + `<div class="card"><div class="tw"><table><thead><tr><th>עסק</th><th>בעלים</th><th>מייל</th><th>טלפון</th><th class="num">לקוחות</th><th class="num">מכשירים</th><th class="num">תוכנות</th><th>רישיון</th><th>נרשם</th><th></th></tr></thead><tbody>
    ${dealers.map((d) => `<tr class="click" data-sum="${d.id}"><td><b>${esc(d.company)}</b></td><td>${esc(d.owner || '')}</td><td>${esc(d.email || '')}${d.verified ? '' : ' <span class="tag warning">לא אומת</span>'}</td><td>${esc(d.phone || '')}</td>
      <td class="num">${d.customers}</td><td class="num">${d.devices}</td><td class="num">${d.agents}</td><td>${lic(d)}</td><td class="small">${dd(d.created_at)}</td>
      <td><div class="btns"><button class="btn sm sec" data-edit="${d.id}">עריכה</button><button class="btn sm sec" data-view="${d.id}">צפייה</button></div></td></tr>`).join('')}</tbody></table></div></div>`;
  const viewDealer = (id) => { curDealer = String(id); localStorage.setItem('dealer', curDealer); $('#app').innerHTML = ''; knownCalls = null; go('/customers'); };
  $$('tr[data-sum]', main).forEach((tr) => (tr.onclick = (e) => {
    if (e.target.closest('button')) return;
    const d = dealers.find((x) => String(x.id) === tr.dataset.sum);
    modal(d.company, `<div class="kpis" style="grid-template-columns:repeat(3,1fr)">
        <div class="kpi"><div class="l">לקוחות</div><div class="v">${fmt(d.customers)}</div></div><div class="kpi"><div class="l">מכשירים</div><div class="v">${fmt(d.devices)}</div></div><div class="kpi"><div class="l">תוכנות מותקנות</div><div class="v">${fmt(d.agents)}</div></div></div>
      <table class="kv" style="margin-top:14px"><tr><td class="muted">בעלים</td><td>${esc(d.owner || '')} · ${esc(d.email || '')}</td></tr><tr><td class="muted">טלפון</td><td>${esc(d.phone || '')}</td></tr>
      <tr><td class="muted">מנוי</td><td>${lic(d)}</td></tr><tr><td class="muted">נוצר</td><td>${dd(d.created_at)}</td></tr></table>`,
      () => viewDealer(d.id), 'צפייה בלקוחות של המשכיר');
  }));
  $$('[data-view]', main).forEach((b) => (b.onclick = () => viewDealer(b.dataset.view)));
  $$('[data-edit]', main).forEach((b) => (b.onclick = () => {
    const d = dealers.find((x) => String(x.id) === b.dataset.edit);
    const ds = (t) => (t ? new Date(t * 1000).toISOString().slice(0, 10) : '');
    modal(`עריכת ${d.company}`, `<div class="f"><label>שם העסק</label><input name="company" value="${esc(d.company)}"></div>
      <div class="row"><div class="f"><label>מסלול</label><select name="plan">${['trial', 'monthly', 'yearly', 'free'].map((p) => `<option value="${p}" ${d.plan === p ? 'selected' : ''}>${PLAN_HE[p]}</option>`).join('')}</select></div>
      <div class="f"><label>סטטוס</label><select name="status"><option value="active" ${d.status === 'active' ? 'selected' : ''}>פעיל</option><option value="disabled" ${d.status === 'disabled' ? 'selected' : ''}>מושבת</option></select></div></div>
      <div class="row"><div class="f"><label>סיום ניסיון</label><input type="date" name="trial_ends" value="${ds(d.trial_ends)}"></div><div class="f"><label>שולם עד</label><input type="date" name="paid_until" value="${ds(d.paid_until)}"></div></div>
      ${!d.verified ? '<label class="chk"><input type="checkbox" name="verify"> סמן את המייל כמאומת</label>' : ''}
      <label class="chk"><input type="checkbox" name="reset_2fa"> אפס אימות דו-שלבי לבעל החשבון (אם איבד את הטלפון)</label>`, async (bg) => {
      const f = form(bg);
      await api('/api/admin/dealers/' + d.id, { method: 'PUT', body: { ...f, trial_ends: f.trial_ends ? fromDate(f.trial_ends) + DAY - 1 : null, paid_until: f.paid_until ? fromDate(f.paid_until) + DAY - 1 : null } });
      route();
    });
  }));
  $('#add').onclick = () => modal('משכיר חדש', `<div class="f"><label>שם העסק</label><input name="company" required></div><div class="row"><div class="f"><label>שם</label><input name="name"></div><div class="f"><label>טלפון</label><input name="phone"></div></div>
    <div class="f"><label>מייל</label><input name="email" type="email" required></div><div class="f"><label>מסלול</label><select name="plan"><option value="trial">ניסיון 14 יום</option><option value="free">חינם</option></select></div>
    <p class="small muted">יישלח למשכיר מייל לבחירת סיסמה.</p>`, async (bg) => {
    const r = await api('/api/admin/dealers', { method: 'POST', body: form(bg) });
    if (r.warn) modal('המשכיר נוצר', `<p>${esc(r.warn)}</p><p>קישור לבחירת סיסמה:</p><input value="${esc(r.link)}" readonly>`);
    else toast('המשכיר נוצר ונשלחה הזמנה');
    route();
  }, 'יצירה');
}, { role: ['super'], nav: 'a-dealers' });

on(/^\/admin\/settings$/, async (m, q, main) => {
  const { settings: s } = await api('/api/admin/settings');
  const inp = (k, label, type = 'text', ph = '') => `<div class="f"><label>${label}</label><input name="${k}" type="${type}" value="${esc(s[k])}" placeholder="${esc(ph)}" ${type === 'password' ? 'autocomplete="new-password"' : ''}></div>`;
  main.innerHTML = top('הגדרות מערכת') + `<form id="f">
    <div class="card"><h2>${I('mail')} שרת דואר יוצא (SMTP)</h2><p class="small muted">משמש לאימות מייל, שחזור סיסמה, התרעות ודוחות. ב-Gmail: smtp.gmail.com · פורט 465 · SSL · סיסמת אפליקציה (לא הסיסמה הרגילה).</p>
      <div class="row">${inp('smtp_host', 'שרת', 'text', 'smtp.gmail.com')}${inp('smtp_port', 'פורט', 'number', '465')}
      <div class="f"><label>אבטחה</label><select name="smtp_secure"><option value="ssl" ${s.smtp_secure === 'ssl' || !s.smtp_secure ? 'selected' : ''}>SSL (465)</option><option value="starttls" ${s.smtp_secure === 'starttls' ? 'selected' : ''}>STARTTLS (587)</option></select></div></div>
      <div class="row">${inp('smtp_user', 'שם משתמש')}${s.smtp_pass_env ? '<div class="f"><label>סיסמה</label><div class="tag ok" style="margin-top:8px">מוגדרת כ-Secret ב-Cloudflare (SMTP_PASS)</div></div>' : inp('smtp_pass', 'סיסמה (נשמרת מוצפנת)', 'password')}</div>
      <div class="row">${inp('smtp_from', 'כתובת שולח', 'email', 'mirotechsol@gmail.com')}${inp('smtp_from_name', 'שם שולח', 'text', 'OmniPrint')}</div>
      <div class="row"><div class="f"><label>שליחת מייל בדיקה אל</label><input id="tto" type="email" value="${esc(ME.user.email)}"></div><div style="flex:0"><button type="button" class="btn sec" id="test">שמור ושלח בדיקה</button></div></div></div>
    <div class="card"><h2>${I('billing')} סליקה – Grow</h2><p class="small muted">את userId ו-pageCode מקבלים מ-Grow לאחר פתיחת גישת API. לחיוב חודשי מתחדש נדרש pageCode ייעודי להוראת קבע.</p>
      <div class="row"><div class="f"><label>סביבה</label><select name="grow_env"><option value="sandbox" ${s.grow_env !== 'production' ? 'selected' : ''}>בדיקות (Sandbox)</option><option value="production" ${s.grow_env === 'production' ? 'selected' : ''}>אמיתית (Production)</option></select></div>${inp('grow_user_id', 'userId')}${inp('grow_api_key', 'apiKey (אם נדרש)', 'password')}</div>
      <div class="row">${inp('grow_page_monthly', 'pageCode – חודשי מתחדש')}${inp('grow_page_yearly', 'pageCode – תשלום שנתי')}</div>
      <div class="row">${inp('price_monthly', 'מחיר חודשי (₪)', 'number')}${inp('price_yearly', 'מחיר שנתי (₪)', 'number')}</div>
      ${s.grow_notify_url ? `<p class="small">כתובת Webhook (נשלחת אוטומטית בכל תשלום): <span class="code">${esc(s.grow_notify_url)}</span></p>` : ''}</div>
    <div class="card"><h2>${I('system')} תוכנת הסוכן</h2>
      ${inp('installer_url', 'קישור לקובץ ההתקנה (GitHub Release)', 'url', 'https://github.com/USER/REPO/releases/latest/download/MirotechMeter_Setup.exe')}
      <p class="small muted">${s.has_r2 ? 'מחובר ל-R2: אם קיים installer.exe בדלי, הוא ישמש במקום הקישור.' : 'אפשר גם לחבר דלי R2 בשם FILES ולהעלות אליו installer.exe.'}</p>
      <div class="row">${inp('snmp_communities', 'SNMP communities (מופרד בפסיקים)', 'text', 'public')}${inp('poll_minutes', 'תדירות קריאה (דקות)', 'number', '15')}</div>
      ${inp('app_url', 'כתובת המערכת', 'url')}
      ${inp('alt_server_urls', 'כתובות גיבוי לסוכן (מופרד בפסיקים)', 'text', 'https://printers.mirotechsol.workers.dev')}
      <p class="small muted">אם הכתובת הראשית חסומה אצל לקוח, הסוכן ינסה אוטומטית את כתובות הגיבוי.</p></div>
    <button class="btn">שמירת כל ההגדרות</button></form>`;
  const save = () => api('/api/admin/settings', { method: 'PUT', body: form($('#f')) });
  $('#f').onsubmit = async (e) => { e.preventDefault(); try { await save(); toast('נשמר'); route(); } catch (er) { fail(er); } };
  $('#test').onclick = async () => { try { await save(); await api('/api/admin/smtp-test', { method: 'POST', body: { to: $('#tto').value } }); toast('נשלח מייל בדיקה ✔'); } catch (er) { fail(er); } };
}, { role: ['super'], nav: 'a-settings' });

on(/^\/admin\/profiles$/, async (m, q, main) => {
  const { profiles } = await api('/api/admin/profiles');
  const example = JSON.stringify({ verified: false, counters: { total: '1.3.6.1.2.1.43.10.2.1.4.1.1', bw: '', color: '', large: '' }, table: { name_col: '', value_col: '', rules: { bw: { match: 'b&w', mode: 'sum' } } } }, null, 2);
  main.innerHTML = top('פרופילי יצרנים', '<button class="btn" id="add">+ פרופיל</button>') + `<div class="card">
    <p class="small muted">כל המדפסות נקראות דרך התקן הכללי (Printer-MIB): יצרן, דגם, סידורי, טונרים, מונה כולל ותקלות. פרופיל יצרן מוסיף פיצול מונים (שחור-לבן / צבע / A3) לפי OIDs ייעודיים. הסוכנים מתעדכנים אוטומטית.
    <br>פרופילים מסומנים "לא מאומת" – יש לאמת מול סריקת SNMP ממכשיר אמיתי (מסך "סריקות SNMP").</p>
    <div class="tw"><table><thead><tr><th>שם</th><th>יצרן (regex)</th><th>דגם (regex)</th><th>מצב</th><th>עודכן</th><th></th></tr></thead><tbody>
    ${profiles.map((p) => { let o = {}; try { o = JSON.parse(p.oids); } catch {} return `<tr><td><b>${esc(p.name)}</b></td><td><span class="code">${esc(p.match_vendor || '')}</span></td><td><span class="code">${esc(p.match_model || '')}</span></td><td>${o.verified ? '<span class="tag ok">מאומת</span>' : '<span class="tag warning">לא מאומת</span>'}</td><td class="small">${dd(p.updated_at)}</td><td><button class="btn sm sec" data-edit="${p.id}">עריכה</button></td></tr>`; }).join('')}</tbody></table></div></div>`;
  const edit = (p = {}) => {
    const bg = modal(p.id ? 'עריכת פרופיל' : 'פרופיל חדש', `<div class="f"><label>שם</label><input name="name" value="${esc(p.name)}"></div>
      <div class="row"><div class="f"><label>התאמת יצרן (regex)</label><input name="match_vendor" value="${esc(p.match_vendor)}" dir="ltr"></div><div class="f"><label>התאמת דגם (regex)</label><input name="match_model" value="${esc(p.match_model)}" dir="ltr"></div></div>
      <div class="f"><label>הגדרות (JSON)</label><textarea name="oids" style="min-height:240px">${esc(p.oids ? JSON.stringify(JSON.parse(p.oids), null, 2) : example)}</textarea></div>
      ${p.id ? '<button class="btn sm bad" id="delp" type="button">מחיקה</button>' : ''}`, async (b) => {
      const f = form(b);
      await api('/api/admin/profiles' + (p.id ? '/' + p.id : ''), { method: p.id ? 'PUT' : 'POST', body: f });
      route();
    });
    $('.modal', bg).style.maxWidth = '720px';
    const del = $('#delp', bg);
    if (del) del.onclick = async () => { bg.remove(); if (await confirmBox('למחוק את הפרופיל?', 'מחיקה')) { await api('/api/admin/profiles/' + p.id, { method: 'DELETE' }); route(); } };
  };
  $('#add').onclick = () => edit();
  $$('[data-edit]', main).forEach((b) => (b.onclick = () => edit(profiles.find((x) => String(x.id) === b.dataset.edit))));
}, { role: ['super'], nav: 'a-profiles' });

on(/^\/admin\/walks$/, async (m, q, main) => {
  const { walks } = await api('/api/admin/walks');
  main.innerHTML = top('סריקות SNMP') + `<div class="card"><p class="small muted">כשסוכן פוגש מדפסת צבעונית בלי פרופיל, הוא מעלה סריקה מלאה (snmpwalk) פעם אחת לכל דגם. מהסריקה בונים פרופיל יצרן חדש.</p>
    ${walks.length ? `<div class="tw"><table><thead><tr><th>תאריך</th><th>יצרן</th><th>דגם</th><th class="num">גודל</th><th></th></tr></thead><tbody>
    ${walks.map((w) => `<tr><td class="small">${dt(w.created_at)}</td><td>${esc(w.manufacturer || '')}</td><td>${esc(w.model || '')}</td><td class="num">${fmt(Math.round(w.size / 1024))} KB</td>
      <td><div class="btns"><button class="btn sm" data-sug="${w.id}">הצע פרופיל</button><a class="btn sm sec" href="/api/admin/walks/${w.id}" target="_blank">הורדה</a><button class="btn sm bad" data-del="${w.id}">מחיקה</button></div></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">אין סריקות עדיין</div>'}</div>`;
  $$('[data-del]', main).forEach((b) => (b.onclick = async () => { if (await confirmBox('למחוק את הסריקה?', 'מחיקה')) { await api('/api/admin/walks/' + b.dataset.del, { method: 'DELETE' }); route(); } }));
  $$('[data-sug]', main).forEach((b) => (b.onclick = async () => {
    let s;
    try { s = await api(`/api/admin/walks/${b.dataset.sug}/suggest`); } catch (e) { return fail(e); }
    const pv = (p) => p ? `<div class="kpis" style="grid-template-columns:repeat(4,1fr);margin:10px 0">
        <div class="kpi"><div class="l">מונה כולל</div><div class="v">${fmt(p.total)}</div></div><div class="kpi"><div class="l">שחור-לבן</div><div class="v">${fmt(p.bw)}</div></div>
        <div class="kpi"><div class="l">צבע</div><div class="v">${fmt(p.color)}</div></div><div class="kpi"><div class="l">A3</div><div class="v">${fmt(p.large)}</div></div></div>` : '';
    if (!s.oids) return modal('הצעת פרופיל', `<p>${esc(s.note)}</p>${pv(s.preview)}`, null);
    const tag = s.method === 'template' ? '<span class="tag ok">דגם מוכר – מאומת</span>' : '<span class="tag warning">הצעה אוטומטית – לבדוק מול דף המונים במכונה</span>';
    const cand = (s.candidates || []).length > 1 ? `<div class="f"><label>זוגות אפשריים (ש"ל / צבע)</label><select id="cand">${s.candidates.map((c, i) => `<option value="${i}">${fmt(c.bw_val)} / ${fmt(c.color_val)}${c.exact ? '' : ' (≈)'} · …${esc(c.bw.split('.').slice(-4).join('.'))}</option>`).join('')}</select></div>` : '';
    const bg = modal('הצעת פרופיל', `<p>${tag}</p><p class="small muted">${esc(s.note)}</p><div id="pv">${pv(s.preview)}</div>${cand}
      ${s.method === 'heuristic' ? '<button type="button" class="btn sm sec" id="swap">החלף בין ש"ל לצבע</button>' : ''}
      <div class="f"><label>שם</label><input name="name" value="${esc(s.name)}"></div>
      <div class="row"><div class="f"><label>התאמת יצרן (regex)</label><input name="match_vendor" value="${esc(s.match_vendor)}" dir="ltr"></div><div class="f"><label>התאמת דגם (regex)</label><input name="match_model" value="${esc(s.match_model)}" dir="ltr"></div></div>
      <div class="f"><label>הגדרות (JSON)</label><textarea name="oids" style="min-height:160px" dir="ltr">${esc(JSON.stringify(s.oids, null, 2))}</textarea></div>`, async (m2) => {
      await api('/api/admin/profiles', { method: 'POST', body: form(m2) });
      toast('הפרופיל נשמר – הסוכנים יתעדכנו בקריאה הבאה');
    }, 'שמירת פרופיל');
    $('.modal', bg).style.maxWidth = '720px';
    let cur = s.candidates ? { ...s.candidates[0] } : null;
    const apply = () => {
      if (!cur) return;
      $('[name=oids]', bg).value = JSON.stringify({ verified: false, counters: { bw: cur.bw, color: cur.color } }, null, 2);
      $('#pv', bg).innerHTML = pv({ total: s.preview.total, bw: cur.bw_val, color: cur.color_val, large: null });
    };
    const cs = $('#cand', bg); if (cs) cs.onchange = () => { cur = { ...s.candidates[+cs.value] }; apply(); };
    const sw = $('#swap', bg); if (sw) sw.onclick = () => { cur = { bw: cur.color, color: cur.bw, bw_val: cur.color_val, color_val: cur.bw_val }; apply(); };
  }));
}, { role: ['super'], nav: 'a-walks' });

// nav keys for non-admin routes
for (const r of ROUTES) if (!r.nav && !r.public) {
  const k = { '/^\\/$/': 'dash' }[String(r.re)] || String(r.re).replace(/[^a-z]/g, ' ').trim().split(' ')[0];
  r.nav = { audit: 'audit', calls: 'calls', customers: 'customers', devices: 'devices', alerts: 'alerts', reads: 'reads', reports: 'reports', import: 'import', team: 'team', settings: 'settings' }[k] || 'dash';
}


// ---------- audit log ----------
const AUDIT_HE = {
  login: 'כניסה למערכת', login_failed: 'ניסיון כניסה כושל', login_locked: 'נעילה – ניסיונות כושלים', '2fa_failed': 'קוד אימות שגוי',
  password_changed: 'שינוי סיסמה', password_reset: 'איפוס סיסמה', '2fa_enabled': 'הפעלת אימות דו-שלבי', '2fa_disabled': 'ביטול אימות דו-שלבי',
  '2fa_reset_by_admin': 'איפוס אימות דו-שלבי ע"י מנהל', recovery_code_used: 'כניסה עם קוד שחזור', recovery_regenerated: 'קודי שחזור חדשים',
  customer_created: 'לקוח נוצר', customer_deleted: 'לקוח נמחק', agent_created: 'תוכנה נוצרה', agent_revoked: 'תוכנה בוטלה',
  device_deleted: 'מכשיר נמחק', meter_read_deleted: 'קריאת מונה נמחקה', offline_import: 'ייבוא קובץ אופליין', tech_added: 'טכנאי נוסף',
  tech_removed: 'טכנאי הוסר', logo_changed: 'לוגו עודכן', report_qr_rotated: 'קוד QR לקריאות הוחלף', report_issues_changed: 'קיצורי תקלות עודכנו', logo_removed: 'לוגו הוסר', dealer_settings_changed: 'שינוי הגדרות עסק', settings_changed: 'שינוי הגדרות מערכת', dealer_updated: 'עדכון משכיר', call_cancelled: 'קריאה בוטלה',
};
const AUDIT_BAD = ['login_failed', 'login_locked', '2fa_failed', '2fa_disabled', 'customer_deleted', 'device_deleted', 'recovery_code_used', '2fa_reset_by_admin'];
on(/^\/audit$/, async (m, q, main) => {
  const { log } = await api('/api/audit');
  main.innerHTML = top('יומן פעולות', '<button class="btn sec" id="x">Excel</button>') + `<div class="card">
    <p class="small muted">כל הכניסות, הניסיונות הכושלים והפעולות הרגישות במערכת (נשמר שנה).</p>
    ${log.length ? `<div class="tw"><table><thead><tr><th>זמן</th>${ME.user.role === 'super' && !curDealer ? '<th>משכיר</th>' : ''}<th>משתמש</th><th>פעולה</th><th>פרטים</th><th>IP</th></tr></thead><tbody>
    ${log.map((l) => `<tr><td class="small">${dt(l.ts)}</td>${ME.user.role === 'super' && !curDealer ? `<td class="small">${esc(l.company || '—')}</td>` : ''}<td>${esc(l.user_name || l.user_email || l.target || '—')}</td>
      <td><span class="tag ${AUDIT_BAD.includes(l.action) ? 'critical' : ''}">${esc(AUDIT_HE[l.action] || l.action)}</span></td>
      <td class="small">${esc([l.target, l.details].filter(Boolean).join(' · '))}</td><td><span class="small code">${esc(l.ip || '')}</span></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">אין רשומות</div>'}</div>`;
  $('#x').onclick = () => xlsx('יומן פעולות', 'יומן פעולות', ['זמן', 'משתמש', 'פעולה', 'פרטים', 'IP'],
    log.map((l) => [dt(l.ts), l.user_name || l.user_email || '', AUDIT_HE[l.action] || l.action, [l.target, l.details].filter(Boolean).join(' · '), l.ip]));
}, { role: ['super', 'dealer'], nav: 'audit' });

// ---------- PWA ----------
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

// ---------- "install as app" prompt (desktop Chrome/Edge, Android, iOS instructions) ----------
let installEvt = null;
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; maybeInstallBar(); });
window.addEventListener('appinstalled', () => { installEvt = null; $('#instbar')?.remove(); try { localStorage.setItem('inst_done', '1'); } catch {} });
function maybeInstallBar() {
  if (!ME || isStandalone() || $('#instbar')) return;
  try { if (localStorage.getItem('inst_done') || Date.now() < +(localStorage.getItem('inst_later') || 0)) return; } catch {}
  const ios = isIOS() && !installEvt;
  if (!installEvt && !ios) return;
  const mobile = matchMedia('(max-width: 760px)').matches;
  const b = document.createElement('div');
  b.id = 'instbar';
  b.innerHTML = `<div class="ib-ic">${LOGO_ICON(40)}</div>
    <div class="ib-t"><b>התקינו את OmniPrint כאפליקציה</b>
      <span>${ios ? 'בספארי: לחצו על כפתור השיתוף <b>⎋</b> ואז "הוספה למסך הבית"' : mobile ? 'אייקון במסך הבית, פתיחה מהירה והתראות על קריאות' : 'אייקון בשולחן העבודה ובשורת המשימות, נפתח בחלון משלו'}</span></div>
    ${ios ? '' : '<button class="btn" id="ib-go">התקנה</button>'}<button class="btn sec" id="ib-later">לא עכשיו</button>`;
  document.body.appendChild(b);
  $('#ib-later', b).onclick = () => { try { localStorage.setItem('inst_later', String(Date.now() + 30 * 864e5)); } catch {} b.remove(); };
  const go1 = $('#ib-go', b);
  if (go1) go1.onclick = async () => { const ev = installEvt; if (!ev) return b.remove(); ev.prompt(); const r = await ev.userChoice.catch(() => ({})); installEvt = null; b.remove(); if (r.outcome !== 'accepted') { try { localStorage.setItem('inst_later', String(Date.now() + 30 * 864e5)); } catch {} } };
}
route();
})();
