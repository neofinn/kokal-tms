// Vendor profiles: carriers, co-brokers, warehouses, drayage, customs brokers... anyone we pay on a load.
// compliance() decides whether a vendor may be given a load.
import { all, get, run, audit, getSettings } from './db.js';
import { VENDOR_TYPES, HAULING_TYPES, EQUIPMENT, clean, int, num, toCents, bool, err, isEmail, docketNumber, today, money } from './util.js';

const STATUSES = ['pending', 'active', 'do_not_use'];
const TEXT = ['name', 'legal_name', 'scac', 'ein', 'address', 'city', 'state', 'zip', 'country', 'phone', 'email', 'dispatch_email', 'billing_email',
  'service_area', 'factoring_company', 'remit_to', 'insurer', 'notes', 'do_not_use_reason', 'authority_status', 'safety_rating'];

function normalise(b) {
  const out = {};
  for (const f of TEXT) if (f in b) out[f] = clean(b[f]);
  if (out.state) out.state = out.state.toUpperCase();
  if (out.scac) out.scac = out.scac.toUpperCase();
  if ('country' in out) out.country = (out.country || 'US').toUpperCase();
  if ('type' in b) {
    if (!VENDOR_TYPES[b.type]) throw err('Pick a vendor type');
    out.type = b.type;
  }
  if ('status' in b) {
    if (!STATUSES.includes(b.status)) throw err('Pick a status: pending, active or do not use');
    out.status = b.status;
  }
  if ('mc_number' in b) out.mc_number = docketNumber(b.mc_number);
  if ('dot_number' in b) out.dot_number = docketNumber(b.dot_number);
  if ('equipment' in b) {
    const list = (Array.isArray(b.equipment) ? b.equipment : String(b.equipment || '').split(',')).map((s) => s.trim()).filter((s) => EQUIPMENT[s]);
    out.equipment = list.join(',') || null;
  }
  if ('payment_terms_days' in b) out.payment_terms_days = Math.max(0, int(b.payment_terms_days, 30));
  if ('quick_pay_pct' in b) out.quick_pay_pct = num(b.quick_pay_pct);
  if ('rating' in b) { const r = int(b.rating); out.rating = r && r >= 1 && r <= 5 ? r : null; }
  for (const k of ['auto_liability', 'cargo', 'general_liability']) if (k in b) out[`${k}_cents`] = toCents(b[k]);
  if ('insurance_expires' in b) {
    const d = clean(b.insurance_expires);
    if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw err('Use a date like 2027-03-31 for the insurance expiry');
    out.insurance_expires = d;
  }
  for (const k of ['w9_on_file', 'agreement_on_file']) if (k in b) out[k] = bool(b[k]);
  for (const k of ['email', 'dispatch_email', 'billing_email']) if (out[k] && !isEmail(out[k])) throw err(`${out[k]} is not a valid email`);
  return out;
}

/** Other vendors with the same MC or DOT number: usually a duplicate, sometimes an impostor. */
export function duplicates(v) {
  if (!v.mc_number && !v.dot_number) return [];
  return all('SELECT id, name, mc_number, dot_number, status FROM vendors WHERE id != ? AND ((mc_number IS NOT NULL AND mc_number = ?) OR (dot_number IS NOT NULL AND dot_number = ?))',
    v.id || 0, v.mc_number || '', v.dot_number || '');
}

