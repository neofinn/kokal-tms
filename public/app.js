// Kokal TMS: single-page UI, no build step.
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const view = $('#view');
let ME = null;
let META = null;

const money = (c) => (c == null ? '' : `${c < 0 ? '-' : ''}$${(Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const dollars = (c) => (c == null ? '' : (c / 100).toFixed(2));
const fmtDate = (s) => {
  if (!s) return '';
  const local = /T\d\d:\d\d$/.test(s);   // stop windows are the stop's own wall time
  const d = new Date(local ? s : `${String(s).replace(' ', 'T')}Z`);
  if (isNaN(d)) return esc(s);
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', ...(String(s).length > 10 ? { hour: 'numeric', minute: '2-digit' } : {}) });
};
const statusBadge = (s) => `<span class="badge s-${esc(s)}">${esc(META?.status_text[s] || s)}</span>`;
const opts = (obj, sel, blank) => `${blank !== undefined ? `<option value="">${esc(blank)}</option>` : ''}${Object.entries(obj).map(([k, v]) => `<option value="${esc(k)}" ${String(sel ?? '') === String(k) ? 'selected' : ''}>${esc(v)}</option>`).join('')}`;
const val = (v) => esc(v ?? '');

async function api(method, url, body) {
  const o = { method, headers: {} };
  if (body instanceof FormData) o.body = body;
  else if (body !== undefined) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(body); }
  const r = await fetch(`/api${url}`, o);
  if (r.status === 401 && !url.startsWith('/auth')) { showLogin(); throw new Error('Sign in to continue'); }
  const data = r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text();
  if (!r.ok) throw new Error(data?.error || `Request failed (${r.status})`);
  return data;
}
const GET = (u) => api('GET', u);
function toast(msg, error = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast${error ? ' error' : ''}`;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.add('hidden'), error ? 6000 : 3000);
}
const run = (fn) => Promise.resolve().then(fn).catch((e) => toast(e.message, true));
const go = (h) => { if (location.hash === h) route(); else location.hash = h; };
function modal(html) { $('#modal-card').innerHTML = html; $('#modal').classList.remove('hidden'); return $('#modal-card'); }
const closeModal = () => $('#modal').classList.add('hidden');
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal' || e.target.dataset.close !== undefined) closeModal(); });
const formData = (f) => Object.fromEntries(new FormData(f));
const isAdmin = () => ME?.user?.role === 'admin';
const canBill = () => ['admin', 'billing'].includes(ME?.user?.role);

// ---------------------------------------------------------------- sign-in and first run
async function boot() {
  const brand = await GET('/brand');
  applyBrand(brand);
  ME = await GET('/me');
  if (!ME.authenticated) return showLogin();
  META = await GET('/meta');
  $('#login').classList.add('hidden');
  $('#shell').classList.remove('hidden');
  $('#me').innerHTML = `${esc(ME.user?.name || '')}<br><span class="sub">${esc(META.user_roles[ME.user?.role] || '')}</span><br>${ME.auth_required ? '<button id="logout">Sign out</button>' : ''}`;
  $('#logout')?.addEventListener('click', () => run(async () => { await api('POST', '/auth/logout'); location.reload(); }));
  route();
}
function applyBrand(b) {
  document.documentElement.style.setProperty('--c', b.color || '#1240e0');
  $('#brand-name').textContent = b.name || 'Kokal TMS';
  document.title = `${b.name || 'Kokal'} TMS`;
}
function showLogin() {
  $('#shell').classList.add('hidden');
  $('#login').classList.remove('hidden');
  const card = $('#auth-card');
  if (ME?.install_required) {
    card.innerHTML = `<h1>Set up Kokal TMS</h1><p class="muted">Your company and the first admin. The setup code is on the server: <code>grep SETUP_CODE deploy/.env</code></p>
      <form class="form" id="inst"><label>Setup code<input name="setup_code" required></label><label>Company name<input name="company" required></label>
      <div class="row"><label>Your MC number<input name="mc" placeholder="MC-123456"></label><label>USDOT number<input name="dot"></label></div>
      <label>Your name<input name="name" required autocomplete="name"></label><label>Your email<input name="email" type="email" required autocomplete="email"></label>
      <label>Password<input name="password" type="password" minlength="8" required autocomplete="new-password"></label><button class="btn primary">Create the TMS</button></form>`;
    $('#inst').addEventListener('submit', (e) => run(async () => { e.preventDefault(); await api('POST', '/install', formData(e.target)); location.hash = '#/settings'; location.reload(); }));
    return;
  }
  card.innerHTML = `<h1>Sign in</h1><p class="muted">${esc($('#brand-name').textContent)}</p><form class="form" id="lf">
    <label>Email<input name="email" type="email" required autocomplete="email"></label><label>Password<input name="password" type="password" required autocomplete="current-password"></label>
    <button class="btn primary">Sign in</button></form><p class="sub">Forgot your password? Ask an admin to set a new one under Team.</p>`;
  $('#lf').addEventListener('submit', (e) => run(async () => { e.preventDefault(); await api('POST', '/auth/login', formData(e.target)); location.reload(); }));
}

// ---------------------------------------------------------------- router
const routes = [
  [/^\/?$/, 'home', renderHome],
  [/^\/loads\/new$/, 'new', () => renderLoad(null)],
  [/^\/loads\/(\d+)$/, 'loads', (m) => renderLoad(Number(m[1]))],
  [/^\/loads$/, 'loads', renderLoads],
  [/^\/customers\/new$/, 'customers', () => renderCustomer(null)],
  [/^\/customers\/(\d+)$/, 'customers', (m) => renderCustomer(Number(m[1]))],
  [/^\/customers$/, 'customers', renderCustomers],
  [/^\/vendors\/new$/, 'vendors', () => renderVendor(null)],
  [/^\/vendors\/(\d+)$/, 'vendors', (m) => renderVendor(Number(m[1]))],
  [/^\/vendors$/, 'vendors', renderVendors],
  [/^\/team$/, 'team', renderTeam],
  [/^\/settings$/, 'settings', renderSettings],
];
const query = () => Object.fromEntries(new URLSearchParams(location.hash.split('?')[1] || ''));
async function route() {
  const p = (location.hash.slice(1) || '/').split('?')[0];
  $('#side').classList.remove('open');
  for (const [re, nav, fn] of routes) {
    const m = p.match(re);
    if (!m) continue;
    $$('#nav a').forEach((a) => a.classList.toggle('on', a.dataset.nav === nav));
    view.innerHTML = '<p class="muted">Loading…</p>';
    try { await fn(m); } catch (e) { view.innerHTML = `<div class="card"><p class="err">${esc(e.message)}</p></div>`; }
    window.scrollTo(0, 0);
    return;
  }
  view.innerHTML = '<div class="card">Page not found. <a href="#/">Dashboard</a></div>';
}
window.addEventListener('hashchange', route);
$('#menu').addEventListener('click', () => $('#side').classList.toggle('open'));

// ---------------------------------------------------------------- dashboard
const loadTable = (rows, empty = 'Nothing here.') => (rows.length ? `<div class="table-wrap"><table><thead><tr><th>Load</th><th>Customer</th><th>Route</th><th>Pickup</th><th>Carrier</th><th class="r">Revenue</th><th class="r">Margin</th><th>Status</th></tr></thead><tbody>
  ${rows.map((l) => `<tr class="click" data-href="#/loads/${l.id}"><td><b>${esc(l.load_number)}</b>${l.customer_ref ? `<div class="sub">${esc(l.customer_ref)}</div>` : ''}</td><td>${esc(l.customer_name || '')}</td>
    <td>${esc(l.origin || '?')} → ${esc(l.destination || '?')}</td><td class="nowrap">${fmtDate(l.pickup_at)}</td>
    <td>${l.carrier_name ? esc(l.carrier_name) : '<span class="badge b-warn">Needs carrier</span>'}${l.carrier_id && l.ratecon_status !== 'signed' && !['delivered', 'invoiced', 'paid', 'cancelled'].includes(l.status) ? '<div class="sub err">Rate con not signed</div>' : ''}</td>
    <td class="r">${money(l.revenue)}</td><td class="r ${l.margin < 0 ? 'err' : ''}">${l.revenue ? `${money(l.margin)}<div class="sub">${Math.round((l.margin / l.revenue) * 1000) / 10}%</div>` : ''}</td>
    <td>${statusBadge(l.status)}${l.overdue ? '<div class="sub err">Check call due</div>' : ''}</td></tr>`).join('')}</tbody></table></div>` : `<p class="muted">${empty}</p>`);
view.addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-href]');
  if (tr && !e.target.closest('a,button,input,select')) go(tr.dataset.href);
});

