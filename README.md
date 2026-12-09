# Kokal TMS

A transport management system for North American freight brokers and logistics companies. Each company runs its own
copy on its own server, like [Kokal CRM](https://github.com/neofinn/kokal-crm), and the two are linked: when a company
becomes an active account in the CRM, it appears in the TMS as a customer, ready for loads.

Node.js 22.5+, Express, SQLite through `node:sqlite`, and a plain-JS front end in `public/` with no build step.

## What it does

**Customers.** The shippers you haul for: address, billing email, payment terms, credit limit, credit hold, contacts by
role (shipping, billing). Each profile shows open receivables, loads in progress, past-due amounts and credit left. New
loads for a customer that's inactive or on credit hold are blocked. Only billing or an admin can change terms, limits and holds.

**Carriers and vendors.** Anyone you pay on a load: carriers, co-brokers, warehouses, drayage, customs brokers,
freight forwarders, lumper services, factoring companies. Each profile has its MC, USDOT, SCAC, equipment, lanes,
insurance (auto liability, cargo, expiry), W-9 and agreement, payment terms, quick pay, factoring and remit-to,
contacts, uploaded paperwork and a star rating.

**Carrier compliance.** A carrier can't be given a load unless it's approved and not on the do-not-use list. It also needs:
* an MC or DOT number, with active authority and a safety rating that isn't unsatisfactory;
* insurance on file and in date, at or above your minimums;
* a W-9.

Warnings show for insurance that expires within 30 days, a conditional safety rating, a missing carrier agreement,
co-brokers, and **two vendors with the same MC or DOT number** (often an impostor). Only an admin can lift "do not use".

**Loads (the job sheet).** Each load gets a unique number (`KL26-00042`: prefix, year, running number), with:
* the customer and its references: customer ref, PO, BOL, PRO and seal numbers;
* any number of pickups and deliveries, each with a facility, address, appointment or FCFS window, pickup or
  delivery number and contact;
* the freight: mode, equipment, trailer length, reefer temperatures, commodity, weight, pieces, pallets, hazmat
  (UN number, class, emergency phone) and declared value;
* what the customer pays (line haul, fuel, detention, lumper, TONU…) and what you pay the carrier and any other
  vendor on the load;
* the margin, in dollars, percent and per mile, with a warning below your minimum;
* the carrier, driver, truck, trailer and tracking link;
* the **job roles**: sales rep, dispatcher, tracking and billing. Whoever books the load takes the role that matches
  their own.

**Status:** quote → booked → dispatched → at pickup → in transit → at delivery → delivered → invoiced → paid, or cancelled
with a reason. A load can't be dispatched without stops, a compliant carrier, a customer rate and a carrier rate. Only
billing or an admin can invoice a load or mark it paid. Invoicing gives the load its invoice number and locks the
customer charges.

**Rate confirmations.** A frozen copy of the load, made for the carrier: your company, the carrier, driver and
equipment, every stop in order with its window and pickup or delivery number, the freight, special instructions, the
agreed rate (the carrier's charges only, never the customer's rate), payment terms and your terms (no double
brokering, check calls, documents). The carrier opens a private link, reads it and signs it by typing their name; the
TMS keeps the name, title, time and IP. Sending a new version, or changing the carrier, replaces the old one.

**Documents.** A bill of lading and a customer invoice, printed from the load (Print → Save as PDF). You can upload
PODs, signed BOLs, lumper receipts and carrier invoices to the load, and insurance certificates, W-9s and agreements to
the vendor.

**Check calls.** Location, ETA and a note. A check call can also move the load on (to in transit, for example) and
stamp arrival and departure at a stop. Moving loads with no check call for 4 hours (you can change this) are flagged.

**Things the TMS points out.** The dashboard and each load show:
* loads that need a carrier, and pickups and deliveries today;
* check calls that are due, and unsigned rate confirmations;
* delivered loads waiting for an invoice, open and past-due invoices, and this month's revenue and margin;
* carrier insurance that expires within 30 days;
* on a load: a low or negative margin, a customer over its credit limit, no driver phone, a missing POD, a reefer
  load with no temperature.

**Lane history.** While you build a load, the TMS shows what you charged and paid on the same lane before (average,
range, recent loads) to help you quote and negotiate. **Copy as new load** repeats a load with new dates and an open
carrier slot.

**Also:** a CSV export of loads, an audit trail on every load, a team list with roles (admin, sales, dispatcher, tracking,
billing), and your company details, colour, load and invoice numbering, and document terms under Settings.

## The link with Kokal CRM

1. In the TMS: **Settings → Kokal CRM link → Make a link secret**. Copy it; it's shown once.
2. In the CRM: **Settings → TMS link**. Paste the TMS address and the secret, press **Test**, then **Send all active accounts** once.

After that it runs on its own:

| In the CRM | In the TMS |
| --- | --- |
| Company converted to an active account | Customer created, with contacts and account manager |
| Name, website, contacts or account manager changed | Customer updated. Terms, credit, address and holds set in the TMS stay as they are. |
| Active account marked churned | Customer set inactive. New loads are blocked; old loads stay. |

A TMS profile made by hand for the same domain is linked, not duplicated. The CRM keeps each change until the TMS
accepts it, and retries for as long as the TMS is down. Each request is signed with HMAC-SHA256 of
`<timestamp>.<body>`, sent as `X-Kokal-Timestamp` and `X-Kokal-Signature: sha256=<hex>` to
`POST /api/integrations/crm`. Requests older than 5 minutes are refused.

## Install

On an Ubuntu/Debian server, with an A record for `tms.<your domain>` pointing at it:

```bash
curl -fsSL https://raw.githubusercontent.com/neofinn/kokal-tms/main/get.sh | sudo bash -s tms.<your domain>
```

This downloads the TMS to `/opt/kokal-tms` and runs `deploy/install.sh`, which:
* installs Docker if needed;
* writes `deploy/.env` with a new `APP_SECRET` and setup code, kept on later runs;
* starts the TMS;
* schedules nightly backups to `/var/backups/kokal-tms`.

It's safe to run again. Run the same line without the address to update.

**On the same server as Kokal CRM** (found in `/opt/kokal-crm`), the TMS opens no new ports: it joins the CRM's
`kokal-web` Docker network, and the CRM's Caddy serves its HTTPS. The installer writes the site to
`/etc/kokal/caddy-sites/tms.caddy`, outside the CRM folder, so CRM updates keep it. If the CRM is older than this
feature, the installer updates the CRM first. **On its own server**, the TMS runs its own Caddy on ports 80 and 443
(`deploy/docker-compose.yml`).

Then open `https://tms.<your domain>` and enter the setup code (`grep SETUP_CODE /opt/kokal-tms/deploy/.env`) to create
your company and first admin. Fill in **Settings** (address, MC and USDOT numbers, terms), add your team, and link the
CRM.

Don't change `APP_SECRET` once it's set: everyone is signed out, and the CRM link needs a new secret. Don't delete the
`tms-data` volume.

## Working on the code

```bash
npm install
npm test                      # node:test, about a second
KOKAL_NO_AUTH=1 npm start     # local, no sign-in, http://localhost:3100
```

* `src/server.js`: the app, the CRM link endpoint, the carrier's rate-confirmation page, printable documents.
* `src/db.js`: the schema (money in cents) and settings.
* `src/loads.js`: load numbers, saving loads, statuses and their rules, check calls, warnings, lane history, the dashboard.
* `src/vendors.js`: vendor profiles and `compliance()`. `src/customers.js`: customer profiles, credit, and `upsertFromCrm()`.
* `src/ratecon.js`: rate confirmations and e-signatures. `src/docs/render.js`: rate confirmation, BOL and invoice HTML.
* `src/crm.js`: the link with Kokal CRM (signature check, events). `src/auth.js`: first run, sign-in and the team.
* `public/app.js`: the whole UI.

## Next steps worth adding

* **FMCSA lookup**: fill in a carrier's name, authority and insurance from its DOT number with the FMCSA QCMobile API (needs a free web key).
* **Email from the TMS**: send rate confirmations, invoices and load updates straight to carriers and customers through the CRM's mail server.
* **Tracking**: ELD and tracking-app links (Macropoint, Trucker Tools), and automatic check calls.
* **EDI 204/214/210** for large shippers, and a **customer portal** for load status and PODs.
* **Accounting export** (QuickBooks or CSV) for carrier payables and customer receivables, including quick pay and factoring.
* **Mileage** from a routing service, and a fuel surcharge table.
