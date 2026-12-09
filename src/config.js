import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Minimal .env loader (no dependency): KEY=value lines, # comments.
const envFile = path.resolve(process.cwd(), '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

const dataDir = path.resolve(process.env.DATA_DIR || 'data');
fs.mkdirSync(dataDir, { recursive: true });

/** A value from the environment, else one made once and kept in the data folder. */
function persisted(envName, file, make) {
  if (process.env[envName]) return process.env[envName].trim();
  const f = path.join(dataDir, file);
  if (!fs.existsSync(f)) fs.writeFileSync(f, make(), { mode: 0o600 });
  return fs.readFileSync(f, 'utf8').trim();
}

const port = Number(process.env.PORT || 3100);
const noAuth = process.env.KOKAL_NO_AUTH === '1';

export const config = {
  port,
  noAuth,
  host: process.env.HOST || (noAuth ? '127.0.0.1' : '0.0.0.0'),
  dataDir,
  dbPath: process.env.DB_PATH || path.join(dataDir, 'tms.sqlite'),
  filesDir: process.env.FILES_DIR || path.join(dataDir, 'files'),
  // APP_SECRET signs sign-in cookies and encrypts the CRM link secret. Changing it signs everyone out.
  secret: persisted('APP_SECRET', '.secret', () => crypto.randomBytes(32).toString('hex')),
  // One-time code that lets whoever installed the TMS create the first admin in the browser.
  setupCode: persisted('SETUP_CODE', '.setup-code', () => crypto.randomBytes(5).toString('hex').toUpperCase()),
  publicUrl: (process.env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/+$/, ''),
  workers: process.env.DISABLE_WORKERS !== '1',
};
fs.mkdirSync(config.filesDir, { recursive: true });
