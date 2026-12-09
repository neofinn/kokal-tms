import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { all, get, run, getSettings, setSettings, audit } from '../db.js';
import { config } from '../config.js';
import { listCustomers, getCustomer, saveCustomer, saveCustomerContact } from '../customers.js';
import { listVendors, getVendor, saveVendor, saveVendorContact, compliance, expiringInsurance } from '../vendors.js';
import { listLoads, getLoad, saveLoad, setStatus, addCheckCall, copyLoad, laneHistory, dashboard, setRoles } from '../loads.js';
import { createRateCon, rateConById, signLink } from '../ratecon.js';
import { crmLink, newLinkSecret, setCrmUrl, disconnect } from '../crm.js';
import { requireRole, listUsers, saveUser, changePassword, setSession, publicUser } from '../auth.js';
import {
  VENDOR_TYPES, EQUIPMENT, MODES, STATUSES, STATUS_TEXT, CHARGE_CODES, USER_ROLES, LOAD_ROLES, HAULING_TYPES, int, err, money,
} from '../util.js';

export const api = express.Router();
const admin = requireRole('admin');

// ---------------------------------------------------------------- lists for the UI
api.get('/meta', (req, res) => res.json({
  vendor_types: VENDOR_TYPES, hauling_types: HAULING_TYPES, equipment: EQUIPMENT, modes: MODES, statuses: STATUSES, status_text: STATUS_TEXT,
  charge_codes: CHARGE_CODES, user_roles: USER_ROLES, load_roles: LOAD_ROLES,
  users: all('SELECT id, name, role FROM users WHERE active = 1 ORDER BY name'),
  settings: { min_margin_pct: getSettings().min_margin_pct, checkcall_hours: getSettings().checkcall_hours, crm_url: getSettings().crm_url },
}));
api.get('/dashboard', (req, res) => res.json({ ...dashboard(req.user), expiring: expiringInsurance(30) }));

// ---------------------------------------------------------------- customers
// Credit, terms and holds are billing's call.
function guardCustomerMoney(req) {
  const b = req.body || {};
  if (['credit_limit', 'payment_terms_days', 'status'].some((k) => k in b) && !['admin', 'billing'].includes(req.user.role)) {
    if (req.params.id) {
      const c = get('SELECT credit_limit_cents, payment_terms_days, status FROM customers WHERE id = ?', int(req.params.id));
      const same = c && (!('status' in b) || b.status === c.status) && (!('payment_terms_days' in b) || int(b.payment_terms_days) === c.payment_terms_days)
        && (!('credit_limit' in b) || Math.round(Number(String(b.credit_limit || 0).replace(/[$,]/g, '')) * 100) === c.credit_limit_cents);
      if (same) return;
    }
    throw err('Only billing or an admin can change credit limits, payment terms or holds', 403);
  }
}
api.get('/customers', (req, res) => res.json(listCustomers(req.query)));
api.get('/customers/:id', (req, res) => res.json(getCustomer(int(req.params.id))));
api.post('/customers', (req, res) => { guardCustomerMoney(req); res.json(saveCustomer(null, req.body, req.user.id)); });
api.put('/customers/:id', (req, res) => { guardCustomerMoney(req); res.json(saveCustomer(int(req.params.id), req.body, req.user.id)); });
api.post('/customers/:id/contacts', (req, res) => res.json(saveCustomerContact(int(req.params.id), null, req.body || {})));
api.put('/customers/:id/contacts/:cid', (req, res) => res.json(saveCustomerContact(int(req.params.id), int(req.params.cid), req.body || {})));
api.delete('/customers/:id/contacts/:cid', (req, res) => { run('DELETE FROM customer_contacts WHERE id = ? AND customer_id = ?', int(req.params.cid), int(req.params.id)); res.json(getCustomer(int(req.params.id))); });

