// The link with Kokal CRM. When a company becomes an active account in the CRM, the CRM sends it here and
// a customer profile is created (or updated). Each request is signed with a secret both sides share:
//   X-Kokal-Timestamp: <unix seconds>
//   X-Kokal-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<raw body>">
// Requests more than 5 minutes old are refused, so a captured request can't be replayed later.
import { getSettings, setSettings, run, all } from './db.js';
import { encrypt, decrypt, randomToken, linkSignature, safeEqual } from './crypto.js';
import { upsertFromCrm } from './customers.js';
import { err } from './util.js';

const MAX_SKEW = 300;
export const EVENTS = ['company.active', 'company.updated', 'company.inactive', 'ping'];

export function crmLink() {
  const s = getSettings();
  return { url: s.crm_url, connected: !!s.crm_secret, events: all('SELECT * FROM crm_events ORDER BY id DESC LIMIT 20') };
}

/** Make a new shared secret. Returned once, to paste into the CRM; the old one stops working. */
export function newLinkSecret() {
  const secret = `ktms_${randomToken(30)}`;
  setSettings({ crm_secret: encrypt(secret) });
  return secret;
}
export function setCrmUrl(url) {
  const u = String(url || '').trim().replace(/\/+$/, '');
  if (u && !/^https?:\/\/[^\s/]+/.test(u)) throw err('Give the CRM address, like https://crm.yourcompany.com');
  setSettings({ crm_url: u });
}
export function disconnect() { setSettings({ crm_secret: '' }); }

/** Check a request from the CRM. rawBody is the exact bytes received. */
export function verifyCrmRequest(headers, rawBody, now = Date.now()) {
  const secret = decrypt(getSettings().crm_secret);
  if (!secret) throw err('The CRM link is not set up. In the TMS, open Settings → Kokal CRM link.', 401);
  const ts = Number(headers['x-kokal-timestamp']);
  const sig = String(headers['x-kokal-signature'] || '').replace(/^sha256=/, '');
  if (!ts || !sig) throw err('Missing signature', 401);
  if (Math.abs(now / 1000 - ts) > MAX_SKEW) throw err('Request too old: check the clocks on both servers', 401);
  if (!safeEqual(sig, linkSignature(secret, ts, rawBody))) throw err('Bad signature: the secret in the CRM does not match this TMS', 401);
  return true;
}

export function handleCrmEvent(body) {
  const event = body?.event;
  if (!EVENTS.includes(event)) throw err(`Unknown event ${event}`);
  if (event === 'ping') {
    run('INSERT INTO crm_events (event, result) VALUES (?, ?)', 'ping', 'ok');
    return { ok: true, pong: true };
  }
  try {
    const r = upsertFromCrm(event, body.company, body.contacts);
    run('INSERT INTO crm_events (event, crm_company_id, customer_id, result) VALUES (?,?,?,?)', event, body.company?.id ?? null, r.customer?.id ?? null, r.action);
    return { ok: true, action: r.action, customer_id: r.customer?.id ?? null };
  } catch (e) {
    run('INSERT INTO crm_events (event, crm_company_id, result) VALUES (?,?,?)', event, body.company?.id ?? null, `error: ${e.message}`);
    throw e;
  }
}