async function renderHome() {
  const d = await GET('/dashboard');
  const c = d.counts;
  view.innerHTML = `<div class="head"><h1>Dashboard</h1><div class="spacer"></div><a class="btn primary" href="#/loads/new">+ New load</a></div>
  <div class="kpis">
    <div class="kpi"><span>Needs a carrier</span><b>${d.needs_carrier.length}</b></div>
    <div class="kpi"><span>On the road</span><b>${(c.dispatched || 0) + (c.at_pickup || 0) + (c.in_transit || 0) + (c.at_delivery || 0)}</b></div>
    <div class="kpi"><span>Check calls due</span><b class="${d.overdue.length ? 'err' : ''}">${d.overdue.length}</b></div>
    <div class="kpi"><span>To invoice</span><b>${d.to_invoice.length}</b></div>
    <div class="kpi"><span>Open invoices</span><b>${money(d.ar.total)}</b>${d.ar.past_due ? `<span class="err">${money(d.ar.past_due)} past due</span>` : ''}</div>
    <div class="kpi"><span>This month: ${d.month.loads} loads</span><b>${money(d.month.revenue)}</b><span>margin ${money(d.month.margin)}${d.month.revenue ? ` (${Math.round((d.month.margin / d.month.revenue) * 1000) / 10}%)` : ''}</span></div>
  </div>
  ${d.expiring.length ? `<div class="warnings"><b>Carrier insurance expiring:</b><ul>${d.expiring.map((v) => `<li><a href="#/vendors/${v.id}">${esc(v.name)}</a>: ${esc(v.insurance_expires)}</li>`).join('')}</ul></div>` : ''}
  ${d.mine.length ? `<div class="card"><h2>My loads</h2>${loadTable(d.mine)}</div>` : ''}
  <div class="grid2"><div class="card"><h2>Pickups today</h2>${loadTable(d.pickups_today, 'No pickups today.')}</div><div class="card"><h2>Deliveries today</h2>${loadTable(d.deliveries_today, 'No deliveries today.')}</div></div>
  <div class="card"><h2>Check calls due</h2>${loadTable(d.overdue, 'Every moving load has a recent check call.')}</div>
  <div class="card"><h2>Needs a carrier</h2>${loadTable(d.needs_carrier, 'Every booked load is covered.')}</div>
  <div class="card"><h2>Rate confirmation not signed</h2>${loadTable(d.unsigned, 'All signed.')}</div>
  <div class="card"><h2>Delivered, to invoice</h2>${loadTable(d.to_invoice, 'Nothing waiting.')}</div>`;
}

// ---------------------------------------------------------------- loads list
const TABS = [['open', 'Open'], ['booked', 'Needs carrier'], ['moving', 'On the road'], ['delivered', 'Delivered'], ['invoiced', 'Invoiced'], ['quote', 'Quotes'], ['paid', 'Paid'], ['cancelled', 'Cancelled'], ['', 'All']];
async function renderLoads() {
  const q = query();
  const status = q.status ?? 'open';
  const params = new URLSearchParams({ ...(status ? { status } : {}), ...(q.q ? { q: q.q } : {}), ...(q.mine ? { mine: 1 } : {}) });
  const rows = await GET(`/loads?${params}`);
  const link = (o) => `#/loads?${new URLSearchParams({ status, ...(q.q ? { q: q.q } : {}), ...(q.mine ? { mine: 1 } : {}), ...o })}`;
  view.innerHTML = `<div class="head"><h1>Loads</h1><div class="spacer"></div><a class="btn" href="/api/loads.csv?${params}">Export CSV</a><a class="btn primary" href="#/loads/new">+ New load</a></div>
    <div class="tabs">${TABS.map(([k, t]) => `<a href="${link({ status: k })}" class="${k === status ? 'on' : ''}">${t}</a>`).join('')}</div>
    <form class="toolbar" id="lf"><input class="search" name="q" value="${val(q.q)}" placeholder="Load #, PO, BOL, PRO, customer, carrier, city"><label class="check"><input type="checkbox" name="mine" ${q.mine ? 'checked' : ''}> Only my loads</label><button class="btn">Search</button></form>
    <div class="card">${loadTable(rows, 'No loads match.')}</div>`;
  $('#lf').addEventListener('submit', (e) => { e.preventDefault(); const f = formData(e.target); go(`#/loads?${new URLSearchParams({ status, ...(f.q ? { q: f.q } : {}), ...(f.mine ? { mine: 1 } : {}) })}`); });
}

// ---------------------------------------------------------------- load editor
const STOP_FIELDS = ['facility', 'address', 'city', 'state', 'zip', 'contact_name', 'contact_phone', 'reference', 'notes'];
function stopHtml(s, i) {
  return `<div class="stop-ed ${s.kind}" data-i="${i}"><div class="card-head"><select name="kind"><option value="pickup" ${s.kind === 'pickup' ? 'selected' : ''}>Pickup</option><option value="delivery" ${s.kind === 'delivery' ? 'selected' : ''}>Delivery</option></select>
    <b>Stop ${i + 1}</b><div class="spacer"></div><button type="button" class="link" data-stop="up">↑</button><button type="button" class="link" data-stop="down">↓</button><button type="button" class="link danger" data-stop="remove">Remove</button></div>
    <div class="row"><label>Facility<input name="facility" value="${val(s.facility)}"></label><label>Address<input name="address" value="${val(s.address)}"></label></div>
    <div class="row"><label>City<input name="city" value="${val(s.city)}" required></label><label>State<input name="state" value="${val(s.state)}" maxlength="3" required></label><label>ZIP<input name="zip" value="${val(s.zip)}"></label>
      <label>Appointment<select name="appt_type"><option value="appt" ${s.appt_type !== 'fcfs' ? 'selected' : ''}>Appointment</option><option value="fcfs" ${s.appt_type === 'fcfs' ? 'selected' : ''}>FCFS (window)</option></select></label></div>
    <div class="row"><label>From<input type="datetime-local" name="window_start" value="${val(s.window_start)}"></label><label>To<input type="datetime-local" name="window_end" value="${val(s.window_end)}"></label>
      <label>${s.kind === 'pickup' ? 'Pickup' : 'Delivery'} #<input name="reference" value="${val(s.reference)}"></label></div>
    <div class="row"><label>Contact<input name="contact_name" value="${val(s.contact_name)}"></label><label>Phone<input name="contact_phone" value="${val(s.contact_phone)}"></label><label>Notes<input name="notes" value="${val(s.notes)}"></label></div>
    ${s.arrived_at || s.departed_at ? `<p class="sub">Arrived ${fmtDate(s.arrived_at) || '—'} · departed ${fmtDate(s.departed_at) || '—'}</p>` : ''}
    <input type="hidden" name="arrived_at" value="${val(s.arrived_at)}"><input type="hidden" name="departed_at" value="${val(s.departed_at)}"></div>`;
}
function chargeHtml(c, side, vendors) {
  return `<div class="charge-row ${side}"><label>Charge<select name="code">${opts(META.charge_codes, c.code || 'linehaul')}</select></label>
    ${side === 'vendor' ? `<label>Paid to<select name="vendor_id"><option value="">The carrier</option>${vendors.map((v) => `<option value="${v.id}" ${String(v.id) === String(c.vendor_id || '') ? 'selected' : ''}>${esc(v.name)} (${esc(META.vendor_types[v.type])})</option>`).join('')}</select></label>` : ''}
    <label>Note<input name="description" value="${val(c.description)}"></label><label>Qty<input name="quantity" type="number" step="any" value="${val(c.quantity ?? 1)}"></label>
    <label>Rate $<input name="rate" inputmode="decimal" value="${c.rate_cents != null ? dollars(c.rate_cents) : val(c.rate)}"></label><label>Amount<input readonly tabindex="-1" name="amount_view" value="${c.amount_cents != null ? money(c.amount_cents) : ''}"></label>
    <button type="button" class="link danger" data-charge="remove">✕</button></div>`;
}

