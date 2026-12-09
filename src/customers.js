// Customer profiles: who we haul for. Created by hand or by Kokal CRM when a company becomes an active account there.
import { all, get, run, tx, audit } from './db.js';
import { clean, int, toCents, err, isEmail, docketNumber } from './util.js';

const STATUSES = ['active', 'on_hold', 'inactive'];
const FIELDS = ['name', 'domain', 'website', 'phone', 'email', 'address', 'city', 'state', 'zip', 'country', 'billing_email', 'notes',
  'account_manager_name', 'account_manager_email'];

function normalise(b) {
  const out = {};
  for (const f of FIELDS) if (f in b) out[f] = clean(b[f]);
  if ('state' in out && out.state) out.state = out.state.toUpperCase();
  if ('country' in out) out.country = (out.country || 'US').toUpperCase();
  if ('mc_number' in b) out.mc_number = docketNumber(b.mc_number);
  if ('dot_number' in b) out.dot_number = docketNumber(b.dot_number);
  if ('payment_terms_days' in b) out.payment_terms_days = Math.max(0, int(b.payment_terms_days, 30));
  if ('credit_limit' in b) out.credit_limit_cents = Math.max(0, toCents(b.credit_limit) ?? 0);
  if ('status' in b) {
    if (!STATUSES.includes(b.status)) throw err('Pick a status: active, on hold or inactive');
    out.status = b.status;
  }
  if (out.billing_email && !isEmail(out.billing_email)) throw err('The billing email is not a valid address');
  return out;
}

