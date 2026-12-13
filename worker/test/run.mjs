import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import assert from 'node:assert';

// ---- D1 shim ----
const db = new DatabaseSync(':memory:');
db.exec(fs.readFileSync('schema.sql', 'utf8'));
class Stmt {
  constructor(sql) { this.sql = sql; this.p = []; }
  bind(...p) { this.p = p.map((x) => (typeof x === 'boolean' ? (x ? 1 : 0) : x)); return this; }
  async all() { return { results: db.prepare(this.sql).all(...this.p) }; }
  async first() { return db.prepare(this.sql).get(...this.p) ?? null; }
  async run() { const r = db.prepare(this.sql).run(...this.p); return { meta: { last_row_id: Number(r.lastInsertRowid), changes: r.changes } }; }
}
const env = { SETUP_KEY: 'k123', DB: { prepare: (s) => new Stmt(s), batch: async (a) => { const o = []; for (const s of a) o.push(await s.run()); return o; } } };

// ---- fake SMTP ----
const mails = [];
globalThis.__connect = () => fakeSock();
function fakeSock() {
  const q = []; let waiter = null; let dataMode = false; let data = '';
  const push = (s) => { const b = new TextEncoder().encode(s + '\r\n'); if (waiter) { const w = waiter; waiter = null; w({ value: b, done: false }); } else q.push(b); };
  push('220 fake');
  const sock = {
    readable: { getReader: () => ({ read: () => (q.length ? Promise.resolve({ value: q.shift(), done: false }) : new Promise((r) => (waiter = r))), releaseLock() {} }) },
    writable: { getWriter: () => ({ write: async (b) => {
      const s = new TextDecoder().decode(b);
      if (dataMode) { data += s; if (data.endsWith('\r\n.\r\n')) { dataMode = false; mails.push(data); push('250 ok'); } return; }
      const c = s.trim().split(' ')[0].toUpperCase();
      if (c === 'EHLO') push('250-fake\r\n250 AUTH LOGIN');
      else if (c === 'AUTH') push('334 VXNlcm5hbWU6');
      else if (c === 'DATA') { dataMode = true; data = ''; push('354 go'); }
      else if (c === 'QUIT') push('221 bye');
      else if (/^[A-Za-z0-9+/=]+$/.test(c) && !['MAIL', 'RCPT'].includes(c)) push(sock._auth++ === 0 ? '334 UGFzc3dvcmQ6' : '235 ok');
      else push('250 ok');
    }, releaseLock() {} }) },
    _auth: 0, close: async () => {}, startTls: () => fakeSock(),
  };
  return sock;
}
const lastMailText = () => {
  const m = mails[mails.length - 1];
  const parts = m.split('\r\n\r\n');
  let out = '';
  for (const p of parts) { const b = p.replace(/\r\n/g, '').split('--b_')[0]; try { out += Buffer.from(b, 'base64').toString('utf8'); } catch {} }
  return out;
};

// ---- worker ----
const W = (await import('./worker.test.mjs')).default;
const pending = [];
const ctx = { waitUntil: (p) => pending.push(p) };
const jar = {};
async function call(who, method, path, body, headers = {}) {
  const h = { ...headers };
  if (jar[who]) h.cookie = jar[who];
  let b;
  if (body instanceof FormData) b = body;
  else if (typeof body === 'string') b = body;
  else if (body !== undefined) { b = JSON.stringify(body); h['content-type'] = 'application/json'; }
  const r = await W.fetch(new Request('https://printers.test' + path, { method, headers: h, body: b, redirect: 'manual' }), env, ctx);
  const sc = r.headers.get('set-cookie');
  if (sc) jar[who] = sc.split(';')[0];
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json() : await r.text();
  return { s: r.status, d: data, r };
}
const ok = (res, msg) => { if (res.s >= 400) { console.error(msg, res.s, res.d); process.exit(1); } return res.d; };