async function renderLoad(id) {
  const [l, customers, vendors] = await Promise.all([id ? GET(`/loads/${id}`) : null, GET('/customers?status=active'), GET('/vendors')]);
  const q = query();
  const load = l || { status: 'booked', mode: 'ftl', equipment: 'dry_van', trailer_length: 53, customer_id: q.customer ? Number(q.customer) : null,
    stops: [{ kind: 'pickup' }, { kind: 'delivery' }], customer_charges: [{ code: 'linehaul' }], vendor_charges: [{ code: 'linehaul' }], roles: {} };
  if (l && !customers.some((c) => c.id === l.customer_id) && l.customer) customers.push(l.customer);
  const haulers = vendors.filter((v) => META.hauling_types.includes(v.type));
  const locked = ['invoiced', 'paid'].includes(load.status);
  const statuses = META.statuses;
  view.innerHTML = `<div class="head"><a href="#/loads" class="btn sm">← Loads</a><h1>${l ? `Load ${esc(l.load_number)}` : 'New load'}</h1>${l ? statusBadge(l.status) : ''}<div class="spacer"></div>
    ${l ? `<button class="btn" id="copy">Copy as new load</button><a class="btn" target="_blank" href="/print/bol/${l.id}">BOL</a>${l.customer_charges.length ? `<a class="btn" target="_blank" href="/print/invoice/${l.id}">Invoice</a>` : ''}` : ''}</div>
    ${l ? `<div class="status-bar">${statuses.map((s, i) => `<button data-status="${s}" class="${s === l.status ? 'on' : statuses.indexOf(l.status) > i ? 'done' : ''}">${esc(META.status_text[s])}</button>`).join('')}
      ${l.status !== 'cancelled' && !locked ? '<button data-status="cancelled" class="link danger">Cancel load</button>' : ''}</div>
      ${l.status === 'cancelled' ? `<div class="problems">Cancelled: ${esc(l.cancelled_reason)}</div>` : ''}
      ${l.warnings.length ? `<div class="warnings"><ul style="margin:0;padding-left:18px">${l.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}` : ''}
    <form id="lf" class="form">
    <div class="card"><h2>Customer and references</h2>
      <div class="row"><label>Customer<select name="customer_id" required ${locked ? 'disabled' : ''}>${opts(Object.fromEntries(customers.map((c) => [c.id, c.name + (c.status !== 'active' ? ` (${c.status.replace('_', ' ')})` : '')])), load.customer_id, 'Pick the customer')}</select></label>
        ${!l ? `<label>Save as<select name="status"><option value="booked">Booked load</option><option value="quote">Quote</option></select></label>` : ''}
        <label>Customer ref<input name="customer_ref" value="${val(load.customer_ref)}"></label><label>PO #<input name="po_number" value="${val(load.po_number)}"></label></div>
      <div class="row"><label>BOL #<input name="bol_number" value="${val(load.bol_number)}"></label><label>PRO #<input name="pro_number" value="${val(load.pro_number)}"></label><label>Seal #<input name="seal_number" value="${val(load.seal_number)}"></label><label>Miles<input name="miles" type="number" min="0" value="${val(load.miles)}"></label></div>
      ${!customers.length ? '<p class="sub">No active customers yet. <a href="#/customers/new">Add one</a>, or mark a company active in Kokal CRM.</p>' : ''}
    </div>
    <div class="card"><div class="card-head"><h2>Route</h2><div class="spacer"></div><button type="button" class="btn sm" data-add-stop="pickup">+ Pickup</button><button type="button" class="btn sm" data-add-stop="delivery">+ Delivery</button></div>
      <div id="stops">${load.stops.map(stopHtml).join('')}</div><div id="lanes"></div></div>
    <div class="card"><h2>Freight</h2>
      <div class="row"><label>Mode<select name="mode">${opts(META.modes, load.mode)}</select></label><label>Equipment<select name="equipment">${opts(META.equipment, load.equipment)}</select></label>
        <label>Trailer length (ft)<input name="trailer_length" type="number" value="${val(load.trailer_length)}"></label><label>Temp min °F<input name="temp_min" type="number" step="any" value="${val(load.temp_min)}"></label><label>Temp max °F<input name="temp_max" type="number" step="any" value="${val(load.temp_max)}"></label></div>
      <div class="row"><label>Commodity<input name="commodity" value="${val(load.commodity)}"></label><label>Weight (lbs)<input name="weight_lbs" type="number" min="0" value="${val(load.weight_lbs)}"></label>
        <label>Pieces<input name="pieces" type="number" min="0" value="${val(load.pieces)}"></label><label>Package type<input name="package_type" value="${val(load.package_type)}" placeholder="pallets, cartons…"></label><label>Pallets<input name="pallets" type="number" min="0" value="${val(load.pallets)}"></label></div>
      <div class="row"><label>Dimensions<input name="dimensions" value="${val(load.dimensions)}"></label><label>Declared value $<input name="declared_value" value="${load.declared_value_cents != null ? dollars(load.declared_value_cents) : ''}"></label>
        <label class="check" style="align-self:end"><input type="checkbox" name="hazmat" ${load.hazmat ? 'checked' : ''}> Hazmat</label><label>UN #<input name="hazmat_un" value="${val(load.hazmat_un)}"></label><label>Class<input name="hazmat_class" value="${val(load.hazmat_class)}"></label><label>Emergency phone<input name="hazmat_emergency_phone" value="${val(load.hazmat_emergency_phone)}"></label></div>
      <label>Special instructions (shown on the rate confirmation and BOL)<textarea name="special_instructions">${val(load.special_instructions)}</textarea></label></div>
    <div class="grid2">
      <div class="card"><div class="card-head"><h2>Customer rate</h2><div class="spacer"></div>${locked ? '<span class="sub">Locked: invoiced</span>' : '<button type="button" class="btn sm" data-add-charge="customer">+ Charge</button>'}</div><div id="cust-charges">${load.customer_charges.map((c) => chargeHtml(c, 'customer', vendors)).join('')}</div></div>
      <div class="card"><div class="card-head"><h2>Carrier and vendor pay</h2><div class="spacer"></div><button type="button" class="btn sm" data-add-charge="vendor">+ Charge</button></div><div id="vend-charges">${load.vendor_charges.map((c) => chargeHtml(c, 'vendor', vendors)).join('')}</div></div>
    </div>
    <div class="totals" id="totals"></div>
    <div class="card" style="margin-top:16px"><h2>Carrier and driver</h2>
      <div class="row"><label>Carrier<select name="carrier_id">${`<option value="">No carrier yet</option>${haulers.map((v) => `<option value="${v.id}" ${v.id === load.carrier_id ? 'selected' : ''} ${!v.compliance.ok && v.id !== load.carrier_id ? 'disabled' : ''}>${esc(v.name)}${v.mc_number ? ` · MC ${esc(v.mc_number)}` : ''}${v.compliance.ok ? '' : ' (not compliant)'}</option>`).join('')}`}</select></label>
        <label>Driver<input name="driver_name" value="${val(load.driver_name)}"></label><label>Driver phone<input name="driver_phone" value="${val(load.driver_phone)}"></label><label>Truck #<input name="truck_number" value="${val(load.truck_number)}"></label><label>Trailer #<input name="trailer_number" value="${val(load.trailer_number)}"></label></div>
      <label>Tracking link<input name="tracking_url" value="${val(load.tracking_url)}" placeholder="From the carrier’s ELD or tracking app"></label>
      <div id="carrier-info" class="sub"></div>
      <p class="sub">Carriers that are not compliant (insurance, authority, W-9, do not use) can't be picked. <a href="#/vendors/new">Add a carrier</a>.</p></div>
    <div class="card"><h2>Job roles</h2><div class="row">${Object.entries(META.load_roles).map(([r, t]) => `<label>${esc(t)}<select name="role_${r}"><option value="">Nobody</option>${META.users.map((u) => `<option value="${u.id}" ${load.roles[r]?.user_id === u.id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>`).join('')}</div></div>
    <div class="head"><div class="spacer"></div><button class="btn primary">${l ? 'Save load' : 'Create load'}</button></div>
    </form>
    ${l ? `<div class="grid2">
      <div class="card"><h2>Rate confirmation</h2><p class="sub">The carrier opens a private link, reads the route, freight and agreed rate, and signs by typing their name. Changing the carrier or sending a new version replaces the old one.</p>
        ${l.rate_confirmations.length ? `<table><tbody>${l.rate_confirmations.map((r) => `<tr><td>v${r.version}</td><td>${money(r.total_cents)}</td><td><span class="badge ${r.status === 'signed' ? 'b-ok' : r.status === 'void' ? '' : 'b-warn'}">${esc(r.status)}</span>${r.signed_name ? `<div class="sub">${esc(r.signed_name)} · ${fmtDate(r.signed_at)}</div>` : ''}</td>
          <td class="r nowrap"><a class="btn sm" target="_blank" href="/print/ratecon/${r.id}">Open</a>${r.status === 'sent' ? ` <button class="btn sm" data-rc-link="${r.id}">Copy link</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">None yet.</p>'}
        <button class="btn primary" id="new-rc" ${l.carrier ? '' : 'disabled'}>${l.rate_confirmations.length ? 'Send a new version' : 'Create rate confirmation'}</button></div>
      <div class="card"><h2>Check calls</h2><form class="form" id="ccf"><div class="row"><label>Location<input name="location" placeholder="City, ST"></label><label>Move to<select name="status"><option value="">Same status</option>${statuses.filter((s) => ['at_pickup', 'in_transit', 'at_delivery', 'delivered'].includes(s)).map((s) => `<option value="${s}">${esc(META.status_text[s])}</option>`).join('')}</select></label><label>ETA<input type="datetime-local" name="eta"></label></div>
        <div class="row"><label>Note<input name="note"></label><label>Stop<select name="stop_id"><option value="">—</option>${l.stops.map((s) => `<option value="${s.id}">${s.seq}. ${esc(s.city)}, ${esc(s.state)}</option>`).join('')}</select></label>
        <label class="check" style="align-self:end"><input type="checkbox" name="arrived"> Arrived</label><label class="check" style="align-self:end"><input type="checkbox" name="departed"> Departed</label></div><div><button class="btn">Add check call</button></div></form>
        <ul class="timeline">${l.check_calls.map((c) => `<li><b>${esc(c.location || '')}</b> ${c.status ? statusBadge(c.status) : ''} ${c.eta ? `<span class="sub">ETA ${fmtDate(c.eta)}</span>` : ''}<div>${esc(c.note || '')}</div><div class="sub">${fmtDate(c.created_at)} · ${esc(c.user_name || '')}</div></li>`).join('')}</ul></div>
      <div class="card"><h2>Documents</h2><form class="toolbar" id="docf"><select name="kind">${opts({ pod: 'Proof of delivery (POD)', bol: 'Signed BOL', rate_con: 'Signed rate con', lumper: 'Lumper receipt', invoice: 'Carrier invoice', other: 'Other' }, 'pod')}</select><input type="file" name="file" required><button class="btn">Upload</button></form>
        ${l.documents.map((d) => `<div><a target="_blank" href="/api/documents/${d.id}">${esc(d.filename)}</a> <span class="badge">${esc(d.kind)}</span> <span class="sub">${fmtDate(d.created_at)}</span> <button class="link danger small" data-del-doc="${d.id}">delete</button></div>`).join('') || '<p class="muted">No files yet.</p>'}</div>
      <div class="card"><h2>History</h2><ul class="timeline">${l.history.map((h) => `<li><b>${esc(h.action.replace(/_/g, ' '))}</b> ${esc(h.detail || '')}<div class="sub">${fmtDate(h.created_at)} · ${esc(h.user_name || 'System')}</div></li>`).join('')}</ul></div>
    </div>` : ''}`;
  wireLoadEditor(l, vendors, haulers);
}

function wireLoadEditor(l, vendors, haulers) {
  const f = $('#lf');
  const stopsEl = $('#stops');
  const readStops = () => $$('.stop-ed', stopsEl).map((el) => {
    const s = { kind: $('[name=kind]', el).value, appt_type: $('[name=appt_type]', el).value };
    for (const k of [...STOP_FIELDS, 'window_start', 'window_end', 'arrived_at', 'departed_at']) s[k] = $(`[name=${k}]`, el).value;
    return s;
  });
  const drawStops = (list) => { stopsEl.innerHTML = list.map(stopHtml).join(''); lanes(); };
  stopsEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-stop]');
    if (!b) return;
    const list = readStops();
    const i = Number(b.closest('.stop-ed').dataset.i);
    if (b.dataset.stop === 'remove') list.splice(i, 1);
    if (b.dataset.stop === 'up' && i > 0) [list[i - 1], list[i]] = [list[i], list[i - 1]];
    if (b.dataset.stop === 'down' && i < list.length - 1) [list[i + 1], list[i]] = [list[i], list[i + 1]];
    drawStops(list);
  });
  stopsEl.addEventListener('change', (e) => { if (e.target.name === 'kind') drawStops(readStops()); if (['city', 'state'].includes(e.target.name)) lanes(); });
  $$('[data-add-stop]').forEach((b) => b.addEventListener('click', () => {
    const list = readStops();
    const s = { kind: b.dataset.addStop };
    if (s.kind === 'pickup') list.splice(list.filter((x) => x.kind === 'pickup').length, 0, s); else list.push(s);
    drawStops(list);
  }));
  const readCharges = (side) => $$(`#${side === 'customer' ? 'cust' : 'vend'}-charges .charge-row`).map((r) => ({
    code: $('[name=code]', r).value, description: $('[name=description]', r).value, quantity: $('[name=quantity]', r).value || 1,
    rate: $('[name=rate]', r).value, ...(side === 'vendor' ? { vendor_id: $('[name=vendor_id]', r).value || null } : {}),
  })).filter((c) => c.rate !== '');
  const cents = (v) => Math.round(Number(String(v || 0).replace(/[$,]/g, '')) * 100) || 0;
  const totals = () => {
    let rev = 0;
    let cost = 0;
    let carrier = 0;
    for (const r of $$('.charge-row')) {
      const amt = Math.round(cents($('[name=rate]', r).value) * Number($('[name=quantity]', r).value || 1));
      $('[name=amount_view]', r).value = $('[name=rate]', r).value === '' ? '' : money(amt);
      if (r.classList.contains('vendor')) { cost += amt; if (!$('[name=vendor_id]', r).value) carrier += amt; } else rev += amt;
    }
    const m = rev - cost;
    const pct = rev ? Math.round((m / rev) * 1000) / 10 : null;
    const miles = Number(f.miles.value) || 0;
    const low = pct != null && pct < Number(META.settings.min_margin_pct);
    $('#totals').innerHTML = `<span>Customer pays<br><b>${money(rev)}</b></span><span>Carrier<br><b>${money(carrier)}</b></span><span>All vendors<br><b>${money(cost)}</b></span>
      <span>Margin<br><b class="${m < 0 || low ? 'err' : 'good'}">${money(m)}${pct != null ? ` · ${pct}%` : ''}</b></span>${miles ? `<span>Per mile<br><b>${money(Math.round(rev / miles))} / ${money(Math.round(carrier / miles))}</b></span>` : ''}`;
  };
  f.addEventListener('input', (e) => { if (e.target.closest('.charge-row') || e.target.name === 'miles') totals(); });
  f.addEventListener('change', (e) => { if (e.target.name === 'vendor_id') totals(); });
  f.addEventListener('click', (e) => {
    const rm = e.target.closest('[data-charge=remove]');
    if (rm) { rm.closest('.charge-row').remove(); totals(); }
    const add = e.target.closest('[data-add-charge]');
    if (add) {
      const side = add.dataset.addCharge;
      $(`#${side === 'customer' ? 'cust' : 'vend'}-charges`).insertAdjacentHTML('beforeend', chargeHtml({ code: $$(`#${side === 'customer' ? 'cust' : 'vend'}-charges .charge-row`).length ? 'fuel' : 'linehaul' }, side, vendors));
    }
  });
  totals();
  const carrierInfo = () => {
    const v = haulers.find((x) => String(x.id) === f.carrier_id.value);
    $('#carrier-info').innerHTML = v ? `${[`<a href="#/vendors/${v.id}">${esc(v.name)}</a>`, esc(v.phone || ''), esc(v.dispatch_email || v.email || ''), `pays net ${v.payment_terms_days}`].filter(Boolean).join(' · ')}
      ${[...v.compliance.problems.map((p) => `<div class="err">${esc(p)}</div>`), ...v.compliance.warnings.map((p) => `<div class="muted">${esc(p)}</div>`)].join('')}` : '';
  };
  f.carrier_id.addEventListener('change', carrierInfo);
  carrierInfo();
  // What we paid and charged on this lane before.
  async function lanes() {
    const s = readStops();
    const o = s.find((x) => x.kind === 'pickup');
    const d = [...s].reverse().find((x) => x.kind === 'delivery');
    if (!o?.state || !d?.state) { $('#lanes').innerHTML = ''; return; }
    const p = new URLSearchParams({ origin_city: o.city, origin_state: o.state, dest_city: d.city, dest_state: d.state, equipment: f.equipment.value, exclude: l?.id || 0 });
    const r = await GET(`/lanes?${p}`).catch(() => null);
    $('#lanes').innerHTML = r?.summary ? `<div class="totals"><span><b>Lane history</b><br>${esc(o.state)} → ${esc(d.state)}, ${r.summary.count} load${r.summary.count > 1 ? 's' : ''}</span>
      <span>Avg customer rate<br><b>${money(r.summary.avg_revenue)}</b></span><span>Avg carrier/vendor cost<br><b>${money(r.summary.avg_cost)}</b></span><span>Cost range<br><b>${money(r.summary.low_cost)} – ${money(r.summary.high_cost)}</b></span>
      <span>Recent: ${r.loads.slice(0, 4).map((x) => `<a href="#/loads/${x.id}">${esc(x.load_number)}</a>${x.exact ? '★' : ''}`).join(', ')}</span></div>` : '';
  }
  lanes();
  f.equipment.addEventListener('change', lanes);

  f.addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    const fd = formData(f);
    const body = { stops: readStops(), customer_charges: readCharges('customer'), vendor_charges: readCharges('vendor'), roles: {} };
    if (f.customer_id.disabled) delete body.customer_charges;
    for (const [k, v] of Object.entries(fd)) {
      if (k.startsWith('role_')) body.roles[k.slice(5)] = v || null;
      else if (!STOP_FIELDS.includes(k) && !['kind', 'appt_type', 'window_start', 'window_end', 'arrived_at', 'departed_at', 'code', 'description', 'quantity', 'rate', 'amount_view', 'vendor_id'].includes(k)) body[k] = v;
    }
    body.hazmat = f.hazmat.checked;
    if (f.customer_id.disabled) delete body.customer_id;
    const saved = await api(l ? 'PUT' : 'POST', l ? `/loads/${l.id}` : '/loads', body);
    toast(l ? 'Load saved' : `Load ${saved.load_number} created`);
    if (l) route(); else go(`#/loads/${saved.id}`);
  }));
  if (!l) return;
  $$('[data-status]').forEach((b) => b.addEventListener('click', () => run(async () => {
    const status = b.dataset.status;
    let reason;
    if (status === 'cancelled') { reason = prompt('Why is the load cancelled?'); if (!reason) return; }
    await api('POST', `/loads/${l.id}/status`, { status, reason });
    toast(`Now ${META.status_text[status]}`);
    route();
  })));
  $('#copy').addEventListener('click', () => run(async () => { const c = await api('POST', `/loads/${l.id}/copy`); toast(`Load ${c.load_number} created: set the dates and carrier`); go(`#/loads/${c.id}`); }));
  $('#new-rc')?.addEventListener('click', () => run(async () => {
    const rc = await api('POST', `/loads/${l.id}/rate-confirmations`);
    showLink(`Rate confirmation v${rc.version} (${rc.total})`, rc.link, l.carrier?.dispatch_email || l.carrier?.email, l.load_number);
    route();
  }));
  $$('[data-rc-link]').forEach((b) => b.addEventListener('click', () => run(async () => {
    const r = await GET(`/rate-confirmations/${b.dataset.rcLink}/link`);
    showLink('Rate confirmation link', r.link, l.carrier?.dispatch_email || l.carrier?.email, l.load_number);
  })));
  $('#ccf').addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    const b = formData(e.target);
    b.arrived = !!b.arrived; b.departed = !!b.departed;
    await api('POST', `/loads/${l.id}/check-calls`, b);
    toast('Check call saved'); route();
  }));
  $('#docf').addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    const fd = new FormData(e.target);
    fd.append('load_id', l.id);
    await api('POST', '/documents', fd);
    toast('Uploaded'); route();
  }));
  $$('[data-del-doc]').forEach((b) => b.addEventListener('click', () => run(async () => { if (!confirm('Delete this file?')) return; await api('DELETE', `/documents/${b.dataset.delDoc}`); route(); })));
}

