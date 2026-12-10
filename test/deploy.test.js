// The installer and its files: syntax, and the pieces that tie the TMS to the CRM's HTTPS server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('the scripts are valid bash', () => {
  for (const f of ['get.sh', 'deploy/install.sh', 'deploy/backup.sh']) execFileSync('bash', ['-n', new URL(`../${f}`, import.meta.url).pathname]);
});

test('next to Kokal CRM, the TMS joins its network and adds its site to the CRM’s Caddy', () => {
  const compose = read('deploy/docker-compose.with-crm.yml');
  assert.match(compose, /name: kokal-web\n\s+external: true/);
  assert.match(compose, /aliases: \[kokal-tms\]/);
  assert.doesNotMatch(compose, /ports:/, 'no new ports: the CRM’s Caddy serves it');
  const install = read('deploy/install.sh');
  assert.match(install, /\/etc\/kokal\/caddy-sites\/tms\.caddy/, 'outside the CRM folder, so CRM updates keep it');
  assert.match(install, /reverse_proxy kokal-tms:3100/);
  assert.match(install, /caddy reload --config \/etc\/caddy\/Caddyfile/);
  assert.match(install, /setv COMPOSE_FILE docker-compose\.with-crm\.yml/);
});

test('secrets are made once and kept; updates keep settings and back up first', () => {
  const install = read('deploy/install.sh');
  assert.match(install, /grep -qE '\^APP_SECRET=\.\+' "\$ENV" \|\| setv APP_SECRET/);
  assert.match(install, /grep -qE '\^SETUP_CODE=\.\+' "\$ENV" \|\| setv SETUP_CODE/);
  assert.match(install, /setv PUBLIC_URL "https:\/\/\$DOMAIN"/);
  const get = read('get.sh');
  assert.ok(get.indexOf('.env.keep') < get.indexOf('mv "$NEW" "$DIR"'));
  assert.ok(get.indexOf('kokal-tms-backup') < get.indexOf('mv "$DIR" "$DIR.old"'));
  assert.match(read('deploy/backup.sh'), /VACUUM INTO/);
});

test('the TMS has its own compose project and never removes the CRM’s containers', () => {
  for (const f of ['deploy/docker-compose.yml', 'deploy/docker-compose.with-crm.yml']) assert.match(read(f), /^name: kokal-tms$/m, f);
  const install = read('deploy/install.sh');
  assert.doesNotMatch(install, /--remove-orphans/);
  assert.match(install, /cd "\$CRM\/deploy" && docker compose up -d\)/, 'starts the CRM if it is down');
});
