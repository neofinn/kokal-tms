// Loads: the job sheet. A unique load number, the customer, stops, freight, what the customer pays,
// what we pay the carrier and other vendors, who works the load, check calls, and the status life cycle.
import { all, get, run, tx, audit, getSettings, setSettings } from './db.js';
import { compliance } from './vendors.js';
import { creditUse } from './customers.js';
import {
  STATUSES, MOVING, EQUIPMENT, MODES, CHARGE_CODES, LOAD_ROLES, HAULING_TYPES,
  clean, int, num, toCents, bool, err, money,
} from './util.js';

// ---------------------------------------------------------------- numbers
/** Next load number, e.g. KL26-00042 (prefix, two-digit year, running number). Never reused. */
export function nextLoadNumber() {
  return tx(() => {
    const s = getSettings();
    const prefix = String(s.load_prefix || 'KL').toUpperCase().replace(/[^A-Z0-9-]/g, '') || 'KL';
    const yy = String(new Date().getUTCFullYear()).slice(-2);
    let seq = int(s.load_seq, 0);
    let n;
    do { seq += 1; n = `${prefix}${yy}-${String(seq).padStart(5, '0')}`; } while (get('SELECT 1 FROM loads WHERE load_number = ?', n));
    setSettings({ load_seq: seq });
    return n;
  });
}
function nextInvoiceNumber() {
  const s = getSettings();
  let seq = int(s.invoice_seq, 1000);
  let n;
  do { seq += 1; n = `${s.invoice_prefix || ''}${seq}`; } while (get('SELECT 1 FROM loads WHERE invoice_number = ?', n));
  setSettings({ invoice_seq: seq });
  return n;
}

// ---------------------------------------------------------------- money
export function totals(loadId) {
  const r = get(`SELECT COALESCE(SUM(CASE WHEN side = 'customer' THEN amount_cents END), 0) revenue,
      COALESCE(SUM(CASE WHEN side = 'vendor' THEN amount_cents END), 0) cost,
      COALESCE(SUM(CASE WHEN side = 'vendor' AND vendor_id IS NULL THEN amount_cents END), 0) carrier_cost
    FROM load_charges WHERE load_id = ?`, loadId);
  const margin = r.revenue - r.cost;
  return { ...r, margin, margin_pct: r.revenue ? Math.round((margin / r.revenue) * 1000) / 10 : null };
}

// ---------------------------------------------------------------- saving
const TEXT = ['commodity', 'package_type', 'dimensions', 'hazmat_un', 'hazmat_class', 'hazmat_emergency_phone', 'customer_ref', 'po_number',
  'bol_number', 'pro_number', 'seal_number', 'special_instructions', 'driver_name', 'driver_phone', 'truck_number', 'trailer_number', 'tracking_url'];
const DT = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/;

function loadFields(b) {
  const f = {};
  for (const k of TEXT) if (k in b) f[k] = clean(b[k]);
  if ('customer_id' in b) f.customer_id = int(b.customer_id);
  if ('mode' in b) { if (!MODES[b.mode]) throw err('Pick a mode'); f.mode = b.mode; }
  if ('equipment' in b) { if (!EQUIPMENT[b.equipment]) throw err('Pick the equipment'); f.equipment = b.equipment; }
  for (const k of ['trailer_length', 'weight_lbs', 'pieces', 'pallets', 'miles']) if (k in b) { const v = int(b[k]); if (v != null && v < 0) throw err(`${k.replace(/_/g, ' ')} can't be negative`); f[k] = v; }
  for (const k of ['temp_min', 'temp_max']) if (k in b) f[k] = num(b[k]);
  if ('hazmat' in b) f.hazmat = bool(b.hazmat);
  if ('declared_value' in b) f.declared_value_cents = toCents(b.declared_value);
  return f;
}

