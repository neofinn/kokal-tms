// Sign-in for one company's TMS. The first admin is made in the browser with the setup code; admins add the team.
import { get, all, run, getSettings, setSettings, audit } from './db.js';
import { hashPassword, checkPassword, sign, unsign } from './crypto.js';
import { config } from './config.js';
import { USER_ROLES, clean, err, isEmail, docketNumber } from './util.js';

const COOKIE = 'kokal_tms_session';
const DAYS = 30;
export const needsInstall = () => getSettings().installed !== '1';
export const publicUser = (u) => u && ({ id: u.id, email: u.email, name: u.name, phone: u.phone, role: u.role, active: u.active, last_login_at: u.last_login_at });

function strong(pw) { if (String(pw || '').length < 8) throw err('Use a password of at least 8 characters'); }

export function setSession(req, res, u) {
  const exp = Date.now() + DAYS * 864e5;
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(sign(`u:${u.id}:${u.session_version}:${exp}`))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DAYS * 86400}${req.secure ? '; Secure' : ''}`);
}
export const clearSession = (res) => res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; Max-Age=0`);

export function readSession(req) {
  const c = (req.headers.cookie || '').split(/;\s*/).find((x) => x.startsWith(`${COOKIE}=`));
  const v = c ? unsign(decodeURIComponent(c.slice(COOKIE.length + 1))) : null;
  if (!v) return null;
  const [kind, id, version, exp] = v.split(':');
  if (kind !== 'u' || !(Number(exp) > Date.now())) return null;
  const u = get('SELECT * FROM users WHERE id = ?', Number(id));
  return u && u.active && String(u.session_version) === version ? u : null;
}

const LOCAL_USER = { id: null, name: 'Local', email: 'local@localhost', role: 'admin', active: 1 };
export function requireUser(req, res, next) {
  if (config.noAuth) { req.user = get("SELECT * FROM users WHERE role = 'admin' AND active = 1 ORDER BY id LIMIT 1") || LOCAL_USER; return next(); }
  const u = readSession(req);
  if (!u) return res.status(401).json({ error: 'Sign in to continue' });
  req.user = u;
  return next();
}
export const requireRole = (...roles) => (req, res, next) => (roles.includes(req.user?.role) || req.user?.role === 'admin' ? next()
  : res.status(403).json({ error: `Only ${roles.map((r) => USER_ROLES[r] || r).join(' or ')} or an admin can do this` }));

/** First run: company details and the first admin, with the setup code from the server. */
export function install(b) {
  if (!needsInstall()) throw err('This TMS is already set up. Sign in instead.', 409);
  if (String(b.setup_code || '').trim().toUpperCase() !== config.setupCode.toUpperCase()) throw err('That setup code is not right. Find it on the server: grep SETUP_CODE deploy/.env');
  if (!clean(b.company)) throw err('Give your company name');
  if (!clean(b.name)) throw err('Give your name');
  if (!isEmail(b.email)) throw err('Give a valid email');
  strong(b.password);
  const id = Number(run("INSERT INTO users (email, name, pass_hash, role) VALUES (?, ?, ?, 'admin')", b.email.trim(), b.name.trim(), hashPassword(b.password)).lastInsertRowid);
  setSettings({ installed: '1', company_name: b.company.trim(), company_mc: docketNumber(b.mc) || '', company_dot: docketNumber(b.dot) || '', company_email: b.email.trim() });
  audit(id, 'user', id, 'installed');
  return get('SELECT * FROM users WHERE id = ?', id);
}

const attempts = new Map();
export function login(email, password, ip = '') {
  const key = `${ip}|${String(email).toLowerCase()}`;
  const a = attempts.get(key) || { n: 0, t: Date.now() };
  if (Date.now() - a.t > 15 * 60e3) { a.n = 0; a.t = Date.now(); }
  if (a.n >= 10) throw err('Too many tries. Wait 15 minutes and try again.', 429);
  const u = get('SELECT * FROM users WHERE email = ?', String(email || '').trim());
  if (!u || !checkPassword(password, u.pass_hash)) { a.n += 1; attempts.set(key, a); throw err('Wrong email or password', 401); }
  if (!u.active) throw err('Your account is turned off. Ask an admin.', 403);
  attempts.delete(key);
  run("UPDATE users SET last_login_at = datetime('now') WHERE id = ?", u.id);
  return u;
}

export function changePassword(u, current, next) {
  if (!checkPassword(current, u.pass_hash)) throw err('Your current password is not right');
  strong(next);
  run('UPDATE users SET pass_hash = ?, session_version = session_version + 1 WHERE id = ?', hashPassword(next), u.id);
  return get('SELECT * FROM users WHERE id = ?', u.id);
}

export const listUsers = () => all('SELECT * FROM users ORDER BY active DESC, name').map(publicUser);

/** Admins add people with a first password they pass on; people change it under Settings. */
export function saveUser(adminId, id, b) {
  const role = b.role ?? undefined;
  if (role !== undefined && !USER_ROLES[role]) throw err('Pick a role');
  if (!id) {
    if (!clean(b.name)) throw err('Give their name');
    if (!isEmail(b.email)) throw err('Give a valid email');
    if (get('SELECT 1 FROM users WHERE email = ?', b.email.trim())) throw err('Someone with that email is already on the team');
    strong(b.password);
    id = Number(run('INSERT INTO users (email, name, phone, pass_hash, role) VALUES (?,?,?,?,?)', b.email.trim(), b.name.trim(), clean(b.phone), hashPassword(b.password), role || 'dispatcher').lastInsertRowid);
    audit(adminId, 'user', id, 'created', role);
    return publicUser(get('SELECT * FROM users WHERE id = ?', id));
  }
  const u = get('SELECT * FROM users WHERE id = ?', id);
  if (!u) throw err('Not found', 404);
  const lastAdmin = u.role === 'admin' && get("SELECT COUNT(*) n FROM users WHERE role = 'admin' AND active = 1").n <= 1;
  if (lastAdmin && ((role && role !== 'admin') || b.active === 0 || b.active === false)) throw err('Keep at least one active admin');
  if (b.password) { strong(b.password); run('UPDATE users SET pass_hash = ?, session_version = session_version + 1 WHERE id = ?', hashPassword(b.password), id); }
  run(`UPDATE users SET name = COALESCE(?, name), phone = ?, role = COALESCE(?, role), active = COALESCE(?, active),
    session_version = session_version + CASE WHEN ? = 0 THEN 1 ELSE 0 END WHERE id = ?`,
  clean(b.name), 'phone' in b ? clean(b.phone) : u.phone, role || null, b.active === undefined ? null : (b.active ? 1 : 0), b.active === undefined ? 1 : (b.active ? 1 : 0), id);
  audit(adminId, 'user', id, 'updated');
  return publicUser(get('SELECT * FROM users WHERE id = ?', id));
}