// ---------------------------------------------------------------- vendors
api.get('/vendors', (req, res) => res.json(listVendors(req.query)));
api.get('/vendors/:id', (req, res) => res.json(getVendor(int(req.params.id))));
api.post('/vendors/check', (req, res) => res.json(compliance({ status: 'active', ...req.body })));
api.post('/vendors', (req, res) => res.json(saveVendor(null, req.body, req.user.id)));
api.put('/vendors/:id', (req, res) => {
  const v = get('SELECT status FROM vendors WHERE id = ?', int(req.params.id));
  if (v?.status === 'do_not_use' && req.body?.status && req.body.status !== 'do_not_use' && req.user.role !== 'admin') throw err('Only an admin can clear "do not use"', 403);
  res.json(saveVendor(int(req.params.id), req.body, req.user.id));
});
api.post('/vendors/:id/contacts', (req, res) => res.json(saveVendorContact(int(req.params.id), null, req.body || {})));
api.put('/vendors/:id/contacts/:cid', (req, res) => res.json(saveVendorContact(int(req.params.id), int(req.params.cid), req.body || {})));
api.delete('/vendors/:id/contacts/:cid', (req, res) => { run('DELETE FROM vendor_contacts WHERE id = ? AND vendor_id = ?', int(req.params.cid), int(req.params.id)); res.json(getVendor(int(req.params.id))); });

