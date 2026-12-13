// OmniPrint by Mirotech Solutions — cloud Worker (API + dealer panel + agent endpoints)
// Bindings: DB (D1), optional FILES (R2, object "installer.exe")
// Variables: SETUP_KEY (secret, one-time admin setup)
const connect = (...a) => globalThis.__connect(...a);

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
const STATIC = {"/app.css":{"type":"text/css; charset=utf-8","body":":root{--bg:#F4F6FA;--card:#fff;--ink:#0F1B2D;--mut:#5B6B82;--line:#E3E8F1;--pri:#13294B;--pri2:#0B1C36;--link:#2563EB;--amber:#F2A900;--omni:#1D6FE0;--omni-dk:#4DA6FF;--print:#F7801A;--ok:#15803D;--warn:#B45309;--bad:#B91C1C;--side:#13294B;\n--c-black:#222;--c-cyan:#06b6d4;--c-magenta:#d6249f;--c-yellow:#eab308;--c-unknown:#94a3b8;--r:12px}\n*{box-sizing:border-box}\nhtml,body{margin:0;height:100%}\nbody{font-family:Heebo,\"Segoe UI\",Arial,sans-serif;background:var(--bg);color:var(--ink);font-size:15px;-webkit-font-smoothing:antialiased}\na{color:var(--link);text-decoration:none}\n.ic{flex-shrink:0;vertical-align:-3px}\n@font-face{font-family:OmniWM;src:url(/wm-700.ttf) format('truetype');font-weight:700;font-display:swap}\n.wm{font-family:OmniWM,Poppins,\"Segoe UI\",Arial,sans-serif;font-weight:700;letter-spacing:-.02em;line-height:1;white-space:nowrap}.wm .o{color:var(--omni)}.wm.dk .o{color:var(--omni-dk)}.wm .p{color:var(--print)}\nbutton,input,select,textarea{font:inherit}\n.boot{padding:40px;text-align:center;color:var(--mut)}\n/* layout */\n.shell{display:grid;grid-template-columns:240px 1fr;min-height:100vh}\n.side{background:var(--side);color:#C9D3E3;padding:22px 14px 12px;position:sticky;top:0;height:100vh;overflow:auto;display:flex;flex-direction:column;box-sizing:border-box}\n.brand{display:flex;align-items:center;gap:10px;padding:0 8px 22px}\n.brand small{display:block;font-size:11px;color:#8FA1BD;margin-top:3px}\n.nav{flex:1}\n.brand.dl{flex-direction:column;align-items:stretch;gap:8px}\n.brand.dl .dlogo{background:#fff;border-radius:12px;padding:10px;display:flex;align-items:center;justify-content:center;min-height:56px}\n.brand.dl .dlogo img{max-width:100%;max-height:64px;object-fit:contain}\n.brand.dl .pw{display:flex;align-items:center;justify-content:center;gap:6px;opacity:.85}\n.mlogo{max-height:30px;max-width:150px;background:#fff;border-radius:6px;padding:3px 6px}\n.logo-prev{width:220px;height:84px;border:1px dashed #C9D3E3;border-radius:12px;display:flex;align-items:center;justify-content:center;background:#fff;padding:8px;box-sizing:border-box}\n.logo-prev img{max-width:100%;max-height:100%;object-fit:contain}\n.nav a{display:flex;align-items:center;gap:12px;color:#C9D3E3;padding:9px 12px;border-radius:10px;margin:2px 0;font-size:15px}\n.nav a:hover{background:#1C3866;color:#fff}\n.nav a.on{background:#fff;color:var(--side);font-weight:700}\n.nav .sep{font-size:11px;color:#7F93B3;padding:16px 12px 4px;letter-spacing:.3px}\n.nav .badge{margin-inline-start:auto;background:var(--amber);color:var(--side);font-weight:700;border-radius:20px;font-size:12px;padding:1px 8px}\n.me{display:flex;align-items:center;gap:10px;padding:12px 8px 4px;border-top:1px solid #23406B;margin-top:12px}\n.me .av{width:36px;height:36px;border-radius:50%;background:var(--amber);color:var(--side);display:flex;align-items:center;justify-content:center;font-weight:800;flex-shrink:0}\n.me .who{flex:1;min-width:0;font-size:13px;line-height:1.3}.me .who b{display:block;color:#fff;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.me .who span{color:#8FA1BD}\n.me a{color:#8FA1BD;padding:8px;border-radius:8px;display:flex}.me a:hover{background:#1C3866;color:#fff}\n.main{padding:24px 30px;min-width:0}\n.top{display:flex;align-items:center;gap:12px;margin-bottom:18px;flex-wrap:wrap}\n.top h1{font-size:26px;font-weight:800;margin:0;flex:1}\n.top.center{flex-direction:column;align-items:center;text-align:center;gap:14px;margin-bottom:6px}\n.top.center h1{flex:none}\n.top.center .btns{display:flex;flex-wrap:nowrap;justify-content:center;gap:8px;width:100%}\n.top.center .btns .btn{white-space:nowrap;flex:0 1 auto;min-width:0}\n.sub-c{text-align:center;margin:0 0 6px;padding-bottom:14px;border-bottom:1px solid var(--line)}\n@media (max-width:480px){.top.center .btns .btn{padding:9px 11px;font-size:14px}.top.center h1{font-size:24px}}\n.mobbar{display:none}\n@media (max-width:860px){\n .shell{grid-template-columns:1fr}\n .side{position:fixed;inset:0 0 0 auto;width:250px;z-index:30;transform:translateX(100%);transition:.2s}\n .side.open{transform:none}\n .mobbar{display:flex;align-items:center;gap:10px;background:var(--side);color:#fff;padding:10px 14px;position:sticky;top:0;z-index:20}\n .mobbar button{background:none;border:0;color:#fff;display:flex;padding:6px}\n .main{padding:14px}\n}\n/* cards & grid */\n.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:18px 20px;margin-bottom:16px}\n.main{background:#fff}\n.main .card{background:transparent;border:0;border-radius:0;padding:22px 0;margin:0;border-bottom:1px solid var(--line)}\n.main .card:last-child{border-bottom:0}\n.main .card h2{flex-wrap:wrap;row-gap:8px}\n.main .kpi{border:0;background:#F6F8FB}\n.card h2{font-size:16px;font-weight:700;margin:0 0 14px;display:flex;align-items:center;gap:8px}\n.card h2 .sp{flex:1}\n.grid{display:grid;gap:14px}\n.g4{grid-template-columns:repeat(auto-fit,minmax(170px,1fr))}\n.g2{grid-template-columns:repeat(auto-fit,minmax(320px,1fr))}\n.kpi{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px 18px}\n.kpi .v{font-size:32px;font-weight:800;margin-top:2px}\n.kpi .l{color:var(--mut);font-size:13px}\n.kpi .s{font-size:12px;color:var(--mut);margin-top:4px}\n/* tables */\n.tw{overflow:auto}\ntable{width:100%;border-collapse:collapse}\nth,td{padding:9px 10px;text-align:right;border-bottom:1px solid var(--line);vertical-align:middle;white-space:nowrap}\nth{font-size:12px;color:var(--mut);font-weight:500;background:#fff;position:sticky;top:0}\ntd{border-bottom-color:#EEF2F7}\ntr.click{cursor:pointer}\ntr.click:hover td{background:#F5F8FD}\ntd.num,th.num{text-align:left;direction:ltr;font-variant-numeric:tabular-nums}\n.muted{color:var(--mut)}\n.small{font-size:12px}\n/* forms */\nlabel{display:block;font-size:13px;color:var(--mut);margin:0 0 4px}\ninput,select,textarea{width:100%;padding:10px 12px;border:1px solid #D3DBE7;border-radius:10px;background:#fff;color:var(--ink)}\ninput:focus,select:focus,textarea:focus{outline:3px solid #DCE6F7;border-color:var(--pri)}\ntextarea{min-height:90px;font-family:Consolas,monospace;direction:ltr;text-align:left}\n.f{margin-bottom:12px}\n.row{display:flex;gap:10px;align-items:end;flex-wrap:wrap}\n.row>*{flex:1;min-width:140px}\n.chk{display:flex;align-items:center;gap:8px;color:var(--ink);font-size:14px}\n.chk input{width:auto}\n.btn{display:inline-flex;align-items:center;gap:6px;padding:10px 18px;border-radius:10px;border:1px solid transparent;background:var(--pri);color:#fff;cursor:pointer;font-weight:700;white-space:nowrap;min-height:42px;box-sizing:border-box}\n.btn:hover{background:var(--pri2)}\n.btn.sec{background:#fff;color:var(--ink);border-color:#D3DBE7;font-weight:500}\n.btn.sec:hover{background:#F4F6FA}\n.btn.bad{background:#fff;color:var(--bad);border-color:#F3C3C3;font-weight:500}\n.btn.sm{padding:5px 12px;font-size:13px;min-height:32px}\n.btn.wa{background:#25d366}\n.btn:disabled{opacity:.5;cursor:default}\n.btns{display:flex;gap:8px;flex-wrap:wrap}\ntd .btns{flex-wrap:nowrap}\n/* status */\n.dot{display:inline-block;width:10px;height:10px;border-radius:50%;background:var(--c-unknown);vertical-align:middle}\n.dot.ok{background:#16A34A;box-shadow:0 0 0 3px #dcfce7}\n.dot.bad{background:var(--bad);box-shadow:0 0 0 3px #fee2e2}\n.dot.off{background:#a3adb9}\n.tag{display:inline-block;padding:3px 10px;border-radius:20px;font-size:12px;font-weight:700;background:#EEF1F5;color:#3D4A5C}\n.tag.critical{background:#FEE2E2;color:#991B1B}\n.tag.warning{background:#FEF3C7;color:#92400E}\n.tag.info{background:#e0f2fe;color:#075985}\n.tag.ok{background:#dcfce7;color:#166534}\n.tag.blue{background:#dbeafe;color:#1e40af}\n/* toner */\n.toners{display:flex;gap:6px;align-items:end}\n.tn{width:12px;height:28px;border-radius:3px;background:#EDF1F6;position:relative;overflow:hidden}\n.tn i{position:absolute;bottom:0;left:0;right:0;display:block}\n.tn.low{box-shadow:0 0 0 2px #FCA5A5}\n.tbar{display:flex;align-items:center;gap:10px;margin:8px 0}\n.tbar .name{width:120px;font-size:13px}\n.sup-h{font-size:12px;font-weight:700;color:var(--mut);margin:14px 0 6px}.sup-h:first-child{margin-top:0}\n.walkreq{display:flex;gap:10px;align-items:center;margin-top:14px;flex-wrap:wrap}\n.tbar .bar{flex:1;height:14px;border-radius:7px;background:#eef1f5;overflow:hidden}\n.tbar .bar i{display:block;height:100%}\n.tbar .pct{width:110px;font-size:13px;text-align:left;direction:ltr}\n/* auth */\n.auth{max-width:420px;margin:7vh auto;padding:0 16px}\n.auth .card{padding:28px;border-radius:16px;box-shadow:0 10px 30px rgba(19,41,75,.06)}\n.auth h1{font-size:22px;font-weight:800;margin:0 0 4px;text-align:center}\n.auth h1+p{text-align:center}\n.auth .logo{display:flex;align-items:center;justify-content:center;gap:12px;margin-bottom:22px}\n.auth .logo small{display:block;font-size:12px;color:var(--mut);margin-top:4px;text-align:left}\n.links{display:flex;justify-content:space-between;margin-top:14px;font-size:14px}\n/* misc */\n#toast{position:fixed;bottom:20px;left:50%;transform:translateX(-50%);z-index:100;display:grid;gap:8px}\n#toast div{background:#13294B;color:#fff;padding:11px 18px;border-radius:10px;box-shadow:0 6px 20px rgba(0,0,0,.2);font-size:14px}\n#toast div.e{background:var(--bad)}\n.modal-bg{position:fixed;inset:0;background:rgba(15,23,42,.45);display:flex;align-items:flex-start;justify-content:center;z-index:50;padding:6vh 12px;overflow:auto}\n.modal{background:#fff;border-radius:14px;width:100%;max-width:520px;padding:22px}\n.modal h3{margin:0 0 14px;font-size:18px}\n.modal .foot{display:flex;gap:8px;justify-content:flex-start;margin-top:16px}\n.empty{text-align:center;color:var(--mut);padding:26px}\n.banner{background:#FFF8E6;border:1px solid #F7D27A;color:#7A4B00;border-radius:12px;padding:11px 14px;margin-bottom:14px;display:flex;gap:10px;align-items:center}\n.banner.blue{background:#eff6ff;border-color:#bfdbfe;color:#1e40af}\n.code{font-family:Consolas,monospace;direction:ltr;background:#f3f5f8;padding:2px 6px;border-radius:5px;font-size:13px}\n.chart{width:100%;height:auto;display:block}\n.hbar{display:flex;align-items:center;gap:8px;margin:6px 0;font-size:13px}\n.hbar .n{width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}\n.hbar .b{flex:1;background:#eef1f5;border-radius:6px;height:18px;overflow:hidden}\n.hbar .b i{display:block;height:100%;background:var(--pri);border-radius:6px}\n.hbar:first-of-type .b i{background:var(--amber)}\n.hbar .v{width:80px;text-align:left;direction:ltr;font-variant-numeric:tabular-nums}\n.delta{color:#15803D;font-weight:700}\n.drop{border:2px dashed #C9D3E3;border-radius:14px;padding:30px;text-align:center;color:var(--mut);cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:8px}\n.drop.over{border-color:var(--pri);background:#f0f6ff}\n@media print{.side,.mobbar,.top .btns,.noprint{display:none!important}.shell{display:block}.card{border:0}}\n\n.main .card.callc{padding-inline-start:14px}\n.cphotos{display:inline-flex;gap:8px;flex-wrap:wrap;margin:6px 0}.cphotos img{width:84px;height:84px;object-fit:cover;border-radius:10px;border:1px solid var(--line);display:block}\n\n/* customers list toolbar */\n.listbar{display:flex;gap:12px;align-items:flex-end;flex-wrap:wrap;margin-bottom:6px}.listbar .f{margin:0}.listbar .f:first-child{flex:1;max-width:320px}.sortf{display:flex;align-items:center;gap:8px}.sortf label{margin:0;white-space:nowrap}\n/* new service-call banner */\n#cbanners{position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:300;display:flex;flex-direction:column;gap:10px;width:min(560px,calc(100% - 24px))}\n.cbanner{display:flex;align-items:center;gap:12px;background:#13294B;color:#fff;border-radius:14px;padding:12px 14px;box-shadow:0 12px 32px rgba(15,27,45,.35);border-bottom:4px solid #F7801A;animation:cbin .35s ease-out}\n.cbanner .ci{width:40px;height:40px;border-radius:50%;background:#F7801A;display:grid;place-items:center;flex:none;color:#13294B}\n.cbanner .ct{flex:1;min-width:0;display:flex;flex-direction:column}.cbanner .ct b{font-size:15px}.cbanner .ct span{font-size:13px;color:#C9D3E3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n.cbanner .btn{background:#F7801A;color:#13294B;border:0}.cbanner .x{background:none;border:0;color:#C9D3E3;font-size:22px;cursor:pointer;padding:0 4px;line-height:1}\n@keyframes cbin{from{transform:translateY(-20px);opacity:0}to{transform:none;opacity:1}}\n@media (prefers-reduced-motion:reduce){.cbanner{animation:none}}\n/* count on the mobile menu button */\n#mb{position:relative}.mbadge{position:absolute;top:-4px;left:-6px;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:#F7801A;color:#13294B;font-size:11px;font-weight:800;display:grid;place-items:center}\n\n/* product admin viewing a dealer */\n.viewas{margin:0 6px 12px;padding:10px 12px;border-radius:12px;background:#1C3866;border:1px solid #2C4C80;color:#cfe0ff;font-size:12px;display:flex;flex-direction:column;gap:4px}\n.viewas b{color:#fff;font-size:14px}\n.viewas button{margin-top:6px;background:#F28C28;color:#fff;border:0;border-radius:8px;padding:7px 10px;font:inherit;font-weight:600;cursor:pointer;display:flex;align-items:center;gap:6px;justify-content:center}\n.viewas button:hover{background:#e07b17}\ntr.click{cursor:pointer}\ntr.click:hover td{background:#F3F7FD}\n\n/* install-as-app bar */\n#instbar{position:fixed;z-index:60;bottom:18px;left:50%;transform:translateX(-50%);width:min(560px,calc(100% - 24px));display:flex;align-items:center;gap:12px;\n  background:#fff;border-radius:16px;padding:12px 14px;box-shadow:0 10px 34px rgba(15,35,70,.22);border:1px solid #E3EAF4;animation:ibin .35s ease-out}\n#instbar .ib-ic{flex:none;display:flex}\n#instbar .ib-t{flex:1;display:flex;flex-direction:column;gap:2px;font-size:13px;color:#4A5B76;line-height:1.4}\n#instbar .ib-t b{color:#12233F;font-size:14px}\n#instbar .btn{flex:none;padding:8px 14px}\n@keyframes ibin{from{opacity:0;transform:translate(-50%,16px)}to{opacity:1;transform:translate(-50%,0)}}\n@media (max-width:760px){#instbar{flex-wrap:wrap;bottom:10px}#instbar .ib-t{min-width:calc(100% - 60px)}#instbar .btn{flex:1}}\n.nkinds{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:4px 16px}\n"},"/app.js":{"type":"application/javascript; charset=utf-8","body":"/* OmniPrint by Mirotech Solutions – dealer panel */\n(() => {\n'use strict';\nconst $ = (s, el = document) => el.querySelector(s);\nconst $$ = (s, el = document) => [...el.querySelectorAll(s)];\nconst esc = (s) => String(s ?? '').replace(/[&<>\"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;', \"'\": '&#39;' })[c]);\nconst fmt = (n) => (n === null || n === undefined || n === '' ? '—' : Number(n).toLocaleString('he-IL'));\nconst DAY = 86400;\nconst nowS = () => Math.floor(Date.now() / 1000);\nconst dt = (t) => (t ? new Date(t * 1000).toLocaleString('he-IL', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');\nconst dd = (t) => (t ? new Date(t * 1000).toLocaleDateString('he-IL') : '—');\nconst ago = (t) => {\n  if (!t) return 'אף פעם';\n  const s = nowS() - t;\n  if (s < 90) return 'עכשיו';\n  if (s < 3600) return `לפני ${Math.round(s / 60)} דק׳`;\n  if (s < DAY) return `לפני ${Math.round(s / 3600)} שע׳`;\n  return `לפני ${Math.round(s / DAY)} ימים`;\n};\nconst COLOR_HE = { black: 'שחור', cyan: 'ציאן', magenta: 'מג׳נטה', yellow: 'צהוב', unknown: 'טונר' };\nconst TONER = [3, 5, 6, 21];\nconst SUP_HE = { 3: 'טונר', 4: 'מיכל טונר פסולת', 5: 'דיו', 6: 'מחסנית דיו', 9: 'תוף', 10: 'דבלופר', 11: 'שמן Fuser', 15: 'יחידת קיבוע (Fuser)', 16: 'חוט קורונה', 17: 'פתילת שמן', 18: 'יחידת ניקוי', 19: 'רפידת ניקוי Fuser', 20: 'יחידת העברה', 21: 'מחסנית טונר', 22: 'יחידת שמן Fuser', 29: 'סיכות' };\nconst SEV_HE = { critical: 'קריטי', warning: 'אזהרה', info: 'מידע' };\nconst ROLE_HE = { super: 'מנהל ראשי', dealer: 'משכיר', tech: 'טכנאי' };\nconst PLAN_HE = { trial: 'ניסיון', monthly: 'חודשי', yearly: 'שנתי', free: 'חינם', admin: 'מנהל' };\n\n// QR-BEGIN — minimal QR encoder (byte mode, ECC level M, versions 1-10) → SVG\nconst qrSvg = (() => {\n  const ECC_LEN = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];\n  const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];\n  const rawModules = (v) => {\n    let r = (16 * v + 128) * v + 64;\n    if (v >= 2) { const n = Math.floor(v / 7) + 2; r -= (25 * n - 10) * n - 55; if (v >= 7) r -= 36; }\n    return r;\n  };\n  const dataCodewords = (v) => Math.floor(rawModules(v) / 8) - ECC_LEN[v] * BLOCKS[v];\n  const gfMul = (x, y) => { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x; } return z & 255; };\n  const rsDivisor = (deg) => {\n    const r = new Array(deg).fill(0); r[deg - 1] = 1; let root = 1;\n    for (let i = 0; i < deg; i++) {\n      for (let j = 0; j < deg; j++) { r[j] = gfMul(r[j], root); if (j + 1 < deg) r[j] ^= r[j + 1]; }\n      root = gfMul(root, 2);\n    }\n    return r;\n  };\n  const rsRemainder = (data, div) => {\n    const r = div.map(() => 0);\n    for (const b of data) { const f = b ^ r.shift(); r.push(0); div.forEach((c, i) => (r[i] ^= gfMul(c, f))); }\n    return r;\n  };\n  const alignPos = (v, size) => {\n    if (v === 1) return [];\n    const n = Math.floor(v / 7) + 2;\n    const step = Math.ceil((v * 4 + 4) / (n * 2 - 2)) * 2;\n    const res = [6];\n    for (let p = size - 7; res.length < n; p -= step) res.splice(1, 0, p);\n    return res;\n  };\n  return function (text, scale = 5) {\n    const bytes = [...new TextEncoder().encode(text)];\n    let ver = 1;\n    for (; ver <= 10; ver++) if (4 + (ver < 10 ? 8 : 16) + bytes.length * 8 <= dataCodewords(ver) * 8) break;\n    if (ver > 10) throw new Error('QR: text too long');\n    // bit stream\n    const bits = [];\n    const put = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };\n    put(4, 4); put(bytes.length, ver < 10 ? 8 : 16); bytes.forEach((b) => put(b, 8));\n    const cap = dataCodewords(ver) * 8;\n    put(0, Math.min(4, cap - bits.length));\n    while (bits.length % 8) bits.push(0);\n    for (let pad = 0xec; bits.length < cap; pad ^= 0xec ^ 0x11) put(pad, 8);\n    const data = [];\n    for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));\n    // blocks + ECC + interleave\n    const nb = BLOCKS[ver], el = ECC_LEN[ver], raw = Math.floor(rawModules(ver) / 8);\n    const nShort = nb - (raw % nb), shortLen = Math.floor(raw / nb), div = rsDivisor(el);\n    const blocks = [];\n    for (let i = 0, k = 0; i < nb; i++) {\n      const dat = data.slice(k, k + shortLen - el + (i < nShort ? 0 : 1)); k += dat.length;\n      const ecc = rsRemainder(dat, div);\n      if (i < nShort) dat.push(0);\n      blocks.push(dat.concat(ecc));\n    }\n    const cw = [];\n    for (let i = 0; i < blocks[0].length; i++) blocks.forEach((b, j) => { if (i !== shortLen - el || j >= nShort) cw.push(b[i]); });\n    // matrix\n    const size = ver * 4 + 17;\n    const M = Array.from({ length: size }, () => new Array(size).fill(false));\n    const F = Array.from({ length: size }, () => new Array(size).fill(false));\n    const set = (x, y, d) => { M[y][x] = d; F[y][x] = true; };\n    for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }\n    const finder = (cx, cy) => {\n      for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {\n        const x = cx + dx, y = cy + dy, d = Math.max(Math.abs(dx), Math.abs(dy));\n        if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, d !== 2 && d !== 4);\n      }\n    };\n    finder(3, 3); finder(size - 4, 3); finder(3, size - 4);\n    const ap = alignPos(ver, size), last = ap.length - 1;\n    ap.forEach((a, i) => ap.forEach((b, j) => {\n      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;\n      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(a + dx, b + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);\n    }));\n    const drawFormat = (mask) => {\n      const d = (0 << 3) | mask; let rem = d;\n      for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);\n      const b = ((d << 10) | rem) ^ 0x5412, g = (i) => ((b >>> i) & 1) === 1;\n      for (let i = 0; i <= 5; i++) set(8, i, g(i));\n      set(8, 7, g(6)); set(8, 8, g(7)); set(7, 8, g(8));\n      for (let i = 9; i < 15; i++) set(14 - i, 8, g(i));\n      for (let i = 0; i < 8; i++) set(size - 1 - i, 8, g(i));\n      for (let i = 8; i < 15; i++) set(8, size - 15 + i, g(i));\n      set(8, size - 8, true);\n    };\n    drawFormat(0);\n    if (ver >= 7) {\n      let rem = ver;\n      for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);\n      const b = (ver << 12) | rem;\n      for (let i = 0; i < 18; i++) { const bit = ((b >>> i) & 1) === 1, a = size - 11 + (i % 3), c = Math.floor(i / 3); set(a, c, bit); set(c, a, bit); }\n    }\n    let i = 0;\n    for (let right = size - 1; right >= 1; right -= 2) {\n      if (right === 6) right = 5;\n      for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) {\n        const x = right - j, up = ((right + 1) & 2) === 0, y = up ? size - 1 - vert : vert;\n        if (!F[y][x] && i < cw.length * 8) { M[y][x] = ((cw[i >>> 3] >>> (7 - (i & 7))) & 1) === 1; i++; }\n      }\n    }\n    const maskFn = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,\n      (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,\n      (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0];\n    const applyMask = (m) => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!F[y][x] && maskFn[m](x, y)) M[y][x] = !M[y][x]; };\n    const penalty = () => {\n      let p = 0, dark = 0;\n      for (let a = 0; a < size; a++) {\n        let rr = 1, rc = 1;\n        for (let b = 1; b < size; b++) {\n          if (M[a][b] === M[a][b - 1]) { rr++; if (rr === 5) p += 3; else if (rr > 5) p++; } else rr = 1;\n          if (M[b][a] === M[b - 1][a]) { rc++; if (rc === 5) p += 3; else if (rc > 5) p++; } else rc = 1;\n        }\n      }\n      for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) { const c = M[y][x]; if (c === M[y][x + 1] && c === M[y + 1][x] && c === M[y + 1][x + 1]) p += 3; }\n      M.forEach((r) => r.forEach((c) => (dark += c ? 1 : 0)));\n      return p + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;\n    };\n    let best = 0, bestP = Infinity;\n    for (let m = 0; m < 8; m++) { applyMask(m); drawFormat(m); const p = penalty(); if (p < bestP) { bestP = p; best = m; } applyMask(m); }\n    applyMask(best); drawFormat(best);\n    const q = 4, dim = (size + q * 2) * scale;\n    let path = '';\n    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (M[y][x]) path += `M${(x + q) * scale},${(y + q) * scale}h${scale}v${scale}h-${scale}z`;\n    return `<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 ${dim} ${dim}\" width=\"${dim}\" height=\"${dim}\" shape-rendering=\"crispEdges\"><rect width=\"100%\" height=\"100%\" fill=\"#fff\"/><path d=\"${path}\" fill=\"#000\"/></svg>`;\n  };\n})();\n// QR-END\n\n\n// ---------- icons & logo ----------\nconst ICONS = {\n  dash: 'M3 13h8V3H3zM13 21h8v-6h-8zM13 3v8h8V3zM3 21h8v-4H3z', customers: 'M3 21V7l9-4 9 4v14M9 21v-6h6v6',\n  devices: 'M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v7H6z',\n  calls: 'M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.5-2.5z',\n  alerts: 'M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0',\n  reads: 'M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 5a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2 2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2M9 13h6M9 17h4',\n  reports: 'M3 3v18h18M7 15l4-4 3 3 5-6', import: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',\n  team: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM23 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8',\n  audit: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z', settings: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',\n  billing: 'M1 4h22v16H1zM1 10h22', dealers: 'M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8zM7 7h.01',\n  system: 'M2 3h20v14H2zM8 21h8M12 17v4', profiles: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01', walks: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3',\n  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9', menu: 'M3 6h18M3 12h18M3 18h18',\n  pin: 'M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0zM12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',\n  phone: 'M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z',\n  note: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M16 13H8M16 17H8', user: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',\n  lock: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4', check: 'M20 6L9 17l-5-5', hand: 'M18 11V6a2 2 0 0 0-4 0M14 10V4a2 2 0 0 0-4 0v2M10 10.5V6a2 2 0 0 0-4 0v8M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-6-2.4l-3.6-3.6a2 2 0 0 1 2.8-2.8L7 15',\n  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6', mobile: 'M5 2h14v20H5zM12 18h.01', mail: 'M4 4h16v16H4zM22 6l-10 7L2 6',\n};\nconst I = (name, size = 18) => `<svg class=\"ic\" width=\"${size}\" height=\"${size}\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"${ICONS[name] || ''}\"/></svg>`;\n// OmniPrint icon (printer, blue → orange). bg = optional rounded tile behind it (for light backgrounds).\nlet _logoN = 0;\nconst LOGO_ICON = (size = 40, bg = null) => { const n = ++_logoN; const icon = `<defs><linearGradient id=\"bg${n}\" x1=\"36\" y1=\"80\" x2=\"220\" y2=\"216\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0%\" stop-color=\"#3898FF\"/><stop offset=\"48%\" stop-color=\"#3898FF\"/><stop offset=\"52%\" stop-color=\"#F9841A\"/><stop offset=\"100%\" stop-color=\"#F9841A\"/></linearGradient><linearGradient id=\"tg${n}\" x1=\"64\" y1=\"156\" x2=\"192\" y2=\"220\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0%\" stop-color=\"#3898FF\"/><stop offset=\"48%\" stop-color=\"#3898FF\"/><stop offset=\"52%\" stop-color=\"#F9841A\"/><stop offset=\"100%\" stop-color=\"#F9841A\"/></linearGradient></defs><path d=\"M74 36 H158 L182 60 V86 H74 Z\" fill=\"#FFFFFF\"/><path d=\"M158 36 V60 H182 Z\" fill=\"#C4D4E6\"/><path d=\"M56 86 H200 C211.046 86 220 94.9543 220 106 V158 C220 169.046 211.046 178 200 178 H186 V164 H200 C203.314 164 206 161.314 206 158 V106 C206 102.686 203.314 100 200 100 H56 C52.6863 100 50 102.686 50 106 V158 C50 161.314 52.6863 164 56 164 H70 V178 H56 C44.9543 178 36 169.046 36 158 V106 C36 94.9543 44.9543 86 56 86 Z\" fill=\"url(#bg${n})\"/><path d=\"M52 72 H74 V86 H44 V80 C44 75.5817 47.5817 72 52 72 Z\" fill=\"#3898FF\"/><path d=\"M182 72 H204 C208.418 72 212 75.5817 212 80 V86 H182 V72 Z\" fill=\"#F9841A\"/><rect x=\"36\" y=\"114\" width=\"68\" height=\"9\" rx=\"2\" fill=\"#FFFFFF\"/><circle cx=\"192\" cy=\"118.5\" r=\"7.5\" fill=\"#F9841A\"/><rect x=\"64\" y=\"144\" width=\"128\" height=\"8\" rx=\"4\" fill=\"url(#bg${n})\"/><path d=\"M76 152 H180 L190 214 H66 L76 152 Z\" fill=\"#FFFFFF\"/><path d=\"M76 152 H180 L190 214 H66 L76 152 Z\" stroke=\"url(#tg${n})\" stroke-width=\"10\" stroke-linejoin=\"round\"/><rect x=\"92\" y=\"172\" width=\"52\" height=\"7\" rx=\"3.5\" fill=\"#132644\"/><rect x=\"90\" y=\"190\" width=\"76\" height=\"7\" rx=\"3.5\" fill=\"#132644\"/>`;\n  return `<svg width=\"${size}\" height=\"${size}\" viewBox=\"0 0 256 256\" aria-hidden=\"true\">${bg ? `<rect width=\"256\" height=\"256\" rx=\"60\" fill=\"${bg}\"/><g transform=\"translate(22 22) scale(.83)\">${icon}</g>` : icon}</svg>`; };\n// OmniPrint wordmark: \"Omni\" blue, \"Print\" orange. On dark backgrounds the blue is lighter for contrast.\nconst WORDMARK = (color = '#13294B', size = 19) => `<span class=\"wm${/^#(fff|ffffff|c9d3e3)$/i.test(color) ? ' dk' : ''}\" dir=\"ltr\" style=\"font-size:${size}px\"><span class=\"o\">Omni</span><span class=\"p\">Print</span></span>`;\n\nlet ME = null;\nlet DEALERS = [];\nlet curDealer = localStorage.getItem('dealer') || '';\n\n// ---------- api ----------\nasync function api(path, opts = {}) {\n  let p = path;\n  if (ME && ME.user.role === 'super' && curDealer && !p.startsWith('/api/admin') && !p.startsWith('/api/auth')) {\n    p += (p.includes('?') ? '&' : '?') + 'dealer=' + curDealer;\n  }\n  const o = { method: opts.method || 'GET', headers: {}, credentials: 'same-origin' };\n  if (opts.body !== undefined) {\n    if (typeof opts.body === 'string') { o.body = opts.body; o.headers['content-type'] = 'text/plain'; }\n    else { o.body = JSON.stringify(opts.body); o.headers['content-type'] = 'application/json'; }\n  }\n  const r = await fetch(p, o);\n  let j = {};\n  try { j = await r.json(); } catch {}\n  if (r.status === 401 && !path.startsWith('/api/auth')) { ME = null; go('/login'); throw new Error('נדרשת התחברות'); }\n  if (r.status === 402) { renderExpired(j.license); throw new Error(j.error); }\n  if (r.status === 403 && j.need_2fa_setup) { if (parseHash().path !== '/settings') { toast(j.error, true); go('/settings'); } throw new Error(j.error); }\n  if (!r.ok) { const e = new Error(j.error || 'שגיאה'); e.data = j; throw e; }\n  return j;\n}\nfunction toast(msg, isErr) {\n  const d = document.createElement('div');\n  d.textContent = msg;\n  if (isErr) d.className = 'e';\n  $('#toast').appendChild(d);\n  setTimeout(() => d.remove(), isErr ? 6000 : 3500);\n}\nconst fail = (e) => toast(e.message || String(e), true);\n\nfunction modal(title, inner, onOk, okText = 'שמירה') {\n  const bg = document.createElement('div');\n  bg.className = 'modal-bg';\n  bg.innerHTML = `<div class=\"modal\"><h3>${esc(title)}</h3><div class=\"mb\">${inner}</div>\n    <div class=\"foot\">${onOk ? `<button class=\"btn ok\">${esc(okText)}</button>` : ''}<button class=\"btn sec cancel\">${onOk ? 'ביטול' : 'סגירה'}</button></div></div>`;\n  document.body.appendChild(bg);\n  const close = () => bg.remove();\n  bg.addEventListener('click', (e) => { if (e.target === bg) close(); });\n  $('.foot .cancel', bg).onclick = close;\n  if (onOk) {\n    $('.foot .ok', bg).onclick = async () => {\n      const b = $('.foot .ok', bg);\n      b.disabled = true;\n      try { if ((await onOk(bg)) !== false) close(); } catch (e) { fail(e); } finally { b.disabled = false; }\n    };\n  }\n  const f = $('input,select,textarea', bg);\n  if (f) f.focus();\n  return bg;\n}\nconst confirmBox = (text, okText = 'אישור') => new Promise((res) => {\n  const m = modal('אישור', `<p>${esc(text)}</p>`, () => { res(true); }, okText);\n  $('.cancel', m).addEventListener('click', () => res(false));\n});\nconst val = (root, name) => { const el = $(`[name=\"${name}\"]`, root); return el ? (el.type === 'checkbox' ? el.checked : el.value.trim()) : undefined; };\nconst form = (root) => { const o = {}; $$('[name]', root).forEach((el) => { o[el.name] = el.type === 'checkbox' ? el.checked : el.value.trim(); }); return o; };\n\n// ---------- router ----------\nfunction go(p) { if (location.hash !== '#' + p) location.hash = '#' + p; else route(); }\nfunction parseHash() {\n  const h = location.hash.slice(1) || '/';\n  const [path, qs] = h.split('?');\n  return { path, q: new URLSearchParams(qs || '') };\n}\nconst ROUTES = [];\nconst on = (re, fn, opts = {}) => ROUTES.push({ re, fn, ...opts });\nasync function route() {\n  const { path, q } = parseHash();\n  for (const r of ROUTES) {\n    const m = path.match(r.re);\n    if (!m) continue;\n    if (r.public) return r.fn(m, q);\n    if (!ME) {\n      try { ME = await api('/api/me'); } catch { return go('/login'); }\n      if (ME.user.role === 'super') {\n        try { DEALERS = (await api('/api/admin/dealers')).dealers; } catch {}\n      }\n    }\n    if (r.role && !r.role.includes(ME.user.role)) return go('/');\n    // product admin: the main view is dealers only; customers/calls of a dealer only after choosing him\n    if (ME.user.role === 'super' && !curDealer && !/^\\/(admin|settings|audit)/.test(path)) return go('/admin/dealers');\n    shell(r.nav || '');\n    const main = $('#main');\n    main.innerHTML = '<div class=\"boot\">טוען…</div>';\n    try { await r.fn(m, q, main); } catch (e) { if (e.message !== 'נדרשת התחברות') main.innerHTML = `<div class=\"card empty\">${esc(e.message)}</div>`; }\n    return;\n  }\n  go('/');\n}\nwindow.addEventListener('hashchange', route);\n\n// ---------- shell ----------\nfunction shell(active) {\n  if (!$('.shell')) {\n    const u = ME.user;\n    const isSuper = u.role === 'super';\n    const navItem = (k, href, icon, text) => `<a href=\"#${href}\" data-k=\"${k}\">${I(icon)}<span>${text}</span></a>`;\n    const initials = (u.name || u.email).trim().split(/\\s+/).map((w) => w[0]).slice(0, 2).join('');\n    $('#app').innerHTML = `\n    <div class=\"mobbar\"><button id=\"mb\" aria-label=\"תפריט\">${I('menu', 22)}<span id=\"mbadge\" class=\"mbadge\" hidden></span></button>${ME.dealer && ME.dealer.has_logo ? `<img class=\"mlogo\" src=\"/logo/${ME.dealer.id}?v=${ME.dealer.logo_ver || 0}\" alt=\"${esc(ME.dealer.company)}\">` : LOGO_ICON(30) + WORDMARK('#FFFFFF', 17)}</div>\n    <div class=\"shell\">\n      <aside class=\"side\" id=\"side\">\n        ${ME.dealer && ME.dealer.has_logo\n          ? `<div class=\"brand dl\"><div class=\"dlogo\"><img src=\"/logo/${ME.dealer.id}?v=${ME.dealer.logo_ver || 0}\" alt=\"${esc(ME.dealer.company)}\"></div><div class=\"pw\" dir=\"ltr\">${LOGO_ICON(16)}${WORDMARK('#C9D3E3', 11)}</div></div>`\n          : `<div class=\"brand\">${LOGO_ICON(40)}<div>${WORDMARK('#FFFFFF', 19)}<small dir=\"ltr\">by Mirotech Solutions</small></div></div>`}\n        ${isSuper && curDealer ? `<div class=\"viewas\"><span>צפייה במשכיר</span><b>${esc((DEALERS.find((d) => String(d.id) === curDealer) || {}).company || '')}</b>\n          <button type=\"button\" id=\"exitdealer\">${I('dealers', 14)} חזרה לניהול המשכירים</button></div>` : ''}\n        <nav class=\"nav\">\n          ${isSuper && !curDealer ? `\n            ${navItem('a-dealers', '/admin/dealers', 'dealers', 'משכירים')}\n            ${navItem('a-settings', '/admin/settings', 'system', 'SMTP · סליקה · מערכת')}\n            ${navItem('a-profiles', '/admin/profiles', 'profiles', 'פרופילי יצרנים')}\n            ${navItem('a-walks', '/admin/walks', 'walks', 'סריקות SNMP')}\n            <div class=\"sep\">חשבון</div>\n            ${navItem('audit', '/audit', 'audit', 'יומן פעולות')}\n            ${navItem('settings', '/settings', 'settings', 'הגדרות')}` : `\n          ${navItem('dash', '/', 'dash', 'לוח בקרה')}\n          ${navItem('customers', '/customers', 'customers', 'לקוחות')}\n          ${navItem('devices', '/devices', 'devices', 'מכשירים')}\n          ${navItem('calls', '/calls', 'calls', u.role === 'tech' ? 'הקריאות שלי' : 'קריאות שירות')}\n          ${navItem('alerts', '/alerts', 'alerts', 'התרעות')}\n          ${navItem('reads', '/reads', 'reads', 'קריאות מונה')}\n          ${navItem('reports', '/reports', 'reports', 'דוחות שימוש')}\n          ${navItem('import', '/import', 'import', 'ייבוא קובץ אופליין')}\n          <div class=\"sep\">חשבון</div>\n          ${u.role !== 'tech' ? navItem('team', '/team', 'team', 'צוות וטכנאים') : ''}\n          ${u.role !== 'tech' ? navItem('audit', '/audit', 'audit', 'יומן פעולות') : ''}\n          ${navItem('settings', '/settings', 'settings', 'הגדרות')}\n          ${u.role === 'dealer' ? navItem('billing', '/billing', 'billing', 'מנוי ותשלום') : ''}\n          `}\n        </nav>\n        <div class=\"me\"><div class=\"av\">${esc(initials)}</div><div class=\"who\"><b>${esc(u.name || u.email)}</b><span>${ROLE_HE[u.role]}</span></div>\n          <a href=\"#\" id=\"logout\" aria-label=\"יציאה\" title=\"יציאה\">${I('logout')}</a></div>\n      </aside>\n      <main class=\"main\"><div id=\"secb\"></div><div id=\"main\"></div></main>\n    </div>`;\n    $('#logout').onclick = async (e) => { e.preventDefault(); await api('/api/auth/logout', { method: 'POST' }).catch(() => {}); ME = null; go('/login'); };\n    $('#mb').onclick = () => $('#side').classList.toggle('open');\n    const ex = $('#exitdealer');\n    if (ex) ex.onclick = () => { curDealer = ''; localStorage.setItem('dealer', ''); $('#app').innerHTML = ''; knownCalls = null; go('/admin/dealers'); };\n    if (ME.license && ME.license.plan === 'trial' && ME.license.days <= 7) {\n      setTimeout(() => toast(`נותרו ${ME.license.days} ימים לתקופת הניסיון`), 500);\n    }\n  }\n  $$('.nav a[data-k]').forEach((a) => a.classList.toggle('on', a.dataset.k === active));\n  $('#side').classList.remove('open');\n  $('#secb').innerHTML = ME.user.role === 'super' && !ME.user.totp\n    ? '<div class=\"banner\">' + I('lock') + ' חובה להפעיל אימות דו-שלבי לחשבון המנהל הראשי. עד אז ניהול המערכת חסום. <a href=\"#/settings\">להפעלה</a></div>' : '';\n  refreshCallsBadge();\n  setTimeout(maybeInstallBar, 1500);\n}\n// Open service calls: badge in the menu, count in the tab title and on the installed app icon,\n// and a banner on screen when a new call comes in (checked every 30 seconds while the panel is open).\nlet knownCalls = null, callsTimer = null;\nasync function refreshCallsBadge() {\n  if (!ME) return;\n  if (ME.user.role === 'super' && !curDealer) {   // dealers' service calls are not the product admin's business\n    document.title = 'OmniPrint'; try { navigator.clearAppBadge && navigator.clearAppBadge(); } catch {}\n    return;\n  }\n  try {\n    const { calls } = await api('/api/calls?status=active');\n    const n = calls.length;\n    const a = $('.nav a[data-k=\"calls\"]');\n    if (a) {\n      let b = $('.badge', a);\n      if (!n) { if (b) b.remove(); }\n      else { if (!b) { b = document.createElement('span'); b.className = 'badge'; a.appendChild(b); } b.textContent = n; }\n    }\n    const mb = $('#mbadge');\n    if (mb) { mb.textContent = n; mb.hidden = !n; }\n    document.title = (n ? `(${n}) ` : '') + 'OmniPrint';\n    try { if (navigator.setAppBadge) n ? navigator.setAppBadge(n) : navigator.clearAppBadge(); } catch {}\n    const ids = new Set(calls.map((c) => c.id));\n    if (knownCalls) calls.filter((c) => !knownCalls.has(c.id) && c.status === 'open').slice(0, 3).forEach(callBanner);\n    knownCalls = ids;\n  } catch {}\n  if (!callsTimer) callsTimer = setInterval(() => { if (document.visibilityState === 'visible') refreshCallsBadge(); }, 30000);\n}\ndocument.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && ME) refreshCallsBadge(); });\n\nfunction callBanner(c) {\n  let box = $('#cbanners');\n  if (!box) { box = document.createElement('div'); box.id = 'cbanners'; box.setAttribute('aria-live', 'assertive'); document.body.appendChild(box); }\n  const el = document.createElement('div');\n  el.className = 'cbanner';\n  el.setAttribute('role', 'alert');\n  el.innerHTML = `<div class=\"ci\">${I('calls', 22)}</div><div class=\"ct\"><b>לקוח ${esc(c.customer || '')} פתח קריאה</b>\n    <span>${esc(c.title || '')}${c.model ? ' · ' + esc(c.model) : ''}${c.reporter ? ' · ' + esc(c.reporter) : ''}</span></div>\n    <button class=\"btn sm\" data-a=\"open\">צפייה</button><button class=\"x\" data-a=\"close\" aria-label=\"סגירה\">×</button>`;\n  el.querySelector('[data-a=\"open\"]').onclick = () => { el.remove(); go('/calls'); };\n  el.querySelector('[data-a=\"close\"]').onclick = () => el.remove();\n  box.appendChild(el);\n  try { // short two-tone chime (browsers allow it after the user has interacted with the page)\n    const ac = new (window.AudioContext || window.webkitAudioContext)();\n    [880, 1175].forEach((f, i) => { const o = ac.createOscillator(), g = ac.createGain(); o.frequency.value = f; g.gain.value = 0.06; o.connect(g); g.connect(ac.destination); o.start(ac.currentTime + i * 0.18); o.stop(ac.currentTime + i * 0.18 + 0.15); });\n  } catch {}\n  setTimeout(() => el.remove(), 20000);\n}\nfunction top(title, actions = '', mode = '') {\n  return `<div class=\"top${mode ? ' ' + mode : ''}\"><h1>${title}</h1><div class=\"btns\">${actions}</div></div>`;\n}\n\nfunction renderExpired(lic) {\n  $('#app').innerHTML = `<div class=\"auth\"><div class=\"card\"><div class=\"logo\">${LOGO_ICON(44, '#13294B')}${WORDMARK('#13294B', 26)}</div>\n  <h1>${lic && lic.reason === 'disabled' ? 'החשבון מושבת' : 'תקופת הניסיון / המנוי הסתיימו'}</h1>\n  <p class=\"muted\">הנתונים ממשיכים להיאסף מהמדפסות ונשמרים. חידוש המנוי יחזיר את הגישה מיד, כולל כל ההיסטוריה.</p>\n  ${ME && ME.user.role === 'dealer' && (!lic || lic.reason !== 'disabled') ? '<a class=\"btn\" href=\"#/billing\" id=\"tobill\">לחידוש המנוי</a>' : ''}\n  <div class=\"links\"><a href=\"#\" id=\"lo\">יציאה</a></div></div></div>`;\n  $('#lo').onclick = async (e) => { e.preventDefault(); await fetch('/api/auth/logout', { method: 'POST' }); ME = null; go('/login'); };\n  const tb = $('#tobill');\n  if (tb) tb.onclick = (e) => { e.preventDefault(); $('#app').innerHTML = ''; go('/billing'); };\n}\n\n// ---------- widgets ----------\nfunction tonerMini(suppliesJson, threshold = 15) {\n  let s = [];\n  try { s = JSON.parse(suppliesJson || '[]'); } catch {}\n  s = s.filter((x) => TONER.includes(+x.type));\n  if (!s.length) return '<span class=\"muted small\">—</span>';\n  const order = { black: 0, cyan: 1, magenta: 2, yellow: 3, unknown: 4 };\n  s.sort((a, b) => order[a.color] - order[b.color]);\n  return `<div class=\"toners\">${s.map((x) => {\n    const p = x.pct === null || x.pct === undefined ? (x.level === -3 ? 50 : 0) : x.pct;\n    const label = x.pct === null || x.pct === undefined ? (x.level === -3 ? 'יש' : '?') : x.pct + '%';\n    return `<div class=\"tn ${x.pct !== null && x.pct !== undefined && x.pct <= threshold ? 'low' : ''}\" title=\"${COLOR_HE[x.color] || x.name}: ${label}\"><i style=\"height:${p}%;background:var(--c-${x.color})\"></i></div>`;\n  }).join('')}</div>`;\n}\nfunction tonerBars(suppliesJson, forecast = {}) {\n  let s = [];\n  try { s = JSON.parse(suppliesJson || '[]'); } catch {}\n  if (!s.length) return '<div class=\"muted\">אין נתוני חומרים מתכלים</div>';\n  const order = { black: 0, cyan: 1, magenta: 2, yellow: 3, unknown: 4 };\n  const pctTxt = (x, waste) => x.pct === null || x.pct === undefined ? (x.level === -3 ? (waste ? 'לא מלא' : 'יש מלאי') : 'לא ידוע') : waste ? `${x.pct}% מקום פנוי` : x.pct + '%';\n  const row = (x) => {\n    const isT = TONER.includes(+x.type), waste = +x.type === 4;\n    const cn = x.color && x.color !== 'unknown' ? ' ' + COLOR_HE[x.color] : '';\n    const name = isT ? `${SUP_HE[x.type] || 'טונר'}${cn}` : SUP_HE[x.type] ? SUP_HE[x.type] + cn : x.name;\n    const p = x.pct;\n    const fc = isT && forecast[x.color] !== undefined ? ` · ~${forecast[x.color]} ימים` : '';\n    const col = isT ? `var(--c-${x.color})` : p === null || p === undefined ? '#94a3b8' : p <= 10 ? 'var(--bad)' : p <= 25 ? 'var(--warn)' : '#3b6fb6';\n    return `<div class=\"tbar\"><div class=\"name\" title=\"${esc(x.name)}\">${esc(name)}</div><div class=\"bar\"><i style=\"width:${p ?? 0}%;background:${col}\"></i></div>\n      <div class=\"pct\">${pctTxt(x, waste)}${fc}</div></div>`;\n  };\n  const toners = s.filter((x) => TONER.includes(+x.type)).sort((a, b) => (order[a.color] ?? 4) - (order[b.color] ?? 4));\n  const parts = s.filter((x) => !TONER.includes(+x.type)).sort((a, b) => (+a.type - +b.type) || ((order[a.color] ?? 4) - (order[b.color] ?? 4)));\n  return (toners.length ? `<div class=\"sup-h\">טונרים</div>${toners.map(row).join('')}` : '')\n    + (parts.length ? `<div class=\"sup-h\">תופים, יחידות ומיכל פסולת</div>${parts.map(row).join('')}` : '');\n}\n// what is really wrong with a machine, in plain Hebrew – empty / low paper is ignored on purpose\nconst ALERT_HE = { 8: 'תקיעת נייר', 3: 'דלת / מכסה פתוחים', 5: 'דלת / מכסה פתוחים', 501: 'דלת / מכסה פתוחים', 1101: 'טונר נגמר', 1102: 'טונר נגמר',\n  1104: 'טונר נמוך', 1105: 'טונר נמוך', 1115: 'מחסנית טונר חסרה', 1107: 'מיכל פסולת כמעט מלא', 1108: 'מיכל פסולת כמעט מלא', 1109: 'מיכל פסולת מלא',\n  1110: 'מיכל פסולת מלא', 1111: 'תוף קרוב לסוף חיים', 1112: 'תוף בסוף חיים', 903: 'מגש היציאה מלא' };\nconst isPaperAlert = (a) => [807, 808].includes(+a.code) || (+a.code === 13 && +a.group === 8);\nfunction devIssues(d) {\n  let st = {}, al = [];\n  try { st = JSON.parse(d.status || '{}'); } catch {}\n  try { al = typeof d.alerts === 'string' ? JSON.parse(d.alerts || '[]') : (d.alerts || []); } catch {}\n  if (!Array.isArray(al)) al = [];\n  const real = al.filter((a) => a && a.code !== undefined && !isPaperAlert(a) && +a.sev >= 3);\n  const out = [];\n  for (const a of real) { const t = ALERT_HE[+a.code] || String(a.desc || '').trim() || 'קוד ' + a.code; if (!out.includes(t)) out.push(t); }\n  const e = new Set(st.errors || []);\n  if (e.has('jammed') && !out.includes('תקיעת נייר')) out.push('תקיעת נייר');\n  if (e.has('doorOpen') && !out.includes('דלת / מכסה פתוחים')) out.push('דלת / מכסה פתוחים');\n  if (e.has('noToner') && !out.includes('טונר נגמר')) out.push('טונר נגמר');\n  if (!out.length && e.has('serviceRequested') && (!al.length || real.length)) out.push('המכונה מבקשת טכנאי (ללא פירוט)');\n  return out;\n}\nfunction devStatus(d) {\n  let st = {};\n  try { st = JSON.parse(d.status || '{}'); } catch {}\n  if (st.reachable === false) return '<span class=\"tag critical\">לא מגיב</span>';\n  if (d.last_seen && nowS() - d.last_seen > 3 * 3600) return `<span class=\"tag\">לא עודכן ${ago(d.last_seen)}</span>`;\n  const iss = devIssues(d);\n  if (iss.length) return `<span class=\"tag warning\" title=\"${esc(iss.join(' · '))}\">⚠ ${esc(iss[0])}${iss.length > 1 ? ` +${iss.length - 1}` : ''}</span>`;\n  return '<span class=\"tag ok\">תקין</span>';\n}\nfunction agentDot(a) {\n  if (a.mode === 'offline') return '<span class=\"tag blue\">אופליין</span>';\n  if (!a.last_seen) return '<span class=\"dot off\"></span> <span class=\"muted small\">טרם הותקן</span>';\n  return a.online ? '<span class=\"dot ok\"></span> <span class=\"small\">מחובר</span>' : `<span class=\"dot bad\"></span> <span class=\"small\">מנותק · ${ago(a.last_seen)}</span>`;\n}\nfunction barChart(values, labels, h = 180) {\n  const w = 700, pad = 30, max = Math.max(1, ...values);\n  const bw = (w - pad) / values.length;\n  let bars = '';\n  values.forEach((v, i) => {\n    const bh = (v / max) * (h - 30);\n    const x = w - pad - (i + 1) * bw;\n    bars += `<rect x=\"${x + 1}\" y=\"${h - 20 - bh}\" width=\"${Math.max(1, bw - 2)}\" height=\"${bh}\" rx=\"3\" fill=\"${i === values.length - 1 ? '#F2A900' : '#13294B'}\"><title>${labels[i]}: ${fmt(v)}</title></rect>`;\n    if (values.length <= 31 && (i % Math.ceil(values.length / 10) === 0)) bars += `<text x=\"${x + bw / 2}\" y=\"${h - 5}\" font-size=\"10\" text-anchor=\"middle\" fill=\"#6b7684\">${labels[i]}</text>`;\n  });\n  return `<svg class=\"chart\" viewBox=\"0 0 ${w} ${h}\" style=\"direction:ltr\"><line x1=\"0\" x2=\"${w}\" y1=\"${h - 20}\" y2=\"${h - 20}\" stroke=\"#e3e7ee\"/>\n    <text x=\"${w - 2}\" y=\"12\" font-size=\"10\" text-anchor=\"end\" fill=\"#6b7684\">${fmt(max)}</text>${bars}</svg>`;\n}\nfunction lineChart(points, h = 200) {\n  // points: [{t, v}]\n  if (points.length < 2) return '<div class=\"empty\">אין מספיק נתונים לגרף</div>';\n  const w = 700, padL = 60;\n  const t0 = points[0].t, t1 = points[points.length - 1].t;\n  const vs = points.map((p) => p.v);\n  const vmin = Math.min(...vs), vmax = Math.max(...vs) || 1;\n  const X = (t) => padL + ((t - t0) / Math.max(1, t1 - t0)) * (w - padL - 10);\n  const Y = (v) => 10 + (1 - (v - vmin) / Math.max(1, vmax - vmin)) * (h - 40);\n  const d = points.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(p.v).toFixed(1)}`).join(' ');\n  return `<svg class=\"chart\" viewBox=\"0 0 ${w} ${h}\" style=\"direction:ltr\">\n    <text x=\"4\" y=\"16\" font-size=\"10\" fill=\"#6b7684\">${fmt(vmax)}</text><text x=\"4\" y=\"${h - 30}\" font-size=\"10\" fill=\"#6b7684\">${fmt(vmin)}</text>\n    <text x=\"${padL}\" y=\"${h - 8}\" font-size=\"10\" fill=\"#6b7684\">${dd(t0)}</text><text x=\"${w - 10}\" y=\"${h - 8}\" font-size=\"10\" text-anchor=\"end\" fill=\"#6b7684\">${dd(t1)}</text>\n    <path d=\"${d}\" fill=\"none\" stroke=\"#13294B\" stroke-width=\"2.5\"/></svg>`;\n}\n\n// ---------- export: XLSX (minimal writer) & PDF (print) ----------\nconst CRC = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();\nconst crc32 = (u) => { let c = 0xffffffff; for (let i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };\nfunction zip(files) {\n  const te = new TextEncoder();\n  const parts = [], central = [];\n  let off = 0;\n  for (const [name, content] of files) {\n    const nb = te.encode(name), data = te.encode(content), crc = crc32(data);\n    const h = new DataView(new ArrayBuffer(30));\n    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);\n    h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, nb.length, true);\n    parts.push(new Uint8Array(h.buffer), nb, data);\n    const c = new DataView(new ArrayBuffer(46));\n    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);\n    c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, nb.length, true); c.setUint32(42, off, true);\n    central.push(new Uint8Array(c.buffer), nb);\n    off += 30 + nb.length + data.length;\n  }\n  const csize = central.reduce((a, b) => a + b.length, 0);\n  const e = new DataView(new ArrayBuffer(22));\n  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, csize, true); e.setUint32(16, off, true);\n  return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });\n}\nfunction xlsx(filename, title, header, rows) {\n  const x = (s) => String(s ?? '').replace(/[&<>\"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;' })[c]);\n  const col = (i) => { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };\n  const all = [[title], [], header, ...rows];\n  const sheetRows = all.map((r, ri) => `<row r=\"${ri + 1}\">${r.map((v, ci) => {\n    const ref = col(ci) + (ri + 1);\n    const style = ri === 0 ? ' s=\"2\"' : ri === 2 ? ' s=\"1\"' : '';\n    if (typeof v === 'number' && isFinite(v)) return `<c r=\"${ref}\"${style}><v>${v}</v></c>`;\n    return `<c r=\"${ref}\" t=\"inlineStr\"${style}><is><t>${x(v)}</t></is></c>`;\n  }).join('')}</row>`).join('');\n  const widths = header.map((h, i) => `<col min=\"${i + 1}\" max=\"${i + 1}\" width=\"${Math.min(40, Math.max(10, String(h).length + 4, ...rows.map((r) => String(r[i] ?? '').length + 2)))}\" customWidth=\"1\"/>`).join('');\n  const blob = zip([\n    ['[Content_Types].xml', '<?xml version=\"1.0\" encoding=\"UTF-8\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/><Override PartName=\"/xl/worksheets/sheet1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/><Override PartName=\"/xl/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml\"/></Types>'],\n    ['_rels/.rels', '<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>'],\n    ['xl/workbook.xml', '<?xml version=\"1.0\" encoding=\"UTF-8\"?><workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><sheets><sheet name=\"דוח\" sheetId=\"1\" r:id=\"rId1\"/></sheets></workbook>'],\n    ['xl/_rels/workbook.xml.rels', '<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet1.xml\"/><Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/></Relationships>'],\n    ['xl/styles.xml', '<?xml version=\"1.0\" encoding=\"UTF-8\"?><styleSheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><fonts count=\"3\"><font><sz val=\"11\"/><name val=\"Arial\"/></font><font><b/><sz val=\"11\"/><color rgb=\"FFFFFFFF\"/><name val=\"Arial\"/></font><font><b/><sz val=\"14\"/><name val=\"Arial\"/></font></fonts><fills count=\"3\"><fill><patternFill patternType=\"none\"/></fill><fill><patternFill patternType=\"gray125\"/></fill><fill><patternFill patternType=\"solid\"><fgColor rgb=\"FF1F2A37\"/></patternFill></fill></fills><borders count=\"1\"><border/></borders><cellStyleXfs count=\"1\"><xf/></cellStyleXfs><cellXfs count=\"3\"><xf/><xf fontId=\"1\" fillId=\"2\" applyFont=\"1\" applyFill=\"1\"/><xf fontId=\"2\" applyFont=\"1\"/></cellXfs></styleSheet>'],\n    ['xl/worksheets/sheet1.xml', `<?xml version=\"1.0\" encoding=\"UTF-8\"?><worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetViews><sheetView rightToLeft=\"1\" workbookViewId=\"0\"/></sheetViews><cols>${widths}</cols><sheetData>${sheetRows}</sheetData></worksheet>`],\n  ]);\n  const a = document.createElement('a');\n  a.href = URL.createObjectURL(blob);\n  a.download = filename.replace(/[\\\\/:*?\"<>|]/g, '_') + '.xlsx';\n  a.click();\n  setTimeout(() => URL.revokeObjectURL(a.href), 2000);\n}\nfunction printPdf(title, header, rows, subtitle = '') {\n  const w = window.open('', '_blank');\n  if (!w) return toast('יש לאפשר חלונות קופצים', true);\n  w.document.write(`<!doctype html><html dir=\"rtl\" lang=\"he\"><head><meta charset=\"utf-8\"><title>${esc(title)}</title><style>\n    body{font-family:Heebo,Arial,sans-serif;color:#0F1B2D;margin:24px}h1{font-size:20px;margin:0;color:#13294B}.s{color:#6b7684;margin:4px 0 16px;font-size:13px}\n    table{width:100%;border-collapse:collapse;font-size:12px}th{background:#13294B;color:#fff;padding:7px;text-align:right}td{padding:6px 7px;border-bottom:1px solid #ddd}\n    tr:nth-child(even) td{background:#f7f8fa}.f{margin-top:18px;color:#8a94a3;font-size:11px}@page{size:A4 landscape;margin:12mm}</style></head><body>\n    <h1>${esc(title)}</h1><div class=\"s\">${esc(subtitle)} · הופק ${new Date().toLocaleString('he-IL')}</div>\n    <table><thead><tr>${header.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>\n    ${rows.map((r) => `<tr>${r.map((v) => `<td>${esc(typeof v === 'number' ? v.toLocaleString('he-IL') : v ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table>\n    <div class=\"f\">OmniPrint by Mirotech Solutions · מערכת קריאת מונים</div></body></html>`);\n  w.document.close();\n  setTimeout(() => { try { w.focus(); w.print(); } catch {} }, 400);\n}\n\nfunction printQrSticker(customer, link) {\n  const w = window.open('', '_blank');\n  if (!w) return toast('יש לאפשר חלונות קופצים', true);\n  const phone = ME.dealer && ME.dealer.phone ? ME.dealer.phone : '';\n  const company = ME.dealer ? ME.dealer.company : '';\n  const one = `<div class=\"st\"><div class=\"h\">תקלה במכונה?</div><div class=\"s\">סרקו את הקוד לפתיחת קריאת שירות</div>${qrSvg(link, 5)}<div class=\"c\">${esc(customer)}</div>\n    <div class=\"f\">${esc(company)}${phone ? ' · <span dir=\"ltr\">' + esc(phone) + '</span>' : ''}</div><div class=\"b\" dir=\"ltr\">Omni<span>Print</span></div></div>`;\n  w.document.write(`<!doctype html><html dir=\"rtl\" lang=\"he\"><head><meta charset=\"utf-8\"><title>מדבקת QR – ${esc(customer)}</title><style>\n    body{font-family:Heebo,Arial,sans-serif;margin:10mm;color:#0F1B2D}.g{display:grid;grid-template-columns:1fr 1fr;gap:8mm}\n    .st{border:2px solid #13294B;border-radius:6mm;padding:6mm;text-align:center;page-break-inside:avoid}.st svg{width:48mm;height:48mm}\n    .h{font-size:22pt;font-weight:800;color:#13294B}.s{font-size:11pt;margin:1mm 0 3mm}.c{font-weight:700;font-size:12pt}.f{font-size:10pt;color:#5B6B82}\n    .b{font-weight:800;letter-spacing:.5px;font-size:10pt;color:#13294B;margin-top:2mm}.b span{color:#F2A900}@page{size:A4;margin:8mm}</style></head><body>\n    <div class=\"g\">${one.repeat(4)}</div></body></html>`);\n  w.document.close();\n  setTimeout(() => { try { w.focus(); w.print(); } catch {} }, 400);\n}\n\n// ---------- auth pages ----------\nfunction authPage(inner) {\n  $('#app').innerHTML = `<div class=\"auth\"><div class=\"logo\">${LOGO_ICON(48, '#13294B')}<div>${WORDMARK('#13294B', 30)}<small dir=\"ltr\">by Mirotech Solutions</small></div></div><div class=\"card\">${inner}</div></div>`;\n}\non(/^\\/login$/, (m, q) => {\n  authPage(`<h1>כניסה למערכת</h1><p class=\"muted\">קריאת מונים ומעקב מדפסות</p>\n    ${q.get('verified') === '1' ? '<div class=\"banner blue\">המייל אומת בהצלחה! אפשר להיכנס.</div>' : ''}\n    ${q.get('verified') === '0' ? '<div class=\"banner\">קישור האימות לא תקין או שכבר נוצל.</div>' : ''}\n    <form id=\"f\"><div class=\"f\"><label>מייל</label><input name=\"email\" type=\"email\" required autocomplete=\"username\"></div>\n    <div class=\"f\"><label>סיסמה</label><input name=\"password\" type=\"password\" required autocomplete=\"current-password\"></div>\n    <button class=\"btn\" style=\"width:100%;justify-content:center\">כניסה</button></form>\n    <div class=\"links\"><a href=\"#/register\">הרשמה – 14 יום חינם</a><a href=\"#/forgot\">שכחתי סיסמה</a></div><div id=\"extra\"></div>`);\n  $('#f').onsubmit = async (e) => {\n    e.preventDefault();\n    const b = form(e.target);\n    try {\n      const r = await api('/api/auth/login', { method: 'POST', body: b });\n      if (r.need_2fa) return twoFactorPage();\n      ME = null; $('#app').innerHTML = ''; go('/');\n    } catch (er) {\n      fail(er);\n      if (er.data && er.data.unverified) {\n        $('#extra').innerHTML = '<p class=\"small\" style=\"margin-top:14px\">לא קיבלת מייל אימות? <a href=\"#\" id=\"rs\">שלח שוב</a></p>';\n        $('#rs').onclick = async (ev) => { ev.preventDefault(); await api('/api/auth/resend', { method: 'POST', body: { email: b.email } }); toast('נשלח מייל אימות חדש'); };\n      }\n    }\n  };\n}, { public: true });\nfunction twoFactorPage() {\n  authPage(`<h1>אימות דו-שלבי</h1><p class=\"muted\">הזן את הקוד בן 6 הספרות מאפליקציית האימות (Google / Microsoft Authenticator)</p>\n    <form id=\"f\"><div class=\"f\"><input name=\"code\" inputmode=\"numeric\" autocomplete=\"one-time-code\" maxlength=\"11\" style=\"font-size:24px;text-align:center;letter-spacing:6px;direction:ltr\" required></div>\n    <button class=\"btn\" style=\"width:100%;justify-content:center\">אימות</button></form>\n    <p class=\"small muted\" style=\"margin-top:14px\">אין גישה לטלפון? אפשר להזין קוד שחזור (בפורמט xxxxx-xxxxx).</p>\n    <div class=\"links\"><a href=\"#/login\" id=\"back\">חזרה</a></div>`);\n  $('#f').onsubmit = async (e) => {\n    e.preventDefault();\n    try { await api('/api/auth/2fa', { method: 'POST', body: form(e.target) }); ME = null; $('#app').innerHTML = ''; go('/'); }\n    catch (er) { fail(er); if (/פג תוקף/.test(er.message)) go('/login'); }\n  };\n  $('[name=\"code\"]').focus();\n}\non(/^\\/register$/, () => {\n  authPage(`<h1>הרשמה למשכירים</h1><p class=\"muted\">14 יום ניסיון חינם · ללא כרטיס אשראי</p>\n    <form id=\"f\"><div class=\"f\"><label>שם העסק</label><input name=\"company\" required></div>\n    <div class=\"row\"><div class=\"f\"><label>שם מלא</label><input name=\"name\" required></div><div class=\"f\"><label>טלפון</label><input name=\"phone\" type=\"tel\"></div></div>\n    <div class=\"f\"><label>מייל (יישלח אליו קישור אימות)</label><input name=\"email\" type=\"email\" required></div>\n    <div class=\"f\"><label>סיסמה (לפחות 8 תווים)</label><input name=\"password\" type=\"password\" minlength=\"8\" required autocomplete=\"new-password\"></div>\n    <button class=\"btn\" style=\"width:100%;justify-content:center\">הרשמה</button></form>\n    <div class=\"links\"><a href=\"#/login\">כבר רשום? כניסה</a></div>`);\n  $('#f').onsubmit = async (e) => {\n    e.preventDefault();\n    try {\n      const r = await api('/api/auth/register', { method: 'POST', body: form(e.target) });\n      authPage(`<h1>כמעט סיימנו</h1><p>שלחנו מייל אימות לכתובת שהזנת. לחץ על הקישור במייל כדי להפעיל את החשבון.</p>${r.warn ? `<div class=\"banner\">${esc(r.warn)}</div>` : ''}<p class=\"muted small\">לא הגיע? בדוק בתיקיית הספאם.</p><a href=\"#/login\">חזרה לכניסה</a>`);\n    } catch (er) { fail(er); }\n  };\n}, { public: true });\non(/^\\/forgot$/, () => {\n  authPage(`<h1>שכחתי סיסמה</h1><p class=\"muted\">נשלח אליך קישור לבחירת סיסמה חדשה</p>\n    <form id=\"f\"><div class=\"f\"><label>מייל</label><input name=\"email\" type=\"email\" required></div><button class=\"btn\" style=\"width:100%;justify-content:center\">שליחת קישור</button></form>\n    <div class=\"links\"><a href=\"#/login\">חזרה לכניסה</a></div>`);\n  $('#f').onsubmit = async (e) => {\n    e.preventDefault();\n    try { await api('/api/auth/forgot', { method: 'POST', body: form(e.target) }); authPage('<h1>נשלח</h1><p>אם המייל רשום במערכת, יישלח אליו קישור לאיפוס (בתוקף לשעה).</p><a href=\"#/login\">חזרה לכניסה</a>'); } catch (er) { fail(er); }\n  };\n}, { public: true });\non(/^\\/reset$/, (m, q) => {\n  const invite = q.get('invite');\n  authPage(`<h1>${invite ? 'ברוך הבא! בחר סיסמה' : 'בחירת סיסמה חדשה'}</h1>\n    <form id=\"f\"><div class=\"f\"><label>סיסמה חדשה (לפחות 8 תווים)</label><input name=\"password\" type=\"password\" minlength=\"8\" required autocomplete=\"new-password\"></div>\n    <div class=\"f\"><label>אימות סיסמה</label><input name=\"password2\" type=\"password\" required></div><button class=\"btn\" style=\"width:100%;justify-content:center\">שמירה</button></form>`);\n  $('#f').onsubmit = async (e) => {\n    e.preventDefault();\n    const b = form(e.target);\n    if (b.password !== b.password2) return toast('הסיסמאות לא תואמות', true);\n    try { await api('/api/auth/reset', { method: 'POST', body: { token: q.get('t'), password: b.password } }); toast('הסיסמה נשמרה'); go('/login'); } catch (er) { fail(er); }\n  };\n}, { public: true });\n\n// ---------- dashboard ----------\non(/^\\/$/, async (m, q, main) => {\n  const days = +(q.get('days') || 30);\n  const d = await api('/api/dashboard?days=' + days);\n  const labels = d.per_day.map((_, i) => { const t = new Date((nowS() - (d.days - 1 - i) * DAY) * 1000); return `${t.getDate()}/${t.getMonth() + 1}`; });\n  const maxTop = Math.max(1, ...d.top.map((x) => x.total));\n  main.innerHTML = top('לוח בקרה', `<select id=\"days\" style=\"width:auto\">${[7, 30, 90].map((x) => `<option value=\"${x}\" ${x === days ? 'selected' : ''}>${x} ימים</option>`).join('')}</select>`) + `\n    ${d.license && d.license.plan === 'trial' ? `<div class=\"banner blue\">תקופת ניסיון: נותרו ${d.license.days} ימים. ${ME.user.role === 'dealer' ? '<a href=\"#/billing\">לרכישת מנוי</a>' : ''}</div>` : ''}\n    <div class=\"grid g4\" style=\"margin-bottom:16px\">\n      <div class=\"kpi\"><div class=\"l\">לקוחות</div><div class=\"v\">${fmt(d.customers)}</div></div>\n      <div class=\"kpi\"><div class=\"l\">מכשירים</div><div class=\"v\">${fmt(d.devices)}</div><div class=\"s\">${fmt(d.devices_seen)} עודכנו ב-3 שעות האחרונות</div></div>\n      <div class=\"kpi\"><div class=\"l\">תוכנות מחוברות</div><div class=\"v\">${fmt(d.agents_online)} <span class=\"muted\" style=\"font-size:16px\">/ ${fmt(d.agents - d.agents_offline_mode)}</span></div><div class=\"s\">${d.agents_offline_mode ? fmt(d.agents_offline_mode) + ' בגרסת אופליין' : ' '}</div></div>\n      <div class=\"kpi\"><div class=\"l\">התרעות פתוחות</div><div class=\"v\" style=\"color:${d.alerts.length ? 'var(--bad)' : 'var(--ok)'}\">${fmt(d.alerts.length)}</div></div>\n    </div>\n    <div class=\"grid g2\">\n      <div class=\"card\"><h2>עמודים ליום · ${days} ימים</h2>${barChart(d.per_day, labels)}</div>\n      <div class=\"card\"><h2>הלקוחות שהדפיסו הכי הרבה</h2>${d.top.length ? d.top.map((x) => `<div class=\"hbar\"><a class=\"n\" href=\"#/customers/${x.customer_id}\">${esc(x.name)}</a><div class=\"b\"><i style=\"width:${(x.total / maxTop) * 100}%\"></i></div><div class=\"v\">${fmt(x.total)}</div></div>`).join('') : '<div class=\"empty\">אין עדיין נתונים</div>'}</div>\n    </div>\n    <div class=\"card\"><h2>התרעות פתוחות<span class=\"sp\"></span><a class=\"small\" href=\"#/alerts\">לכל ההתרעות</a></h2>${alertsTable(d.alerts)}</div>`;\n  $('#days').onchange = (e) => go('/?days=' + e.target.value);\n  bindAlerts(main);\n});\nfunction alertsTable(list, withCustomer = true) {\n  if (!list.length) return '<div class=\"empty\">אין התרעות פתוחות</div>';\n  return `<div class=\"tw\"><table><thead><tr><th>חומרה</th>${withCustomer ? '<th>לקוח</th>' : ''}<th>מכשיר</th><th>התרעה</th><th>מאז</th><th></th></tr></thead><tbody>\n    ${list.map((a) => `<tr><td><span class=\"tag ${a.severity}\">${SEV_HE[a.severity] || a.severity}</span></td>${withCustomer ? `<td><a href=\"#/customers/${a.customer_id}\">${esc(a.customer)}</a></td>` : ''}\n    <td>${a.device_id ? `<a href=\"#/devices/${a.device_id}\">${esc(a.label || a.model || 'מכשיר')}</a> <span class=\"muted small\">${esc(a.ip || '')}</span>` : '<span class=\"muted\">תוכנה</span>'}</td>\n    <td>${esc(a.message)}</td><td class=\"small\">${ago(a.started_at)}</td><td>${a.resolved_at ? `<span class=\"muted small\">נסגר ${ago(a.resolved_at)}</span>` : `<div class=\"btns\"><button class=\"btn sm\" data-opencall=\"${a.id}\" data-c=\"${a.customer_id}\" data-d=\"${a.device_id || ''}\" data-m=\"${esc(a.message)}\">פתח קריאה</button><button class=\"btn sm sec\" data-resolve=\"${a.id}\">סגור</button></div>`}</td></tr>`).join('')}</tbody></table></div>`;\n}\nfunction bindAlerts(root) {\n  $$('[data-opencall]', root).forEach((b) => (b.onclick = () => callDialog({ customer_id: b.dataset.c, device_id: b.dataset.d, alert_id: b.dataset.opencall, title: b.dataset.m })));\n  $$('[data-resolve]', root).forEach((b) => (b.onclick = async () => {\n    try { await api(`/api/alerts/${b.dataset.resolve}/resolve`, { method: 'POST' }); b.closest('tr').remove(); } catch (e) { fail(e); }\n  }));\n}\n\n// ---------- customers ----------\nfunction customerForm(c = {}) {\n  const isSuper = ME.user.role === 'super';\n  return `${isSuper && !c.id ? `<div class=\"f\"><label>משכיר</label><select name=\"dealer_id\">${DEALERS.map((d) => `<option value=\"${d.id}\" ${String(d.id) === curDealer ? 'selected' : ''}>${esc(d.company)}</option>`).join('')}</select></div>` : ''}\n    <div class=\"f\"><label>שם הלקוח</label><input name=\"name\" value=\"${esc(c.name)}\" required></div>\n    <div class=\"row\"><div class=\"f\"><label>איש קשר</label><input name=\"contact\" value=\"${esc(c.contact)}\"></div><div class=\"f\"><label>טלפון</label><input name=\"phone\" value=\"${esc(c.phone)}\" type=\"tel\"></div></div>\n    <div class=\"f\"><label>מייל</label><input name=\"email\" value=\"${esc(c.email)}\" type=\"email\"></div>\n    <div class=\"f\"><label>כתובת</label><input name=\"address\" value=\"${esc(c.address)}\"></div>\n    <div class=\"f\"><label>הערות</label><input name=\"notes\" value=\"${esc(c.notes)}\"></div>`;\n}\non(/^\\/customers$/, async (m, q, main) => {\n  const { customers } = await api('/api/customers');\n  const canEdit = ME.user.role !== 'tech';\n  let sort = (ME.prefs && ME.prefs.customers_sort) || 'name';\n  const sorters = {\n    name: (a, b) => a.name.localeCompare(b.name, 'he'),\n    created: (a, b) => (b.created_at || 0) - (a.created_at || 0),\n    usage: (a, b) => (b.usage30 || 0) - (a.usage30 || 0) || a.name.localeCompare(b.name, 'he'),\n  };\n  const render = (filter = '') => {\n    const list = customers.filter((c) => !filter || (c.name + ' ' + (c.contact || '') + ' ' + (c.phone || '')).toLowerCase().includes(filter.toLowerCase()))\n      .sort(sorters[sort] || sorters.name);\n    $('#tbl').innerHTML = list.length ? `<table><thead><tr><th>לקוח</th>${ME.user.role === 'super' && !curDealer ? '<th>משכיר</th>' : ''}<th>איש קשר</th><th>טלפון</th><th class=\"num\">מכשירים</th><th class=\"num\">דפים (30 יום)</th>${sort === 'created' ? '<th>נוצר</th>' : ''}<th>תוכנה</th><th>התרעות</th></tr></thead><tbody>\n      ${list.map((c) => `<tr class=\"click\" data-href=\"/customers/${c.id}\"><td><b>${esc(c.name)}</b></td>${ME.user.role === 'super' && !curDealer ? `<td class=\"small\">${esc(c.dealer)}</td>` : ''}<td>${esc(c.contact || '')}</td><td>${esc(c.phone || '')}</td>\n      <td class=\"num\">${c.devices}</td><td class=\"num\">${c.usage30 ? fmt(c.usage30) : '<span class=\"muted\">–</span>'}</td>${sort === 'created' ? `<td class=\"small\">${c.created_at ? dt(c.created_at).split(' ')[0] : ''}</td>` : ''}<td>${!c.agents_count ? '<span class=\"muted small\">אין</span>' : c.agent_seen ? (nowS() - c.agent_seen < 900 ? '<span class=\"dot ok\"></span>' : `<span class=\"dot bad\"></span> <span class=\"small muted\">${ago(c.agent_seen)}</span>`) : '<span class=\"tag blue\">אופליין / טרם הותקן</span>'}</td>\n      <td>${c.alerts ? `<span class=\"tag critical\">${c.alerts}</span>` : ''}</td></tr>`).join('')}</tbody></table>` : '<div class=\"empty\">אין לקוחות עדיין</div>';\n    $$('tr[data-href]').forEach((tr) => (tr.onclick = () => go(tr.dataset.href)));\n  };\n  main.innerHTML = top('לקוחות', canEdit ? '<button class=\"btn\" id=\"add\">+ לקוח חדש</button>' : '') +\n    `<div class=\"card\"><div class=\"listbar\"><div class=\"f\"><input id=\"flt\" placeholder=\"חיפוש…\" aria-label=\"חיפוש לקוח\"></div>\n      <div class=\"f sortf\"><label for=\"srt\">מיון</label><select id=\"srt\"><option value=\"name\">א–ב</option><option value=\"created\">חדשים קודם</option><option value=\"usage\">שימוש (30 יום)</option></select></div></div>\n      <div class=\"tw\" id=\"tbl\"></div></div>`;\n  $('#srt').value = sort;\n  render();\n  $('#flt').oninput = (e) => render(e.target.value);\n  $('#srt').onchange = (e) => {\n    sort = e.target.value; render($('#flt').value);\n    ME.prefs = { ...(ME.prefs || {}), customers_sort: sort };\n    api('/api/me/prefs', { method: 'PUT', body: { customers_sort: sort } }).catch(() => {});   // remembered for this user on every device\n  };\n  if (canEdit) $('#add').onclick = () => modal('לקוח חדש', customerForm(), async (bg) => {\n    const r = await api('/api/customers', { method: 'POST', body: form(bg) });\n    go('/customers/' + r.id);\n  });\n});\n\non(/^\\/customers\\/(\\d+)$/, async (m, q, main) => {\n  const id = m[1];\n  const d = await api('/api/customers/' + id);\n  const c = d.customer;\n  const canEdit = ME.user.role !== 'tech';\n  const visible = d.devices.filter((x) => !x.hidden);\n  const lastReadTs = d.reads.length ? d.reads[0].ts : null;\n  const lastBatch = d.reads.filter((r) => r.ts === lastReadTs);\n  main.innerHTML = top(esc(c.name), `${canEdit ? '<button class=\"btn sec\" id=\"edit\">עריכה</button>' : ''}<button class=\"btn sec\" id=\"qrcall\">QR לקריאת שירות</button><button class=\"btn\" id=\"read\">${I('reads', 16)} קרא מונה</button>`, 'center') + `\n    <div class=\"muted sub-c\">${[c.contact, c.phone, c.email, c.address].filter(Boolean).map(esc).join(' · ')}</div>\n    <div class=\"card\"><h2>תוכנות קריאת מונים<span class=\"sp\"></span>${canEdit ? '<button class=\"btn sm\" id=\"newc\">+ תוכנה מחוברת לענן</button><button class=\"btn sm sec\" id=\"newo\">+ גרסת אופליין</button>' : ''}</h2>\n      ${d.agents.length ? `<div class=\"tw\"><table><thead><tr><th>סוג</th><th>מצב</th><th>מחשב</th><th>גרסה</th><th>נוצר</th><th>קישור להתקנה</th></tr></thead><tbody>\n      ${d.agents.map((a) => `<tr style=\"${a.revoked ? 'opacity:.45' : ''}\"><td>${a.mode === 'offline' ? 'אופליין' : 'ענן'}${a.label ? ` · ${esc(a.label)}` : ''}</td><td>${a.revoked ? '<span class=\"tag\">בוטל</span>' : agentDot(a)}</td>\n        <td>${esc(a.hostname || '—')}${connIssue(a)}${a.dup_host && a.dup_at && nowS() - a.dup_at < 7 * DAY ? `<div class=\"small\" style=\"margin-top:3px\"><span class=\"tag critical\" title=\"אותו קישור התקנה הותקן על שני מחשבים. מומלץ להסיר מאחד מהם, או ליצור תוכנה נפרדת לכל מחשב.\">מותקן גם על ${esc(a.dup_host)}</span></div>` : ''}</td><td class=\"small\">${esc(a.version || '')}</td><td class=\"small\">${dd(a.created_at)}</td>\n        <td>${a.revoked ? '' : `<div class=\"btns\"><button class=\"btn sm sec\" data-copy=\"${esc(a.link)}\">העתק קישור</button>\n          <a class=\"btn sm wa\" target=\"_blank\" href=\"https://wa.me/${(c.phone || '').replace(/\\D/g, '').replace(/^0/, '972')}?text=${encodeURIComponent(`שלום, זה הקישור להתקנת תוכנת קריאת המונים:\\n${a.link}\\nמורידים, פותחים ולוחצים \"אישור\" עד הסוף. תודה!`)}\">וואטסאפ</a>\n          <button class=\"btn sm sec\" data-mail=\"${a.id}\">מייל</button>${canEdit ? `<button class=\"btn sm bad\" data-revoke=\"${a.id}\">ביטול</button>` : ''}</div>`}</td></tr>`).join('')}</tbody></table></div>`\n        : `<div class=\"empty\">עדיין לא נוצרה תוכנה ללקוח הזה.<br><span class=\"small\">צור תוכנה ושלח ללקוח את הקישור בוואטסאפ או במייל – הוא מתקין בלחיצות \"אישור\".</span></div>`}\n    </div>\n    <div class=\"card\"><h2>קריאות שירות<span class=\"sp\"></span><button class=\"btn sm\" id=\"newcall\">+ פתח קריאה</button></h2>${callsSection(d.calls)}</div>\n    <div class=\"card\"><h2>מכשירים (${visible.length})</h2>${devicesTable(visible, false)}</div>\n    ${d.alerts.length ? `<div class=\"card\"><h2>התרעות פתוחות</h2>${alertsTable(d.alerts.map((a) => ({ ...a, customer: c.name, ...(d.devices.find((x) => x.id === a.device_id) || {}), id: a.id })), false)}</div>` : ''}\n    <div class=\"card\"><h2>קריאות מונה<span class=\"sp\"></span>${d.reads.length ? '<button class=\"btn sm sec\" id=\"rx\">Excel</button><button class=\"btn sm sec\" id=\"rp\">PDF</button>' : ''}</h2>\n      ${lastBatch.length ? `<p class=\"small muted\">קריאה אחרונה: ${dt(lastReadTs)} · סיכום מאז הקריאה הקודמת: <b class=\"delta\">${fmt(lastBatch.reduce((s, r) => s + (r.d_total || 0), 0))}</b> עמודים</p>` : ''}\n      ${readsTable(d.reads, false)}</div>\n    ${d.devices.some((x) => x.hidden) ? `<div class=\"card\"><h2>מכשירים מוסתרים</h2>${devicesTable(d.devices.filter((x) => x.hidden), false)}</div>` : ''}`;\n  $$('tr[data-href]', main).forEach((tr) => (tr.onclick = () => go(tr.dataset.href)));\n  bindAlerts(main);\n  bindReadsDelete(main);\n  $$('[data-copy]', main).forEach((b) => (b.onclick = () => { navigator.clipboard.writeText(b.dataset.copy); toast('הקישור הועתק'); }));\n  $$('[data-mail]', main).forEach((b) => (b.onclick = () => modal('שליחת קישור במייל', `<div class=\"f\"><label>מייל הלקוח</label><input name=\"email\" type=\"email\" value=\"${esc(c.email)}\"></div>`, async (bg) => {\n    await api(`/api/agents/${b.dataset.mail}/send`, { method: 'POST', body: { email: val(bg, 'email') } }); toast('נשלח');\n  }, 'שליחה')));\n  $$('[data-revoke]', main).forEach((b) => (b.onclick = async () => {\n    if (!(await confirmBox('לבטל את התוכנה? היא תפסיק לשלוח נתונים והקישור יפסיק לעבוד.', 'ביטול התוכנה'))) return;\n    await api('/api/agents/' + b.dataset.revoke, { method: 'DELETE' }).catch(fail); route();\n  }));\n  const newAgent = (mode) => modal(mode === 'offline' ? 'גרסת אופליין (ללא אינטרנט)' : 'תוכנה מחוברת לענן',\n    `${mode === 'offline' ? '<p class=\"small muted\">לאתרים מאובטחים: התוכנה לא מתקשרת לאינטרנט בכלל. הלקוח מפיק קובץ דוח מוצפן ושולח לך, ואתה מייבא אותו במסך \"ייבוא קובץ אופליין\".</p>' : '<p class=\"small muted\">התוכנה תרוץ ברקע במחשב הלקוח ותעדכן את הנתונים אוטומטית. בעבודה עם סטיק – הנתונים נשמרים ונשלחים כשיש חיבור.</p>'}\n     <div class=\"f\"><label>תיאור (לא חובה) – למשל \"מחשב מזכירות\"</label><input name=\"label\"></div>`, async (bg) => {\n      await api(`/api/customers/${id}/agents`, { method: 'POST', body: { mode, label: val(bg, 'label') } });\n      toast('התוכנה נוצרה – שלח ללקוח את הקישור'); route();\n    }, 'יצירה');\n  if (canEdit) {\n    $('#newc').onclick = () => newAgent('cloud');\n    $('#newo').onclick = () => newAgent('offline');\n    $('#edit').onclick = () => {\n      const bg = modal('עריכת לקוח', customerForm(c) + '<hr style=\"border:0;border-top:1px solid var(--line);margin:16px 0\"><button class=\"btn sm bad\" id=\"delc\">מחיקת הלקוח וכל הנתונים שלו</button>', async (b) => {\n        await api('/api/customers/' + id, { method: 'PUT', body: form(b) }); route();\n      });\n      $('#delc', bg).onclick = async () => {\n        bg.remove();\n        if (!(await confirmBox(`למחוק את ${c.name} כולל כל המכשירים, ההיסטוריה וקריאות המונה? לא ניתן לשחזר.`, 'מחיקה'))) return;\n        await api('/api/customers/' + id, { method: 'DELETE' }); go('/customers');\n      };\n    };\n  }\n  $('#read').onclick = () => meterReadDialog(id, visible);\n  $('#newcall').onclick = () => callDialog({ customer_id: id });\n  $('#qrcall').onclick = () => {\n    const bg = modal('QR לפתיחת קריאת שירות', `<p class=\"small muted\">מדפיסים ומדביקים על המכונה. מי שסורק פותח קריאה בלי להתחבר, ואתה מקבל התרעה לטלפון${ME.dealer && ME.dealer.qr_email ? ' ובמייל' : ''}.</p>\n      <div style=\"text-align:center\">${qrSvg(d.report_url, 6)}</div><p class=\"small\" style=\"text-align:center;direction:ltr;word-break:break-all\"><a href=\"${esc(d.report_url)}\" target=\"_blank\" rel=\"noopener\">${esc(d.report_url)}</a></p>\n      <div class=\"btns\"><button class=\"btn\" id=\"qrprint\">הדפסת מדבקה</button>${ME.user.role !== 'tech' ? '<button class=\"btn sec\" id=\"qrrot\">החלפת קוד</button>' : ''}</div>`);\n    $('.modal svg', bg).style.cssText = 'width:220px;height:220px';\n    $('#qrprint', bg).onclick = () => printQrSticker(c.name, d.report_url);\n    const rot = $('#qrrot', bg);\n    if (rot) rot.onclick = async () => { if (!(await confirmBox('להחליף את הקוד? מדבקות ישנות יפסיקו לעבוד ויהיה צריך להדביק חדשות.', 'החלפה'))) return; await api(`/api/customers/${id}/report-token`, { method: 'POST' }); bg.remove(); toast('הקוד הוחלף'); route(); };\n  };\n  bindCalls(main);\n  const exp = (kind) => {\n    const h = ['תאריך', 'מכשיר', 'מס׳ סידורי', 'מונה כולל', 'שחור-לבן', 'צבע', 'A3', 'הפרש כולל', 'הפרש ש\"ל', 'הפרש צבע', 'הפרש A3', 'הערה'];\n    const rows = d.reads.map((r) => [dt(r.ts), r.label || r.model, r.serial, r.total, r.bw, r.color, r.large, r.d_total, r.d_bw, r.d_color, r.d_large, r.note || '']);\n    kind === 'x' ? xlsx(`קריאות מונה - ${c.name}`, `קריאות מונה – ${c.name}`, h, rows) : printPdf(`קריאות מונה – ${c.name}`, h, rows);\n  };\n  if ($('#rx')) { $('#rx').onclick = () => exp('x'); $('#rp').onclick = () => exp('p'); }\n});\nfunction meterReadDialog(customerId, devices) {\n  if (!devices.length) return toast('אין מכשירים ללקוח', true);\n  modal('קריאת מונה', `<p class=\"small muted\">המערכת תשמור את המונים הנוכחיים של כל המכשירים ותחשב את ההפרש מהקריאה הקודמת.</p>\n    ${devices.map((x) => `<label class=\"chk\"><input type=\"checkbox\" name=\"d${x.id}\" checked> ${esc(x.label || x.model || x.serial)} <span class=\"muted small\">· ${fmt(x.total)} · עודכן ${ago(x.last_seen)}</span></label>`).join('')}\n    <div class=\"f\" style=\"margin-top:12px\"><label>הערה (לא חובה)</label><input name=\"note\" placeholder=\"למשל: קריאה לחודש נובמבר\"></div>`, async (bg) => {\n    const ids = devices.filter((x) => $(`[name=\"d${x.id}\"]`, bg).checked).map((x) => x.id);\n    if (!ids.length) { toast('לא נבחרו מכשירים', true); return false; }\n    const r = await api('/api/meter-reads', { method: 'POST', body: { customer_id: +customerId, device_ids: ids, note: val(bg, 'note') } });\n    toast(`נשמרו ${r.count} קריאות`); route();\n  }, 'שמירת קריאה');\n}\nconst ISSUE_HE = { dns: 'בעיית DNS', tcp: 'אין חיבור לשרת', tls: 'בעיית תעודת אבטחה', filter_tls: 'הסינון חוסם את תעודת האבטחה', blocked: 'חסום ע״י סינון', proxy: 'בעיית פרוקסי', http: 'תשובה לא צפויה מהשרת', offline: 'אין אינטרנט' };\nfunction connIssue(a) {\n  if (!a.conn_issue) return '';\n  let i = {};\n  try { i = JSON.parse(a.conn_issue); } catch { return ''; }\n  const label = (ISSUE_HE[i.category] || 'בעיית חיבור') + (i.filter ? ` (${i.filter})` : '');\n  const when = i.since ? `${dt(i.since)}${i.until ? ' – ' + dt(i.until) : ''}` : dt(a.conn_issue_at);\n  return `<div class=\"small\" style=\"margin-top:3px\"><span class=\"tag warning\" title=\"${esc([i.summary, i.detail, i.server].filter(Boolean).join(' · '))}\">${esc(label)}</span> <span class=\"muted\">${esc(when)}${i.count > 1 ? ` · ${i.count} ניסיונות` : ''}</span></div>`;\n}\nfunction devicesTable(list, withCustomer = true) {\n  if (!list.length) return '<div class=\"empty\">אין מכשירים עדיין. ברגע שהתוכנה תותקן אצל הלקוח, המדפסות יופיעו כאן אוטומטית.</div>';\n  return `<div class=\"tw\"><table><thead><tr>${withCustomer ? '<th>לקוח</th>' : ''}<th>מכשיר</th><th>מס׳ סידורי</th><th>IP</th><th class=\"num\">מונה כולל</th><th class=\"num\">ש\"ל</th><th class=\"num\">צבע</th><th class=\"num\">A3</th><th>טונר</th><th>מצב</th><th>עדכון</th></tr></thead><tbody>\n    ${list.map((d) => `<tr class=\"click\" data-href=\"/devices/${d.id}\">${withCustomer ? `<td>${esc(d.customer)}</td>` : ''}\n      <td><b>${esc(d.label || d.model || '—')}</b>${d.label ? `<div class=\"small muted\">${esc(d.model || '')}</div>` : `<div class=\"small muted\">${esc(d.manufacturer || '')}${d.location ? ' · ' + esc(d.location) : ''}</div>`}</td>\n      <td><span class=\"code small\">${esc(d.serial)}</span></td><td class=\"small\">${esc(d.ip || '')}</td>\n      <td class=\"num\">${fmt(d.total)}</td><td class=\"num\">${fmt(d.bw)}</td><td class=\"num\">${d.is_color ? fmt(d.color) : '—'}</td><td class=\"num\">${fmt(d.large)}</td>\n      <td>${tonerMini(d.supplies, ME.dealer ? ME.dealer.toner_threshold : 15)}</td><td>${devStatus(d)}</td><td class=\"small\">${ago(d.last_seen)}</td></tr>`).join('')}</tbody></table></div>`;\n}\nfunction readsTable(list, withCustomer = true) {\n  if (!list.length) return '<div class=\"empty\">עדיין אין קריאות מונה. לחץ \"קרא מונה\" כדי לשמור קריאה.</div>';\n  const canDel = ME.user.role !== 'tech';\n  return `<div class=\"tw\"><table><thead><tr><th>תאריך</th>${withCustomer ? '<th>לקוח</th>' : ''}<th>מכשיר</th><th class=\"num\">מונה כולל</th><th class=\"num\">ש\"ל</th><th class=\"num\">צבע</th><th class=\"num\">A3</th><th class=\"num\">+ כולל</th><th class=\"num\">+ ש\"ל</th><th class=\"num\">+ צבע</th><th class=\"num\">+ A3</th><th>הערה</th>${canDel ? '<th></th>' : ''}</tr></thead><tbody>\n  ${list.map((r) => `<tr><td class=\"small\">${dt(r.ts)}</td>${withCustomer ? `<td><a href=\"#/customers/${r.customer_id}\">${esc(r.customer)}</a></td>` : ''}<td>${esc(r.label || r.model || r.serial)}</td>\n    <td class=\"num\">${fmt(r.total)}</td><td class=\"num\">${fmt(r.bw)}</td><td class=\"num\">${fmt(r.color)}</td><td class=\"num\">${fmt(r.large)}</td>\n    <td class=\"num delta\">${r.prev_id ? fmt(r.d_total) : '<span class=\"muted small\">ראשונה</span>'}</td><td class=\"num delta\">${r.prev_id ? fmt(r.d_bw) : ''}</td><td class=\"num delta\">${r.prev_id ? fmt(r.d_color) : ''}</td><td class=\"num delta\">${r.prev_id ? fmt(r.d_large) : ''}</td>\n    <td class=\"small\">${esc(r.note || '')}</td>${canDel ? `<td><button class=\"btn sm sec\" data-delread=\"${r.id}\" title=\"מחיקה\" aria-label=\"מחיקה\">&times;</button></td>` : ''}</tr>`).join('')}</tbody></table></div>`;\n}\nfunction bindReadsDelete(root) {\n  $$('[data-delread]', root).forEach((b) => (b.onclick = async () => {\n    if (!(await confirmBox('למחוק את הקריאה?', 'מחיקה'))) return;\n    try { await api('/api/meter-reads/' + b.dataset.delread, { method: 'DELETE' }); route(); } catch (e) { fail(e); }\n  }));\n}\n\n// ---------- devices ----------\non(/^\\/devices$/, async (m, q, main) => {\n  const { devices } = await api('/api/devices');\n  main.innerHTML = top('מכשירים', '<button class=\"btn sec\" id=\"x\">Excel</button><button class=\"btn sec\" id=\"p\">PDF</button>') +\n    `<div class=\"card\"><div class=\"row\" style=\"max-width:640px;margin-bottom:12px\"><input id=\"flt\" placeholder=\"חיפוש לפי לקוח / דגם / סידורי / IP\"><select id=\"fs\"><option value=\"\">כל המצבים</option><option value=\"alert\">עם התרעה / טונר נמוך</option><option value=\"stale\">לא עודכנו</option></select></div><div id=\"tbl\"></div></div>`;\n  const th = ME.dealer ? ME.dealer.toner_threshold : 15;\n  const filtered = () => {\n    const f = $('#flt').value.toLowerCase(), s = $('#fs').value;\n    return devices.filter((d) => !d.hidden).filter((d) => !f || [d.customer, d.model, d.serial, d.ip, d.label, d.manufacturer].join(' ').toLowerCase().includes(f)).filter((d) => {\n      if (s === 'stale') return !d.last_seen || nowS() - d.last_seen > 3 * 3600;\n      if (s === 'alert') { let sup = []; try { sup = JSON.parse(d.supplies || '[]'); } catch {} return sup.some((x) => TONER.includes(+x.type) && x.pct !== null && x.pct <= th) || (d.status || '').includes('\"reachable\":false'); }\n      return true;\n    });\n  };\n  const render = () => { $('#tbl').innerHTML = devicesTable(filtered()); $$('tr[data-href]', main).forEach((tr) => (tr.onclick = () => go(tr.dataset.href))); };\n  render();\n  $('#flt').oninput = render; $('#fs').onchange = render;\n  const exp = (k) => {\n    const h = ['לקוח', 'יצרן', 'דגם', 'מס׳ סידורי', 'IP', 'מונה כולל', 'שחור-לבן', 'צבע', 'A3', 'טונרים', 'עדכון אחרון'];\n    const rows = filtered().map((d) => { let s = []; try { s = JSON.parse(d.supplies || '[]'); } catch {} return [d.customer, d.manufacturer, d.label || d.model, d.serial, d.ip, d.total, d.bw, d.color, d.large, s.filter((x) => TONER.includes(+x.type)).map((x) => `${COLOR_HE[x.color]} ${x.pct ?? '?'}%`).join(' | '), dt(d.last_seen)]; });\n    k === 'x' ? xlsx('מכשירים', 'רשימת מכשירים', h, rows) : printPdf('רשימת מכשירים', h, rows);\n  };\n  $('#x').onclick = () => exp('x'); $('#p').onclick = () => exp('p');\n});\non(/^\\/devices\\/(\\d+)$/, async (m, q, main) => {\n  const r = await api('/api/devices/' + m[1]);\n  const d = r.device;\n  let st = {};\n  try { st = JSON.parse(d.status || '{}'); } catch {}\n  const pts = r.readings.filter((x) => x.total !== null).map((x) => ({ t: x.ts, v: x.total }));\n  main.innerHTML = top(esc(d.label || d.model || d.serial), `<button class=\"btn sec\" id=\"edit\">עריכה</button><button class=\"btn\" id=\"read\">${I('reads', 16)} קריאת מונה</button>`) + `\n    <div class=\"muted\" style=\"margin:-10px 0 16px\"><a href=\"#/customers/${r.customer.id}\">${esc(r.customer.name)}</a> · ${esc(d.manufacturer || '')} ${esc(d.model || '')} · ${devStatus(d)}</div>\n    <div class=\"grid g4\" style=\"margin-bottom:16px\">\n      <div class=\"kpi\"><div class=\"l\">מונה כולל</div><div class=\"v\">${fmt(d.total)}</div></div>\n      <div class=\"kpi\"><div class=\"l\">שחור-לבן</div><div class=\"v\">${fmt(d.bw)}</div></div>\n      ${d.is_color ? `<div class=\"kpi\"><div class=\"l\">צבע</div><div class=\"v\">${fmt(d.color)}</div></div>` : ''}\n      <div class=\"kpi\"><div class=\"l\">A3 / Large</div><div class=\"v\">${fmt(d.large)}</div></div>\n    </div>\n    <div class=\"grid g2\">\n      <div class=\"card\"><h2>חומרים מתכלים</h2>${tonerBars(d.supplies, r.forecast)}${Object.keys(r.forecast).length ? '<p class=\"small muted\">~ימים = הערכה לפי קצב הצריכה בשבועות האחרונים</p>' : ''}</div>\n      <div class=\"card\"><h2>פרטי מכשיר</h2><table>\n        <tr><td class=\"muted\">מס׳ סידורי</td><td><span class=\"code\">${esc(d.serial)}</span></td></tr><tr><td class=\"muted\">כתובת IP</td><td>${esc(d.ip || '')}</td></tr>\n        <tr><td class=\"muted\">MAC</td><td><span class=\"code\">${esc(d.mac || '—')}</span></td></tr><tr><td class=\"muted\">מיקום</td><td>${esc(d.location || '—')}</td></tr>\n        <tr><td class=\"muted\">סוג</td><td>${d.is_color ? 'צבעוני' : 'שחור-לבן'}</td></tr><tr><td class=\"muted\">פרופיל קריאה</td><td>${d.profile === 'ipp' ? 'IPP (תקן כללי)' : esc(d.profile || 'generic')}${d.is_color && (!d.profile || d.profile === 'generic') ? ' <span class=\"tag warning\">פיצול צבע/ש\"ל לא זמין עדיין</span>' : ''}</td></tr>\n        <tr><td class=\"muted\">נראה לראשונה</td><td>${dt(d.first_seen)}</td></tr><tr><td class=\"muted\">עדכון אחרון</td><td>${dt(d.last_seen)} (${ago(d.last_seen)})</td></tr>\n        ${devIssues(d).length ? `<tr><td class=\"muted\">בעיות</td><td>${devIssues(d).map(esc).join(' · ')}</td></tr>` : ''}</table>\n        ${ME.user.role !== 'tech' ? `<div class=\"walkreq\"><button class=\"btn sm sec\" id=\"walk\" ${d.walk_req ? 'disabled' : ''}>${d.walk_req ? 'סריקת SNMP ממתינה…' : 'בקש סריקת SNMP מלאה'}</button>\n          <span class=\"small muted\">למכונה שלא מציגה תופים / מונים נכונים: התוכנה תסרוק אותה בפעם הבאה שהיא מתעדכנת (עד כרבע שעה), והסריקה תישלח לבניית פרופיל.</span></div>` : ''}</div>\n    </div>\n    <div class=\"card\"><h2>מונה כולל לאורך זמן</h2>${lineChart(pts)}</div>\n    <div class=\"card\"><h2>קריאות מונה</h2>${readsTable(r.reads.map((x) => ({ ...x, model: d.model, label: d.label, serial: d.serial })), false)}</div>\n    <div class=\"card\"><h2>היסטוריית התרעות</h2>${r.alerts.length ? alertsTable(r.alerts.map((a) => ({ ...a, label: d.label, model: d.model, ip: d.ip })), false) : '<div class=\"empty\">אין התרעות</div>'}</div>`;\n  bindAlerts(main);\n  bindReadsDelete(main);\n  $('#read').onclick = () => meterReadDialog(d.customer_id, [d]);\n  if ($('#walk')) $('#walk').onclick = async () => { await api('/api/devices/' + d.id + '/walk', { method: 'POST' }).catch(fail); toast('הבקשה נשלחה – הסריקה תתבצע בעדכון הבא של התוכנה'); route(); };\n  $('#edit').onclick = () => {\n    const bg = modal('עריכת מכשיר', `<div class=\"f\"><label>שם / תיאור</label><input name=\"label\" value=\"${esc(d.label)}\" placeholder=\"${esc(d.model)}\"></div>\n      <div class=\"f\"><label>מיקום</label><input name=\"location\" value=\"${esc(d.location)}\" placeholder=\"למשל: חדר מורים\"></div>\n      <label class=\"chk\"><input type=\"checkbox\" name=\"hidden\" ${d.hidden ? 'checked' : ''}> הסתר מכשיר (לא יופיע בדוחות)</label>\n      ${ME.user.role !== 'tech' ? '<hr style=\"border:0;border-top:1px solid var(--line);margin:16px 0\"><button class=\"btn sm bad\" id=\"deld\">מחיקת המכשיר וההיסטוריה</button>' : ''}`, async (b) => {\n      await api('/api/devices/' + d.id, { method: 'PUT', body: form(b) }); route();\n    });\n    const del = $('#deld', bg);\n    if (del) del.onclick = async () => { bg.remove(); if (!(await confirmBox('למחוק את המכשיר וכל ההיסטוריה שלו?', 'מחיקה'))) return; await api('/api/devices/' + d.id, { method: 'DELETE' }); go('/customers/' + d.customer_id); };\n  };\n});\n\n\n// ---------- service calls ----------\nconst CALL_ST = { open: ['פתוחה', 'warning'], accepted: ['בטיפול', 'blue'], done: ['בוצעה', 'ok'], cancelled: ['בוטלה', ''] };\nconst QUICK_ACTIONS = ['הוחלף טונר', 'שוחררה תקיעת נייר', 'הוחלף תוף', 'ניקוי המכשיר', 'הוחלפה יחידת Fuser', 'הוחלפו גלגלות הזנה', 'עדכון קושחה', 'הגדרת רשת / סריקה', 'הדרכת משתמש'];\nasync function callDialog(pre = {}) {\n  const isTech = ME.user.role === 'tech';\n  const [{ customers }, { users }] = await Promise.all([api('/api/customers'), isTech ? { users: [] } : api('/api/calls/assignees')]);\n  const bg = modal('קריאת שירות חדשה', `\n    <div class=\"f\"><label>לקוח</label><select name=\"customer_id\">${customers.map((c) => `<option value=\"${c.id}\" ${String(c.id) === String(pre.customer_id) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>\n    <div class=\"f\"><label>מכשיר (לא חובה)</label><select name=\"device_id\"><option value=\"\">— כללי —</option></select></div>\n    <div class=\"f\"><label>נושא</label><input name=\"title\" value=\"${esc(pre.title || '')}\" placeholder=\"למשל: תקיעת נייר במגש 2\" required></div>\n    <div class=\"f\"><label>פרטים</label><input name=\"description\" placeholder=\"איש קשר, שעות, הערות…\"></div>\n    <div class=\"row\"><div class=\"f\"><label>דחיפות</label><select name=\"priority\"><option value=\"normal\">רגילה</option><option value=\"urgent\">דחופה</option></select></div>\n    ${isTech ? '' : `<div class=\"f\"><label>טכנאי</label><select name=\"assigned_to\"><option value=\"\">— ללא שיוך —</option>${users.map((u) => `<option value=\"${u.id}\">${esc(u.name || u.email)}${u.role === 'dealer' ? ' (אני)' : ''}</option>`).join('')}</select></div>`}</div>\n    <p class=\"small muted\">${isTech ? 'הקריאה תשויך אליך.' : 'הטכנאי יקבל התרעה לטלפון ומייל עם פרטי הקריאה.'}</p>`, async (b) => {\n    const f = form(b);\n    if (!f.title) { toast('יש להזין נושא', true); return false; }\n    await api('/api/calls', { method: 'POST', body: { ...f, alert_id: pre.alert_id || null } });\n    toast('הקריאה נפתחה'); route();\n  }, 'פתיחת קריאה');\n  const csel = $('[name=\"customer_id\"]', bg), dsel = $('[name=\"device_id\"]', bg);\n  const loadDevices = async () => {\n    try {\n      const { devices } = await api('/api/devices?customer=' + csel.value);\n      dsel.innerHTML = '<option value=\"\">— כללי —</option>' + devices.filter((x) => !x.hidden).map((x) => `<option value=\"${x.id}\" ${String(x.id) === String(pre.device_id) ? 'selected' : ''}>${esc(x.label || x.model || x.serial)} · ${esc(x.ip || '')}</option>`).join('');\n    } catch {}\n  };\n  csel.onchange = loadDevices;\n  loadDevices();\n}\nfunction closeCallDialog(call) {\n  const bg = modal(`סגירת קריאה – ${call.customer || ''}`, `\n    <p class=\"small muted\">${esc(call.title)}${call.device_label || call.model ? ' · ' + esc(call.device_label || call.model) : ''}</p>\n    <div class=\"f\"><label>מה בוצע?</label><textarea name=\"actions\" style=\"direction:rtl;text-align:right;font-family:inherit\" required></textarea></div>\n    <div class=\"btns\" style=\"margin-bottom:10px\">${QUICK_ACTIONS.map((q) => `<button type=\"button\" class=\"btn sm sec\" data-q=\"${esc(q)}\">${esc(q)}</button>`).join('')}</div>\n    ${call.alert_id ? '<label class=\"chk\"><input type=\"checkbox\" name=\"resolve_alert\" checked> סגור גם את ההתרעה שממנה נפתחה הקריאה</label>' : ''}`, async (b) => {\n    const f = form(b);\n    if (!f.actions) { toast('יש לפרט מה בוצע', true); return false; }\n    await api(`/api/calls/${call.id}/close`, { method: 'POST', body: f });\n    toast('הקריאה נסגרה ונשמרה בהיסטוריה'); route();\n  }, 'סגירת קריאה');\n  const ta = $('[name=\"actions\"]', bg);\n  $$('[data-q]', bg).forEach((x) => (x.onclick = () => { ta.value = (ta.value.trim() ? ta.value.trim() + '\\n' : '') + x.dataset.q; ta.focus(); }));\n}\nasync function editCallDialog(call) {\n  const { users } = await api('/api/calls/assignees');\n  modal('עריכת קריאה', `<div class=\"f\"><label>נושא</label><input name=\"title\" value=\"${esc(call.title)}\"></div>\n    <div class=\"f\"><label>פרטים</label><input name=\"description\" value=\"${esc(call.description || '')}\"></div>\n    <div class=\"row\"><div class=\"f\"><label>דחיפות</label><select name=\"priority\"><option value=\"normal\">רגילה</option><option value=\"urgent\" ${call.priority === 'urgent' ? 'selected' : ''}>דחופה</option></select></div>\n    <div class=\"f\"><label>טכנאי</label><select name=\"assigned_to\"><option value=\"\">— ללא שיוך —</option>${users.map((u) => `<option value=\"${u.id}\" ${u.id === call.assigned_to ? 'selected' : ''}>${esc(u.name || u.email)}</option>`).join('')}</select></div></div>`, async (b) => {\n    await api('/api/calls/' + call.id, { method: 'PUT', body: form(b) }); toast('נשמר'); route();\n  });\n}\nfunction callCard(c, withCustomer = true) {\n  const [stText, stCls] = CALL_ST[c.status] || [c.status, ''];\n  const isTech = ME.user.role === 'tech';\n  const mine = c.assigned_to === ME.user.id;\n  const dev = c.device_label || c.model;\n  return `<div class=\"card callc\" style=\"margin-bottom:10px;border-inline-start:4px solid ${c.priority === 'urgent' ? 'var(--bad)' : 'var(--pri)'}\">\n    <div style=\"display:flex;gap:10px;align-items:center;flex-wrap:wrap\">\n      <b style=\"font-size:16px\">${esc(c.title)}</b>${c.priority === 'urgent' ? '<span class=\"tag critical\">דחוף</span>' : ''}${c.source === 'qr' ? '<span class=\"tag blue\">נפתחה ע״י הלקוח (QR)</span>' : ''}<span class=\"tag ${stCls}\">${stText}</span>\n      <span class=\"sp\" style=\"flex:1\"></span><span class=\"small muted\">#${c.id} · נפתחה ${ago(c.created_at)}</span></div>\n    <div class=\"small\" style=\"margin:8px 0;line-height:1.9\">\n      ${withCustomer ? `${I('customers', 14)} <a href=\"#/customers/${c.customer_id}\"><b>${esc(c.customer)}</b></a>${c.address ? ' · ' + I('pin', 14) + ' ' + esc(c.address) : ''}${c.customer_phone ? ` · ${I('phone', 14)} <a href=\"tel:${esc(c.customer_phone)}\">${esc(c.customer_phone)}</a>` : ''}${c.contact ? ' · ' + esc(c.contact) : ''}<br>` : ''}\n      ${dev ? `${I('devices', 14)} ${c.device_id ? `<a href=\"#/devices/${c.device_id}\">${esc(dev)}</a>` : esc(dev)} ${c.ip ? '· ' + esc(c.ip) : ''}<br>` : ''}\n      ${c.description ? `<span style=\"white-space:pre-line\">${I('note', 14)} ${esc(c.description)}</span><br>` : ''}\n      ${c.photo_ids ? `<span class=\"cphotos\">${String(c.photo_ids).split(',').map((pid) => `<a href=\"/api/calls/${c.id}/photos/${+pid}\" target=\"_blank\" rel=\"noopener\" title=\"פתיחת התמונה\"><img src=\"/api/calls/${c.id}/photos/${+pid}\" alt=\"תמונה מהלקוח\" loading=\"lazy\"></a>`).join('')}</span><br>` : ''}\n      ${c.reporter_phone ? `${I('phone', 14)} מדווח: <a href=\"tel:${esc(c.reporter_phone)}\">${esc(c.reporter_phone)}</a><br>` : ''}\n      ${I('user', 14)} ${c.tech_name ? esc(c.tech_name) : '<span class=\"muted\">לא שויך</span>'}${c.accepted_at ? ` · התקבלה ${ago(c.accepted_at)}` : ''}</div>\n    <div class=\"btns\">\n      ${c.status === 'open' && (mine || !isTech) ? `<button class=\"btn sm sec\" data-accept=\"${c.id}\">${I('hand', 15)} קיבלתי – בטיפול</button>` : ''}\n      ${(mine || !isTech) ? `<button class=\"btn sm\" data-close=\"${c.id}\">${I('check', 15)} סגירת קריאה</button>` : ''}\n      ${!isTech ? `<button class=\"btn sm sec\" data-editcall=\"${c.id}\">עריכה / שיוך</button><button class=\"btn sm bad\" data-cancel=\"${c.id}\">ביטול</button>` : ''}\n    </div></div>`;\n}\nfunction callsSection(calls) {\n  const active = calls.filter((c) => c.status === 'open' || c.status === 'accepted');\n  const done = calls.filter((c) => c.status === 'done' || c.status === 'cancelled');\n  window.__calls = calls;\n  return `${active.length ? active.map((c) => callCard(c, false)).join('') : '<div class=\"muted small\" style=\"margin-bottom:10px\">אין קריאות פתוחות</div>'}\n    <h3 style=\"font-size:14px;margin:16px 0 8px\">היסטוריית קריאות (${done.length})</h3>\n    ${done.length ? `<div class=\"tw\"><table><thead><tr><th>נפתחה</th><th>נסגרה</th><th>נושא</th><th>מכשיר</th><th>טכנאי</th><th>מה בוצע</th><th>מונה בסגירה</th><th>סטטוס</th></tr></thead><tbody>\n    ${done.map((c) => `<tr><td class=\"small\">${dt(c.created_at)}</td><td class=\"small\">${dt(c.closed_at)}</td><td>${esc(c.title)}</td><td class=\"small\">${esc(c.device_label || c.model || '—')}</td>\n      <td>${esc(c.closer_name || c.tech_name || '—')}</td><td style=\"white-space:pre-line;min-width:220px\">${esc(c.actions || '')}</td><td class=\"num\">${fmt(c.counter_at_close)}</td>\n      <td><span class=\"tag ${CALL_ST[c.status][1]}\">${CALL_ST[c.status][0]}</span></td></tr>`).join('')}</tbody></table></div>` : '<div class=\"empty\">אין עדיין קריאות שנסגרו</div>'}`;\n}\nfunction bindCalls(root) {\n  const find = (id) => (window.__calls || []).find((c) => String(c.id) === String(id));\n  $$('[data-accept]', root).forEach((b) => (b.onclick = async () => { try { await api(`/api/calls/${b.dataset.accept}/accept`, { method: 'POST' }); toast('סומן בטיפול'); route(); } catch (e) { fail(e); } }));\n  $$('[data-close]', root).forEach((b) => (b.onclick = () => closeCallDialog(find(b.dataset.close))));\n  $$('[data-editcall]', root).forEach((b) => (b.onclick = () => editCallDialog(find(b.dataset.editcall))));\n  $$('[data-cancel]', root).forEach((b) => (b.onclick = () => {\n    modal('ביטול קריאה', '<div class=\"f\"><label>סיבה</label><input name=\"reason\" placeholder=\"למשל: הלקוח פתר בעצמו\"></div>', async (bg) => {\n      await api(`/api/calls/${b.dataset.cancel}/cancel`, { method: 'POST', body: form(bg) }); route();\n    }, 'ביטול הקריאה');\n  }));\n}\non(/^\\/calls$/, async (m, q, main) => {\n  const isTech = ME.user.role === 'tech';\n  const tab = isTech ? 'active' : q.get('tab') || 'active';\n  const { calls } = await api('/api/calls?status=' + tab);\n  window.__calls = calls;\n  main.innerHTML = top(isTech ? 'הקריאות שלי' : 'קריאות שירות', `<button class=\"btn\" id=\"newcall\">+ קריאה חדשה</button>`) + `\n    ${isTech ? '<p class=\"small muted\" style=\"margin-top:-8px\">היסטוריית הקריאות של כל לקוח מופיעה בכרטיס הלקוח.</p>' : `<div class=\"btns\" style=\"margin-bottom:14px\"><a class=\"btn ${tab === 'active' ? '' : 'sec'}\" href=\"#/calls\">פתוחות</a><a class=\"btn ${tab === 'done' ? '' : 'sec'}\" href=\"#/calls?tab=done\">סגורות</a></div>`}\n    ${tab === 'active'\n      ? (calls.length ? calls.map((c) => callCard(c)).join('') : `<div class=\"card empty\">${isTech ? 'אין קריאות פתוחות שמשויכות אליך' : 'אין קריאות פתוחות'}</div>`)\n      : `<div class=\"card\"><div class=\"tw\"><table><thead><tr><th>נסגרה</th><th>לקוח</th><th>נושא</th><th>טכנאי</th><th>מה בוצע</th><th>סטטוס</th></tr></thead><tbody>\n        ${calls.map((c) => `<tr><td class=\"small\">${dt(c.closed_at)}</td><td><a href=\"#/customers/${c.customer_id}\">${esc(c.customer)}</a></td><td>${esc(c.title)}</td><td>${esc(c.tech_name || '—')}</td><td style=\"white-space:pre-line;min-width:220px\">${esc(c.actions || '')}</td><td><span class=\"tag ${CALL_ST[c.status][1]}\">${CALL_ST[c.status][0]}</span></td></tr>`).join('') || '<tr><td colspan=\"6\" class=\"empty\">אין קריאות סגורות</td></tr>'}\n        </tbody></table></div></div>`}`;\n  $('#newcall').onclick = () => callDialog({});\n  bindCalls(main);\n});\n\n// ---------- alerts ----------\non(/^\\/alerts$/, async (m, q, main) => {\n  const open = q.get('all') !== '1';\n  const { alerts } = await api('/api/alerts?open=' + (open ? 1 : 0));\n  main.innerHTML = top('התרעות', `<a class=\"btn sec\" href=\"#/alerts${open ? '?all=1' : ''}\">${open ? 'הצג גם סגורות' : 'רק פתוחות'}</a>`) + `<div class=\"card\">${alertsTable(alerts)}</div>`;\n  bindAlerts(main);\n});\n\n// ---------- meter reads ----------\nfunction dateInput(name, t) { return `<input type=\"date\" name=\"${name}\" value=\"${new Date(t * 1000).toISOString().slice(0, 10)}\">`; }\nconst fromDate = (s) => Math.floor(new Date(s + 'T00:00:00').getTime() / 1000);\non(/^\\/reads$/, async (m, q, main) => {\n  const { customers } = await api('/api/customers');\n  const from = +(q.get('from') || nowS() - 62 * DAY), to = +(q.get('to') || nowS());\n  const cid = q.get('customer') || '';\n  const { reads } = await api(`/api/meter-reads?from=${from}&to=${to + DAY}${cid ? '&customer=' + cid : ''}`);\n  main.innerHTML = top('קריאות מונה', '<button class=\"btn sec\" id=\"x\">Excel</button><button class=\"btn sec\" id=\"p\">PDF</button>') + `\n    <div class=\"card noprint\"><form id=\"f\" class=\"row\"><div><label>לקוח</label><select name=\"customer\"><option value=\"\">כל הלקוחות</option>${customers.map((c) => `<option value=\"${c.id}\" ${String(c.id) === cid ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>\n      <div><label>מתאריך</label>${dateInput('from', from)}</div><div><label>עד תאריך</label>${dateInput('to', to)}</div><div style=\"flex:0\"><button class=\"btn\">הצג</button></div></form></div>\n    <div class=\"card\"><p class=\"small muted\">כל שורה = קריאה ששמרת. העמודות עם + מציגות כמה הודפס מאז הקריאה הקודמת של אותו מכשיר.</p>${readsTable(reads)}</div>`;\n  bindReadsDelete(main);\n  $('#f').onsubmit = (e) => { e.preventDefault(); const b = form(e.target); go(`/reads?from=${fromDate(b.from)}&to=${fromDate(b.to)}&customer=${b.customer}`); };\n  const exp = (k) => {\n    const h = ['תאריך', 'לקוח', 'מכשיר', 'מס׳ סידורי', 'מונה כולל', 'שחור-לבן', 'צבע', 'A3', 'הפרש כולל', 'הפרש ש\"ל', 'הפרש צבע', 'הפרש A3', 'הערה'];\n    const rows = reads.map((r) => [dt(r.ts), r.customer, r.label || r.model, r.serial, r.total, r.bw, r.color, r.large, r.d_total, r.d_bw, r.d_color, r.d_large, r.note || '']);\n    const sub = `${dd(from)} – ${dd(to)}`;\n    k === 'x' ? xlsx(`קריאות מונה ${sub}`, `קריאות מונה ${sub}`, h, rows) : printPdf('קריאות מונה', h, rows, sub);\n  };\n  $('#x').onclick = () => exp('x'); $('#p').onclick = () => exp('p');\n});\n\n// ---------- reports ----------\non(/^\\/reports$/, async (m, q, main) => {\n  const { customers } = await api('/api/customers');\n  const from = +(q.get('from') || nowS() - 30 * DAY), to = +(q.get('to') || nowS());\n  const cid = q.get('customer') || '';\n  const r = await api(`/api/reports/usage?from=${from}&to=${to + DAY}${cid ? '&customer=' + cid : ''}`);\n  const byC = {};\n  for (const x of r.rows) {\n    byC[x.customer_id] ||= { name: x.customer, id: x.customer_id, total: 0, bw: 0, color: 0, large: 0, n: 0 };\n    const o = byC[x.customer_id];\n    o.total += x.total || 0; o.bw += x.bw || 0; o.color += x.color || 0; o.large += x.large || 0; o.n++;\n  }\n  const custs = Object.values(byC).sort((a, b) => b.total - a.total);\n  const mx = Math.max(1, ...custs.map((x) => x.total));\n  main.innerHTML = top('דוחות שימוש', '<button class=\"btn sec\" id=\"x\">Excel</button><button class=\"btn sec\" id=\"p\">PDF</button>') + `\n    <div class=\"card noprint\"><form id=\"f\" class=\"row\"><div><label>לקוח</label><select name=\"customer\"><option value=\"\">כל הלקוחות</option>${customers.map((c) => `<option value=\"${c.id}\" ${String(c.id) === cid ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>\n      <div><label>מתאריך</label>${dateInput('from', from)}</div><div><label>עד תאריך</label>${dateInput('to', to)}</div><div style=\"flex:0\"><button class=\"btn\">הצג</button></div></form>\n      <p class=\"small muted\" style=\"margin:10px 0 0\">החישוב לפי הפרש המונים בתחילת ובסוף התקופה, מהנתונים שנאספו אוטומטית.</p></div>\n    ${!cid ? `<div class=\"card\"><h2>שימוש לפי לקוח</h2>${custs.length ? custs.map((x) => `<div class=\"hbar\"><a class=\"n\" href=\"#/customers/${x.id}\">${esc(x.name)}</a><div class=\"b\"><i style=\"width:${(x.total / mx) * 100}%\"></i></div><div class=\"v\">${fmt(x.total)}</div></div>`).join('') : '<div class=\"empty\">אין נתונים לתקופה</div>'}</div>` : ''}\n    <div class=\"card\"><h2>פירוט לפי מכשיר</h2><div class=\"tw\"><table><thead><tr><th>לקוח</th><th>מכשיר</th><th>סידורי</th><th class=\"num\">מונה בתחילה</th><th class=\"num\">מונה בסוף</th><th class=\"num\">סה\"כ</th><th class=\"num\">ש\"ל</th><th class=\"num\">צבע</th><th class=\"num\">A3</th></tr></thead><tbody>\n      ${r.rows.sort((a, b) => (b.total || 0) - (a.total || 0)).map((x) => `<tr class=\"click\" data-href=\"/devices/${x.id}\"><td>${esc(x.customer)}</td><td>${esc(x.label || x.model || '')}</td><td><span class=\"code small\">${esc(x.serial)}</span></td>\n        <td class=\"num\">${fmt(x.start_total)}</td><td class=\"num\">${fmt(x.end_total)}</td><td class=\"num\"><b>${fmt(x.total)}</b></td><td class=\"num\">${fmt(x.bw)}</td><td class=\"num\">${x.is_color ? fmt(x.color) : '—'}</td><td class=\"num\">${fmt(x.large)}</td></tr>`).join('')}\n      </tbody></table></div></div>`;\n  $$('tr[data-href]', main).forEach((tr) => (tr.onclick = () => go(tr.dataset.href)));\n  $('#f').onsubmit = (e) => { e.preventDefault(); const b = form(e.target); go(`/reports?from=${fromDate(b.from)}&to=${fromDate(b.to)}&customer=${b.customer}`); };\n  const exp = (k) => {\n    const h = ['לקוח', 'מכשיר', 'מס׳ סידורי', 'מונה בתחילה', 'מונה בסוף', 'סה\"כ עמודים', 'שחור-לבן', 'צבע', 'A3'];\n    const rows = r.rows.map((x) => [x.customer, x.label || x.model, x.serial, x.start_total, x.end_total, x.total, x.bw, x.color, x.large]);\n    const sub = `${dd(from)} – ${dd(to)}`;\n    k === 'x' ? xlsx(`דוח שימוש ${sub}`, `דוח שימוש ${sub}`, h, rows) : printPdf('דוח שימוש', h, rows, sub);\n  };\n  $('#x').onclick = () => exp('x'); $('#p').onclick = () => exp('p');\n});\n\n// ---------- offline import ----------\non(/^\\/import$/, async (m, q, main) => {\n  main.innerHTML = top('ייבוא קובץ אופליין') + `<div class=\"card\">\n    <p>לקוחות עם <b>גרסת אופליין</b> מפיקים מהתוכנה קובץ דוח מוצפן (<span class=\"code\">.mrt</span>) ושולחים לך במייל / וואטסאפ / דיסק-און-קי. גרור אותו לכאן והנתונים ייכנסו לכרטיס הלקוח.</p>\n    <div class=\"drop\" id=\"drop\">${I('file', 28)}<div>גרור קבצים לכאן או לחץ לבחירה</div><input type=\"file\" id=\"file\" accept=\".mrt,.json\" multiple hidden></div><div id=\"res\" style=\"margin-top:14px\"></div></div>`;\n  const drop = $('#drop'), file = $('#file');\n  const doFiles = async (files) => {\n    for (const f of files) {\n      const line = document.createElement('div');\n      line.className = 'banner blue';\n      line.textContent = `${f.name}: מייבא…`;\n      $('#res').prepend(line);\n      try {\n        const r = await api('/api/import', { method: 'POST', body: await f.text() });\n        line.innerHTML = `${I('check', 16)} ${esc(f.name)}: יובאו ${r.devices} מכשירים ל<a href=\"#/customers/${r.customer_id}\">${esc(r.customer)}</a>${r.alerts ? ` · ${r.alerts} התרעות חדשות` : ''}`;\n      } catch (e) { line.className = 'banner'; line.textContent = `${f.name}: ${e.message}`; }\n    }\n  };\n  drop.onclick = () => file.click();\n  file.onchange = () => doFiles(file.files);\n  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };\n  drop.ondragleave = () => drop.classList.remove('over');\n  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); doFiles(e.dataTransfer.files); };\n});\n\n// ---------- team ----------\non(/^\\/team$/, async (m, q, main) => {\n  if (ME.user.role === 'super' && !curDealer) { main.innerHTML = top('צוות') + '<div class=\"card empty\">בחר משכיר בתפריט כדי לנהל את הצוות שלו</div>'; return; }\n  const { users } = await api('/api/team');\n  main.innerHTML = top('צוות וטכנאים', '<button class=\"btn\" id=\"add\">+ הוספת טכנאי</button>') + `<div class=\"card\">\n    <p class=\"small muted\">טכנאי רואה לקוחות, מכשירים, התרעות וקריאות מונה, ומקבל התרעות לטלפון. הוא לא יכול למחוק לקוחות, ליצור תוכנות או לגשת למנוי.</p>\n    <div class=\"tw\"><table><thead><tr><th>שם</th><th>מייל</th><th>טלפון</th><th>תפקיד</th><th>כניסה אחרונה</th><th></th></tr></thead><tbody>\n    ${users.map((u) => `<tr><td>${esc(u.name || '')}</td><td>${esc(u.email)}</td><td>${esc(u.phone || '')}</td><td>${ROLE_HE[u.role]}${u.role === 'tech' && !u.last_login ? ' <span class=\"tag\">הוזמן</span>' : ''}</td><td class=\"small\">${ago(u.last_login)}</td>\n      <td>${u.role === 'tech' ? `<button class=\"btn sm bad\" data-del=\"${u.id}\">הסרה</button>` : ''}</td></tr>`).join('')}</tbody></table></div></div>`;\n  $('#add').onclick = () => modal('הוספת טכנאי', `<div class=\"f\"><label>שם</label><input name=\"name\" required></div><div class=\"f\"><label>מייל</label><input name=\"email\" type=\"email\" required></div><div class=\"f\"><label>טלפון</label><input name=\"phone\"></div><p class=\"small muted\">יישלח לטכנאי מייל עם קישור לבחירת סיסמה.</p>`, async (bg) => {\n    const r = await api('/api/team', { method: 'POST', body: form(bg) });\n    toast(r.warn || 'הטכנאי נוסף ונשלחה לו הזמנה', !!r.warn); route();\n  }, 'הוספה');\n  $$('[data-del]', main).forEach((b) => (b.onclick = async () => { if (await confirmBox('להסיר את הטכנאי?', 'הסרה')) { await api('/api/team/' + b.dataset.del, { method: 'DELETE' }); route(); } }));\n});\n\n// ---------- settings ----------\nasync function enablePush() {\n  if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('הדפדפן לא תומך בהתרעות. באייפון: פתח בספארי ← שתף ← \"הוסף למסך הבית\", ופתח מהאייקון.');\n  const perm = await Notification.requestPermission();\n  if (perm !== 'granted') throw new Error('ההרשאה להתרעות נדחתה');\n  const reg = await navigator.serviceWorker.ready;\n  const { key } = await api('/api/push/key');\n  let sub = await reg.pushManager.getSubscription();\n  if (!sub) {\n    const raw = atob(key.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((key.length + 3) % 4));\n    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, (c) => c.charCodeAt(0)) });\n  }\n  await api('/api/push/subscribe', { method: 'POST', body: { endpoint: sub.endpoint } });\n}\non(/^\\/settings$/, async (m, q, main) => {\n  const isDealer = ME.user.role === 'dealer';\n  const d = ME.dealer ? (await api('/api/dealer/settings')).dealer : null;\n  main.innerHTML = top('הגדרות') + `\n    <div class=\"card\"><h2>${I('mobile')} התרעות לטלפון</h2>\n      <p class=\"small muted\">התקן את המערכת כאפליקציה: באנדרואיד – תפריט כרום ← \"התקן אפליקציה\". באייפון – ספארי ← שתף ← \"הוסף למסך הבית\". אחר כך לחץ כאן מתוך האפליקציה:</p>\n      <div class=\"btns\"><button class=\"btn\" id=\"push\">הפעל התרעות במכשיר הזה</button><button class=\"btn sec\" id=\"ptest\">שלח התרעת בדיקה</button></div></div>\n    ${d && isDealer ? `<div class=\"card\"><h2>לוגו העסק</h2>\n      <p class=\"small muted\">הלוגו שלך יוצג בראש התפריט במקום OmniPrint, ו-OmniPrint יוצג בקטן מתחתיו. מומלץ לוגו רחב על רקע שקוף (PNG).</p>\n      <div style=\"display:flex;align-items:center;gap:16px;flex-wrap:wrap\">\n        <div class=\"logo-prev\">${d.has_logo ? `<img src=\"/logo/${d.id}?v=${d.logo_ver || 0}\" alt=\"לוגו\">` : '<span class=\"muted small\">אין לוגו</span>'}</div>\n        <label class=\"btn sec\" style=\"cursor:pointer\">העלאת לוגו<input type=\"file\" id=\"logofile\" accept=\"image/png,image/jpeg,image/webp,image/svg+xml\" hidden></label>\n        ${d.has_logo ? '<button class=\"btn bad\" id=\"logodel\">הסרה</button>' : ''}\n      </div></div>` : ''}\n    ${d && isDealer ? `<div class=\"card\"><h2>${I('calls')} קיצורי תקלות בדף פתיחת הקריאה</h2>\n      <p class=\"small muted\">אלה הכפתורים שהלקוח רואה אחרי סריקת ה-QR. אפשר לשנות שמות, להוסיף סוגים משלך ולבחור אייקון.</p>\n      <div id=\"iss-list\"></div>\n      <div class=\"btns\" style=\"margin-top:12px\"><button class=\"btn sec\" id=\"iss-add\">+ הוספת סוג</button><button class=\"btn\" id=\"iss-save\">שמירה</button><button class=\"btn sec\" id=\"iss-reset\">חזרה לברירת מחדל</button></div></div>` : ''}\n    ${d ? `<div class=\"card\"><h2>הגדרות העסק</h2><form id=\"df\">\n      <div class=\"row\"><div class=\"f\"><label>שם העסק</label><input name=\"company\" value=\"${esc(d.company)}\" ${isDealer ? '' : 'disabled'}></div><div class=\"f\"><label>טלפון</label><input name=\"phone\" value=\"${esc(d.phone || '')}\" ${isDealer ? '' : 'disabled'}></div></div>\n      <div class=\"row\"><div class=\"f\"><label>התרעת טונר נמוך מתחת ל- (%)</label><input name=\"toner_threshold\" type=\"number\" min=\"1\" max=\"50\" value=\"${d.toner_threshold}\" ${isDealer ? '' : 'disabled'}></div>\n      <div class=\"f\"><label>קריאת מונה אוטומטית בכל חודש ביום</label><select name=\"auto_read_day\" ${isDealer ? '' : 'disabled'}><option value=\"0\">כבוי</option>${Array.from({ length: 28 }, (_, i) => `<option value=\"${i + 1}\" ${d.auto_read_day === i + 1 ? 'selected' : ''}>${i + 1} לחודש</option>`).join('')}</select></div></div>\n      <h3 style=\"margin:18px 0 4px\">אילו התרעות לשלוח לטלפון ולמייל</h3>\n      <p class=\"small muted\" style=\"margin:0 0 8px\">כל ההתרעות תמיד מופיעות במסך \"התרעות\". כאן בוחרים רק על מה לקבל הודעה. ברירת המחדל: בלי הודעות.</p>\n      <div class=\"nkinds\">${(() => { let nk = []; try { nk = JSON.parse(d.notify_kinds || '[]'); } catch {} return [\n        ['toner', 'טונר נמוך / נגמר / חסר'], ['parts', 'תופים, יחידות ומיכל פסולת'], ['faults', 'תקלות: תקיעה, דלת פתוחה, נדרש טכנאי'],\n        ['offline', 'מכונה לא מגיבה ברשת'], ['agent', 'התוכנה אצל הלקוח מנותקת'], ['usb', 'מדפסת USB בלי מונה'],\n      ].map(([k, t]) => `<label class=\"chk\"><input type=\"checkbox\" name=\"nk_${k}\" ${nk.includes(k) ? 'checked' : ''} ${isDealer ? '' : 'disabled'}> ${t}</label>`).join(''); })()}</div>\n      <label class=\"chk\" style=\"margin-top:8px\"><input type=\"checkbox\" name=\"alert_email\" ${d.alert_email ? 'checked' : ''} ${isDealer ? '' : 'disabled'}> את ההתרעות שנבחרו – לשלוח גם במייל (בנוסף לטלפון)</label>\n      <label class=\"chk\" style=\"margin-top:8px\"><input type=\"checkbox\" name=\"qr_email\" ${d.qr_email ? 'checked' : ''} ${isDealer ? '' : 'disabled'}> קריאות שלקוחות פותחים ב-QR – שלח גם במייל (התרעה לטלפון נשלחת תמיד)</label>\n      ${isDealer ? '<div style=\"margin-top:14px\"><button class=\"btn\">שמירה</button></div>' : ''}</form></div>` : ''}\n    <div class=\"card\" id=\"tfa\"><h2>${I('lock')} אימות דו-שלבי</h2>${ME.user.totp\n      ? `<p><span class=\"tag ok\">פעיל</span> בכל כניסה יידרש גם קוד מאפליקציית האימות בטלפון.</p>\n         <div class=\"btns\"><button class=\"btn sec\" id=\"tfa-rc\">קודי שחזור חדשים</button><button class=\"btn bad\" id=\"tfa-off\">ביטול אימות דו-שלבי</button></div>`\n      : `<p class=\"muted\">מוסיף שכבת הגנה: גם מי שישיג את הסיסמה לא יוכל להיכנס בלי הטלפון שלך.${ME.user.role === 'super' ? ' <b>חובה לחשבון המנהל הראשי.</b>' : ' מומלץ מאוד.'}</p>\n         <button class=\"btn\" id=\"tfa-on\">הפעלת אימות דו-שלבי</button>`}</div>\n    <div class=\"card\"><h2>שינוי סיסמה</h2><form id=\"pf\" class=\"row\"><div><label>סיסמה נוכחית</label><input name=\"old\" type=\"password\" required></div><div><label>סיסמה חדשה</label><input name=\"password\" type=\"password\" minlength=\"8\" required></div><div style=\"flex:0\"><button class=\"btn\">עדכון</button></div></form></div>`;\n  if ($('#iss-list')) {\n    const ICON_HE = { jam: 'תקיעה', toner: 'טונר', noprint: 'לא מדפיסה', quality: 'איכות', paper: 'נייר', scan: 'סריקה', error: 'שגיאה', network: 'רשת', wrench: 'כלי עבודה', staple: 'סיכות/גימור', phone: 'טלפון', other: 'אחר' };\n    let { issues, icons, paths } = await api('/api/dealer/report-issues');\n    const tileIcon = (k) => `<svg width=\"22\" height=\"22\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"${paths[k] || paths.other}\"/></svg>`;\n    const draw = () => {\n      $('#iss-list').innerHTML = issues.map((x, i) => `<div class=\"row\" style=\"margin-bottom:8px;align-items:center\">\n        <div style=\"flex:0 0 32px;min-width:32px;color:var(--pri)\">${tileIcon(x.icon)}</div>\n        <div style=\"flex:3\"><input data-i=\"${i}\" data-k=\"label\" value=\"${esc(x.label)}\" maxlength=\"40\" aria-label=\"שם הקיצור\"></div>\n        <div style=\"flex:1.4\"><select data-i=\"${i}\" data-k=\"icon\" aria-label=\"אייקון\">${icons.map((ic) => `<option value=\"${ic}\" ${ic === x.icon ? 'selected' : ''}>${ICON_HE[ic] || ic}</option>`).join('')}</select></div>\n        <div style=\"flex:0 0 auto;min-width:0\" class=\"btns\"><button class=\"btn sm sec\" data-up=\"${i}\" aria-label=\"למעלה\" ${i === 0 ? 'disabled' : ''}>&uarr;</button><button class=\"btn sm bad\" data-del=\"${i}\" aria-label=\"מחיקה\">&times;</button></div></div>`).join('');\n      $$('#iss-list [data-k]').forEach((el) => (el.oninput = el.onchange = () => { issues[+el.dataset.i][el.dataset.k] = el.value; if (el.dataset.k === 'icon') draw(); }));\n      $$('#iss-list [data-del]').forEach((b) => (b.onclick = () => { issues.splice(+b.dataset.del, 1); draw(); }));\n      $$('#iss-list [data-up]').forEach((b) => (b.onclick = () => { const i = +b.dataset.up; [issues[i - 1], issues[i]] = [issues[i], issues[i - 1]]; draw(); }));\n    };\n    draw();\n    $('#iss-add').onclick = () => { if (issues.length >= 16) return toast('עד 16 סוגים', true); issues.push({ label: '', icon: 'wrench' }); draw(); $$('#iss-list input').pop().focus(); };\n    $('#iss-save').onclick = async () => { try { issues = (await api('/api/dealer/report-issues', { method: 'PUT', body: { issues } })).issues; draw(); toast('נשמר – הלקוחות יראו את הקיצורים החדשים'); } catch (e) { fail(e); } };\n    $('#iss-reset').onclick = async () => { if (!(await confirmBox('לחזור לרשימת ברירת המחדל?'))) return; issues = (await api('/api/dealer/report-issues', { method: 'PUT', body: { reset: true } })).issues; draw(); };\n  }\n  const lf = $('#logofile');\n  if (lf) lf.onchange = async () => {\n    const f = lf.files[0];\n    if (!f) return;\n    try {\n      const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });\n      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('לא ניתן לקרוא את התמונה')); i.src = url; });\n      const scale = Math.min(1, 480 / img.width, 160 / img.height);\n      const c = document.createElement('canvas');\n      c.width = Math.max(1, Math.round(img.width * scale)); c.height = Math.max(1, Math.round(img.height * scale));\n      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);\n      await api('/api/dealer/logo', { method: 'PUT', body: { data: c.toDataURL('image/png') } });\n      ME = await api('/api/me'); $('#app').innerHTML = ''; toast('הלוגו עודכן'); route();\n    } catch (e) { fail(e); }\n  };\n  const ld = $('#logodel');\n  if (ld) ld.onclick = async () => { await api('/api/dealer/logo', { method: 'DELETE' }).catch(fail); ME = await api('/api/me'); $('#app').innerHTML = ''; route(); };\n  $('#push').onclick = async () => { try { await enablePush(); toast('ההתרעות הופעלו במכשיר הזה ✔'); } catch (e) { fail(e); } };\n  $('#ptest').onclick = async () => { try { const r = await api('/api/push/test', { method: 'POST' }); toast(r.sent.length ? 'נשלחה התרעת בדיקה' : 'אין מכשירים רשומים – הפעל התרעות קודם', !r.sent.length); } catch (e) { fail(e); } };\n  if (d && isDealer) $('#df').onsubmit = async (e) => { e.preventDefault(); try { await api('/api/dealer/settings', { method: 'PUT', body: form(e.target) }); ME = await api('/api/me'); toast('נשמר'); } catch (er) { fail(er); } };\n  const showCodes = (codes) => {\n    const bg = modal('קודי שחזור – שמור אותם!', `<p>אם תאבד את הטלפון, כל קוד מאפשר כניסה <b>פעם אחת</b>. שמור אותם במקום בטוח (מודפס או בכספת סיסמאות). הם לא יוצגו שוב.</p>\n      <div style=\"display:grid;grid-template-columns:1fr 1fr;gap:8px;direction:ltr;font-family:Consolas,monospace;font-size:16px;background:#f3f5f8;padding:14px;border-radius:10px\">${codes.map((c) => `<div>${c}</div>`).join('')}</div>\n      <div class=\"btns\" style=\"margin-top:12px\"><button class=\"btn sec\" id=\"cpy\">העתקה</button></div>`);\n    $('#cpy', bg).onclick = () => { navigator.clipboard.writeText(codes.join('\\n')); toast('הועתק'); };\n  };\n  const on2 = $('#tfa-on');\n  if (on2) on2.onclick = async () => {\n    try {\n      const r = await api('/api/me/2fa/setup', { method: 'POST' });\n      const bg = modal('הפעלת אימות דו-שלבי', `<ol style=\"padding-right:18px;line-height:1.8;margin-top:0\">\n        <li>התקן בטלפון <b>Google Authenticator</b> או <b>Microsoft Authenticator</b></li><li>סרוק את הקוד (או הזן ידנית את המפתח)</li><li>הזן את הקוד בן 6 הספרות שמופיע באפליקציה</li></ol>\n        <div style=\"text-align:center\">${qrSvg(r.uri, 5)}</div>\n        <p class=\"small\" style=\"text-align:center\">מפתח להזנה ידנית:<br><span class=\"code\" style=\"font-size:14px;letter-spacing:1px\">${r.secret.match(/.{1,4}/g).join(' ')}</span></p>\n        <div class=\"f\"><label>קוד מהאפליקציה</label><input name=\"code\" inputmode=\"numeric\" maxlength=\"6\" style=\"font-size:22px;text-align:center;letter-spacing:6px;direction:ltr\"></div>`, async (b) => {\n        const res = await api('/api/me/2fa/enable', { method: 'POST', body: { code: val(b, 'code') } });\n        ME = await api('/api/me');\n        toast('האימות הדו-שלבי הופעל ✔');\n        route();\n        setTimeout(() => showCodes(res.recovery), 300);\n      }, 'הפעלה');\n      $('.modal svg', bg).style.cssText = 'width:200px;height:200px';\n    } catch (e) { fail(e); }\n  };\n  const off = $('#tfa-off');\n  if (off) off.onclick = () => modal('ביטול אימות דו-שלבי', `<p class=\"muted\">לא מומלץ. החשבון יהיה מוגן בסיסמה בלבד.</p>\n    <div class=\"f\"><label>סיסמה</label><input name=\"password\" type=\"password\"></div><div class=\"f\"><label>קוד מהאפליקציה (או קוד שחזור)</label><input name=\"code\" style=\"direction:ltr\"></div>`, async (b) => {\n    await api('/api/me/2fa/disable', { method: 'POST', body: form(b) }); ME = await api('/api/me'); toast('בוטל'); route();\n  }, 'ביטול האימות');\n  const rc = $('#tfa-rc');\n  if (rc) rc.onclick = () => modal('קודי שחזור חדשים', `<p class=\"muted small\">הקודים הישנים יבוטלו.</p><div class=\"f\"><label>קוד מהאפליקציה</label><input name=\"code\" inputmode=\"numeric\" style=\"direction:ltr\"></div>`, async (b) => {\n    const r = await api('/api/me/2fa/recovery', { method: 'POST', body: form(b) }); setTimeout(() => showCodes(r.recovery), 200);\n  }, 'יצירה');\n  $('#pf').onsubmit = async (e) => { e.preventDefault(); try { await api('/api/me/password', { method: 'POST', body: form(e.target) }); toast('הסיסמה עודכנה'); e.target.reset(); } catch (er) { fail(er); } };\n});\n\n// ---------- billing ----------\non(/^\\/billing$/, async (m, q, main) => {\n  const b = await api('/api/billing');\n  const l = b.license;\n  const status = l.ok ? (l.plan === 'trial' ? `תקופת ניסיון – נותרו ${l.days} ימים` : l.plan === 'free' ? 'חשבון חינם' : `מנוי ${PLAN_HE[l.plan] || l.plan} בתוקף עד ${dd(l.until)}`) : 'המנוי לא בתוקף';\n  main.innerHTML = top('מנוי ותשלום') + `\n    ${q.get('paid') ? '<div class=\"banner blue\">תודה! התשלום מתעדכן – זה יכול לקחת דקה. רענן את הדף.</div>' : ''}\n    <div class=\"card\"><h2>סטטוס</h2><p style=\"font-size:18px\"><span class=\"tag ${l.ok ? 'ok' : 'critical'}\" style=\"font-size:14px\">${l.ok ? 'פעיל' : 'לא בתוקף'}</span> ${status}</p></div>\n    <div class=\"grid g2\">\n      <div class=\"card\"><h2>מנוי חודשי</h2><div class=\"kpi\" style=\"border:0;padding:0\"><div class=\"v\">${b.prices.monthly ? '₪' + esc(b.prices.monthly) : '—'}</div><div class=\"l\">לחודש · מתחדש אוטומטית</div></div><div style=\"margin-top:14px\"><button class=\"btn\" data-plan=\"monthly\" ${b.enabled ? '' : 'disabled'}>לתשלום</button></div></div>\n      <div class=\"card\"><h2>מנוי שנתי</h2><div class=\"kpi\" style=\"border:0;padding:0\"><div class=\"v\">${b.prices.yearly ? '₪' + esc(b.prices.yearly) : '—'}</div><div class=\"l\">לשנה · תשלום מראש</div></div><div style=\"margin-top:14px\"><button class=\"btn\" data-plan=\"yearly\" ${b.enabled ? '' : 'disabled'}>לתשלום</button></div></div>\n    </div>\n    ${!b.enabled ? '<div class=\"banner\">הסליקה עדיין לא הופעלה במערכת. לחידוש פנה למנהל המערכת.</div>' : ''}\n    <div class=\"card\"><h2>היסטוריית תשלומים</h2>${b.payments.length ? `<table><thead><tr><th>תאריך</th><th>מסלול</th><th>סכום</th><th>סטטוס</th></tr></thead><tbody>${b.payments.map((p) => `<tr><td>${dd(p.created_at)}</td><td>${PLAN_HE[p.plan] || p.plan}</td><td>₪${esc(p.amount)}</td><td>${p.status === 'paid' ? '<span class=\"tag ok\">שולם</span>' : '<span class=\"tag critical\">נכשל</span>'}</td></tr>`).join('')}</tbody></table>` : '<div class=\"empty\">אין תשלומים</div>'}</div>`;\n  $$('[data-plan]', main).forEach((btn) => (btn.onclick = async () => {\n    btn.disabled = true;\n    try { const r = await api('/api/billing/checkout', { method: 'POST', body: { plan: btn.dataset.plan } }); location.href = r.url; } catch (e) { fail(e); btn.disabled = false; }\n  }));\n}, { role: ['dealer'], nav: 'billing' });\n\n// ---------- admin ----------\non(/^\\/admin\\/dealers$/, async (m, q, main) => {\n  const { dealers } = await api('/api/admin/dealers');\n  DEALERS = dealers;\n  const lic = (d) => d.license.ok ? (d.license.plan === 'trial' ? `<span class=\"tag blue\">ניסיון · ${d.license.days} ימים</span>` : `<span class=\"tag ok\">${PLAN_HE[d.license.plan] || d.license.plan}${d.license.until ? ' עד ' + dd(d.license.until) : ''}</span>`) : `<span class=\"tag critical\">${d.license.reason === 'disabled' ? 'מושבת' : 'פג תוקף'}</span>`;\n  main.innerHTML = top('משכירים', '<button class=\"btn\" id=\"add\">+ משכיר חדש</button>') + `<div class=\"card\"><div class=\"tw\"><table><thead><tr><th>עסק</th><th>בעלים</th><th>מייל</th><th>טלפון</th><th class=\"num\">לקוחות</th><th class=\"num\">מכשירים</th><th class=\"num\">תוכנות</th><th>רישיון</th><th>נרשם</th><th></th></tr></thead><tbody>\n    ${dealers.map((d) => `<tr class=\"click\" data-sum=\"${d.id}\"><td><b>${esc(d.company)}</b></td><td>${esc(d.owner || '')}</td><td>${esc(d.email || '')}${d.verified ? '' : ' <span class=\"tag warning\">לא אומת</span>'}</td><td>${esc(d.phone || '')}</td>\n      <td class=\"num\">${d.customers}</td><td class=\"num\">${d.devices}</td><td class=\"num\">${d.agents}</td><td>${lic(d)}</td><td class=\"small\">${dd(d.created_at)}</td>\n      <td><div class=\"btns\"><button class=\"btn sm sec\" data-edit=\"${d.id}\">עריכה</button><button class=\"btn sm sec\" data-view=\"${d.id}\">צפייה</button></div></td></tr>`).join('')}</tbody></table></div></div>`;\n  const viewDealer = (id) => { curDealer = String(id); localStorage.setItem('dealer', curDealer); $('#app').innerHTML = ''; knownCalls = null; go('/customers'); };\n  $$('tr[data-sum]', main).forEach((tr) => (tr.onclick = (e) => {\n    if (e.target.closest('button')) return;\n    const d = dealers.find((x) => String(x.id) === tr.dataset.sum);\n    modal(d.company, `<div class=\"kpis\" style=\"grid-template-columns:repeat(3,1fr)\">\n        <div class=\"kpi\"><div class=\"l\">לקוחות</div><div class=\"v\">${fmt(d.customers)}</div></div><div class=\"kpi\"><div class=\"l\">מכשירים</div><div class=\"v\">${fmt(d.devices)}</div></div><div class=\"kpi\"><div class=\"l\">תוכנות מותקנות</div><div class=\"v\">${fmt(d.agents)}</div></div></div>\n      <table class=\"kv\" style=\"margin-top:14px\"><tr><td class=\"muted\">בעלים</td><td>${esc(d.owner || '')} · ${esc(d.email || '')}</td></tr><tr><td class=\"muted\">טלפון</td><td>${esc(d.phone || '')}</td></tr>\n      <tr><td class=\"muted\">מנוי</td><td>${lic(d)}</td></tr><tr><td class=\"muted\">נוצר</td><td>${dd(d.created_at)}</td></tr></table>`,\n      () => viewDealer(d.id), 'צפייה בלקוחות של המשכיר');\n  }));\n  $$('[data-view]', main).forEach((b) => (b.onclick = () => viewDealer(b.dataset.view)));\n  $$('[data-edit]', main).forEach((b) => (b.onclick = () => {\n    const d = dealers.find((x) => String(x.id) === b.dataset.edit);\n    const ds = (t) => (t ? new Date(t * 1000).toISOString().slice(0, 10) : '');\n    modal(`עריכת ${d.company}`, `<div class=\"f\"><label>שם העסק</label><input name=\"company\" value=\"${esc(d.company)}\"></div>\n      <div class=\"row\"><div class=\"f\"><label>מסלול</label><select name=\"plan\">${['trial', 'monthly', 'yearly', 'free'].map((p) => `<option value=\"${p}\" ${d.plan === p ? 'selected' : ''}>${PLAN_HE[p]}</option>`).join('')}</select></div>\n      <div class=\"f\"><label>סטטוס</label><select name=\"status\"><option value=\"active\" ${d.status === 'active' ? 'selected' : ''}>פעיל</option><option value=\"disabled\" ${d.status === 'disabled' ? 'selected' : ''}>מושבת</option></select></div></div>\n      <div class=\"row\"><div class=\"f\"><label>סיום ניסיון</label><input type=\"date\" name=\"trial_ends\" value=\"${ds(d.trial_ends)}\"></div><div class=\"f\"><label>שולם עד</label><input type=\"date\" name=\"paid_until\" value=\"${ds(d.paid_until)}\"></div></div>\n      ${!d.verified ? '<label class=\"chk\"><input type=\"checkbox\" name=\"verify\"> סמן את המייל כמאומת</label>' : ''}\n      <label class=\"chk\"><input type=\"checkbox\" name=\"reset_2fa\"> אפס אימות דו-שלבי לבעל החשבון (אם איבד את הטלפון)</label>`, async (bg) => {\n      const f = form(bg);\n      await api('/api/admin/dealers/' + d.id, { method: 'PUT', body: { ...f, trial_ends: f.trial_ends ? fromDate(f.trial_ends) + DAY - 1 : null, paid_until: f.paid_until ? fromDate(f.paid_until) + DAY - 1 : null } });\n      route();\n    });\n  }));\n  $('#add').onclick = () => modal('משכיר חדש', `<div class=\"f\"><label>שם העסק</label><input name=\"company\" required></div><div class=\"row\"><div class=\"f\"><label>שם</label><input name=\"name\"></div><div class=\"f\"><label>טלפון</label><input name=\"phone\"></div></div>\n    <div class=\"f\"><label>מייל</label><input name=\"email\" type=\"email\" required></div><div class=\"f\"><label>מסלול</label><select name=\"plan\"><option value=\"trial\">ניסיון 14 יום</option><option value=\"free\">חינם</option></select></div>\n    <p class=\"small muted\">יישלח למשכיר מייל לבחירת סיסמה.</p>`, async (bg) => {\n    const r = await api('/api/admin/dealers', { method: 'POST', body: form(bg) });\n    if (r.warn) modal('המשכיר נוצר', `<p>${esc(r.warn)}</p><p>קישור לבחירת סיסמה:</p><input value=\"${esc(r.link)}\" readonly>`);\n    else toast('המשכיר נוצר ונשלחה הזמנה');\n    route();\n  }, 'יצירה');\n}, { role: ['super'], nav: 'a-dealers' });\n\non(/^\\/admin\\/settings$/, async (m, q, main) => {\n  const { settings: s } = await api('/api/admin/settings');\n  const inp = (k, label, type = 'text', ph = '') => `<div class=\"f\"><label>${label}</label><input name=\"${k}\" type=\"${type}\" value=\"${esc(s[k])}\" placeholder=\"${esc(ph)}\" ${type === 'password' ? 'autocomplete=\"new-password\"' : ''}></div>`;\n  main.innerHTML = top('הגדרות מערכת') + `<form id=\"f\">\n    <div class=\"card\"><h2>${I('mail')} שרת דואר יוצא (SMTP)</h2><p class=\"small muted\">משמש לאימות מייל, שחזור סיסמה, התרעות ודוחות. ב-Gmail: smtp.gmail.com · פורט 465 · SSL · סיסמת אפליקציה (לא הסיסמה הרגילה).</p>\n      <div class=\"row\">${inp('smtp_host', 'שרת', 'text', 'smtp.gmail.com')}${inp('smtp_port', 'פורט', 'number', '465')}\n      <div class=\"f\"><label>אבטחה</label><select name=\"smtp_secure\"><option value=\"ssl\" ${s.smtp_secure === 'ssl' || !s.smtp_secure ? 'selected' : ''}>SSL (465)</option><option value=\"starttls\" ${s.smtp_secure === 'starttls' ? 'selected' : ''}>STARTTLS (587)</option></select></div></div>\n      <div class=\"row\">${inp('smtp_user', 'שם משתמש')}${s.smtp_pass_env ? '<div class=\"f\"><label>סיסמה</label><div class=\"tag ok\" style=\"margin-top:8px\">מוגדרת כ-Secret ב-Cloudflare (SMTP_PASS)</div></div>' : inp('smtp_pass', 'סיסמה (נשמרת מוצפנת)', 'password')}</div>\n      <div class=\"row\">${inp('smtp_from', 'כתובת שולח', 'email', 'mirotechsol@gmail.com')}${inp('smtp_from_name', 'שם שולח', 'text', 'OmniPrint')}</div>\n      <div class=\"row\"><div class=\"f\"><label>שליחת מייל בדיקה אל</label><input id=\"tto\" type=\"email\" value=\"${esc(ME.user.email)}\"></div><div style=\"flex:0\"><button type=\"button\" class=\"btn sec\" id=\"test\">שמור ושלח בדיקה</button></div></div></div>\n    <div class=\"card\"><h2>${I('billing')} סליקה – Grow</h2><p class=\"small muted\">את userId ו-pageCode מקבלים מ-Grow לאחר פתיחת גישת API. לחיוב חודשי מתחדש נדרש pageCode ייעודי להוראת קבע.</p>\n      <div class=\"row\"><div class=\"f\"><label>סביבה</label><select name=\"grow_env\"><option value=\"sandbox\" ${s.grow_env !== 'production' ? 'selected' : ''}>בדיקות (Sandbox)</option><option value=\"production\" ${s.grow_env === 'production' ? 'selected' : ''}>אמיתית (Production)</option></select></div>${inp('grow_user_id', 'userId')}${inp('grow_api_key', 'apiKey (אם נדרש)', 'password')}</div>\n      <div class=\"row\">${inp('grow_page_monthly', 'pageCode – חודשי מתחדש')}${inp('grow_page_yearly', 'pageCode – תשלום שנתי')}</div>\n      <div class=\"row\">${inp('price_monthly', 'מחיר חודשי (₪)', 'number')}${inp('price_yearly', 'מחיר שנתי (₪)', 'number')}</div>\n      ${s.grow_notify_url ? `<p class=\"small\">כתובת Webhook (נשלחת אוטומטית בכל תשלום): <span class=\"code\">${esc(s.grow_notify_url)}</span></p>` : ''}</div>\n    <div class=\"card\"><h2>${I('system')} תוכנת הסוכן</h2>\n      ${inp('installer_url', 'קישור לקובץ ההתקנה (GitHub Release)', 'url', 'https://github.com/USER/REPO/releases/latest/download/MirotechMeter_Setup.exe')}\n      <p class=\"small muted\">${s.has_r2 ? 'מחובר ל-R2: אם קיים installer.exe בדלי, הוא ישמש במקום הקישור.' : 'אפשר גם לחבר דלי R2 בשם FILES ולהעלות אליו installer.exe.'}</p>\n      <div class=\"row\">${inp('snmp_communities', 'SNMP communities (מופרד בפסיקים)', 'text', 'public')}${inp('poll_minutes', 'תדירות קריאה (דקות)', 'number', '15')}</div>\n      ${inp('app_url', 'כתובת המערכת', 'url')}\n      ${inp('alt_server_urls', 'כתובות גיבוי לסוכן (מופרד בפסיקים)', 'text', 'https://printers.mirotechsol.workers.dev')}\n      <p class=\"small muted\">אם הכתובת הראשית חסומה אצל לקוח, הסוכן ינסה אוטומטית את כתובות הגיבוי.</p></div>\n    <button class=\"btn\">שמירת כל ההגדרות</button></form>`;\n  const save = () => api('/api/admin/settings', { method: 'PUT', body: form($('#f')) });\n  $('#f').onsubmit = async (e) => { e.preventDefault(); try { await save(); toast('נשמר'); route(); } catch (er) { fail(er); } };\n  $('#test').onclick = async () => { try { await save(); await api('/api/admin/smtp-test', { method: 'POST', body: { to: $('#tto').value } }); toast('נשלח מייל בדיקה ✔'); } catch (er) { fail(er); } };\n}, { role: ['super'], nav: 'a-settings' });\n\non(/^\\/admin\\/profiles$/, async (m, q, main) => {\n  const { profiles } = await api('/api/admin/profiles');\n  const example = JSON.stringify({ verified: false, counters: { total: '1.3.6.1.2.1.43.10.2.1.4.1.1', bw: '', color: '', large: '' }, table: { name_col: '', value_col: '', rules: { bw: { match: 'b&w', mode: 'sum' } } } }, null, 2);\n  main.innerHTML = top('פרופילי יצרנים', '<button class=\"btn\" id=\"add\">+ פרופיל</button>') + `<div class=\"card\">\n    <p class=\"small muted\">כל המדפסות נקראות דרך התקן הכללי (Printer-MIB): יצרן, דגם, סידורי, טונרים, מונה כולל ותקלות. פרופיל יצרן מוסיף פיצול מונים (שחור-לבן / צבע / A3) לפי OIDs ייעודיים. הסוכנים מתעדכנים אוטומטית.\n    <br>פרופילים מסומנים \"לא מאומת\" – יש לאמת מול סריקת SNMP ממכשיר אמיתי (מסך \"סריקות SNMP\").</p>\n    <div class=\"tw\"><table><thead><tr><th>שם</th><th>יצרן (regex)</th><th>דגם (regex)</th><th>מצב</th><th>עודכן</th><th></th></tr></thead><tbody>\n    ${profiles.map((p) => { let o = {}; try { o = JSON.parse(p.oids); } catch {} return `<tr><td><b>${esc(p.name)}</b></td><td><span class=\"code\">${esc(p.match_vendor || '')}</span></td><td><span class=\"code\">${esc(p.match_model || '')}</span></td><td>${o.verified ? '<span class=\"tag ok\">מאומת</span>' : '<span class=\"tag warning\">לא מאומת</span>'}</td><td class=\"small\">${dd(p.updated_at)}</td><td><button class=\"btn sm sec\" data-edit=\"${p.id}\">עריכה</button></td></tr>`; }).join('')}</tbody></table></div></div>`;\n  const edit = (p = {}) => {\n    const bg = modal(p.id ? 'עריכת פרופיל' : 'פרופיל חדש', `<div class=\"f\"><label>שם</label><input name=\"name\" value=\"${esc(p.name)}\"></div>\n      <div class=\"row\"><div class=\"f\"><label>התאמת יצרן (regex)</label><input name=\"match_vendor\" value=\"${esc(p.match_vendor)}\" dir=\"ltr\"></div><div class=\"f\"><label>התאמת דגם (regex)</label><input name=\"match_model\" value=\"${esc(p.match_model)}\" dir=\"ltr\"></div></div>\n      <div class=\"f\"><label>הגדרות (JSON)</label><textarea name=\"oids\" style=\"min-height:240px\">${esc(p.oids ? JSON.stringify(JSON.parse(p.oids), null, 2) : example)}</textarea></div>\n      ${p.id ? '<button class=\"btn sm bad\" id=\"delp\" type=\"button\">מחיקה</button>' : ''}`, async (b) => {\n      const f = form(b);\n      await api('/api/admin/profiles' + (p.id ? '/' + p.id : ''), { method: p.id ? 'PUT' : 'POST', body: f });\n      route();\n    });\n    $('.modal', bg).style.maxWidth = '720px';\n    const del = $('#delp', bg);\n    if (del) del.onclick = async () => { bg.remove(); if (await confirmBox('למחוק את הפרופיל?', 'מחיקה')) { await api('/api/admin/profiles/' + p.id, { method: 'DELETE' }); route(); } };\n  };\n  $('#add').onclick = () => edit();\n  $$('[data-edit]', main).forEach((b) => (b.onclick = () => edit(profiles.find((x) => String(x.id) === b.dataset.edit))));\n}, { role: ['super'], nav: 'a-profiles' });\n\non(/^\\/admin\\/walks$/, async (m, q, main) => {\n  const { walks } = await api('/api/admin/walks');\n  main.innerHTML = top('סריקות SNMP') + `<div class=\"card\"><p class=\"small muted\">כשסוכן פוגש מדפסת צבעונית בלי פרופיל, הוא מעלה סריקה מלאה (snmpwalk) פעם אחת לכל דגם. מהסריקה בונים פרופיל יצרן חדש.</p>\n    ${walks.length ? `<div class=\"tw\"><table><thead><tr><th>תאריך</th><th>יצרן</th><th>דגם</th><th class=\"num\">גודל</th><th></th></tr></thead><tbody>\n    ${walks.map((w) => `<tr><td class=\"small\">${dt(w.created_at)}</td><td>${esc(w.manufacturer || '')}</td><td>${esc(w.model || '')}</td><td class=\"num\">${fmt(Math.round(w.size / 1024))} KB</td>\n      <td><div class=\"btns\"><button class=\"btn sm\" data-sug=\"${w.id}\">הצע פרופיל</button><a class=\"btn sm sec\" href=\"/api/admin/walks/${w.id}\" target=\"_blank\">הורדה</a><button class=\"btn sm bad\" data-del=\"${w.id}\">מחיקה</button></div></td></tr>`).join('')}</tbody></table></div>` : '<div class=\"empty\">אין סריקות עדיין</div>'}</div>`;\n  $$('[data-del]', main).forEach((b) => (b.onclick = async () => { if (await confirmBox('למחוק את הסריקה?', 'מחיקה')) { await api('/api/admin/walks/' + b.dataset.del, { method: 'DELETE' }); route(); } }));\n  $$('[data-sug]', main).forEach((b) => (b.onclick = async () => {\n    let s;\n    try { s = await api(`/api/admin/walks/${b.dataset.sug}/suggest`); } catch (e) { return fail(e); }\n    const pv = (p) => p ? `<div class=\"kpis\" style=\"grid-template-columns:repeat(4,1fr);margin:10px 0\">\n        <div class=\"kpi\"><div class=\"l\">מונה כולל</div><div class=\"v\">${fmt(p.total)}</div></div><div class=\"kpi\"><div class=\"l\">שחור-לבן</div><div class=\"v\">${fmt(p.bw)}</div></div>\n        <div class=\"kpi\"><div class=\"l\">צבע</div><div class=\"v\">${fmt(p.color)}</div></div><div class=\"kpi\"><div class=\"l\">A3</div><div class=\"v\">${fmt(p.large)}</div></div></div>` : '';\n    if (!s.oids) return modal('הצעת פרופיל', `<p>${esc(s.note)}</p>${pv(s.preview)}`, null);\n    const tag = s.method === 'template' ? '<span class=\"tag ok\">דגם מוכר – מאומת</span>' : '<span class=\"tag warning\">הצעה אוטומטית – לבדוק מול דף המונים במכונה</span>';\n    const cand = (s.candidates || []).length > 1 ? `<div class=\"f\"><label>זוגות אפשריים (ש\"ל / צבע)</label><select id=\"cand\">${s.candidates.map((c, i) => `<option value=\"${i}\">${fmt(c.bw_val)} / ${fmt(c.color_val)}${c.exact ? '' : ' (≈)'} · …${esc(c.bw.split('.').slice(-4).join('.'))}</option>`).join('')}</select></div>` : '';\n    const bg = modal('הצעת פרופיל', `<p>${tag}</p><p class=\"small muted\">${esc(s.note)}</p><div id=\"pv\">${pv(s.preview)}</div>${cand}\n      ${s.method === 'heuristic' ? '<button type=\"button\" class=\"btn sm sec\" id=\"swap\">החלף בין ש\"ל לצבע</button>' : ''}\n      <div class=\"f\"><label>שם</label><input name=\"name\" value=\"${esc(s.name)}\"></div>\n      <div class=\"row\"><div class=\"f\"><label>התאמת יצרן (regex)</label><input name=\"match_vendor\" value=\"${esc(s.match_vendor)}\" dir=\"ltr\"></div><div class=\"f\"><label>התאמת דגם (regex)</label><input name=\"match_model\" value=\"${esc(s.match_model)}\" dir=\"ltr\"></div></div>\n      <div class=\"f\"><label>הגדרות (JSON)</label><textarea name=\"oids\" style=\"min-height:160px\" dir=\"ltr\">${esc(JSON.stringify(s.oids, null, 2))}</textarea></div>`, async (m2) => {\n      await api('/api/admin/profiles', { method: 'POST', body: form(m2) });\n      toast('הפרופיל נשמר – הסוכנים יתעדכנו בקריאה הבאה');\n    }, 'שמירת פרופיל');\n    $('.modal', bg).style.maxWidth = '720px';\n    let cur = s.candidates ? { ...s.candidates[0] } : null;\n    const apply = () => {\n      if (!cur) return;\n      $('[name=oids]', bg).value = JSON.stringify({ verified: false, counters: { bw: cur.bw, color: cur.color } }, null, 2);\n      $('#pv', bg).innerHTML = pv({ total: s.preview.total, bw: cur.bw_val, color: cur.color_val, large: null });\n    };\n    const cs = $('#cand', bg); if (cs) cs.onchange = () => { cur = { ...s.candidates[+cs.value] }; apply(); };\n    const sw = $('#swap', bg); if (sw) sw.onclick = () => { cur = { bw: cur.color, color: cur.bw, bw_val: cur.color_val, color_val: cur.bw_val }; apply(); };\n  }));\n}, { role: ['super'], nav: 'a-walks' });\n\n// nav keys for non-admin routes\nfor (const r of ROUTES) if (!r.nav && !r.public) {\n  const k = { '/^\\\\/$/': 'dash' }[String(r.re)] || String(r.re).replace(/[^a-z]/g, ' ').trim().split(' ')[0];\n  r.nav = { audit: 'audit', calls: 'calls', customers: 'customers', devices: 'devices', alerts: 'alerts', reads: 'reads', reports: 'reports', import: 'import', team: 'team', settings: 'settings' }[k] || 'dash';\n}\n\n\n// ---------- audit log ----------\nconst AUDIT_HE = {\n  login: 'כניסה למערכת', login_failed: 'ניסיון כניסה כושל', login_locked: 'נעילה – ניסיונות כושלים', '2fa_failed': 'קוד אימות שגוי',\n  password_changed: 'שינוי סיסמה', password_reset: 'איפוס סיסמה', '2fa_enabled': 'הפעלת אימות דו-שלבי', '2fa_disabled': 'ביטול אימות דו-שלבי',\n  '2fa_reset_by_admin': 'איפוס אימות דו-שלבי ע\"י מנהל', recovery_code_used: 'כניסה עם קוד שחזור', recovery_regenerated: 'קודי שחזור חדשים',\n  customer_created: 'לקוח נוצר', customer_deleted: 'לקוח נמחק', agent_created: 'תוכנה נוצרה', agent_revoked: 'תוכנה בוטלה',\n  device_deleted: 'מכשיר נמחק', meter_read_deleted: 'קריאת מונה נמחקה', offline_import: 'ייבוא קובץ אופליין', tech_added: 'טכנאי נוסף',\n  tech_removed: 'טכנאי הוסר', logo_changed: 'לוגו עודכן', report_qr_rotated: 'קוד QR לקריאות הוחלף', report_issues_changed: 'קיצורי תקלות עודכנו', logo_removed: 'לוגו הוסר', dealer_settings_changed: 'שינוי הגדרות עסק', settings_changed: 'שינוי הגדרות מערכת', dealer_updated: 'עדכון משכיר', call_cancelled: 'קריאה בוטלה',\n};\nconst AUDIT_BAD = ['login_failed', 'login_locked', '2fa_failed', '2fa_disabled', 'customer_deleted', 'device_deleted', 'recovery_code_used', '2fa_reset_by_admin'];\non(/^\\/audit$/, async (m, q, main) => {\n  const { log } = await api('/api/audit');\n  main.innerHTML = top('יומן פעולות', '<button class=\"btn sec\" id=\"x\">Excel</button>') + `<div class=\"card\">\n    <p class=\"small muted\">כל הכניסות, הניסיונות הכושלים והפעולות הרגישות במערכת (נשמר שנה).</p>\n    ${log.length ? `<div class=\"tw\"><table><thead><tr><th>זמן</th>${ME.user.role === 'super' && !curDealer ? '<th>משכיר</th>' : ''}<th>משתמש</th><th>פעולה</th><th>פרטים</th><th>IP</th></tr></thead><tbody>\n    ${log.map((l) => `<tr><td class=\"small\">${dt(l.ts)}</td>${ME.user.role === 'super' && !curDealer ? `<td class=\"small\">${esc(l.company || '—')}</td>` : ''}<td>${esc(l.user_name || l.user_email || l.target || '—')}</td>\n      <td><span class=\"tag ${AUDIT_BAD.includes(l.action) ? 'critical' : ''}\">${esc(AUDIT_HE[l.action] || l.action)}</span></td>\n      <td class=\"small\">${esc([l.target, l.details].filter(Boolean).join(' · '))}</td><td><span class=\"small code\">${esc(l.ip || '')}</span></td></tr>`).join('')}</tbody></table></div>` : '<div class=\"empty\">אין רשומות</div>'}</div>`;\n  $('#x').onclick = () => xlsx('יומן פעולות', 'יומן פעולות', ['זמן', 'משתמש', 'פעולה', 'פרטים', 'IP'],\n    log.map((l) => [dt(l.ts), l.user_name || l.user_email || '', AUDIT_HE[l.action] || l.action, [l.target, l.details].filter(Boolean).join(' · '), l.ip]));\n}, { role: ['super', 'dealer'], nav: 'audit' });\n\n// ---------- PWA ----------\nif ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});\n\n// ---------- \"install as app\" prompt (desktop Chrome/Edge, Android, iOS instructions) ----------\nlet installEvt = null;\nconst isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;\nconst isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);\nwindow.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; maybeInstallBar(); });\nwindow.addEventListener('appinstalled', () => { installEvt = null; $('#instbar')?.remove(); try { localStorage.setItem('inst_done', '1'); } catch {} });\nfunction maybeInstallBar() {\n  if (!ME || isStandalone() || $('#instbar')) return;\n  try { if (localStorage.getItem('inst_done') || Date.now() < +(localStorage.getItem('inst_later') || 0)) return; } catch {}\n  const ios = isIOS() && !installEvt;\n  if (!installEvt && !ios) return;\n  const mobile = matchMedia('(max-width: 760px)').matches;\n  const b = document.createElement('div');\n  b.id = 'instbar';\n  b.innerHTML = `<div class=\"ib-ic\">${LOGO_ICON(40)}</div>\n    <div class=\"ib-t\"><b>התקינו את OmniPrint כאפליקציה</b>\n      <span>${ios ? 'בספארי: לחצו על כפתור השיתוף <b>⎋</b> ואז \"הוספה למסך הבית\"' : mobile ? 'אייקון במסך הבית, פתיחה מהירה והתראות על קריאות' : 'אייקון בשולחן העבודה ובשורת המשימות, נפתח בחלון משלו'}</span></div>\n    ${ios ? '' : '<button class=\"btn\" id=\"ib-go\">התקנה</button>'}<button class=\"btn sec\" id=\"ib-later\">לא עכשיו</button>`;\n  document.body.appendChild(b);\n  $('#ib-later', b).onclick = () => { try { localStorage.setItem('inst_later', String(Date.now() + 30 * 864e5)); } catch {} b.remove(); };\n  const go1 = $('#ib-go', b);\n  if (go1) go1.onclick = async () => { const ev = installEvt; if (!ev) return b.remove(); ev.prompt(); const r = await ev.userChoice.catch(() => ({})); installEvt = null; b.remove(); if (r.outcome !== 'accepted') { try { localStorage.setItem('inst_later', String(Date.now() + 30 * 864e5)); } catch {} } };\n}\nroute();\n})();\n"},"/icon-192.png":{"type":"image/png","b64":true,"body":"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"},"/icon-512.png":{"type":"image/png","b64":true,"body":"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"},"/icon.svg":{"type":"image/svg+xml","body":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 256 256\"><rect width=\"256\" height=\"256\" rx=\"56\" fill=\"#13294B\"/><g transform=\"translate(22 22) scale(.83)\"><defs><linearGradient id=\"bodyGrad\" x1=\"36\" y1=\"80\" x2=\"220\" y2=\"216\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0%\" stop-color=\"#3898FF\"/><stop offset=\"48%\" stop-color=\"#3898FF\"/><stop offset=\"52%\" stop-color=\"#F9841A\"/><stop offset=\"100%\" stop-color=\"#F9841A\"/></linearGradient><linearGradient id=\"trayGrad\" x1=\"64\" y1=\"156\" x2=\"192\" y2=\"220\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0%\" stop-color=\"#3898FF\"/><stop offset=\"48%\" stop-color=\"#3898FF\"/><stop offset=\"52%\" stop-color=\"#F9841A\"/><stop offset=\"100%\" stop-color=\"#F9841A\"/></linearGradient></defs><path d=\"M74 36 H158 L182 60 V86 H74 Z\" fill=\"#FFFFFF\"/><path d=\"M158 36 V60 H182 Z\" fill=\"#C4D4E6\"/><path d=\"M56 86 H200 C211.046 86 220 94.9543 220 106 V158 C220 169.046 211.046 178 200 178 H186 V164 H200 C203.314 164 206 161.314 206 158 V106 C206 102.686 203.314 100 200 100 H56 C52.6863 100 50 102.686 50 106 V158 C50 161.314 52.6863 164 56 164 H70 V178 H56 C44.9543 178 36 169.046 36 158 V106 C36 94.9543 44.9543 86 56 86 Z\" fill=\"url(#bodyGrad)\"/><path d=\"M52 72 H74 V86 H44 V80 C44 75.5817 47.5817 72 52 72 Z\" fill=\"#3898FF\"/><path d=\"M182 72 H204 C208.418 72 212 75.5817 212 80 V86 H182 V72 Z\" fill=\"#F9841A\"/><rect x=\"36\" y=\"114\" width=\"68\" height=\"9\" rx=\"2\" fill=\"#FFFFFF\"/><circle cx=\"192\" cy=\"118.5\" r=\"7.5\" fill=\"#F9841A\"/><rect x=\"64\" y=\"144\" width=\"128\" height=\"8\" rx=\"4\" fill=\"url(#bodyGrad)\"/><path d=\"M76 152 H180 L190 214 H66 L76 152 Z\" fill=\"#FFFFFF\"/><path d=\"M76 152 H180 L190 214 H66 L76 152 Z\" stroke=\"url(#trayGrad)\" stroke-width=\"10\" stroke-linejoin=\"round\"/><rect x=\"92\" y=\"172\" width=\"52\" height=\"7\" rx=\"3.5\" fill=\"#132644\"/><rect x=\"90\" y=\"190\" width=\"76\" height=\"7\" rx=\"3.5\" fill=\"#132644\"/></g></svg>\n"},"/index.html":{"type":"text/html; charset=utf-8","body":"<!doctype html>\n<html lang=\"he\" dir=\"rtl\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width,initial-scale=1,viewport-fit=cover\">\n<meta name=\"theme-color\" content=\"#13294B\">\n<title>OmniPrint – קריאת מונים</title>\n<link rel=\"manifest\" href=\"/manifest.json\">\n<link rel=\"icon\" href=\"/icon.svg\" type=\"image/svg+xml\">\n<link rel=\"apple-touch-icon\" href=\"/icon-192.png\">\n<meta name=\"apple-mobile-web-app-capable\" content=\"yes\">\n<link rel=\"preconnect\" href=\"https://fonts.googleapis.com\">\n<link rel=\"preconnect\" href=\"https://fonts.gstatic.com\" crossorigin>\n<link rel=\"stylesheet\" href=\"https://fonts.googleapis.com/css2?family=Heebo:wght@400;500;700;800&display=swap\">\n<link rel=\"preload\" href=\"/wm-700.ttf\" as=\"font\" type=\"font/ttf\" crossorigin>\n<link rel=\"stylesheet\" href=\"/app.css\">\n</head>\n<body>\n<div id=\"app\"><div class=\"boot\">טוען…</div></div>\n<div id=\"toast\"></div>\n<script src=\"/app.js\"></script>\n</body>\n</html>\n"},"/manifest.json":{"type":"application/manifest+json","body":"{\"name\":\"OmniPrint – קריאת מונים\",\"short_name\":\"OmniPrint\",\"start_url\":\"/\",\"display\":\"standalone\",\"dir\":\"rtl\",\"lang\":\"he\",\"background_color\":\"#F4F6FA\",\"theme_color\":\"#13294B\",\n\"icons\":[{\"src\":\"/icon-192.png\",\"sizes\":\"192x192\",\"type\":\"image/png\",\"purpose\":\"any maskable\"},{\"src\":\"/icon-512.png\",\"sizes\":\"512x512\",\"type\":\"image/png\",\"purpose\":\"any maskable\"},{\"src\":\"/icon.svg\",\"sizes\":\"any\",\"type\":\"image/svg+xml\"}]}\n"},"/r.js":{"type":"application/javascript; charset=utf-8","body":"/* Service-call page: shrink photos in the browser before upload (max 1600px, JPEG ~70%). */\n(function () {\n  var input = document.getElementById('photo');\n  var thumbs = document.getElementById('thumbs');\n  var label = document.getElementById('phl');\n  var form = document.getElementById('rf');\n  var send = document.getElementById('sendb');\n  if (!input || !form || !window.DataTransfer) return;\n  var MAX = 3, SIDE = 1600, Q = 0.7;\n  var busy = false;\n\n  function shrink(file) {\n    return new Promise(function (resolve) {\n      if (!/^image\\//.test(file.type)) return resolve(null);\n      var url = URL.createObjectURL(file);\n      var img = new Image();\n      img.onload = function () {\n        var w = img.naturalWidth, h = img.naturalHeight, k = Math.min(1, SIDE / Math.max(w, h));\n        var c = document.createElement('canvas');\n        c.width = Math.round(w * k); c.height = Math.round(h * k);\n        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);\n        URL.revokeObjectURL(url);\n        c.toBlob(function (b) {\n          resolve(b ? new File([b], 'photo.jpg', { type: 'image/jpeg' }) : file);\n        }, 'image/jpeg', Q);\n      };\n      img.onerror = function () { URL.revokeObjectURL(url); resolve(file.size <= 1500000 ? file : null); };\n      img.src = url;\n    });\n  }\n\n  input.addEventListener('change', function () {\n    var files = Array.prototype.slice.call(input.files || [], 0, MAX);\n    if (!files.length) { thumbs.innerHTML = ''; label.textContent = 'צילום / צירוף תמונה של התקלה'; return; }\n    busy = true; send.disabled = true; label.textContent = 'מכין תמונות…';\n    Promise.all(files.map(shrink)).then(function (out) {\n      var dt = new DataTransfer();\n      thumbs.innerHTML = '';\n      out.forEach(function (f) {\n        if (!f) return;\n        dt.items.add(f);\n        var im = document.createElement('img');\n        im.alt = 'תמונה מצורפת';\n        im.src = URL.createObjectURL(f);\n        thumbs.appendChild(im);\n      });\n      input.files = dt.files;\n      label.textContent = dt.files.length === 1 ? 'תמונה אחת צורפה · החלפה' : dt.files.length ? dt.files.length + ' תמונות צורפו · החלפה' : 'צילום / צירוף תמונה של התקלה';\n      busy = false; send.disabled = false;\n    });\n  });\n\n  form.addEventListener('submit', function (e) {\n    if (busy) { e.preventDefault(); return; }\n    send.disabled = true; send.textContent = 'שולח…';\n  });\n})();\n"},"/sw.js":{"type":"application/javascript; charset=utf-8","body":"self.addEventListener('install', () => self.skipWaiting());\nself.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));\nself.addEventListener('push', (e) => {\n  e.waitUntil((async () => {\n    let title = 'OmniPrint', body = 'התרעה חדשה', tag = 'mm';\n    let url = '/#/alerts';\n    try {\n      const n = await (await fetch('/api/notifications/latest', { credentials: 'include' })).json();\n      if (n.note) { title = n.note.title || title; body = n.note.body || ''; tag = 'n' + n.note.id; url = n.note.url || url; }\n      else {\n      const r = await fetch('/api/alerts/latest', { credentials: 'include' });\n      const j = await r.json();\n      if (j.alert) {\n        const a = j.alert;\n        title = a.customer || title;\n        body = (a.label || a.model ? (a.label || a.model) + ': ' : '') + a.message;\n        tag = 'a' + a.id;\n      }\n      }\n    } catch (err) {}\n    await self.registration.showNotification(title, { body, tag, icon: '/icon-192.png', badge: '/icon-192.png', dir: 'rtl', lang: 'he', requireInteraction: url === '/#/calls', data: { url } });\n  })());\n});\nself.addEventListener('notificationclick', (e) => {\n  e.notification.close();\n  e.waitUntil((async () => {\n    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });\n    for (const c of all) { if ('focus' in c) { c.navigate(e.notification.data.url); return c.focus(); } }\n    return self.clients.openWindow(e.notification.data.url);\n  })());\n});\n"},"/wm-700.ttf":{"type":"font/ttf","b64":true,"body":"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"}};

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