export function saveVendor(id, body, userId = null) {
  const f = normalise(body || {});
  if ((!id || 'name' in f) && !f.name) throw err('Give the vendor a name');
  if (f.status === 'do_not_use' && !f.do_not_use_reason && !(id && get('SELECT do_not_use_reason r FROM vendors WHERE id = ?', id)?.r)) throw err('Say why this vendor must not be used');
  const cols = Object.keys(f);
  if (!id) {
    const r = run(`INSERT INTO vendors (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, ...cols.map((c) => f[c]));
    id = Number(r.lastInsertRowid);
    audit(userId, 'vendor', id, 'created', f.name);
  } else {
    const before = get('SELECT status FROM vendors WHERE id = ?', id);
    if (!before) throw err('Vendor not found', 404);
    if (cols.length) run(`UPDATE vendors SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`, ...cols.map((c) => f[c]), id);
    audit(userId, 'vendor', id, f.status && f.status !== before.status ? `status_${f.status}` : 'updated', cols.join(', '));
  }
  return getVendor(id);
}

/**
 * Can this vendor be given a load? problems block it; warnings are shown but allowed.
 * Carriers need: not "do not use", active (approved), operating authority (MC or DOT), insurance on file and in date,
 * enough auto liability and cargo cover, and a W-9.
 */
export function compliance(v, { on = today() } = {}) {
  const problems = [];
  const warnings = [];
  const s = getSettings();
  if (v.status === 'do_not_use') problems.push(`Marked do not use${v.do_not_use_reason ? `: ${v.do_not_use_reason}` : ''}`);
  else if (v.status !== 'active') problems.push('Not approved yet: set the status to active once the paperwork is checked');
  if (HAULING_TYPES.includes(v.type)) {
    if (!v.mc_number && !v.dot_number) problems.push('No MC or DOT number');
    if (v.authority_status === 'inactive') problems.push('Operating authority is inactive');
    if (v.safety_rating === 'unsatisfactory') problems.push('FMCSA safety rating is unsatisfactory');
    if (v.safety_rating === 'conditional') warnings.push('FMCSA safety rating is conditional');
    if (!v.insurance_expires) problems.push('No insurance expiry date on file');
    else if (v.insurance_expires < on) problems.push(`Insurance expired on ${v.insurance_expires}`);
    else {
      const days = Math.round((Date.parse(v.insurance_expires) - Date.parse(on)) / 864e5);
      if (days <= 30) warnings.push(`Insurance expires in ${days} day${days === 1 ? '' : 's'} (${v.insurance_expires})`);
    }
    const minAuto = Number(s.insurance_min_auto_cents) || 0;
    const minCargo = Number(s.insurance_min_cargo_cents) || 0;
    if (v.type !== 'broker') {
      if (minAuto && (v.auto_liability_cents || 0) < minAuto) problems.push(`Auto liability below ${money(minAuto)}`);
      if (minCargo && (v.cargo_cents || 0) < minCargo) problems.push(`Cargo cover below ${money(minCargo)}`);
    }
    if (v.type === 'broker') warnings.push('This is a broker: co-brokering must be agreed with the customer');
  }
  if (!v.w9_on_file) problems.push('No W-9 on file');
  if (!v.agreement_on_file && HAULING_TYPES.includes(v.type)) warnings.push('No signed carrier agreement on file');
  if (v.id && duplicates(v).length) warnings.push('Another vendor has the same MC or DOT number: check it is not an impostor');
  return { ok: problems.length === 0, problems, warnings };
}

export function getVendor(id) {
  const v = get('SELECT * FROM vendors WHERE id = ?', id);
  if (!v) throw err('Vendor not found', 404);
  v.contacts = all('SELECT * FROM vendor_contacts WHERE vendor_id = ? ORDER BY name', id);
  v.compliance = compliance(v);
  v.duplicates = duplicates(v);
  v.documents = all('SELECT id, kind, filename, size, created_at FROM documents WHERE vendor_id = ? ORDER BY id DESC', id);
  v.loads = all(`SELECT DISTINCT l.id, l.load_number, l.status, l.created_at,
      (SELECT city || ', ' || state FROM load_stops WHERE load_id = l.id ORDER BY seq LIMIT 1) origin,
      (SELECT city || ', ' || state FROM load_stops WHERE load_id = l.id ORDER BY seq DESC LIMIT 1) destination,
      (SELECT COALESCE(SUM(amount_cents),0) FROM load_charges c WHERE c.load_id = l.id AND c.side = 'vendor' AND COALESCE(c.vendor_id, l.carrier_id) = ?) cost
    FROM loads l LEFT JOIN load_charges ch ON ch.load_id = l.id
    WHERE l.carrier_id = ? OR ch.vendor_id = ? ORDER BY l.id DESC LIMIT 100`, id, id, id);
  return v;
}

export function listVendors({ q, type, status, equipment, state } = {}) {
  const conds = [];
  const p = [];
  if (q) { conds.push('(v.name LIKE ? OR v.legal_name LIKE ? OR v.mc_number LIKE ? OR v.dot_number LIKE ? OR v.city LIKE ?)'); p.push(...Array(5).fill(`%${String(q).replace(/^mc-?/i, '')}%`)); }
  if (type) { conds.push('v.type = ?'); p.push(type); }
  if (status) { conds.push('v.status = ?'); p.push(status); }
  if (equipment) { conds.push("(',' || v.equipment || ',') LIKE ?"); p.push(`%,${equipment},%`); }
  if (state) { conds.push('(v.state = ? OR v.service_area LIKE ?)'); p.push(String(state).toUpperCase(), `%${String(state).toUpperCase()}%`); }
  return all(`SELECT v.*, (SELECT COUNT(*) FROM loads l WHERE l.carrier_id = v.id) loads
    FROM vendors v ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''} ORDER BY v.status = 'active' DESC, lower(v.name) LIMIT 500`, ...p)
    .map((v) => ({ ...v, compliance: compliance(v) }));
}

export function saveVendorContact(vendorId, contactId, b) {
  const f = { name: clean(b.name), email: clean(b.email), phone: clean(b.phone), title: clean(b.title),
    role: ['dispatch', 'billing', 'owner', 'driver', 'after_hours'].includes(b.role) ? b.role : 'dispatch' };
  if (!f.name && !f.email && !f.phone) throw err('Give the contact a name, email or phone');
  if (f.email && !isEmail(f.email)) throw err('That email is not a valid address');
  if (contactId) run('UPDATE vendor_contacts SET name=?, email=?, phone=?, title=?, role=? WHERE id = ? AND vendor_id = ?', f.name, f.email, f.phone, f.title, f.role, contactId, vendorId);
  else run('INSERT INTO vendor_contacts (vendor_id, name, email, phone, title, role) VALUES (?,?,?,?,?,?)', vendorId, f.name, f.email, f.phone, f.title, f.role);
  return getVendor(vendorId);
}

/** Vendors whose insurance expires within `days` (or already has), for the dashboard. */
export function expiringInsurance(days = 30) {
  return all(`SELECT id, name, type, insurance_expires FROM vendors WHERE status = 'active' AND insurance_expires IS NOT NULL
    AND insurance_expires <= date('now', ?) ORDER BY insurance_expires`, `+${days} days`);
}
