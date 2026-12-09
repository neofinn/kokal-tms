// Rate confirmations: the load as agreed with the carrier, frozen at the time it is sent, with the agreed rate.
// The carrier opens a private link, reads it and signs it by typing their name. A new version replaces the old ones.
import { all, get, run, tx, audit, getSettings } from './db.js';
import { getLoad, checkCarrier } from './loads.js';
import { randomToken } from './crypto.js';
import { clean, err } from './util.js';
import { config } from './config.js';

export function companyInfo(s = getSettings()) {
  return {
    name: s.company_name, address: s.company_address, city: s.company_city, state: s.company_state, zip: s.company_zip,
    phone: s.company_phone, email: s.company_email, billing_email: s.billing_email || s.company_email, dispatch_email: s.dispatch_email || s.company_email,
    mc: s.company_mc, dot: s.company_dot, color: s.brand_color,
  };
}

export function createRateCon(loadId, user = null) {
  const l = getLoad(loadId);
  if (!l.carrier) throw err('Assign a carrier first');
  if (['cancelled', 'quote'].includes(l.status)) throw err(`A ${l.status} load can't have a rate confirmation`);
  checkCarrier(l.carrier.id);
  const pay = l.vendor_charges.filter((c) => !c.vendor_id);
  const total = pay.reduce((a, c) => a + c.amount_cents, 0);
  if (!total) throw err('Add the carrier rate first');
  if (l.stops.length < 2) throw err('Add the pickup and delivery stops first');
  const s = getSettings();
  const dispatcher = l.roles.dispatcher || null;
  const snapshot = {
    company: companyInfo(s),
    load: {
      load_number: l.load_number, mode: l.mode, equipment: l.equipment, trailer_length: l.trailer_length, temp_min: l.temp_min, temp_max: l.temp_max,
      commodity: l.commodity, weight_lbs: l.weight_lbs, pieces: l.pieces, pallets: l.pallets, package_type: l.package_type, dimensions: l.dimensions,
      hazmat: l.hazmat, hazmat_un: l.hazmat_un, hazmat_class: l.hazmat_class, hazmat_emergency_phone: l.hazmat_emergency_phone,
      declared_value_cents: l.declared_value_cents, miles: l.miles, po_number: l.po_number, bol_number: l.bol_number, seal_number: l.seal_number,
      special_instructions: l.special_instructions, driver_name: l.driver_name, driver_phone: l.driver_phone, truck_number: l.truck_number, trailer_number: l.trailer_number,
    },
    // The carrier sees pickup and delivery numbers, not the customer's own rate or name beyond the facility.
    stops: l.stops.map(({ kind, facility, address, city, state, zip, contact_name, contact_phone, appt_type, window_start, window_end, reference, notes }) =>
      ({ kind, facility, address, city, state, zip, contact_name, contact_phone, appt_type, window_start, window_end, reference, notes })),
    carrier: {
      name: l.carrier.name, legal_name: l.carrier.legal_name, mc: l.carrier.mc_number, dot: l.carrier.dot_number, address: l.carrier.address,
      city: l.carrier.city, state: l.carrier.state, zip: l.carrier.zip, phone: l.carrier.phone, email: l.carrier.dispatch_email || l.carrier.email,
      payment_terms_days: l.carrier.payment_terms_days, quick_pay_pct: l.carrier.quick_pay_pct, remit_to: l.carrier.remit_to || l.carrier.factoring_company,
    },
    charges: pay.map(({ code, description, quantity, rate_cents, amount_cents }) => ({ code, description, quantity, rate_cents, amount_cents })),
    total_cents: total,
    dispatcher: dispatcher ? { name: dispatcher.name, email: dispatcher.email, phone: dispatcher.phone } : null,
    terms: s.ratecon_terms,
    issued_at: new Date().toISOString(),
  };
  return tx(() => {
    const version = (get('SELECT MAX(version) v FROM rate_confirmations WHERE load_id = ?', loadId).v || 0) + 1;
    run("UPDATE rate_confirmations SET status = 'void' WHERE load_id = ? AND status != 'void'", loadId);
    const token = randomToken();
    const id = Number(run('INSERT INTO rate_confirmations (load_id, vendor_id, version, token, snapshot, total_cents, created_by) VALUES (?,?,?,?,?,?,?)',
      loadId, l.carrier.id, version, token, JSON.stringify(snapshot), total, user?.id ?? null).lastInsertRowid);
    audit(user?.id, 'load', loadId, 'ratecon_created', `Rate confirmation v${version} for ${l.carrier.name}`);
    return { ...rateConById(id), link: signLink(token) };
  });
}

export const signLink = (t) => `${config.publicUrl}/rc/${t}`;

export function rateConById(id) {
  const r = get('SELECT * FROM rate_confirmations WHERE id = ?', id);
  if (!r) throw err('Rate confirmation not found', 404);
  return { ...r, snapshot: JSON.parse(r.snapshot) };
}
export function rateConByToken(t) {
  const r = get('SELECT * FROM rate_confirmations WHERE token = ?', String(t || ''));
  return r ? { ...r, snapshot: JSON.parse(r.snapshot) } : null;
}

/** The carrier signs: typed name and title, with time and IP kept as the record. */
export function signRateCon(t, { name, title, agree }, ip) {
  const r = rateConByToken(t);
  if (!r) throw err('This link is not valid', 404);
  if (r.status === 'void') throw err('This rate confirmation was replaced by a newer one. Ask the dispatcher for the new link.');
  if (r.status === 'signed') throw err('This rate confirmation is already signed');
  if (!clean(name) || clean(name).length < 3) throw err('Type your full name to sign');
  if (!agree) throw err('Tick the box to agree to the rate and terms');
  run("UPDATE rate_confirmations SET status = 'signed', signed_name = ?, signed_title = ?, signed_at = datetime('now'), signed_ip = ? WHERE id = ?",
    clean(name), clean(title), String(ip || ''), r.id);
  audit(null, 'load', r.load_id, 'ratecon_signed', `v${r.version} signed by ${clean(name)}${clean(title) ? `, ${clean(title)}` : ''}`);
  return rateConByToken(t);
}

export const rateConsForLoad = (loadId) => all('SELECT * FROM rate_confirmations WHERE load_id = ? ORDER BY version DESC', loadId);
