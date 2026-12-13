CREATE TABLE IF NOT EXISTS dealers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company TEXT NOT NULL,
  phone TEXT,
  plan TEXT NOT NULL DEFAULT 'trial',
  trial_ends INTEGER,
  paid_until INTEGER,
  status TEXT NOT NULL DEFAULT 'active',
  alert_email INTEGER NOT NULL DEFAULT 1,
  toner_threshold INTEGER NOT NULL DEFAULT 15,
  auto_read_day INTEGER NOT NULL DEFAULT 0,
  last_auto_read TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT,
  phone TEXT,
  pass_hash TEXT,
  pass_salt TEXT,
  role TEXT NOT NULL,
  dealer_id INTEGER,
  email_verified INTEGER NOT NULL DEFAULT 0,
  verify_token TEXT,
  reset_token TEXT,
  reset_expires INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  last_login INTEGER
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dealer_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  contact TEXT,
  email TEXT,
  phone TEXT,
  address TEXT,
  notes TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_customers_dealer ON customers(dealer_id);
CREATE TABLE IF NOT EXISTS agents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dealer_id INTEGER NOT NULL,
  customer_id INTEGER NOT NULL,
  token TEXT NOT NULL UNIQUE,
  token_hash TEXT,
  mode TEXT NOT NULL DEFAULT 'cloud',
  label TEXT,
  hostname TEXT,
  version TEXT,
  last_seen INTEGER,
  last_ip TEXT,
  revoked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_agents_customer ON agents(customer_id);
CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dealer_id INTEGER NOT NULL,
  customer_id INTEGER NOT NULL,
  agent_id INTEGER,
  serial TEXT NOT NULL,
  ip TEXT,
  mac TEXT,
  manufacturer TEXT,
  model TEXT,
  label TEXT,
  location TEXT,
  is_color INTEGER NOT NULL DEFAULT 0,
  total INTEGER,
  bw INTEGER,
  color INTEGER,
  large INTEGER,
  supplies TEXT,
  alerts TEXT,
  status TEXT,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER,
  last_read_ts INTEGER,
  profile TEXT,
  hidden INTEGER NOT NULL DEFAULT 0,
  UNIQUE(customer_id, serial)
);
CREATE INDEX IF NOT EXISTS ix_devices_dealer ON devices(dealer_id);
CREATE TABLE IF NOT EXISTS readings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  total INTEGER,
  bw INTEGER,
  color INTEGER,
  large INTEGER,
  supplies TEXT,
  source TEXT
);
CREATE INDEX IF NOT EXISTS ix_readings_dev_ts ON readings(device_id, ts);
CREATE TABLE IF NOT EXISTS meter_reads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dealer_id INTEGER NOT NULL,
  customer_id INTEGER NOT NULL,
  device_id INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  total INTEGER,
  bw INTEGER,
  color INTEGER,
  large INTEGER,
  prev_id INTEGER,
  d_total INTEGER,
  d_bw INTEGER,
  d_color INTEGER,
  d_large INTEGER,
  user_id INTEGER,
  note TEXT
);
CREATE INDEX IF NOT EXISTS ix_meter_reads_dev ON meter_reads(device_id, ts);
CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dealer_id INTEGER NOT NULL,
  customer_id INTEGER NOT NULL,
  device_id INTEGER,
  agent_id INTEGER,
  code TEXT NOT NULL,
  severity TEXT NOT NULL,
  message TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  resolved_at INTEGER,
  notified INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_alerts_dealer ON alerts(dealer_id, resolved_at);
CREATE TABLE IF NOT EXISTS push_subs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dealer_id INTEGER NOT NULL,
  plan TEXT,
  amount REAL,
  status TEXT,
  ref TEXT,
  raw TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS profiles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  match_vendor TEXT,
  match_model TEXT,
  oids TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS snmp_walks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dealer_id INTEGER,
  device_id INTEGER,
  manufacturer TEXT,
  model TEXT,
  data TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  title TEXT,
  body TEXT,
  url TEXT,
  created_at INTEGER NOT NULL,
  seen INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_notifications_user ON notifications(user_id, id);
CREATE TABLE IF NOT EXISTS service_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dealer_id INTEGER NOT NULL,
  customer_id INTEGER NOT NULL,
  device_id INTEGER,
  alert_id INTEGER,
  title TEXT NOT NULL,
  description TEXT,
  priority TEXT NOT NULL DEFAULT 'normal',
  status TEXT NOT NULL DEFAULT 'open',
  assigned_to INTEGER,
  created_by INTEGER,
  created_at INTEGER NOT NULL,
  accepted_at INTEGER,
  closed_at INTEGER,
  closed_by INTEGER,
  actions TEXT,
  counter_at_close INTEGER
);
CREATE INDEX IF NOT EXISTS ix_calls_dealer ON service_calls(dealer_id, status);
CREATE INDEX IF NOT EXISTS ix_calls_customer ON service_calls(customer_id, created_at);
CREATE INDEX IF NOT EXISTS ix_calls_assigned ON service_calls(assigned_to, status);
ALTER TABLE users ADD COLUMN totp_secret TEXT;
ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN totp_last INTEGER;
ALTER TABLE users ADD COLUMN recovery TEXT;
ALTER TABLE sessions ADD COLUMN pending INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN ip TEXT;
CREATE TABLE IF NOT EXISTS login_attempts (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  first_ts INTEGER NOT NULL,
  locked_until INTEGER
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  user_id INTEGER,
  dealer_id INTEGER,
  ip TEXT,
  action TEXT NOT NULL,
  target TEXT,
  details TEXT
);
CREATE INDEX IF NOT EXISTS ix_audit_dealer ON audit_log(dealer_id, ts);
ALTER TABLE dealers ADD COLUMN logo TEXT;
ALTER TABLE dealers ADD COLUMN logo_type TEXT;
ALTER TABLE dealers ADD COLUMN logo_ver INTEGER;
ALTER TABLE customers ADD COLUMN report_token TEXT;
ALTER TABLE service_calls ADD COLUMN source TEXT;
ALTER TABLE service_calls ADD COLUMN reporter TEXT;
ALTER TABLE service_calls ADD COLUMN reporter_phone TEXT;
ALTER TABLE service_calls ADD COLUMN cancel_token TEXT;
ALTER TABLE dealers ADD COLUMN qr_email INTEGER NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS ix_customers_report ON customers(report_token);
ALTER TABLE agents ADD COLUMN conn_issue TEXT;
ALTER TABLE agents ADD COLUMN conn_issue_at INTEGER;
ALTER TABLE dealers ADD COLUMN report_issues TEXT;
ALTER TABLE agents ADD COLUMN dup_host TEXT;
ALTER TABLE agents ADD COLUMN dup_at INTEGER;
ALTER TABLE devices ADD COLUMN excluded INTEGER NOT NULL DEFAULT 0;
ALTER TABLE devices ADD COLUMN walk_req INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS call_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  call_id INTEGER NOT NULL,
  dealer_id INTEGER NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_photos_call ON call_photos(call_id);
ALTER TABLE users ADD COLUMN prefs TEXT;
ALTER TABLE dealers ADD COLUMN notify_kinds TEXT;   -- JSON list of alert kinds sent to phone/mail; NULL = none
