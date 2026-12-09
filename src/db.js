import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

// One SQLite file per install: each company runs its own Kokal TMS, like Kokal CRM.
// Money is stored in cents (integers), weights in pounds, distances in miles.
function migrate(db) {
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  phone TEXT,
  pass_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'dispatcher',      -- admin | sales | dispatcher | tracking | billing
  active INTEGER NOT NULL DEFAULT 1,
  session_version INTEGER NOT NULL DEFAULT 1,
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Customers: the shippers and brokers who give us freight. Most arrive from Kokal CRM when a company becomes active there.
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY,
  crm_company_id INTEGER UNIQUE,
  source TEXT NOT NULL DEFAULT 'manual',        -- manual | crm
  name TEXT NOT NULL,
  domain TEXT, website TEXT, phone TEXT, email TEXT,
  address TEXT, city TEXT, state TEXT, zip TEXT, country TEXT NOT NULL DEFAULT 'US',
  mc_number TEXT, dot_number TEXT,
  billing_email TEXT,
  payment_terms_days INTEGER NOT NULL DEFAULT 30,
  credit_limit_cents INTEGER NOT NULL DEFAULT 0, -- 0: no limit
  status TEXT NOT NULL DEFAULT 'active',        -- active | on_hold | inactive
  account_manager_name TEXT, account_manager_email TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS customer_contacts (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  name TEXT, email TEXT, phone TEXT, title TEXT,
  role TEXT NOT NULL DEFAULT 'general',         -- general | shipping | billing | primary
  from_crm INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cc_customer ON customer_contacts(customer_id);

-- Vendors: anyone who provides a service on a load: carriers, brokers, warehouses, drayage, customs brokers...
CREATE TABLE IF NOT EXISTS vendors (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL DEFAULT 'carrier',
  name TEXT NOT NULL,
  legal_name TEXT,
  mc_number TEXT, dot_number TEXT, scac TEXT, ein TEXT,
  address TEXT, city TEXT, state TEXT, zip TEXT, country TEXT NOT NULL DEFAULT 'US',
  phone TEXT, email TEXT, dispatch_email TEXT, billing_email TEXT,
  equipment TEXT,                               -- comma separated, e.g. "dry_van,reefer"
  service_area TEXT,
  payment_terms_days INTEGER NOT NULL DEFAULT 30,
  quick_pay_pct REAL,                           -- e.g. 3 for 3% quick pay fee
  factoring_company TEXT, remit_to TEXT,
  insurer TEXT,
  auto_liability_cents INTEGER, cargo_cents INTEGER, general_liability_cents INTEGER,
  insurance_expires TEXT,                       -- YYYY-MM-DD
  w9_on_file INTEGER NOT NULL DEFAULT 0,
  agreement_on_file INTEGER NOT NULL DEFAULT 0, -- signed carrier/broker agreement
  authority_status TEXT,                        -- active | inactive | unknown
  safety_rating TEXT,                           -- satisfactory | conditional | unsatisfactory | not_rated
  status TEXT NOT NULL DEFAULT 'pending',       -- pending | active | do_not_use
  do_not_use_reason TEXT,
  rating INTEGER,                               -- 1 to 5
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_vendors_mc ON vendors(mc_number);
CREATE INDEX IF NOT EXISTS idx_vendors_dot ON vendors(dot_number);
CREATE TABLE IF NOT EXISTS vendor_contacts (
  id INTEGER PRIMARY KEY,
  vendor_id INTEGER NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  name TEXT, email TEXT, phone TEXT, title TEXT,
  role TEXT NOT NULL DEFAULT 'dispatch',        -- dispatch | billing | owner | driver | after_hours
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_vc_vendor ON vendor_contacts(vendor_id);

-- Loads: the job sheet. One row per shipment, with a unique load number.
CREATE TABLE IF NOT EXISTS loads (
  id INTEGER PRIMARY KEY,
  load_number TEXT NOT NULL UNIQUE,
  customer_id INTEGER REFERENCES customers(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'booked',
  mode TEXT NOT NULL DEFAULT 'ftl',             -- ftl | ltl | partial | intermodal | drayage | expedited
  equipment TEXT NOT NULL DEFAULT 'dry_van',
  trailer_length INTEGER DEFAULT 53,
  temp_min REAL, temp_max REAL,                 -- °F, reefers
  commodity TEXT,
  weight_lbs INTEGER, pieces INTEGER, pallets INTEGER, package_type TEXT,
  dimensions TEXT,
  hazmat INTEGER NOT NULL DEFAULT 0, hazmat_un TEXT, hazmat_class TEXT, hazmat_emergency_phone TEXT,
  declared_value_cents INTEGER,
  miles INTEGER,
  customer_ref TEXT, po_number TEXT, bol_number TEXT, pro_number TEXT, seal_number TEXT,
  special_instructions TEXT,
  carrier_id INTEGER REFERENCES vendors(id) ON DELETE RESTRICT,
  driver_name TEXT, driver_phone TEXT, truck_number TEXT, trailer_number TEXT,
  tracking_url TEXT,
  invoice_number TEXT UNIQUE,
  invoiced_at TEXT, paid_at TEXT, carrier_paid_at TEXT,
  delivered_at TEXT,
  cancelled_reason TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_loads_status ON loads(status);
CREATE INDEX IF NOT EXISTS idx_loads_customer ON loads(customer_id);
CREATE INDEX IF NOT EXISTS idx_loads_carrier ON loads(carrier_id);

CREATE TABLE IF NOT EXISTS load_stops (
  id INTEGER PRIMARY KEY,
  load_id INTEGER NOT NULL REFERENCES loads(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL,                           -- pickup | delivery
  facility TEXT, address TEXT, city TEXT, state TEXT, zip TEXT, country TEXT NOT NULL DEFAULT 'US',
  contact_name TEXT, contact_phone TEXT,
  appt_type TEXT NOT NULL DEFAULT 'appt',       -- appt | fcfs
  window_start TEXT, window_end TEXT,           -- local wall time at the stop, 'YYYY-MM-DDTHH:MM'
  reference TEXT,                               -- pickup / delivery number
  notes TEXT,
  arrived_at TEXT, departed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_stops_load ON load_stops(load_id, seq);

-- Charges: what the customer pays us (side 'customer') and what we pay vendors (side 'vendor').
CREATE TABLE IF NOT EXISTS load_charges (
  id INTEGER PRIMARY KEY,
  load_id INTEGER NOT NULL REFERENCES loads(id) ON DELETE CASCADE,
  side TEXT NOT NULL,                           -- customer | vendor
  vendor_id INTEGER REFERENCES vendors(id) ON DELETE RESTRICT,  -- vendor side: who is paid (empty: the load's carrier)
  code TEXT NOT NULL DEFAULT 'linehaul',
  description TEXT,
  quantity REAL NOT NULL DEFAULT 1,
  rate_cents INTEGER NOT NULL DEFAULT 0,
  amount_cents INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_charges_load ON load_charges(load_id);

-- Job roles on a load: who sold it, who covers it, who tracks it, who bills it.
CREATE TABLE IF NOT EXISTS load_roles (
  load_id INTEGER NOT NULL REFERENCES loads(id) ON DELETE CASCADE,
  role TEXT NOT NULL,                           -- sales | dispatcher | tracking | billing
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (load_id, role)
);

CREATE TABLE IF NOT EXISTS check_calls (
  id INTEGER PRIMARY KEY,
  load_id INTEGER NOT NULL REFERENCES loads(id) ON DELETE CASCADE,
  location TEXT, status TEXT, eta TEXT, note TEXT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cc_load ON check_calls(load_id);

-- Rate confirmations: a frozen copy of the load as sent to the carrier, with the agreed rate, and its e-signature.
CREATE TABLE IF NOT EXISTS rate_confirmations (
  id INTEGER PRIMARY KEY,
  load_id INTEGER NOT NULL REFERENCES loads(id) ON DELETE CASCADE,
  vendor_id INTEGER NOT NULL REFERENCES vendors(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL,
  token TEXT NOT NULL UNIQUE,
  snapshot TEXT NOT NULL,
  total_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'sent',          -- sent | signed | void
  signed_name TEXT, signed_title TEXT, signed_at TEXT, signed_ip TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (load_id, version)
);

CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY,
  load_id INTEGER REFERENCES loads(id) ON DELETE CASCADE,
  vendor_id INTEGER REFERENCES vendors(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'other',           -- bol | pod | rate_con | invoice | lumper | insurance | w9 | agreement | other
  filename TEXT NOT NULL, mime TEXT, size INTEGER,
  stored_as TEXT NOT NULL,
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY,
  user_id INTEGER, entity TEXT NOT NULL, entity_id INTEGER, action TEXT NOT NULL, detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit(entity, entity_id);

CREATE TABLE IF NOT EXISTS crm_events (
  id INTEGER PRIMARY KEY,
  event TEXT, crm_company_id INTEGER, customer_id INTEGER, result TEXT,
  received_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);
}

export const db = new DatabaseSync(config.dbPath);
migrate(db);

export const all = (sql, ...p) => db.prepare(sql).all(...p);
export const get = (sql, ...p) => db.prepare(sql).get(...p);
export const run = (sql, ...p) => db.prepare(sql).run(...p);

let depth = 0;
/** Run fn inside a transaction (nesting-safe; fn must be synchronous). */
export function tx(fn) {
  if (depth > 0) return fn();
  depth = 1;
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } finally { depth = 0; }
}

export const DEFAULT_SETTINGS = {
  installed: '0',
  company_name: '',
  company_address: '',
  company_city: '', company_state: '', company_zip: '',
  company_phone: '', company_email: '', billing_email: '', dispatch_email: '',
  company_mc: '', company_dot: '',
  brand_color: '#1240e0',
  load_prefix: 'KL',
  load_seq: '0',
  invoice_prefix: 'INV-',
  invoice_seq: '1000',
  min_margin_pct: '10',          // warn below this margin
  checkcall_hours: '4',          // a moving load with no check call for this long is "overdue"
  insurance_min_auto_cents: '100000000',   // $1,000,000 auto liability
  insurance_min_cargo_cents: '10000000',   // $100,000 cargo
  ratecon_terms: [
    'Carrier agrees to transport the shipment described above for the rate shown. This rate confirmation, together with the broker-carrier agreement, is the entire agreement for this load.',
    'No double brokering: carrier must haul this load on its own equipment with its own drivers. Re-brokering, co-brokering or assigning this load voids the agreed rate.',
    'Carrier must call in at pickup, once a day in transit, at delivery and with any delay. Detention, layover and lumper are paid only with prior approval and receipts.',
    'Send the signed rate confirmation, the signed BOL and a clean proof of delivery (POD) with your invoice. Payment terms start when we receive all three.',
    'Reefer loads: run continuous at the set temperature and keep a download available. Carrier is liable for cargo loss or damage under 49 U.S.C. § 14706 (Carmack).',
  ].join('\n'),
  invoice_terms: 'Payment due within the terms shown. Please quote the invoice and load number with your payment.',
  bol_terms: 'Received, subject to the classifications and tariffs in effect on the date of issue, the property described above in apparent good order, except as noted.',
  crm_url: '',
  crm_secret: '',                // encrypted
};

export function getSettings() {
  const out = { ...DEFAULT_SETTINGS };
  for (const r of all('SELECT key, value FROM settings')) out[r.key] = r.value;
  return out;
}
export function setSettings(obj) {
  tx(() => {
    for (const [k, v] of Object.entries(obj)) {
      if (!(k in DEFAULT_SETTINGS)) continue;
      run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, String(v ?? ''));
    }
  });
  return getSettings();
}

export function audit(userId, entity, entityId, action, detail = null) {
  run('INSERT INTO audit (user_id, entity, entity_id, action, detail) VALUES (?,?,?,?,?)', userId ?? null, entity, entityId ?? null, action,
    detail == null ? null : typeof detail === 'string' ? detail : JSON.stringify(detail));
}