export function saveCustomer(id, body, userId = null) {
  const f = normalise(body || {});
  if (!id && !f.name) throw err('Give the customer a name');
  if (id && 'name' in f && !f.name) throw err('Give the customer a name');
  const cols = Object.keys(f);
  if (!id) {
    const r = run(`INSERT INTO customers (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, ...cols.map((c) => f[c]));
    id = Number(r.lastInsertRowid);
    audit(userId, 'customer', id, 'created', f.name);
  } else {
    if (!get('SELECT id FROM customers WHERE id = ?', id)) throw err('Customer not found', 404);
    if (cols.length) run(`UPDATE customers SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`, ...cols.map((c) => f[c]), id);
    audit(userId, 'customer', id, 'updated', cols.join(', '));
  }
  return getCustomer(id);
}

/** Open receivables: delivered or invoiced and not paid, plus loads still moving (booked work). */
export function creditUse(customerId) {
  const r = get(`SELECT
      COALESCE(SUM(CASE WHEN l.status IN ('delivered','invoiced') THEN t.total ELSE 0 END), 0) open_ar,
      COALESCE(SUM(CASE WHEN l.status IN ('booked','dispatched','at_pickup','in_transit','at_delivery') THEN t.total ELSE 0 END), 0) in_progress,
      COALESCE(SUM(CASE WHEN l.status = 'invoiced' AND date(l.invoiced_at, '+' || c.payment_terms_days || ' days') < date('now') THEN t.total ELSE 0 END), 0) past_due
    FROM loads l JOIN customers c ON c.id = l.customer_id
    LEFT JOIN (SELECT load_id, SUM(amount_cents) total FROM load_charges WHERE side = 'customer' GROUP BY load_id) t ON t.load_id = l.id
    WHERE l.customer_id = ?`, customerId);
  const c = get('SELECT credit_limit_cents FROM customers WHERE id = ?', customerId);
  const used = r.open_ar + r.in_progress;
  return { ...r, used, limit: c?.credit_limit_cents || 0, available: c?.credit_limit_cents ? c.credit_limit_cents - used : null, over: !!c?.credit_limit_cents && used > c.credit_limit_cents };
}

export function getCustomer(id) {
  const c = get('SELECT * FROM customers WHERE id = ?', id);
  if (!c) throw err('Customer not found', 404);
  c.contacts = all('SELECT * FROM customer_contacts WHERE customer_id = ? ORDER BY role = \'primary\' DESC, name', id);
  c.credit = creditUse(id);
  c.loads = all(`SELECT l.id, l.load_number, l.status, l.created_at, l.equipment,
      (SELECT city || ', ' || state FROM load_stops WHERE load_id = l.id ORDER BY seq LIMIT 1) origin,
      (SELECT city || ', ' || state FROM load_stops WHERE load_id = l.id ORDER BY seq DESC LIMIT 1) destination,
      (SELECT COALESCE(SUM(amount_cents),0) FROM load_charges WHERE load_id = l.id AND side = 'customer') revenue
    FROM loads l WHERE l.customer_id = ? ORDER BY l.id DESC LIMIT 100`, id);
  return c;
}

export function listCustomers({ q, status } = {}) {
  const conds = [];
  const p = [];
  if (q) { conds.push('(c.name LIKE ? OR c.domain LIKE ? OR c.mc_number LIKE ? OR c.city LIKE ?)'); p.push(...Array(4).fill(`%${q}%`)); }
  if (status) { conds.push('c.status = ?'); p.push(status); }
  return all(`SELECT c.*, (SELECT COUNT(*) FROM loads l WHERE l.customer_id = c.id) loads,
      (SELECT COUNT(*) FROM loads l WHERE l.customer_id = c.id AND l.status NOT IN ('paid','cancelled','quote')) open_loads
    FROM customers c ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''} ORDER BY c.status = 'active' DESC, lower(c.name) LIMIT 500`, ...p);
}

export function saveCustomerContact(customerId, contactId, b) {
  const f = { name: clean(b.name), email: clean(b.email), phone: clean(b.phone), title: clean(b.title),
    role: ['general', 'shipping', 'billing', 'primary'].includes(b.role) ? b.role : 'general' };
  if (!f.name && !f.email) throw err('Give the contact a name or an email');
  if (f.email && !isEmail(f.email)) throw err('That email is not a valid address');
  if (contactId) run('UPDATE customer_contacts SET name=?, email=?, phone=?, title=?, role=? WHERE id = ? AND customer_id = ?', f.name, f.email, f.phone, f.title, f.role, contactId, customerId);
  else run('INSERT INTO customer_contacts (customer_id, name, email, phone, title, role) VALUES (?,?,?,?,?,?)', customerId, f.name, f.email, f.phone, f.title, f.role);
  return getCustomer(customerId);
}

/**
 * A company from Kokal CRM. 'company.active' and 'company.updated' create or update the profile;
 * 'company.inactive' (churned in the CRM) sets it inactive. Loads and billing details set here are kept.
 */
export function upsertFromCrm(event, co, contacts = []) {
  const crmId = int(co?.id);
  if (!crmId) throw err('The CRM sent a company without an id');
  if (!clean(co.name)) throw err('The CRM sent a company without a name');
  return tx(() => {
    let c = get('SELECT * FROM customers WHERE crm_company_id = ?', crmId);
    // A profile made here by hand for the same domain is linked rather than duplicated.
    if (!c && clean(co.domain)) c = get('SELECT * FROM customers WHERE crm_company_id IS NULL AND lower(domain) = lower(?)', co.domain);
    const am = co.account_manager || {};
    const f = { name: clean(co.name), domain: clean(co.domain), website: clean(co.website), phone: clean(co.phone),
      account_manager_name: clean(am.name), account_manager_email: clean(am.email) };
    const loc = String(co.location || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (event === 'company.inactive') {
      if (!c) return { customer: null, action: 'ignored' };
      run("UPDATE customers SET status = 'inactive', updated_at = datetime('now') WHERE id = ?", c.id);
      audit(null, 'customer', c.id, 'crm_inactive', 'Churned in Kokal CRM');
      return { customer: get('SELECT * FROM customers WHERE id = ?', c.id), action: 'deactivated' };
    }
    let action;
    if (!c) {
      const r = run(`INSERT INTO customers (crm_company_id, source, name, domain, website, phone, city, state, account_manager_name, account_manager_email, notes)
        VALUES (?, 'crm', ?, ?, ?, ?, ?, ?, ?, ?, ?)`, crmId, f.name, f.domain, f.website, f.phone, loc[0] || null,
      loc[1] && loc[1].length <= 3 ? loc[1].toUpperCase() : null, f.account_manager_name, f.account_manager_email, clean(co.notes));
      c = { id: Number(r.lastInsertRowid) };
      action = 'created';
    } else {
      // The CRM owns name, web and account manager; billing terms, credit and address stay as set in the TMS.
      run(`UPDATE customers SET crm_company_id = ?, source = 'crm', name = ?, domain = COALESCE(?, domain), website = COALESCE(?, website),
        phone = COALESCE(phone, ?), account_manager_name = ?, account_manager_email = ?,
        status = CASE WHEN status = 'inactive' AND ? = 'company.active' THEN 'active' ELSE status END, updated_at = datetime('now') WHERE id = ?`,
      crmId, f.name, f.domain, f.website, f.phone, f.account_manager_name, f.account_manager_email, event, c.id);
      action = 'updated';
    }
    for (const p of contacts || []) {
      const email = clean(p.email);
      if (!email || !isEmail(email)) continue;
      const existing = get('SELECT id FROM customer_contacts WHERE customer_id = ? AND lower(email) = lower(?)', c.id, email);
      const nm = clean(p.name || [p.first_name, p.last_name].filter(Boolean).join(' '));
      if (existing) run('UPDATE customer_contacts SET name = COALESCE(?, name), title = COALESCE(?, title), phone = COALESCE(?, phone) WHERE id = ?', nm, clean(p.title), clean(p.phone || p.mobile), existing.id);
      else run('INSERT INTO customer_contacts (customer_id, name, email, phone, title, from_crm) VALUES (?,?,?,?,?,1)', c.id, nm, email, clean(p.phone || p.mobile), clean(p.title));
    }
    audit(null, 'customer', c.id, `crm_${action}`, `From Kokal CRM (${event})`);
    return { customer: get('SELECT * FROM customers WHERE id = ?', c.id), action };
  });
}