// setup super admin
let fd = new FormData(); fd.set('key', 'k123'); fd.set('email', 'meron@test.com'); fd.set('password', 'superpass1'); fd.set('name', 'Meron');
let r = await call('admin', 'POST', '/setup', fd); assert.equal(r.s, 302);
ok(await call('admin', 'POST', '/api/auth/login', { email: 'meron@test.com', password: 'superpass1' }), 'admin login');
// admin area is blocked until 2FA is enabled
r = await call('admin', 'GET', '/api/admin/settings'); assert.equal(r.s, 403); assert.ok(r.d.need_2fa_setup);
const { createHmac } = await import('node:crypto');
const b32d = (str) => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, v = 0; const o = []; for (const c of str) { v = (v << 5) | A.indexOf(c); bits += 5; if (bits >= 8) { o.push((v >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(o); };
const totp = (secret, offset = 0) => { const c = Math.floor(Date.now() / 30000) + offset; const m = Buffer.alloc(8); m.writeBigUInt64BE(BigInt(c)); const h = createHmac('sha1', b32d(secret)).update(m).digest(); const o = h[19] & 15; return String(((h[o] & 127) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) % 1000000).padStart(6, '0'); };
const setup2 = ok(await call('admin', 'POST', '/api/me/2fa/setup'), '2fa setup');
assert.ok(setup2.uri.startsWith('otpauth://totp/'));
assert.equal((await call('admin', 'POST', '/api/me/2fa/enable', { code: '000000' })).s, 400);
const en = ok(await call('admin', 'POST', '/api/me/2fa/enable', { code: totp(setup2.secret) }), '2fa enable');
assert.equal(en.recovery.length, 8);
ok(await call('admin', 'POST', '/api/auth/logout'), 'logout');
r = ok(await call('admin', 'POST', '/api/auth/login', { email: 'meron@test.com', password: 'superpass1' }), 'login2');
assert.ok(r.need_2fa);
assert.equal((await call('admin', 'GET', '/api/me')).s, 401);           // pending session is not a login
assert.equal((await call('admin', 'POST', '/api/auth/2fa', { code: totp(setup2.secret) })).s, 401); // same time-step reuse rejected
ok(await call('admin', 'POST', '/api/auth/2fa', { code: en.recovery[0] }), '2fa via recovery code');
assert.equal(ok(await call('admin', 'GET', '/api/me'), 'me').user.totp, true);
console.log('✔ 2FA: admin blocked until enabled, QR/secret, code reuse rejected, recovery code login');
ok(await call('admin', 'PUT', '/api/admin/settings', { smtp_host: 'smtp.test', smtp_port: '465', smtp_user: 'u@test.com', smtp_pass: 'p', price_monthly: '99', price_yearly: '990', grow_user_id: 'U1', grow_page_monthly: 'PM' }), 'settings');
ok(await call('admin', 'POST', '/api/admin/smtp-test', { to: 'x@test.com' }), 'smtp test');
assert.ok(db.prepare("SELECT value FROM settings WHERE key='smtp_pass'").get().value.startsWith('enc:v1:'));
assert.equal(ok(await call('admin', 'GET', '/api/admin/settings'), 'set').settings.smtp_pass, '********');
assert.ok(lastMailText().includes('SMTP'));
console.log('✔ setup + SMTP');

// dealer register + verify
r = await call('dealer', 'POST', '/api/auth/register', { company: 'השכרות כהן', name: 'דוד', phone: '0501234567', email: 'dealer@test.com', password: 'dealerpass' });
ok(r, 'register');
r = await call('dealer', 'POST', '/api/auth/login', { email: 'dealer@test.com', password: 'dealerpass' });
assert.equal(r.s, 403); assert.ok(r.d.unverified);
const vt = lastMailText().match(/verify\?t=([a-z0-9]+)/)[1];
r = await call('dealer', 'GET', '/verify?t=' + vt); assert.equal(r.s, 302); assert.ok(r.r.headers.get('location').includes('verified=1'));
ok(await call('dealer', 'POST', '/api/auth/login', { email: 'dealer@test.com', password: 'dealerpass' }), 'dealer login');
let me = ok(await call('dealer', 'GET', '/api/me'), 'me');
assert.equal(me.license.plan, 'trial'); assert.equal(me.license.days, 14);
console.log('✔ register → verify → login, trial 30 days');

// forgot/reset
ok(await call('x', 'POST', '/api/auth/forgot', { email: 'dealer@test.com' }), 'forgot');
const rt = lastMailText().match(/reset\?t=([a-z0-9]+)/)[1];
ok(await call('x', 'POST', '/api/auth/reset', { token: rt, password: 'newpass123' }), 'reset');
assert.equal((await call('x', 'POST', '/api/auth/login', { email: 'dealer@test.com', password: 'dealerpass' })).s, 401);
ok(await call('dealer', 'POST', '/api/auth/login', { email: 'dealer@test.com', password: 'newpass123' }), 'login after reset');
console.log('✔ forgot password');

// customer + agents
const cust = ok(await call('dealer', 'POST', '/api/customers', { name: 'ת"ת דרכי אבות', phone: '0521112222', email: 'school@test.com' }), 'customer');
const ag = ok(await call('dealer', 'POST', `/api/customers/${cust.id}/agents`, { mode: 'cloud', label: 'מזכירות' }), 'agent');
assert.ok(/^C[a-z0-9]{24}$/.test(ag.token));
const agOff = ok(await call('dealer', 'POST', `/api/customers/${cust.id}/agents`, { mode: 'offline' }), 'agent off');
r = await call('anon', 'GET', '/i/' + ag.token); assert.equal(r.s, 200); assert.ok(r.d.includes('דרכי אבות'));
r = await call('anon', 'GET', '/dl/' + ag.token); assert.equal(r.s, 503);
ok(await call('dealer', 'POST', `/api/agents/${ag.id}/send`, { email: 'school@test.com' }), 'send link');
assert.ok(lastMailText().includes('/i/' + ag.token));
console.log('✔ customer, cloud + offline agents, landing, email link');

// agent hello + report
const AH = { 'x-agent-token': ag.token };
let a = ok(await call('agent', 'POST', '/api/agent/hello', { hostname: 'PC-OFFICE', version: '1.0.0' }, AH), 'hello');
assert.equal(a.customer, 'ת"ת דרכי אבות'); assert.equal(a.dealer_email, 'dealer@test.com');
const report = (total, bw, color, cyanPct, jam) => ({
  hostname: 'PC-OFFICE', version: '1.0.0',
  devices: [
    { ip: '192.168.1.50', mac: '00:11:22:33:44:55', serial: 'E73ABC123', manufacturer: 'Ricoh', model: 'IM C3000', is_color: true, profile: 'Ricoh (טבלת מונים)',
      counters: { total, bw, color, large: 100 },
      supplies: [{ name: 'Black Toner', type: 21, color: 'black', pct: 80 }, { name: 'Cyan Toner', type: 21, color: 'cyan', pct: cyanPct }, { name: 'Magenta Toner', type: 21, color: 'magenta', pct: 60 }, { name: 'Yellow Toner', type: 21, color: 'yellow', pct: 0 }],
      alerts: jam ? [{ code: 8, group: 8, gidx: 2, sev: 3, desc: 'Paper jam tray 2' }] : [], errors: jam ? ['jammed'] : [] },
    { ip: '192.168.1.60', serial: 'BRN12345', manufacturer: 'Brother', model: 'HL-L2350DW', is_color: false, profile: 'generic', counters: { total: 5000 }, supplies: [{ name: 'Black Toner', type: 3, color: 'black', pct: 40 }], alerts: [] },
  ],
});
a = ok(await call('agent', 'POST', '/api/agent/report', report(10000, 7000, 3000, 10, true), AH), 'report1');
await Promise.all(pending.splice(0));
let devs = ok(await call('dealer', 'GET', '/api/devices'), 'devices').devices;
assert.equal(devs.length, 2);
const ricoh = devs.find((d) => d.serial === 'E73ABC123');
assert.equal(ricoh.bw, 7000);
const bro = devs.find((d) => d.serial === 'BRN12345'); assert.equal(bro.bw, 5000);
let al = ok(await call('dealer', 'GET', '/api/alerts'), 'alerts').alerts;
const codes = al.map((x) => x.code).sort();
console.log('  alerts:', al.map((x) => x.message).join(' | '));
assert.deepEqual(codes, ['jam', 'toner_empty:yellow', 'toner_low:cyan']);
assert.ok(mails[mails.length - 1].includes('Subject: =?UTF-8?B?'));
console.log('✔ agent report → devices, alerts (jam with location, toner low/empty), email alert');

// meter read #1
ok(await call('dealer', 'POST', '/api/meter-reads', { customer_id: cust.id, note: 'אוקטובר' }), 'read1');
// advance: simulate time by moving readings back
db.exec('UPDATE readings SET ts = ts - 10*86400; UPDATE devices SET last_read_ts = last_read_ts - 10*86400, last_seen = last_seen - 10*86400; UPDATE meter_reads SET ts = ts - 10*86400;');
a = ok(await call('agent', 'POST', '/api/agent/report', report(12500, 8500, 4000, 50, false), AH), 'report2');
al = ok(await call('dealer', 'GET', '/api/alerts'), 'alerts2').alerts;
assert.deepEqual(al.map((x) => x.code), ['toner_empty:yellow']);
ok(await call('dealer', 'POST', '/api/meter-reads', { customer_id: cust.id, device_ids: [ricoh.id], note: 'נובמבר' }), 'read2');
const reads = ok(await call('dealer', 'GET', `/api/meter-reads?customer=${cust.id}`), 'reads').reads;
const last = reads.find((x) => x.device_id === ricoh.id && x.note === 'נובמבר');
assert.equal(last.d_total, 2500); assert.equal(last.d_bw, 1500); assert.equal(last.d_color, 1000);
console.log('✔ meter reads with delta since previous read (2500 = 1500 ש"ל + 1000 צבע)');

// dashboard + usage
const dash = ok(await call('dealer', 'GET', '/api/dashboard?days=30'), 'dash');
 assert.equal(dash.top[0].total, 2500); assert.equal(dash.agents_online, 1);
assert.equal(dash.per_day.reduce((x, y) => x + y, 0), 2500);
const usage = ok(await call('dealer', 'GET', '/api/reports/usage'), 'usage');
assert.equal(usage.rows.find((x) => x.id === ricoh.id).total, 2500);
const dev = ok(await call('dealer', 'GET', '/api/devices/' + ricoh.id), 'device');
console.log('  forecast:', JSON.stringify(dev.forecast));
console.log('✔ dashboard, top customers, usage report, device detail');

// offline encrypted file
const te = new TextEncoder();
const sha = async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(s)));
const tok = agOff.token;
const iv = crypto.getRandomValues(new Uint8Array(16));
const k = await crypto.subtle.importKey('raw', await sha('enc:' + tok), 'AES-CBC', false, ['encrypt']);
const payload = { ts: Math.floor(Date.now() / 1000) - 3600, hostname: 'SECURE-PC', version: '1.0.0', devices: [{ ip: '10.0.0.5', serial: 'KYO999', manufacturer: 'Kyocera', model: 'TASKalfa 2553ci', is_color: true, counters: { total: 777 }, supplies: [], alerts: [] }] };
const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, k, te.encode(JSON.stringify(payload))));
const mk = await crypto.subtle.importKey('raw', await sha('mac:' + tok), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
const signed = new Uint8Array([...iv, ...ct]);
const mac = new Uint8Array(await crypto.subtle.sign('HMAC', mk, signed));
const b64 = (u) => Buffer.from(u).toString('base64');
const th = Buffer.from(await sha(tok)).toString('hex').slice(0, 32);
const file = JSON.stringify({ fmt: 'mirotech-meter', v: 1, th, iv: b64(iv), ct: b64(ct), mac: b64(mac) });
r = ok(await call('dealer', 'POST', '/api/import', file), 'import');
assert.equal(r.devices, 1);
const tampered = JSON.parse(file); tampered.ct = b64(ct.map((x, i) => (i === 3 ? x ^ 1 : x)));
r = await call('dealer', 'POST', '/api/import', JSON.stringify(tampered)); assert.equal(r.s, 400);
console.log('✔ offline encrypted file import (+ tamper rejected:', r.d.error + ')');

// walks, email-report
assert.ok(a.walk.length === 0);
ok(await call('agent', 'POST', '/api/agent/walk', { serial: 'BRN12345', manufacturer: 'Brother', model: 'HL-L2350DW', data: '1.3.6.1.2.1.1.1.0 = STRING: Brother' }, AH), 'walk');
ok(await call('agent', 'POST', '/api/agent/email-report', {}, AH), 'email report');
assert.ok(mails[mails.length - 1].includes('text/csv'));
const prof = ok(await call('agent', 'GET', '/api/agent/profiles', undefined, AH), 'profiles');
assert.equal(prof.profiles.length, 4);
console.log('✔ snmp walk upload, email report with CSV, profiles');

// tech invite & permissions
ok(await call('dealer', 'POST', '/api/team', { name: 'יוסי', email: 'tech@test.com' }), 'tech');
const tt = lastMailText().match(/reset\?t=([a-z0-9]+)/)[1];
ok(await call('tech', 'POST', '/api/auth/reset', { token: tt, password: 'techpass1' }), 'tech pass');
ok(await call('tech', 'POST', '/api/auth/login', { email: 'tech@test.com', password: 'techpass1' }), 'tech login');
assert.equal(ok(await call('tech', 'GET', '/api/devices'), 'tech devices').devices.length, 3);
assert.equal((await call('tech', 'DELETE', '/api/customers/' + cust.id)).s, 403);
assert.equal((await call('tech', 'POST', `/api/customers/${cust.id}/agents`, {})).s, 403);
console.log('✔ technician invite + restricted permissions');

// alert notification kinds: default none, dealer chooses
{
  const s0 = ok(await call('dealer', 'GET', '/api/dealer/settings'), 'ds0').dealer;
  assert.deepEqual(JSON.parse(s0.notify_kinds || '[]'), []);
  ok(await call('dealer', 'PUT', '/api/dealer/settings', { ...s0, nk_toner: true, nk_faults: true, nk_bogus: true }), 'ds put');
  const s1 = ok(await call('dealer', 'GET', '/api/dealer/settings'), 'ds1').dealer;
  assert.deepEqual(JSON.parse(s1.notify_kinds), ['toner', 'faults']);
  ok(await call('dealer', 'PUT', '/api/dealer/settings', { ...s1 }), 'ds reset');
  assert.deepEqual(JSON.parse(ok(await call('dealer', 'GET', '/api/dealer/settings'), 'ds2').dealer.notify_kinds), []);
  console.log('✔ alert notification kinds (default none)');
}

// service calls
const yellow = ok(await call('dealer', 'GET', '/api/alerts'), 'al').alerts.find((x) => x.code === 'toner_empty:yellow');
const asg = ok(await call('dealer', 'GET', '/api/calls/assignees'), 'assignees').users;
const techU = asg.find((u) => u.role === 'tech');
const mailsBefore = mails.length;
const nc = ok(await call('dealer', 'POST', '/api/calls', { customer_id: cust.id, device_id: ricoh.id, alert_id: yellow.id, title: 'טונר צהוב נגמר', priority: 'urgent', assigned_to: techU.id }), 'new call');
await Promise.all(pending.splice(0));
assert.equal(mails.length, mailsBefore + 1);
assert.ok(lastMailText().includes('דרכי אבות'));
let note = ok(await call('tech', 'GET', '/api/notifications/latest'), 'note').note;
assert.ok(note.title.includes('קריאה חדשה') && note.url === '/#/calls');
assert.equal(ok(await call('tech', 'GET', '/api/notifications/latest'), 'note2').note, null);
let tc = ok(await call('tech', 'GET', '/api/calls'), 'tech calls').calls;
assert.equal(tc.length, 1); assert.equal(tc[0].priority, 'urgent');
assert.equal((await call('tech', 'PUT', '/api/calls/' + nc.id, { title: 'x' })).s, 403);
ok(await call('tech', 'POST', `/api/calls/${nc.id}/accept`), 'accept');
assert.equal((await call('tech', 'POST', `/api/calls/${nc.id}/close`, { actions: '' })).s, 400);
ok(await call('tech', 'POST', `/api/calls/${nc.id}/close`, { actions: 'הוחלף טונר\nניקוי המכשיר', resolve_alert: true }), 'close');
await Promise.all(pending.splice(0));
assert.ok(!ok(await call('dealer', 'GET', '/api/alerts'), 'al2').alerts.some((x) => x.id === yellow.id));
note = ok(await call('dealer', 'GET', '/api/notifications/latest'), 'dnote').note;
assert.ok(note.title.includes('קריאה נסגרה'));
const card = ok(await call('tech', 'GET', '/api/customers/' + cust.id), 'card');
const hist = card.calls.find((x) => x.id === nc.id);
assert.equal(hist.status, 'done'); assert.equal(hist.closer_name, 'יוסי'); assert.equal(hist.counter_at_close, 12500);
assert.equal(ok(await call('tech', 'GET', '/api/calls'), 'tc2').calls.length, 0);
const own = ok(await call('tech', 'POST', '/api/calls', { customer_id: cust.id, title: 'ביקור תקופתי' }), 'tech own call');
assert.equal(ok(await call('tech', 'GET', '/api/calls'), 'tc3').calls[0].id, own.id);
ok(await call('dealer', 'POST', `/api/calls/${own.id}/cancel`, { reason: 'לא נדרש' }), 'cancel');
assert.equal(ok(await call('dealer', 'GET', '/api/calls?status=done'), 'done').calls.length, 2);
console.log('✔ service calls: assign → push+email to tech → accept → close with actions → alert resolved → history in customer card');

// dealer logo
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
assert.equal((await call('dealer', 'PUT', '/api/dealer/logo', { data: Buffer.from('<svg onload=alert(1)>').toString('base64') })).s, 400);
ok(await call('dealer', 'PUT', '/api/dealer/logo', { data: 'data:image/png;base64,' + png.toString('base64') }), 'logo');
let meL = ok(await call('dealer', 'GET', '/api/me'), 'meL');
assert.equal(meL.dealer.has_logo, true); assert.equal(meL.dealer.logo, undefined);
r = await call('dealer', 'GET', '/logo/' + meL.dealer.id); assert.equal(r.s, 200); assert.equal(r.r.headers.get('content-type'), 'image/png');
assert.equal((await call('tech', 'GET', '/logo/' + meL.dealer.id)).s, 200);
assert.equal((await call('anon', 'GET', '/logo/' + meL.dealer.id)).s, 404);
assert.equal((await call('tech', 'PUT', '/api/dealer/logo', { data: png.toString('base64') })).s, 403);
console.log('✔ dealer logo: upload (PNG only, SVG rejected), served only to own users');

// QR reporting from the machine sticker
const card2 = ok(await call('dealer', 'GET', '/api/customers/' + cust.id), 'card2');
const rpath = new URL(card2.report_url).pathname;
assert.ok(/^\/r\/[a-z0-9]{20}$/.test(rpath));
r = await call('qr', 'GET', rpath); assert.equal(r.s, 200); assert.ok(r.d.includes('דיווח על תקלה') && r.d.includes('IM C3000'));
assert.ok(!r.d.includes('MIRO') && r.d.includes('/logo?v='));   // white-label: dealer logo, no MIROPRINT
assert.equal((await call('anon', 'GET', rpath + '/logo')).r.headers.get('content-type'), 'image/png');
assert.ok(r.r.headers.get('content-security-policy'));
const callsBefore = ok(await call('dealer', 'GET', '/api/calls'), 'cb').calls.length;
const mb = mails.length;
let qf = new FormData(); qf.set('issue', 'jam'); qf.set('device_id', String(ricoh.id)); qf.set('name', 'שרה'); qf.set('phone', '0521234567'); qf.set('details', 'נתקע במגש 2'); qf.set('website', '');
const JPG = new Uint8Array(200); JPG.set([0xff, 0xd8, 0xff, 0xe0]);
const FAKE = new Uint8Array(200); FAKE.set([0x4d, 0x5a]);   // an .exe renamed to .jpg
qf.append('photo', new Blob([JPG], { type: 'image/jpeg' }), 'err.jpg'); qf.append('photo', new Blob([FAKE], { type: 'image/jpeg' }), 'evil.jpg');
assert.ok(r.d.includes('enctype="multipart/form-data"') && r.d.includes('name="photo"') && r.d.includes('/r.js'));
r = await call('qr', 'POST', rpath, qf); assert.equal(r.s, 200); assert.ok(r.d.includes('הקריאה נשלחה'));
await Promise.all(pending.splice(0));
const qcalls = ok(await call('dealer', 'GET', '/api/calls'), 'qc').calls;
assert.equal(qcalls.length, callsBefore + 1);
const qc = qcalls.find((x) => x.source === 'qr');
assert.equal(String(qc.photo_ids).split(',').length, 1);           // the fake image was rejected
{ const ph = await call('dealer', 'GET', `/api/calls/${qc.id}/photos/${qc.photo_ids}`); assert.equal(ph.s, 200); assert.equal(ph.r.headers.get('content-type'), 'image/jpeg');
  assert.equal((await call('anon', 'GET', `/api/calls/${qc.id}/photos/${qc.photo_ids}`)).s, 401);
  assert.equal((await call('anon', 'GET', '/r.js')).s, 200); }
console.log('✔ service-call photo: stored (content-checked), shown to the dealer only');
assert.equal(qc.assigned_to, techU.id);   // single technician → auto-assigned
assert.equal(qc.title, 'תקיעת נייר'); assert.equal(qc.reporter_phone, '0521234567'); assert.equal(qc.device_id, ricoh.id);
assert.equal(mails.length, mb + 2); assert.ok(lastMailText().includes('תקיעת נייר'));   // dealer + auto-assigned technician
note = ok(await call('dealer', 'GET', '/api/notifications/latest'), 'qn').note; assert.ok(note.title.includes('קריאה חדשה מהלקוח'));
r = await call('qr', 'GET', rpath); assert.ok(r.d.includes('קריאות פתוחות ששלחתם'));
const ctok = r.d.match(/name="ct" value="([a-z0-9]{24})"/)[1];
let cf = new FormData(); cf.set('call', String(qc.id)); cf.set('ct', 'x'.repeat(24));
assert.equal((await call('qr', 'POST', rpath + '/cancel', cf)).s, 403);
cf = new FormData(); cf.set('call', String(qc.id)); cf.set('ct', ctok);
r = await call('qr', 'POST', rpath + '/cancel', cf); assert.ok(r.d.includes('הקריאה בוטלה'));
await Promise.all(pending.splice(0));
const qh = ok(await call('dealer', 'GET', '/api/customers/' + cust.id), 'qh').calls.find((x) => x.id === qc.id);
assert.equal(qh.status, 'cancelled'); assert.ok(qh.actions.includes('התקלה הסתדרה'));
note = ok(await call('dealer', 'GET', '/api/notifications/latest'), 'qn2').note; assert.ok(note.title.includes('ביטל'));
// name + phone are mandatory
{ const nBefore = ok(await call('dealer', 'GET', '/api/calls?status=all'), 'np0').calls.length;
  const bad = new FormData(); bad.set('issue', 'jam'); bad.set('name', 'א'); bad.set('phone', '123');
  r = await call('qr3', 'POST', rpath, bad); assert.equal(r.s, 400); assert.ok(r.d.includes('חסרים שם וטלפון'));
  assert.equal(ok(await call('dealer', 'GET', '/api/calls?status=all'), 'np1').calls.length, nBefore);
  r = await call('qr3', 'GET', rpath); assert.ok(r.d.includes('name="phone"') && /name="phone"[^>]*required/.test(r.d)); }
// honeypot: no call created
const n0 = ok(await call('dealer', 'GET', '/api/calls?status=all'), 'all0').calls.length;
qf = new FormData(); qf.set('issue', 'other'); qf.set('website', 'http://spam'); await call('bot', 'POST', rpath, qf);
assert.equal(ok(await call('dealer', 'GET', '/api/calls?status=all'), 'all1').calls.length, n0);
// rate limit per IP (6 per 15 min; 2 used above)
for (let i = 0; i < 4; i++) { qf = new FormData(); qf.set('issue', 'toner'); await call('qr2', 'POST', rpath, qf); }
qf = new FormData(); qf.set('issue', 'toner'); assert.equal((await call('qr2', 'POST', rpath, qf)).s, 429);
// agent gets the url; rotating invalidates old stickers
assert.equal(ok(await call('agent', 'POST', '/api/agent/hello', { hostname: 'PC-OFFICE', version: '1.0.0' }, AH), 'h2').report_url, card2.report_url);
ok(await call('dealer', 'POST', `/api/customers/${cust.id}/report-token`), 'rotate');
assert.equal((await call('qr', 'GET', rpath)).s, 404);
assert.equal((await call('tech', 'POST', `/api/customers/${cust.id}/report-token`)).s, 403);
db.exec("DELETE FROM login_attempts WHERE key LIKE 'q:%'");
console.log('✔ QR sticker: public report → push + email → customer self-cancel → dealer notified; honeypot, rate limit, rotate');

// connection diagnostics support
r = await call('anon', 'GET', '/api/agent/ping'); assert.equal(r.d.service, 'miroprint');
ok(await call('admin', 'PUT', '/api/admin/settings', { alt_server_urls: 'https://printers.mirotechsol.workers.dev/, http://bad' }), 'alt');
let hb = ok(await call('agent', 'POST', '/api/agent/heartbeat', { version: '1.0.1', issue: { Category: 'blocked', Filter: 'נטפרי', Summary: 'הכתובת חסומה ע"י הסינון', Since: 1700000000, LastAt: 1700003600, Count: 4, Server: 'https://x' } }, AH), 'hb issue');
assert.deepEqual(hb.alt_urls, ['https://printers.mirotechsol.workers.dev']);
const agRow = ok(await call('dealer', 'GET', '/api/customers/' + cust.id), 'ci').agents.find((x) => x.id === ag.id);
assert.equal(JSON.parse(agRow.conn_issue).filter, 'נטפרי');
console.log('✔ agent ping, connection-issue report shown on agent, fallback urls');

// dealer quick-issue shortcuts + duplicate install detection
let iss = ok(await call('dealer', 'GET', '/api/dealer/report-issues'), 'iss');
assert.equal(iss.issues[0].id, 'jam');
assert.equal((await call('tech', 'PUT', '/api/dealer/report-issues', { issues: [] })).s, 403);
assert.equal((await call('dealer', 'PUT', '/api/dealer/report-issues', { issues: [] })).s, 400);
iss = ok(await call('dealer', 'PUT', '/api/dealer/report-issues', { issues: [{ label: 'נגמרו הסיכות', icon: 'staple' }, { id: 'jam', label: 'תקיעה', icon: 'bogus' }, { label: '<script>x</script>', icon: 'toner' }] }), 'iss2').issues;
assert.equal(iss.length, 3); assert.equal(iss[1].icon, 'wrench');
const card3 = ok(await call('dealer', 'GET', '/api/customers/' + cust.id), 'c3');
r = await call('qr3', 'GET', new URL(card3.report_url).pathname);
assert.ok(r.d.includes('נגמרו הסיכות') && !r.d.includes('<script>x') && r.d.includes('&lt;script&gt;'));
qf = new FormData(); qf.set('issue', iss[0].id); qf.set('device_id', String(ricoh.id)); qf.set('name', 'דנה'); qf.set('phone', '050-7654321');
ok(await call('qr3', 'POST', new URL(card3.report_url).pathname, qf), 'custom issue post');
assert.ok(ok(await call('dealer', 'GET', '/api/calls'), 'cc').calls.some((x) => x.title === 'נגמרו הסיכות'));
ok(await call('dealer', 'PUT', '/api/dealer/report-issues', { reset: true }), 'reset');
ok(await call('agent', 'POST', '/api/agent/report', { hostname: 'PC-LAB', version: '1.0.0', devices: [] }, AH), 'dup');
assert.equal(ok(await call('dealer', 'GET', '/api/customers/' + cust.id), 'c4').agents.find((x) => x.id === ag.id).dup_host, 'PC-LAB');
db.exec("DELETE FROM login_attempts WHERE key LIKE 'q:%'");
console.log('✔ dealer issue shortcuts (validated, escaped, used in calls) + duplicate install warning');

// private printers excluded in the desktop app
ok(await call('agent', 'POST', '/api/agent/report', { hostname: 'PC-OFFICE', version: '1.0.0', excluded: ['BRN12345'], devices: [] }, AH), 'excl');
let dv = ok(await call('dealer', 'GET', '/api/devices'), 'dv').devices.find((x) => x.serial === 'BRN12345');
assert.equal(dv.hidden, 1); assert.equal(dv.excluded, 1);
ok(await call('agent', 'POST', '/api/agent/report', { hostname: 'PC-OFFICE', version: '1.0.0', devices: [{ ip: '192.168.1.60', serial: 'BRN12345', model: 'HL-L2350DW', counters: { total: 5100 }, supplies: [], alerts: [] }] }, AH), 'incl');
dv = ok(await call('dealer', 'GET', '/api/devices'), 'dv2').devices.find((x) => x.serial === 'BRN12345');
assert.equal(dv.hidden, 0); assert.equal(dv.total, 5100);
console.log('✔ private printers: excluded → hidden; re-included → visible again');
// drums / developer / waste box from the supplies table → alerts; snmpwalk on request
ok(await call('agent', 'POST', '/api/agent/report', { hostname: 'PC-OFFICE', version: '1.0.0', devices: [{ ip: '192.168.1.60', serial: 'BRN12345', model: 'HL-L2350DW', counters: { total: 5200 }, alerts: [],
  supplies: [{ name: 'Drum Unit', type: 9, color: 'black', pct: 6 }, { name: 'Developer Cyan', type: 10, color: 'cyan', pct: 0 }, { name: 'Waste Toner Box', type: 4, color: 'unknown', pct: 4 }, { name: 'Fuser', type: 15, pct: 80 }] }] }, AH), 'parts');
{ const pa = ok(await call('dealer', 'GET', '/api/alerts'), 'pa').alerts.filter((x) => x.serial === 'BRN12345' || x.device_id === dv.id);
  const codes = pa.map((x) => x.code);
  assert.ok(codes.includes('part_low:9:black'), codes.join()); assert.ok(codes.includes('part_end:10:cyan')); assert.ok(codes.includes('waste_near'));
  assert.ok(!codes.some((c) => c.startsWith('part_low:15')));
  assert.ok(pa.find((x) => x.code === 'part_low:9:black').message.includes('תוף שחור קרוב לסוף חיים (6%)'));
  assert.equal((await call('tech', 'POST', `/api/devices/${dv.id}/walk`)).s, 403);
  ok(await call('dealer', 'POST', `/api/devices/${dv.id}/walk`), 'walk req');
  const rr = ok(await call('agent', 'POST', '/api/agent/report', { hostname: 'PC-OFFICE', version: '1.0.0', devices: [{ ip: '192.168.1.60', serial: 'BRN12345', model: 'HL-L2350DW', counters: { total: 5200 }, supplies: [], alerts: [] }] }, AH), 'walk resp');
  assert.ok(rr.walk.includes('!BRN12345'));
  ok(await call('agent', 'POST', '/api/agent/walk', { serial: 'BRN12345', model: 'HL-L2350DW', data: '1.3.6.1.2.1.43 = x' }, AH), 'walk up');
  assert.equal(ok(await call('dealer', 'GET', '/api/devices/' + dv.id), 'dvw').device.walk_req, 0); }
console.log('✔ drums/developer/waste alerts from supplies; snmpwalk on request (dealer only)');
// USB printers: from the main PC (own USB) and from a USB station's cloud fallback (station:true)
{ const before = ok(await call('dealer', 'GET', '/api/customers/' + cust.id), 'ub').agents.find((x) => x.mode === 'cloud' && !x.revoked) || {};
  ok(await call('agent', 'POST', '/api/agent/report', { hostname: 'KIOSK', version: '1.3.0', station: true, devices: [{ ip: 'USB · KIOSK', conn: 'usb', host: 'KIOSK', serial: 'E75403C6N170443', manufacturer: 'Brother', model: 'MFC-L6800DW', counters: { total: 138839 }, supplies: [], alerts: [], errors: [] }] }, AH), 'usb station');
  const dv2 = ok(await call('dealer', 'GET', '/api/devices'), 'udv').devices.find((x) => x.serial === 'E75403C6N170443');
  assert.equal(dv2.total, 138839); assert.equal(dv2.bw, 138839); assert.equal(dv2.ip, 'USB · KIOSK');
  const after = ok(await call('dealer', 'GET', '/api/customers/' + cust.id), 'ua').agents.find((x) => x.id === before.id) || {};
  assert.equal(after.hostname, before.hostname); assert.ok(!after.dup_host || after.dup_host === before.dup_host); }
console.log('✔ USB printers: counter from a USB station (fallback) without touching the main install');
// Konica-style color machine: only total + B&W reported → color = total − B&W
ok(await call('agent', 'POST', '/api/agent/report', { hostname: 'PC-OFFICE', version: '1.3.0', devices: [{ ip: '192.168.1.201', serial: 'A79J021005445', manufacturer: 'Konica Minolta', model: 'bizhub C658', is_color: true, counters: { total: 432522, bw: 125724, large: 3425 }, supplies: [], alerts: [], errors: [] }] }, AH), 'konica');
{ const km = ok(await call('dealer', 'GET', '/api/devices'), 'km').devices.find((x) => x.serial === 'A79J021005445');
  assert.equal(km.bw, 125724); assert.equal(km.color, 306798); assert.equal(km.large, 3425); }
console.log('✔ color = total − B&W when a profile reports only B&W (Konica Minolta)');
// user preferences (customers sort) + 30-day usage per customer
{ ok(await call('dealer', 'PUT', '/api/me/prefs', { customers_sort: 'usage', evil: 'x' }), 'prefs');
  const me2 = ok(await call('dealer', 'GET', '/api/me'), 'me prefs');
  assert.equal(me2.prefs.customers_sort, 'usage'); assert.equal(me2.prefs.evil, undefined);
  assert.equal(ok(await call('dealer', 'PUT', '/api/me/prefs', { customers_sort: 'drop table' }), 'bad pref').prefs.customers_sort, 'usage');
  const cl = ok(await call('dealer', 'GET', '/api/customers'), 'cl').customers;
  assert.ok(cl.every((c) => typeof c.usage30 === 'number')); }
console.log('✔ saved list preference per user; 30-day usage per customer');

// isolation: second dealer cannot see first
ok(await call('admin', 'POST', '/api/admin/dealers', { company: 'אחר', email: 'other@test.com' }), 'dealer2');
const it = lastMailText().match(/reset\?t=([a-z0-9]+)/)[1];
ok(await call('d2', 'POST', '/api/auth/reset', { token: it, password: 'otherpass1' }), 'd2 pass');
ok(await call('d2', 'POST', '/api/auth/login', { email: 'other@test.com', password: 'otherpass1' }), 'd2 login');
assert.equal(ok(await call('d2', 'GET', '/api/devices'), 'd2').devices.length, 0);
assert.equal((await call('d2', 'GET', '/api/customers/' + cust.id)).s, 404);
assert.equal((await call('d2', 'POST', '/api/import', file)).s, 403);
assert.equal((await call('d2', 'GET', '/api/calls/' + nc.id)).s, 404);
assert.equal((await call('d2', 'GET', '/logo/' + me.dealer.id)).s, 404);
console.log('✔ tenant isolation between dealers');

// license expiry + grow notify
db.exec("UPDATE dealers SET trial_ends = 1 WHERE company='השכרות כהן'");
r = await call('dealer', 'GET', '/api/devices'); assert.equal(r.s, 402);
r = await call('agent', 'POST', '/api/agent/report', report(13000, 9000, 4000, 50, false), AH); assert.equal(r.s, 200);
const s = ok(await call('admin', 'GET', '/api/admin/settings'), 's').settings;
const key = new URL(s.grow_notify_url).searchParams.get('k');
fd = new FormData(); fd.set('status', '1'); fd.set('data[sum]', '99'); fd.set('data[transactionId]', 'T1'); fd.set('data[customFields][cField1]', String(me.dealer.id)); fd.set('data[customFields][cField2]', 'monthly');
globalThis.fetch = async () => new Response('{}');
assert.equal((await call('anon', 'POST', '/api/grow/notify?k=bad', fd)).s, 403);
fd = new FormData(); fd.set('status', '1'); fd.set('data[sum]', '99'); fd.set('data[transactionId]', 'T1'); fd.set('data[customFields][cField1]', String(me.dealer.id)); fd.set('data[customFields][cField2]', 'monthly');
ok(await call('anon', 'POST', '/api/grow/notify?k=' + key, fd), 'grow');
me = ok(await call('dealer', 'GET', '/api/me'), 'me2');
assert.equal(me.license.plan, 'monthly');
ok(await call('dealer', 'GET', '/api/devices'), 'access restored');
console.log('✔ trial expiry locks panel (agent data still accepted) → Grow payment unlocks');

// cron: agent offline
db.exec('UPDATE agents SET last_seen = last_seen - 3*3600');
await env.DB.prepare('UPDATE call_photos SET created_at=?').bind(Math.floor(Date.now() / 1000) - 91 * 86400).run();
await W.scheduled({}, env, ctx); await Promise.all(pending.splice(0));
assert.equal((await env.DB.prepare('SELECT COUNT(*) n FROM call_photos').first()).n, 0);
console.log('✔ cron: old call photos deleted');
al = ok(await call('dealer', 'GET', '/api/alerts'), 'alerts3').alerts;
assert.ok(al.some((x) => x.code === 'agent_offline'));
ok(await call('agent', 'POST', '/api/agent/heartbeat', {}, AH), 'hb');
// auto-update: newest version (from the GitHub release, cached) is handed to cloud agents
for (const [k, v] of [['installer_url', 'https://github.com/o/r/releases/latest/download/OmniPrint_Setup.exe'], ['latest_version', '9.9.9'], ['latest_checked', String(Math.floor(Date.now() / 1000))]])
  await env.DB.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(k, v).run();
{ const u = ok(await call('agent', 'POST', '/api/agent/heartbeat', {}, AH), 'hb upd');
  assert.equal(u.latest_version, '9.9.9'); assert.ok(u.update_url.endsWith('/api/agent/installer')); }
console.log('✔ agent auto-update: latest version + installer url in heartbeat');
al = ok(await call('dealer', 'GET', '/api/alerts'), 'alerts4').alerts;
assert.ok(!al.some((x) => x.code === 'agent_offline'));
console.log('✔ cron: agent offline alert → resolved on heartbeat');

// static
r = await call('anon', 'GET', '/'); assert.ok(r.d.includes('app.js'));
r = await call('anon', 'GET', '/icon-192.png'); assert.equal(r.s, 200);
r = await call('dealer', 'GET', '/api/push/key'); assert.ok(r.d.key.length > 80);
// revoke
ok(await call('dealer', 'DELETE', '/api/agents/' + ag.id), 'revoke');
assert.equal((await call('agent', 'POST', '/api/agent/heartbeat', {}, AH)).s, 403);
console.log('✔ static assets, VAPID key, revoke');

// security headers
r = await call('anon', 'GET', '/');
assert.ok(r.r.headers.get('content-security-policy').includes("frame-ancestors 'none'"));
assert.equal(r.r.headers.get('x-frame-options'), 'DENY');
assert.ok(r.r.headers.get('strict-transport-security'));
// brute-force lockout (dealer2)
const before = mails.length;
for (let i = 0; i < 5; i++) assert.equal((await call('bf', 'POST', '/api/auth/login', { email: 'other@test.com', password: 'wrong' + i })).s, 401);
r = await call('bf', 'POST', '/api/auth/login', { email: 'other@test.com', password: 'otherpass1' });
assert.equal(r.s, 429); assert.ok(r.d.error.includes('דקות'));
assert.equal(mails.length, before + 1); assert.ok(lastMailText().includes('ננעל'));
// audit log
const log = ok(await call('admin', 'GET', '/api/audit'), 'audit').log.map((x) => x.action);
for (const a of ['login', 'login_failed', 'login_locked', '2fa_enabled', 'recovery_code_used', 'customer_created', 'agent_revoked', 'offline_import', 'tech_added', 'settings_changed']) assert.ok(log.includes(a), 'missing audit ' + a);
assert.equal((await call('tech', 'GET', '/api/audit')).s, 403);
const dl = ok(await call('dealer', 'GET', '/api/audit'), 'dealer audit').log;
assert.ok(dl.every((x) => x.dealer_id === me.dealer.id));
console.log('✔ security headers, login lockout + alert email, audit log (scoped per dealer)');
console.log('\nALL TESTS PASSED · mails sent:', mails.length);
if (process.env.SERVE) {
  const http = await import('node:http');
  http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const r = await W.fetch(new Request('http://localhost:8787' + req.url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body, redirect: 'manual' }), env, ctx);
    const h = {}; r.headers.forEach((v, k) => (h[k] = v));
    res.writeHead(r.status, h); res.end(Buffer.from(await r.arrayBuffer()));
  }).listen(8787, () => console.log('serving 8787'));
}
