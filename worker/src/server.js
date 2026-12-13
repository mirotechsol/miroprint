// OmniPrint by Mirotech Solutions — cloud Worker (API + dealer panel + agent endpoints)
// Bindings: DB (D1), optional FILES (R2, object "installer.exe")
// Variables: SETUP_KEY (secret, one-time admin setup)
/*__SOCKETS_IMPORT__*/

const DAY = 86400;
const now = () => Math.floor(Date.now() / 1000);
const enc = new TextEncoder();
const dec = new TextDecoder();

// ---------- helpers ----------
function J(obj, status = 200, headers = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}
const err = (msg, status = 400) => J({ error: msg }, status);
function html(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}
function rnd(n = 24) {
  const a = 'abcdefghijkmnpqrstuvwxyz23456789';
  return [...crypto.getRandomValues(new Uint8Array(n))].map((x) => a[x % 32]).join('');
}
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
function b64(buf) {
  let s = '';
  const u = new Uint8Array(buf);
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
function unb64(s) {
  const bin = atob(s);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
const b64url = (buf) => b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s) => unb64(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
async function sha256(str) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(str)));
}
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e || '');
const num = (v) => (v === null || v === undefined || v === '' || isNaN(+v) ? null : Math.round(+v));

// ---------- DB ----------
const nul = (p) => p.map((x) => (x === undefined ? null : x));
const st = (env, sql, ...p) => env.DB.prepare(sql).bind(...nul(p));
const all = async (env, sql, ...p) => (await st(env, sql, ...p).all()).results || [];
const first = (env, sql, ...p) => st(env, sql, ...p).first();
const run = (env, sql, ...p) => st(env, sql, ...p).run();

// sensitive settings are stored encrypted (AES-GCM, key derived from the SETUP_KEY secret)
const SENSITIVE = ['smtp_pass', 'grow_api_key', 'vapid_private'];
async function settingsKey(env) {
  if (!env.SETUP_KEY) return null;
  return crypto.subtle.importKey('raw', await sha256('settings:' + env.SETUP_KEY), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function encValue(env, v) {
  const k = await settingsKey(env);
  if (!k || !v) return v;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, enc.encode(v)));
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
  return 'enc:v1:' + b64(out);
}
async function decValue(env, v) {
  if (!v || !String(v).startsWith('enc:v1:')) return v;
  try {
    const k = await settingsKey(env);
    const raw = unb64(v.slice(7));
    return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, k, raw.slice(12)));
  } catch { return ''; }
}
// Small self-migrations: add a column the first time it is needed (safe to run many times).
let _migrated = false;
async function migrate(env) {
  if (_migrated) return;
  try { await env.DB.prepare('SELECT prefs FROM users LIMIT 1').first(); }
  catch { try { await env.DB.prepare('ALTER TABLE users ADD COLUMN prefs TEXT').run(); } catch {} }
  try { await env.DB.prepare('SELECT notify_kinds FROM dealers LIMIT 1').first(); }
  catch { try { await env.DB.prepare('ALTER TABLE dealers ADD COLUMN notify_kinds TEXT').run(); } catch {} }
  _migrated = true;
}
// which device alerts are sent to the dealer's phone / mail (they always appear in the panel). Default: none.
const NOTIFY_KINDS = {
  toner: ['toner_low', 'toner_empty', 'toner_missing'],
  parts: ['drum_near', 'drum_end', 'part_low', 'part_end', 'waste_near', 'waste_full'],
  faults: ['jam', 'door_open', 'service', 'error', 'output_full'],
  offline: ['offline'],
  agent: ['agent_offline'],
  usb: ['usb_nocounter'],
};
function dealerNotifyKinds(dealer) {
  try { const v = JSON.parse(dealer?.notify_kinds || '[]'); return Array.isArray(v) ? v.filter((k) => NOTIFY_KINDS[k]) : []; } catch { return []; }
}
function alertKind(code) {
  const base = String(code || '').split(':')[0];
  for (const [k, list] of Object.entries(NOTIFY_KINDS)) if (list.includes(base)) return k;
  return 'faults';
}
const wantsAlert = (dealer, code) => dealerNotifyKinds(dealer).includes(alertKind(code));
const PREF_KEYS = { customers_sort: ['name', 'created', 'usage'] };
function userPrefs(u) { try { return JSON.parse(u.prefs || '{}') || {}; } catch { return {}; } }

