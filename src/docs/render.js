// Printable documents: rate confirmation, bill of lading, customer invoice. Plain HTML with print styles:
// the browser's Print → Save as PDF makes the PDF.
import { escapeHtml as e, money, EQUIPMENT, MODES, CHARGE_CODES, STATUS_TEXT } from '../util.js';

const CSS = `*{box-sizing:border-box}body{font:12.5px/1.45 -apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#111;margin:0;background:#eef0f4}
.page{background:#fff;max-width:8.5in;margin:24px auto;padding:.55in .6in;box-shadow:0 2px 14px rgba(0,0,0,.08)}
h1{font-size:20px;margin:0 0 2px;letter-spacing:.2px}h2{font-size:12px;text-transform:uppercase;letter-spacing:.6px;color:var(--c);margin:18px 0 6px;border-bottom:2px solid var(--c);padding-bottom:3px}
.top{display:flex;justify-content:space-between;gap:24px;align-items:flex-start;border-bottom:3px solid var(--c);padding-bottom:12px}
.big{font-size:15px;font-weight:700}.muted{color:#555}.r{text-align:right}.grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:5px 6px;border-bottom:1px solid #ddd;vertical-align:top}th{background:#f4f5f8;font-size:11px;text-transform:uppercase;letter-spacing:.4px}
.total td{font-weight:700;font-size:14px;border-top:2px solid #111;border-bottom:0}.box{border:1px solid #ccc;border-radius:6px;padding:8px 10px}
.stop{border:1px solid #ccc;border-left:5px solid var(--c);border-radius:6px;padding:8px 10px;margin-bottom:8px}.stop.delivery{border-left-color:#0f9d58}
.tag{display:inline-block;font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;padding:1px 6px;border-radius:4px;background:var(--c);color:#fff}
.stop.delivery .tag{background:#0f9d58}.terms{font-size:11px;color:#333;white-space:pre-line}.sig{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-top:18px}
.line{border-bottom:1px solid #111;height:30px;margin-bottom:3px;font:italic 17px Georgia,serif;padding-top:6px}.stamp{color:#0f9d58;font-weight:700}
.void{color:#b91c1c;font-weight:700;font-size:16px;border:2px solid #b91c1c;padding:6px 10px;display:inline-block;margin-bottom:10px}
.haz{background:#fff4e5;border:1px solid #f59e0b;padding:6px 10px;border-radius:6px;margin-top:8px}
.bar{max-width:8.5in;margin:16px auto 0;display:flex;gap:8px;justify-content:flex-end}.bar button{font:600 14px system-ui;padding:9px 16px;border-radius:8px;border:0;background:var(--c);color:#fff;cursor:pointer}
form.sign{margin-top:12px;display:grid;gap:8px}form.sign input[type=text]{font:15px system-ui;padding:8px;border:1px solid #bbb;border-radius:6px;width:100%}
form.sign button{font:600 15px system-ui;padding:11px;border-radius:8px;border:0;background:#0f9d58;color:#fff;cursor:pointer}
@media print{body{background:#fff}.page{box-shadow:none;margin:0;max-width:none;padding:0}.bar,.noprint{display:none!important}@page{size:letter;margin:.45in}}`;

const fmtWhen = (s) => {
  if (!s) return '';
  const [d, t] = String(s).split('T');
  const dt = new Date(`${d}T00:00:00Z`);
  const day = isNaN(dt) ? d : dt.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  if (!t) return day;
  const [h, m] = t.split(':').map(Number);
  return `${day} ${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
function windowText(s) {
  if (!s.window_start) return s.appt_type === 'fcfs' ? 'FCFS: call for hours' : 'Call for appointment';
  const end = s.window_end && s.window_end !== s.window_start
    ? ` – ${s.window_end.slice(0, 10) === s.window_start.slice(0, 10) ? fmtWhen(s.window_end).replace(/^.* (\d+:\d+ [AP]M)$/, '$1') : fmtWhen(s.window_end)}` : '';
  return `${s.appt_type === 'fcfs' ? 'FCFS' : 'Appt'} ${fmtWhen(s.window_start)}${end}`;
}
const addr = (o) => [o.address, [o.city, [o.state, o.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).map(e).join('<br>');
const num = (n) => (n == null ? '' : Number(n).toLocaleString('en-US'));

function shell(title, color, body, { printButton = true } = {}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(title)}</title>
<style>:root{--c:${/^#[0-9a-f]{6}$/i.test(color || '') ? color : '#1240e0'}}${CSS}</style></head><body>
${printButton ? '<div class="bar noprint"><button onclick="window.print()">Print or save as PDF</button></div>' : ''}<div class="page">${body}</div></body></html>`;
}

