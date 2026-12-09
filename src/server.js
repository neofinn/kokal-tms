import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { getSettings } from './db.js';
import { api } from './routes/api.js';
import { requireUser, readSession, install, login, setSession, clearSession, needsInstall, publicUser } from './auth.js';
import { verifyCrmRequest, handleCrmEvent } from './crm.js';
import { rateConByToken, rateConById, signRateCon, companyInfo } from './ratecon.js';
import { getLoad } from './loads.js';
import { rateConHtml, bolHtml, invoiceHtml, messagePage } from './docs/render.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pub = path.join(__dirname, '..', 'public');

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  app.use((req, res, next) => { res.setHeader('X-Frame-Options', 'SAMEORIGIN'); res.setHeader('Referrer-Policy', 'same-origin'); next(); });

  // Kokal CRM → TMS. Signed with the shared secret over the exact bytes sent, so read the raw body here.
  app.post('/api/integrations/crm', express.raw({ type: '*/*', limit: '1mb' }), (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    try {
      verifyCrmRequest(req.headers, raw);
      res.json(handleCrmEvent(JSON.parse(raw || '{}')));
    } catch (e) {
      res.status(e.status || 400).json({ error: e instanceof SyntaxError ? 'Body is not JSON' : e.message });
    }
  });

  // Carriers open and sign their rate confirmation from a private link: no account needed.
  app.use('/rc', express.urlencoded({ extended: false, limit: '20kb' }));
  app.get('/rc/:token', (req, res) => {
    const rc = rateConByToken(req.params.token);
    if (!rc) return res.status(404).send(messagePage('Link not found', 'This rate confirmation link is not valid. Ask your dispatcher for a new one.'));
    res.send(rateConHtml(rc, { signForm: true }));
  });
  app.post('/rc/:token', (req, res) => {
    try {
      signRateCon(req.params.token, { name: req.body?.name, title: req.body?.title, agree: req.body?.agree === '1' }, req.ip);
      res.redirect(303, `/rc/${encodeURIComponent(req.params.token)}`);
    } catch (e) {
      const rc = rateConByToken(req.params.token);
      if (!rc) return res.status(404).send(messagePage('Link not found', e.message));
      res.status(400).send(rateConHtml(rc, { signForm: true, error: e.message }));
    }
  });

  app.use('/api', express.json({ limit: '2mb' }));
  app.get('/api/brand', (req, res) => { const s = getSettings(); res.json({ name: s.company_name || 'Kokal TMS', color: s.brand_color }); });
  app.get('/api/me', (req, res) => {
    if (config.noAuth) return res.json({ authenticated: true, auth_required: false, user: { name: 'Local', role: 'admin' } });
    const u = readSession(req);
    res.json({ authenticated: !!u, auth_required: true, install_required: needsInstall(), user: publicUser(u), public_url: config.publicUrl });
  });
  app.post('/api/install', (req, res) => { const u = install(req.body || {}); setSession(req, res, u); res.json({ ok: true }); });
  app.post('/api/auth/login', (req, res) => { const u = login(req.body?.email, req.body?.password, req.ip); setSession(req, res, u); res.json({ ok: true }); });
  app.post('/api/auth/logout', (req, res) => { clearSession(res); res.json({ ok: true }); });
  app.use('/api', requireUser, api);

  // Printable documents for the team (signed in).
  const printAuth = (req, res, next) => (config.noAuth || readSession(req) ? next() : res.redirect('/#/login'));
  const page = (fn) => (req, res) => { try { res.send(fn(req)); } catch (e) { res.status(e.status || 400).send(messagePage('Not available', e.message, getSettings().brand_color)); } };
  app.get('/print/ratecon/:id', printAuth, page((req) => rateConHtml(rateConById(Number(req.params.id)))));
  app.get('/print/bol/:id', printAuth, page((req) => bolHtml(getLoad(Number(req.params.id)), companyInfo(), getSettings().bol_terms)));
  app.get('/print/invoice/:id', printAuth, page((req) => {
    const l = getLoad(Number(req.params.id));
    if (!l.customer_charges.length) throw Object.assign(new Error('Add the customer charges first'), { status: 400 });
    return invoiceHtml(l, companyInfo(), getSettings().invoice_terms);
  }));

  app.use((e, req, res, next) => {
    if (!e.status) console.error(e);
    res.status(e.status || 500).json({ error: e.status ? e.message : 'Something went wrong. Try again.' });
  });
  app.use(express.static(pub, { index: 'index.html' }));
  app.get(/^\/(?!api|rc\/|print\/).*/, (req, res) => res.sendFile(path.join(pub, 'index.html')));
  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (config.noAuth && !['127.0.0.1', 'localhost', '::1'].includes(config.host)) {
    console.error(`Refusing to listen on ${config.host} with KOKAL_NO_AUTH=1. Remove it to use sign-in.`);
    process.exit(1);
  }
  createApp().listen(config.port, config.host, () => {
    console.log(`Kokal TMS running on http://${config.host}:${config.port}`);
    if (needsInstall()) console.log(`First run: open it in the browser and use the setup code ${config.setupCode}`);
  });
}