function showLink(title, link, email, loadNumber) {
  const subject = encodeURIComponent(`Rate confirmation for load ${loadNumber}`);
  const body = encodeURIComponent(`Hello,\n\nPlease review and sign the rate confirmation for load ${loadNumber}:\n${link}\n\nThank you`);
  const m = modal(`<h2>${esc(title)}</h2><p class="sub">Send this private link to the carrier. They read it and sign it online; you see the signature here.</p>
    <div class="copy"><input readonly value="${esc(link)}" id="rc-link"><button class="btn" id="rc-copy">Copy</button></div>
    <p><a class="btn primary" href="mailto:${esc(email || '')}?subject=${subject}&body=${body}">Email it to the carrier</a> <a class="btn" target="_blank" href="${esc(link)}">Open</a> <button class="btn" data-close>Close</button></p>`);
  $('#rc-copy', m).addEventListener('click', () => { navigator.clipboard?.writeText(link); $('#rc-link', m).select(); toast('Link copied'); });
}

// ---------------------------------------------------------------- customers
async function renderCustomers() {
  const q = query();
  const rows = await GET(`/customers?${new URLSearchParams(q)}`);
  view.innerHTML = `<div class="head"><h1>Customers</h1><div class="spacer"></div><a class="btn primary" href="#/customers/new">+ New customer</a></div>
    <p class="sub">Companies marked active in Kokal CRM appear here on their own${META.settings.crm_url ? ` (<a target="_blank" href="${esc(META.settings.crm_url)}">open the CRM</a>)` : ''}.</p>
    <form class="toolbar" id="cf"><input class="search" name="q" value="${val(q.q)}" placeholder="Name, domain, MC, city"><select name="status">${opts({ active: 'Active', on_hold: 'On hold', inactive: 'Inactive' }, q.status, 'Any status')}</select><button class="btn">Search</button></form>
    <div class="card">${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Customer</th><th>Location</th><th>Terms</th><th>Loads</th><th>Status</th></tr></thead><tbody>
    ${rows.map((c) => `<tr class="click" data-href="#/customers/${c.id}"><td><b>${esc(c.name)}</b>${c.source === 'crm' ? ' <span class="badge">CRM</span>' : ''}<div class="sub">${esc(c.domain || c.email || '')}</div></td><td>${esc([c.city, c.state].filter(Boolean).join(', '))}</td>
      <td>Net ${c.payment_terms_days}${c.credit_limit_cents ? `<div class="sub">Limit ${money(c.credit_limit_cents)}</div>` : ''}</td><td>${c.loads}${c.open_loads ? ` <span class="sub">(${c.open_loads} open)</span>` : ''}</td>
      <td><span class="badge ${c.status === 'active' ? 'b-ok' : c.status === 'on_hold' ? 'b-warn' : ''}">${esc(c.status.replace('_', ' '))}</span></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No customers yet.</p>'}</div>`;
  $('#cf').addEventListener('submit', (e) => { e.preventDefault(); go(`#/customers?${new URLSearchParams(Object.entries(formData(e.target)).filter(([, v]) => v))}`); });
}

