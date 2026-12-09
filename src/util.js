// Shared lists and small helpers.

export const VENDOR_TYPES = {
  carrier: 'Carrier', broker: 'Broker (co-broker)', warehouse: 'Warehouse', drayage: 'Drayage',
  customs_broker: 'Customs broker', freight_forwarder: 'Freight forwarder', lumper: 'Lumper service',
  factoring: 'Factoring company', other: 'Other',
};
// Vendor types that can haul a load and get a rate confirmation.
export const HAULING_TYPES = ['carrier', 'broker', 'drayage'];

export const EQUIPMENT = {
  dry_van: 'Dry van', reefer: 'Reefer', flatbed: 'Flatbed', step_deck: 'Step deck', double_drop: 'Double drop / lowboy',
  rgn: 'RGN', conestoga: 'Conestoga', power_only: 'Power only', box_truck: 'Box truck', sprinter: 'Sprinter / cargo van',
  hotshot: 'Hotshot', container: 'Container (20/40/45)', tanker: 'Tanker', auto_carrier: 'Car hauler',
};
export const MODES = { ftl: 'Full truckload', ltl: 'LTL', partial: 'Partial', intermodal: 'Intermodal', drayage: 'Drayage', expedited: 'Expedited' };

// Load life cycle, in order. Cancelled is outside the order.
export const STATUSES = ['quote', 'booked', 'dispatched', 'at_pickup', 'in_transit', 'at_delivery', 'delivered', 'invoiced', 'paid'];
export const STATUS_TEXT = {
  quote: 'Quote', booked: 'Booked', dispatched: 'Dispatched', at_pickup: 'At pickup', in_transit: 'In transit',
  at_delivery: 'At delivery', delivered: 'Delivered', invoiced: 'Invoiced', paid: 'Paid', cancelled: 'Cancelled',
};
export const MOVING = ['dispatched', 'at_pickup', 'in_transit', 'at_delivery'];

export const CHARGE_CODES = {
  linehaul: 'Line haul', fuel: 'Fuel surcharge', detention: 'Detention', layover: 'Layover', lumper: 'Lumper',
  stop_off: 'Stop-off', tonu: 'Truck order not used (TONU)', driver_assist: 'Driver assist', tarp: 'Tarp',
  liftgate: 'Liftgate', inside_delivery: 'Inside delivery', residential: 'Residential', hazmat: 'Hazmat', team: 'Team driver',
  storage: 'Storage', chassis: 'Chassis', pre_pull: 'Pre-pull', port_fee: 'Port / terminal fee', customs: 'Customs clearance',
  handling: 'Handling', other: 'Other',
};

export const USER_ROLES = { admin: 'Admin', sales: 'Sales', dispatcher: 'Dispatcher (carrier sales)', tracking: 'Tracking / operations', billing: 'Billing / accounting' };
// The job roles on a load, and which user role fits each by default.
export const LOAD_ROLES = { sales: 'Sales rep', dispatcher: 'Dispatcher', tracking: 'Tracking', billing: 'Billing' };

export const err = (message, status = 400) => Object.assign(new Error(message), { status });

/** "$1,234.50", "1234.5", 1234.5 → cents. Empty → null. */
export function toCents(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Math.round(v * 100);
  const s = String(v).replace(/[$,\s]/g, '');
  if (!/^-?\d*(\.\d+)?$/.test(s) || s === '' || s === '-') throw err(`"${v}" is not an amount`);
  return Math.round(Number(s) * 100);
}
export const money = (cents) => (cents == null ? '' : `${cents < 0 ? '-' : ''}$${(Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

export const clean = (v) => { const s = String(v ?? '').trim(); return s === '' ? null : s; };
export const int = (v, d = null) => (v === undefined || v === null || v === '' || isNaN(Number(v)) ? d : Math.trunc(Number(v)));
export const num = (v, d = null) => (v === undefined || v === null || v === '' || isNaN(Number(v)) ? d : Number(v));
export const bool = (v) => (v === true || v === 1 || v === '1' || v === 'on' || v === 'true' ? 1 : 0);
/** MC / DOT numbers: digits only ("MC-123456" → "123456"). */
export const docketNumber = (v) => { const d = String(v ?? '').replace(/\D/g, ''); return d || null; };
export const isEmail = (s) => /^[a-z0-9._%+'-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(String(s || '').trim());
export const today = () => new Date().toISOString().slice(0, 10);

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
