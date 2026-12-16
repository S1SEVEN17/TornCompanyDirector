# Torn Company Director

A Torn.com company tool in two parts:

- **Hub** (`hub/`) - a small Cloudflare Worker with its own D1 database. Once a day, at 19:00 Torn time (an hour
  after Torn's 18:00 company report), it records each signed-in director's own company and the public field of
  every company type that has a signed-in player. It runs on a timer, so days are recorded whether or not anyone
  has Torn open.
- **Script** (`script/torn-company-director.user.js`) - the Torn Company Director userscript, which shows what the Hub
  has collected. Install it from Greasy Fork (https://greasyfork.org/en/scripts/609468); Greasy Fork syncs from this file
  whenever it changes on `main` (GitHub webhook), so a new version here becomes the Greasy Fork version.

## What the Hub stores

| Data | Who can read it |
| --- | --- |
| Your Torn API key, encrypted (AES-256-GCM) | Nobody - it is only used by the Hub's timer and is never sent back |
| Your company's daily record (Torn's answer for profile, detailed, employees, stock) | Players of that company |
| The field of a company type per day (public company-search data) | Any signed-in player whose company is of that type |

A player can remove their key, and a director their company's stored days, at any time from the script.

## Torn API use

- Sign-in: 2 calls. Per director per day: 1 call. Per company type per day: 1 call per 100 companies, with one
  player's key. Work already done for the day is never repeated.
- Every call carries `comment=TornCompanyDirector`.

## Setup (once)

Repository secrets (Settings -> Secrets and variables -> Actions):

- `CLOUDFLARE_API_TOKEN` - a Cloudflare API token that can edit Workers and D1
- `CLOUDFLARE_ACCOUNT_ID`
- `TCD_SECRET` - any random text of 32+ characters; it encrypts the stored keys and signs sessions. Changing it
  signs everyone out and makes the stored keys unreadable (players sign in again).

Every push that touches `hub/` runs `.github/workflows/deploy.yml`: tests, creates the `tcd-hub` database the first
time, applies `hub/schema.sql`, deploys the Worker with its timer, and sets the secret.

## Tests

`node --experimental-sqlite tests/hub.test.mjs` - the real worker against an in-memory database and a fake Torn.