async function renderCustomer(id) {
  const c = id ? await GET(`/customers/${id}`) : { status: 'active', payment_terms_days: 30, credit_limit_cents: 0, country: 'US', contacts: [], loads: [] };
  const billing = canBill();
  view.innerHTML = `<div class="head"><a href="#/customers" class="btn sm">← Customers</a><h1>${id ? esc(c.name) : 'New customer'}</h1>${c.source === 'crm' ? '<span class="badge">From Kokal CRM</span>' : ''}<div class="spacer"></div>
    ${id ? `<a class="btn primary" href="#/loads/new?customer=${c.id}">+ New load</a>` : ''}</div>
    ${id && c.credit ? `<div class="kpis"><div class="kpi"><span>Open invoices and delivered</span><b>${money(c.credit.open_ar)}</b></div><div class="kpi"><span>Loads in progress</span><b>${money(c.credit.in_progress)}</b></div>
      <div class="kpi"><span>Past due</span><b class="${c.credit.past_due ? 'err' : ''}">${money(c.credit.past_due)}</b></div><div class="kpi"><span>Credit available</span><b class="${c.credit.over ? 'err' : ''}">${c.credit.limit ? money(c.credit.available) : 'No limit'}</b></div></div>` : ''}
    <form class="card form" id="cf"><h2>Profile</h2>
      ${c.source === 'crm' ? `<p class="sub">Name, website and account manager come from Kokal CRM and update there. Billing details below are kept here.${META.settings.crm_url && c.crm_company_id ? ` <a target="_blank" href="${esc(META.settings.crm_url)}/#/company/${c.crm_company_id}">Open in CRM</a>` : ''}</p>` : ''}
      <div class="row"><label>Name<input name="name" value="${val(c.name)}" required></label><label>Website<input name="website" value="${val(c.website)}"></label><label>Domain<input name="domain" value="${val(c.domain)}"></label></div>
      <div class="row"><label>Phone<input name="phone" value="${val(c.phone)}"></label><label>Email<input name="email" value="${val(c.email)}"></label><label>Billing email (invoices)<input name="billing_email" value="${val(c.billing_email)}"></label></div>
      <div class="row"><label>Address<input name="address" value="${val(c.address)}"></label><label>City<input name="city" value="${val(c.city)}"></label><label>State<input name="state" value="${val(c.state)}" maxlength="3"></label><label>ZIP<input name="zip" value="${val(c.zip)}"></label><label>Country<input name="country" value="${val(c.country)}" maxlength="2"></label></div>
      <div class="row"><label>MC #<input name="mc_number" value="${val(c.mc_number)}"></label><label>USDOT #<input name="dot_number" value="${val(c.dot_number)}"></label>
        <label>Payment terms (days)<input name="payment_terms_days" type="number" min="0" value="${val(c.payment_terms_days)}" ${billing ? '' : 'readonly'}></label>
        <label>Credit limit $ (0: none)<input name="credit_limit" value="${dollars(c.credit_limit_cents)}" ${billing ? '' : 'readonly'}></label>
        <label>Status<select name="status" ${billing ? '' : 'disabled'}>${opts({ active: 'Active', on_hold: 'Credit hold', inactive: 'Inactive' }, c.status)}</select></label></div>
      <div class="row"><label>Account manager<input name="account_manager_name" value="${val(c.account_manager_name)}"></label><label>Account manager email<input name="account_manager_email" value="${val(c.account_manager_email)}"></label></div>
      <label>Notes<textarea name="notes">${val(c.notes)}</textarea></label>
      ${billing ? '' : '<p class="sub">Terms, credit limit and holds are set by billing or an admin.</p>'}
      <div><button class="btn primary">${id ? 'Save' : 'Create customer'}</button></div></form>
    ${id ? `<div class="grid2"><div class="card"><div class="card-head"><h2>Contacts</h2><div class="spacer"></div><button class="btn sm" id="add-ct">+ Contact</button></div>
      ${c.contacts.map((p) => `<div style="padding:6px 0;border-bottom:1px solid var(--line)"><b>${esc(p.name || p.email)}</b> <span class="badge">${esc(p.role)}</span>${p.from_crm ? ' <span class="badge">CRM</span>' : ''}<div class="sub">${esc([p.title, p.email, p.phone].filter(Boolean).join(' · '))}</div>
        <button class="link small" data-ct="${p.id}">Edit</button> <button class="link danger small" data-del-ct="${p.id}">Remove</button></div>`).join('') || '<p class="muted">None yet.</p>'}</div>
      <div class="card"><h2>Loads</h2>${c.loads.length ? `<table><tbody>${c.loads.map((l) => `<tr class="click" data-href="#/loads/${l.id}"><td><b>${esc(l.load_number)}</b></td><td>${esc(l.origin || '')} → ${esc(l.destination || '')}</td><td class="r">${money(l.revenue)}</td><td>${statusBadge(l.status)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No loads yet.</p>'}</div></div>` : ''}`;
  $('#cf').addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    const b = formData(e.target);
    if (!billing) { delete b.payment_terms_days; delete b.credit_limit; delete b.status; }
    const saved = await api(id ? 'PUT' : 'POST', id ? `/customers/${id}` : '/customers', b);
    toast('Saved'); if (id) route(); else go(`#/customers/${saved.id}`);
  }));
  if (!id) return;
  const contactForm = (p = {}) => {
    const m = modal(`<h2>${p.id ? 'Edit contact' : 'New contact'}</h2><form class="form" id="ctf"><div class="row"><label>Name<input name="name" value="${val(p.name)}"></label><label>Title<input name="title" value="${val(p.title)}"></label></div>
      <div class="row"><label>Email<input name="email" value="${val(p.email)}"></label><label>Phone<input name="phone" value="${val(p.phone)}"></label><label>Role<select name="role">${opts({ general: 'General', primary: 'Primary', shipping: 'Shipping', billing: 'Billing / AP' }, p.role)}</select></label></div>
      <div><button class="btn primary">Save</button> <button type="button" class="btn" data-close>Cancel</button></div></form>`);
    $('#ctf', m).addEventListener('submit', (e) => run(async () => { e.preventDefault(); await api(p.id ? 'PUT' : 'POST', `/customers/${id}/contacts${p.id ? `/${p.id}` : ''}`, formData(e.target)); closeModal(); route(); }));
  };
  $('#add-ct').addEventListener('click', () => contactForm());
  $$('[data-ct]').forEach((b) => b.addEventListener('click', () => contactForm(c.contacts.find((x) => String(x.id) === b.dataset.ct))));
  $$('[data-del-ct]').forEach((b) => b.addEventListener('click', () => run(async () => { if (confirm('Remove this contact?')) { await api('DELETE', `/customers/${id}/contacts/${b.dataset.delCt}`); route(); } })));
}