async function getSettings(env) {
  const rows = await all(env, 'SELECT key, value FROM settings');
  const s = {};
  for (const r of rows) s[r.key] = SENSITIVE.includes(r.key) ? await decValue(env, r.value) : r.value;
  if (env.SMTP_PASS) s.smtp_pass = env.SMTP_PASS;
  if (env.GROW_API_KEY) s.grow_api_key = env.GROW_API_KEY;
  return s;
}
async function setSetting(env, key, value) {
  const v = SENSITIVE.includes(key) ? await encValue(env, value) : value;
  await run(env, 'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, v);
}

// ---------- audit log ----------
const ipOf = (req) => req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || 'local';
async function audit(env, req, user, action, target = null, details = null) {
  try {
    await run(env, 'INSERT INTO audit_log(ts,user_id,dealer_id,ip,action,target,details) VALUES(?,?,?,?,?,?,?)',
      now(), user?.id ?? null, user?.dealer_id ?? null, ipOf(req), action, target === null ? null : String(target).slice(0, 200),
      details === null ? null : (typeof details === 'string' ? details : JSON.stringify(details)).slice(0, 1000));
  } catch {}
}

// ---------- brute-force protection ----------
const LOCK_FAILS_EMAIL = 5, LOCK_FAILS_IP = 20, LOCK_WINDOW = 900, LOCK_TIME = 900;
async function lockState(env, keys) {
  const t = now();
  for (const k of keys) {
    const r = await first(env, 'SELECT * FROM login_attempts WHERE key=?', k);
    if (r && r.locked_until && r.locked_until > t) return Math.ceil((r.locked_until - t) / 60);
  }
  return 0;
}
async function registerFail(env, key, limit) {
  const t = now();
  const r = await first(env, 'SELECT * FROM login_attempts WHERE key=?', key);
  if (!r || t - r.first_ts > LOCK_WINDOW) {
    await run(env, 'INSERT INTO login_attempts(key,count,first_ts,locked_until) VALUES(?,1,?,NULL) ON CONFLICT(key) DO UPDATE SET count=1, first_ts=excluded.first_ts, locked_until=NULL', key, t);
    return false;
  }
  const count = r.count + 1;
  const lock = count >= limit;
  await run(env, 'UPDATE login_attempts SET count=?, locked_until=? WHERE key=?', count, lock ? t + LOCK_TIME : r.locked_until, key);
  return lock && !(r.locked_until && r.locked_until > t);
}
async function clearFails(env, key) { await run(env, 'DELETE FROM login_attempts WHERE key=?', key); }
function safeEqual(a, b) {
  a = String(a || ''); b = String(b || '');
  if (a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

// ---------- TOTP (RFC 6238) ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function b32enc(bytes) {
  let bits = 0, val = 0, out = '';
  for (const b of bytes) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function b32dec(str) {
  const s = String(str).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, val = 0; const out = [];
  for (const c of s) { val = (val << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return new Uint8Array(out);
}
async function totpAt(secret, counter) {
  const key = await crypto.subtle.importKey('raw', b32dec(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const msg = new Uint8Array(8);
  let c = counter;
  for (let i = 7; i >= 0; i--) { msg[i] = c & 255; c = Math.floor(c / 256); }
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const o = h[19] & 15;
  const code = ((h[o] & 127) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) % 1000000;
  return String(code).padStart(6, '0');
}
// returns the matched time-step counter, or 0
async function totpCheck(secret, code, lastUsed = 0) {
  const c = String(code || '').replace(/\D/g, '');
  if (c.length !== 6 || !secret) return 0;
  const step = Math.floor(Date.now() / 30000);
  for (const d of [0, -1, 1]) {
    const ctr = step + d;
    if (ctr <= (lastUsed || 0)) continue;
    if (safeEqual(await totpAt(secret, ctr), c)) return ctr;
  }
  return 0;
}
async function makeRecoveryCodes() {
  const codes = [], hashes = [];
  for (let i = 0; i < 8; i++) {
    const c = rnd(5) + '-' + rnd(5);
    codes.push(c);
    hashes.push(hex(await sha256('rc:' + c)));
  }
  return { codes, hashes };
}
async function useRecoveryCode(env, u, code) {
  const c = String(code || '').trim().toLowerCase();
  if (!/^[a-z0-9]{5}-[a-z0-9]{5}$/.test(c)) return false;
  let list = [];
  try { list = JSON.parse(u.recovery || '[]'); } catch {}
  const h = hex(await sha256('rc:' + c));
  const i = list.findIndex((x) => safeEqual(x, h));
  if (i < 0) return false;
  list.splice(i, 1);
  await run(env, 'UPDATE users SET recovery=? WHERE id=?', JSON.stringify(list), u.id);
  return true;
}

// ---------- passwords & sessions ----------
async function hashPass(pass, saltHex) {
  const salt = saltHex || hex(crypto.getRandomValues(new Uint8Array(16)));
  const key = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: 100000 }, key, 256);
  return { hash: hex(bits), salt };
}
function cookie(req, name) {
  const c = req.headers.get('cookie') || '';
  const m = c.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? m[1] : null;
}
async function getUser(req, env) {
  const sid = cookie(req, 'sid');
  if (!sid) return null;
  const u = await first(env,
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires > ? AND s.pending = 0 AND u.active = 1`,
    sid, now());
  return u || null;
}
async function newSession(env, userId, ip = null, pending = false) {
  const token = rnd(40);
  const life = pending ? 300 : 30 * DAY;
  await run(env, 'INSERT INTO sessions(token,user_id,expires,pending,ip) VALUES(?,?,?,?,?)', token, userId, now() + life, pending ? 1 : 0, ip);
  if (!pending) await run(env, 'UPDATE users SET last_login=? WHERE id=?', now(), userId);
  return `sid=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${life}`;
}

const pubDealer = (d) => { if (!d) return d; const { logo, ...rest } = d; return { ...rest, has_logo: !!logo }; };
function sniffImage(u) {
  if (u.length > 8 && u[0] === 0x89 && u[1] === 0x50 && u[2] === 0x4e && u[3] === 0x47) return 'image/png';
  if (u.length > 3 && u[0] === 0xff && u[1] === 0xd8 && u[2] === 0xff) return 'image/jpeg';
  if (u.length > 12 && u[0] === 0x52 && u[1] === 0x49 && u[2] === 0x46 && u[3] === 0x46 && u[8] === 0x57 && u[9] === 0x45 && u[10] === 0x42 && u[11] === 0x50) return 'image/webp';
  return null;
}

// ---------- licensing ----------
function licenseState(d) {
  if (!d) return { ok: false, reason: 'missing' };
  const t = now();
  if (d.status !== 'active') return { ok: false, reason: 'disabled' };
  if (d.plan === 'free') return { ok: true, plan: 'free' };
  if (d.paid_until && d.paid_until > t) return { ok: true, plan: d.plan, until: d.paid_until };
  if (d.plan === 'trial' && d.trial_ends && d.trial_ends > t)
    return { ok: true, plan: 'trial', until: d.trial_ends, days: Math.ceil((d.trial_ends - t) / DAY) };
  return { ok: false, reason: 'expired', plan: d.plan };
}

// ---------- SMTP (raw sockets) ----------
function mimeWord(s) {
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(enc.encode(s))}?=`;
}
function wrap76(s) {
  return s.replace(/.{1,76}/g, '$&\r\n');
}
function buildMime(cfg, { to, subject, html: body, attachments = [] }) {
  const from = cfg.smtp_from || cfg.smtp_user;
  const fromName = cfg.smtp_from_name || 'OmniPrint';
  const head = [
    `From: ${mimeWord(fromName)} <${from}>`,
    `To: <${to}>`,
    `Subject: ${mimeWord(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${rnd(20)}@${from.split('@')[1] || 'mirotech'}>`,
    'MIME-Version: 1.0',
  ];
  const htmlPart = [
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap76(b64(enc.encode(body))),
  ].join('\r\n');
  if (!attachments.length) return head.join('\r\n') + '\r\n' + htmlPart;
  const bnd = 'b_' + rnd(16);
  let out = head.join('\r\n') + `\r\nContent-Type: multipart/mixed; boundary="${bnd}"\r\n\r\n--${bnd}\r\n${htmlPart}`;
  for (const a of attachments) {
    out += `\r\n--${bnd}\r\nContent-Type: ${a.type || 'application/octet-stream'}; name="${mimeWord(a.name)}"\r\n` +
      `Content-Disposition: attachment; filename="${mimeWord(a.name)}"\r\nContent-Transfer-Encoding: base64\r\n\r\n` +
      wrap76(b64(typeof a.content === 'string' ? enc.encode(a.content) : a.content));
  }
  return out + `\r\n--${bnd}--`;
}
async function smtpSend(cfg, msg) {
  if (!cfg.smtp_host || !cfg.smtp_user) throw new Error('SMTP לא הוגדר');
  const port = +(cfg.smtp_port || 465);
  const mode = cfg.smtp_secure || (port === 465 ? 'ssl' : 'starttls');
  let socket = connect({ hostname: cfg.smtp_host, port },
    { secureTransport: mode === 'ssl' ? 'on' : mode === 'starttls' ? 'starttls' : 'off', allowHalfOpen: false });
  let reader = socket.readable.getReader();
  let writer = socket.writable.getWriter();
  let buf = '';
  const read = async () => {
    for (;;) {
      const lines = buf.split('\r\n');
      for (let i = 0; i < lines.length - 1; i++) {
        if (/^\d{3} /.test(lines[i])) {
          const resp = lines.slice(0, i + 1).join('\n');
          buf = lines.slice(i + 1).join('\r\n');
          return resp;
        }
      }
      const { value, done } = await reader.read();
      if (done) throw new Error('SMTP connection closed: ' + buf);
      buf += dec.decode(value, { stream: true });
    }
  };
  const cmd = async (line, expect) => {
    if (line !== null) await writer.write(enc.encode(line + '\r\n'));
    const r = await read();
    if (expect && !expect.includes(+r.slice(0, 3))) throw new Error(`SMTP ${r}`);
    return r;
  };
  try {
    await cmd(null, [220]);
    await cmd('EHLO mirotech-meter', [250]);
    if (mode === 'starttls') {
      await cmd('STARTTLS', [220]);
      reader.releaseLock();
      writer.releaseLock();
      socket = socket.startTls();
      reader = socket.readable.getReader();
      writer = socket.writable.getWriter();
      buf = '';
      await cmd('EHLO mirotech-meter', [250]);
    }
    await cmd('AUTH LOGIN', [334]);
    await cmd(b64(enc.encode(cfg.smtp_user)), [334]);
    await cmd(b64(enc.encode(cfg.smtp_pass || '')), [235]);
    const from = cfg.smtp_from || cfg.smtp_user;
    await cmd(`MAIL FROM:<${from}>`, [250]);
    await cmd(`RCPT TO:<${msg.to}>`, [250, 251]);
    await cmd('DATA', [354]);
    const data = buildMime(cfg, msg).replace(/\r\n\./g, '\r\n..');
    await cmd(data + '\r\n.', [250]);
    await cmd('QUIT', null).catch(() => {});
  } finally {
    try { await socket.close(); } catch {}
  }
}
function mailLayout(title, inner) {
  return `<!doctype html><html dir="rtl" lang="he"><body style="margin:0;background:#f3f5f8;font-family:Arial,sans-serif">
<div style="max-width:560px;margin:24px auto;background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e3e7ee">
<div style="background:#13294B;color:#fff;padding:18px 24px;font-size:18px;font-weight:bold"><span dir="ltr" style="font-family:Poppins,Arial,sans-serif;letter-spacing:-.3px"><span style="color:#4DA6FF">Omni</span><span style="color:#F7801A">Print</span></span> &nbsp;·&nbsp; ${esc(title)}</div>
<div style="padding:24px;color:#1f2a37;font-size:15px;line-height:1.7">${inner}</div>
<div style="padding:14px 24px;background:#f7f8fa;color:#7a8594;font-size:12px">הודעה אוטומטית ממערכת OmniPrint · by Mirotech Solutions</div>
</div></body></html>`;
}
const btn = (href, text) =>
  `<p style="margin:24px 0"><a href="${esc(href)}" style="background:#13294B;color:#fff;text-decoration:none;padding:12px 22px;border-radius:10px;font-weight:bold">${esc(text)}</a></p>`;
// A dealer with a single person who can take calls: one active technician, or (no technicians) the dealer himself → auto-assign.
async function soleAssignee(env, dealerId) {
  const techs = await all(env, `SELECT id FROM users WHERE dealer_id=? AND role='tech' AND active=1 LIMIT 2`, dealerId);
  if (techs.length === 1) return techs[0].id;
  if (techs.length > 1) return null;
  const owners = await all(env, `SELECT id FROM users WHERE dealer_id=? AND role='dealer' AND active=1 LIMIT 2`, dealerId);
  return owners.length === 1 ? owners[0].id : null;
}

async function sendMail(env, msg) {
  const cfg = await getSettings(env);
  await smtpSend(cfg, msg);
}

// ---------- Web Push (VAPID, payload-less) ----------
async function vapidKeys(env) {
  const s = await getSettings(env);
  if (s.vapid_public && s.vapid_private) return { pub: s.vapid_public, priv: JSON.parse(s.vapid_private) };
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pub = b64url(await crypto.subtle.exportKey('raw', kp.publicKey));
  const priv = await crypto.subtle.exportKey('jwk', kp.privateKey);
  await setSetting(env, 'vapid_public', pub);
  await setSetting(env, 'vapid_private', JSON.stringify(priv));
  return { pub, priv };
}
async function sendPush(env, endpoint) {
  const { pub, priv } = await vapidKeys(env);
  const key = await crypto.subtle.importKey('jwk', priv, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const aud = new URL(endpoint).origin;
  const header = b64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payload = b64url(enc.encode(JSON.stringify({ aud, exp: now() + 12 * 3600, sub: 'mailto:admin@mirotech.tech' })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${header}.${payload}`));
  const jwt = `${header}.${payload}.${b64url(sig)}`;
  const r = await fetch(endpoint, {
    method: 'POST',
    headers: { TTL: '86400', Urgency: 'high', Authorization: `vapid t=${jwt}, k=${pub}`, 'Content-Length': '0' },
  });
  if (r.status === 404 || r.status === 410) await run(env, 'DELETE FROM push_subs WHERE endpoint=?', endpoint);
  return r.status;
}
// store a notification per user (the service worker fetches it on push) and send the push
async function notifyUsers(env, userIds, note) {
  const ids = [...new Set(userIds)].filter(Boolean);
  if (!ids.length) return;
  const t = now();
  await env.DB.batch(ids.map((id) => st(env, 'INSERT INTO notifications(user_id,title,body,url,created_at) VALUES(?,?,?,?,?)', id, note.title, note.body, note.url || '/', t)));
  const ph = ids.map(() => '?').join(',');
  const subs = await all(env, `SELECT endpoint FROM push_subs WHERE user_id IN (${ph})`, ...ids);
  await Promise.all(subs.map((x) => sendPush(env, x.endpoint).catch(() => {})));
}
async function pushDealer(env, dealerId, note) {
  const users = await all(env, 'SELECT id FROM users WHERE dealer_id=? AND active=1', dealerId);
  await notifyUsers(env, users.map((u) => u.id), note);
}

// ---------- printer data normalization ----------
const COLOR_HE = { black: 'שחור', cyan: 'ציאן', magenta: 'מג׳נטה', yellow: 'צהוב', unknown: '' };
function colorKey(s) {
  const t = String(s || '').toLowerCase();
  if (/cyan|ציאן/.test(t)) return 'cyan';
  if (/magenta|מג/.test(t)) return 'magenta';
  if (/yellow|צהוב/.test(t)) return 'yellow';
  if (/black|שחור|\bbk\b|\bk\b/.test(t)) return 'black';
  return 'unknown';
}
const TONER_TYPES = [3, 5, 6, 21];
// Printer-MIB prtMarkerSuppliesType → Hebrew. Parts are "consumed" (level = life left);
// waste toner is a receptacle (level = free space left, RFC 3805).
const PART_HE = { 9: 'תוף', 10: 'דבלופר', 11: 'שמן Fuser', 15: 'יחידת קיבוע (Fuser)', 16: 'חוט קורונה', 17: 'פתילת שמן', 18: 'יחידת ניקוי', 19: 'רפידת ניקוי Fuser', 20: 'יחידת העברה', 22: 'יחידת שמן Fuser' };
const PART_LOW = 10; // % life left that raises a "near end of life" alert
const GROUP_HE = { 6: 'מכסה', 8: 'מגש הזנה', 9: 'מגש יציאה', 10: 'יחידת ההדפסה', 11: 'חומרים מתכלים', 13: 'נתיב הנייר', 30: 'יחידת גימור', 31: 'יחידת גימור' };

function deriveAlerts(d, threshold) {
  const out = new Map();
  const add = (key, severity, message) => { if (!out.has(key)) out.set(key, { key, severity, message }); };
  if (d.reachable === false) {
    add('offline', 'warning', 'המכשיר לא מגיב ברשת (כבוי או נותק)');
    return [...out.values()];
  }
  const tonerEmpty = new Set();
  for (const s of d.supplies || []) {
    if (!TONER_TYPES.includes(+s.type)) continue;
    const c = colorKey(s.color || s.name);
    const pct = s.pct;
    if (pct === 0) { add(`toner_empty:${c}`, 'critical', `טונר ${COLOR_HE[c]} נגמר`.replace('  ', ' ')); tonerEmpty.add(c); }
    else if (pct !== null && pct !== undefined && pct <= threshold)
      add(`toner_low:${c}`, 'warning', `טונר ${COLOR_HE[c]} נמוך (${pct}%)`.replace('  ', ' '));
  }
  for (const s of d.supplies || []) {
    const pct = s.pct;
    if (pct === null || pct === undefined) continue;
    const c = colorKey(s.color || s.name);
    const cn = c !== 'unknown' ? ' ' + COLOR_HE[c] : '';
    if (+s.type === 4) {
      if (pct === 0) add('waste_full', 'critical', 'מיכל טונר פסולת מלא');
      else if (pct <= PART_LOW) add('waste_near', 'warning', `מיכל טונר פסולת כמעט מלא (נותר ${pct}% מקום)`);
    } else if (PART_HE[+s.type]) {
      if (pct === 0) add(`part_end:${s.type}:${c}`, 'critical', `${PART_HE[+s.type]}${cn} בסוף חיים – להחלפה`);
      else if (pct <= PART_LOW) add(`part_low:${s.type}:${c}`, 'warning', `${PART_HE[+s.type]}${cn} קרוב לסוף חיים (${pct}%)`);
    }
  }
  for (const a of d.alerts || []) {
    const code = +a.code;
    const desc = (a.desc || '').trim();
    const where = (GROUP_HE[+a.group] || '') + (+a.group === 8 && a.gidx ? ` ${a.gidx}` : '');
    const suffix = desc ? ` (${desc})` : '';
    if (code === 8) add('jam', 'critical', `תקיעת נייר${where ? ' – ' + where : ''}${suffix}`);
    else if ([3, 5, 501].includes(code)) add('door_open', 'warning', `דלת / מכסה פתוחים${where && where !== 'מכסה' ? ' – ' + where : ''}${suffix}`);
    else if (isPaperAlert(a)) continue;   // empty / low paper tray is the customer's business – no alert
    else if ([1101, 1102].includes(code)) { const c = colorKey(desc); if (!tonerEmpty.has(c)) add(`toner_empty:${c}`, 'critical', `טונר ${COLOR_HE[c]} נגמר`.replace('  ', ' ')); }
    else if ([1104, 1105].includes(code)) { const c = colorKey(desc); if (!tonerEmpty.has(c)) add(`toner_low:${c}`, 'warning', `טונר ${COLOR_HE[c]} נמוך`.replace('  ', ' ')); }
    else if (code === 1115) add('toner_missing', 'critical', `מחסנית טונר חסרה${suffix}`);
    else if ([1109, 1110].includes(code)) add('waste_full', 'critical', 'מיכל טונר פסולת מלא');
    else if ([1107, 1108].includes(code)) add('waste_near', 'warning', 'מיכל טונר פסולת כמעט מלא');
    else if (code === 1112) add('drum_end', 'critical', `תוף (OPC) בסוף חיים${suffix}`);
    else if (code === 1111) add('drum_near', 'info', `תוף (OPC) קרוב לסוף חיים${suffix}`);
    else if (code === 903) add('output_full', 'warning', 'מגש היציאה מלא');
    else if ([30, 32, 33, 37, 38, 1001, 1002, 1003, 1004].includes(code)) add('service', 'critical', `תקלה – נדרש טכנאי${suffix}`);
    else if (+a.sev === 3 && desc) add('error:' + code, 'critical', desc);
  }
  const e = new Set(d.errors || []);
  if (e.has('jammed')) add('jam', 'critical', 'תקיעת נייר');
  if (e.has('doorOpen')) add('door_open', 'warning', 'דלת / מכסה פתוחים');
  if (e.has('serviceRequested') && realService(d)) add('service', 'critical', 'נדרש טכנאי');
  if (e.has('usbNoCounter')) add('usb_nocounter', 'warning', 'מדפסת USB שלא מדווחת מונה (דגם GDI) – יש לקרוא מונה ידנית');
  if (e.has('noToner') && ![...out.keys()].some((k) => k.startsWith('toner_empty'))) add('toner_empty:unknown', 'critical', 'טונר נגמר');
  if (e.has('lowToner') && ![...out.keys()].some((k) => k.startsWith('toner_'))) add('toner_low:unknown', 'warning', 'טונר נמוך');
  // a low-toner alert is redundant when the same color is empty
  for (const k of [...out.keys()]) if (k.startsWith('toner_low:') && out.has('toner_empty:' + k.split(':')[1])) out.delete(k);
  return [...out.values()];
}

// paper tray empty / low (Printer-MIB alert codes 807/808, or "other" in the input group)
function isPaperAlert(a) { const c = +a.code; return c === 807 || c === 808 || (c === 13 && +a.group === 8); }
// many copiers (Konica Minolta…) raise "service requested" only because a tray is empty
function realService(d) {
  const al = d.alerts || [];
  return !al.length || al.some((a) => !isPaperAlert(a) && +a.sev >= 3);
}

function cleanSerial(d) {
  const s = String(d.serial || '').replace(/[^\w\-]/g, '').toUpperCase();
  if (s.length >= 4 && !/^0+$/.test(s)) return s;
  if (d.mac) return 'MAC-' + String(d.mac).replace(/[^0-9a-f]/gi, '').toUpperCase();
  return 'IP-' + (d.ip || 'unknown');
}

async function syncAlerts(env, dev, list, agentId) {
  const t = now();
  const open = await all(env, 'SELECT * FROM alerts WHERE device_id=? AND resolved_at IS NULL', dev.id);
  const openMap = new Map(open.map((a) => [a.code, a]));
  const want = new Map(list.map((a) => [a.key, a]));
  const stmts = [];
  const fresh = [];
  for (const [key, a] of want) {
    if (!openMap.has(key)) {
      stmts.push(st(env,
        'INSERT INTO alerts(dealer_id,customer_id,device_id,agent_id,code,severity,message,started_at) VALUES(?,?,?,?,?,?,?,?)',
        dev.dealer_id, dev.customer_id, dev.id, agentId, key, a.severity, a.message, t));
      if (a.severity !== 'info') fresh.push(a);
    } else if (openMap.get(key).message !== a.message) {
      stmts.push(st(env, 'UPDATE alerts SET message=? WHERE id=?', a.message, openMap.get(key).id));
    }
  }
  for (const [key, a] of openMap) if (!want.has(key)) stmts.push(st(env, 'UPDATE alerts SET resolved_at=? WHERE id=?', t, a.id));
  if (stmts.length) await env.DB.batch(stmts);
  return fresh;
}

async function processReport(env, agent, payload, source = 'agent') {
  const t = now();
  const dealer = await first(env, 'SELECT * FROM dealers WHERE id=?', agent.dealer_id);
  const threshold = dealer?.toner_threshold ?? 15;
  const existing = await all(env, 'SELECT * FROM devices WHERE customer_id=?', agent.customer_id);
  const bySerial = new Map(existing.map((d) => [d.serial, d]));
  const newAlerts = [];
  const walk = [];
  const pts = num(payload.ts);
  const ts = pts && pts <= t && pts > t - 30 * DAY ? pts : t; // queued (offline/stick) and file reports keep their original time

  // printers the customer marked as private in the desktop app: hide them and stop updating
  const excl = new Set((Array.isArray(payload.excluded) ? payload.excluded : []).slice(0, 200).map((x) => cleanSerial({ serial: x })));
  for (const sn of excl) {
    const dv = bySerial.get(sn);
    if (dv && !dv.excluded) await run(env, 'UPDATE devices SET hidden=1, excluded=1 WHERE id=?', dv.id);
  }
  for (const d of (payload.devices || []).slice(0, 500)) {
    const serial = cleanSerial(d);
    if (excl.has(serial)) continue;
    let dev = bySerial.get(serial);
    if (dev && dev.excluded && d.reachable !== false) { await run(env, 'UPDATE devices SET hidden=0, excluded=0 WHERE id=?', dev.id); dev.hidden = 0; dev.excluded = 0; }
    const c = d.counters || {};
    let total = num(c.total), bw = num(c.bw), color = num(c.color), large = num(c.large);
    const isColor = d.is_color ? 1 : 0;
    if (!isColor && bw === null && total !== null) bw = total;
    if (total === null && bw !== null) total = bw + (color || 0);
    // color machine that reports only total + B&W (e.g. Konica Minolta profile) → color = total − B&W
    if (isColor && color === null && total !== null && bw !== null && total >= bw) color = total - bw;
    const supplies = JSON.stringify((d.supplies || []).slice(0, 30).map((s) => ({
      name: String(s.name || '').slice(0, 80), type: num(s.type), color: colorKey(s.color || s.name),
      pct: s.pct === null || s.pct === undefined ? null : Math.max(0, Math.min(100, num(s.pct))), level: num(s.level), max: num(s.max),
    })));
    const status = JSON.stringify({ reachable: d.reachable !== false, errors: d.errors || [], printer: d.printer_status || null });
    const alertsRaw = JSON.stringify((d.alerts || []).slice(0, 30));

    if (d.reachable === false && !dev) continue;
    if (!dev) {
      const r = await run(env,
        `INSERT INTO devices(dealer_id,customer_id,agent_id,serial,ip,mac,manufacturer,model,location,is_color,total,bw,color,large,supplies,alerts,status,first_seen,last_seen,last_read_ts,profile)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        agent.dealer_id, agent.customer_id, agent.id, serial, d.ip, d.mac, d.manufacturer, d.model, d.location, isColor,
        total, bw, color, large, supplies, alertsRaw, status, ts, ts, ts, d.profile);
      dev = { id: r.meta.last_row_id, dealer_id: agent.dealer_id, customer_id: agent.customer_id, last_read_ts: ts, total };
      await run(env, 'INSERT INTO readings(device_id,ts,total,bw,color,large,supplies,source) VALUES(?,?,?,?,?,?,?,?)',
        dev.id, ts, total, bw, color, large, supplies, source);
    } else if (d.reachable === false) {
      await run(env, 'UPDATE devices SET status=? WHERE id=?', status, dev.id);
    } else {
      const changed = dev.total !== total || dev.supplies !== supplies || dev.alerts !== alertsRaw || dev.status !== status || dev.ip !== d.ip;
      if (changed || !dev.last_seen || ts - dev.last_seen > 1800 || source === 'file') {
        await run(env,
          `UPDATE devices SET agent_id=?, ip=?, mac=COALESCE(?,mac), manufacturer=COALESCE(?,manufacturer), model=COALESCE(?,model),
           is_color=?, total=?, bw=?, color=?, large=?, supplies=?, alerts=?, status=?, last_seen=MAX(COALESCE(last_seen,0),?), profile=? WHERE id=?`,
          agent.id, d.ip, d.mac, d.manufacturer, d.model, isColor, total, bw, color, large, supplies, alertsRaw, status, ts, d.profile, dev.id);
      }
      const since = ts - (dev.last_read_ts || 0);
      if (source === 'file' || (since >= 3600 && (dev.total !== total || since >= DAY))) {
        await run(env, 'INSERT INTO readings(device_id,ts,total,bw,color,large,supplies,source) VALUES(?,?,?,?,?,?,?,?)',
          dev.id, ts, total, bw, color, large, supplies, source);
        await run(env, 'UPDATE devices SET last_read_ts=? WHERE id=?', ts, dev.id);
      }
    }
    const fresh = await syncAlerts(env, dev, deriveAlerts(d, threshold), agent.id);
    for (const a of fresh) newAlerts.push({ ...a, device: d.model || serial, ip: d.ip });

    if (source === 'agent' && d.reachable !== false && dev && dev.walk_req) walk.push('!' + serial);   // requested from the panel
    else if (source === 'agent' && d.reachable !== false && isColor && (!d.profile || d.profile === 'generic')) {
      const w = await first(env, 'SELECT id FROM snmp_walks WHERE manufacturer IS ? AND model IS ? LIMIT 1', d.manufacturer || null, d.model || null);
      if (!w) walk.push(serial);
    }
  }
  if (source === 'agent' && !payload.station) {   // a USB station's cloud fallback does not speak for the main install
    await run(env, 'UPDATE agents SET last_seen=?, hostname=COALESCE(?,hostname), version=COALESCE(?,version) WHERE id=?',
      t, payload.hostname, payload.version, agent.id);
    await run(env, `UPDATE alerts SET resolved_at=? WHERE agent_id=? AND code='agent_offline' AND resolved_at IS NULL`, t, agent.id);
  }
  return { newAlerts, walk, dealer };
}

async function notifyAlerts(env, dealer, customer, alerts) {
  alerts = alerts.filter((a) => wantsAlert(dealer, a.code || a.key));
  if (!alerts.length) return;
  await pushDealer(env, dealer.id, { title: customer?.name || 'התרעה', body: `${alerts[0].device}: ${alerts[0].message}` + (alerts.length > 1 ? ` (+${alerts.length - 1})` : ''), url: '/#/alerts' }).catch(() => {});
  if (!dealer.alert_email) return;
  const owner = await first(env, `SELECT email FROM users WHERE dealer_id=? AND role='dealer' AND active=1 ORDER BY id LIMIT 1`, dealer.id);
  if (!owner) return;
  const s = await getSettings(env);
  const rows = alerts.map((a) =>
    `<tr><td style="padding:6px;border-bottom:1px solid #eee">${esc(a.device)}</td><td style="padding:6px;border-bottom:1px solid #eee">${esc(a.message)}</td></tr>`).join('');
  await sendMail(env, {
    to: owner.email,
    subject: `התרעה: ${customer?.name || ''} – ${alerts[0].message}`,
    html: mailLayout('התרעת מכשיר', `<b>לקוח:</b> ${esc(customer?.name)}<br><table style="width:100%;border-collapse:collapse;margin-top:12px">${rows}</table>${s.app_url ? btn(s.app_url, 'פתח את הממשק') : ''}`),
  }).catch(() => {});
}

async function notifyAssignee(env, callId, origin) {
  const c = await first(env,
    `SELECT s.*, cu.name AS customer, cu.address, d.model, d.label AS device_label, u.email AS tech_email, u.name AS tech_name
     FROM service_calls s JOIN customers cu ON cu.id=s.customer_id LEFT JOIN devices d ON d.id=s.device_id JOIN users u ON u.id=s.assigned_to WHERE s.id=?`, callId);
  if (!c) return;
  const dev = c.device_label || c.model;
  await notifyUsers(env, [c.assigned_to], {
    title: `${c.priority === 'urgent' ? '🔴 דחוף · ' : ''}קריאה חדשה – ${c.customer}`,
    body: `${c.title}${dev ? ' · ' + dev : ''}${c.address ? ' · ' + c.address : ''}`, url: '/#/calls',
  }).catch(() => {});
  await sendMail(env, {
    to: c.tech_email, subject: `${c.priority === 'urgent' ? 'דחוף: ' : ''}קריאת שירות חדשה – ${c.customer}`,
    html: mailLayout('קריאת שירות', `שלום ${esc(c.tech_name || '')},<br>שויכה אליך קריאת שירות:<br><br><b>לקוח:</b> ${esc(c.customer)}${c.address ? '<br><b>כתובת:</b> ' + esc(c.address) : ''}${dev ? '<br><b>מכשיר:</b> ' + esc(dev) : ''}<br><b>נושא:</b> ${esc(c.title)}${c.description ? '<br><b>פרטים:</b> ' + esc(c.description) : ''}${btn(origin + '/#/calls', 'לקריאות שלי')}`),
  }).catch(() => {});
}


// ---------- public QR reporting (sticker on the machine) ----------
const ISSUE_ICONS = {
  jam: 'M6 3h9l3 3v15H6zM9 9l2 2-2 2 2 2-2 2M14 9l-2 2 2 2-2 2 2 2',
  toner: 'M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z',
  noprint: 'M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M9 13l6 6M15 13l-6 6',
  quality: 'M4 4h16v16H4zM8 4v16M12 4v16M16 4v16',
  paper: 'M7 3h10v4H7zM4 9h16v5H4zM7 14h10v7H7z',
  scan: 'M3 10h18v8H3zM6 10l4-6h8M7 14h6',
  error: 'M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01',
  network: 'M5 12.6a10 10 0 0 1 14 0M8.5 16.1a5 5 0 0 1 7 0M2 8.8a15 15 0 0 1 20 0M12 20h.01',
  wrench: 'M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.5-2.5z',
  staple: 'M8 3h8v6H8zM5 9h14v12H5zM9 14h6',
  phone: 'M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z',
  other: 'M5 12h.01M12 12h.01M19 12h.01',
};
const DEFAULT_ISSUES = [
  { id: 'jam', label: 'תקיעת נייר', icon: 'jam' }, { id: 'toner', label: 'נגמר טונר / הדפסה חלשה', icon: 'toner' },
  { id: 'noprint', label: 'לא מדפיסה / לא מצלמת', icon: 'noprint' }, { id: 'quality', label: 'פסים או כתמים בהדפסה', icon: 'quality' },
  { id: 'paper', label: 'בעיה במגש / נגמר נייר', icon: 'paper' }, { id: 'scan', label: 'בעיה בסריקה', icon: 'scan' },
  { id: 'error', label: 'הודעת שגיאה על המסך', icon: 'error' }, { id: 'other', label: 'אחר', icon: 'other' },
];
function issuesFor(dealer) {
  try {
    const list = JSON.parse(dealer?.report_issues || 'null');
    if (Array.isArray(list) && list.length) return list;
  } catch {}
  return DEFAULT_ISSUES;
}
function cleanIssues(list) {
  if (!Array.isArray(list)) throw new Error('רשימה לא תקינה');
  const out = [];
  for (const x of list.slice(0, 16)) {
    const label = String(x?.label || '').trim().slice(0, 40);
    if (!label) continue;
    const icon = ISSUE_ICONS[x.icon] ? x.icon : 'wrench';
    const id = /^[a-z0-9]{1,12}$/.test(x.id || '') ? x.id : 'c' + rnd(6);
    if (!out.some((o) => o.id === id)) out.push({ id, label, icon });
  }
  if (!out.length) throw new Error('צריך לפחות סוג תקלה אחד');
  return out;
}
const ico = (name, size = 26) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ISSUE_ICONS[name] || ISSUE_ICONS.other}"/></svg>`;
async function ensureReportToken(env, c) {
  if (c.report_token) return c.report_token;
  const t = rnd(20);
  await run(env, 'UPDATE customers SET report_token=? WHERE id=? AND report_token IS NULL', t, c.id);
  return (await first(env, 'SELECT report_token FROM customers WHERE id=?', c.id)).report_token;
}
// ---------- call photos ----------
// The report page shrinks photos in the browser (max 1600px, JPEG ~70%) → ~150–300KB each.
// Server keeps at most 3 per call, max 1.5MB each, and the cron deletes them 30 days after the call is closed (90 days max).
const MAX_PHOTOS = 3, MAX_PHOTO_BYTES = 1_500_000, PHOTO_KEEP_DAYS = 30, PHOTO_MAX_DAYS = 90;
function imageType(b) {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return null;
}
async function savePhotos(env, callId, dealerId, files) {
  let n = 0;
  for (const f of files || []) {
    if (n >= MAX_PHOTOS) break;
    if (!f || typeof f === 'string' || !f.size || f.size > MAX_PHOTO_BYTES) continue;
    const b = new Uint8Array(await f.arrayBuffer());
    const type = imageType(b);
    if (!type) continue;                       // only real JPEG/PNG/WEBP (checked by content, not by name)
    await run(env, 'INSERT INTO call_photos(call_id,dealer_id,mime,size,data,created_at) VALUES(?,?,?,?,?,?)', callId, dealerId, type, b.length, b, now());
    n++;
  }
  return n;
}

function reportShell(title, inner, head = '') {
  return `<!doctype html><html dir="rtl" lang="he"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#13294B"><title>${esc(title)}</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Heebo:wght@400;500;700;800&display=swap"><style>
*{box-sizing:border-box}body{margin:0;font-family:Heebo,Arial,sans-serif;background:#F4F6FA;color:#0F1B2D;overflow-x:hidden}
.top{background:#13294B;color:#fff;padding:22px 18px 64px;text-align:center}.top .lg{display:inline-flex;background:#fff;border-radius:14px;padding:8px 14px;margin-bottom:12px}
.top .lg img{max-height:48px;max-width:200px;object-fit:contain;display:block}.top .co{font-weight:800;font-size:18px;margin-bottom:10px}
.top h1{margin:0;font-size:24px;font-weight:800}.top p{margin:4px 0 0;color:#C9D3E3;font-size:15px}
.wrap{position:relative;max-width:520px;margin:-46px auto 0;padding:0 14px 32px}
.card{background:#fff;border-radius:18px;padding:18px;margin-bottom:14px;box-shadow:0 6px 24px rgba(19,41,75,.08)}
.step{display:flex;align-items:center;gap:8px;font-weight:700;font-size:16px;margin:0 0 12px}.step b{width:26px;height:26px;border-radius:50%;background:#F2A900;color:#13294B;display:inline-flex;align-items:center;justify-content:center;font-size:14px}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.tile{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;text-align:center;min-height:100px;padding:12px 8px;border:2px solid #E3E8F1;border-radius:14px;background:#fff;color:#13294B;font-size:14px;font-weight:500;line-height:1.3;cursor:pointer}
.tile input{position:absolute;opacity:0;pointer-events:none}.tile svg{color:#13294B}
.tile:has(input:checked){border-color:#13294B;background:#F2F6FC;box-shadow:inset 0 0 0 1px #13294B}.tile:has(input:checked) svg{color:#F2A900}
.tile:has(input:focus-visible){outline:3px solid #9DB6E3}
.mach{display:flex;flex-direction:column;gap:8px}.mach .tile{flex-direction:row;justify-content:flex-start;min-height:60px;padding:10px 14px;text-align:right;gap:12px}
.mach .tile small{display:block;color:#5B6B82;font-weight:400}
label.f{display:block;font-size:14px;color:#5B6B82;margin:12px 0 6px}input.t,textarea{width:100%;padding:13px;border:1px solid #D3DBE7;border-radius:12px;font:inherit;font-size:16px;background:#fff}
textarea{min-height:84px}.two{display:grid;grid-template-columns:1fr 1fr;gap:10px}
button{width:100%;margin-top:6px;padding:16px;border:0;border-radius:14px;background:#13294B;color:#fff;font:inherit;font-weight:800;font-size:18px;cursor:pointer}
button.sec{background:#fff;color:#B91C1C;border:1.5px solid #F3C3C3;font-size:16px;font-weight:700;padding:13px}
.ok{display:flex;flex-direction:column;align-items:center;gap:6px;text-align:center;padding:8px 0 4px}.ok .ck{width:64px;height:64px;border-radius:50%;background:#DCFCE7;color:#15803D;display:flex;align-items:center;justify-content:center}
.ok h2{margin:6px 0 0;font-size:22px}.mut{color:#5B6B82;font-size:14px;text-align:center}.mut a{color:#13294B;font-weight:700}
.hp{position:absolute;top:0;right:0;width:1px;height:1px;opacity:0;overflow:hidden;pointer-events:none;border:0;padding:0}
.phpick{display:flex;align-items:center;justify-content:center;gap:10px;border:2px dashed #C9D3E3;border-radius:14px;padding:16px;cursor:pointer;color:#13294B;font-weight:700;background:#F8FAFD}
.phpick input{position:absolute;opacity:0;width:1px;height:1px}
.phpick:focus-within{outline:3px solid #F7801A55}
.thumbs{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}.thumbs img{width:76px;height:76px;object-fit:cover;border-radius:10px;border:1px solid #E3E8F1}
.phnote{font-size:12px;color:#5B6B82;margin-top:6px}
.call{display:flex;align-items:center;gap:10px;border-top:1px solid #EEF2F7;padding-top:12px;margin-top:12px}.call div{flex:1}.call form{flex-shrink:0}.call button{width:auto;padding:9px 12px;font-size:14px;margin:0}
.tag{display:inline-block;background:#FEF3C7;color:#92400E;border-radius:20px;padding:2px 10px;font-size:12px;font-weight:700}
</style></head><body>${head}<div class="wrap">${inner}</div></body></html>`;
}
function reportHead(token, dealer, title, sub) {
  const logo = dealer?.logo ? `<div class="lg"><img src="/r/${token}/logo?v=${dealer.logo_ver || 0}" alt="${esc(dealer.company)}"></div>` : `<div class="co">${esc(dealer?.company || '')}</div>`;
  return `<header class="top">${logo}<h1>${esc(title)}</h1>${sub ? `<p>${esc(sub)}</p>` : ''}</header>`;
}
const CHECK_SVG = '<svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>';
function openCallsFromCookies(req) {
  const out = [];
  for (const m of (req.headers.get('cookie') || '').matchAll(/(?:^|;\s*)mpc_(\d+)=([a-z0-9]{24})/g)) out.push({ id: +m[1], ct: m[2] });
  return out.slice(0, 10);
}
async function reportPage(req, env, ctx, token, origin, sub) {
  const c = await first(env, 'SELECT * FROM customers WHERE report_token=?', token);
  if (!c) return html(reportShell('קישור לא תקין', '<div class="card"><div class="ok"><h2>הקישור לא תקין</h2><p class="mut">ייתכן שהמדבקה הוחלפה. פנו לספק השירות.</p></div></div>', '<header class="top"><h1>דיווח על תקלה</h1></header>'), 404);
  const dealer = await first(env, 'SELECT * FROM dealers WHERE id=?', c.dealer_id);
  if (sub === 'logo') {
    if (!dealer?.logo || !['image/png', 'image/jpeg', 'image/webp'].includes(dealer.logo_type)) return new Response('not found', { status: 404 });
    return new Response(unb64(dealer.logo), { headers: { 'content-type': dealer.logo_type, 'cache-control': 'public, max-age=86400', 'content-security-policy': "default-src 'none'" } });
  }
  const ip = ipOf(req);
  const phoneLine = dealer?.phone ? `<p class="mut">לשאלות: <a href="tel:${esc(dealer.phone)}" dir="ltr">${esc(dealer.phone)}</a></p>` : '';
  const head = (t, st) => reportHead(token, dealer, t, st);
  const issues = issuesFor(dealer);
  if (req.method === 'POST' && sub === 'cancel') {
    const f = await req.formData();
    const call = await first(env, 'SELECT * FROM service_calls WHERE id=? AND customer_id=?', num(f.get('call')), c.id);
    if (!call || !call.cancel_token || !safeEqual(call.cancel_token, f.get('ct'))) return html(reportShell('שגיאה', '<div class="card"><div class="ok"><h2>לא ניתן לבטל</h2></div></div>', head('דיווח על תקלה')), 403);
    if (['open', 'accepted'].includes(call.status)) {
      await run(env, `UPDATE service_calls SET status='cancelled', closed_at=?, actions=? WHERE id=?`, now(), 'בוטלה ע״י הלקוח – התקלה הסתדרה', call.id);
      ctx.waitUntil(pushDealer(env, c.dealer_id, { title: `הלקוח ביטל קריאה – ${c.name}`, body: `${call.title}: התקלה הסתדרה`, url: `/#/customers/${c.id}` }).catch(() => {}));
    }
    return new Response(reportShell('הקריאה בוטלה', `<div class="card"><div class="ok"><div class="ck">${CHECK_SVG}</div><h2>הקריאה בוטלה</h2><p class="mut">תודה שעדכנתם! אם התקלה חוזרת, אפשר לסרוק שוב את הקוד.</p></div></div>`, head('תודה!')),
      { headers: { 'content-type': 'text/html; charset=utf-8', 'set-cookie': `mpc_${call.id}=; Path=/r/${token}; Max-Age=0; HttpOnly; Secure; SameSite=Lax` } });
  }
  if (req.method === 'POST') {
    if (await lockState(env, ['q:' + ip])) return html(reportShell('נסו מאוחר יותר', '<div class="card"><div class="ok"><h2>נשלחו יותר מדי קריאות</h2><p class="mut">נסו שוב בעוד כרבע שעה, או התקשרו לספק השירות.</p>' + phoneLine + '</div></div>', head('דיווח על תקלה')), 429);
    await registerFail(env, 'q:' + ip, 6);
    const f = await req.formData();
    if (String(f.get('website') || '')) return html(reportShell('נשלח', '<div class="card"><div class="ok"><h2>הקריאה נשלחה</h2></div></div>', head('תודה!')));
    const issue = issues.find((x) => x.id === String(f.get('issue') || '')) || { label: 'אחר' };
    const name = String(f.get('name') || '').trim().slice(0, 60), phone = String(f.get('phone') || '').trim().slice(0, 20);
    const details = String(f.get('details') || '').trim().slice(0, 600);
    const digits = phone.replace(/\D/g, '');
    if (name.length < 2 || digits.length < 9 || digits.length > 13)
      return html(reportShell('חסרים פרטים', `<div class="card"><div class="ok"><h2>חסרים שם וטלפון לחזרה</h2><p class="mut">כדי שנוכל לחזור אליכם, יש למלא שם ומספר טלפון תקין.</p>
        <a class="sec" style="display:inline-block;margin-top:10px;padding:10px 18px;border-radius:10px;text-decoration:none" href="/r/${token}">חזרה לטופס</a></div></div>`, head('דיווח על תקלה')), 400);
    let dev = num(f.get('device_id'));
    const d = dev ? await first(env, 'SELECT id, model, label, location FROM devices WHERE id=? AND customer_id=? AND hidden=0', dev, c.id) : null;
    if (!d) dev = null;
    const ct = rnd(24);
    const devName = d ? (d.label || d.model) + (d.location ? ` (${d.location})` : '') : '';
    const desc = [details, name || phone ? `דיווח: ${name}${phone ? ' · ' + phone : ''}` : ''].filter(Boolean).join('\n');
    const auto = await soleAssignee(env, c.dealer_id);
    const r = await run(env,
      `INSERT INTO service_calls(dealer_id,customer_id,device_id,title,description,priority,status,created_at,source,reporter,reporter_phone,cancel_token,assigned_to)
       VALUES(?,?,?,?,?,'normal','open',?,'qr',?,?,?,?)`, c.dealer_id, c.id, dev, issue.label, desc, now(), name, phone, ct, auto);
    const id = r.meta.last_row_id;
    const nPhotos = await savePhotos(env, id, c.dealer_id, f.getAll('photo'));
    ctx.waitUntil((async () => {
      if (auto) { const au = await first(env, 'SELECT role FROM users WHERE id=?', auto); if (au?.role === 'tech') await notifyAssignee(env, id, origin).catch(() => {}); }
      await pushDealer(env, c.dealer_id, { title: `קריאה חדשה מהלקוח – ${c.name}`, body: `${issue.label}${devName ? ' · ' + devName : ''}${name ? ' · ' + name : ''}${nPhotos ? ' · 📷' : ''}`, url: '/#/calls' }).catch(() => {});
      if (dealer?.qr_email) {
        const owner = await first(env, `SELECT email FROM users WHERE dealer_id=? AND role='dealer' AND active=1 ORDER BY id LIMIT 1`, c.dealer_id);
        if (owner) await sendMail(env, { to: owner.email, subject: `קריאה חדשה מהלקוח – ${c.name}`, html: mailLayout('קריאת שירות מהלקוח',
          `<b>לקוח:</b> ${esc(c.name)}<br><b>תקלה:</b> ${esc(issue.label)}${devName ? '<br><b>מכשיר:</b> ' + esc(devName) : ''}${details ? '<br><b>פרטים:</b> ' + esc(details) : ''}${name ? '<br><b>מדווח:</b> ' + esc(name) : ''}${phone ? ' · ' + esc(phone) : ''}${nPhotos ? `<br><b>מצורפות ${nPhotos} תמונות</b> – לצפייה בפאנל` : ''}${btn(origin + '/#/calls', 'לצפייה ושיוך טכנאי')}`) }).catch(() => {});
      }
    })());
    return new Response(reportShell('הקריאה נשלחה', `<div class="card"><div class="ok"><div class="ck">${CHECK_SVG}</div><h2>הקריאה נשלחה</h2>
      <p class="mut">מספר קריאה ${id} · ${esc(issue.label)}${devName ? ' · ' + esc(devName) : ''}</p><p class="mut">${esc(dealer?.company || 'ספק השירות')} קיבלו הודעה ויטפלו בהקדם.</p>${phoneLine}</div>
      <form method="post" action="/r/${token}/cancel"><input type="hidden" name="call" value="${id}"><input type="hidden" name="ct" value="${ct}">
      <button class="sec">התקלה הסתדרה – ביטול הקריאה</button></form></div>`, head('תודה!', 'הקריאה התקבלה')),
      { headers: { 'content-type': 'text/html; charset=utf-8', 'set-cookie': `mpc_${id}=${ct}; Path=/r/${token}; Max-Age=${30 * DAY}; HttpOnly; Secure; SameSite=Lax` } });
  }
  // GET: the form (+ calls this phone opened that are still open)
  const devices = await all(env, 'SELECT id, model, label, location FROM devices WHERE customer_id=? AND hidden=0 ORDER BY model', c.id);
  const mine = [];
  for (const k of openCallsFromCookies(req)) {
    const call = await first(env, `SELECT id, title, status, created_at, cancel_token FROM service_calls WHERE id=? AND customer_id=? AND status IN ('open','accepted')`, k.id, c.id);
    if (call && safeEqual(call.cancel_token, k.ct)) mine.push({ ...call, ct: k.ct });
  }
  const mineHtml = mine.length ? `<div class="card"><div class="step">קריאות פתוחות ששלחתם</div>${mine.map((m) => `<div class="call"><div><b>${esc(m.title)}</b><br><span class="tag">${m.status === 'accepted' ? 'בטיפול' : 'פתוחה'}</span></div>
    <form method="post" action="/r/${token}/cancel"><input type="hidden" name="call" value="${m.id}"><input type="hidden" name="ct" value="${m.ct}"><button class="sec">הסתדר – ביטול</button></form></div>`).join('')}</div>` : '';
  let n = 0;
  const machines = devices.length > 1 ? `<div class="card"><div class="step"><b>${++n}</b>איזו מכונה?</div><div class="mach">
      ${devices.map((x, i) => `<label class="tile"><input type="radio" name="device_id" value="${x.id}" ${i === 0 ? 'checked' : ''}>${ico('noprint', 26).replace(ISSUE_ICONS.noprint, 'M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v7H6z')}<span><b>${esc(x.label || x.model || 'מכונה')}</b>${x.location ? `<small>${esc(x.location)}</small>` : ''}</span></label>`).join('')}
      <label class="tile"><input type="radio" name="device_id" value="">${ico('other', 26)}<span>לא בטוח/ה</span></label></div></div>`
    : devices.length === 1 ? `<input type="hidden" name="device_id" value="${devices[0].id}">` : '';
  return html(reportShell('דיווח על תקלה', `${mineHtml}<form method="post" action="/r/${token}" enctype="multipart/form-data" id="rf">${machines}
    <div class="card"><div class="step"><b>${++n}</b>מה קרה?</div><div class="grid">
      ${issues.map((x, i) => `<label class="tile"><input type="radio" name="issue" value="${esc(x.id)}" ${i === 0 ? 'checked' : ''}>${ico(x.icon, 30)}<span>${esc(x.label)}</span></label>`).join('')}</div></div>
    <div class="card"><div class="step"><b>${++n}</b>פרטים (לא חובה)</div>
      <textarea name="details" maxlength="600" placeholder="מה בדיוק קרה? איפה נתקע?" aria-label="פרטים"></textarea>
      <div class="two"><div><label class="f" for="nm">שם <span style="color:#dc2626">*</span></label><input class="t" id="nm" name="name" maxlength="60" minlength="2" autocomplete="name" required></div>
      <div><label class="f" for="ph">טלפון לחזרה <span style="color:#dc2626">*</span></label><input class="t" id="ph" name="phone" type="tel" maxlength="20" dir="ltr" autocomplete="tel" required pattern="[0-9+\-\s]{9,20}" title="מספר טלפון, למשל 050-1234567"></div></div></div>
    <div class="card"><div class="step"><b>${++n}</b>תמונה (לא חובה)</div>
      <label class="phpick">${ico('other', 22).replace(ISSUE_ICONS.other, 'M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z')}<span id="phl">צילום / צירוף תמונה של התקלה</span>
        <input type="file" name="photo" id="photo" accept="image/*" multiple></label>
      <div class="thumbs" id="thumbs"></div><div class="phnote">עד ${MAX_PHOTOS} תמונות. למשל: הודעת השגיאה במסך המכונה.</div></div>
    <input class="hp" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">
    <button id="sendb">שליחת קריאה</button></form>${phoneLine}<script src="/r.js"></script>`, head('דיווח על תקלה', `${c.name}`)));
}

// ---------- offline report files ----------
async function decryptReport(env, text) {
  let f;
  try { f = JSON.parse(text); } catch { throw new Error('קובץ לא תקין'); }
  if (f.fmt !== 'mirotech-meter' || !f.th || !f.iv || !f.ct || !f.mac) throw new Error('קובץ לא תקין');
  const agent = await first(env, 'SELECT * FROM agents WHERE token_hash=?', f.th);
  if (!agent) throw new Error('הקובץ שייך לתוכנה שלא קיימת במערכת');
  if (agent.revoked) throw new Error('התוכנה של הקובץ בוטלה');
  const encKey = await crypto.subtle.importKey('raw', await sha256('enc:' + agent.token), 'AES-CBC', false, ['decrypt']);
  const macKey = await crypto.subtle.importKey('raw', await sha256('mac:' + agent.token), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const iv = unb64(f.iv), ct = unb64(f.ct);
  const signed = new Uint8Array(iv.length + ct.length);
  signed.set(iv); signed.set(ct, iv.length);
  if (!(await crypto.subtle.verify('HMAC', macKey, unb64(f.mac), signed))) throw new Error('הקובץ שונה או פגום (חתימה לא תקינה)');
  const plain = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, encKey, ct);
  return { agent, payload: JSON.parse(dec.decode(plain)) };
}

// ---------- CSV ----------
function csv(rows) {
  return '﻿' + rows.map((r) => r.map((v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(',')).join('\r\n');
}

// ---------- usage computations ----------
async function usageBetween(env, scopeSql, scopeP, from, to, customerId) {
  const extra = customerId ? ' AND d.customer_id = ?' : '';
  const p = customerId ? [...scopeP, customerId] : scopeP;
  const devices = await all(env,
    `SELECT d.id, d.serial, d.model, d.manufacturer, d.label, d.is_color, d.customer_id, c.name AS customer
     FROM devices d JOIN customers c ON c.id=d.customer_id WHERE ${scopeSql.replace(/dealer_id/g, 'd.dealer_id')}${extra} AND d.hidden=0`, ...p);
  if (!devices.length) return [];
  const ids = devices.map((d) => d.id);
  const rows = [];
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    const ph = chunk.map(() => '?').join(',');
    rows.push(...await all(env,
      `SELECT r.device_id,
        (SELECT total FROM readings a WHERE a.device_id=r.device_id AND a.ts BETWEEN ? AND ? ORDER BY a.ts ASC LIMIT 1) AS t0,
        (SELECT bw FROM readings a WHERE a.device_id=r.device_id AND a.ts BETWEEN ? AND ? ORDER BY a.ts ASC LIMIT 1) AS b0,
        (SELECT color FROM readings a WHERE a.device_id=r.device_id AND a.ts BETWEEN ? AND ? ORDER BY a.ts ASC LIMIT 1) AS c0,
        (SELECT large FROM readings a WHERE a.device_id=r.device_id AND a.ts BETWEEN ? AND ? ORDER BY a.ts ASC LIMIT 1) AS l0,
        (SELECT total FROM readings a WHERE a.device_id=r.device_id AND a.ts BETWEEN ? AND ? ORDER BY a.ts DESC LIMIT 1) AS t1,
        (SELECT bw FROM readings a WHERE a.device_id=r.device_id AND a.ts BETWEEN ? AND ? ORDER BY a.ts DESC LIMIT 1) AS b1,
        (SELECT color FROM readings a WHERE a.device_id=r.device_id AND a.ts BETWEEN ? AND ? ORDER BY a.ts DESC LIMIT 1) AS c1,
        (SELECT large FROM readings a WHERE a.device_id=r.device_id AND a.ts BETWEEN ? AND ? ORDER BY a.ts DESC LIMIT 1) AS l1
       FROM (SELECT DISTINCT device_id FROM readings WHERE device_id IN (${ph}) AND ts BETWEEN ? AND ?) r`,
      ...Array(8).fill([from, to]).flat(), ...chunk, from, to));
  }
  const m = new Map(rows.map((r) => [r.device_id, r]));
  const d0 = (a, b) => (a === null || b === null || b < a ? null : b - a);
  return devices.map((d) => {
    const r = m.get(d.id) || {};
    return {
      ...d, start_total: r.t0 ?? null, end_total: r.t1 ?? null,
      total: d0(r.t0, r.t1), bw: d0(r.b0, r.b1), color: d0(r.c0, r.c1), large: d0(r.l0, r.l1),
    };
  });
}

function tonerForecast(readings) {
  // readings: [{ts, supplies(json)}] ascending; returns {color: daysLeft}
  const series = {};
  for (const r of readings) {
    let sup;
    try { sup = JSON.parse(r.supplies || '[]'); } catch { continue; }
    for (const s of sup) {
      if (!TONER_TYPES.includes(+s.type) || s.pct === null || s.pct === undefined) continue;
      (series[s.color] ||= []).push([r.ts, s.pct]);
    }
  }
  const out = {};
  for (const [c, pts] of Object.entries(series)) {
    // use the segment since the last refill (pct jump up)
    let start = 0;
    for (let i = 1; i < pts.length; i++) if (pts[i][1] > pts[i - 1][1] + 5) start = i;
    const seg = pts.slice(start);
    if (seg.length < 2) continue;
    const [t0, p0] = seg[0], [t1, p1] = seg[seg.length - 1];
    const days = (t1 - t0) / DAY;
    if (days < 2 || p0 <= p1) continue;
    const rate = (p0 - p1) / days;
    out[c] = Math.max(0, Math.round(p1 / rate));
  }
  return out;
}

// ---------- scope ----------
function scope(user, url) {
  if (user.role === 'super') {
    const d = num(url.searchParams.get('dealer'));
    return d ? { w: 'dealer_id = ?', p: [d], dealer: d } : { w: '1=1', p: [], dealer: null };
  }
  return { w: 'dealer_id = ?', p: [user.dealer_id], dealer: user.dealer_id };
}
async function ownCustomer(env, user, id) {
  const c = await first(env, 'SELECT * FROM customers WHERE id=?', id);
  if (!c || (user.role !== 'super' && c.dealer_id !== user.dealer_id)) return null;
  return c;
}
async function ownDevice(env, user, id) {
  const d = await first(env, 'SELECT * FROM devices WHERE id=?', id);
  if (!d || (user.role !== 'super' && d.dealer_id !== user.dealer_id)) return null;
  return d;
}
const agentOnline = (a) => a.mode === 'cloud' && a.last_seen && now() - a.last_seen < 900;

// ---------- meter reads ----------
async function takeMeterReads(env, dealerId, customerId, deviceIds, userId, note) {
  const t = now();
  const devs = await all(env, 'SELECT * FROM devices WHERE customer_id=? AND hidden=0', customerId);
  const list = deviceIds && deviceIds.length ? devs.filter((d) => deviceIds.includes(d.id)) : devs;
  const out = [];
  for (const d of list) {
    const prev = await first(env, 'SELECT * FROM meter_reads WHERE device_id=? ORDER BY ts DESC, id DESC LIMIT 1', d.id);
    const dd = (a, b) => (a === null || a === undefined || b === null || b === undefined ? null : a - b);
    const r = await run(env,
      `INSERT INTO meter_reads(dealer_id,customer_id,device_id,ts,total,bw,color,large,prev_id,d_total,d_bw,d_color,d_large,user_id,note)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      dealerId, customerId, d.id, t, d.total, d.bw, d.color, d.large, prev?.id,
      prev ? dd(d.total, prev.total) : null, prev ? dd(d.bw, prev.bw) : null,
      prev ? dd(d.color, prev.color) : null, prev ? dd(d.large, prev.large) : null, userId, note);
    out.push(r.meta.last_row_id);
  }
  return out;
}

// ---------- Grow ----------
async function growCheckout(env, user, plan, origin) {
  const s = await getSettings(env);
  const sum = plan === 'yearly' ? s.price_yearly : s.price_monthly;
  const pageCode = plan === 'yearly' ? s.grow_page_yearly : s.grow_page_monthly;
  if (!s.grow_user_id || !pageCode || !sum) throw new Error('הסליקה עדיין לא הוגדרה');
  if (!s.grow_secret) { s.grow_secret = rnd(24); await setSetting(env, 'grow_secret', s.grow_secret); }
  const base = s.grow_env === 'production' ? 'https://secure.meshulam.co.il' : 'https://sandbox.meshulam.co.il';
  const dealer = await first(env, 'SELECT * FROM dealers WHERE id=?', user.dealer_id);
  const fd = new FormData();
  fd.set('pageCode', pageCode);
  fd.set('userId', s.grow_user_id);
  if (s.grow_api_key) fd.set('apiKey', s.grow_api_key);
  fd.set('sum', String(sum));
  fd.set('description', plan === 'yearly' ? 'OmniPrint – מנוי שנתי' : 'OmniPrint – מנוי חודשי');
  fd.set('successUrl', `${origin}/#/billing?paid=1`);
  fd.set('cancelUrl', `${origin}/#/billing`);
  fd.set('notifyUrl', `${origin}/api/grow/notify?k=${s.grow_secret}`);
  fd.set('pageField[fullName]', user.name || dealer.company);
  if (user.phone || dealer.phone) fd.set('pageField[phone]', (user.phone || dealer.phone).replace(/\D/g, ''));
  fd.set('pageField[email]', user.email);
  fd.set('cField1', String(user.dealer_id));
  fd.set('cField2', plan);
  const r = await fetch(`${base}/api/light/server/1.0/createPaymentProcess`, { method: 'POST', body: fd });
  const j = await r.json().catch(() => ({}));
  if (j.status != 1 || !j.data?.url) throw new Error('Grow: ' + (j.err?.message || 'שגיאה ביצירת תשלום'));
  return j.data.url;
}
async function growNotify(env, req, url) {
  const s = await getSettings(env);
  if (!s.grow_secret || url.searchParams.get('k') !== s.grow_secret) return err('forbidden', 403);
  const form = await req.formData();
  const f = {};
  for (const [k, v] of form.entries()) f[k] = v;
  const pick = (name) => {
    for (const [k, v] of Object.entries(f)) if (k === name || k.endsWith(`[${name}]`)) return v;
    return null;
  };
  const dealerId = num(pick('cField1'));
  const plan = pick('cField2') === 'yearly' ? 'yearly' : 'monthly';
  const ok = String(f.status ?? pick('status') ?? '1') === '1';
  if (!dealerId) return J({ ok: false });
  const sum = parseFloat(pick('sum') || '0');
  await run(env, 'INSERT INTO payments(dealer_id,plan,amount,status,ref,raw,created_at) VALUES(?,?,?,?,?,?,?)',
    dealerId, plan, sum, ok ? 'paid' : 'failed', pick('transactionId'), JSON.stringify(f).slice(0, 4000), now());
  if (ok) {
    const d = await first(env, 'SELECT * FROM dealers WHERE id=?', dealerId);
    const base = Math.max(now(), d?.paid_until || 0);
    await run(env, 'UPDATE dealers SET plan=?, paid_until=? WHERE id=?', plan, base + (plan === 'yearly' ? 366 : 31) * DAY, dealerId);
    // approve transaction (required by Grow for regular payments)
    try {
      const fd = new FormData();
      fd.set('userId', s.grow_user_id);
      fd.set('pageCode', plan === 'yearly' ? s.grow_page_yearly : s.grow_page_monthly);
      for (const k of ['transactionId', 'transactionToken', 'transactionTypeId', 'paymentType', 'sum', 'firstPaymentSum',
        'periodicalPaymentSum', 'paymentsNum', 'allPaymentsNum', 'paymentDate', 'asmachta', 'description', 'fullName',
        'payerPhone', 'payerEmail', 'cardSuffix', 'cardType', 'cardTypeCode', 'cardBrand', 'cardBrandCode', 'cardExp', 'processId', 'processToken']) {
        const v = pick(k);
        if (v !== null) fd.set(k, v);
      }
      const base2 = s.grow_env === 'production' ? 'https://secure.meshulam.co.il' : 'https://sandbox.meshulam.co.il';
      await fetch(`${base2}/api/light/server/1.0/approveTransaction`, { method: 'POST', body: fd });
    } catch {}
  }
  return J({ ok: true });
}

// ---------- installer landing ----------
function landingPage(agent, customer, dealer, origin) {
  const offline = agent.mode === 'offline';
  return html(`<!doctype html><html dir="rtl" lang="he"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>התקנת תוכנת קריאת מונים</title><style>
body{margin:0;font-family:Heebo,Segoe UI,Arial,sans-serif;background:#F4F6FA;color:#0F1B2D}
.brand{display:flex;align-items:center;justify-content:center;gap:10px;margin-bottom:22px}
@font-face{font-family:OmniWM;src:url(/wm-700.ttf) format('truetype');font-weight:700}
.wm{font-family:OmniWM,Poppins,Arial,sans-serif;font-weight:700;font-size:26px;letter-spacing:-.02em;line-height:1}.wm i{font-style:normal;color:#1D6FE0}.wm b{color:#F7801A}.wm small{display:block;font-family:Heebo,Arial,sans-serif;font-weight:400;font-size:11px;color:#8a94a3;letter-spacing:0;margin-top:3px}
.card{max-width:560px;margin:40px auto;background:#fff;border-radius:16px;padding:32px;box-shadow:0 4px 24px rgba(0,0,0,.06)}
h1{font-size:22px;margin:0 0 6px}.sub{color:#6b7684;margin-bottom:24px}
a.btn{display:block;text-align:center;background:#13294B;color:#fff;text-decoration:none;padding:16px;border-radius:10px;font-size:18px;font-weight:600}
ol{line-height:2;padding-right:20px}.note{background:#FFF8E6;border-radius:10px;padding:12px 16px;font-size:14px;color:#334}
</style><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Heebo:wght@400;700;800&display=swap"></head><body><div class="card">
<div class="brand" dir="ltr"><svg width="42" height="42" viewBox="0 0 256 256" aria-hidden="true"><rect width="256" height="256" rx="60" fill="#13294B"/><g transform="translate(22 22) scale(.83)"><defs><linearGradient id="bodyGrad" x1="36" y1="80" x2="220" y2="216" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#3898FF"/><stop offset="48%" stop-color="#3898FF"/><stop offset="52%" stop-color="#F9841A"/><stop offset="100%" stop-color="#F9841A"/></linearGradient><linearGradient id="trayGrad" x1="64" y1="156" x2="192" y2="220" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#3898FF"/><stop offset="48%" stop-color="#3898FF"/><stop offset="52%" stop-color="#F9841A"/><stop offset="100%" stop-color="#F9841A"/></linearGradient></defs><path d="M74 36 H158 L182 60 V86 H74 Z" fill="#FFFFFF"/><path d="M158 36 V60 H182 Z" fill="#C4D4E6"/><path d="M56 86 H200 C211.046 86 220 94.9543 220 106 V158 C220 169.046 211.046 178 200 178 H186 V164 H200 C203.314 164 206 161.314 206 158 V106 C206 102.686 203.314 100 200 100 H56 C52.6863 100 50 102.686 50 106 V158 C50 161.314 52.6863 164 56 164 H70 V178 H56 C44.9543 178 36 169.046 36 158 V106 C36 94.9543 44.9543 86 56 86 Z" fill="url(#bodyGrad)"/><path d="M52 72 H74 V86 H44 V80 C44 75.5817 47.5817 72 52 72 Z" fill="#3898FF"/><path d="M182 72 H204 C208.418 72 212 75.5817 212 80 V86 H182 V72 Z" fill="#F9841A"/><rect x="36" y="114" width="68" height="9" rx="2" fill="#FFFFFF"/><circle cx="192" cy="118.5" r="7.5" fill="#F9841A"/><rect x="64" y="144" width="128" height="8" rx="4" fill="url(#bodyGrad)"/><path d="M76 152 H180 L190 214 H66 L76 152 Z" fill="#FFFFFF"/><path d="M76 152 H180 L190 214 H66 L76 152 Z" stroke="url(#trayGrad)" stroke-width="10" stroke-linejoin="round"/><rect x="92" y="172" width="52" height="7" rx="3.5" fill="#132644"/><rect x="90" y="190" width="76" height="7" rx="3.5" fill="#132644"/></g></svg><span class="wm"><i>Omni</i><b>Print</b><small>by Mirotech Solutions</small></span></div>
<h1>תוכנת קריאת מונים${offline ? ' (גרסה לא מקוונת)' : ''}</h1>
<div class="sub">עבור: <b>${esc(customer.name)}</b> · מאת: ${esc(dealer.company)}</div>
<a class="btn" href="${origin}/dl/${agent.token}">הורדת התוכנה</a>
<ol><li>לוחצים על "הורדת התוכנה"</li><li>פותחים את הקובץ שירד ולוחצים "אישור" עד הסוף</li>
<li>אייקון קטן יופיע ליד השעון – ${offline ? 'משם מפיקים קובץ דוח ושולחים למשכיר' : 'נקודה ירוקה = מחובר'}</li></ol>
<div class="note">התוכנה קוראת רק נתוני מונים, טונר ותקלות מהמדפסות ברשת. היא לא ניגשת למסמכים, לקבצים או לנתונים אישיים.${offline ? ' בגרסה זו אין לתוכנה שום תקשורת לאינטרנט.' : ''}</div>
<p style="font-size:13px;color:#8a94a3;margin-top:20px">אם הקובץ שירד שונה שמו, יש להזין בהתקנה את הקוד: <b dir="ltr">${agent.token}</b></p>
</div></body></html>`);
}

// ---------- static ----------
const STATIC = /*__STATIC__*/ {};

// ---------- security headers ----------
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob:; connect-src 'self'; " +
  "font-src 'self' https://fonts.gstatic.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
function withSecurityHeaders(res) {
  const r = new Response(res.body, res);
  const h = r.headers;
  h.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('X-Frame-Options', 'DENY');
  h.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  h.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  h.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  const ct = h.get('content-type') || '';
  if (ct.includes('text/html')) h.set('Content-Security-Policy', CSP);
  return r;
}

// ---------- router ----------
export default {
  async fetch(req, env, ctx) {
    let res;
    try {
      res = await handle(req, env, ctx);
    } catch (e) {
      res = err('שגיאת שרת', 500);
      console.error(e);
    }
    return withSecurityHeaders(res);
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(cron(env));
  },
};

async function cron(env) {
  const t = now();
  await run(env, 'DELETE FROM sessions WHERE expires < ?', t);
  await run(env, 'DELETE FROM login_attempts WHERE first_ts < ? AND (locked_until IS NULL OR locked_until < ?)', t - DAY, t);
  await run(env, 'DELETE FROM audit_log WHERE ts < ?', t - 365 * DAY);
  await run(env, 'DELETE FROM notifications WHERE created_at < ?', t - 30 * DAY);
  // call photos: 30 days after the call is closed/cancelled, 90 days at most
  await run(env, `DELETE FROM call_photos WHERE created_at < ? OR call_id IN (SELECT id FROM service_calls WHERE status IN ('done','cancelled') AND COALESCE(closed_at, created_at) < ?)`, t - PHOTO_MAX_DAYS * DAY, t - PHOTO_KEEP_DAYS * DAY);
  // agents silent for 2h+
  const silent = await all(env,
    `SELECT a.*, c.name AS customer FROM agents a JOIN customers c ON c.id=a.customer_id
     WHERE a.mode='cloud' AND a.revoked=0 AND a.last_seen IS NOT NULL AND a.last_seen < ?
     AND NOT EXISTS (SELECT 1 FROM alerts x WHERE x.agent_id=a.id AND x.code='agent_offline' AND x.resolved_at IS NULL)`, t - 7200);
  const byDealer = new Map();
  for (const a of silent) {
    await run(env, `INSERT INTO alerts(dealer_id,customer_id,agent_id,code,severity,message,started_at) VALUES(?,?,?,?,?,?,?)`,
      a.dealer_id, a.customer_id, a.id, 'agent_offline', 'warning', `התוכנה אצל ${a.customer} לא מחוברת (${a.hostname || a.label || 'מחשב'})`, t);
    byDealer.set(a.dealer_id, a);
  }
  for (const [id, a] of byDealer) if (wantsAlert(await first(env, 'SELECT notify_kinds FROM dealers WHERE id=?', id).catch(() => null), 'agent_offline')) await pushDealer(env, id, { title: a.customer, body: `התוכנה לא מחוברת (${a.hostname || a.label || 'מחשב'})`, url: '/#/alerts' }).catch(() => {});
  // automatic monthly meter reads
  const d = new Date();
  const today = d.getUTCDate();
  const ym = `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}`;
  const dealers = await all(env, `SELECT * FROM dealers WHERE auto_read_day=? AND (last_auto_read IS NULL OR last_auto_read<>?)`, today, ym);
  for (const dl of dealers) {
    const custs = await all(env, 'SELECT id FROM customers WHERE dealer_id=?', dl.id);
    for (const c of custs) await takeMeterReads(env, dl.id, c.id, null, null, 'קריאה חודשית אוטומטית');
    await run(env, 'UPDATE dealers SET last_auto_read=? WHERE id=?', ym, dl.id);
  }
}

async function body(req) {
  try { return await req.json(); } catch { return {}; }
}

async function handle(req, env, ctx) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const M = req.method;
  const origin = url.origin;
  let m;

  // static
  if (M === 'GET' && STATIC[path === '/' ? '/index.html' : path]) {
    const f = STATIC[path === '/' ? '/index.html' : path];
    const bodyData = f.b64 ? unb64(f.body) : f.body;
    return new Response(bodyData, { headers: { 'content-type': f.type, 'cache-control': path === '/sw.js' || path === '/' ? 'no-cache' : 'public, max-age=300' } });
  }

  // one-time setup
  if (path === '/setup') return setupPage(req, env, url);

  // email verification link
  if (M === 'GET' && path === '/verify') {
    const tkn = url.searchParams.get('t') || '';
    const u = tkn && (await first(env, 'SELECT * FROM users WHERE verify_token=?', tkn));
    if (!u) return Response.redirect(`${origin}/#/login?verified=0`, 302);
    await run(env, 'UPDATE users SET email_verified=1, verify_token=NULL WHERE id=?', u.id);
    if (u.dealer_id) await run(env, `UPDATE dealers SET trial_ends=? WHERE id=? AND plan='trial' AND trial_ends IS NULL`, now() + 14 * DAY, u.dealer_id);
    return Response.redirect(`${origin}/#/login?verified=1`, 302);
  }

  // installer landing + download
  if (M === 'GET' && (m = path.match(/^\/(i|dl)\/([CO][a-z0-9]{24})$/))) {
    const agent = await first(env, 'SELECT * FROM agents WHERE token=? AND revoked=0', m[2]);
    if (!agent) return html('<h2 dir="rtl" style="font-family:Arial">הקישור לא תקין או בוטל</h2>', 404);
    const customer = await first(env, 'SELECT * FROM customers WHERE id=?', agent.customer_id);
    const dealer = await first(env, 'SELECT * FROM dealers WHERE id=?', agent.dealer_id);
    if (m[1] === 'i') return landingPage(agent, customer, dealer, origin);
    const fname = `OmniPrint_Setup_${agent.token}.exe`;
    const r = await installerResponse(env, fname);
    if (r) return r;
    return html('<h2 dir="rtl" style="font-family:Arial">קובץ ההתקנה עדיין לא זמין. נסו שוב מאוחר יותר.</h2>', 503);
  }

  if (M === 'GET' && (m = path.match(/^\/logo\/(\d+)$/))) {
    const u = await getUser(req, env);
    if (!u || (u.role !== 'super' && u.dealer_id !== +m[1])) return new Response('not found', { status: 404 });
    const d = await first(env, 'SELECT logo, logo_type FROM dealers WHERE id=?', +m[1]);
    if (!d || !d.logo || !['image/png', 'image/jpeg', 'image/webp'].includes(d.logo_type)) return new Response('not found', { status: 404 });
    return new Response(unb64(d.logo), { headers: { 'content-type': d.logo_type, 'cache-control': 'private, max-age=86400', 'content-security-policy': "default-src 'none'" } });
  }
  if (path === '/api/grow/notify' && M === 'POST') return growNotify(env, req, url);
  if ((m = path.match(/^\/r\/([a-z0-9]{20})(?:\/(cancel|logo))?$/)) && (M === 'GET' || M === 'POST')) return reportPage(req, env, ctx, m[1], origin, m[2]);
  if (path === '/api/agent/ping') return J({ ok: true, service: 'miroprint', time: now() });
  if (path.startsWith('/api/agent/')) return agentApi(req, env, ctx, path, url);
  if (!path.startsWith('/api/')) return STATIC['/index.html'] ? new Response(STATIC['/index.html'].body, { headers: { 'content-type': 'text/html; charset=utf-8' } }) : err('not found', 404);

  // ----- public auth -----
  if (M === 'POST' && path === '/api/auth/register') {
    const b = await body(req);
    const email = String(b.email || '').trim().toLowerCase();
    if (!validEmail(email)) return err('כתובת מייל לא תקינה');
    if (String(b.password || '').length < 8) return err('הסיסמה חייבת להכיל לפחות 8 תווים');
    if (!String(b.company || '').trim()) return err('יש להזין שם עסק');
    if (await first(env, 'SELECT id FROM users WHERE email=?', email)) return err('המייל כבר רשום במערכת');
    const s = await getSettings(env);
    if (!s.smtp_host) return err('שליחת מיילים עדיין לא הוגדרה במערכת – פנה למנהל', 503);
    const t = now();
    const d = await run(env, 'INSERT INTO dealers(company,phone,plan,created_at) VALUES(?,?,?,?)', b.company.trim(), b.phone, 'trial', t);
    const { hash, salt } = await hashPass(b.password);
    const vt = rnd(32);
    await run(env, `INSERT INTO users(email,name,phone,pass_hash,pass_salt,role,dealer_id,verify_token,created_at) VALUES(?,?,?,?,?,'dealer',?,?,?)`,
      email, b.name, b.phone, hash, salt, d.meta.last_row_id, vt, t);
    try {
      await sendMail(env, { to: email, subject: 'אימות כתובת המייל – OmniPrint',
        html: mailLayout('אימות מייל', `שלום ${esc(b.name || '')},<br>תודה שנרשמת למערכת קריאת המונים.<br>לחץ על הכפתור כדי לאמת את המייל ולהתחיל 14 יום ניסיון חינם.${btn(`${origin}/verify?t=${vt}`, 'אימות המייל')}`) });
    } catch (e) {
      return J({ ok: true, warn: 'נרשמת, אך שליחת מייל האימות נכשלה: ' + e.message });
    }
    return J({ ok: true });
  }
  if (M === 'POST' && path === '/api/auth/resend') {
    const b = await body(req);
    const u = await first(env, 'SELECT * FROM users WHERE email=?', String(b.email || '').trim().toLowerCase());
    if (u && !u.email_verified) {
      const vt = u.verify_token || rnd(32);
      await run(env, 'UPDATE users SET verify_token=? WHERE id=?', vt, u.id);
      await sendMail(env, { to: u.email, subject: 'אימות כתובת המייל – OmniPrint',
        html: mailLayout('אימות מייל', `לחץ לאימות המייל:${btn(`${origin}/verify?t=${vt}`, 'אימות המייל')}`) }).catch(() => {});
    }
    return J({ ok: true });
  }
  if (M === 'POST' && path === '/api/auth/login') {
    const b = await body(req);
    const email = String(b.email || '').trim().toLowerCase();
    const ip = ipOf(req);
    const locked = await lockState(env, ['e:' + email, 'i:' + ip]);
    if (locked) return err(`יותר מדי ניסיונות כניסה כושלים. נסה שוב בעוד ${locked} דקות.`, 429);
    const u = await first(env, 'SELECT * FROM users WHERE email=? AND active=1', email);
    const { hash } = await hashPass(String(b.password || ''), u?.pass_salt || 'nouser-salt');
    if (!u || !u.pass_hash || !safeEqual(hash, u.pass_hash)) {
      const justLocked = await registerFail(env, 'e:' + email, LOCK_FAILS_EMAIL);
      await registerFail(env, 'i:' + ip, LOCK_FAILS_IP);
      await audit(env, req, u || null, 'login_failed', email);
      if (justLocked && u) {
        await audit(env, req, u, 'login_locked', email);
        await sendMail(env, { to: u.email, subject: 'התרעת אבטחה – ניסיונות כניסה כושלים', html: mailLayout('התרעת אבטחה',
          `זוהו ${LOCK_FAILS_EMAIL} ניסיונות כניסה כושלים לחשבון שלך (כתובת IP: ${esc(ip)}). החשבון ננעל ל-15 דקות.<br>אם זה לא היית אתה – מומלץ להחליף סיסמה ולהפעיל אימות דו-שלבי.${btn(`${origin}/#/forgot`, 'החלפת סיסמה')}`) }).catch(() => {});
      }
      return err('מייל או סיסמה שגויים', 401);
    }
    if (!u.email_verified) return J({ error: 'יש לאמת את כתובת המייל לפני הכניסה', unverified: true }, 403);
    await clearFails(env, 'e:' + email);
    if (u.totp_enabled) {
      return J({ ok: true, need_2fa: true }, 200, { 'set-cookie': await newSession(env, u.id, ip, true) });
    }
    await audit(env, req, u, 'login');
    return J({ ok: true }, 200, { 'set-cookie': await newSession(env, u.id, ip) });
  }
  if (M === 'POST' && path === '/api/auth/2fa') {
    const sid = cookie(req, 'sid');
    const sess = sid && (await first(env, 'SELECT * FROM sessions WHERE token=? AND pending=1 AND expires>?', sid, now()));
    if (!sess) return err('פג תוקף הכניסה – התחבר מחדש', 401);
    const u = await first(env, 'SELECT * FROM users WHERE id=? AND active=1', sess.user_id);
    const locked = await lockState(env, ['e:' + u.email]);
    if (locked) return err(`יותר מדי ניסיונות. נסה שוב בעוד ${locked} דקות.`, 429);
    const b = await body(req);
    const ctr = await totpCheck(u.totp_secret, b.code, u.totp_last);
    let ok = !!ctr;
    if (ctr) await run(env, 'UPDATE users SET totp_last=? WHERE id=?', ctr, u.id);
    else if (await useRecoveryCode(env, u, b.code)) { ok = true; await audit(env, req, u, 'recovery_code_used'); }
    if (!ok) {
      await registerFail(env, 'e:' + u.email, LOCK_FAILS_EMAIL);
      await audit(env, req, u, '2fa_failed');
      return err('הקוד שגוי', 401);
    }
    await run(env, 'DELETE FROM sessions WHERE token=?', sid);
    await clearFails(env, 'e:' + u.email);
    await audit(env, req, u, 'login', null, '2FA');
    return J({ ok: true }, 200, { 'set-cookie': await newSession(env, u.id, ipOf(req)) });
  }
  if (M === 'POST' && path === '/api/auth/logout') {
    const sid = cookie(req, 'sid');
    if (sid) await run(env, 'DELETE FROM sessions WHERE token=?', sid);
    return J({ ok: true }, 200, { 'set-cookie': 'sid=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax' });
  }
  if (M === 'POST' && (path === '/api/auth/forgot' || path === '/api/auth/register' || path === '/api/auth/resend')) {
    const ip = ipOf(req);
    if (await lockState(env, ['m:' + ip])) return err('יותר מדי בקשות. נסה שוב מאוחר יותר.', 429);
    await registerFail(env, 'm:' + ip, 10);
  }
  if (M === 'POST' && path === '/api/auth/forgot') {
    const b = await body(req);
    const u = await first(env, 'SELECT * FROM users WHERE email=? AND active=1', String(b.email || '').trim().toLowerCase());
    if (u) {
      const rt = rnd(32);
      await run(env, 'UPDATE users SET reset_token=?, reset_expires=? WHERE id=?', rt, now() + 3600, u.id);
      await sendMail(env, { to: u.email, subject: 'איפוס סיסמה – OmniPrint',
        html: mailLayout('איפוס סיסמה', `התקבלה בקשה לאיפוס הסיסמה שלך. הקישור בתוקף לשעה.${btn(`${origin}/#/reset?t=${rt}`, 'בחירת סיסמה חדשה')}אם לא ביקשת – התעלם מהמייל.`) }).catch(() => {});
    }
    return J({ ok: true });
  }
  if (M === 'POST' && path === '/api/auth/reset') {
    const b = await body(req);
    if (String(b.password || '').length < 8) return err('הסיסמה חייבת להכיל לפחות 8 תווים');
    const u = await first(env, 'SELECT * FROM users WHERE reset_token=? AND reset_expires>?', String(b.token || ''), now());
    if (!u) return err('הקישור פג תוקף או לא תקין');
    const { hash, salt } = await hashPass(b.password);
    await run(env, 'UPDATE users SET pass_hash=?, pass_salt=?, reset_token=NULL, reset_expires=NULL, email_verified=1 WHERE id=?', hash, salt, u.id);
    await run(env, 'DELETE FROM sessions WHERE user_id=?', u.id);
    await clearFails(env, 'e:' + u.email);
    await audit(env, req, u, 'password_reset');
    return J({ ok: true });
  }

  // ----- authenticated -----
  const user = await getUser(req, env);
  if (!user) return err('לא מחובר', 401);
  const isSuper = user.role === 'super';
  const isTech = user.role === 'tech';
  const dealer = user.dealer_id ? await first(env, 'SELECT * FROM dealers WHERE id=?', user.dealer_id) : null;
  const lic = isSuper ? { ok: true, plan: 'admin' } : licenseState(dealer);

  if (M === 'GET' && path === '/api/me') {
    return J({ user: { id: user.id, email: user.email, name: user.name, phone: user.phone, role: user.role, totp: !!user.totp_enabled }, dealer: pubDealer(dealer), license: lic, prefs: userPrefs(user) });
  }
  if (M === 'PUT' && path === '/api/me/prefs') {
    await migrate(env);
    const b = await body(req);
    const prefs = userPrefs(user);
    for (const [k, allowed] of Object.entries(PREF_KEYS)) if (b[k] !== undefined && allowed.includes(b[k])) prefs[k] = b[k];
    await run(env, 'UPDATE users SET prefs=? WHERE id=?', JSON.stringify(prefs), user.id);
    return J({ ok: true, prefs });
  }
  if (M === 'POST' && path === '/api/me/password') {
    const b = await body(req);
    const { hash } = await hashPass(String(b.old || ''), user.pass_salt);
    if (hash !== user.pass_hash) return err('הסיסמה הנוכחית שגויה');
    if (String(b.password || '').length < 8) return err('הסיסמה חייבת להכיל לפחות 8 תווים');
    const h = await hashPass(b.password);
    await run(env, 'UPDATE users SET pass_hash=?, pass_salt=? WHERE id=?', h.hash, h.salt, user.id);
    await run(env, 'DELETE FROM sessions WHERE user_id=? AND token<>?', user.id, cookie(req, 'sid'));
    await audit(env, req, user, 'password_changed');
    return J({ ok: true });
  }
  if (M === 'POST' && path === '/api/me/2fa/setup') {
    if (user.totp_enabled) return err('האימות הדו-שלבי כבר פעיל');
    const secret = b32enc(crypto.getRandomValues(new Uint8Array(20)));
    await run(env, 'UPDATE users SET totp_secret=? WHERE id=?', secret, user.id);
    const label = encodeURIComponent('OmniPrint:' + user.email);
    return J({ secret, uri: `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent('OmniPrint')}&digits=6&period=30` });
  }
  if (M === 'POST' && path === '/api/me/2fa/enable') {
    if (user.totp_enabled) return err('האימות הדו-שלבי כבר פעיל');
    const b = await body(req);
    const ctr = await totpCheck(user.totp_secret, b.code, 0);
    if (!ctr) return err('הקוד שגוי – ודא שהשעה בטלפון מדויקת ונסה שוב');
    const { codes, hashes } = await makeRecoveryCodes();
    await run(env, 'UPDATE users SET totp_enabled=1, totp_last=?, recovery=? WHERE id=?', ctr, JSON.stringify(hashes), user.id);
    await audit(env, req, user, '2fa_enabled');
    return J({ ok: true, recovery: codes });
  }
  if (M === 'POST' && path === '/api/me/2fa/disable') {
    if (!user.totp_enabled) return J({ ok: true });
    const b = await body(req);
    const { hash } = await hashPass(String(b.password || ''), user.pass_salt);
    if (!safeEqual(hash, user.pass_hash)) return err('הסיסמה שגויה');
    const ok = (await totpCheck(user.totp_secret, b.code, user.totp_last)) || (await useRecoveryCode(env, user, b.code));
    if (!ok) return err('קוד האימות שגוי');
    await run(env, 'UPDATE users SET totp_enabled=0, totp_secret=NULL, recovery=NULL WHERE id=?', user.id);
    await audit(env, req, user, '2fa_disabled');
    return J({ ok: true });
  }
  if (M === 'POST' && path === '/api/me/2fa/recovery') {
    if (!user.totp_enabled) return err('האימות הדו-שלבי לא פעיל');
    const b = await body(req);
    if (!(await totpCheck(user.totp_secret, b.code, user.totp_last))) return err('קוד האימות שגוי');
    const { codes, hashes } = await makeRecoveryCodes();
    await run(env, 'UPDATE users SET recovery=? WHERE id=?', JSON.stringify(hashes), user.id);
    await audit(env, req, user, 'recovery_regenerated');
    return J({ ok: true, recovery: codes });
  }
  if (M === 'GET' && path === '/api/audit') {
    if (isTech) return err('אין הרשאה', 403);
    const did = isSuper ? num(url.searchParams.get('dealer')) : user.dealer_id;
    const rows = await all(env,
      `SELECT l.*, u.name AS user_name, u.email AS user_email, d.company FROM audit_log l LEFT JOIN users u ON u.id=l.user_id LEFT JOIN dealers d ON d.id=l.dealer_id
       WHERE ${did ? 'l.dealer_id = ?' : '1=1'} ORDER BY l.id DESC LIMIT 500`, ...(did ? [did] : []));
    return J({ log: rows });
  }
  if (M === 'GET' && path === '/api/push/key') return J({ key: (await vapidKeys(env)).pub });
  if (M === 'POST' && path === '/api/push/subscribe') {
    const b = await body(req);
    if (!b.endpoint || !/^https:\/\//.test(b.endpoint)) return err('invalid');
    await run(env, 'INSERT INTO push_subs(user_id,endpoint,created_at) VALUES(?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id', user.id, b.endpoint, now());
    return J({ ok: true });
  }
  if (M === 'POST' && path === '/api/push/test') {
    const subs = await all(env, 'SELECT endpoint FROM push_subs WHERE user_id=?', user.id);
    const res = await Promise.all(subs.map((s) => sendPush(env, s.endpoint).catch((e) => e.message)));
    return J({ ok: true, sent: res });
  }
  if (M === 'GET' && path === '/api/notifications/latest') {
    const n = await first(env, 'SELECT * FROM notifications WHERE user_id=? AND seen=0 AND created_at>? ORDER BY id DESC LIMIT 1', user.id, now() - 3600);
    if (n) await run(env, 'UPDATE notifications SET seen=1 WHERE user_id=? AND id<=?', user.id, n.id);
    return J({ note: n });
  }
  if (M === 'GET' && path === '/api/alerts/latest') {
    const sc = scope(user, url);
    const a = await first(env,
      `SELECT a.*, c.name AS customer, d.model, d.label FROM alerts a JOIN customers c ON c.id=a.customer_id LEFT JOIN devices d ON d.id=a.device_id
       WHERE ${sc.w.replace('dealer_id', 'a.dealer_id')} AND a.resolved_at IS NULL ORDER BY a.started_at DESC LIMIT 1`, ...sc.p);
    return J({ alert: a });
  }

  // dealer logo (shown in the panel only)
  if (path === '/api/dealer/logo') {
    if (user.role !== 'dealer') return err('רק בעל החשבון יכול לשנות לוגו', 403);
    if (M === 'PUT') {
      const b = await body(req);
      let bytes;
      try { bytes = unb64(String(b.data || '').replace(/^data:[^,]+,/, '')); } catch { return err('קובץ לא תקין'); }
      if (bytes.length > 300 * 1024) return err('הלוגו גדול מדי (עד 300KB)');
      const type = sniffImage(bytes);
      if (!type) return err('יש להעלות תמונה מסוג PNG, JPG או WEBP');
      await run(env, 'UPDATE dealers SET logo=?, logo_type=?, logo_ver=? WHERE id=?', b64(bytes), type, now(), user.dealer_id);
      await audit(env, req, user, 'logo_changed');
      return J({ ok: true });
    }
    if (M === 'DELETE') {
      await run(env, 'UPDATE dealers SET logo=NULL, logo_type=NULL, logo_ver=? WHERE id=?', now(), user.dealer_id);
      await audit(env, req, user, 'logo_removed');
      return J({ ok: true });
    }
  }

  if (path === '/api/dealer/report-issues') {
    if (!dealer) return err('אין חשבון משכיר', 400);
    if (M === 'GET') return J({ issues: issuesFor(dealer), icons: Object.keys(ISSUE_ICONS), paths: ISSUE_ICONS, defaults: DEFAULT_ISSUES });
    if (M === 'PUT') {
      if (user.role !== 'dealer') return err('אין הרשאה', 403);
      const b = await body(req);
      let list;
      try { list = b.reset ? null : cleanIssues(b.issues); } catch (e) { return err(e.message); }
      await run(env, 'UPDATE dealers SET report_issues=? WHERE id=?', list ? JSON.stringify(list) : null, dealer.id);
      await audit(env, req, user, 'report_issues_changed');
      return J({ ok: true, issues: list || DEFAULT_ISSUES });
    }
  }

  // billing (allowed even when expired)
  if (M === 'GET' && path === '/api/billing') {
    const s = await getSettings(env);
    const pays = dealer ? await all(env, 'SELECT id,plan,amount,status,created_at FROM payments WHERE dealer_id=? ORDER BY id DESC LIMIT 24', dealer.id) : [];
    return J({ license: lic, dealer: pubDealer(dealer), prices: { monthly: s.price_monthly, yearly: s.price_yearly }, enabled: !!(s.grow_user_id && (s.grow_page_monthly || s.grow_page_yearly)), payments: pays });
  }
  if (M === 'POST' && path === '/api/billing/checkout') {
    if (user.role !== 'dealer') return err('רק בעל החשבון יכול לבצע תשלום', 403);
    const b = await body(req);
    try { return J({ url: await growCheckout(env, user, b.plan === 'yearly' ? 'yearly' : 'monthly', origin) }); } catch (e) { return err(e.message); }
  }
  if (path === '/api/dealer/settings') {
    if (!dealer) return err('אין חשבון משכיר', 400);
    if (M === 'GET') return J({ dealer: pubDealer(dealer) });
    if (M === 'PUT') {
      if (user.role !== 'dealer') return err('אין הרשאה', 403);
      await migrate(env);
      const b = await body(req);
      await audit(env, req, user, 'dealer_settings_changed');
      await run(env, 'UPDATE dealers SET company=COALESCE(?,company), phone=?, alert_email=?, qr_email=?, toner_threshold=?, auto_read_day=? WHERE id=?',
        b.company, b.phone, b.alert_email ? 1 : 0, b.qr_email ? 1 : 0, Math.max(1, Math.min(50, num(b.toner_threshold) ?? 15)), Math.max(0, Math.min(28, num(b.auto_read_day) ?? 0)), dealer.id);
      const kinds = Object.keys(NOTIFY_KINDS).filter((k) => b['nk_' + k]);
      await run(env, 'UPDATE dealers SET notify_kinds=? WHERE id=?', JSON.stringify(kinds), dealer.id);
      if (b.name !== undefined) await run(env, 'UPDATE users SET name=? WHERE id=?', b.name, user.id);
      return J({ ok: true });
    }
  }

  if (path.startsWith('/api/admin/')) {
    if (!isSuper) return err('אין הרשאה', 403);
    if (!user.totp_enabled && !env.ALLOW_ADMIN_WITHOUT_2FA) return J({ error: 'יש להפעיל אימות דו-שלבי כדי לגשת לניהול המערכת (הגדרות ← אימות דו-שלבי)', need_2fa_setup: true }, 403);
    return adminApi(req, env, path, url, user, origin, ctxAudit(req));
  }

  if (!lic.ok) return J({ error: 'תקופת הניסיון / המנוי הסתיימו', license: lic }, 402);
  const sc = scope(user, url);

  // dashboard
  if (M === 'GET' && path === '/api/dashboard') {
    const days = Math.max(1, Math.min(365, num(url.searchParams.get('days')) || 30));
    const t = now();
    const w = sc.w;
    const [cust, devs, agents, openAlerts] = await Promise.all([
      first(env, `SELECT COUNT(*) n FROM customers WHERE ${w}`, ...sc.p),
      first(env, `SELECT COUNT(*) n, SUM(CASE WHEN last_seen > ? THEN 1 ELSE 0 END) seen FROM devices WHERE ${w} AND hidden=0`, t - 3 * 3600, ...sc.p),
      all(env, `SELECT mode, last_seen FROM agents WHERE ${w} AND revoked=0`, ...sc.p),
      all(env, `SELECT a.*, c.name AS customer, d.model, d.label, d.ip FROM alerts a JOIN customers c ON c.id=a.customer_id LEFT JOIN devices d ON d.id=a.device_id
                WHERE ${w.replace('dealer_id', 'a.dealer_id')} AND a.resolved_at IS NULL ORDER BY CASE a.severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, a.started_at DESC LIMIT 50`, ...sc.p),
    ]);
    const usage = await usageBetween(env, w, sc.p, t - days * DAY, t, null);
    const byCust = {};
    for (const u of usage) {
      const k = u.customer_id;
      byCust[k] ||= { customer_id: k, name: u.customer, total: 0, bw: 0, color: 0 };
      byCust[k].total += u.total || 0;
      byCust[k].bw += u.bw || 0;
      byCust[k].color += u.color || 0;
    }
    const top = Object.values(byCust).sort((a, b) => b.total - a.total).slice(0, 10);
    // daily totals for chart
    const daily = await all(env,
      `SELECT r.device_id, ? - CAST((? - r.ts) / 86400 AS INTEGER) AS day, MAX(r.total) AS mx FROM readings r JOIN devices d ON d.id=r.device_id
       WHERE ${w.replace('dealer_id', 'd.dealer_id')} AND r.ts > ? GROUP BY r.device_id, day ORDER BY r.device_id, day`,
      days - 1, t, ...sc.p, t - days * DAY - DAY);
    const perDay = Array(days).fill(0);
    let prevDev = null, prevMx = null;
    for (const r of daily) {
      if (r.device_id !== prevDev) { prevDev = r.device_id; prevMx = r.mx; continue; }
      if (r.day >= 0 && r.day < days && r.mx >= prevMx) perDay[r.day] += r.mx - prevMx;
      prevMx = r.mx;
    }
    return J({
      customers: cust.n, devices: devs.n || 0, devices_seen: devs.seen || 0,
      agents: agents.length, agents_online: agents.filter(agentOnline).length, agents_offline_mode: agents.filter((a) => a.mode === 'offline').length,
      alerts: openAlerts, top, per_day: perDay, days, license: lic,
    });
  }

  // customers
  if (path === '/api/customers' && M === 'GET') {
    const rows = await all(env,
      `SELECT c.*, (SELECT COUNT(*) FROM devices d WHERE d.customer_id=c.id AND d.hidden=0) AS devices,
        (SELECT COUNT(*) FROM alerts a WHERE a.customer_id=c.id AND a.resolved_at IS NULL AND a.severity<>'info') AS alerts,
        (SELECT MAX(last_seen) FROM agents g WHERE g.customer_id=c.id AND g.revoked=0 AND g.mode='cloud') AS agent_seen,
        (SELECT COUNT(*) FROM agents g WHERE g.customer_id=c.id AND g.revoked=0) AS agents_count,
        (SELECT company FROM dealers x WHERE x.id=c.dealer_id) AS dealer
       FROM customers c WHERE ${sc.w.replace('dealer_id', 'c.dealer_id')} ORDER BY c.name`, ...sc.p);
    // pages printed in the last 30 days per customer (sum over devices of max−min total counter)
    const use = await all(env,
      `SELECT d.customer_id AS cid, MAX(r.total) - MIN(r.total) AS u FROM readings r JOIN devices d ON d.id=r.device_id
       WHERE ${sc.w.replace('dealer_id', 'd.dealer_id')} AND r.ts > ? AND r.total IS NOT NULL GROUP BY r.device_id`, ...sc.p, now() - 30 * DAY);
    const usage = {};
    for (const x of use) usage[x.cid] = (usage[x.cid] || 0) + Math.max(0, x.u || 0);
    for (const c of rows) c.usage30 = usage[c.id] || 0;
    return J({ customers: rows });
  }
  if (path === '/api/customers' && M === 'POST') {
    if (isTech) return err('אין הרשאה', 403);
    const b = await body(req);
    const dealerId = isSuper ? num(b.dealer_id) || sc.dealer : user.dealer_id;
    if (!dealerId) return err('יש לבחור משכיר');
    if (!String(b.name || '').trim()) return err('יש להזין שם לקוח');
    const r = await run(env, 'INSERT INTO customers(dealer_id,name,contact,email,phone,address,notes,created_at) VALUES(?,?,?,?,?,?,?,?)',
      dealerId, b.name.trim(), b.contact, b.email, b.phone, b.address, b.notes, now());
    await audit(env, req, user, 'customer_created', b.name.trim());
    return J({ id: r.meta.last_row_id });
  }
  if ((m = path.match(/^\/api\/customers\/(\d+)$/))) {
    const c = await ownCustomer(env, user, +m[1]);
    if (!c) return err('לא נמצא', 404);
    if (M === 'GET') {
      const agents = await all(env, 'SELECT * FROM agents WHERE customer_id=? ORDER BY revoked, id DESC', c.id);
      const devices = await all(env, 'SELECT * FROM devices WHERE customer_id=? ORDER BY hidden, model', c.id);
      const alerts = await all(env, 'SELECT * FROM alerts WHERE customer_id=? AND resolved_at IS NULL ORDER BY started_at DESC', c.id);
      const reads = await all(env,
        `SELECT m.*, d.model, d.serial, d.label FROM meter_reads m JOIN devices d ON d.id=m.device_id WHERE m.customer_id=? ORDER BY m.ts DESC, m.id DESC LIMIT 200`, c.id);
      const calls = await all(env,
        `SELECT s.*, d.model, d.label AS device_label, d.serial, a.name AS tech_name, b.name AS creator_name, x.name AS closer_name, (SELECT group_concat(p.id) FROM call_photos p WHERE p.call_id=s.id) AS photo_ids
         FROM service_calls s LEFT JOIN devices d ON d.id=s.device_id LEFT JOIN users a ON a.id=s.assigned_to
         LEFT JOIN users b ON b.id=s.created_by LEFT JOIN users x ON x.id=s.closed_by
         WHERE s.customer_id=? ORDER BY CASE WHEN s.status IN ('open','accepted') THEN 0 ELSE 1 END, s.created_at DESC LIMIT 300`, c.id);
      const reportUrl = `${origin}/r/${await ensureReportToken(env, c)}`;
      return J({
        customer: c, devices, alerts, reads, calls, report_url: reportUrl,
        agents: agents.map((a) => ({ ...a, online: agentOnline(a), link: `${origin}/i/${a.token}` })),
      });
    }
    if (M === 'PUT') {
      if (isTech) return err('אין הרשאה', 403);
      const b = await body(req);
      await run(env, 'UPDATE customers SET name=?, contact=?, email=?, phone=?, address=?, notes=? WHERE id=?',
        b.name || c.name, b.contact, b.email, b.phone, b.address, b.notes, c.id);
      return J({ ok: true });
    }
    if (M === 'DELETE') {
      if (isTech) return err('אין הרשאה', 403);
      const ids = (await all(env, 'SELECT id FROM devices WHERE customer_id=?', c.id)).map((d) => d.id);
      const stmts = [
        st(env, 'DELETE FROM alerts WHERE customer_id=?', c.id),
        st(env, 'DELETE FROM meter_reads WHERE customer_id=?', c.id),
        st(env, 'DELETE FROM service_calls WHERE customer_id=?', c.id),
        st(env, 'UPDATE agents SET revoked=1 WHERE customer_id=?', c.id),
        st(env, 'DELETE FROM devices WHERE customer_id=?', c.id),
        st(env, 'DELETE FROM customers WHERE id=?', c.id),
      ];
      for (const id of ids) stmts.unshift(st(env, 'DELETE FROM readings WHERE device_id=?', id));
      await env.DB.batch(stmts);
      await audit(env, req, user, 'customer_deleted', c.name);
      return J({ ok: true });
    }
  }
  if ((m = path.match(/^\/api\/customers\/(\d+)\/report-token$/)) && M === 'POST') {
    if (isTech) return err('אין הרשאה', 403);
    const c = await ownCustomer(env, user, +m[1]);
    if (!c) return err('לא נמצא', 404);
    await run(env, 'UPDATE customers SET report_token=? WHERE id=?', rnd(20), c.id);
    await audit(env, req, user, 'report_qr_rotated', c.name);
    return J({ ok: true });
  }
  if ((m = path.match(/^\/api\/customers\/(\d+)\/agents$/)) && M === 'POST') {
    if (isTech) return err('אין הרשאה', 403);
    const c = await ownCustomer(env, user, +m[1]);
    if (!c) return err('לא נמצא', 404);
    const b = await body(req);
    const mode = b.mode === 'offline' ? 'offline' : 'cloud';
    const token = (mode === 'offline' ? 'O' : 'C') + rnd(24);
    const th = hex(await sha256(token)).slice(0, 32);
    const r = await run(env, 'INSERT INTO agents(dealer_id,customer_id,token,token_hash,mode,label,created_at) VALUES(?,?,?,?,?,?,?)',
      c.dealer_id, c.id, token, th, mode, b.label, now());
    await audit(env, req, user, 'agent_created', c.name, mode);
    return J({ id: r.meta.last_row_id, token, link: `${origin}/i/${token}` });
  }
  if ((m = path.match(/^\/api\/agents\/(\d+)$/)) && M === 'DELETE') {
    if (isTech) return err('אין הרשאה', 403);
    const a = await first(env, 'SELECT * FROM agents WHERE id=?', +m[1]);
    if (!a || (!isSuper && a.dealer_id !== user.dealer_id)) return err('לא נמצא', 404);
    await run(env, 'UPDATE agents SET revoked=1 WHERE id=?', a.id);
    await audit(env, req, user, 'agent_revoked', a.hostname || a.label || a.id);
    return J({ ok: true });
  }
  if ((m = path.match(/^\/api\/agents\/(\d+)\/send$/)) && M === 'POST') {
    const a = await first(env, 'SELECT * FROM agents WHERE id=?', +m[1]);
    if (!a || (!isSuper && a.dealer_id !== user.dealer_id)) return err('לא נמצא', 404);
    const b = await body(req);
    if (!validEmail(b.email)) return err('כתובת מייל לא תקינה');
    const c = await first(env, 'SELECT * FROM customers WHERE id=?', a.customer_id);
    const dl = await first(env, 'SELECT * FROM dealers WHERE id=?', a.dealer_id);
    await sendMail(env, { to: b.email, subject: `התקנת תוכנת קריאת מונים – ${dl.company}`,
      html: mailLayout('התקנת תוכנה', `שלום,<br>${esc(dl.company)} שולחים לך את תוכנת קריאת המונים עבור <b>${esc(c.name)}</b>.<br>ההתקנה פשוטה – מורידים, פותחים ולוחצים "אישור".${btn(`${origin}/i/${a.token}`, 'להורדת התוכנה')}`) });
    return J({ ok: true });
  }

  // devices
  if (path === '/api/devices' && M === 'GET') {
    const cid = num(url.searchParams.get('customer'));
    const rows = await all(env,
      `SELECT d.*, c.name AS customer FROM devices d JOIN customers c ON c.id=d.customer_id
       WHERE ${sc.w.replace('dealer_id', 'd.dealer_id')} ${cid ? 'AND d.customer_id=?' : ''} ORDER BY c.name, d.model`,
      ...sc.p, ...(cid ? [cid] : []));
    return J({ devices: rows });
  }
  if ((m = path.match(/^\/api\/devices\/(\d+)\/walk$/)) && M === 'POST') {
    if (user.role === 'tech') return err('אין הרשאה', 403);
    const d = await ownDevice(env, user, +m[1]);
    if (!d) return err('לא נמצא', 404);
    await run(env, 'UPDATE devices SET walk_req=1 WHERE id=?', d.id);
    return J({ ok: true });
  }
  if ((m = path.match(/^\/api\/devices\/(\d+)$/))) {
    const d = await ownDevice(env, user, +m[1]);
    if (!d) return err('לא נמצא', 404);
    if (M === 'GET') {
      const days = Math.max(7, Math.min(365, num(url.searchParams.get('days')) || 90));
      const readings = await all(env, 'SELECT ts,total,bw,color,large,supplies FROM readings WHERE device_id=? AND ts>? ORDER BY ts', d.id, now() - days * DAY);
      const alerts = await all(env, 'SELECT * FROM alerts WHERE device_id=? ORDER BY started_at DESC LIMIT 100', d.id);
      const reads = await all(env, 'SELECT * FROM meter_reads WHERE device_id=? ORDER BY ts DESC LIMIT 50', d.id);
      const customer = await first(env, 'SELECT id,name FROM customers WHERE id=?', d.customer_id);
      const recent = readings.filter((r) => r.ts > now() - 45 * DAY);
      return J({ device: d, customer, readings: readings.map(({ supplies, ...r }) => r), alerts, reads, forecast: tonerForecast(recent) });
    }
    if (M === 'PUT') {
      const b = await body(req);
      await run(env, 'UPDATE devices SET label=?, location=?, hidden=? WHERE id=?', b.label ?? d.label, b.location ?? d.location, b.hidden ? 1 : 0, d.id);
      return J({ ok: true });
    }
    if (M === 'DELETE') {
      if (isTech) return err('אין הרשאה', 403);
      await env.DB.batch([
        st(env, 'DELETE FROM readings WHERE device_id=?', d.id), st(env, 'DELETE FROM alerts WHERE device_id=?', d.id),
        st(env, 'DELETE FROM meter_reads WHERE device_id=?', d.id), st(env, 'DELETE FROM devices WHERE id=?', d.id)]);
      await audit(env, req, user, 'device_deleted', `${d.model || ''} ${d.serial}`);
      return J({ ok: true });
    }
  }

  // meter reads
  if (path === '/api/meter-reads' && M === 'POST') {
    const b = await body(req);
    const c = await ownCustomer(env, user, num(b.customer_id));
    if (!c) return err('לא נמצא', 404);
    const ids = await takeMeterReads(env, c.dealer_id, c.id, (b.device_ids || []).map(Number), user.id, b.note);
    return J({ ok: true, count: ids.length });
  }
  if (path === '/api/meter-reads' && M === 'GET') {
    const cid = num(url.searchParams.get('customer'));
    const from = num(url.searchParams.get('from')) || 0, to = num(url.searchParams.get('to')) || now() + DAY;
    const rows = await all(env,
      `SELECT m.*, d.model, d.serial, d.label, d.is_color, c.name AS customer, u.name AS by_name
       FROM meter_reads m JOIN devices d ON d.id=m.device_id JOIN customers c ON c.id=m.customer_id LEFT JOIN users u ON u.id=m.user_id
       WHERE ${sc.w.replace('dealer_id', 'm.dealer_id')} ${cid ? 'AND m.customer_id=?' : ''} AND m.ts BETWEEN ? AND ? ORDER BY m.ts DESC, c.name LIMIT 2000`,
      ...sc.p, ...(cid ? [cid] : []), from, to);
    return J({ reads: rows });
  }
  if ((m = path.match(/^\/api\/meter-reads\/(\d+)$/)) && M === 'DELETE') {
    if (isTech) return err('אין הרשאה', 403);
    const r = await first(env, 'SELECT * FROM meter_reads WHERE id=?', +m[1]);
    if (!r || (!isSuper && r.dealer_id !== user.dealer_id)) return err('לא נמצא', 404);
    const next = await first(env, 'SELECT * FROM meter_reads WHERE prev_id=?', r.id);
    if (next) return err('אפשר למחוק רק את הקריאה האחרונה של מכשיר');
    await run(env, 'DELETE FROM meter_reads WHERE id=?', r.id);
    await audit(env, req, user, 'meter_read_deleted', r.device_id, { total: r.total });
    return J({ ok: true });
  }

  // reports
  if (path === '/api/reports/usage' && M === 'GET') {
    const from = num(url.searchParams.get('from')) || now() - 30 * DAY;
    const to = num(url.searchParams.get('to')) || now();
    const cid = num(url.searchParams.get('customer'));
    return J({ from, to, rows: await usageBetween(env, sc.w, sc.p, from, to, cid) });
  }

  // alerts
  if (path === '/api/alerts' && M === 'GET') {
    const open = url.searchParams.get('open') !== '0';
    const rows = await all(env,
      `SELECT a.*, c.name AS customer, d.model, d.label, d.ip FROM alerts a JOIN customers c ON c.id=a.customer_id LEFT JOIN devices d ON d.id=a.device_id
       WHERE ${sc.w.replace('dealer_id', 'a.dealer_id')} ${open ? 'AND a.resolved_at IS NULL' : ''} ORDER BY a.started_at DESC LIMIT 300`, ...sc.p);
    return J({ alerts: rows });
  }
  if ((m = path.match(/^\/api\/alerts\/(\d+)\/resolve$/)) && M === 'POST') {
    const a = await first(env, 'SELECT * FROM alerts WHERE id=?', +m[1]);
    if (!a || (!isSuper && a.dealer_id !== user.dealer_id)) return err('לא נמצא', 404);
    await run(env, 'UPDATE alerts SET resolved_at=? WHERE id=?', now(), a.id);
    return J({ ok: true });
  }

  // offline file import
  if (path === '/api/import' && M === 'POST') {
    const text = await req.text();
    let res;
    try { res = await decryptReport(env, text); } catch (e) { return err(e.message); }
    if (!isSuper && res.agent.dealer_id !== user.dealer_id) return err('הקובץ שייך למשכיר אחר', 403);
    const r = await processReport(env, res.agent, res.payload, 'file');
    await run(env, 'UPDATE agents SET last_seen=?, hostname=COALESCE(?,hostname), version=COALESCE(?,version) WHERE id=?',
      num(res.payload.ts) || now(), res.payload.hostname, res.payload.version, res.agent.id);
    const c = await first(env, 'SELECT name FROM customers WHERE id=?', res.agent.customer_id);
    await audit(env, req, user, 'offline_import', c?.name, `${(res.payload.devices || []).length} devices`);
    return J({ ok: true, customer: c?.name, customer_id: res.agent.customer_id, devices: (res.payload.devices || []).length, alerts: r.newAlerts.length });
  }

  // service calls
  if (path === '/api/calls' && M === 'GET') {
    const status = url.searchParams.get('status') || 'active';
    const stWhere = status === 'active' ? "s.status IN ('open','accepted')" : status === 'done' ? "s.status IN ('done','cancelled')" : '1=1';
    const mine = isTech ? ' AND s.assigned_to = ?' : '';
    const rows = await all(env,
      `SELECT s.*, c.name AS customer, c.address, c.phone AS customer_phone, c.contact, d.model, d.label AS device_label, d.ip, d.serial, a.name AS tech_name,
       (SELECT group_concat(p.id) FROM call_photos p WHERE p.call_id=s.id) AS photo_ids
       FROM service_calls s JOIN customers c ON c.id=s.customer_id LEFT JOIN devices d ON d.id=s.device_id LEFT JOIN users a ON a.id=s.assigned_to
       WHERE ${sc.w.replace('dealer_id', 's.dealer_id')} AND ${stWhere}${mine}
       ORDER BY CASE s.priority WHEN 'urgent' THEN 0 ELSE 1 END, s.created_at DESC LIMIT 300`, ...sc.p, ...(isTech ? [user.id] : []));
    return J({ calls: rows });
  }
  if (path === '/api/calls/assignees' && M === 'GET') {
    const did = isSuper ? sc.dealer : user.dealer_id;
    if (!did) return J({ users: [] });
    return J({ users: await all(env, 'SELECT id, name, email, role FROM users WHERE dealer_id=? AND active=1 ORDER BY role DESC, name', did) });
  }
  if (path === '/api/calls' && M === 'POST') {
    const b = await body(req);
    const c = await ownCustomer(env, user, num(b.customer_id));
    if (!c) return err('לקוח לא נמצא', 404);
    if (!String(b.title || '').trim()) return err('יש להזין נושא לקריאה');
    let deviceId = num(b.device_id);
    if (deviceId) { const d = await first(env, 'SELECT id FROM devices WHERE id=? AND customer_id=?', deviceId, c.id); if (!d) deviceId = null; }
    let assignee = isTech ? user.id : num(b.assigned_to);
    if (!assignee) assignee = await soleAssignee(env, c.dealer_id);
    if (assignee) {
      const u = await first(env, 'SELECT id FROM users WHERE id=? AND dealer_id=? AND active=1', assignee, c.dealer_id);
      if (!u) return err('הטכנאי לא נמצא');
    }
    const r = await run(env,
      `INSERT INTO service_calls(dealer_id,customer_id,device_id,alert_id,title,description,priority,status,assigned_to,created_by,created_at)
       VALUES(?,?,?,?,?,?,?,'open',?,?,?)`,
      c.dealer_id, c.id, deviceId, num(b.alert_id), b.title.trim(), b.description, b.priority === 'urgent' ? 'urgent' : 'normal', assignee, user.id, now());
    const id = r.meta.last_row_id;
    if (assignee && assignee !== user.id) ctx.waitUntil(notifyAssignee(env, id, origin));
    return J({ id });
  }
  if ((m = path.match(/^\/api\/calls\/(\d+)\/photos\/(\d+)$/)) && M === 'GET') {
    const call = await first(env, 'SELECT id, dealer_id, assigned_to FROM service_calls WHERE id=?', +m[1]);
    if (!call || (!isSuper && call.dealer_id !== user.dealer_id)) return err('לא נמצא', 404);
    if (isTech && call.assigned_to !== user.id) return err('הקריאה משויכת לטכנאי אחר', 403);
    const ph = await first(env, 'SELECT mime, data FROM call_photos WHERE id=? AND call_id=?', +m[2], call.id);
    if (!ph) return err('התמונה נמחקה', 404);
    return new Response(ph.data instanceof ArrayBuffer ? ph.data : new Uint8Array(ph.data), { headers: { 'content-type': ph.mime, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'" } });
  }
  if ((m = path.match(/^\/api\/calls\/(\d+)(?:\/(accept|close|cancel))?$/))) {
    const call = await first(env, 'SELECT * FROM service_calls WHERE id=?', +m[1]);
    if (!call || (!isSuper && call.dealer_id !== user.dealer_id)) return err('לא נמצא', 404);
    if (isTech && call.assigned_to !== user.id) return err('הקריאה משויכת לטכנאי אחר', 403);
    const action = m[2];
    if (!action && M === 'GET') {
      const full = await first(env,
        `SELECT s.*, c.name AS customer, c.address, c.phone AS customer_phone, c.contact, d.model, d.label AS device_label, d.ip, d.serial, d.total,
         a.name AS tech_name FROM service_calls s JOIN customers c ON c.id=s.customer_id LEFT JOIN devices d ON d.id=s.device_id LEFT JOIN users a ON a.id=s.assigned_to WHERE s.id=?`, call.id);
      return J({ call: full });
    }
    if (!action && M === 'PUT') {
      if (isTech) return err('אין הרשאה', 403);
      if (!['open', 'accepted'].includes(call.status)) return err('הקריאה כבר סגורה');
      const b = await body(req);
      const assignee = b.assigned_to !== undefined ? num(b.assigned_to) : call.assigned_to;
      if (assignee) {
        const u = await first(env, 'SELECT id FROM users WHERE id=? AND dealer_id=? AND active=1', assignee, call.dealer_id);
        if (!u) return err('הטכנאי לא נמצא');
      }
      await run(env, 'UPDATE service_calls SET title=?, description=?, priority=?, assigned_to=?, status=?, accepted_at=? WHERE id=?',
        b.title || call.title, b.description ?? call.description, b.priority === 'urgent' ? 'urgent' : 'normal', assignee,
        assignee !== call.assigned_to ? 'open' : call.status, assignee !== call.assigned_to ? null : call.accepted_at, call.id);
      if (assignee && assignee !== call.assigned_to && assignee !== user.id) ctx.waitUntil(notifyAssignee(env, call.id, origin));
      return J({ ok: true });
    }
    if (action === 'accept' && M === 'POST') {
      if (call.status !== 'open') return err('הקריאה כבר טופלה');
      await run(env, `UPDATE service_calls SET status='accepted', accepted_at=?, assigned_to=COALESCE(assigned_to, ?) WHERE id=?`, now(), user.id, call.id);
      return J({ ok: true });
    }
    if (action === 'close' && M === 'POST') {
      if (!['open', 'accepted'].includes(call.status)) return err('הקריאה כבר סגורה');
      const b = await body(req);
      if (!String(b.actions || '').trim()) return err('יש לפרט מה בוצע');
      const dev = call.device_id ? await first(env, 'SELECT total FROM devices WHERE id=?', call.device_id) : null;
      await run(env, `UPDATE service_calls SET status='done', closed_at=?, closed_by=?, actions=?, counter_at_close=?, assigned_to=COALESCE(assigned_to, ?) WHERE id=?`,
        now(), user.id, b.actions.trim(), dev?.total ?? null, user.id, call.id);
      if (b.resolve_alert && call.alert_id) await run(env, 'UPDATE alerts SET resolved_at=? WHERE id=? AND resolved_at IS NULL', now(), call.alert_id);
      if (call.created_by && call.created_by !== user.id) {
        const cust = await first(env, 'SELECT name FROM customers WHERE id=?', call.customer_id);
        ctx.waitUntil(notifyUsers(env, [call.created_by], { title: `קריאה נסגרה – ${cust?.name || ''}`, body: `${user.name || user.email}: ${b.actions.trim().slice(0, 120)}`, url: `/#/customers/${call.customer_id}` }).catch(() => {}));
      }
      return J({ ok: true });
    }
    if (action === 'cancel' && M === 'POST') {
      if (isTech) return err('אין הרשאה', 403);
      if (!['open', 'accepted'].includes(call.status)) return err('הקריאה כבר סגורה');
      const b = await body(req);
      await run(env, `UPDATE service_calls SET status='cancelled', closed_at=?, closed_by=?, actions=? WHERE id=?`, now(), user.id, b.reason || 'בוטלה', call.id);
      await audit(env, req, user, 'call_cancelled', call.title);
      return J({ ok: true });
    }
  }

  // team (technicians)
  if (path === '/api/team') {
    if (user.role !== 'dealer' && !isSuper) return err('אין הרשאה', 403);
    const did = isSuper ? sc.dealer : user.dealer_id;
    if (!did) return err('יש לבחור משכיר');
    if (M === 'GET') return J({ users: await all(env, 'SELECT id,email,name,phone,role,active,email_verified,last_login FROM users WHERE dealer_id=? AND active=1 ORDER BY role, name', did) });
    if (M === 'POST') {
      const b = await body(req);
      const email = String(b.email || '').trim().toLowerCase();
      if (!validEmail(email)) return err('כתובת מייל לא תקינה');
      if (await first(env, 'SELECT id FROM users WHERE email=?', email)) return err('המייל כבר רשום במערכת');
      const rt = rnd(32);
      await run(env, `INSERT INTO users(email,name,phone,role,dealer_id,reset_token,reset_expires,created_at) VALUES(?,?,?,'tech',?,?,?,?)`,
        email, b.name, b.phone, did, rt, now() + 7 * DAY, now());
      const dl = await first(env, 'SELECT company FROM dealers WHERE id=?', did);
      await audit(env, req, user, 'tech_added', email);
      try {
        await sendMail(env, { to: email, subject: `הוזמנת למערכת קריאת המונים של ${dl.company}`,
          html: mailLayout('הזמנה', `שלום ${esc(b.name || '')},<br>${esc(dl.company)} הוסיפו אותך כטכנאי במערכת קריאת המונים.<br>בחר סיסמה כדי להיכנס (הקישור בתוקף 7 ימים):${btn(`${origin}/#/reset?t=${rt}&invite=1`, 'בחירת סיסמה')}`) });
      } catch (e) { return J({ ok: true, warn: 'הטכנאי נוסף, אך שליחת המייל נכשלה: ' + e.message }); }
      return J({ ok: true });
    }
  }
  if ((m = path.match(/^\/api\/team\/(\d+)$/)) && M === 'DELETE') {
    const u = await first(env, 'SELECT * FROM users WHERE id=?', +m[1]);
    if (!u || u.role !== 'tech' || (!isSuper && u.dealer_id !== user.dealer_id) || user.role === 'tech') return err('לא נמצא', 404);
    await run(env, 'DELETE FROM sessions WHERE user_id=?', u.id);
    await run(env, 'DELETE FROM push_subs WHERE user_id=?', u.id);
    await run(env, `UPDATE service_calls SET assigned_to=NULL, status='open' WHERE assigned_to=? AND status IN ('open','accepted')`, u.id);
    await run(env, 'UPDATE users SET active=0, email=email || ? WHERE id=?', '#removed' + now(), u.id);
    await audit(env, req, user, 'tech_removed', u.email);
    return J({ ok: true });
  }

  return err('not found', 404);
}

// ---------- admin ----------
const SETTING_KEYS = ['app_url', 'alt_server_urls', 'smtp_host', 'smtp_port', 'smtp_secure', 'smtp_user', 'smtp_pass', 'smtp_from', 'smtp_from_name',
  'grow_env', 'grow_user_id', 'grow_api_key', 'grow_page_monthly', 'grow_page_yearly', 'price_monthly', 'price_yearly',
  'installer_url', 'snmp_communities', 'poll_minutes'];

function ctxAudit(req) { return req; }
async function adminApi(req, env, path, url, user, origin, areq) {
  const M = req.method;
  let m;
  if (path === '/api/admin/settings') {
    if (M === 'GET') {
      const s = await getSettings(env);
      const out = {};
      for (const k of SETTING_KEYS) out[k] = s[k] ?? '';
      out.smtp_pass = s.smtp_pass ? '********' : '';
      out.grow_api_key = s.grow_api_key ? '********' : '';
      out.smtp_pass_env = !!env.SMTP_PASS;
      out.grow_api_key_env = !!env.GROW_API_KEY;
      out.grow_notify_url = s.grow_secret ? `${origin}/api/grow/notify?k=${s.grow_secret}` : '';
      out.has_r2 = !!env.FILES;
      return J({ settings: out });
    }
    if (M === 'PUT') {
      const b = await body(req);
      for (const k of SETTING_KEYS) {
        if (b[k] === undefined) continue;
        if ((k === 'smtp_pass' || k === 'grow_api_key') && b[k] === '********') continue;
        await setSetting(env, k, String(b[k]).trim());
      }
      if (!(await getSettings(env)).grow_secret) await setSetting(env, 'grow_secret', rnd(24));
      await audit(env, areq, user, 'settings_changed', null, Object.keys(b).filter((k) => SETTING_KEYS.includes(k) && b[k] !== '********').join(','));
      return J({ ok: true });
    }
  }
  if (path === '/api/admin/smtp-test' && M === 'POST') {
    const b = await body(req);
    try {
      await sendMail(env, { to: b.to || user.email, subject: 'בדיקת SMTP – OmniPrint', html: mailLayout('בדיקה', 'אם קיבלת את המייל הזה – הגדרות ה-SMTP תקינות ✔') });
      return J({ ok: true });
    } catch (e) { return err('השליחה נכשלה: ' + e.message); }
  }
  if (path === '/api/admin/dealers' && M === 'GET') {
    const rows = await all(env,
      `SELECT d.*, (SELECT email FROM users u WHERE u.dealer_id=d.id AND u.role='dealer' ORDER BY id LIMIT 1) AS email,
        (SELECT name FROM users u WHERE u.dealer_id=d.id AND u.role='dealer' ORDER BY id LIMIT 1) AS owner,
        (SELECT email_verified FROM users u WHERE u.dealer_id=d.id AND u.role='dealer' ORDER BY id LIMIT 1) AS verified,
        (SELECT COUNT(*) FROM customers c WHERE c.dealer_id=d.id) AS customers,
        (SELECT COUNT(*) FROM devices v WHERE v.dealer_id=d.id AND v.hidden=0) AS devices,
        (SELECT COUNT(*) FROM agents a WHERE a.dealer_id=d.id AND a.revoked=0) AS agents
       FROM dealers d ORDER BY d.id DESC`);
    return J({ dealers: rows.map((d) => ({ ...pubDealer(d), license: licenseState(d) })) });
  }
  if (path === '/api/admin/dealers' && M === 'POST') {
    // super admin creates a dealer account directly (verified, sends set-password link)
    const b = await body(req);
    const email = String(b.email || '').trim().toLowerCase();
    if (!validEmail(email)) return err('כתובת מייל לא תקינה');
    if (await first(env, 'SELECT id FROM users WHERE email=?', email)) return err('המייל כבר רשום במערכת');
    const t = now();
    const d = await run(env, 'INSERT INTO dealers(company,phone,plan,trial_ends,created_at) VALUES(?,?,?,?,?)', b.company || email, b.phone, b.plan || 'trial', t + 14 * DAY, t);
    const rt = rnd(32);
    await run(env, `INSERT INTO users(email,name,phone,role,dealer_id,email_verified,reset_token,reset_expires,created_at) VALUES(?,?,?,'dealer',?,1,?,?,?)`,
      email, b.name, b.phone, d.meta.last_row_id, rt, t + 7 * DAY, t);
    const link = `${origin}/#/reset?t=${rt}&invite=1`;
    try {
      await sendMail(env, { to: email, subject: 'נפתח עבורך חשבון במערכת קריאת המונים', html: mailLayout('חשבון חדש', `שלום ${esc(b.name || '')},<br>נפתח עבורך חשבון משכיר במערכת קריאת המונים.${btn(link, 'בחירת סיסמה וכניסה')}`) });
    } catch (e) { return J({ ok: true, link, warn: 'החשבון נוצר אך המייל לא נשלח: ' + e.message }); }
    return J({ ok: true, link });
  }
  if ((m = path.match(/^\/api\/admin\/dealers\/(\d+)$/)) && M === 'PUT') {
    const b = await body(req);
    const d = await first(env, 'SELECT * FROM dealers WHERE id=?', +m[1]);
    if (!d) return err('לא נמצא', 404);
    await run(env, 'UPDATE dealers SET company=?, plan=?, trial_ends=?, paid_until=?, status=? WHERE id=?',
      b.company ?? d.company, b.plan ?? d.plan, b.trial_ends !== undefined ? num(b.trial_ends) : d.trial_ends,
      b.paid_until !== undefined ? num(b.paid_until) : d.paid_until, b.status ?? d.status, d.id);
    if (b.verify) await run(env, 'UPDATE users SET email_verified=1, verify_token=NULL WHERE dealer_id=?', d.id);
    if (b.reset_2fa) {
      await run(env, `UPDATE users SET totp_enabled=0, totp_secret=NULL, recovery=NULL WHERE dealer_id=? AND role='dealer'`, d.id);
      await audit(env, areq, user, '2fa_reset_by_admin', d.company);
    }
    await audit(env, areq, user, 'dealer_updated', d.company, { plan: b.plan, status: b.status });
    return J({ ok: true });
  }
  if (path === '/api/admin/stats' && M === 'GET') {
    const q = async (sql) => (await first(env, sql)).n;
    return J({
      dealers: await q('SELECT COUNT(*) n FROM dealers'), customers: await q('SELECT COUNT(*) n FROM customers'),
      devices: await q('SELECT COUNT(*) n FROM devices'), agents: await q('SELECT COUNT(*) n FROM agents WHERE revoked=0'),
      readings: await q('SELECT COUNT(*) n FROM readings'), payments: await all(env, 'SELECT p.*, d.company FROM payments p JOIN dealers d ON d.id=p.dealer_id ORDER BY p.id DESC LIMIT 50'),
    });
  }
  if (path === '/api/admin/profiles') {
    if (M === 'GET') return J({ profiles: await all(env, 'SELECT * FROM profiles ORDER BY name') });
    if (M === 'POST') {
      const b = await body(req);
      try { JSON.parse(b.oids); } catch { return err('JSON לא תקין'); }
      const r = await run(env, 'INSERT INTO profiles(name,match_vendor,match_model,oids,updated_at) VALUES(?,?,?,?,?)', b.name, b.match_vendor, b.match_model, b.oids, now());
      await setSetting(env, 'profiles_version', String(now()));
      return J({ id: r.meta.last_row_id });
    }
  }
  if ((m = path.match(/^\/api\/admin\/profiles\/(\d+)$/))) {
    if (M === 'PUT') {
      const b = await body(req);
      try { JSON.parse(b.oids); } catch { return err('JSON לא תקין'); }
      await run(env, 'UPDATE profiles SET name=?, match_vendor=?, match_model=?, oids=?, updated_at=? WHERE id=?', b.name, b.match_vendor, b.match_model, b.oids, now(), +m[1]);
      await setSetting(env, 'profiles_version', String(now()));
      return J({ ok: true });
    }
    if (M === 'DELETE') {
      await run(env, 'DELETE FROM profiles WHERE id=?', +m[1]);
      await setSetting(env, 'profiles_version', String(now()));
      return J({ ok: true });
    }
  }
  if (path === '/api/admin/walks' && M === 'GET') {
    return J({ walks: await all(env, 'SELECT id, dealer_id, device_id, manufacturer, model, length(data) AS size, created_at FROM snmp_walks ORDER BY id DESC LIMIT 200') });
  }
  if ((m = path.match(/^\/api\/admin\/walks\/(\d+)\/suggest$/)) && M === 'GET') {
    const w = await first(env, 'SELECT * FROM snmp_walks WHERE id=?', +m[1]);
    if (!w) return err('לא נמצא', 404);
    return J(suggestProfile(w.data, w.manufacturer, w.model));
  }
  if ((m = path.match(/^\/api\/admin\/walks\/(\d+)$/))) {
    if (M === 'GET') {
      const w = await first(env, 'SELECT * FROM snmp_walks WHERE id=?', +m[1]);
      if (!w) return err('לא נמצא', 404);
      return new Response(w.data, { headers: { 'content-type': 'text/plain; charset=utf-8', 'content-disposition': `attachment; filename="walk_${w.id}.txt"` } });
    }
    if (M === 'DELETE') { await run(env, 'DELETE FROM snmp_walks WHERE id=?', +m[1]); return J({ ok: true }); }
  }
  return err('not found', 404);
}

// ---------- profile suggestion from an SNMP walk ----------
// 1) known vendor layouts (verified on real machines) → ready profile
// 2) otherwise: two vendor counters whose sum equals the Printer-MIB total → candidate B&W / color split (to be checked)
const SNMP_TOTAL = '1.3.6.1.2.1.43.10.2.1.4.1.1';
function parseWalk(text) {
  const map = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const mm = line.match(/^\.?([\d.]+) = (\w+): ?(.*)$/);
    if (mm) map.set(mm[1], { type: mm[2], val: mm[3].trim() });
  }
  return map;
}
const walkNum = (map, oid) => { const v = map.get(oid); if (!v || !/^(Integer32|Counter32|Counter64|Gauge32)$/.test(v.type)) return null; const n = Number(v.val); return Number.isFinite(n) ? n : null; };
function suggestProfile(text, manufacturer = '', model = '') {
  const map = parseWalk(text);
  const total = walkNum(map, SNMP_TOTAL);
  const descr = (map.get('1.3.6.1.2.1.1.1.0')?.val || '') + ' ' + (manufacturer || '') + ' ' + (model || '');
  const isColor = [...map.keys()].some((k) => k.startsWith('1.3.6.1.2.1.43.12.1.1.4.1.') && !/black|^$/i.test(map.get(k).val)) || /\bC\d{3}|color|colour/i.test(model || '');
  const truncated = !!(text && !String(text).includes('1.3.6.1.4.1.') ) ;
  const base = { name: (model || manufacturer || 'פרופיל חדש').trim(), match_vendor: '', match_model: '', total, is_color: isColor };
  // --- Konica Minolta bizhub (function × color-mode table) ---
  const KM = '1.3.6.1.4.1.18334.1.1.1.5.7.2';
  if (map.has(KM + '.1.1.0') || [...map.keys()].some((k) => k.startsWith(KM + '.2.1.5.'))) {
    const modes = [...map.keys()].filter((k) => k.startsWith(KM + '.2.1.2.'));
    let bw = 0, col = 0;
    for (const k of modes) { const idx = k.slice((KM + '.2.1.2.').length); const v = walkNum(map, KM + '.2.1.5.' + idx); if (v === null || v < 0) continue; if (String(map.get(k).val) === '1') bw += v; else col += v; }
    const tot = walkNum(map, KM + '.1.1.0') ?? total;
    return { ...base, name: 'Konica Minolta bizhub', match_vendor: 'konica|minolta', method: 'template', note: 'זוהה מבנה המונים של Konica Minolta (טבלת פונקציה × מצב צבע).',
      oids: { verified: true, counters: { total: KM + '.1.1.0', large: KM + '.1.2.0' }, table: { name_col: KM + '.2.1.2', value_col: KM + '.2.1.5', rules: { bw: { match: '^1$', mode: 'sum' } } } },
      preview: { total: tot, bw: modes.length ? bw : null, color: modes.length && isColor ? col : null, large: walkNum(map, KM + '.1.2.0') } };
  }
  // --- Epson WorkForce / EcoTank ---
  const EP = '1.3.6.1.4.1.1248.1.2.2.27.1.1.';
  if (map.has(EP + '3.1.1') && map.has(EP + '4.1.1')) {
    const bw = walkNum(map, EP + '3.1.1'), col = walkNum(map, EP + '4.1.1');
    return { ...base, name: 'Epson WorkForce / EcoTank', match_vendor: 'epson', method: 'template', note: 'זוהה מבנה המונים של Epson.',
      oids: { verified: true, counters: { bw: EP + '3.1.1', color: EP + '4.1.1' } }, preview: { total: total ?? (bw + col), bw, color: col, large: null } };
  }
  // --- heuristic: vendor counters a + b = total ---
  if (total === null) return { ...base, method: 'none', note: 'בסריקה אין מונה כולל תקני – אי אפשר להציע פרופיל אוטומטית.' };
  if (!isColor) return { ...base, method: 'mono', note: 'מכונת שחור-לבן: המונה הכולל התקני מספיק, אין צורך בפרופיל.', preview: { total, bw: total, color: null, large: null } };
  const byVal = new Map();
  for (const [oid, v] of map) {
    if (!oid.startsWith('1.3.6.1.4.1.') || !/^(Integer32|Counter32|Counter64|Gauge32)$/.test(v.type)) continue;
    const n = Number(v.val);
    if (!Number.isFinite(n) || n <= 0 || n >= total) continue;
    if (!byVal.has(n)) byVal.set(n, []);
    if (byVal.get(n).length < 6) byVal.get(n).push(oid);
  }
  const common = (a, b) => { const x = a.split('.'), y = b.split('.'); let i = 0; while (i < x.length && i < y.length && x[i] === y[i]) i++; return i; };
  const cands = [];
  const seen = new Set();
  for (const [a, oa] of byVal) {
    for (let d = -2; d <= 2; d++) {
      const ob = byVal.get(total - a + d);
      if (!ob) continue;
      for (const x of oa) for (const y of ob) {
        if (x === y) continue;
        const key = [x, y].sort().join('|');
        if (seen.has(key)) continue;
        seen.add(key);
        const vx = a, vy = total - a + d;
        // B&W is usually the larger counter on office machines – shown first, the admin can swap
        const [bwO, colO, bwV, colV] = vx >= vy ? [x, y, vx, vy] : [y, x, vy, vx];
        cands.push({ bw: bwO, color: colO, bw_val: bwV, color_val: colV, exact: d === 0, score: common(x, y) * 2 + (d === 0 ? 3 : 0) });
      }
    }
  }
  cands.sort((p, q) => q.score - p.score);
  const top = cands.slice(0, 6);
  if (!top.length) return { ...base, method: 'none', note: truncated ? 'הסריקה לא כוללת את האזור הפרטי של היצרן (נקטעה). בקשו סריקה חוזרת.' : 'לא נמצאו שני מונים שסכומם שווה למונה הכולל. שלחו את הסריקה לבדיקה ידנית.' };
  const c = top[0];
  return { ...base, match_vendor: (manufacturer || '').toLowerCase().split(/\s+/)[0] || '', method: 'heuristic',
    note: `נמצאו ${cands.length} זוגות מונים שסכומם שווה למונה הכולל (${total.toLocaleString('en')}). ההצעה הראשונה היא הסבירה ביותר – יש לוודא מול המכונה (דף מונים) לפני שמירה.`,
    oids: { verified: false, counters: { bw: c.bw, color: c.color } }, preview: { total, bw: c.bw_val, color: c.color_val, large: null }, candidates: top };
}

// ---------- installer / latest version ----------
// The newest agent version is read from the GitHub release that installer_url points to (cached 30 min).
async function latestRelease(env) {
  const s = await getSettings(env);
  const m = String(s.installer_url || '').match(/github\.com\/([\w.-]+)\/([\w.-]+)\/releases/);
  const fresh = num(s.latest_checked) && now() - num(s.latest_checked) < 300;   // 5 min: a new release reaches downloads quickly
  if (m && !fresh) {
    try {
      // private repository: set a read-only GITHUB_TOKEN secret (fine-grained, Contents: read) in the Worker
      const gh = { 'user-agent': 'OmniPrint', accept: 'application/vnd.github+json', ...(env.GITHUB_TOKEN ? { authorization: `Bearer ${env.GITHUB_TOKEN}` } : {}) };
      const r = await fetch(`https://api.github.com/repos/${m[1]}/${m[2]}/releases/latest`, { headers: gh, signal: AbortSignal.timeout(4000) });
      if (r.ok) {
        const j = await r.json();
        const asset = (j.assets || []).find((a) => /_Setup\.exe$/i.test(a.name));
        const ver = String(j.tag_name || '').replace(/^v/i, '');
        if (/^\d+\.\d+\.\d+$/.test(ver)) await setSetting(env, 'latest_version', ver);
        if (asset) { await setSetting(env, 'latest_installer', asset.browser_download_url); await setSetting(env, 'latest_asset_api', asset.url); }
      }
    } catch {}
    await setSetting(env, 'latest_checked', String(now()));
    return { version: (await getSettings(env)).latest_version || '', url: (await getSettings(env)).latest_installer || s.installer_url || '' };
  }
  return { version: s.latest_version || '', url: s.latest_installer || s.installer_url || '' };
}
async function installerResponse(env, fname) {
  const headers = { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${fname}"`, 'cache-control': 'no-store' };
  if (env.FILES) {
    const obj = await env.FILES.get('installer.exe');
    if (obj) return new Response(obj.body, { headers });
  }
  const { url } = await latestRelease(env);
  if (!url) return null;
  const api = (await getSettings(env)).latest_asset_api;
  let r;
  if (env.GITHUB_TOKEN && api) {
    // GitHub answers with a redirect to a signed download URL; follow it without the token
    const g = await fetch(api, { redirect: 'manual', headers: { 'user-agent': 'OmniPrint', accept: 'application/octet-stream', authorization: `Bearer ${env.GITHUB_TOKEN}` } });
    const loc = g.headers.get('location');
    r = loc ? await fetch(loc, { redirect: 'follow' }) : g;
  } else r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) return null;
  return new Response(r.body, { headers: { ...headers, ...(r.headers.get('content-length') ? { 'content-length': r.headers.get('content-length') } : {}) } });
}

// ---------- agent API ----------
async function agentApi(req, env, ctx, path, url) {
  const token = req.headers.get('x-agent-token') || url.searchParams.get('token') || '';
  const agent = /^[CO][a-z0-9]{24}$/.test(token) && (await first(env, 'SELECT * FROM agents WHERE token=?', token));
  if (!agent) return err('unknown agent', 401);
  if (agent.revoked) return err('revoked', 403);
  const s = await getSettings(env);
  const cfg = {
    poll_minutes: num(s.poll_minutes) || 15,
    communities: (s.snmp_communities || 'public').split(',').map((x) => x.trim()).filter(Boolean),
    profiles_version: s.profiles_version || '0',
    alt_urls: (s.alt_server_urls || '').split(',').map((x) => x.trim().replace(/\/+$/, '')).filter((x) => /^https:\/\//.test(x)),
  };
  if (agent.mode !== 'offline') { const lr = await latestRelease(env); if (lr.version) { cfg.latest_version = lr.version; cfg.update_url = `${url.origin}/api/agent/installer`; } }
  // same install link used on two computers: both report with one token – remember the second hostname
  const checkDup = async (b) => {
    const h = String(b?.hostname || '').slice(0, 60);
    if (!h || !agent.hostname || h === agent.hostname) return;
    if (agent.last_seen && now() - agent.last_seen < 3600) await run(env, 'UPDATE agents SET dup_host=?, dup_at=? WHERE id=?', h, now(), agent.id);
  };
  const saveIssue = async (b) => {
    if (!b || !b.issue || typeof b.issue !== 'object') return;
    const i = b.issue;
    const clean = { category: String(i.Category || i.category || '').slice(0, 30), filter: String(i.Filter || i.filter || '').slice(0, 40),
      summary: String(i.Summary || i.summary || '').slice(0, 200), detail: String(i.Detail || i.detail || '').slice(0, 300),
      since: num(i.Since ?? i.since), until: num(i.LastAt ?? i.last_at), count: num(i.Count ?? i.count), server: String(i.Server || i.server || '').slice(0, 120) };
    await run(env, 'UPDATE agents SET conn_issue=?, conn_issue_at=? WHERE id=?', JSON.stringify(clean), now(), agent.id);
  };
  const M = req.method;
  if (M === 'POST' && path === '/api/agent/hello') {
    const b = await body(req);
    await checkDup(b);
    await saveIssue(b);
    await run(env, 'UPDATE agents SET last_seen=?, hostname=?, version=?, last_ip=? WHERE id=?',
      now(), b.hostname, b.version, req.headers.get('cf-connecting-ip'), agent.id);
    const c = await first(env, 'SELECT name FROM customers WHERE id=?', agent.customer_id);
    const d = await first(env, 'SELECT company, phone FROM dealers WHERE id=?', agent.dealer_id);
    const owner = await first(env, `SELECT email FROM users WHERE dealer_id=? AND role='dealer' ORDER BY id LIMIT 1`, agent.dealer_id);
    const cust = await first(env, 'SELECT * FROM customers WHERE id=?', agent.customer_id);
    const reportUrl = cust ? `${url.origin}/r/${await ensureReportToken(env, cust)}` : '';
    return J({ ok: true, customer: c?.name, dealer: d?.company, dealer_phone: d?.phone, dealer_email: owner?.email, report_url: reportUrl, ...cfg });
  }
  if (M === 'GET' && path === '/api/agent/installer') {
    const r = await installerResponse(env, 'OmniPrint_Setup.exe');
    return r || err('installer not available', 503);
  }
  if (M === 'POST' && path === '/api/agent/heartbeat') {
    const b = await body(req);
    await saveIssue(b);
    await run(env, 'UPDATE agents SET last_seen=?, version=COALESCE(?,version) WHERE id=?', now(), b.version, agent.id);
    await run(env, `UPDATE alerts SET resolved_at=? WHERE agent_id=? AND code='agent_offline' AND resolved_at IS NULL`, now(), agent.id);
    return J({ ok: true, ...cfg });
  }
  if (M === 'POST' && path === '/api/agent/report') {
    const b = await body(req);
    if (!b.station) await checkDup(b);
    const r = await processReport(env, agent, b, 'agent');
    if (r.newAlerts.length) {
      const customer = await first(env, 'SELECT * FROM customers WHERE id=?', agent.customer_id);
      ctx.waitUntil(notifyAlerts(env, r.dealer, customer, r.newAlerts));
    }
    return J({ ok: true, walk: r.walk, ...cfg });
  }
  if (M === 'GET' && path === '/api/agent/profiles') {
    const rows = await all(env, 'SELECT name, match_vendor, match_model, oids FROM profiles');
    return J({ version: cfg.profiles_version, profiles: rows.map((r) => ({ ...r, oids: JSON.parse(r.oids) })) });
  }
  if (M === 'POST' && path === '/api/agent/walk') {
    const b = await body(req);
    const dev = await first(env, 'SELECT id FROM devices WHERE customer_id=? AND serial=?', agent.customer_id, cleanSerial(b));
    await run(env, 'INSERT INTO snmp_walks(dealer_id,device_id,manufacturer,model,data,created_at) VALUES(?,?,?,?,?,?)',
      agent.dealer_id, dev?.id, b.manufacturer || null, b.model || null, String(b.data || '').slice(0, 900000), now());
    if (dev) await run(env, 'UPDATE devices SET walk_req=0 WHERE id=?', dev.id);
    return J({ ok: true });
  }
  if (M === 'POST' && path === '/api/agent/email-report') {
    const owner = await first(env, `SELECT email FROM users WHERE dealer_id=? AND role='dealer' ORDER BY id LIMIT 1`, agent.dealer_id);
    const c = await first(env, 'SELECT * FROM customers WHERE id=?', agent.customer_id);
    const b = await body(req);
    if (b.devices) await processReport(env, agent, b, 'agent');
    const devs = await all(env, 'SELECT * FROM devices WHERE customer_id=? AND hidden=0', agent.customer_id);
    const rows = [['יצרן', 'דגם', 'מס׳ סידורי', 'IP', 'מונה כולל', 'שחור-לבן', 'צבע', 'A3', 'טונרים', 'עדכון אחרון']];
    for (const d of devs) {
      const sup = JSON.parse(d.supplies || '[]').filter((x) => TONER_TYPES.includes(+x.type)).map((x) => `${COLOR_HE[x.color] || x.name}:${x.pct ?? '?'}%`).join(' ');
      rows.push([d.manufacturer, d.model, d.serial, d.ip, d.total, d.bw, d.color, d.large, sup, new Date((d.last_seen || 0) * 1000).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem' })]);
    }
    await sendMail(env, { to: owner.email, subject: `דוח מונים – ${c.name}`,
      html: mailLayout('דוח מונים', `התקבל דוח מונים מהלקוח <b>${esc(c.name)}</b> (${devs.length} מכשירים).<br>הנתונים מצורפים כקובץ ומעודכנים גם בממשק.`),
      attachments: [{ name: `meters_${c.name}_${new Date().toISOString().slice(0, 10)}.csv`, type: 'text/csv; charset=utf-8', content: csv(rows) }] });
    return J({ ok: true, to: owner.email });
  }
  return err('not found', 404);
}

// ---------- setup page ----------
async function setupPage(req, env, url) {
  if (!env.SETUP_KEY) return html('<p dir="rtl">יש להגדיר משתנה SETUP_KEY ב-Worker</p>', 403);
  const exists = await first(env, `SELECT id FROM users WHERE role='super' LIMIT 1`);
  if (exists) return html('<p dir="rtl" style="font-family:Arial">מנהל ראשי כבר הוגדר. <a href="/">כניסה</a></p>', 403);
  if (req.method === 'POST') {
    const f = await req.formData();
    const ip = ipOf(req);
    if (await lockState(env, ['s:' + ip])) return html('<p dir="rtl">יותר מדי ניסיונות. נסה שוב בעוד 15 דקות.</p>', 429);
    if (!safeEqual(f.get('key'), env.SETUP_KEY)) { await registerFail(env, 's:' + ip, 5); return html('<p dir="rtl">מפתח שגוי</p>', 403); }
    const email = String(f.get('email') || '').trim().toLowerCase();
    const pass = String(f.get('password') || '');
    if (!validEmail(email) || pass.length < 8) return html('<p dir="rtl">מייל לא תקין או סיסמה קצרה מ-8 תווים</p>', 400);
    const { hash, salt } = await hashPass(pass);
    await run(env, `INSERT INTO users(email,name,pass_hash,pass_salt,role,email_verified,created_at) VALUES(?,?,?,?,'super',1,?)`, email, f.get('name'), hash, salt, now());
    await setSetting(env, 'app_url', url.origin);
    await seedProfiles(env);
    return Response.redirect(url.origin + '/#/login', 302);
  }
  return html(`<!doctype html><html dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>הגדרה ראשונית</title></head>
<body style="font-family:Arial;background:#f3f5f8"><form method="post" style="max-width:380px;margin:60px auto;background:#fff;padding:28px;border-radius:12px;display:grid;gap:12px">
<h2 style="margin:0">הגדרת מנהל ראשי</h2>
<input name="key" placeholder="SETUP_KEY" required><input name="name" placeholder="שם"><input name="email" type="email" placeholder="מייל" required>
<input name="password" type="password" placeholder="סיסמה (8+ תווים)" required><button style="padding:10px">צור מנהל ראשי</button></form></body></html>`);
}

async function seedProfiles(env) {
  const n = (await first(env, 'SELECT COUNT(*) n FROM profiles')).n;
  if (n) return;
  for (const p of DEFAULT_PROFILES) {
    await run(env, 'INSERT INTO profiles(name,match_vendor,match_model,oids,updated_at) VALUES(?,?,?,?,?)', p.name, p.match_vendor, p.match_model, JSON.stringify(p.oids), now());
  }
  await setSetting(env, 'profiles_version', String(now()));
}

// Vendor counter profiles. "verified": false = needs confirmation against a real device (snmpwalk).
const DEFAULT_PROFILES = [
  {
    name: 'HP (LaserJet/Color LaserJet)', match_vendor: '\\bhp\\b|hewlett', match_model: '',
    oids: { verified: false, counters: { bw: '1.3.6.1.4.1.11.2.3.9.4.2.1.4.1.2.6.0', color: '1.3.6.1.4.1.11.2.3.9.4.2.1.4.1.2.7.0' } },
  },
  {
    // verified on bizhub C658 (Dec 2026): table 18334.1.1.1.5.7.2.2.1.<col>.<function>.<color>,
    // col 2 = color mode (1 B&W, 2 color), col 5 = count, col 7 = large size; B&W summed here, color = total − B&W on the server
    name: 'Konica Minolta bizhub', match_vendor: 'konica|minolta', match_model: '',
    oids: {
      verified: true,
      counters: { total: '1.3.6.1.4.1.18334.1.1.1.5.7.2.1.1.0', large: '1.3.6.1.4.1.18334.1.1.1.5.7.2.1.2.0' },
      table: { name_col: '1.3.6.1.4.1.18334.1.1.1.5.7.2.2.1.2', value_col: '1.3.6.1.4.1.18334.1.1.1.5.7.2.2.1.5', rules: { bw: { match: '^1$', mode: 'sum' } } },
    },
  },
  {
    // verified on WorkForce Pro WF-C5790 (Dec 2026): 1248.1.2.2.27.1.1.3 = B&W pages, .4 = color pages (sum = prtMarkerLifeCount)
    name: 'Epson WorkForce / EcoTank', match_vendor: 'epson', match_model: '',
    oids: { verified: true, counters: { bw: '1.3.6.1.4.1.1248.1.2.2.27.1.1.3.1.1', color: '1.3.6.1.4.1.1248.1.2.2.27.1.1.4.1.1' } },
  },
  {
    name: 'Ricoh (טבלת מונים)', match_vendor: 'ricoh|savin|lanier|nashuatec', match_model: '',
    oids: {
      verified: false,
      table: {
        name_col: '1.3.6.1.4.1.367.3.2.1.2.19.5.1.5', value_col: '1.3.6.1.4.1.367.3.2.1.2.19.5.1.9',
        rules: {
          total: { match: 'machine total|^total$', mode: 'first' },
          bw: { match: '(copy|print).*(b&w|black ?& ?white|bk)', mode: 'sum' },
          color: { match: '(copy|print).*(full ?colou?r|two-?colou?r|single ?colou?r)', mode: 'sum' },
          large: { match: 'a3|dlt|large', mode: 'sum' },
        },
      },
    },
  },
];