function normStops(stops) {
  if (!Array.isArray(stops)) return null;
  return stops.map((s, i) => {
    const kind = s.kind === 'delivery' ? 'delivery' : s.kind === 'pickup' ? 'pickup' : null;
    if (!kind) throw err(`Stop ${i + 1}: pick pickup or delivery`);
    const st = { kind, seq: i + 1 };
    for (const k of ['facility', 'address', 'city', 'state', 'zip', 'country', 'contact_name', 'contact_phone', 'reference', 'notes']) st[k] = clean(s[k]);
    st.state = st.state?.toUpperCase() || null;
    st.country = (st.country || 'US').toUpperCase();
    st.appt_type = s.appt_type === 'fcfs' ? 'fcfs' : 'appt';
    for (const k of ['window_start', 'window_end', 'arrived_at', 'departed_at']) {
      st[k] = clean(s[k]);
      if (st[k] && !DT.test(st[k].slice(0, 16))) throw err(`Stop ${i + 1}: use a date and time like 2026-12-10T08:00`);
      if (st[k]) st[k] = st[k].slice(0, 16);
    }
    if (st.window_start && st.window_end && st.window_end < st.window_start) throw err(`Stop ${i + 1}: the window ends before it starts`);
    if (!st.city || !st.state) throw err(`Stop ${i + 1}: give at least the city and state`);
    return st;
  });
}

function normCharges(charges, side) {
  if (!Array.isArray(charges)) return null;
  return charges.filter((c) => c && (c.code || c.amount || c.rate)).map((c, i) => {
    const code = CHARGE_CODES[c.code] ? c.code : 'other';
    const quantity = num(c.quantity, 1);
    let rate = toCents(c.rate);
    let amount = toCents(c.amount);
    if (rate == null && amount == null) throw err(`${side === 'customer' ? 'Customer' : 'Carrier/vendor'} charge ${i + 1}: give an amount`);
    if (rate == null) rate = Math.round(amount / (quantity || 1));
    amount = Math.round(rate * quantity);
    return { side, code, description: clean(c.description), quantity, rate_cents: rate, amount_cents: amount, vendor_id: side === 'vendor' ? int(c.vendor_id) : null };
  });
}

function checkStops(stops) {
  if (!stops.length) return;
  if (!stops.some((s) => s.kind === 'pickup')) throw err('Add a pickup stop');
  if (!stops.some((s) => s.kind === 'delivery')) throw err('Add a delivery stop');
  if (stops[0].kind !== 'pickup') throw err('The first stop must be a pickup');
  if (stops[stops.length - 1].kind !== 'delivery') throw err('The last stop must be a delivery');
}

/** Can this vendor haul this load? Throws with the reasons if not. */
export function checkCarrier(vendorId) {
  const v = get('SELECT * FROM vendors WHERE id = ?', vendorId);
  if (!v) throw err('Carrier not found');
  if (!HAULING_TYPES.includes(v.type)) throw err(`${v.name} is a ${v.type.replace(/_/g, ' ')}, not a carrier: add them as a vendor charge instead`);
  const c = compliance(v);
  if (!c.ok) throw err(`${v.name} can't take loads: ${c.problems.join('; ')}`);
  return { vendor: v, compliance: c };
}

/**
 * Create (id null) or update a load. body may carry load fields, stops[], customer_charges[], vendor_charges[],
 * roles { sales, dispatcher, tracking, billing } (user ids) and carrier_id.
 */