// ---------------------------------------------------------------- vendors
const complianceBadge = (c) => (c.ok ? `<span class="badge b-ok">Compliant</span>${c.warnings.length ? ` <span class="badge b-warn">${c.warnings.length} warning${c.warnings.length > 1 ? 's' : ''}</span>` : ''}` : `<span class="badge b-bad">${c.problems.length} problem${c.problems.length > 1 ? 's' : ''}</span>`);
async function renderVendors() {
  const q = query();
  const rows = await GET(`/vendors?${new URLSearchParams(q)}`);
  view.innerHTML = `<div class="head"><h1>Carriers and vendors</h1><div class="spacer"></div><a class="btn primary" href="#/vendors/new">+ New vendor</a></div>
    <form class="toolbar" id="vf"><input class="search" name="q" value="${val(q.q)}" placeholder="Name, MC, DOT, city"><select name="type">${opts(META.vendor_types, q.type, 'Any type')}</select>
      <select name="equipment">${opts(META.equipment, q.equipment, 'Any equipment')}</select><input name="state" value="${val(q.state)}" placeholder="State" maxlength="2" style="width:70px">
      <select name="status">${opts({ active: 'Active', pending: 'Pending', do_not_use: 'Do not use' }, q.status, 'Any status')}</select><button class="btn">Search</button></form>
    <div class="card">${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Vendor</th><th>Type</th><th>MC / DOT</th><th>Equipment</th><th>Insurance</th><th>Compliance</th><th>Loads</th></tr></thead><tbody>
    ${rows.map((v) => `<tr class="click" data-href="#/vendors/${v.id}"><td><b>${esc(v.name)}</b><div class="sub">${esc([v.city, v.state].filter(Boolean).join(', '))}${v.rating ? ` · ${'★'.repeat(v.rating)}` : ''}</div></td><td>${esc(META.vendor_types[v.type])}</td>
      <td>${v.mc_number ? `MC ${esc(v.mc_number)}` : ''}<div class="sub">${v.dot_number ? `DOT ${esc(v.dot_number)}` : ''}</div></td><td class="small">${esc((v.equipment || '').split(',').filter(Boolean).map((e) => META.equipment[e]).join(', '))}</td>
      <td>${esc(v.insurance_expires || '')}</td><td>${v.status === 'do_not_use' ? '<span class="badge b-bad">Do not use</span>' : complianceBadge(v.compliance)}</td><td>${v.loads}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No vendors match.</p>'}</div>`;
  $('#vf').addEventListener('submit', (e) => { e.preventDefault(); go(`#/vendors?${new URLSearchParams(Object.entries(formData(e.target)).filter(([, v]) => v))}`); });
}