function companyBlock(c) {
  return `<div><div class="big">${e(c.name || 'Your company')}</div><div class="muted">${addr(c)}</div>
    <div class="muted">${[c.phone && `Tel ${e(c.phone)}`, c.mc && `MC ${e(c.mc)}`, c.dot && `USDOT ${e(c.dot)}`].filter(Boolean).join(' · ')}</div></div>`;
}

function stopsBlock(stops) {
  let p = 0;
  let d = 0;
  return stops.map((s) => `<div class="stop ${s.kind}"><span class="tag">${s.kind === 'pickup' ? `Pickup ${++p}` : `Delivery ${++d}`}</span>
    <b style="margin-left:6px">${e(s.facility || '')}</b><div class="grid" style="margin-top:4px"><div>${addr(s)}${s.contact_name || s.contact_phone ? `<div class="muted">${e([s.contact_name, s.contact_phone].filter(Boolean).join(' · '))}</div>` : ''}</div>
    <div><b>${e(windowText(s))}</b>${s.reference ? `<div>${s.kind === 'pickup' ? 'Pickup' : 'Delivery'} #: <b>${e(s.reference)}</b></div>` : ''}${s.notes ? `<div class="muted">${e(s.notes)}</div>` : ''}</div></div></div>`).join('');
}

function freightBlock(l) {
  const temp = l.temp_min != null || l.temp_max != null ? `${l.temp_min ?? ''}${l.temp_max != null && l.temp_max !== l.temp_min ? ` to ${l.temp_max}` : ''} °F` : '';
  return `<table><tr><th>Equipment</th><th>Commodity</th><th>Weight</th><th>Pieces / pallets</th><th>Miles</th></tr>
    <tr><td>${e(EQUIPMENT[l.equipment] || l.equipment)}${l.trailer_length ? ` ${e(l.trailer_length)}'` : ''} · ${e(MODES[l.mode] || l.mode)}${temp ? `<br><b>Temp: ${e(temp)}</b>` : ''}</td>
    <td>${e(l.commodity || '')}${l.dimensions ? `<br><span class="muted">${e(l.dimensions)}</span>` : ''}</td><td>${l.weight_lbs ? `${num(l.weight_lbs)} lbs` : ''}</td>
    <td>${[l.pieces && `${num(l.pieces)} ${e(l.package_type || 'pcs')}`, l.pallets && `${num(l.pallets)} pallets`].filter(Boolean).join('<br>')}</td><td>${num(l.miles)}</td></tr></table>
    ${l.hazmat ? `<div class="haz"><b>HAZMAT</b> UN ${e(l.hazmat_un)} · Class ${e(l.hazmat_class)}${l.hazmat_emergency_phone ? ` · Emergency ${e(l.hazmat_emergency_phone)}` : ''}. Placards and hazmat endorsement required.</div>` : ''}`;
}

function chargesTable(charges, total) {
  return `<table><tr><th>Charge</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Amount</th></tr>
    ${charges.map((c) => `<tr><td>${e(CHARGE_CODES[c.code] || c.code)}${c.description ? ` <span class="muted">${e(c.description)}</span>` : ''}</td><td class="r">${num(c.quantity)}</td><td class="r">${money(c.rate_cents)}</td><td class="r">${money(c.amount_cents)}</td></tr>`).join('')}
    <tr class="total"><td colspan="3">Total (USD)</td><td class="r">${money(total)}</td></tr></table>`;
}

/** The rate confirmation. With signForm the carrier can sign it on the page. */
export function rateConHtml(rc, { signForm = false, error = '' } = {}) {
  const s = rc.snapshot;
  const l = s.load;
  const c = s.carrier;
  const refs = [l.po_number && `PO ${e(l.po_number)}`, l.bol_number && `BOL ${e(l.bol_number)}`, l.seal_number && `Seal ${e(l.seal_number)}`].filter(Boolean).join(' · ');
  const signed = rc.status === 'signed';
  const body = `${rc.status === 'void' ? '<div class="void">REPLACED: this version is no longer valid</div>' : ''}
  <div class="top">${companyBlock(s.company)}<div class="r"><h1>Carrier Rate Confirmation</h1><div class="big">Load ${e(l.load_number)}</div>
    <div class="muted">Version ${rc.version} · issued ${e(fmtWhen(String(s.issued_at).slice(0, 16)))} UTC</div>${refs ? `<div>${refs}</div>` : ''}</div></div>
  <div class="grid"><div><h2>Carrier</h2><div class="big">${e(c.legal_name || c.name)}</div>${c.legal_name && c.legal_name !== c.name ? `<div>dba ${e(c.name)}</div>` : ''}
    <div class="muted">${addr(c)}</div><div>${[c.mc && `MC ${e(c.mc)}`, c.dot && `USDOT ${e(c.dot)}`].filter(Boolean).join(' · ')}</div><div class="muted">${e([c.phone, c.email].filter(Boolean).join(' · '))}</div></div>
  <div><h2>Driver and equipment</h2><div>Driver: <b>${e(l.driver_name || 'to be given')}</b>${l.driver_phone ? ` · ${e(l.driver_phone)}` : ''}</div>
    <div>Truck ${e(l.truck_number || '—')} · Trailer ${e(l.trailer_number || '—')}</div>
    ${s.dispatcher ? `<h2>Your dispatcher</h2><div><b>${e(s.dispatcher.name)}</b></div><div class="muted">${e([s.dispatcher.phone, s.dispatcher.email].filter(Boolean).join(' · '))}</div>` : ''}</div></div>
  <h2>Route</h2>${stopsBlock(s.stops)}
  <h2>Freight</h2>${freightBlock(l)}
  ${l.special_instructions ? `<h2>Special instructions</h2><div class="box">${e(l.special_instructions).replace(/\n/g, '<br>')}</div>` : ''}
  <h2>Agreed rate</h2>${chargesTable(s.charges, s.total_cents)}
  <p class="muted">Payment: ${c.payment_terms_days ?? 30} days from receipt of signed rate confirmation, BOL and POD${c.quick_pay_pct ? `. Quick pay available at ${e(c.quick_pay_pct)}%` : ''}.
    ${c.remit_to ? `Remit to: ${e(c.remit_to)}.` : ''} Invoices to ${e(s.company.billing_email || s.company.email || '')}.</p>
  <h2>Terms</h2><div class="terms">${e(s.terms)}</div>
  <div class="sig"><div><div class="line">${signed ? e(rc.signed_name) : ''}</div>Carrier signature${signed ? `<div class="stamp">Signed electronically ${e(rc.signed_at)} UTC${rc.signed_title ? ` · ${e(rc.signed_title)}` : ''}</div>` : ''}</div>
    <div><div class="line">${e(s.dispatcher?.name || '')}</div>For ${e(s.company.name || 'the broker')}</div></div>
  ${signForm && rc.status === 'sent' ? `<form class="sign noprint" method="post"><h2>Sign this rate confirmation</h2>${error ? `<div class="void" style="font-size:13px">${e(error)}</div>` : ''}
    <input type="text" name="name" placeholder="Your full name" required minlength="3" autocomplete="name"><input type="text" name="title" placeholder="Your title (e.g. Dispatcher, Owner)">
    <label><input type="checkbox" name="agree" value="1" required> I agree to haul load ${e(l.load_number)} for ${money(s.total_cents)} on the terms above, on behalf of ${e(c.legal_name || c.name)}.</label>
    <button>Sign</button></form>` : ''}`;
  return shell(`Rate confirmation ${l.load_number} v${rc.version}`, s.company.color, body);
}

/** Straight bill of lading, filled from the load. */
export function bolHtml(load, company, terms) {
  const l = load;
  const pickups = l.stops.filter((s) => s.kind === 'pickup');
  const deliveries = l.stops.filter((s) => s.kind === 'delivery');
  const first = pickups[0] || {};
  const last = deliveries[deliveries.length - 1] || {};
  const party = (s) => `<div class="big">${e(s.facility || '')}</div><div>${addr(s)}</div><div class="muted">${e([s.contact_name, s.contact_phone].filter(Boolean).join(' · '))}</div>`;
  const body = `<div class="top">${companyBlock(company)}<div class="r"><h1>Straight Bill of Lading</h1><div class="muted">Not negotiable</div>
    <div class="big">BOL # ${e(l.bol_number || l.load_number)}</div><div>Load ${e(l.load_number)}${l.po_number ? ` · PO ${e(l.po_number)}` : ''}${l.customer_ref ? ` · Ref ${e(l.customer_ref)}` : ''}</div>
    <div>Ship date: ${e(fmtWhen((first.window_start || '').slice(0, 10)))}</div></div></div>
  <div class="grid"><div><h2>Ship from</h2>${party(first)}${first.reference ? `<div>Pickup #: <b>${e(first.reference)}</b></div>` : ''}</div>
    <div><h2>Ship to</h2>${party(last)}${last.reference ? `<div>Delivery #: <b>${e(last.reference)}</b></div>` : ''}</div></div>
  ${l.stops.length > 2 ? `<h2>All stops</h2>${stopsBlock(l.stops)}` : ''}
  <div class="grid"><div><h2>Third party freight charges bill to</h2>${companyBlock(company)}</div>
    <div><h2>Carrier</h2><div class="big">${e(l.carrier?.legal_name || l.carrier?.name || '')}</div><div>${[l.carrier?.mc_number && `MC ${e(l.carrier.mc_number)}`, l.carrier?.dot_number && `USDOT ${e(l.carrier.dot_number)}`, l.carrier?.scac && `SCAC ${e(l.carrier.scac)}`].filter(Boolean).join(' · ')}</div>
    <div>Trailer ${e(l.trailer_number || '______')} · Seal ${e(l.seal_number || '______')}</div><div>PRO # ${e(l.pro_number || '')}</div></div></div>
  <h2>Freight</h2><table><tr><th>Handling units</th><th>Packages</th><th>HM</th><th>Description of articles</th><th class="r">Weight (lbs)</th></tr>
    <tr><td>${num(l.pallets) || ''} ${l.pallets ? 'pallets' : ''}</td><td>${num(l.pieces) || ''} ${e(l.package_type || '')}</td><td>${l.hazmat ? 'X' : ''}</td>
    <td>${e(l.commodity || '')}${l.hazmat ? `<br><b>UN ${e(l.hazmat_un)}, Class ${e(l.hazmat_class)}</b>` : ''}${l.dimensions ? `<br><span class="muted">${e(l.dimensions)}</span>` : ''}</td><td class="r">${num(l.weight_lbs)}</td></tr></table>
  ${l.hazmat ? `<div class="haz">Emergency response phone: <b>${e(l.hazmat_emergency_phone || '')}</b></div>` : ''}
  ${l.temp_min != null || l.temp_max != null ? `<p><b>Temperature: ${e(l.temp_min ?? '')}${l.temp_max != null && l.temp_max !== l.temp_min ? ` to ${e(l.temp_max)}` : ''} °F, continuous.</b></p>` : ''}
  ${l.declared_value_cents ? `<p>Declared value: ${money(l.declared_value_cents)}</p>` : ''}
  ${l.special_instructions ? `<h2>Special instructions</h2><div class="box">${e(l.special_instructions).replace(/\n/g, '<br>')}</div>` : ''}
  <div class="terms" style="margin-top:12px">${e(terms)}</div>
  <div class="sig"><div><div class="line"></div>Shipper signature and date</div><div><div class="line"></div>Carrier (driver) signature and pickup date</div></div>
  <div class="sig"><div><div class="line"></div>Receiver signature and date: received in good order except as noted</div><div><div class="line"></div>Pieces received · exceptions (OS&amp;D)</div></div>`;
  return shell(`BOL ${l.bol_number || l.load_number}`, company.color, body);
}

/** Customer invoice for a delivered load. */
export function invoiceHtml(load, company, terms) {
  const l = load;
  const c = l.customer || {};
  const total = l.customer_charges.reduce((a, x) => a + x.amount_cents, 0);
  const inv = l.invoice_number || 'DRAFT';
  const date = (l.invoiced_at || new Date().toISOString()).slice(0, 10);
  const due = new Date(Date.parse(`${date}T00:00:00Z`) + (c.payment_terms_days ?? 30) * 864e5).toISOString().slice(0, 10);
  const first = l.stops[0] || {};
  const last = l.stops[l.stops.length - 1] || {};
  const body = `<div class="top">${companyBlock(company)}<div class="r"><h1>Invoice</h1><div class="big">${e(inv)}</div>
    <div>Date: ${e(fmtWhen(date))}</div><div>Due: <b>${e(fmtWhen(due))}</b> (net ${c.payment_terms_days ?? 30})</div>${l.status === 'paid' ? '<div class="stamp">PAID</div>' : ''}</div></div>
  <div class="grid"><div><h2>Bill to</h2><div class="big">${e(c.name || '')}</div><div>${addr(c)}</div><div class="muted">${e(c.billing_email || c.email || '')}</div></div>
    <div><h2>Shipment</h2><div>Load <b>${e(l.load_number)}</b></div>${l.customer_ref ? `<div>Your ref: <b>${e(l.customer_ref)}</b></div>` : ''}${l.po_number ? `<div>PO: <b>${e(l.po_number)}</b></div>` : ''}
    ${l.bol_number ? `<div>BOL: ${e(l.bol_number)}</div>` : ''}<div>${e(first.city || '')}, ${e(first.state || '')} → ${e(last.city || '')}, ${e(last.state || '')}</div>
    <div class="muted">Picked up ${e(fmtWhen((first.departed_at || first.window_start || '').slice(0, 10)))} · delivered ${e(fmtWhen((last.arrived_at || l.delivered_at || last.window_start || '').slice(0, 10)))}</div></div></div>
  <h2>Charges</h2>${chargesTable(l.customer_charges, total)}
  <p class="terms">${e(terms)}</p><p class="muted">Questions: ${e(company.billing_email || company.email || '')}${company.phone ? ` · ${e(company.phone)}` : ''}</p>`;
  return shell(`Invoice ${inv}`, company.color, body);
}

export function messagePage(title, text, color) {
  return shell(title, color, `<h1>${e(title)}</h1><p>${e(text)}</p>`, { printButton: false });
}

export { STATUS_TEXT };