// ---------------------------------------------------------------- loads
api.get('/loads', (req, res) => res.json(listLoads(req.query, req.user)));
api.get('/loads.csv', (req, res) => {
  const rows = listLoads(req.query, req.user);
  const cols = ['load_number', 'status', 'customer_name', 'customer_ref', 'po_number', 'origin', 'pickup_at', 'destination', 'delivery_at', 'equipment', 'carrier_name', 'revenue', 'cost', 'margin', 'invoice_number'];
  const cell = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const out = [cols.join(','), ...rows.map((r) => cols.map((c) => cell(['revenue', 'cost', 'margin'].includes(c) ? (r[c] / 100).toFixed(2) : r[c])).join(','))].join('\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="loads-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(out);
});
api.get('/lanes', (req, res) => res.json(laneHistory(req.query)));
api.get('/loads/:id', (req, res) => res.json(getLoad(int(req.params.id))));
api.post('/loads', (req, res) => res.json(saveLoad(null, req.body, req.user)));
api.put('/loads/:id', (req, res) => res.json(saveLoad(int(req.params.id), req.body, req.user)));
api.put('/loads/:id/roles', (req, res) => { setRoles(int(req.params.id), req.body || {}); res.json(getLoad(int(req.params.id))); });
api.post('/loads/:id/status', (req, res) => res.json(setStatus(int(req.params.id), req.body?.status, req.user, { reason: req.body?.reason })));
api.post('/loads/:id/check-calls', (req, res) => res.json(addCheckCall(int(req.params.id), req.body || {}, req.user)));
api.post('/loads/:id/copy', (req, res) => res.json(copyLoad(int(req.params.id), req.user)));
api.post('/loads/:id/rate-confirmations', (req, res) => { const rc = createRateCon(int(req.params.id), req.user); res.json({ id: rc.id, version: rc.version, link: rc.link, total: money(rc.total_cents) }); });
api.get('/rate-confirmations/:id/link', (req, res) => { const rc = rateConById(int(req.params.id)); res.json({ link: signLink(rc.token), status: rc.status }); });

// ---------------------------------------------------------------- documents (BOL, POD, receipts, insurance...)
const DOC_KINDS = ['bol', 'pod', 'rate_con', 'invoice', 'lumper', 'insurance', 'w9', 'agreement', 'other'];
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });
api.post('/documents', upload.single('file'), (req, res) => {
  if (!req.file) throw err('Choose a file');
  const loadId = int(req.body.load_id);
  const vendorId = int(req.body.vendor_id);
  if (!loadId && !vendorId) throw err('Say which load or vendor the file is for');
  if (loadId && !get('SELECT 1 FROM loads WHERE id = ?', loadId)) throw err('Load not found');
  if (vendorId && !get('SELECT 1 FROM vendors WHERE id = ?', vendorId)) throw err('Vendor not found');
  const kind = DOC_KINDS.includes(req.body.kind) ? req.body.kind : 'other';
  const stored = `${crypto.randomBytes(16).toString('hex')}${path.extname(req.file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 8)}`;
  fs.writeFileSync(path.join(config.filesDir, stored), req.file.buffer);
  const id = Number(run('INSERT INTO documents (load_id, vendor_id, kind, filename, mime, size, stored_as, uploaded_by) VALUES (?,?,?,?,?,?,?,?)',
    loadId, vendorId, kind, req.file.originalname.slice(0, 200), req.file.mimetype, req.file.size, stored, req.user.id).lastInsertRowid);
  audit(req.user.id, loadId ? 'load' : 'vendor', loadId || vendorId, 'document', `${kind}: ${req.file.originalname}`);
  res.json({ id });
});
api.get('/documents/:id', (req, res) => {
  const d = get('SELECT * FROM documents WHERE id = ?', int(req.params.id));
  if (!d) throw err('Not found', 404);
  res.setHeader('Content-Type', d.mime || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${d.filename.replace(/["\\\r\n]/g, '_')}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
  res.sendFile(path.join(config.filesDir, d.stored_as));
});
api.delete('/documents/:id', (req, res) => {
  const d = get('SELECT * FROM documents WHERE id = ?', int(req.params.id));
  if (!d) throw err('Not found', 404);
  run('DELETE FROM documents WHERE id = ?', d.id);
  fs.rmSync(path.join(config.filesDir, d.stored_as), { force: true });
  audit(req.user.id, d.load_id ? 'load' : 'vendor', d.load_id || d.vendor_id, 'document_deleted', d.filename);
  res.json({ ok: true });
});

// ---------------------------------------------------------------- team, settings, CRM link
api.get('/users', (req, res) => res.json(listUsers()));
api.post('/users', admin, (req, res) => res.json(saveUser(req.user.id, null, req.body || {})));
api.put('/users/:id', admin, (req, res) => res.json(saveUser(req.user.id, int(req.params.id), req.body || {})));
api.post('/password', (req, res) => { const u = changePassword(req.user, req.body?.current, req.body?.password); setSession(req, res, u); res.json(publicUser(u)); });

const SETTING_KEYS = ['company_name', 'company_address', 'company_city', 'company_state', 'company_zip', 'company_phone', 'company_email', 'billing_email',
  'dispatch_email', 'company_mc', 'company_dot', 'brand_color', 'load_prefix', 'invoice_prefix', 'min_margin_pct', 'checkcall_hours',
  'insurance_min_auto_cents', 'insurance_min_cargo_cents', 'ratecon_terms', 'invoice_terms', 'bol_terms'];
const visibleSettings = () => Object.fromEntries(SETTING_KEYS.map((k) => [k, getSettings()[k]]));
api.get('/settings', (req, res) => res.json(visibleSettings()));
api.put('/settings', admin, (req, res) => {
  const b = Object.fromEntries(Object.entries(req.body || {}).filter(([k]) => SETTING_KEYS.includes(k)));
  if ('brand_color' in b && !/^#[0-9a-f]{6}$/i.test(b.brand_color)) throw err('Pick a colour');
  if ('load_prefix' in b && !/^[A-Za-z0-9-]{1,6}$/.test(b.load_prefix)) throw err('The load number prefix is 1 to 6 letters or digits');
  for (const k of ['min_margin_pct', 'checkcall_hours', 'insurance_min_auto_cents', 'insurance_min_cargo_cents']) if (k in b && !(Number(b[k]) >= 0)) throw err(`${k.replace(/_/g, ' ')} must be a number`);
  setSettings(b);
  audit(req.user.id, 'settings', null, 'updated', Object.keys(b).join(', '));
  res.json(visibleSettings());
});
api.get('/crm', admin, (req, res) => res.json({ ...crmLink(), endpoint: `${config.publicUrl}/api/integrations/crm` }));
api.put('/crm', admin, (req, res) => { setCrmUrl(req.body?.url); res.json(crmLink()); });
api.post('/crm/secret', admin, (req, res) => { const secret = newLinkSecret(); audit(req.user.id, 'settings', null, 'crm_secret'); res.json({ ...crmLink(), secret }); });
api.delete('/crm', admin, (req, res) => { disconnect(); res.json(crmLink()); });
api.get('/audit', admin, (req, res) => res.json(all('SELECT a.*, u.name user_name FROM audit a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 200')));

api.use((e, req, res, next) => {
  if (!e.status) console.error(e);
  res.status(e.status || (e.code === 'LIMIT_FILE_SIZE' ? 413 : 500)).json({ error: e.status ? e.message : (e.code === 'LIMIT_FILE_SIZE' ? 'That file is over 20 MB' : 'Something went wrong. Try again.') });
});