async function renderVendor(id) {
  const v = id ? await GET(`/vendors/${id}`) : { type: 'carrier', status: 'pending', payment_terms_days: 30, country: 'US', contacts: [], loads: [], documents: [], compliance: null, duplicates: [] };
  const eq = new Set(String(v.equipment || '').split(','));
  view.innerHTML = `<div class="head"><a href="#/vendors" class="btn sm">← Vendors</a><h1>${id ? esc(v.name) : 'New vendor'}</h1>${id ? (v.status === 'do_not_use' ? '<span class="badge b-bad">Do not use</span>' : complianceBadge(v.compliance)) : ''}</div>
    ${v.compliance && (v.compliance.problems.length || v.compliance.warnings.length) ? `<div class="${v.compliance.ok ? 'warnings' : 'problems'}"><ul style="margin:0;padding-left:18px">${v.compliance.problems.map((p) => `<li class="err">${esc(p)}</li>`).join('')}${v.compliance.warnings.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></div><br>` : ''}
    ${v.duplicates.length ? `<div class="warnings">Same MC or DOT: ${v.duplicates.map((d) => `<a href="#/vendors/${d.id}">${esc(d.name)}</a>`).join(', ')}</div>` : ''}
    <form class="card form" id="vf"><h2>Profile</h2>
      <div class="row"><label>Type<select name="type">${opts(META.vendor_types, v.type)}</select></label><label>Name (dba)<input name="name" value="${val(v.name)}" required></label><label>Legal name<input name="legal_name" value="${val(v.legal_name)}"></label>
        <label>Status<select name="status">${opts({ pending: 'Pending approval', active: 'Active (approved)', do_not_use: 'Do not use' }, v.status)}</select></label></div>
      <div class="row" id="dnu" ${v.status === 'do_not_use' ? '' : 'hidden'}><label>Why not use them?<input name="do_not_use_reason" value="${val(v.do_not_use_reason)}"></label></div>
      <div class="row"><label>MC #<input name="mc_number" value="${val(v.mc_number)}"></label><label>USDOT #<input name="dot_number" value="${val(v.dot_number)}"></label><label>SCAC<input name="scac" value="${val(v.scac)}" maxlength="4"></label><label>EIN / Tax ID<input name="ein" value="${val(v.ein)}"></label></div>
      <div class="row"><label>Authority<select name="authority_status">${opts({ active: 'Active', inactive: 'Inactive', unknown: 'Not checked' }, v.authority_status, '—')}</select></label>
        <label>Safety rating<select name="safety_rating">${opts({ satisfactory: 'Satisfactory', conditional: 'Conditional', unsatisfactory: 'Unsatisfactory', not_rated: 'Not rated' }, v.safety_rating, '—')}</select></label>
        <label>Your rating<select name="rating">${opts({ 5: '★★★★★', 4: '★★★★', 3: '★★★', 2: '★★', 1: '★' }, v.rating, '—')}</select></label></div>
      ${v.mc_number || v.dot_number ? `<p class="sub">Check authority and safety on <a target="_blank" rel="noopener" href="https://safer.fmcsa.dot.gov/query.asp?searchtype=ANY&query_type=queryCarrierSnapshot&query_param=${v.dot_number ? 'USDOT' : 'MC_MX'}&query_string=${esc(v.dot_number || v.mc_number)}">FMCSA SAFER</a>.</p>` : ''}
      <div class="row"><label>Address<input name="address" value="${val(v.address)}"></label><label>City<input name="city" value="${val(v.city)}"></label><label>State<input name="state" value="${val(v.state)}" maxlength="3"></label><label>ZIP<input name="zip" value="${val(v.zip)}"></label></div>
      <div class="row"><label>Phone<input name="phone" value="${val(v.phone)}"></label><label>Email<input name="email" value="${val(v.email)}"></label><label>Dispatch email (rate cons)<input name="dispatch_email" value="${val(v.dispatch_email)}"></label><label>Billing email<input name="billing_email" value="${val(v.billing_email)}"></label></div>
      <h3>Equipment and area</h3><div style="display:flex;flex-wrap:wrap;gap:4px 14px">${Object.entries(META.equipment).map(([k, t]) => `<label class="check"><input type="checkbox" name="eq" value="${k}" ${eq.has(k) ? 'checked' : ''}> ${esc(t)}</label>`).join('')}</div>
      <label>Service area / preferred lanes<input name="service_area" value="${val(v.service_area)}" placeholder="TX, OK, LA; Dallas to Atlanta"></label>
      <h3>Insurance and paperwork</h3>
      <div class="row"><label>Insurer<input name="insurer" value="${val(v.insurer)}"></label><label>Auto liability $<input name="auto_liability" value="${v.auto_liability_cents != null ? dollars(v.auto_liability_cents) : ''}"></label><label>Cargo $<input name="cargo" value="${v.cargo_cents != null ? dollars(v.cargo_cents) : ''}"></label>
        <label>General liability $<input name="general_liability" value="${v.general_liability_cents != null ? dollars(v.general_liability_cents) : ''}"></label><label>Expires<input type="date" name="insurance_expires" value="${val(v.insurance_expires)}"></label></div>
      <div style="display:flex;gap:18px"><label class="check"><input type="checkbox" name="w9_on_file" ${v.w9_on_file ? 'checked' : ''}> W-9 on file</label><label class="check"><input type="checkbox" name="agreement_on_file" ${v.agreement_on_file ? 'checked' : ''}> Signed carrier/vendor agreement on file</label></div>
      <h3>Payment</h3>
      <div class="row"><label>Terms (days)<input name="payment_terms_days" type="number" min="0" value="${val(v.payment_terms_days)}"></label><label>Quick pay fee %<input name="quick_pay_pct" type="number" step="any" value="${val(v.quick_pay_pct)}"></label>
        <label>Factoring company<input name="factoring_company" value="${val(v.factoring_company)}"></label><label>Remit to<input name="remit_to" value="${val(v.remit_to)}"></label></div>
      <label>Notes<textarea name="notes">${val(v.notes)}</textarea></label>
      <div><button class="btn primary">${id ? 'Save' : 'Create vendor'}</button></div></form>
    ${id ? `<div class="grid2"><div class="card"><div class="card-head"><h2>Contacts</h2><div class="spacer"></div><button class="btn sm" id="add-ct">+ Contact</button></div>
      ${v.contacts.map((p) => `<div style="padding:6px 0;border-bottom:1px solid var(--line)"><b>${esc(p.name || p.email || p.phone)}</b> <span class="badge">${esc(p.role.replace('_', ' '))}</span><div class="sub">${esc([p.title, p.email, p.phone].filter(Boolean).join(' · '))}</div>
        <button class="link small" data-ct="${p.id}">Edit</button> <button class="link danger small" data-del-ct="${p.id}">Remove</button></div>`).join('') || '<p class="muted">None yet.</p>'}</div>
      <div class="card"><h2>Paperwork</h2><form class="toolbar" id="docf"><select name="kind">${opts({ insurance: 'Certificate of insurance', w9: 'W-9', agreement: 'Signed agreement', other: 'Other' }, 'insurance')}</select><input type="file" name="file" required><button class="btn">Upload</button></form>
        ${v.documents.map((d) => `<div><a target="_blank" href="/api/documents/${d.id}">${esc(d.filename)}</a> <span class="badge">${esc(d.kind)}</span> <span class="sub">${fmtDate(d.created_at)}</span> <button class="link danger small" data-del-doc="${d.id}">delete</button></div>`).join('') || '<p class="muted">No files yet.</p>'}</div></div>
      <div class="card"><h2>Loads</h2>${v.loads.length ? `<table><tbody>${v.loads.map((l) => `<tr class="click" data-href="#/loads/${l.id}"><td><b>${esc(l.load_number)}</b></td><td>${esc(l.origin || '')} → ${esc(l.destination || '')}</td><td class="r">${money(l.cost)}</td><td>${statusBadge(l.status)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No loads yet.</p>'}</div>` : ''}`;
  const f = $('#vf');
  f.status.addEventListener('change', () => { $('#dnu').hidden = f.status.value !== 'do_not_use'; });
  f.addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    const b = formData(f);
    delete b.eq;
    b.equipment = $$('[name=eq]:checked', f).map((x) => x.value);
    b.w9_on_file = f.w9_on_file.checked;
    b.agreement_on_file = f.agreement_on_file.checked;
    const saved = await api(id ? 'PUT' : 'POST', id ? `/vendors/${id}` : '/vendors', b);
    toast('Saved'); if (id) route(); else go(`#/vendors/${saved.id}`);
  }));
  if (!id) return;
  const contactForm = (p = {}) => {
    const m = modal(`<h2>${p.id ? 'Edit contact' : 'New contact'}</h2><form class="form" id="ctf"><div class="row"><label>Name<input name="name" value="${val(p.name)}"></label><label>Title<input name="title" value="${val(p.title)}"></label></div>
      <div class="row"><label>Email<input name="email" value="${val(p.email)}"></label><label>Phone<input name="phone" value="${val(p.phone)}"></label><label>Role<select name="role">${opts({ dispatch: 'Dispatch', billing: 'Billing', owner: 'Owner', driver: 'Driver', after_hours: 'After hours' }, p.role)}</select></label></div>
      <div><button class="btn primary">Save</button> <button type="button" class="btn" data-close>Cancel</button></div></form>`);
    $('#ctf', m).addEventListener('submit', (e) => run(async () => { e.preventDefault(); await api(p.id ? 'PUT' : 'POST', `/vendors/${id}/contacts${p.id ? `/${p.id}` : ''}`, formData(e.target)); closeModal(); route(); }));
  };
  $('#add-ct').addEventListener('click', () => contactForm());
  $$('[data-ct]').forEach((b) => b.addEventListener('click', () => contactForm(v.contacts.find((x) => String(x.id) === b.dataset.ct))));
  $$('[data-del-ct]').forEach((b) => b.addEventListener('click', () => run(async () => { if (confirm('Remove this contact?')) { await api('DELETE', `/vendors/${id}/contacts/${b.dataset.delCt}`); route(); } })));
  $('#docf').addEventListener('submit', (e) => run(async () => { e.preventDefault(); const fd = new FormData(e.target); fd.append('vendor_id', id); await api('POST', '/documents', fd); toast('Uploaded'); route(); }));
  $$('[data-del-doc]').forEach((b) => b.addEventListener('click', () => run(async () => { if (!confirm('Delete this file?')) return; await api('DELETE', `/documents/${b.dataset.delDoc}`); route(); })));
}

