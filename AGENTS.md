# Notes for AI coding agents

Kokal TMS is a self-hosted transport management system for North American freight: customers, carriers and other
vendors, loads with unique load numbers, rate confirmations carriers sign online, BOLs, invoices and check calls. It's
linked to [Kokal CRM](https://github.com/neofinn/kokal-crm): companies that become active accounts there become
customers here (`src/crm.js`; the CRM side is `src/tms.js` in that repository).

Node.js 22.5+, Express, SQLite through `node:sqlite`, and a plain-JS front end in `public/` with no build step. See
README.md for what each file does and how to install.

```bash
npm install
npm test                     # all tests (node:test)
KOKAL_NO_AUTH=1 npm start    # local, no sign-in, http://localhost:3100
```

## Rules

* Money is stored in cents (integers). Convert at the edges (`toCents`, `money` in `src/util.js`).
* A carrier gets a load only through `checkCarrier()` / `compliance()`. Don't add a way around it.
* Rate confirmations are frozen snapshots. Never edit one: make a new version.
* The carrier never sees the customer's rate. Keep customer charges out of the rate confirmation snapshot.
* Requests from the CRM must pass `verifyCrmRequest()` on the raw body. Keep the signature format in step with the CRM's `src/tms.js`.
* Don't print, rewrite or commit `deploy/.env`. `APP_SECRET` signs sessions and encrypts the CRM link secret.
* Don't delete the `tms-data` volume or the `data/` folder: that's the company's data.
* Don't set `KOKAL_NO_AUTH=1` on a public server.

Keep tests passing. Add a test with each behaviour change. User-facing text is plain, short and specific.