export function saveLoad(id, body = {}, user = null) {
  const uid = user?.id ?? null;
  const f = loadFields(body);
  const stops = normStops(body.stops);
  const cust = normCharges(body.customer_charges, 'customer');
  const vend = normCharges(body.vendor_charges, 'vendor');
  const old = id ? get('SELECT * FROM loads WHERE id = ?', id) : null;
  if (id && !old) throw err('Load not found', 404);
  const status = old?.status || (body.status === 'quote' ? 'quote' : 'booked');

  const customerId = 'customer_id' in f ? f.customer_id : old?.customer_id;
  if (!customerId) throw err('Pick the customer');
  const customer = get('SELECT * FROM customers WHERE id = ?', customerId);
  if (!customer) throw err('Customer not found');
  if ((!old || f.customer_id !== old.customer_id) && 'customer_id' in f) {
    if (customer.status === 'inactive') throw err(`${customer.name} is inactive: make them active before booking`);
    if (customer.status === 'on_hold' && status !== 'quote') throw err(`${customer.name} is on credit hold: save it as a quote, or ask billing to lift the hold`);
  }
  const hazmat = 'hazmat' in f ? f.hazmat : old?.hazmat;
  if (hazmat && !(f.hazmat_un ?? old?.hazmat_un)) throw err('Hazmat loads need the UN number');
  if (hazmat && !(f.hazmat_class ?? old?.hazmat_class)) throw err('Hazmat loads need the hazard class');
  if (stops) checkStops(stops);
  if (old && ['invoiced', 'paid'].includes(old.status) && (cust || 'customer_id' in f && f.customer_id !== old.customer_id)) {
    throw err('This load is invoiced: its customer and charges are locked. Move it back to delivered to change them.');
  }
  if (vend) for (const c of vend) if (c.vendor_id && !get('SELECT 1 FROM vendors WHERE id = ?', c.vendor_id)) throw err('A vendor on the charges was not found');

  let carrierChanged = false;
  if ('carrier_id' in body) {
    const cid = int(body.carrier_id);
    if (cid !== (old?.carrier_id ?? null)) {
      if (cid) checkCarrier(cid);
      else if (old && MOVING.includes(old.status)) throw err('This load is on the road: move it back to booked before removing the carrier');
      f.carrier_id = cid;
      carrierChanged = true;
    }
  }

  return tx(() => {
    if (!id) {
      f.load_number = nextLoadNumber();
      f.status = status;
      f.created_by = uid;
      f.customer_id = customerId;
      const cols = Object.keys(f);
      id = Number(run(`INSERT INTO loads (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, ...cols.map((c) => f[c])).lastInsertRowid);
      audit(uid, 'load', id, 'created', f.load_number);
      // Whoever books the load takes the job role that matches their own role.
      if (user && LOAD_ROLES[user.role] && !body.roles?.[user.role]) run('INSERT OR IGNORE INTO load_roles (load_id, role, user_id) VALUES (?,?,?)', id, user.role, user.id);
    } else {
      const cols = Object.keys(f);
      if (cols.length) run(`UPDATE loads SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`, ...cols.map((c) => f[c]), id);
      if (cols.length) audit(uid, 'load', id, 'updated', cols.join(', '));
    }
    if (stops) {
      run('DELETE FROM load_stops WHERE load_id = ?', id);
      for (const s of stops) {
        const cols = Object.keys(s);
        run(`INSERT INTO load_stops (load_id, ${cols.join(',')}) VALUES (?, ${cols.map(() => '?').join(',')})`, id, ...cols.map((c) => s[c]));
      }
    }
    for (const [side, list] of [['customer', cust], ['vendor', vend]]) {
      if (!list) continue;
      run('DELETE FROM load_charges WHERE load_id = ? AND side = ?', id, side);
      for (const c of list) {
        run('INSERT INTO load_charges (load_id, side, vendor_id, code, description, quantity, rate_cents, amount_cents) VALUES (?,?,?,?,?,?,?,?)',
          id, side, c.vendor_id, c.code, c.description, c.quantity, c.rate_cents, c.amount_cents);
      }
      if (side === 'vendor') audit(uid, 'load', id, 'carrier_pay', money(list.reduce((a, c) => a + c.amount_cents, 0)));
      if (side === 'customer') audit(uid, 'load', id, 'customer_rate', money(list.reduce((a, c) => a + c.amount_cents, 0)));
    }
    if (body.roles && typeof body.roles === 'object') setRoles(id, body.roles);
    if (carrierChanged) {
      // A rate confirmation belongs to one carrier: the old ones no longer apply.
      run("UPDATE rate_confirmations SET status = 'void' WHERE load_id = ? AND status != 'void'", id);
      audit(uid, 'load', id, 'carrier', f.carrier_id ? get('SELECT name FROM vendors WHERE id = ?', f.carrier_id).name : 'removed');
    }
    return getLoad(id);
  });
}

export function setRoles(loadId, roles) {
  for (const [role, v] of Object.entries(roles)) {
    if (!LOAD_ROLES[role]) continue;
    const uidv = int(v);
    if (!uidv) { run('DELETE FROM load_roles WHERE load_id = ? AND role = ?', loadId, role); continue; }
    if (!get('SELECT 1 FROM users WHERE id = ? AND active = 1', uidv)) throw err('That team member was not found or is inactive');
    run('INSERT INTO load_roles (load_id, role, user_id) VALUES (?,?,?) ON CONFLICT(load_id, role) DO UPDATE SET user_id = excluded.user_id', loadId, role, uidv);
  }
}

// ---------------------------------------------------------------- reading
export function getLoad(id) {
  const l = get('SELECT * FROM loads WHERE id = ?', id);
  if (!l) throw err('Load not found', 404);
  l.customer = l.customer_id ? get('SELECT * FROM customers WHERE id = ?', l.customer_id) : null;
  l.carrier = l.carrier_id ? get('SELECT * FROM vendors WHERE id = ?', l.carrier_id) : null;
  l.stops = all('SELECT * FROM load_stops WHERE load_id = ? ORDER BY seq', id);
  const ch = all(`SELECT c.*, v.name vendor_name FROM load_charges c LEFT JOIN vendors v ON v.id = c.vendor_id WHERE c.load_id = ? ORDER BY c.id`, id);
  l.customer_charges = ch.filter((c) => c.side === 'customer');
  l.vendor_charges = ch.filter((c) => c.side === 'vendor');
  l.roles = Object.fromEntries(all('SELECT r.role, r.user_id, u.name, u.email, u.phone FROM load_roles r JOIN users u ON u.id = r.user_id WHERE r.load_id = ?', id)
    .map((r) => [r.role, r]));
  l.check_calls = all('SELECT c.*, u.name user_name FROM check_calls c LEFT JOIN users u ON u.id = c.user_id WHERE c.load_id = ? ORDER BY c.id DESC', id);
  l.rate_confirmations = all('SELECT id, vendor_id, version, token, total_cents, status, signed_name, signed_at, created_at FROM rate_confirmations WHERE load_id = ? ORDER BY version DESC', id);
  l.documents = all('SELECT id, kind, filename, size, created_at FROM documents WHERE load_id = ? ORDER BY id DESC', id);
  l.totals = totals(id);
  l.history = all('SELECT a.*, u.name user_name FROM audit a LEFT JOIN users u ON u.id = a.user_id WHERE a.entity = ? AND a.entity_id = ? ORDER BY a.id DESC LIMIT 50', 'load', id);
  l.warnings = loadWarnings(l);
  return l;
}

/** Things someone should look at on this load. */
export function loadWarnings(l) {
  const w = [];
  const s = getSettings();
  const t = l.totals;
  const active = !['cancelled', 'paid'].includes(l.status);
  if (active && t.revenue && t.margin_pct != null && t.margin_pct < num(s.min_margin_pct, 10)) w.push(`Margin is ${t.margin_pct}%, below your ${s.min_margin_pct}% minimum`);
  if (active && t.revenue && t.cost > t.revenue) w.push('You pay more than the customer pays: this load loses money');
  if (l.carrier && active && !['delivered', 'invoiced'].includes(l.status)) {
    const c = compliance(l.carrier);
    for (const p of c.problems) w.push(`Carrier: ${p}`);
    for (const p of c.warnings) w.push(`Carrier: ${p}`);
  }
  if (l.carrier && MOVING.includes(l.status) && !l.rate_confirmations.some((r) => r.status === 'signed')) w.push('The carrier has not signed the rate confirmation');
  if (l.carrier && MOVING.includes(l.status) && !l.driver_phone) w.push('No driver phone number');
  if (MOVING.includes(l.status)) {
    const last = l.check_calls[0]?.created_at;
    const hours = num(s.checkcall_hours, 4);
    if (!last || Date.parse(`${last.replace(' ', 'T')}Z`) < Date.now() - hours * 3600e3) w.push(`No check call in the last ${hours} hours`);
  }
  if (['delivered', 'invoiced'].includes(l.status) && !l.documents.some((d) => d.kind === 'pod')) w.push('No proof of delivery (POD) uploaded');
  if (l.customer && l.status !== 'quote' && active) {
    const cu = creditUse(l.customer.id);
    if (cu.over) w.push(`${l.customer.name} is over its credit limit (${money(cu.used)} of ${money(cu.limit)})`);
    if (cu.past_due) w.push(`${l.customer.name} has ${money(cu.past_due)} past due`);
    if (l.customer.status === 'on_hold') w.push(`${l.customer.name} is on credit hold`);
  }
  if (l.equipment === 'reefer' && l.temp_min == null && l.temp_max == null) w.push('Reefer load with no temperature set');
  return w;
}

const LIST_SQL = `SELECT l.id, l.load_number, l.status, l.mode, l.equipment, l.customer_ref, l.po_number, l.created_at, l.updated_at, l.carrier_id,
    l.invoice_number, l.invoiced_at, l.paid_at, l.driver_name, l.driver_phone,
    cu.name customer_name, cu.id customer_id, v.name carrier_name,
    p.city || ', ' || p.state origin, p.window_start pickup_at, d.city || ', ' || d.state destination, d.window_start delivery_at,
    COALESCE(ch.revenue, 0) revenue, COALESCE(ch.cost, 0) cost,
    (SELECT MAX(created_at) FROM check_calls WHERE load_id = l.id) last_check_call,
    (SELECT status FROM rate_confirmations WHERE load_id = l.id AND status != 'void' ORDER BY version DESC LIMIT 1) ratecon_status
  FROM loads l
  LEFT JOIN customers cu ON cu.id = l.customer_id
  LEFT JOIN vendors v ON v.id = l.carrier_id
  LEFT JOIN load_stops p ON p.id = (SELECT id FROM load_stops WHERE load_id = l.id ORDER BY seq LIMIT 1)
  LEFT JOIN load_stops d ON d.id = (SELECT id FROM load_stops WHERE load_id = l.id ORDER BY seq DESC LIMIT 1)
  LEFT JOIN (SELECT load_id, SUM(CASE WHEN side='customer' THEN amount_cents END) revenue, SUM(CASE WHEN side='vendor' THEN amount_cents END) cost
    FROM load_charges GROUP BY load_id) ch ON ch.load_id = l.id`;

export function listLoads({ status, q, customer_id, carrier_id, mine, from, to } = {}, user = null) {
  const conds = [];
  const p = [];
  if (status === 'open') conds.push("l.status IN ('booked','dispatched','at_pickup','in_transit','at_delivery')");
  else if (status === 'moving') conds.push(`l.status IN (${MOVING.map((s) => `'${s}'`).join(',')})`);
  else if (status === 'billing') conds.push("l.status IN ('delivered','invoiced')");
  else if (status) { conds.push('l.status = ?'); p.push(status); }
  if (q) {
    conds.push('(l.load_number LIKE ? OR l.customer_ref LIKE ? OR l.po_number LIKE ? OR l.bol_number LIKE ? OR l.pro_number LIKE ? OR cu.name LIKE ? OR v.name LIKE ? OR p.city LIKE ? OR d.city LIKE ? OR l.invoice_number LIKE ?)');
    p.push(...Array(10).fill(`%${q}%`));
  }
  if (customer_id) { conds.push('l.customer_id = ?'); p.push(int(customer_id)); }
  if (carrier_id) { conds.push('l.carrier_id = ?'); p.push(int(carrier_id)); }
  if (mine && user) { conds.push('EXISTS (SELECT 1 FROM load_roles r WHERE r.load_id = l.id AND r.user_id = ?)'); p.push(user.id); }
  if (from) { conds.push('substr(p.window_start, 1, 10) >= ?'); p.push(from); }
  if (to) { conds.push('substr(p.window_start, 1, 10) <= ?'); p.push(to); }
  const hours = num(getSettings().checkcall_hours, 4);
  return all(`${LIST_SQL} ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''} ORDER BY l.status = 'cancelled', COALESCE(p.window_start, l.created_at) DESC, l.id DESC LIMIT 500`, ...p)
    .map((l) => ({ ...l, margin: l.revenue - l.cost, overdue: MOVING.includes(l.status) && (!l.last_check_call || Date.parse(`${l.last_check_call.replace(' ', 'T')}Z`) < Date.now() - hours * 3600e3) }));
}

// ---------------------------------------------------------------- status
/**
 * Move a load through its life cycle. Rules:
 * dispatched and later need a compliant carrier, a customer rate and a carrier rate; invoiced needs delivered first and
 * gives the invoice its number; paid needs invoiced; cancelling needs a reason and is not possible once invoiced.
 * Going back out of invoiced or paid is for admins and billing.
 */
export function setStatus(loadId, status, user = null, { reason } = {}) {
  const l = get('SELECT * FROM loads WHERE id = ?', loadId);
  if (!l) throw err('Load not found', 404);
  if (status === l.status) return getLoad(loadId);
  const uid = user?.id ?? null;
  const t = totals(loadId);
  if (status === 'cancelled') {
    if (['invoiced', 'paid'].includes(l.status)) throw err('This load is invoiced. Move it back to delivered (and credit the invoice) before cancelling.');
    if (!clean(reason)) throw err('Say why the load is cancelled');
    run("UPDATE loads SET status = 'cancelled', cancelled_reason = ?, updated_at = datetime('now') WHERE id = ?", clean(reason), loadId);
    run("UPDATE rate_confirmations SET status = 'void' WHERE load_id = ? AND status = 'sent'", loadId);
    audit(uid, 'load', loadId, 'status_cancelled', clean(reason));
    return getLoad(loadId);
  }
  const to = STATUSES.indexOf(status);
  if (to < 0) throw err('Unknown status');
  const from = STATUSES.indexOf(l.status);
  const billingRole = !user || ['admin', 'billing'].includes(user.role);
  if (['invoiced', 'paid'].includes(l.status) && to < from && !billingRole) throw err('Only billing or an admin can move an invoiced load back', 403);
  if (['invoiced', 'paid'].includes(status) && !billingRole) throw err('Only billing or an admin can invoice or mark loads paid', 403);
  const stops = all('SELECT kind FROM load_stops WHERE load_id = ?', loadId);
  if ((l.status === 'quote' && to >= STATUSES.indexOf('booked')) || to >= STATUSES.indexOf('dispatched')) {
    const cu = get('SELECT name, status FROM customers WHERE id = ?', l.customer_id);
    if (cu?.status === 'on_hold' && from < STATUSES.indexOf('dispatched')) throw err(`${cu.name} is on credit hold`);
    if (cu?.status === 'inactive' && from < STATUSES.indexOf('dispatched')) throw err(`${cu.name} is inactive`);
  }
  if (to >= STATUSES.indexOf('dispatched')) {
    if (!stops.some((s) => s.kind === 'pickup') || !stops.some((s) => s.kind === 'delivery')) throw err('Add the pickup and delivery stops first');
    if (!l.carrier_id) throw err('Assign a carrier first');
    if (!t.revenue) throw err('Add the customer rate first');
    if (!t.carrier_cost) throw err('Add the carrier rate first');
    if (from < STATUSES.indexOf('dispatched')) checkCarrier(l.carrier_id);
  }
  if (status === 'invoiced' && from < STATUSES.indexOf('delivered')) throw err('Mark the load delivered first');
  if (status === 'paid' && from < STATUSES.indexOf('invoiced')) throw err('Invoice the load first');
  tx(() => {
    const extra = [];
    const params = [status];
    if (status === 'delivered' && !l.delivered_at) extra.push("delivered_at = datetime('now')");
    if (to < STATUSES.indexOf('delivered')) extra.push('delivered_at = NULL');
    if (status === 'invoiced' && !l.invoice_number) { extra.push('invoice_number = ?'); params.push(nextInvoiceNumber()); }
    if (status === 'invoiced') extra.push("invoiced_at = COALESCE(invoiced_at, datetime('now'))");
    if (status === 'paid') extra.push("paid_at = datetime('now')");
    if (to < STATUSES.indexOf('paid')) extra.push('paid_at = NULL');
    run(`UPDATE loads SET status = ?, cancelled_reason = NULL, ${extra.length ? `${extra.join(', ')}, ` : ''}updated_at = datetime('now') WHERE id = ?`, ...params, loadId);
    audit(uid, 'load', loadId, `status_${status}`, clean(reason));
  });
  return getLoad(loadId);
}

/** A check call: where the truck is, optionally moving the load on (e.g. to in transit) and stamping stop times. */
export function addCheckCall(loadId, b, user = null) {
  const l = get('SELECT * FROM loads WHERE id = ?', loadId);
  if (!l) throw err('Load not found', 404);
  const location = clean(b.location);
  const note = clean(b.note);
  if (!location && !note && !b.status) throw err('Give the location or a note');
  const eta = clean(b.eta);
  if (eta && !DT.test(eta.slice(0, 16))) throw err('Use a date and time like 2026-12-10T14:00 for the ETA');
  if (b.status && b.status !== l.status) setStatus(loadId, b.status, user);
  run('INSERT INTO check_calls (load_id, location, status, eta, note, user_id) VALUES (?,?,?,?,?,?)', loadId, location, clean(b.status) || l.status, eta?.slice(0, 16) || null, note, user?.id ?? null);
  const stopId = int(b.stop_id);
  if (stopId && (b.arrived || b.departed)) {
    const now = new Date().toISOString().slice(0, 16);
    if (b.arrived) run('UPDATE load_stops SET arrived_at = COALESCE(arrived_at, ?) WHERE id = ? AND load_id = ?', now, stopId, loadId);
    if (b.departed) run('UPDATE load_stops SET departed_at = COALESCE(departed_at, ?) WHERE id = ? AND load_id = ?', now, stopId, loadId);
  }
  return getLoad(loadId);
}

/** A new load like this one (same customer, stops, freight and rates), for repeat lanes. Dates and carrier are left blank. */
export function copyLoad(loadId, user = null) {
  const l = getLoad(loadId);
  const body = { customer_id: l.customer_id, status: l.customer.status === 'on_hold' ? 'quote' : 'booked' };
  for (const k of [...TEXT.filter((k) => !['bol_number', 'pro_number', 'seal_number', 'driver_name', 'driver_phone', 'truck_number', 'trailer_number', 'tracking_url'].includes(k)),
    'mode', 'equipment', 'trailer_length', 'weight_lbs', 'pieces', 'pallets', 'miles', 'temp_min', 'temp_max', 'hazmat']) body[k] = l[k];
  body.stops = l.stops.map(({ id, load_id, arrived_at, departed_at, window_start, window_end, ...s }) => s);
  const ch = (list) => list.map((c) => ({ code: c.code, description: c.description, quantity: c.quantity, rate: c.rate_cents / 100, vendor_id: c.vendor_id }));
  body.customer_charges = ch(l.customer_charges);
  body.vendor_charges = ch(l.vendor_charges.filter((c) => c.vendor_id));   // carrier pay is agreed again with the next carrier
  return saveLoad(null, body, user);
}

// ---------------------------------------------------------------- lanes and dashboard
/** What we charged and paid on the same lane before (same origin and destination state; same city scores higher).
 * Only loads that moved count: a booked load has no agreed carrier pay yet. */
export function laneHistory({ origin_city, origin_state, dest_city, dest_state, equipment, exclude } = {}) {
  if (!origin_state || !dest_state) return { loads: [], summary: null };
  const rows = all(`${LIST_SQL} WHERE p.state = ? AND d.state = ? AND l.status IN ('dispatched','at_pickup','in_transit','at_delivery','delivered','invoiced','paid') AND l.id != ? ${equipment ? 'AND l.equipment = ?' : ''}
    ORDER BY l.id DESC LIMIT 25`, String(origin_state).toUpperCase(), String(dest_state).toUpperCase(), int(exclude, 0), ...(equipment ? [equipment] : []));
  const same = (a, b) => a && b && String(a).toLowerCase().startsWith(String(b).toLowerCase());
  const loads = rows.map((r) => ({ ...r, exact: same(r.origin, origin_city) && same(r.destination, dest_city) }));
  const paid = loads.filter((r) => r.revenue && r.cost);
  const avg = (k) => (paid.length ? Math.round(paid.reduce((a, r) => a + r[k], 0) / paid.length) : null);
  return { loads, summary: paid.length ? { count: paid.length, avg_revenue: avg('revenue'), avg_cost: avg('cost'), avg_margin: avg('revenue') - avg('cost'),
    low_cost: Math.min(...paid.map((r) => r.cost)), high_cost: Math.max(...paid.map((r) => r.cost)) } : null };
}

export function dashboard(user = null) {
  const counts = Object.fromEntries(all('SELECT status, COUNT(*) n FROM loads GROUP BY status').map((r) => [r.status, r.n]));
  const month = get(`SELECT COUNT(*) loads, COALESCE(SUM(ch.revenue),0) revenue, COALESCE(SUM(ch.cost),0) cost FROM loads l
    LEFT JOIN (SELECT load_id, SUM(CASE WHEN side='customer' THEN amount_cents END) revenue, SUM(CASE WHEN side='vendor' THEN amount_cents END) cost FROM load_charges GROUP BY load_id) ch ON ch.load_id = l.id
    WHERE l.status NOT IN ('quote','cancelled') AND l.created_at >= date('now','start of month')`);
  const day = new Date().toISOString().slice(0, 10);
  const moving = listLoads({ status: 'moving' });
  const open = listLoads({ status: 'open' });
  const ar = get(`SELECT COALESCE(SUM(ch.revenue),0) total,
      COALESCE(SUM(CASE WHEN date(l.invoiced_at, '+' || cu.payment_terms_days || ' days') < date('now') THEN ch.revenue END),0) past_due
    FROM loads l JOIN customers cu ON cu.id = l.customer_id
    LEFT JOIN (SELECT load_id, SUM(amount_cents) revenue FROM load_charges WHERE side='customer' GROUP BY load_id) ch ON ch.load_id = l.id WHERE l.status = 'invoiced'`);
  return {
    counts,
    month: { ...month, margin: month.revenue - month.cost },
    pickups_today: open.filter((l) => (l.pickup_at || '').startsWith(day)),
    deliveries_today: open.filter((l) => (l.delivery_at || '').startsWith(day)),
    needs_carrier: listLoads({ status: 'booked' }).filter((l) => !l.carrier_id),
    overdue: moving.filter((l) => l.overdue),
    unsigned: open.filter((l) => l.carrier_id && l.ratecon_status !== 'signed'),
    to_invoice: listLoads({ status: 'delivered' }),
    ar,
    mine: user ? listLoads({ mine: true, status: 'open' }, user) : [],
  };
}