// ---------------------------------------------------------------- team
async function renderTeam() {
  const users = await GET('/users');
  view.innerHTML = `<div class="head"><h1>Team</h1><div class="spacer"></div>${isAdmin() ? '<button class="btn primary" id="add-u">+ Add person</button>' : ''}</div>
    <p class="sub">Roles decide the default job role on loads they book. Billing and admins invoice, mark loads paid and set customer credit. Only admins change settings and the team.</p>
    <div class="card"><table><thead><tr><th>Name</th><th>Role</th><th>Phone</th><th>Last sign-in</th><th></th></tr></thead><tbody>
    ${users.map((u) => `<tr><td><b>${esc(u.name)}</b><div class="sub">${esc(u.email)}</div></td><td>${esc(META.user_roles[u.role])}${u.active ? '' : ' <span class="badge b-bad">off</span>'}</td><td>${esc(u.phone || '')}</td><td>${fmtDate(u.last_login_at)}</td>
      <td class="r">${isAdmin() ? `<button class="btn sm" data-u="${u.id}">Edit</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
  const form = (u = {}) => {
    const m = modal(`<h2>${u.id ? `Edit ${esc(u.name)}` : 'Add a person'}</h2><form class="form" id="uf"><div class="row"><label>Name<input name="name" value="${val(u.name)}" required></label><label>Email<input name="email" type="email" value="${val(u.email)}" ${u.id ? 'readonly' : 'required'}></label></div>
      <div class="row"><label>Role<select name="role">${opts(META.user_roles, u.role || 'dispatcher')}</select></label><label>Phone (on rate cons)<input name="phone" value="${val(u.phone)}"></label></div>
      <label>${u.id ? 'New password (leave empty to keep)' : 'First password (tell them; they can change it)'}<input name="password" type="text" minlength="8" ${u.id ? '' : 'required'} autocomplete="off"></label>
      ${u.id ? `<label class="check"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Can sign in</label>` : ''}
      <div><button class="btn primary">Save</button> <button type="button" class="btn" data-close>Cancel</button></div></form>`);
    $('#uf', m).addEventListener('submit', (e) => run(async () => {
      e.preventDefault();
      const b = formData(e.target);
      if (u.id) { b.active = e.target.active.checked; if (!b.password) delete b.password; }
      await api(u.id ? 'PUT' : 'POST', u.id ? `/users/${u.id}` : '/users', b);
      META = await GET('/meta');
      closeModal(); toast('Saved'); route();
    }));
  };
  $('#add-u')?.addEventListener('click', () => form());
  $$('[data-u]').forEach((b) => b.addEventListener('click', () => form(users.find((x) => String(x.id) === b.dataset.u))));
}

// ---------------------------------------------------------------- settings
async function renderSettings() {
  const [s, crm] = await Promise.all([GET('/settings'), isAdmin() ? GET('/crm') : null]);
  const ro = isAdmin() ? '' : 'disabled';
  view.innerHTML = `<div class="head"><h1>Settings</h1></div>
    <form class="card form" id="pwf"><h2>Your password</h2><div class="row"><label>Current<input type="password" name="current" required autocomplete="current-password"></label><label>New<input type="password" name="password" minlength="8" required autocomplete="new-password"></label></div><div><button class="btn">Change password</button></div></form>
    <form class="card form" id="sf"><h2>Your company</h2><p class="sub">Printed on rate confirmations, BOLs and invoices.${isAdmin() ? '' : ' Only admins can change these.'}</p>
      <fieldset ${ro} style="border:0;padding:0;margin:0" class="form">
      <div class="row"><label>Company name<input name="company_name" value="${val(s.company_name)}"></label><label>MC #<input name="company_mc" value="${val(s.company_mc)}"></label><label>USDOT #<input name="company_dot" value="${val(s.company_dot)}"></label><label>Colour<input type="color" name="brand_color" value="${val(s.brand_color)}"></label></div>
      <div class="row"><label>Address<input name="company_address" value="${val(s.company_address)}"></label><label>City<input name="company_city" value="${val(s.company_city)}"></label><label>State<input name="company_state" value="${val(s.company_state)}"></label><label>ZIP<input name="company_zip" value="${val(s.company_zip)}"></label></div>
      <div class="row"><label>Phone<input name="company_phone" value="${val(s.company_phone)}"></label><label>Email<input name="company_email" value="${val(s.company_email)}"></label><label>Billing email<input name="billing_email" value="${val(s.billing_email)}"></label><label>Dispatch email<input name="dispatch_email" value="${val(s.dispatch_email)}"></label></div>
      <h3>Numbers and rules</h3>
      <div class="row"><label>Load number prefix<input name="load_prefix" value="${val(s.load_prefix)}" maxlength="6"></label><label>Invoice prefix<input name="invoice_prefix" value="${val(s.invoice_prefix)}"></label>
        <label>Warn below margin %<input name="min_margin_pct" type="number" step="any" value="${val(s.min_margin_pct)}"></label><label>Check call every (hours)<input name="checkcall_hours" type="number" step="any" value="${val(s.checkcall_hours)}"></label></div>
      <div class="row"><label>Carrier minimum auto liability $<input name="ins_auto" value="${dollars(Number(s.insurance_min_auto_cents))}"></label><label>Carrier minimum cargo $<input name="ins_cargo" value="${dollars(Number(s.insurance_min_cargo_cents))}"></label></div>
      <h3>Document terms</h3>
      <label>Rate confirmation terms<textarea name="ratecon_terms" rows="7">${val(s.ratecon_terms)}</textarea></label>
      <label>Invoice terms<textarea name="invoice_terms">${val(s.invoice_terms)}</textarea></label><label>BOL terms<textarea name="bol_terms">${val(s.bol_terms)}</textarea></label>
      ${isAdmin() ? '<div><button class="btn primary">Save</button></div>' : ''}</fieldset></form>
    ${crm ? `<div class="card"><h2>Kokal CRM link</h2>
      <p class="sub">When a company becomes an active account in Kokal CRM, it appears here as a customer, with its contacts and account manager. Changes in the CRM update it; churned companies become inactive.</p>
      <ol class="small"><li>Press <b>Make a link secret</b> below and copy it.</li><li>In Kokal CRM, open <b>Settings → TMS link</b>, paste this TMS address <code>${esc(location.origin)}</code> and the secret, then press <b>Test</b> and <b>Send all active accounts</b>.</li></ol>
      <p>Status: ${crm.connected ? '<span class="badge b-ok">Secret set</span>' : '<span class="badge">Not linked</span>'}</p>
      <div class="toolbar"><input id="crm-url" value="${val(crm.url)}" placeholder="CRM address, e.g. https://crm.yourcompany.com" class="search"><button class="btn" id="crm-save">Save CRM address</button>
        <button class="btn primary" id="crm-secret">${crm.connected ? 'Make a new secret' : 'Make a link secret'}</button>${crm.connected ? '<button class="btn danger" id="crm-off">Unlink</button>' : ''}</div>
      <div id="crm-secret-out"></div>
      ${crm.events.length ? `<h3>Recent from the CRM</h3><table><tbody>${crm.events.map((e) => `<tr><td>${fmtDate(e.received_at)}</td><td>${esc(e.event)}</td><td>${e.customer_id ? `<a href="#/customers/${e.customer_id}">customer ${e.customer_id}</a>` : ''}</td><td class="${String(e.result).startsWith('error') ? 'err' : ''}">${esc(e.result)}</td></tr>`).join('')}</tbody></table>` : ''}</div>` : ''}`;
  $('#pwf').addEventListener('submit', (e) => run(async () => { e.preventDefault(); await api('POST', '/password', formData(e.target)); e.target.reset(); toast('Password changed'); }));
  $('#sf').addEventListener('submit', (e) => run(async () => {
    e.preventDefault();
    const b = formData(e.target);
    b.insurance_min_auto_cents = Math.round(Number(String(b.ins_auto).replace(/[$,]/g, '')) * 100);
    b.insurance_min_cargo_cents = Math.round(Number(String(b.ins_cargo).replace(/[$,]/g, '')) * 100);
    delete b.ins_auto; delete b.ins_cargo;
    await api('PUT', '/settings', b);
    applyBrand({ name: b.company_name, color: b.brand_color });
    META = await GET('/meta');
    toast('Settings saved');
  }));
  if (!crm) return;
  $('#crm-save').addEventListener('click', () => run(async () => { await api('PUT', '/crm', { url: $('#crm-url').value }); META = await GET('/meta'); toast('Saved'); }));
  $('#crm-secret').addEventListener('click', () => run(async () => {
    if (crm.connected && !confirm('Make a new secret? The CRM stops syncing until you paste the new one there.')) return;
    const r = await api('POST', '/crm/secret');
    $('#crm-secret-out').innerHTML = `<div class="warnings">Copy this secret into Kokal CRM now. It is shown only once.<div class="copy" style="margin-top:6px"><input readonly value="${esc(r.secret)}" id="sec"><button class="btn" id="sec-copy">Copy</button></div></div>`;
    $('#sec-copy').addEventListener('click', () => { navigator.clipboard?.writeText(r.secret); $('#sec').select(); toast('Copied'); });
  }));
  $('#crm-off')?.addEventListener('click', () => run(async () => { if (confirm('Unlink the CRM? New active accounts stop arriving.')) { await api('DELETE', '/crm'); route(); } }));
}

boot().catch((e) => { document.body.innerHTML = `<p style="padding:20px">Could not start: ${esc(e.message)}</p>`; });
