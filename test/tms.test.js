// End to end over HTTP: first-run setup, customers, carrier compliance, a load from booking to paid,
// the rate confirmation e-signature, printable documents, and the signed link from Kokal CRM.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-tms-'));
process.env.DATA_DIR = dir;
process.env.SETUP_CODE = 'ABC123';
process.env.DISABLE_WORKERS = '1';
delete process.env.KOKAL_NO_AUTH;

let server, base;
before(async () => {
  const { createApp } = await import('../src/server.js');
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server?.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function browser() {
  let cookie = '';
  const call = async (method, url, body, raw = false) => {
    const r = await fetch(base + url, { method, redirect: 'manual', headers: { ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const data = raw || !r.headers.get('content-type')?.includes('json') ? await r.text() : await r.json();
    return { status: r.status, data, headers: r.headers };
  };
  return { call, ok: async (m, u, b) => { const r = await call(m, u, b); assert.ok(r.status < 300, `${m} ${u}: ${r.status} ${JSON.stringify(r.data)}`); return r.data; } };
}
const admin = browser();
const ctx = {};

test('first run needs the setup code, then makes the admin', async () => {
  assert.equal((await admin.call('GET', '/api/customers')).status, 401);
  const bad = await admin.call('POST', '/api/install', { setup_code: 'nope', company: 'Acme Logistics', name: 'Ana', email: 'ana@acmelogistics.com', password: 'longpassword' });
  assert.equal(bad.status, 400);
  await admin.ok('POST', '/api/install', { setup_code: 'abc123', company: 'Acme Logistics', mc: 'MC-778899', name: 'Ana', email: 'ana@acmelogistics.com', password: 'longpassword' });
  const me = await admin.ok('GET', '/api/me');
  assert.equal(me.user.role, 'admin');
  assert.equal((await admin.call('POST', '/api/install', { setup_code: 'ABC123' })).status, 409);
  const s = await admin.ok('GET', '/api/settings');
  assert.equal(s.company_mc, '778899');
});

test('team members get roles; only admins add them', async () => {
  const d = await admin.ok('POST', '/api/users', { name: 'Dan Dispatch', email: 'dan@acmelogistics.com', password: 'dispatch123', role: 'dispatcher', phone: '555-0101' });
  ctx.dan = d.id;
  const dan = browser();
  await dan.ok('POST', '/api/auth/login', { email: 'dan@acmelogistics.com', password: 'dispatch123' });
  assert.equal((await dan.call('POST', '/api/users', { name: 'X', email: 'x@y.com', password: 'whatever12', role: 'admin' })).status, 403);
  ctx.danBrowser = dan;
  const wrong = await browser().call('POST', '/api/auth/login', { email: 'dan@acmelogistics.com', password: 'nope' });
  assert.equal(wrong.status, 401);
});

test('customers: billing terms are billing’s call', async () => {
  const c = await admin.ok('POST', '/api/customers', { name: 'Big Box Retail', city: 'Dallas', state: 'tx', payment_terms_days: 45, credit_limit: '$20,000', billing_email: 'ap@bigbox.com' });
  assert.equal(c.state, 'TX');
  assert.equal(c.credit_limit_cents, 2000000);
  ctx.customer = c.id;
  const r = await ctx.danBrowser.call('PUT', `/api/customers/${c.id}`, { credit_limit: '99999' });
  assert.equal(r.status, 403);
  await ctx.danBrowser.ok('PUT', `/api/customers/${c.id}`, { phone: '214-555-0100', credit_limit: '20000' });
});

test('carriers must be compliant before they get a load', async () => {
  const v = await admin.ok('POST', '/api/vendors', { type: 'carrier', name: 'Road Runner Trucking', mc_number: 'MC 123456', dot_number: '3456789', equipment: ['dry_van', 'reefer'] });
  assert.equal(v.mc_number, '123456');
  assert.equal(v.compliance.ok, false);
  assert.ok(v.compliance.problems.some((p) => /insurance/i.test(p)));
  ctx.carrier = v.id;
  const wh = await admin.ok('POST', '/api/vendors', { type: 'warehouse', name: 'Cross Dock Co', status: 'active', w9_on_file: true });
  ctx.warehouse = wh.id;
  const dup = await admin.ok('POST', '/api/vendors', { type: 'carrier', name: 'Road Runner (copy)', mc_number: '123456' });
  assert.equal(dup.duplicates.length, 1);
  assert.ok(dup.compliance.warnings.some((w) => /impostor/.test(w)));
  const dnu = await admin.call('PUT', `/api/vendors/${dup.id}`, { status: 'do_not_use' });
  assert.equal(dnu.status, 400, 'needs a reason');
  await admin.ok('PUT', `/api/vendors/${dup.id}`, { status: 'do_not_use', do_not_use_reason: 'Impostor using a real MC' });
  assert.equal((await ctx.danBrowser.call('PUT', `/api/vendors/${dup.id}`, { status: 'active' })).status, 403);
});

const stops = [
  { kind: 'pickup', facility: 'Big Box DC', address: '100 Main St', city: 'Dallas', state: 'TX', zip: '75201', window_start: '2026-12-10T08:00', window_end: '2026-12-10T12:00', reference: 'PU-1' },
  { kind: 'delivery', facility: 'Store 42', city: 'Atlanta', state: 'GA', zip: '30301', window_start: '2026-12-12T09:00', reference: 'DEL-9' },
];

test('a load gets a unique number and checks its stops', async () => {
  const bad = await admin.call('POST', '/api/loads', { customer_id: ctx.customer, stops: [stops[1], stops[0]] });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /first stop must be a pickup/);
  const l = await ctx.danBrowser.ok('POST', '/api/loads', {
    customer_id: ctx.customer, equipment: 'dry_van', commodity: 'Paper goods', weight_lbs: 38000, pallets: 22, miles: 780, po_number: 'PO-77',
    stops, customer_charges: [{ code: 'linehaul', rate: '2500' }, { code: 'fuel', rate: 300 }],
  });
  assert.match(l.load_number, /^KL\d{2}-00001$/);
  assert.equal(l.totals.revenue, 280000);
  assert.equal(l.roles.dispatcher.user_id, ctx.dan, 'whoever books it takes their job role');
  ctx.load = l.id;
  const second = await admin.ok('POST', '/api/loads', { customer_id: ctx.customer, stops });
  assert.match(second.load_number, /-00002$/);
  const hazmat = await admin.call('POST', '/api/loads', { customer_id: ctx.customer, stops, hazmat: true });
  assert.match(hazmat.data.error, /UN number/);
});

test('an unready carrier is refused; a compliant one is assigned', async () => {
  const r = await admin.call('PUT', `/api/loads/${ctx.load}`, { carrier_id: ctx.carrier });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /can't take loads/);
  const wh = await admin.call('PUT', `/api/loads/${ctx.load}`, { carrier_id: ctx.warehouse });
  assert.match(wh.data.error, /not a carrier/);
  await admin.ok('PUT', `/api/vendors/${ctx.carrier}`, { status: 'active', insurance_expires: '2099-01-01', auto_liability: '1000000', cargo: '100000', w9_on_file: true, agreement_on_file: true });
  const early = await admin.call('POST', `/api/loads/${ctx.load}/status`, { status: 'dispatched' });
  assert.match(early.data.error, /Assign a carrier/);
  const l = await admin.ok('PUT', `/api/loads/${ctx.load}`, {
    carrier_id: ctx.carrier, driver_name: 'Joe Driver', driver_phone: '555-0199', truck_number: 'T12',
    vendor_charges: [{ code: 'linehaul', rate: 2100 }, { code: 'handling', rate: 150, vendor_id: ctx.warehouse }],
  });
  assert.equal(l.carrier.id, ctx.carrier);
  assert.equal(l.totals.cost, 225000);
  assert.equal(l.totals.carrier_cost, 210000);
  assert.equal(l.totals.margin, 55000);
  assert.equal(l.totals.margin_pct, 19.6);
});

test('rate confirmation: the carrier reads it and signs from a private link', async () => {
  const rc = await admin.ok('POST', `/api/loads/${ctx.load}/rate-confirmations`);
  assert.equal(rc.version, 1);
  assert.equal(rc.total, '$2,100.00', 'only the carrier’s own pay, not the warehouse');
  const token = rc.link.split('/rc/')[1];
  const page = await browser().call('GET', `/rc/${token}`, null, true);
  assert.equal(page.status, 200);
  assert.match(page.data, /Carrier Rate Confirmation/);
  assert.match(page.data, /Road Runner Trucking/);
  assert.match(page.data, /PU-1/);
  assert.match(page.data, /\$2,100\.00/);
  assert.doesNotMatch(page.data, /\$2,800\.00/, 'the customer rate is not shown to the carrier');
  const form = (b) => fetch(`${base}/rc/${token}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(b) });
  assert.equal((await form({ name: 'Jo' })).status, 400);
  assert.equal((await form({ name: 'Joanna Carrier', title: 'Dispatcher', agree: '1' })).status, 303);
  const signed = await (await fetch(`${base}/rc/${token}`)).text();
  assert.match(signed, /Signed electronically/);
  assert.equal((await form({ name: 'Joanna Carrier', agree: '1' })).status, 400, 'signs once');
  const l = await admin.ok('GET', `/api/loads/${ctx.load}`);
  assert.equal(l.rate_confirmations[0].status, 'signed');
  ctx.rc = l.rate_confirmations[0].id;
});

test('a load moves to delivered, is invoiced and paid', async () => {
  let l = await admin.ok('POST', `/api/loads/${ctx.load}/status`, { status: 'dispatched' });
  assert.equal(l.status, 'dispatched');
  assert.ok(l.warnings.some((w) => /check call/.test(w)));
  l = await admin.ok('POST', `/api/loads/${ctx.load}/check-calls`, { status: 'in_transit', location: 'Shreveport, LA', eta: '2026-12-12T08:30', stop_id: l.stops[0].id, departed: true });
  assert.equal(l.status, 'in_transit');
  assert.ok(l.stops[0].departed_at);
  assert.ok(!l.warnings.some((w) => /check call/.test(w)));
  const list = await admin.ok('GET', '/api/loads?status=moving');
  assert.equal(list.length, 1);
  assert.equal(list[0].overdue, false);
  assert.equal((await ctx.danBrowser.call('POST', `/api/loads/${ctx.load}/status`, { status: 'delivered' })).status, 200);
  assert.equal((await ctx.danBrowser.call('POST', `/api/loads/${ctx.load}/status`, { status: 'invoiced' })).status, 403, 'billing invoices');
  l = await admin.ok('POST', `/api/loads/${ctx.load}/status`, { status: 'invoiced' });
  assert.equal(l.invoice_number, 'INV-1001');
  const locked = await admin.call('PUT', `/api/loads/${ctx.load}`, { customer_charges: [{ code: 'linehaul', rate: 1 }] });
  assert.match(locked.data.error, /locked/);
  assert.equal((await admin.call('POST', `/api/loads/${ctx.load}/status`, { status: 'cancelled', reason: 'x' })).status, 400);
  const inv = await admin.call('GET', `/print/invoice/${ctx.load}`, null, true);
  assert.match(inv.data, /INV-1001/);
  assert.match(inv.data, /\$2,800\.00/);
  const bol = await admin.call('GET', `/print/bol/${ctx.load}`, null, true);
  assert.match(bol.data, /Straight Bill of Lading/);
  assert.match(bol.data, /Big Box DC/);
  const rcp = await admin.call('GET', `/print/ratecon/${ctx.rc}`, null, true);
  assert.match(rcp.data, /Joanna Carrier/);
  assert.equal((await browser().call('GET', `/print/bol/${ctx.load}`, null, true)).status, 302, 'printing needs sign-in');
  l = await admin.ok('POST', `/api/loads/${ctx.load}/status`, { status: 'paid' });
  assert.ok(l.paid_at);
});

test('changing the carrier voids its rate confirmation; lanes and copies help the next load', async () => {
  const c = await admin.ok('POST', `/api/loads/${ctx.load}/copy`);
  assert.match(c.load_number, /-00003$/);
  assert.equal(c.carrier_id, null);
  assert.equal(c.totals.revenue, 280000);
  assert.equal(c.stops[0].window_start, null);
  const lanes = await admin.ok('GET', '/api/lanes?origin_state=TX&dest_state=GA&origin_city=Dallas&dest_city=Atlanta');
  assert.equal(lanes.summary.count, 1);
  assert.equal(lanes.summary.avg_cost, 225000);
  assert.equal(lanes.loads[0].exact, true);
  await admin.ok('PUT', `/api/loads/${c.id}`, { carrier_id: ctx.carrier, vendor_charges: [{ code: 'linehaul', rate: 2000 }] });
  await admin.ok('POST', `/api/loads/${c.id}/rate-confirmations`);
  const swapped = await admin.ok('PUT', `/api/loads/${c.id}`, { carrier_id: null });
  assert.equal(swapped.rate_confirmations[0].status, 'void');
  const csv = await admin.call('GET', '/api/loads.csv', null, true);
  assert.match(csv.data.split('\n')[0], /^load_number,status/);
  const cancel = await admin.call('POST', `/api/loads/${c.id}/status`, { status: 'cancelled' });
  assert.match(cancel.data.error, /why/);
  await admin.ok('POST', `/api/loads/${c.id}/status`, { status: 'cancelled', reason: 'Customer cancelled' });
  const dash = await admin.ok('GET', '/api/dashboard');
  assert.equal(dash.counts.paid, 1);
});

test('Kokal CRM: a signed request makes an active company a customer', async () => {
  const link = await admin.ok('POST', '/api/crm/secret');
  assert.match(link.secret, /^ktms_/);
  const send = (body, { secret = link.secret, ts = Math.floor(Date.now() / 1000) } = {}) => {
    const raw = JSON.stringify(body);
    const sig = crypto.createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex');
    return fetch(`${base}/api/integrations/crm`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-kokal-timestamp': String(ts), 'x-kokal-signature': `sha256=${sig}` }, body: raw });
  };
  const co = { id: 77, name: 'Fresh Foods Inc', domain: 'freshfoods.com', website: 'https://freshfoods.com', location: 'Fresno, CA', account_manager: { name: 'Mia AM', email: 'mia@acmelogistics.com' } };
  const contacts = [{ email: 'ship@freshfoods.com', name: 'Sam Shipper', title: 'Logistics manager' }, { email: 'not-an-email' }];
  assert.equal((await send({ event: 'company.active', company: co }, { secret: 'wrong' })).status, 401);
  assert.equal((await send({ event: 'company.active', company: co }, { ts: Math.floor(Date.now() / 1000) - 3600 })).status, 401);
  const r = await send({ event: 'company.active', company: co, contacts });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.action, 'created');
  let c = await admin.ok('GET', `/api/customers/${j.customer_id}`);
  assert.equal(c.source, 'crm');
  assert.equal(c.city, 'Fresno');
  assert.equal(c.state, 'CA');
  assert.equal(c.account_manager_name, 'Mia AM');
  assert.equal(c.contacts.length, 1);
  // Billing set in the TMS survives a CRM update.
  await admin.ok('PUT', `/api/customers/${c.id}`, { payment_terms_days: 15 });
  const again = await (await send({ event: 'company.updated', company: { ...co, name: 'Fresh Foods' }, contacts })).json();
  assert.equal(again.action, 'updated');
  c = await admin.ok('GET', `/api/customers/${c.id}`);
  assert.equal(c.name, 'Fresh Foods');
  assert.equal(c.payment_terms_days, 15);
  assert.equal(c.contacts.length, 1);
  await send({ event: 'company.inactive', company: co });
  c = await admin.ok('GET', `/api/customers/${c.id}`);
  assert.equal(c.status, 'inactive');
  const blocked = await admin.call('POST', '/api/loads', { customer_id: c.id, stops });
  assert.match(blocked.data.error, /inactive/);
  assert.equal((await send({ event: 'ping' })).status, 200);
  const view = await admin.ok('GET', '/api/crm');
  assert.equal(view.connected, true);
  assert.ok(view.events.length >= 4);
});
