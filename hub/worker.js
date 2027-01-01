// =====================================================================================================
// Torn Company Director - HUB (Cloudflare Worker + D1 database "tcd-hub")
//
// WHY THIS EXISTS (user, Dec 6 2026): "I want to move this script to a HUB-Like environment for easier, more
// consistent tracking of data. This data should be tracked regardless if the script opens that day or not, and
// should run on regular intervals to ensure data is upkept daily regardless of user-activity."
// The Torn Company Console only records a day when someone has Torn open; this Hub reads Torn on a timer instead.
// It is a NEW, separate service for the new "Torn Company Director" script - the Company Console is untouched.
//
// DECISIONS (user, Dec 6 2026):
//   1. "Use the same API Key login as the HB Hub. This key should be the one used for data collection."
//      -> a player signs in with their Torn API key; the Hub keeps it ENCRYPTED and reads Torn with it on the timer.
//   2. "Your API, your company. Any user can login with their own APIs and see their company and any shared data."
//      -> every player's key reads only THEIR OWN company; a company's private figures are shown only to players
//         of that company. The public field of a company type (Torn's company search) is shared with everyone
//         signed in whose company is of that type.
//   3. Lives in the same Cloudflare account as the Heart Breakers Hub, as its own Worker + its own database.
//   4. The company report lands at 18:00 TCT ("18:04:44 - 06/12/26 Sunday report"). "I would schedule 1 hour
//      after 18:00 TCT to ensure all company transactions have completed." -> the daily run is 19:00 TCT.
//   5. Name: Torn Company Director.
//
// TORN RULES / API CARE
//   - Keys are stored encrypted (AES-256-GCM, key derived from the TCD_SECRET secret), never logged, never sent
//     back to any browser. A player can remove theirs at any time (op "forget").
//   - Every Torn call carries comment=TornCompanyDirector.
//   - Per director per day: THREE calls - v1 company profile+detailed+employees+stock in one request, then v2
//     company/applications and v2 company/news (the script's Hiring and History tabs need them; added Dec 6 2026
//     when the script was built to show only Hub snapshots).
//   - Asked for by the script, cached and rate-limited here (the device never calls Torn and never holds the key):
//     torn/companies position requirements (once a week per company type), rival rosters for the Roster benchmark
//     (once a day per rival, at most 8 per request) and Hiring player checks (at most 10 players per request, one
//     request per 10 seconds per director = at most 60 reads a minute).
//   - Per company type per day: one company-search call per 100 companies, made with ONE player's key.
//   - Work that is already done for the day is never repeated, so the retry runs cost nothing when all is well.
//
// ROUTES
//   GET  /            the signed-in player's ACCOUNT PAGE (who they are, what the Hub holds for their company,
//                     delete a day / all days, log out, log out and delete). Not signed in -> /signin.
//   GET  /ping        a plain "it's running" line (no data)
//   POST /login       {key}                 -> {ok, session, me}      sign in / refresh the stored key
//   GET  /signin      a small sign-in page for a browser (posts to /login). Added Dec 6 2026 so collection
//                     can start before the userscript exists; the script will sign in through /login itself.
//   POST /api         {s: session, op, ...} -> JSON                   everything the script reads (see OPS)
//   POST only for the script routes, so Torn PDA's PDA_httpPost works as well as GM_xmlhttpRequest.
//
// SETTINGS: binding DB (D1), secret TCD_SECRET (any long random text; changing it signs everyone out AND makes
// the stored keys unreadable - players then just sign in again).
//
// LATER DECISIONS (user, Dec 6 2026, before the script was built):
//   - "Add an import button onto the new script." -> op "import": the script reads the Company Console's history
//     (its Firebase cloud copy, or an Export JSON file) and sends it here in batches. Days already stored are never
//     overwritten; imported days are tagged source = "import".
//   - Collection warning banner (script + this page) and "add an option to run another data pull as well. 'Pull
//     Data' button" -> op "me" returns `warning`; op "pull" with force:true re-reads the company now (10-min limit).
//   - "Download my data" -> op "export" (one JSON of every stored day).
//   - Who can read a company's stored days: "Directors only." -> history / day / data days / export / import /
//     delete are the director's alone. Employees still sign in and see the shared field of their company type.
//   - Weekly income "always rolls over for 7 days total. However, that weekly income is checked on Sundays and the
//     star ranking goes up or down based on it compared to other companies weekly income." -> op "stars" works from
//     the Sunday field captures.
//   - "Employees should not be able to use this tool at all. Signing in while not a director should just give you
//     an error." -> /login refuses anyone Torn doesn't list as a company director, and stores nothing for them. A
//     director who later loses the role (Torn error 7 on the company read) has their stored key removed - collection
//     stops and they are signed out everywhere; their company's stored days are kept for the next director sign-in.
//   - Refresh Hub cooldown in the script: 2 minutes (user, Dec 6 2026: "2 minutes is fine for the cooldown.").
//   - The script shows ONLY Hub snapshots (no live Torn calls from the device); its "Refresh Hub" button re-reads
//     the Hub with a cooldown kept in the script.
// =====================================================================================================
import {WorkerEntrypoint} from "cloudflare:workers";   // (Dec 28 2026) FactionRecruits - the faction Hub's read-only link

const API_COMMENT = "TornCompanyDirector";
const SESSION_DAYS = 30;
const PAGE = 100;                 // Torn's company search page size
const MAX_PAGES = 40;             // safety cap: 4,000 companies of one type
const TORN_GAP_MS = 350;          // pause between Torn calls made with the same key
const MANUAL_GAP_MS = 60 * 1000;   // Update HUB ("pull now"): once per minute per player (user, Dec 19 2026: "Update Hub cooldown should be once per minute."; was 10 minutes)
// DATA REWORK (Dec 25 2026). User: "I want to HUB to serve as a regularly updated backup, while the script provides
// real-time updates when refreshed. Ensure when the script updates the HUB, information for each daily update like
// Income/Expenses/Employee Roles/etc are retained for that day. Changes should reflect the next company update, while
// maintaining the previous historical data." Their answers: 1 A (the script calls Torn itself on refresh and sends the
// reading here - op push), 2 "Hourly all day for the users company" (runHourly), 3 "Yes, use the daily sales log to
// verify that the day has successfully completed if necessary" (reportProcessed), 4 "Latest" (only the newest live
// reading is kept - company_day.staff on the newest stored day), 5 "Yes, star-ratings should update to the most
// recently reported value" (fixRating from every reading), 6 "Yes, update both to 1 minute". Then: "Remove value
// watch. This isnt necessary anymore." and "Combine all the API calls where possible" (COMPANY_SEL: the daily record,
// the hourly backup, Update HUB and the script refresh are each ONE Torn call; BUS2110 comes with the sign-in profile).
// A STORED DAY IS NEVER CHANGED by a live reading (only its star rating, which Torn sets a few minutes after the
// report): the next daily record carries the changes.
const COMPANY_SEL = "profile,detailed,employees,stock,applications,news";   // everything about the company, one call
const LIVE_GAP_MS = 55 * 60 * 1000;   // hourly backup: skipped when a reading (script or Hub) is newer than this
const PUSH_GAP_MS = 20 * 1000;        // a script reading at most every 20 s per player (its own refresh waits 1 minute)
const REPORT_HOUR = 18;           // Torn's daily company report (TCT = UTC)
// DAILY READ WINDOW (user, Dec 7 2026: "move the hub read to 18:05 with reads every 5 minutes until a new record is
// captured. Once captured, no more polls. Sometimes Torn takes 15-30 minutes to fully process all company updates,
// so the timing which is normally 18:00 TCT can be delayed a bit." and "An update should happen by 19:00. If not,
// add a manual 'Update HUB' button with an alert that it failed to pull todays data.")
const WINDOW_START_MIN = 5;       // first daily read: 18:05
const WINDOW_LAST_HOUR = 19;      // last timed daily read: 19:00 - after it a missing day is reported (warning)
const FIELD_FROM_MIN = 30;        // RETIRED Dec 17 2026 with pullField (the hourly snapshot replaced it). Was: the field
                                  // (every company of a type) is read from 18:30, once Torn has usually processed
                                  // every company - read earlier, part of it would still be yesterday's
const SNAP_CHUNK = 500;           // company rows per database statement when a new snapshot is saved
// STAFF UPDATES (user, Dec 7 2026, trains: "Start at 18:05 and end when there are no trains remaining, every 15
// minutes." / "Continue polling if all trains haven't been used. Only when 0 trains remain should the updates stop.")
const STAFF_GAP_MS = 15 * 60 * 1000 - 60 * 1000;
const VALUE_GAP_MS = 15 * 60 * 1000 - 60 * 1000;   // value watch: at most one employees read per company per 15 minutes
const OVERVIEW_BACKFILL = 15;     // stored days summarised per overview request (see op overview)   // 15 minutes between staff reads (a minute of slack for cron jitter)
const RUN_HOUR = WINDOW_LAST_HOUR;   // older name kept for the warning code
const IMPORT_MAX_DAYS = 60;       // days per import request (the script sends bigger histories in batches)
const IMPORT_MAX_DAY_BYTES = 200000;   // one imported day's JSON at most
const BODY_MAX = 1000000;         // request size limit (an import batch is the biggest request)
// where a stored day came from (company_day.source) - shown next to each day in the script and on the account page
const REF_TTL = 7 * 864e5;        // torn/companies reference data: re-read weekly
const COMP_TTL = 864e5;           // a rival's roster: re-read daily
const COMP_MAX = 8;               // rivals per compositions request (the Console compared the 8 closest above)
// BENCHMARK (Dec 25 2026). User, on which companies the Roster benchmark compares against: "2 and 3." = the top
// BENCH_N by weekly income per employee, at your star level and the next one up, among companies within BENCH_SIZE
// staff of your own size. Picking them is free (the midnight snapshot already has every company's stars, weekly
// income and staff count); only their staff lists cost a Torn call each. Those are saved for BENCH_TTL (role mixes
// change slowly) and read when the director presses Refresh rankings - no separate button - at most BENCH_READS per
// press, oldest first. The same saved lists (kv comp:<id>) are shared with op compositions and every director.
const BENCH_N = 10, BENCH_SIZE = 2, BENCH_TTL = 7 * 864e5, BENCH_READS = 10;
const CHECK_MAX = 10;             // players per Hiring check request
const CHECK_GAP_MS = 10000;       // one check request per 10 s per director
const SETTINGS_MAX = 100000;     // synced settings JSON at most
const SOURCES = {signin: "first sign-in", timer: "timer", retry: "retry", pull: "Update HUB", import: "imported from Company Console",
  hourly: "hourly backup", script: "script refresh"};   // Dec 25 2026: + hourly backup, script refresh

const enc = new TextEncoder();
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const num = v => (v === null || v === undefined || isNaN(Number(v)) ? null : Number(v));

// THE REPORT DAY. Torn's company report runs at 18:00 TCT, so everything read from 18:00 on one date until 18:00
// the next belongs to that first date's report. A read at 19:00 on Dec 6 is day "2026-12-06"; so is a retry at
// 03:00 on Dec 7. (TCT is UTC.)
function hubDay(ms) {
  return new Date((ms === undefined ? Date.now() : ms) - REPORT_HOUR * 3600 * 1000).toISOString().slice(0, 10);
}
// 0 = Sunday ... 6 = Saturday, for a YYYY-MM-DD report day
const weekday = day => new Date(day + "T12:00:00Z").getUTCDay();

// ---------- secrets -> keys ----------
async function derive(env, purpose) {
  if (!env.TCD_SECRET) throw new Error("TCD_SECRET is not set");
  return crypto.subtle.digest("SHA-256", enc.encode(`${env.TCD_SECRET}|${purpose}`));
}
async function sealKey(env, key) {
  const k = await crypto.subtle.importKey("raw", await derive(env, "tcd-key"), {name: "AES-GCM"}, false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({name: "AES-GCM", iv}, k, enc.encode(key));
  const all = new Uint8Array(12 + ct.byteLength); all.set(iv, 0); all.set(new Uint8Array(ct), 12);
  return b64u(all);
}
async function openKey(env, sealed) {
  const k = await crypto.subtle.importKey("raw", await derive(env, "tcd-key"), {name: "AES-GCM"}, false, ["decrypt"]);
  const all = unb64u(sealed);
  return new TextDecoder().decode(await crypto.subtle.decrypt({name: "AES-GCM", iv: all.slice(0, 12)}, k, all.slice(12)));
}
// session = "tcd1.<pid>.<expiry ms>.<signature>" (HMAC-SHA256). Nothing secret inside it.
async function hmac(env) {
  return crypto.subtle.importKey("raw", await derive(env, "tcd-session"), {name: "HMAC", hash: "SHA-256"}, false, ["sign", "verify"]);
}
async function makeSession(env, pid) {
  const body = `tcd1.${pid}.${Date.now() + SESSION_DAYS * 864e5}`;
  return `${body}.${b64u(await crypto.subtle.sign("HMAC", await hmac(env), enc.encode(body)))}`;
}
async function readSession(env, s) {
  const m = /^(tcd1\.(\d+)\.(\d+))\.([A-Za-z0-9_-]+)$/.exec(String(s || ""));
  if (!m || Number(m[3]) < Date.now()) return null;
  try {
    const ok = await crypto.subtle.verify("HMAC", await hmac(env), unb64u(m[4]), enc.encode(m[1]));
    return ok ? Number(m[2]) : null;
  } catch (e) { return null; }
}

// The Hub's own pages keep the same session in a cookie ("tcd_s": HttpOnly, Secure, SameSite=Strict) so the
// account page works in a browser. The userscript does not use the cookie - it sends the session in the body.
const COOKIE = "tcd_s";
const setCookie = (v, maxAge) => `${COOKIE}=${v}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
const cookieSession = req => { const m = (req.headers.get("Cookie") || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`)); return m ? m[1] : ""; };

// ---------- Torn ----------
// The key travels in the URL (Torn's API takes it no other way) - URLs are never logged here.
async function torn(url) {
  const r = await fetch(url + (url.includes("?") ? "&" : "?") + "comment=" + API_COMMENT, {headers: {"User-Agent": "tcd-hub"}});
  let d;
  try { d = await r.json(); } catch (e) { throw new Error("Torn answered with something unreadable (" + r.status + ")"); }
  if (d && d.error) { const e = new Error(d.error.error || "Torn error " + d.error.code); e.code = Number(d.error.code); throw e; }
  return d;
}
// Torn error codes that mean "this key will not work again until its owner acts":
// 2 incorrect key, 10 owner in federal jail, 13 key disabled (owner inactive), 16 access level too low, 18 paused.
const KEY_DEAD = new Set([2, 10, 13, 16, 18]);

// ---------- answers ----------
const CORS = {
  "Access-Control-Allow-Origin": "*",            // no cookies are used - the session travels in the request body
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};
const json = (obj, status, extra) => new Response(JSON.stringify(obj), {status: status || 200,
  headers: {"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...CORS, ...(extra || {})}});
const fail = (msg, status, extra) => json({ok: false, error: msg, ...(extra || {})}, status || 400);
async function body(req) {
  const t = await req.text();
  if (t.length > BODY_MAX) throw new Error("request too large");
  try { return JSON.parse(t || "{}"); } catch (e) { throw new Error("request is not JSON"); }
}
async function log(env, kind, ok, note) {
  try { await env.DB.prepare("INSERT INTO run_log (at, kind, ok, note) VALUES (?, ?, ?, ?)").bind(Date.now(), kind, ok ? 1 : 0, String(note || "").slice(0, 400)).run(); }
  catch (e) { /* the log must never break a run */ }
}

// what the script is told about the signed-in player (never the key)
const publicUser = u => ({
  id: u.pid, name: u.name, director: !!u.director,
  company: u.company_id ? {id: u.company_id, name: u.company_name, type: u.company_type} : null,
  key: {state: u.key_state, level: u.key_level, error: u.key_err || null},
  last_pull: u.last_pull || null, since: u.created || null,
  last_import: (() => { try { return u.last_import ? JSON.parse(u.last_import) : null; } catch (e) { return null; } })(),
});

// SHARING (Dec 14 2026, user: "I want to be able to share my business data with a specific player... I want them to
// be able to see all of the HUB data. Maybe even be able to load the data into the script?" - then: everything on the
// Hub, no download; the director's synced settings too; a share lasts until revoked; the viewer's key only proves who
// they are). A director adds a player by Torn ID (Hub › Account › Sharing); that player signs in with their own key
// and reads the company on the Hub and in the script, read-only. Table shares (company_id, viewer_pid).
const SHARES_MAX = 20;            // players one company can be shared with
// what a viewer may ask for, with `company` = the shared company (everything else is refused as read-only)
const VIEW_OPS = new Set(["me", "latest", "history", "days", "overview", "breakeven", "data", "settings_get", "reference", "compositions", "bench",
  "field", "field_days", "stars",   // read-only; the type's company list is Hub data too (Rankings)
  // Dec 15 2026 (user: "Allow actions that are restricted to directors to shared members. None of these actions actually
  // change anything related to the business, so its all already read-only."): Update HUB and Hiring checks too. They
  // read Torn with the DIRECTOR's stored key on the Hub (the key never leaves it) and share the director's cooldowns.
  "pull", "check", "stock", "rerank",
  "breakdown",
  "rankings"]);   // Dec 19 2026: the Rankings tab (read-only; rank_set is the director's own)   // Dec 18 2026: daily income / expenses breakdown (read-only)   // Dec 18 2026: the employee value watch (read-only)
// Still refused for a viewer, because they change or hand out the director's stored records/settings rather than
// read Torn: import, delete_day, delete_data, export (user, Dec 14: "no download option"), settings_put, share_*,
// logout_delete.
// Dec 18 2026 - user: yes to "make the Hub hide a shared entry when you're the director of that same company" (they became
// director of a company that had been shared with them, and it would have shown twice in the company dropdown). The
// share itself stays on file - only the list leaves it out while the viewer directs that company.
async function sharedWith(env, pid) {
  const rows = (await env.DB.prepare(`SELECT s.company_id, s.created, s.owner_pid, o.name AS owner_name, o.company_name, o.company_type
      FROM shares s LEFT JOIN users o ON o.pid = s.owner_pid WHERE s.viewer_pid = ?
      AND NOT EXISTS (SELECT 1 FROM users v WHERE v.pid = s.viewer_pid AND v.director = 1 AND v.company_id = s.company_id)
      ORDER BY s.created`).bind(pid).all()).results || [];
  return rows.map(r => ({company_id: r.company_id, company_name: r.company_name || "Company " + r.company_id, company_type: r.company_type, owner_pid: r.owner_pid, owner_name: r.owner_name || "", since: r.created}));
}

// COLLECTION WARNING (user, Dec 6 2026: approved "If a timed run fails ... show a red line at the top of the script
// and on the Hub, instead of a day just quietly going missing"). One line or null, for the signed-in player only.
//   - Torn refused the stored key                          -> collection is paused until they sign in again
//   - a director's key is below Limited Access             -> the company can't be read
//   - (Dec 7 2026) today's record still missing after the 19:00 read -> "failed to pull today's data" + Update HUB
//     (the reason is added when Torn answered with an error, or still showed yesterday's figures)
// Before 19:00 TCT on a report day the 5-minute reads are still running, so nothing is reported.
function warningFor(u, todayCaptured, now) {
  now = now || Date.now();
  // Dec 15 2026: for a shared viewer `u` carries the DIRECTOR's key state, and the text names the director
  if (u.key_state === "bad") return {kind: "key", text: u.viewer
    ? "Torn refused the director's stored key. Collection is paused until they sign in again."
    : "Torn refused your stored key" + (u.key_err ? " (" + u.key_err + ")" : "") + ". Collection is paused until you sign in again with a working key."};
  if (!u.director || !u.company_id || u.key_state !== "ok") return null;
  if (u.key_level && u.key_level < 3) return {kind: "level", text: u.viewer
    ? "The director's stored key is below Limited Access, so the company can't be read."
    : "Your stored key is below Limited Access, so your company can't be read. Sign in again with a Limited Access key."};
  if (todayCaptured) return null;
  const startAt = Date.parse(hubDay(now) + "T" + String(REPORT_HOUR).padStart(2, "0") + ":00:00Z");
  const lastAt = Date.parse(hubDay(now) + "T" + String(WINDOW_LAST_HOUR).padStart(2, "0") + ":00:00Z");
  if (now < lastAt + 2 * 60000) return null;   // the 19:00 read gets two minutes to finish
  const why = u.pull_err && u.pull_err_at >= startAt ? " (" + u.pull_err + ")" : "";
  return {kind: "missing", text: "The Hub failed to pull today's data from Torn by 19:00 TCT" + why + ". Use Update HUB to try again."};
}

// =====================================================================================================
// SIGN IN - {key}. The key is checked with Torn (who is this, which company, are they its director), then stored
// encrypted for the timer. Signing in again simply replaces the stored key.
// =====================================================================================================
async function doLogin(env, ctx, req) {
  let b; try { b = await body(req); } catch (e) { return fail(e.message); }
  const key = String(b.key || "").trim();
  if (!/^[A-Za-z0-9]{16}$/.test(key)) return fail("That doesn't look like a Torn API key (16 letters/numbers).");
  let prof, info = null;
  // Dec 25 2026 ("Combine all the API calls where possible"): + education in the same call - the HR Management (BUS2110)
  // check then needs no call of its own (hrmFromCompleted, after the user row is stored)
  try { prof = await torn(`https://api.torn.com/user/?selections=profile,education&key=${encodeURIComponent(key)}`); }
  catch (e) { return fail(e.code ? "Torn said: " + e.message : "Couldn't reach Torn just now - try again in a minute.", e.code ? 403 : 502); }
  // access level (best effort - a failure here doesn't block the sign-in)
  try { info = await torn(`https://api.torn.com/key/?selections=info&key=${encodeURIComponent(key)}`); } catch (e) { info = null; }
  const pid = num(prof.player_id);
  if (!pid) return fail("Torn didn't say who this key belongs to.", 502);
  const job = prof.job || {};
  const cid = num(job.company_id) || null;
  const director = !!cid && /director/i.test(String(job.job || job.position || ""));
  const now = Date.now();
  // A PLAYER WHO ISN'T A DIRECTOR (user, Dec 15 2026: "Non-Directors should be able to login, but no data should be
  // shown unless its shared with them."; before that, Dec 14, only players something was shared with could sign in).
  // The key only proves who they are ("5. Only used for verifying who they are."): it is NOT stored, nothing is
  // collected with it, and the session (key_state 'viewer') can read only the companies shared with them - none
  // until a director shares one.
  if (!director) {
    await env.DB.prepare(`INSERT INTO users (pid, name, key_sealed, key_state, key_err, key_level, company_id, company_name, company_type, director, created, last_login)
        VALUES (?1, ?2, NULL, 'viewer', NULL, NULL, NULL, NULL, NULL, 0, ?3, ?3)
        ON CONFLICT(pid) DO UPDATE SET name = ?2, key_sealed = NULL, key_state = 'viewer', key_err = NULL, key_level = NULL,
          company_id = NULL, company_name = NULL, company_type = NULL, director = 0, last_login = ?3`)
      .bind(pid, String(prof.name || ""), now).run();
    await env.DB.prepare("UPDATE shares SET viewer_name = ? WHERE viewer_pid = ?").bind(String(prof.name || ""), pid).run();
    const v = await env.DB.prepare("SELECT * FROM users WHERE pid = ?").bind(pid).first();
    const session = await makeSession(env, pid);
    return json({ok: true, session, me: publicUser(v), shared: await sharedWith(env, pid), day: hubDay()}, 200, {"Set-Cookie": setCookie(session, SESSION_DAYS * 86400)});
  }
  await env.DB.prepare(`INSERT INTO users (pid, name, key_sealed, key_state, key_err, key_level, company_id, company_name, company_type, director, created, last_login)
      VALUES (?1, ?2, ?3, 'ok', NULL, ?4, ?5, ?6, ?7, ?8, ?9, ?9)
      ON CONFLICT(pid) DO UPDATE SET name = ?2, key_sealed = ?3, key_state = 'ok', key_err = NULL, key_level = ?4,
        company_id = ?5, company_name = ?6, company_type = ?7, director = ?8, last_login = ?9`)
    .bind(pid, String(prof.name || ""), await sealKey(env, key), info ? num(info.access_level) : null,
          cid, cid ? String(job.company_name || "") : null, cid ? num(job.company_type) : null, director ? 1 : 0, now).run();
  const u = await env.DB.prepare("SELECT * FROM users WHERE pid = ?").bind(pid).first();
  ctx.waitUntil(hrmFromCompleted(env, u, completedCourses(prof), key).catch(() => {}));   // Dec 25 2026: BUS2110 from the sign-in read
  // start collecting straight away instead of waiting for 19:00 (only what today is still missing)
  ctx.waitUntil(collectFor(env, u, "signin").catch(() => {}));
  const session = await makeSession(env, pid);
  return json({ok: true, session, me: publicUser(u), day: hubDay()}, 200, {"Set-Cookie": setCookie(session, SESSION_DAYS * 86400)});
}

// =====================================================================================================
// COLLECTING
// =====================================================================================================
// A key Torn refused: remember why, stop using it. The player sees it in the script and signs in again.
async function keyFailed(env, u, e) {
  if (!KEY_DEAD.has(e.code)) return false;
  await env.DB.prepare("UPDATE users SET key_state = 'bad', key_err = ? WHERE pid = ?").bind(String(e.message).slice(0, 200), u.pid).run();
  return true;
}

// A failed company read is remembered (users.pull_err / pull_err_at) for the collection warning; a good one clears it.
// DAY SUMMARY (Dec 11 2026, the Hub's own data pages - user: "Data should be viewable on the HUB.", chose the
// dashboard layout B). The headline figures of one stored day, worked out once and kept in company_day.summary so the
// pages never re-read whole records. Collected days hold Torn's raw answer; imported days hold the Company Console's
// snapshot ({console: …}). Net profit = daily income - the day's wages - the advertising budget (the script's sum).
// Dec 15 2026 (Stock tab): the summary also carries the day's stock snapshot (stockOf) and is marked sv:2. Older
// summaries (no sv:2) are summarised again by backfillSummaries, a few per request.
const SUMMARY_V = 3;   // 3 (Dec 15 2026): + totEff, the staff's total effectiveness (production measurement)
function summarize(d) {
  if (!d || typeof d !== "object") return null;
  if (d.console) {
    const c = d.console, inc = num(c.dailyIncome), wages = num(c.wages), ads = num(c.adBudget);
    return {sv: SUMMARY_V, income: inc, customers: num(c.dailyCustomers), weekly: num(c.weeklyIncome), rating: num(c.rating), wages, ads,
      profit: num(c.netProfit) ?? (inc !== null ? inc - (wages || 0) - (ads || 0) : null),
      pop: num(c.popularity), eff: num(c.efficiency), avgEff: num(c.avgEff), staff: num(c.employees), totEff: num(c.totalEff), stock: stockOf(d)};
  }
  const co = d.company || {}, de = d.company_detailed || {}, em = d.company_employees || {};
  const list = Object.values(em).filter(e => e && typeof e === "object");
  const wages = list.reduce((t, e) => t + (num(e.wage) || 0), 0), ads = num(de.advertising_budget) || 0, inc = num(co.daily_income);
  const effs = list.map(e => num(e.effectiveness && e.effectiveness.total)).filter(v => v !== null);
  return {sv: SUMMARY_V, income: inc, customers: num(co.daily_customers), weekly: num(co.weekly_income), rating: num(co.rating), wages, ads,
    profit: inc !== null ? inc - wages - ads : null, pop: num(de.popularity), eff: num(de.efficiency),
    avgEff: effs.length ? Math.round(effs.reduce((a, b) => a + b, 0) / effs.length) : null,
    totEff: effs.length ? effs.reduce((a, b) => a + b, 0) : null,
    staff: num(co.employees_hired), cap: num(co.employees_capacity), funds: num(de.company_funds), trains: num(de.trains_available),
    stock: stockOf(d)};
}

// =====================================================================================================
// STOCK (Dec 15 2026; user moved from a Private Security Firm to a Mining Corporation, which makes and sells its
// product. Asked for: "A. Stock tab, build it into the HUB and Script. B. Yes [stock trends in History]. C. Yes [price
// testing]. D. Yes [alerts: storage over a chosen level, a sell-out]."). Everything comes from the daily record the
// Hub already reads (company selection `stock` + `detailed.upgrades`) - no extra Torn calls.
//   stockOf(record)   -> {items: [{name, price, rrp, cost, in, ord, sold, worth, made}], space, size} | null
//   stockAnalysis(rows, opts) -> per-day figures, the latest position, price groups, weeks and alerts
// "Made" for a day = stock now - stock at the previous day's read + sold today (Torn doesn't report production; when
// a record carries created_amount that is used instead). It needs the previous calendar day stored, else it is blank.
// For a company that buys stock the same sum is what arrived from orders.
// =====================================================================================================
function stockOf(d) {
  const items = []; let up = {};
  if (d.console) {
    (Array.isArray(d.console.stock) ? d.console.stock : []).forEach(x => x && items.push({name: String(x.name || "?"), price: num(x.price), rrp: num(x.rrp),
      cost: num(x.cost), in: num(x.inStock), ord: num(x.onOrder), sold: num(x.sold), worth: num(x.soldWorth), made: null}));
    up = d.console.upgrades || {};
  } else {
    const st = d.company_stock || {};
    Object.keys(st).forEach(k => { const x = st[k] || {};
      items.push({name: String(x.name || k), price: num(x.price), rrp: num(x.rrp), cost: num(x.cost), in: num(x.in_stock), ord: num(x.on_order),
        sold: num(x.sold_amount), worth: num(x.sold_worth), made: num(x.created_amount)}); });
    up = (d.company_detailed && d.company_detailed.upgrades) || {};
  }
  const space = num(up.storage_space), size = up.storage_size ? String(up.storage_size) : null;
  return items.length || space ? {items, space, size} : null;
}
// Dec 15 2026 ("Entries need to be made dynamic for all company types."): the unit comes from the product's name
// ("Salt (ton)" -> "t", "(lb)" -> "lb"); a name without one is counted in plain numbers. A product with no buy cost is
// "Made" (made by the staff, or a service); one bought from suppliers is "Received" (what arrived from orders).
function unitOf(name) {
  const m = /\(([^)]+)\)\s*$/.exec(String(name || "")); if (!m) return "";
  const w = m[1].trim().toLowerCase();
  return /^(ton|tons|tonne|tonnes)$/.test(w) ? "t" : w.length <= 6 ? w : "";
}
const dayGap = (a, b) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 864e5);
const addDays = (k, n) => new Date(Date.parse(k + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const weekEndOf = k => { const g = new Date(k + "T12:00:00Z").getUTCDay(); return new Date(Date.parse(k + "T12:00:00Z") + ((7 - g) % 7) * 864e5).toISOString().slice(0, 10); };
const avgOf = a => { const x = a.filter(v => v != null); return x.length ? x.reduce((s, v) => s + v, 0) / x.length : null; };
const STOCK_FULL = 0.99;   // a read at 99%+ of storage counts as "full" (production past the cap is held back)
// rows: oldest first, [{day, source, customers, income, stock}]. opts: {level (alert %, default 90), storageAlert, soldOutAlert}
// =====================================================================================================
// LAB (Dec 26 2026). User: "I want to measure some things for the Production Rates and Sales Rates. In a mining
// corporation, Mill Operators produce salt, which is then sold by Sales Executives. Production Foreman I assume
// increases the production of Mill Operators. Secretary assists Sales Executives, Site Managers and Production
// Foremans. ... None of this should be used in any decisions yet, I want to measure and experiment with potential
// outcomes before actually implementing any systems based on these estimates." Then: "Yes build this lab tab. The HUB
// should detect role changes from the daily rosters automatically."
// MEASUREMENT ONLY: nothing in the Hub or the script reads these numbers. op lab (director only, no Torn calls) works
// from the stored daily records:
//   - each day's roster (role + effectiveness per employee, Torn's secretary `value` when there is one), summed per role
//   - stock made (Torn's created_amount), sold, price against RRP, customers, popularity, advertising, storage fill
//   - roster changes found by comparing each day's roster with the day before (moved / joined / left). A day whose
//     roster differs from the day before, or whose day before isn't stored, is "mixed": the change happened somewhere
//     inside that report day, so it is left out of every fit. Storage-full days are left out of production; sold-out days
//     are left out of sales (a sold-out day shows the stock, not the demand) and only checked afterwards ("demand at least").
//   - competing models, each judged by leaving one clean day out at a time and predicting it from the others: the
//     typical miss (median, in % and in units) is that model's accuracy. Models with more terms than the clean days
//     support are not fitted.
// =====================================================================================================
const LAB_DAYS = 120;
function labSolve(X, y) {   // least squares without an intercept term (columns of X), by the normal equations
  const k = X[0].length, A = Array.from({length: k}, () => new Array(k + 1).fill(0));
  X.forEach((row, i) => { for (let a = 0; a < k; a++) { for (let c = 0; c < k; c++) A[a][c] += row[a] * row[c]; A[a][k] += row[a] * y[i]; } });
  for (let c = 0; c < k; c++) {
    let piv = c; for (let r = c + 1; r < k; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    if (Math.abs(A[piv][c]) < 1e-12) return null;
    [A[c], A[piv]] = [A[piv], A[c]];
    for (let r = 0; r < k; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let q = c; q <= k; q++) A[r][q] -= f * A[c][q]; }
  }
  return A.map((r, i) => r[k] / r[i]);
}
const labMedian = a => { const s = a.slice().sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
function labCorr(a, b) {
  const n = a.length; if (n < 3) return null;
  const ma = a.reduce((t, v) => t + v, 0) / n, mb = b.reduce((t, v) => t + v, 0) / n;
  let sab = 0, saa = 0, sbb = 0; for (let i = 0; i < n; i++) { sab += (a[i] - ma) * (b[i] - mb); saa += (a[i] - ma) ** 2; sbb += (b[i] - mb) ** 2; }
  return saa && sbb ? sab / Math.sqrt(saa * sbb) : null;
}
// one model: rows [{day, y, x: [...]}] -> {params, miss (median |%|), missUnits, n, preds, warn} | {n, need}
function labFit(rows, terms) {
  const n = rows.length, k = terms;
  if (n < k + 3) return {n, need: k + 3 - n};
  const full = labSolve(rows.map(r => r.x), rows.map(r => r.y));
  if (!full) return {n, warn: "these terms move exactly together in the stored days - they can't be told apart yet"};
  const preds = rows.map((r, i) => {
    const o = rows.filter((_, j) => j !== i), c = labSolve(o.map(q => q.x), o.map(q => q.y));
    const p = c ? r.x.reduce((t, v, j) => t + v * c[j], 0) : null;
    return {day: r.day, actual: r.y, pred: p, miss: p == null || !r.y ? null : (p - r.y) / r.y};
  });
  const ms = preds.filter(p => p.miss != null);
  let warn = null;
  for (let a = 0; a < k && !warn; a++) for (let b = a + 1; b < k && !warn; b++) {
    const r = labCorr(rows.map(q => q.x[a]), rows.map(q => q.x[b]));
    if (r != null && Math.abs(r) > 0.95) warn = "two of its terms rose and fell together on almost every day (r " + r.toFixed(2) + ") - their separate effects aren't reliable yet";
  }
  return {n, params: full, miss: labMedian(ms.map(p => Math.abs(p.miss))), missUnits: labMedian(ms.map(p => Math.abs(p.pred - p.actual))), preds, warn};
}
function labAnalysis(recs) {
  // recs: oldest first [{day, d}] with d = the parsed daily record
  const days = [], changes = [];
  let prev = null;
  recs.forEach(({day, d}) => {
    if (!d || d.console || !d.company_employees) { prev = null; return; }
    const roster = {};
    Object.entries(d.company_employees).forEach(([id, e]) => { if (!e || typeof e !== "object") return;
      roster[id] = {name: String(e.name || id), pos: String(e.position || "?"), eff: num(e.effectiveness && e.effectiveness.total) || 0, value: num(e.value)}; });
    const roles = {};
    Object.values(roster).forEach(e => { const r = roles[e.pos] || (roles[e.pos] = {n: 0, eff: 0, value: null}); r.n++; r.eff += e.eff; if (e.value != null) r.value = (r.value || 0) + e.value; });
    const co = d.company || {}, de = d.company_detailed || {}, st = stockOf(d);
    const it = st && st.items && st.items[0] ? st.items[0] : null;   // the company's (first) product
    const ch = [];
    const consecutive = prev && dayGap(prev.day, day) === 1;
    if (consecutive) {
      Object.entries(roster).forEach(([id, e]) => { const p = prev.roster[id];
        if (!p) ch.push({kind: "joined", name: e.name, to: e.pos}); else if (p.pos !== e.pos) ch.push({kind: "moved", name: e.name, from: p.pos, to: e.pos}); });
      Object.entries(prev.roster).forEach(([id, p]) => { if (!roster[id]) ch.push({kind: "left", name: p.name, from: p.pos}); });
    }
    ch.forEach(c => changes.push(Object.assign({day, after: prev.day}, c)));
    const fill = st && st.space ? (st.items.reduce((t, x) => t + (x.in || 0), 0)) / st.space : null;
    days.push({day, roster, roles, mixed: !consecutive || ch.length > 0, why: !prev ? "first stored day" : !consecutive ? "the day before isn't stored" : ch.length ? "roster changed" : null,
      made: it ? it.made : null, sold: it ? it.sold : null, left: it ? it.in : null, price: it ? it.price : null, rrp: it ? it.rrp : null,
      product: it ? it.name : null, out: !!(it && it.in === 0 && it.sold > 0), full: fill != null && fill >= STOCK_FULL,
      customers: num(co.daily_customers), pop: num(de.popularity), ad: num(de.advertising_budget), totEff: Object.values(roster).reduce((t, e) => t + e.eff, 0)});
    prev = {day, roster};
  });
  const roleNames = [...new Set(days.flatMap(x => Object.keys(x.roles)))].sort();
  const E = (x, r) => (x.roles[r] ? x.roles[r].eff : 0);
  const rank = list => list.filter(m => m.fit && m.fit.miss != null).sort((a, b) => a.fit.miss - b.fit.miss);
  // ---- production: clean days with Made known and storage not full
  const P = days.filter(x => !x.mixed && x.made != null && x.made > 0 && !x.full);
  const pm = [];
  pm.push({name: "Everyone's effectiveness", formula: "made = rate × total effectiveness", terms: ["rate per 100 effectiveness"], fit: labFit(P.map(x => ({day: x.day, y: x.made, x: [x.totEff / 100]})), 1)});
  roleNames.forEach(R => { if (P.some(x => E(x, R) > 0)) pm.push({name: R + " only", role: R, formula: "made = rate × " + R + " effectiveness", terms: ["rate per 100 effectiveness"],
    fit: labFit(P.map(x => ({day: x.day, y: x.made, x: [E(x, R) / 100]})), 1)}); });
  const bestP = rank(pm.filter(m => m.role))[0];
  if (bestP) {
    const R = bestP.role;
    roleNames.filter(B => B !== R && P.some(x => E(x, B) > 0)).forEach(B => pm.push({name: R + " × " + B, role: R, boost: B,
      formula: "made = rate × " + R + " eff × (1 + strength × " + B + " eff / 100)", terms: ["rate per 100 effectiveness", "strength"], ratio: true,
      fit: labFit(P.map(x => ({day: x.day, y: x.made, x: [E(x, R) / 100, E(x, R) / 100 * E(x, B) / 100]})), 2)}));
    const bestB = rank(pm.filter(m => m.boost))[0];
    if (bestB) roleNames.filter(C => C !== R && C !== bestB.boost && P.some(x => E(x, C) > 0)).forEach(C => pm.push({name: R + " × " + bestB.boost + " + " + C, role: R, boost: bestB.boost, boost2: C,
      formula: "made = rate × " + R + " eff × (1 + s1 × " + bestB.boost + " eff / 100 + s2 × " + C + " eff / 100)", terms: ["rate per 100 effectiveness", "strength s1", "strength s2"], ratio: true,
      fit: labFit(P.map(x => ({day: x.day, y: x.made, x: [E(x, R) / 100, E(x, R) / 100 * E(x, bestB.boost) / 100, E(x, R) / 100 * E(x, C) / 100]})), 3)}));
  }
  // ---- sales: clean days that didn't sell out, with customers
  const S = days.filter(x => !x.mixed && !x.out && x.sold != null && x.customers > 0);
  const sm = [];
  sm.push({name: "Customers only", formula: "sold = units per customer × customers", terms: ["units per customer"], fit: labFit(S.map(x => ({day: x.day, y: x.sold, x: [x.customers]})), 1)});
  if (S.some(x => x.rrp)) sm.push({name: "Customers + price", formula: "sold = customers × (a + b × price as % of RRP / 100)", terms: ["a", "b"],
    fit: labFit(S.filter(x => x.rrp).map(x => ({day: x.day, y: x.sold, x: [x.customers, x.customers * x.price / x.rrp]})), 2)});
  roleNames.forEach(R => { if (S.some(x => E(x, R) > 0)) sm.push({name: "Customers × " + R, role: R, formula: "sold = rate × customers × " + R + " eff / 100", terms: ["units per customer per 100 effectiveness"],
    fit: labFit(S.map(x => ({day: x.day, y: x.sold, x: [x.customers * E(x, R) / 100]})), 1)}); });
  const bestS = rank(sm.filter(m => m.role))[0];
  if (bestS) roleNames.filter(B => B !== bestS.role && S.some(x => E(x, B) > 0)).forEach(B => sm.push({name: "Customers × " + bestS.role + " × " + B, role: bestS.role, boost: B,
    formula: "sold = rate × customers × " + bestS.role + " eff × (1 + strength × " + B + " eff / 100)", terms: ["rate", "strength"], ratio: true,
    fit: labFit(S.map(x => ({day: x.day, y: x.sold, x: [x.customers * E(x, bestS.role) / 100, x.customers * E(x, bestS.role) / 100 * E(x, B) / 100]})), 2)}));
  // ---- customers: popularity and advertising (every stored day with customers - staff changes don't stop customers)
  const C = days.filter(x => x.customers != null && x.pop != null);
  const cm = [{name: "Popularity", formula: "customers = a + b × popularity", terms: ["a", "b"], fit: labFit(C.map(x => ({day: x.day, y: x.customers, x: [1, x.pop]})), 2)}];
  if (C.some(x => x.ad)) cm.push({name: "Popularity + advertising", formula: "customers = a + b × popularity + c × advertising ($m)", terms: ["a", "b", "c"], fit: labFit(C.map(x => ({day: x.day, y: x.customers, x: [1, x.pop, (x.ad || 0) / 1e6]})), 3)});
  // the sold-out days, checked against the best sales model afterwards ("demand at least what sold")
  const winS = rank(sm)[0];
  let censored = null;
  if (winS && winS.fit.params) {
    const xs = x => winS.name === "Customers only" ? [x.customers] : winS.name === "Customers + price" ? [x.customers, x.customers * x.price / x.rrp]
      : winS.boost ? [x.customers * E(x, winS.role) / 100, x.customers * E(x, winS.role) / 100 * E(x, winS.boost) / 100] : [x.customers * E(x, winS.role) / 100];
    const outs = days.filter(x => !x.mixed && x.out && x.customers > 0 && (winS.name !== "Customers + price" || x.rrp));
    const ok = outs.filter(x => xs(x).reduce((t, v, j) => t + v * winS.fit.params[j], 0) >= x.sold);
    censored = {days: outs.length, consistent: ok.length};
  }
  const pack = list => list.map(m => ({name: m.name, formula: m.formula, terms: m.terms, ratio: !!m.ratio, n: m.fit.n, need: m.fit.need || 0, warn: m.fit.warn || null,
    miss: m.fit.miss ?? null, missUnits: m.fit.missUnits ?? null,
    params: m.fit.params ? (m.ratio ? m.fit.params.map((v, i) => i === 0 ? v : v / m.fit.params[0]) : m.fit.params) : null,
    preds: m.fit.preds || null}));
  return {
    days: days.slice().reverse().map(x => ({day: x.day, mixed: x.mixed, why: x.why, made: x.made, sold: x.sold, left: x.left, price: x.price, rrp: x.rrp, product: x.product,
      out: x.out, full: x.full, customers: x.customers, pop: x.pop, ad: x.ad, totEff: x.totEff, roles: x.roles})),
    roles: roleNames, changes: changes.reverse(),
    counts: {days: days.length, prodDays: P.length, salesDays: S.length, outDays: days.filter(x => x.out).length, mixedDays: days.filter(x => x.mixed).length},
    production: pack(pm), sales: pack(sm), customers: pack(cm), censored};
}

// least squares y = a + b*x, with R^2
function linFit(pts) {
  const n = pts.length; if (n < 2) return null;
  const mx = pts.reduce((t, p) => t + p.x, 0) / n, my = pts.reduce((t, p) => t + p.y, 0) / n;
  let sxx = 0, sxy = 0, syy = 0; pts.forEach(p => { sxx += (p.x - mx) ** 2; sxy += (p.x - mx) * (p.y - my); syy += (p.y - my) ** 2; });
  if (!sxx) return null;
  const b = sxy / sxx, a = my - b * mx, r2 = syy ? (sxy * sxy) / (sxx * syy) : 0;
  return {a, b, r2, r: syy ? sxy / Math.sqrt(sxx * syy) : 0};
}
const roundPrice = v => v >= 20000 ? Math.round(v / 100) * 100 : v >= 1000 ? Math.round(v / 50) * 50 : Math.round(v);
// SUGGESTED PRICE. Sold per day against price, from the days that didn't sell out (a sold-out day hides demand):
//   demand = a + b*price  ->  the price that earns most per day is (b*cost - a) / (2b) (cost 0 for made stock);
//   for made stock, if that price would sell more than is made a day, the price that sells what is made is used.
// The suggestion stays within 10% of the prices actually tried. Confidence: high = 3+ prices, 10+ days, R^2 >= 0.6;
// medium = 2+ prices, 6+ days, R^2 >= 0.3; else low. With too little to fit, a test plan: a price 5% up (selling out /
// stock running down) or 5% down (stock building), for 3 days.
function suggestPrice(p, days, now) {
  const pts = days.filter(d => d.items[p.name] && d.items[p.name].price != null && d.items[p.name].sold != null && !d.items[p.name].out)
    .map(d => ({x: d.items[p.name].price, y: d.items[p.name].sold}));
  const prices = [...new Set(pts.map(q => q.x))], cur = p.price;
  const recent = days.slice(-7).filter(d => d.items[p.name]);
  const outRecent = recent.filter(d => d.items[p.name].out).length;
  const supply = p.producer ? p.madeAvg : null, cost = p.cost > 0 ? p.cost : 0;
  const test = why => {
    if (cur == null) return null;
    const up = outRecent > 0 || (now && now.net != null && now.net < 0);
    const down = !up && now && now.net != null && now.net > 0;
    const tp = roundPrice(cur * (down ? 0.95 : 1.05));
    return {price: tp, days: 3, why: why + " " + (up ? "It sold out or stock is running down, so try a higher price." : down ? "Stock is building, so try a lower price to sell more." : "Try a slightly higher price.")};
  };
  const f = prices.length >= 2 && pts.length >= 4 ? linFit(pts) : null;
  if (!f || f.b >= 0) {
    const why = prices.length < 2 ? "Only one price has been tried" + (pts.length ? " (" + pts.length + " usable day" + (pts.length === 1 ? "" : "s") + ")." : ".")
      : pts.length < 4 ? "Too few usable days (" + pts.length + ") to compare prices." : "Sales didn't fall as the price rose, so there's no pattern yet.";
    return {kind: "test", days: pts.length, prices: prices.length, confidence: null, test: test(why)};
  }
  const lo = Math.min(...prices), hi = Math.max(...prices);
  let best = (f.b * cost - f.a) / (2 * f.b), bound = false;
  if (supply != null && supply > 0 && f.a + f.b * best > supply) { best = Math.max(best, (supply - f.a) / f.b); bound = true; }   // sell what is made
  const clamped = Math.min(hi * 1.1, Math.max(lo * 0.9, best));
  const price = roundPrice(clamped);
  let sold = Math.max(0, f.a + f.b * price); if (supply != null && supply > 0) sold = Math.min(sold, supply);
  const conf = prices.length >= 3 && pts.length >= 10 && f.r2 >= 0.6 ? "high" : pts.length >= 6 && f.r2 >= 0.3 ? "medium" : "low";
  const why = "Fitted on " + pts.length + " days at " + prices.length + " prices (R² " + (Math.round(f.r2 * 100) / 100) + ")" +
    (clamped !== best ? "; kept within 10% of the prices tried." : ".") +
    (bound ? " At lower prices more would sell than the " + Math.round(supply).toLocaleString("en-US") + (p.unit ? " " + p.unit : "") + " made a day (the extra came out of stock), so this is about the price that sells what is made." : "");
  return {kind: "fit", price, sold: Math.round(sold), worth: Math.round(sold * price), profit: cost ? Math.round(sold * (price - cost)) : null, confidence: conf,
    r2: Math.round(f.r2 * 100) / 100, days: pts.length, prices: prices.length, why, current: cur,
    test: conf === "low" ? test("The fit is weak so far.") : null};
}
function productionMeasure(days, names) {
  const pts = days.map(d => { const ms = names.map(n => d.items[n] && d.items[n].made); if (ms.some(v => v == null) || !(d.totEff > 0)) return null;
    const made = ms.reduce((a, b) => a + b, 0); return {day: d.day, made, eff: d.totEff, per100: Math.round(made / d.totEff * 1000) / 10}; }).filter(Boolean);
  if (!pts.length) return {n: 0, days: []};
  const v = pts.map(q => q.per100), f = pts.length >= 5 ? linFit(pts.map(q => ({x: q.eff, y: q.made}))) : null;
  return {n: pts.length, avg: Math.round(avgOf(v) * 10) / 10, min: Math.min(...v), max: Math.max(...v), r: f ? Math.round(f.r * 100) / 100 : null,
    avgEff: Math.round(avgOf(pts.map(q => q.eff))), days: pts.slice(-30).reverse()};
}
// Torn's storage steps and what each costs, as a % of the company type's start-up cost (Torn wiki, Company page);
// the last step needs a Bachelor of Commerce.
const STORAGE_STEPS = ["Small room", "Standard room", "Large room", "Huge room", "Warehouse", "Large warehouse", "Huge warehouse"];
const STORAGE_PCT = [0, 5, 10, 15, 20, 25, 30];
// Dec 20 2026 (Break even): the other upgrades, as a % of the start-up cost (Torn wiki, Company page). Company size steps
// are 125% / 150% / ... / 250% of the starting size (the last two need BUS3130); staff rooms in order.
const BE_SIZE_PCT = [0, 10, 20, 30, 40, 50, 60];
const BE_STAFF = ["No staff room", "Small staff room", "Standard staff room", "Large staff room", "Very large staff room", "Huge staff room", "Colossal staff room"];
const BE_STAFF_PCT = [0, 2.5, 5, 7.5, 10, 12.5, 15];
// the break-even factors and their defaults: everything counted except the sell-back value; 7-day average
function beDefaults() { return {on: {startup: true, size: true, staff: true, storage: true, items: true, net: true, prehub: true, resale: false}, bought: null, prehub: 0, items: [], avg: 7}; }
function storagePayback(days, products, names, now, o, allMade) {
  const size = now && now.size, i = size ? STORAGE_STEPS.findIndex(x => x.toLowerCase() === String(size).toLowerCase()) : -1;
  const next = i >= 0 && i < STORAGE_STEPS.length - 1 ? STORAGE_STEPS[i + 1] : null;
  const cost = next && o.startupCost ? Math.round(o.startupCost * STORAGE_PCT[i + 1] / 100) : null;
  const win = days.slice(-30), full = win.filter(d => d.full);
  const out = {size: size || null, next, cost, degree: next === "Huge warehouse", window: win.length, fullDays: full.length, held: null, heldValue: null, payback: null, note: ""};
  if (!size) { out.note = "Storage size isn't in the records."; return out; }
  if (i === STORAGE_STEPS.length - 1) { out.note = "Storage is at the largest size."; return out; }
  if (!allMade) { out.note = full.length ? "Storage was full on " + full.length + " of the last " + win.length + " days. For bought stock this limits how much you can order at once." : "Storage wasn't full on any of the last " + win.length + " days."; return out; }
  if (!full.length) { out.note = "Storage wasn't full on any of the last " + win.length + " days, so a bigger room wouldn't add sales yet."; return out; }
  const madeOf = d => { const ms = names.map(n => d.items[n] && d.items[n].made); return ms.some(v => v == null) ? null : ms.reduce((a, b) => a + b, 0); };
  const base = avgOf(win.filter(d => !d.full).map(madeOf));
  const lost = full.map(d => { const m = madeOf(d); return base == null || m == null ? null : Math.max(0, base - m); }).filter(v => v != null);
  if (base == null || !lost.length) { out.note = "Storage was full on " + full.length + " of the last " + win.length + " days; there isn't enough made data yet to say how much was held back."; return out; }
  const held = lost.reduce((a, b) => a + b, 0) / lost.length;   // per full day
  const price = avgOf(products.map(p => p.avgPrice).filter(v => v != null)) || avgOf(products.map(p => p.price).filter(v => v != null)) || 0;
  const perDay = held * full.length / win.length * price;          // averaged over the whole window
  out.held = Math.round(held); out.heldValue = Math.round(perDay);
  out.payback = cost && perDay > 0 ? Math.round(cost / perDay) : null;
  out.note = "On full days about " + Math.round(held) + " less was made than on other days. At the average sale price that is about $" + Math.round(perDay).toLocaleString("en-US") + " a day over the last " + win.length + " days.";
  return out;
}
function stockAnalysis(rows, opts) {
  const o = Object.assign({level: 90, storageAlert: true, soldOutAlert: true}, opts || {});
  const names = [];
  rows.forEach(r => ((r.stock && r.stock.items) || []).forEach(i => { if (!names.includes(i.name)) names.push(i.name); }));
  const days = []; let prev = null;
  for (const r of rows) {
    const st = r.stock;
    if (!st || !st.items) { prev = null; continue; }
    const back = prev && dayGap(prev.day, r.day) === 1 ? prev.stock : null;
    const items = {}; let used = 0;
    st.items.forEach(i => {
      used += (i.in || 0) + (i.ord || 0);
      const p = back ? back.items.find(x => x.name === i.name) : null;
      let made = i.made != null ? i.made : (p && i.in != null && p.in != null && i.sold != null) ? i.in - p.in + i.sold : null;
      if (made != null && made < 0) made = null;   // a stock change the sum can't explain (e.g. a manual adjustment)
      items[i.name] = {price: i.price, rrp: i.rrp, cost: i.cost, in: i.in, ord: i.ord, sold: i.sold, worth: i.worth, made,
        avg: i.sold > 0 && i.worth != null ? Math.round(i.worth / i.sold) : null,
        rrpPct: i.rrp > 0 && i.price != null ? Math.round((i.price / i.rrp) * 1000) / 10 : null,
        out: i.in === 0 && (i.sold || 0) > 0};
    });
    const fill = st.space > 0 ? used / st.space : null;
    days.push({day: r.day, source: r.source || null, customers: r.customers ?? null, income: r.income ?? null, totEff: r.totEff ?? null, space: st.space, size: st.size,
      used, fill: fill == null ? null : Math.round(fill * 1000) / 10, full: fill != null && fill >= STOCK_FULL,
      out: names.filter(n => items[n] && items[n].out), items});
    prev = {day: r.day, stock: st};
  }
  const last = days[days.length - 1] || null, recent = days.slice(-7);
  // per product: 7-day averages, and price groups (C: "price testing")
  const products = names.map(n => {
    const ds = days.filter(d => d.items[n]), rec = recent.filter(d => d.items[n]);
    const madeAvg = avgOf(rec.map(d => d.items[n].made)), soldAvg = avgOf(rec.map(d => d.items[n].sold)), worthAvg = avgOf(rec.map(d => d.items[n].worth));
    const g = {};
    ds.forEach(d => { const it = d.items[n]; if (it.price == null || it.sold == null) return;
      const x = g[it.price] || (g[it.price] = {price: it.price, rrpPct: it.rrpPct, days: 0, clean: 0, sold: 0, worth: 0, cust: 0, custN: 0, outDays: 0, fullDays: 0, first: d.day, last: d.day});
      x.days++; x.last = d.day; if (it.out) x.outDays++; if (d.full) x.fullDays++;
      // a sold-out day hides how many more would have sold, so the averages use the other days (all days if none)
      x._all = x._all || []; x._all.push({sold: it.sold, worth: it.worth || 0, cust: d.customers, out: it.out}); });
    const groups = Object.values(g).map(x => {
      const use = x._all.filter(v => !v.out).length ? x._all.filter(v => !v.out) : x._all;
      const r = {price: x.price, rrpPct: x.rrpPct, days: x.days, used: use.length, outDays: x.outDays, fullDays: x.fullDays, first: x.first, last: x.last,
        soldAvg: Math.round(avgOf(use.map(v => v.sold))), worthAvg: Math.round(avgOf(use.map(v => v.worth))),
        custAvg: avgOf(use.map(v => v.cust)) == null ? null : Math.round(avgOf(use.map(v => v.cust)))};
      return r; }).sort((a, b) => a.price - b.price);
    const cand = groups.filter(x => x.used >= 2);
    const best = cand.length > 1 ? cand.reduce((a, b) => b.worthAvg > a.worthAvg ? b : a) : null;   // needs two prices with 2+ usable days
    const li = last && last.items[n];
    return {name: n, price: li ? li.price : null, rrp: li ? li.rrp : null, rrpPct: li ? li.rrpPct : null, cost: li ? li.cost : null, in: li ? li.in : null,
      ord: li ? li.ord : null, producer: li ? !(li.cost > 0) : null, unit: unitOf(n),
      madeAvg: madeAvg == null ? null : Math.round(madeAvg), soldAvg: soldAvg == null ? null : Math.round(soldAvg), worthAvg: worthAvg == null ? null : Math.round(worthAvg),
      avgPrice: (() => { const s = rec.reduce((t, d) => t + (d.items[n].sold || 0), 0), w = rec.reduce((t, d) => t + (d.items[n].worth || 0), 0); return s > 0 ? Math.round(w / s) : null; })(),
      outDays: ds.filter(d => d.items[n].out).length, groups, best: best ? best.price : null};
  });
  // the stock position at the latest read: storage, and when it fills or runs out at the last 7 days' pace
  let now = null;
  if (last) {
    const madeT = avgOf(recent.map(d => { const v = names.map(n => d.items[n] && d.items[n].made); return v.some(x => x == null) ? null : v.reduce((a, b) => a + b, 0); }));
    const soldT = avgOf(recent.map(d => names.reduce((t, n) => t + ((d.items[n] && d.items[n].sold) || 0), 0)));
    const net = madeT != null && soldT != null ? madeT - soldT : null;
    const free = last.space > 0 ? Math.max(0, last.space - last.used) : null;
    now = {day: last.day, used: last.used, space: last.space, size: last.size, fill: last.fill, full: last.full, free,
      madeAvg: madeT == null ? null : Math.round(madeT), soldAvg: soldT == null ? null : Math.round(soldT), net: net == null ? null : Math.round(net),
      daysToFull: last.full ? 0 : free != null && net > 0 ? Math.round(free / net * 10) / 10 : null,
      daysLeft: net != null && net < 0 && last.used > 0 ? Math.round(last.used / -net * 10) / 10 : null,
      basis: recent.length, fullDays: recent.filter(d => d.full).length, outDays: recent.filter(d => d.out.length).length,
      customers: last.customers ?? null, custAvg: avgOf(recent.map(d => d.customers)) == null ? null : Math.round(avgOf(recent.map(d => d.customers)))};
  }
  // weeks (Monday to Sunday, the History weeks): made, sold, money from sales, stock at the end, sold-out and full days
  const wk = {};
  days.forEach(d => { const k = weekEndOf(d.day), w = wk[k] || (wk[k] = {week: k, days: 0, made: 0, madeDays: 0, sold: 0, worth: 0, end: null, outDays: 0, fullDays: 0, customers: 0, custDays: 0});
    // Dec 15 2026: "Add customers into the tracking." - customers summed per week (and averaged per price / 7 days)
    w.days++; if (d.customers != null) { w.customers += d.customers; w.custDays++; } if (d.out.length) w.outDays++; if (d.full) w.fullDays++;
    let mAll = true, m = 0; names.forEach(n => { const it = d.items[n]; if (!it) return; w.sold += it.sold || 0; w.worth += it.worth || 0; if (it.made == null) mAll = false; else m += it.made; });
    if (mAll) { w.made += m; w.madeDays++; } w.end = d.used; });
  const weeks = Object.values(wk).sort((a, b) => b.week < a.week ? -1 : 1);
  // the common unit (blank when products differ) and what stock coming in is called
  const units = [...new Set(products.map(p => p.unit))], unit = units.length === 1 ? units[0] : "";
  const allMade = products.every(p => p.producer !== false), allBought = products.length > 0 && products.every(p => p.producer === false);
  const madeLabel = allMade ? "Made" : allBought ? "Received" : "Made / received";
  // D: alerts from the latest read
  const alerts = [];
  if (last && o.storageAlert && last.fill != null && last.fill >= o.level)
    alerts.push({kind: "storage", day: last.day, text: "Storage is " + last.fill + "% full" + (last.full ? (allMade ? " - anything made past the cap is held back until sales free up space." : " - new stock won't fit until sales free up space.") : now && now.daysToFull != null ? " - full in about " + now.daysToFull + " day" + (now.daysToFull === 1 ? "" : "s") + " at this week's pace." : ".")});
  if (last && o.soldOutAlert && last.out.length)
    alerts.push({kind: "soldout", day: last.day, text: last.out.join(", ") + " sold out at the " + last.day + " read - more could have sold at this price."});
  // C+ (Dec 15 2026, "3. Yes"): a suggested price per product, with how sure it is - or a short test plan
  products.forEach(p => { p.suggest = suggestPrice(p, days, now); });
  // 2 (Dec 15 2026): "Track this as a measurement, but don't make decisions based off it as "fact" yet." - output per
  // 100 points of staff effectiveness, day by day, with how closely the two have moved together so far. Shown as an
  // experimental measurement only; nothing else uses it.
  const production = allMade ? productionMeasure(days, names) : null;
  // 6 (Dec 15 2026, "6. Yes"): storage upgrade payback, from storage-full days and the output held back on them
  const storage = storagePayback(days, products, names, now, o, allMade);
  return {products, now, days: days.slice().reverse(), weeks, alerts, level: o.level, unit, madeLabel, production, storage};
}
// Summarise days that have no summary, or one from before SUMMARY_V, OVERVIEW_BACKFILL per call. Returns how many are
// still left (the page and the script ask again while there are).
async function backfillSummaries(env, cid) {
  const stale = "company_id = ? AND (summary IS NULL OR summary NOT LIKE '%\"sv\":" + SUMMARY_V + "%')";
  const missing = (await env.DB.prepare("SELECT day, data FROM company_day WHERE " + stale + " ORDER BY day DESC LIMIT ?").bind(cid, OVERVIEW_BACKFILL).all()).results || [];
  for (const r of missing) {
    let s = null; try { s = summarize(JSON.parse(r.data)); } catch (e) { s = null; }
    await env.DB.prepare("UPDATE company_day SET summary = ? WHERE company_id = ? AND day = ?").bind(JSON.stringify(s || {sv: SUMMARY_V}), cid, r.day).run();
  }
  const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM company_day WHERE " + stale).bind(cid).first();
  return left ? left.n : 0;
}
// COLLECTION LOG (Dec 11 2026: the Hub page's Collection log - "2. Yes"): what each read did for ONE company, newest
// COLLECT_LOG_KEEP kept per company. Only the company's own director sees it.
const COLLECT_LOG_KEEP = 120;
async function clog(env, cid, kind, ok, note) {
  if (!cid) return;
  try {
    await env.DB.prepare("INSERT INTO collect_log (company_id, at, kind, ok, note) VALUES (?, ?, ?, ?, ?)").bind(cid, Date.now(), kind, ok ? 1 : 0, String(note).slice(0, 300)).run();
    await env.DB.prepare("DELETE FROM collect_log WHERE company_id = ? AND id NOT IN (SELECT id FROM collect_log WHERE company_id = ? ORDER BY id DESC LIMIT ?)").bind(cid, cid, COLLECT_LOG_KEEP).run();
  } catch (e) { /* the log never stops a read */ }
}

async function pullFailed(env, u, why) {
  await env.DB.prepare("UPDATE users SET pull_err = ?, pull_err_at = ? WHERE pid = ?").bind(String(why).slice(0, 200), Date.now(), u.pid).run();
}

// One director's own company for today's report day. Returns "done" | "have" | "notyet" | "skip" | "fail: …".
// source = where the day came from (see SOURCES): signin | timer | retry | pull | hourly | script.
// ROLLOVER CHECK (Dec 7 2026): the 18:05 read can come before Torn has processed this company's report (the user:
// "Sometimes Torn takes 15-30 minutes"). A stored day is never re-read ("Records never change once they are
// processed.") - Update HUB on a day that is already stored reads the live state instead (op pull).
// Dec 25 2026: ONE Torn call (COMPANY_SEL) - profile, detailed, employees, stock, applications and news together (was
// three: v1 company + v2 applications + v2 news). The answer is turned into the same stored shape as before
// (normReading), so every tab and the script read it unchanged.
// v1 applications {id: {userID, name, level, stats, message, expires, status}} -> applications_v2 [{player, message,
// status, expires_at}] (the shape the script's Hiring tab reads); v1 news {id: {news, timestamp}} -> news_v2 [{id,
// text, timestamp}] newest first, tags stripped (the v2 read asked for striptags=true).
function normReading(d) {
  if (!d || typeof d !== "object") return d;
  if (d.applications !== undefined) {
    const a = d.applications;
    d.applications_v2 = Array.isArray(a) ? a : a && typeof a === "object" ? Object.keys(a).map(k => { const v = a[k] || {};
      return {player: {id: num(v.userID) || num(k), name: v.name || null, level: num(v.level), stats: v.stats || null}, message: v.message || "",
        status: v.status || "", expires_at: num(v.expires)}; }) : [];
    delete d.applications;
  }
  if (d.news !== undefined) {
    const n = d.news, strip = t => String(t || "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
    d.news_v2 = (Array.isArray(n) ? n : n && typeof n === "object" ? Object.keys(n).map(k => Object.assign({id: k}, n[k])) : [])
      .map(x => ({id: x.id, text: strip(x.text || x.news), timestamp: num(x.timestamp)})).sort((x, y) => (y.timestamp || 0) - (x.timestamp || 0));
    delete d.news;
  }
  return d;
}
// only what the Hub keeps of a reading (a script reading carries nothing else onto the Hub)
function keepReading(d) {
  return {company: d.company || null, company_detailed: d.company_detailed || null, company_employees: d.company_employees || null,
    company_stock: d.company_stock || null, applications_v2: Array.isArray(d.applications_v2) ? d.applications_v2 : null, news_v2: Array.isArray(d.news_v2) ? d.news_v2 : null};
}
async function readCompany(key) {
  // [Torn API call - TornCompanyDirector] the whole company in one call (daily record, hourly backup, Update HUB)
  return keepReading(normReading(await torn(`https://api.torn.com/company/?selections=${COMPANY_SEL}&key=${encodeURIComponent(key)}`)));
}
// HAS TORN PROCESSED THIS DAY'S REPORT? The company news carries Torn's daily sales report ("Thursday report: We had a
// total of N customers and made a gross income of $X.") - user, Dec 25 2026: "use the daily sales log to verify that the
// day has successfully completed if necessary". When the news has sales reports, the newest must be from this report
// day (18:00 TCT on) - that also catches a Hub that missed a day, where the figures differ from the last stored day
// even before Torn has processed the new one. Without sales reports in the news: the Dec 7 check (today's daily
// income, daily customers and weekly income all equal to the last stored day's = not processed yet).
async function reportProcessed(env, cid, day, d) {
  const from = Date.parse(day + "T18:00:00Z") / 1000;
  const rep = (d.news_v2 || []).filter(n => /report\s*:/i.test(n.text || "") && /gross income/i.test(n.text || "")).map(n => n.timestamp || 0);
  if (rep.length) return Math.max(...rep) >= from;
  const c = d.company || {};
  const prev = await env.DB.prepare("SELECT daily_income, daily_customers, weekly_income FROM company_day WHERE company_id = ? AND day < ? AND (source IS NULL OR source <> 'import') ORDER BY day DESC LIMIT 1").bind(cid, day).first();
  return !(prev && prev.daily_income === num(c.daily_income) && prev.daily_customers === num(c.daily_customers) && prev.weekly_income === num(c.weekly_income));
}
// store a processed reading as the day's record (never overwritten: ON CONFLICT DO NOTHING)
async function storeDay(env, u, cid, day, d, source) {
  const c = d.company || {};
  const trains = num(d.company_detailed && d.company_detailed.trains_available);
  const sum = summarize(d);
  await env.DB.prepare(`INSERT INTO company_day (company_id, day, captured, by_pid, rating, weekly_income, daily_income, weekly_customers, daily_customers, employees, data, source, trains_left, summary)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(company_id, day) DO NOTHING`)
    .bind(cid, day, Date.now(), u.pid, num(c.rating), num(c.weekly_income), num(c.daily_income), num(c.weekly_customers), num(c.daily_customers),
          num(c.employees_hired), JSON.stringify(d), SOURCES[source] ? source : null, trains, JSON.stringify(sum)).run();
  await clog(env, cid, "daily", 1, "Today's record stored (" + (SOURCES[source] || source) + ") · income $" + (num(c.daily_income) || 0).toLocaleString("en-US") + " · " + (trains ?? "?") + " trains");
  await env.DB.prepare("UPDATE users SET last_pull = ?, pull_err = NULL, pull_err_at = NULL, company_id = ?, company_name = ?, company_type = ? WHERE pid = ?")
    .bind(Date.now(), cid, String(c.name || u.company_name || ""), num(c.company_type) || u.company_type, u.pid).run();
  // Dec 22 2026: the efficiency check (C) on the record just stored - no Torn call
  await effCheck(env, Object.assign({}, u, {company_type: num(c.company_type) || u.company_type}), cid, day, d).catch(() => {});
  // Dec 28 2026: new hire estimates - remember the estimate / record Torn's first real numbers (no Torn call)
  await newHireTrack(env, Object.assign({}, u, {company_type: num(c.company_type) || u.company_type}), cid, d).catch(() => {});
}
// LIVE READING (Dec 25 2026, answer 4 "Latest"): the newest reading after the report - from the hourly backup, Update HUB
// or the script's refresh - kept next to the NEWEST stored day (company_day.staff / staff_at / trains_left; the column
// keeps its old name). It replaces the one before; the day's record itself is never changed. Before today's report is
// processed, the newest stored day is yesterday's, and the reading belongs there (it still shows yesterday's report).
// Star rating (answer 5): the newest reported rating is written onto that day (fixRating).
async function storeLive(env, u, cid, d, source) {
  const row = await env.DB.prepare("SELECT day FROM company_day WHERE company_id = ? AND day <= ? AND (source IS NULL OR source <> 'import') ORDER BY day DESC LIMIT 1").bind(cid, hubDay()).first();
  if (!row) return "skip";
  const trains = num(d.company_detailed && d.company_detailed.trains_available), at = Date.now();
  const live = Object.assign({at, source, trains_left: trains, trains_available: trains}, keepReading(d));
  await env.DB.prepare("UPDATE company_day SET staff = ?, staff_at = ?, trains_left = ? WHERE company_id = ? AND day = ?").bind(JSON.stringify(live), at, trains, cid, row.day).run();
  await clog(env, cid, "staff", 1, "Live reading (" + (SOURCES[source] || source) + ") · " + (trains ?? "?") + " trains left");
  await fixRating(env, cid, row.day, num(d.company && d.company.rating), SOURCES[source] || source).catch(() => {});
  await newHireTrack(env, u, cid, d).catch(() => {});   // Dec 28 2026: new hire estimates (no Torn call)
  return "done";
}
// a Torn read failed: the same handling everywhere (7 = no longer a director -> key removed; dead keys marked)
async function readFailed(env, u, e, kind) {
  if (e.code === 7) { await env.DB.prepare("UPDATE users SET director = 0, key_sealed = NULL, key_state = 'none', key_err = NULL WHERE pid = ?").bind(u.pid).run(); return "skip"; }
  await keyFailed(env, u, e);
  const why = e.code ? "Torn " + e.code + (e.message ? ": " + e.message : "") : e.message;
  if (kind === "daily") await pullFailed(env, u, why);
  await clog(env, u.company_id, kind, 0, (kind === "daily" ? "Daily read" : "Live reading") + " failed (" + why + ")");
  return "fail: " + (e.code ? "Torn " + e.code : e.message);
}
async function pullCompany(env, u, source) {
  if (!u.director || !u.company_id || u.key_state !== "ok" || !u.key_sealed) return "skip";
  const day = hubDay();
  const have = await env.DB.prepare("SELECT 1 FROM company_day WHERE company_id = ? AND day = ?").bind(u.company_id, day).first();
  if (have) return "have";
  let key; try { key = await openKey(env, u.key_sealed); } catch (e) { await pullFailed(env, u, "stored key unreadable"); return "fail: stored key unreadable"; }
  let d;
  try { d = await readCompany(key); } catch (e) { return await readFailed(env, u, e, "daily"); }
  const c = d.company || {};
  const cid = num(c.ID) || u.company_id;
  if (!(await reportProcessed(env, cid, day, d))) {
    await pullFailed(env, u, "Torn was still showing yesterday's figures");
    await clog(env, cid, "daily", 0, "Torn hadn't processed today's report yet");
    await storeLive(env, u, cid, d, source).catch(() => {});   // still the company as it is now (yesterday's report)
    return "notyet";
  }
  await storeDay(env, u, cid, day, d, source);
  // Dec 22 2026: HR Management (BUS2110) until verified (then never again) - at most once an hour, one call
  await sleep(TORN_GAP_MS); await hrmCheck(env, Object.assign({}, u, {company_id: cid}), key).catch(() => {});
  return "done";
}
// LIVE READ (hourly backup, Update HUB on a stored day): one call; if today's report turns out to be processed and not
// stored yet, the reading becomes today's record instead.
async function pullLive(env, u, source) {
  if (!u.director || !u.company_id || u.key_state !== "ok" || !u.key_sealed) return "skip";
  let key; try { key = await openKey(env, u.key_sealed); } catch (e) { return "fail: stored key unreadable"; }
  let d;
  try { d = await readCompany(key); } catch (e) { return await readFailed(env, u, e, "staff"); }
  const cid = num(d.company && d.company.ID) || u.company_id, day = hubDay();
  const have = await env.DB.prepare("SELECT 1 FROM company_day WHERE company_id = ? AND day = ?").bind(cid, day).first();
  if (!have && await reportProcessed(env, cid, day, d)) { await storeDay(env, u, cid, day, d, source); return "day"; }
  return await storeLive(env, u, cid, d, source);
}
// HOURLY BACKUP (answer 2 "Hourly all day for the users company"): at every :00 except 18:00 (the daily read's hour),
// one live read per director's company - skipped when the newest reading (a script refresh, Update HUB or the daily
// record) is under LIVE_GAP_MS old. A company whose day is still missing gets the daily read instead.
async function runHourly(env) {
  const users = (await env.DB.prepare("SELECT * FROM users WHERE key_state = 'ok' AND key_sealed IS NOT NULL AND director = 1 AND company_id IS NOT NULL").all()).results || [];
  const seen = new Set(), now = Date.now(); let done = 0, skip = 0, bad = 0;
  for (const u of users) {
    if (seen.has(u.company_id)) continue; seen.add(u.company_id);
    const row = await env.DB.prepare("SELECT captured, staff_at FROM company_day WHERE company_id = ? AND (source IS NULL OR source <> 'import') ORDER BY day DESC LIMIT 1").bind(u.company_id).first();
    if (row && now - Math.max(row.captured || 0, row.staff_at || 0) < LIVE_GAP_MS) { skip++; continue; }
    const today = await env.DB.prepare("SELECT 1 FROM company_day WHERE company_id = ? AND day = ?").bind(u.company_id, hubDay()).first();
    const r = today ? await pullLive(env, u, "hourly") : await pullCompany(env, u, "hourly");
    if (r === "done" || r === "day" || r === "notyet") done++; else if (String(r).startsWith("fail")) bad++;
    await sleep(TORN_GAP_MS);
  }
  if (done || bad) await log(env, "staff", bad === 0, `hourly backup | ${done} read, ${skip} skipped (newer reading), ${bad} failed`);
}

// RETIRED Dec 17 2026 - no longer called. The hourly company snapshot (pullSnapshot, below) replaced it: user, Dec 17
// 2026, "Yes, replace the paged search". Kept so the old way can be brought back if Torn's snapshot ever stops.
// The whole field of one company type for today's report day, read with one player's key.
// Torn v2: company/search?filters=type:Equal:<type>&limit=100&offset=N (the same request the Company Console's
// "Load rankings" makes). Rows are written page by page; the run is marked complete only after the last page, and
// an incomplete run is started again from the first page next time (rows are upserted, so nothing doubles).
async function pullField(env, type, users) {
  const day = hubDay();
  const run = await env.DB.prepare("SELECT complete FROM field_run WHERE type = ? AND day = ?").bind(type, day).first();
  if (run && run.complete) return "have";
  let lastErr = "no usable key";
  for (const u of users) {
    if (u.key_state !== "ok" || !u.key_sealed) continue;
    let key; try { key = await openKey(env, u.key_sealed); } catch (e) { continue; }
    try {
      let total = 0;
      for (let page = 0; page < MAX_PAGES; page++) {
        const d = await torn(`https://api.torn.com/v2/company/search?filters=${encodeURIComponent("type:Equal:" + type)}&limit=${PAGE}&offset=${page * PAGE}&key=${encodeURIComponent(key)}`);
        const arr = d && (d.search || d.companies || d.results);
        const list = Array.isArray(arr) ? arr : [];
        if (list.length) {
          const st = env.DB.prepare(`INSERT INTO field_day (type, day, company_id, name, rating, weekly_income, daily_income, weekly_customers, daily_customers, hired, capacity)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(type, day, company_id) DO UPDATE SET name = excluded.name, rating = excluded.rating, weekly_income = excluded.weekly_income,
                daily_income = excluded.daily_income, weekly_customers = excluded.weekly_customers, daily_customers = excluded.daily_customers,
                hired = excluded.hired, capacity = excluded.capacity`);
          await env.DB.batch(list.filter(c => c && c.id).map(c => st.bind(type, day, num(c.id), String(c.name || ""), num(c.rating),
            num(c.income && c.income.weekly), num(c.income && c.income.daily), num(c.customers && c.customers.weekly), num(c.customers && c.customers.daily),
            num(c.employees && c.employees.hired), num(c.employees && c.employees.capacity))));
          total += list.length;
        }
        if (list.length < PAGE) {
          await env.DB.prepare(`INSERT INTO field_run (type, day, captured, companies, complete, by_pid) VALUES (?, ?, ?, ?, 1, ?)
              ON CONFLICT(type, day) DO UPDATE SET captured = excluded.captured, companies = excluded.companies, complete = 1, by_pid = excluded.by_pid`)
            .bind(type, day, Date.now(), total, u.pid).run();
          return "done " + total;
        }
        await sleep(TORN_GAP_MS);
      }
      // hit the page cap: keep what was read, mark it complete so it isn't re-read all night
      await env.DB.prepare(`INSERT INTO field_run (type, day, captured, companies, complete, by_pid) VALUES (?, ?, ?, ?, 1, ?)
          ON CONFLICT(type, day) DO UPDATE SET captured = excluded.captured, companies = excluded.companies, complete = 1, by_pid = excluded.by_pid`)
        .bind(type, day, Date.now(), total, u.pid).run();
      return "done " + total + " (page cap)";
    } catch (e) {
      lastErr = e.code ? "Torn " + e.code : e.message;
      if (await keyFailed(env, u, e)) continue;        // that key is out - try the next player's
      if (e.code === 5) return "fail: " + lastErr;      // too many requests: stop, a later run retries
    }
  }
  return "fail: " + lastErr;
}

// everything one player's sign-in / Update HUB can fill in for today. Dec 17 2026: the field (company list) is no
// longer read here - it comes from the hourly snapshot (pullSnapshot) - so `field` is always "hourly".
async function collectFor(env, u, source) {
  return {company: await pullCompany(env, u, source), field: "hourly"};
}
function fieldReady(now) {
  const d = new Date(now || Date.now());
  return !(d.getUTCHours() === REPORT_HOUR && d.getUTCMinutes() < FIELD_FROM_MIN);
}

// STAFF UPDATE - one company's employees and trains for today's stored day, ONE Torn call (v1 detailed+employees).
// Stored next to the day's record (company_day.staff / staff_at / trains_left); the record itself - Torn's answer at
// the daily read - is never changed. The script shows the newest staff over the record. Returns "done" | "skip" |
// "fail: …". Used by the 15-minute runs (runStaff) and by Update HUB on a day that is already stored.
// RATING AFTER THE REPORT (Dec 20 2026 - user: "Companies rank up a bit after their sales. How can we account for this to
// make sure rankings and data is correctly reported each day?" Seen: "Sunday report ..." 18:09:51, "The company has
// increased to rating 1." 18:11:10). The daily record is stored as soon as Torn's figures change, so a read in that gap
// holds last week's stars. Two fixes (user: "Build #1 and 2."), neither costs an extra Torn call:
//   1. every staff update (already a Torn call every 15 minutes after the record) also asks for the company profile in
//      the same request and puts a newer rating on the day's record;
//   2. the midnight company snapshot (built after every change) checks each Hub company's rating for that report day.
// fixRating writes the rating column, the summary and the record's company.rating (what the pages and the script read),
// keeps the rating it replaced as rating_before, and notes it in the collection log.
async function fixRating(env, cid, day, rating, from) {
  if (rating == null) return false;
  const r = await env.DB.prepare("SELECT rating, data, summary FROM company_day WHERE company_id = ? AND day = ? AND (source IS NULL OR source <> 'import')").bind(cid, day).first();
  if (!r || r.rating === rating) return false;
  let d = null, s = null; try { d = JSON.parse(r.data); } catch (e) { d = null; } try { s = r.summary ? JSON.parse(r.summary) : null; } catch (e) { s = null; }
  if (d && d.company) { if (d.company.rating_before == null) d.company.rating_before = d.company.rating; d.company.rating = rating; }
  if (s) { if (s.rating_before == null) s.rating_before = s.rating; s.rating = rating; }
  await env.DB.prepare("UPDATE company_day SET rating = ?, data = ?, summary = ? WHERE company_id = ? AND day = ?")
    .bind(rating, d ? JSON.stringify(d) : r.data, s ? JSON.stringify(s) : r.summary, cid, day).run();
  await clog(env, cid, "rating", 1, "Star rating updated after the report: " + (r.rating == null ? "?" : r.rating) + "★ → " + rating + "★ (" + from + ")");
  return true;
}
// RETIRED Dec 25 2026: the 15-minute staff update (pullStaff / runStaff) - replaced by the hourly backup and the
// script's refresh (pullLive / runHourly / op push), user: "Hourly all day for the users company".
// =====================================================================================================
// STAR ESTIMATE (Dec 25 2026) - user: '"Sunday Rerank" should be an estimated star level based on your potential weekly
// income. Brainstorm how this could be achieved relatively accurately.' -> "Yes build the star estimate under the Sunday
// Rerank". What the stored snapshots showed (tools/starcheck.mjs, every Saturday -> Sunday in field_day, 15,906
// companies on Dec 6/13/20 2026): stars move at most ONE level a Sunday; rank in the whole type does not decide it (23%
// right); rank AMONG THE COMPANIES AT THE SAME STAR does - every one of the 820 companies that dropped a star was in the
// bottom of its own star group (7-13% of each group), and 87% of those that went up were at or above the next star's
// hold line (the lowest company there that kept its star), 69% in the top of their own group. Moving up has a factor
// the snapshots don't show, so "up" is the less certain call.
// So: every company of your type projected to Sunday (the re-rank forecast's projection), then within your star group
//   - bottom D% (D = the share of that star that dropped, from every stored Sunday, all types) -> likely DOWN a star
//   - top U% (U = the share that went up) AND at/above the next star's hold line -> likely UP a star
//   - otherwise -> stays
// plus the margins: $ above the drop line, $ more to the up line. Each week's estimate is kept (kv starest:<company>:
// <sunday>) and compared with the Sunday snapshot's real star - the track record shown with it. No Torn calls.
// =====================================================================================================
async function starShares(env) {
  const last = await env.DB.prepare("SELECT MAX(day) d FROM field_run WHERE complete = 1 AND CAST(strftime('%w', day) AS INTEGER) = 0").first();
  const lastSun = last && last.d; if (!lastSun) return null;
  const hit = await kvRead(env, "starshares");
  if (hit && hit.sun === lastSun) return hit;
  const suns = ((await env.DB.prepare("SELECT DISTINCT day FROM field_run WHERE complete = 1 AND CAST(strftime('%w', day) AS INTEGER) = 0 ORDER BY day DESC LIMIT 8").all()).results || []).map(r => r.day);
  const per = {}; let n = 0;
  for (const sun of suns) {
    const rows = (await env.DB.prepare(`SELECT b.rating r, COUNT(*) n, SUM(CASE WHEN a.rating > b.rating THEN 1 ELSE 0 END) up, SUM(CASE WHEN a.rating < b.rating THEN 1 ELSE 0 END) down
        FROM field_day a JOIN field_day b ON b.type = a.type AND b.day = ? AND b.company_id = a.company_id
        WHERE a.type IN (SELECT type FROM field_run WHERE day = ? AND complete = 1) AND a.day = ? GROUP BY b.rating`).bind(addDays(sun, -1), sun, sun).all()).results || [];   // (type IN … keeps it on the primary key)
    if (!rows.length) continue; n++;
    rows.forEach(x => { const P = per[x.r] || (per[x.r] = {n: 0, up: 0, down: 0}); P.n += x.n; P.up += x.up || 0; P.down += x.down || 0; });
  }
  const out = {sun: lastSun, sundays: n, per};
  await kvWrite(env, "starshares", out);
  return out;
}
async function starEstimate(env, cid, list, me, wk, snapDay, left) {
  const S = await starShares(env); if (!S || !S.sundays) return {ready: false};
  const r = me.rating, P = S.per[r], Pu = S.per[r + 1];
  const grp = list.filter(c => c.rating === r), n = grp.length, pos = grp.findIndex(c => c.id === me.id) + 1;
  const D = P && P.n ? P.down / P.n : 0, U = P && P.n ? P.up / P.n : 0;
  const kd = Math.round(n * D), ku = Math.max(r >= 10 ? 0 : 1, Math.round(n * U));
  // drop line: the lowest company that keeps its star (everyone below it is in the dropping share)
  const holdHere = kd > 0 && n - kd - 1 >= 0 ? grp[n - kd - 1].projected : null;
  const down = kd > 0 && pos > n - kd;
  // up: the top share of your group, and the next star's hold line
  const up1 = list.filter(c => c.rating === r + 1), nu = up1.length, kdu = Pu && Pu.n ? Math.round(nu * Pu.down / Pu.n) : 0;
  const holdNext = nu ? up1[Math.max(0, nu - kdu - 1)].projected : null;
  const topLine = r < 10 && ku > 0 && grp[ku - 1] ? grp[ku - 1].projected : null;
  const inTop = r < 10 && pos <= ku, aboveNext = holdNext == null ? r < 10 : me.projected >= holdNext;
  const est = down ? Math.max(0, r - 1) : (inTop && aboveNext && r < 10) ? r + 1 : r;
  const upLine = r >= 10 ? null : Math.max(topLine || 0, holdNext || 0) || null;
  const out = {ready: true, rating: r, est, call: est > r ? "up" : est < r ? "down" : "stay", group: n, pos, dropShare: Math.round(D * 1000) / 10, upShare: Math.round(U * 1000) / 10,
    aboveDrop: down || holdHere == null ? null : me.projected - holdHere, belowHold: down && holdHere != null ? holdHere - me.projected : null,
    toUp: est > r || upLine == null ? null : Math.max(0, upLine - me.projected), perDay: null, sundays: S.sundays, week: wk};
  if (out.toUp && left > 0) out.perDay = Math.round(out.toUp / left);
  // the track record: keep this week's estimate until its Sunday snapshot exists, then compare
  if (snapDay < wk) await kvWrite(env, "starest:" + cid + ":" + wk, {est, from: r, at: Date.now()});
  const hist = ((await env.DB.prepare("SELECT k, v FROM kv WHERE k LIKE ? ORDER BY k DESC LIMIT 12").bind("starest:" + cid + ":%").all()).results) || [];
  out.record = [];
  for (const h of hist) {
    const sun = h.k.split(":").pop(); if (sun >= wk) continue;
    let e = null; try { e = JSON.parse(h.v); } catch (x) { e = null; } if (!e) continue;
    const a = await env.DB.prepare("SELECT rating FROM field_day WHERE day = ? AND company_id = ?").bind(sun, cid).first();
    if (a && a.rating != null) out.record.push({sun, est: e.est, actual: a.rating, right: e.est === a.rating});
  }
  return out;
}

// =====================================================================================================
// HR MANAGEMENT BONUS + EFFICIENCY CHECK (Dec 22 2026)
// User, Dec 22 2026 (after the efficiency check of every stored record - tools/effcheck.mjs): "A, with C running as a
// backup check occasionally. The education for BUS2110 can be checked in the API, correct? If yes, do that. Once
// it's verified, it's always true."
//  A  Torn's wiki (Education: Business Management): BUS2110 Human Resource Management - "Gain a 20% passive bonus to
//     employee working stats in your company". The check of all 318 stored readings (Private Security Firm + Mining
//     Corporation) matched Torn's working-stats score 100% / 83% with every stat x1.2 inside the existing equation
//     (FLOOR per required stat) and 0% without it. So the equation is unchanged; each stat is multiplied by
//     WS_BONUS_M before it goes in, when the director has completed BUS2110.
//     VERIFIED FROM THE API: the director's completed courses (Torn v2 user/education, their stored key) against the
//     course list (Torn v2 torn/education - BUS2110 found by its code, cached on the Hub for good: 'ref:edu_hrm').
//     kv 'hrm:<pid>' = {verified:true, at} once found - "once it's verified, it's always true": never asked again.
//     Not found yet -> {verified:false, checked, err?}: asked again at most once an hour (HRM_RECHECK_MS), only
//     alongside a daily read or Update HUB (one extra Torn call each time, none once verified).
//  C  The backup check: after every daily read (no extra Torn call - it uses the record just stored), each
//     employee's modelled working stats (the equation with the bonus above) is compared with Torn's own score
//     (effectiveness.working_stats). Employees whose role changed since the previous record are left out (Torn's
//     score can lag a role change). kv 'effchk:<company>' = the latest result + a line in the collection log.
//     NO PANEL - user, Dec 22 2026: "I dont want the efficiency check panel, just run an occasional check and
//     determine if the equation remains true. It is accurate enough so far to base most decisions on it, but over
//     time if anything is determined to be wrong, we can fix it then." The Status action prints its counts.
//     "Use this new equation as the backbone for determining positions within the company on both the script and
//     HUB": the page's effPerStat (Suggested roster, value watch) takes the same multiplier.
// =====================================================================================================
const WS_BONUS_M = 1.2;                    // BUS2110: "a 20% passive bonus to employee working stats"
const HRM_CODE = "BUS2110";
const HRM_RECHECK_MS = 60 * 60 * 1000;     // not verified yet: ask Torn again at most once an hour
async function kvRead(env, k) { const r = await env.DB.prepare("SELECT at, v FROM kv WHERE k = ?").bind(k).first(); if (!r) return null; try { return JSON.parse(r.v); } catch (e) { return null; } }
async function kvWrite(env, k, v) { await env.DB.prepare("INSERT INTO kv (k, at, v) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at, v = excluded.v").bind(k, Date.now(), JSON.stringify(v)).run(); }
// the course's id in Torn's course list. Read tolerantly: v2 lists categories with courses {id, code, name}; an
// object keyed by id (the v1 shape) is handled too.
function hrmCourseId(o, key) {
  if (!o || typeof o !== "object") return null;
  if (!Array.isArray(o) && (String(o.code || "").toUpperCase() === HRM_CODE)) { const id = num(o.id != null ? o.id : key); if (id) return id; }
  for (const [k, v] of Object.entries(o)) { const id = hrmCourseId(v, k); if (id) return id; }
  return null;
}
// the completed course ids in a user/education answer (v2 education.complete; v1 education_completed)
function completedCourses(d) {
  const e = d && d.education, pick = x => Array.isArray(x) ? x.map(Number).filter(Number.isFinite) : null;
  return pick(e && (e.complete || e.completed)) || pick(d && (d.education_completed || d.complete || d.completed)) || pick(e) || null;
}
// the multiplier for a director (pid): 1.2 once BUS2110 is verified, else 1
async function wsBonus(env, pid) {
  const h = pid ? await kvRead(env, "hrm:" + pid) : null;
  return {m: h && h.verified ? WS_BONUS_M : 1, verified: !!(h && h.verified), checked: h ? (h.at || h.checked || null) : null, err: h && !h.verified ? h.err || null : null};
}
// Dec 25 2026: the sign-in read carries the player's completed courses (user/?selections=profile,education), so the
// check needs no call of its own there - only Torn's course list, once ever (cached in 'ref:edu_hrm').
async function hrmFromCompleted(env, u, done, key) {
  if (!u || !u.pid || !u.director || !Array.isArray(done)) return "skip";
  const h = await kvRead(env, "hrm:" + u.pid);
  if (h && h.verified) return "verified";
  let cid = num((await kvRead(env, "ref:edu_hrm") || {}).id);
  if (!cid) {
    try {
      // [Torn API call - TornCompanyDirector] the course list, once ever (cached for good)
      cid = hrmCourseId(await torn(`https://api.torn.com/v2/torn/education?key=${encodeURIComponent(key)}`));
    } catch (e) { return "fail"; }
    if (!cid) return "fail: course not found";
    await kvWrite(env, "ref:edu_hrm", {id: cid, code: HRM_CODE});
  }
  if (done.includes(cid)) {
    await kvWrite(env, "hrm:" + u.pid, {verified: true, at: Date.now()});
    if (u.company_id) await clog(env, u.company_id, "education", 1, "HR Management (BUS2110) verified from Torn: working stats now count the 20% bonus");
    return "verified";
  }
  await kvWrite(env, "hrm:" + u.pid, {verified: false, checked: Date.now(), err: null});
  return "not completed";
}
async function hrmCheck(env, u, key) {
  if (!u || !u.pid || !key) return "skip";
  const h = await kvRead(env, "hrm:" + u.pid);
  if (h && h.verified) return "verified";                                     // once verified, always true
  if (h && h.checked && Date.now() - h.checked < HRM_RECHECK_MS) return "later";
  const save = async (v, note) => { await kvWrite(env, "hrm:" + u.pid, v); if (note && u.company_id) await clog(env, u.company_id, "education", v.verified ? 1 : 0, note); };
  let cid = num((await kvRead(env, "ref:edu_hrm") || {}).id);
  try {
    if (!cid) {
      // [Torn API call - TornCompanyDirector] the course list, once ever (cached for good)
      const list = await torn(`https://api.torn.com/v2/torn/education?key=${encodeURIComponent(key)}`);
      cid = hrmCourseId(list);
      if (!cid) { await save({verified: false, checked: Date.now(), err: "BUS2110 wasn't in Torn's course list"}); return "fail: course not found"; }
      await kvWrite(env, "ref:edu_hrm", {id: cid, code: HRM_CODE});
      await sleep(TORN_GAP_MS);
    }
    // [Torn API call - TornCompanyDirector] the director's completed courses
    const d = await torn(`https://api.torn.com/v2/user/education?key=${encodeURIComponent(key)}`);
    const done = completedCourses(d);
    if (!done) { await save({verified: false, checked: Date.now(), err: "Torn's answer had no completed-course list"}); return "fail: no list"; }
    if (done.includes(cid)) { await save({verified: true, at: Date.now()}, "HR Management (BUS2110) verified from Torn: working stats now count the 20% bonus"); return "verified"; }
    const was = h && h.err === null && h.verified === false;
    await save({verified: false, checked: Date.now(), err: null}, was ? null : "HR Management (BUS2110) isn't completed yet: working stats are counted without the 20% bonus");
    return "not completed";
  } catch (e) {
    await save({verified: false, checked: Date.now(), err: e.code ? "Torn " + e.code + (e.message ? ": " + e.message : "") : (e.message || "couldn't reach Torn")});
    return "fail: " + (e.code ? "Torn " + e.code : e.message);
  }
}
// position requirements of a company type: Torn's list (kv ref:all) with the director's synced overrides
async function posReqs(env, type, pid) {
  const ref = await kvRead(env, "ref:all") || {};
  let list = ref.companies || ref.company || []; if (!Array.isArray(list)) list = Object.keys(list).map(k => Object.assign({id: Number(k)}, list[k]));
  const co = list.find(c => Number(c.id != null ? c.id : c.company_type) === Number(type));
  let ps = co ? (co.positions || co.position || []) : []; if (!Array.isArray(ps)) ps = Object.keys(ps).map(k => Object.assign({name: k}, ps[k]));
  let syn = {}; try { const r = await env.DB.prepare("SELECT data FROM user_settings WHERE pid = ?").bind(pid).first(); syn = (r && JSON.parse(r.data) || {}).positions || {}; } catch (e) { syn = {}; }
  const g = (o, ks) => { for (const k of ks) if (o && o[k] != null && !isNaN(Number(o[k]))) return Number(o[k]); return 0; };
  const out = {};
  ps.forEach(p => { const n = String(p.name || p.title || "").trim(); if (!n) return; const o = syn[n];
    if (o && (Number(o.man) || Number(o.int) || Number(o.end))) { out[n] = {man: Number(o.man) || 0, int: Number(o.int) || 0, end: Number(o.end) || 0}; return; }
    const ws = p.working_stats || {}, q = ws.required || p.required || p.requirement || p.requirements || p.stats || {};
    let man = g(q, ["manual_labor", "man", "manual"]), int = g(q, ["intelligence", "int"]), end = g(q, ["endurance", "end"]);
    if (!man && !int && !end) { man = g(p, ["man_required", "manual_required", "manual_labor_required"]); int = g(p, ["int_required", "intelligence_required"]); end = g(p, ["end_required", "endurance_required"]); }
    out[n] = {man, int, end}; });
  return out;
}
// the equation (the same as the script's effPerStat and the page's): FLOOR per required stat, each stat x m
function effStat(stat, req, m) { if (!req || req <= 0 || !stat || stat <= 0) return 0; const s = stat * (m || 1); return Math.floor(Math.min(45, (45 / req) * s) + Math.max(0, 5 * (Math.log(s / req) / Math.log(2)))); }
// NEW HIRE ESTIMATES (Dec 28 2026). User: "This user is showing 0 effectiveness, because they are a new employee ... How
// can we estimate their effectiveness in the currently set role in this case? Include estimated bonuses from management"
// then "Estimates are only there to fill in the blank data before its actually received" and "3. Yes, this can be
// recorded and debugged later if needed." Until Torn's daily update, a new employee's effectiveness is 0 with no
// breakdown. The page and the script show an estimate (working stats from the equation + settled-in 0 + the company's
// director education + the manager rule; merits and addiction unknown = 0). Here, on every stored record and live
// reading, the Hub keeps the newest estimate for each employee Torn hasn't reported yet, and when Torn's real numbers
// first arrive it records them next to it (kv 'nh:<company>', NH_KEEP_DAYS) and writes one collection-log line
// "New hire estimate". No Torn call. The rule's constants are the page's (MG_T / MG_K / MG_CAP) - keep them in step.
const NH_KEEP_DAYS = 90, NH_MG_T = 125, NH_MG_K = 0.00239, NH_MG_CAP = 30;
// Torn hasn't reported this employee's effectiveness yet: total 0 and no part of the breakdown above 0
function nhUnreported(e) {
  const ef = (e && e.effectiveness) || {};
  if (num(ef.total) > 0) return false;
  return !["working_stats", "settled_in", "merits", "director_education", "management"].some(k => num(ef[k]) > 0);
}
// the company type's manager role (the position with Torn's "Manager" ability)
async function mgrRoleOf(env, type) {
  const ref = await kvRead(env, "ref:all") || {};
  let list = ref.companies || ref.company || []; if (!Array.isArray(list)) list = Object.keys(list).map(k => Object.assign({id: Number(k)}, list[k]));
  const co = list.find(c => Number(c.id != null ? c.id : c.company_type) === Number(type));
  let ps = co ? (co.positions || co.position || []) : []; if (!Array.isArray(ps)) ps = Object.keys(ps).map(k => Object.assign({name: k}, ps[k]));
  const m = ps.find(p => /^manager$/i.test(String(p.ability || p.special_ability || "").trim()));
  return m ? String(m.name || m.title || "").trim() : null;
}
async function newHireTrack(env, u, cid, d) {
  const em = d && d.company_employees; if (!em || typeof em !== "object") return null;
  const key = "nh:" + cid, rec = (await kvRead(env, key)) || {}, list = Object.entries(em).map(([id, e]) => Object.assign({id: String(id)}, e || {}));
  const unrep = list.filter(nhUnreported), now = Date.now();
  let changed = false;
  // Torn's numbers arrived for someone estimated before -> record them once
  for (const e of list) {
    const r = rec[e.id]; if (!r || r.actual || nhUnreported(e)) continue;
    const ef = e.effectiveness || {};
    r.actual = {at: now, position: String(e.position || ""), total: num(ef.total), ws: num(ef.working_stats), settled: num(ef.settled_in), merits: num(ef.merits),
      edu: num(ef.director_education), mgmt: num(ef.management), addiction: num(ef.addiction), inactivity: num(ef.inactivity)};
    changed = true;
    const same = r.actual.position === r.est.position;
    await clog(env, cid, "newhire", 1, `New hire estimate: ${r.name} - estimated ${r.est.total} as ${r.est.position}, Torn ${r.actual.total}${same ? "" : " as " + r.actual.position}` +
      ` (working stats ${r.est.ws} -> ${r.actual.ws ?? "?"}, management ${r.est.mgmt} -> ${r.actual.mgmt ?? 0}, merits ${r.actual.merits ?? 0}, addiction ${r.actual.addiction ?? 0})`);
  }
  if (unrep.length) {
    const type = num(d.company && d.company.company_type) || u.company_type;
    const reqs = await posReqs(env, type, u.pid), B = await wsBonus(env, u.pid), mr = await mgrRoleOf(env, type);
    // the company's director education: the most common value among reported employees
    const cnt = {}; list.filter(e => !nhUnreported(e)).forEach(e => { const v = num((e.effectiveness || {}).director_education); if (v != null) cnt[v] = (cnt[v] || 0) + 1; });
    const edu = Number(Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0] || 0);
    const wsOf = (e, pos) => { const r = reqs[pos]; if (!r || !(r.man || r.int || r.end)) return null; const st = {man: num(e.manual_labor) || 0, int: num(e.intelligence) || 0, end: num(e.endurance) || 0};
      return ["man", "int", "end"].filter(k => r[k] > 0).reduce((t, k) => t + effStat(st[k], r[k], B.m), 0); };
    // today's manager: the reported employee in the manager role with the highest total
    let M = 0; if (mr) list.forEach(e => { if (e.position === mr && !nhUnreported(e)) M = Math.max(M, num((e.effectiveness || {}).total) || 0); });
    for (const e of unrep) {
      const pos = String(e.position || ""), w = wsOf(e, pos); if (w === null) continue;
      const base = w + edu, mg = (mr && pos !== mr && M > 0) ? Math.min(NH_MG_CAP, Math.max(0, Math.ceil(NH_MG_K * M * (NH_MG_T - base)))) : 0;
      const est = {at: now, position: pos, total: base + mg, ws: w, settled: 0, edu, mgmt: mg, manager: M};
      const old = rec[e.id];
      if (!old || old.actual) { rec[e.id] = {name: String(e.name || e.id), first: now, est}; changed = true; }
      else if (old.est.total !== est.total || old.est.position !== pos) { old.est = est; changed = true; }
    }
  }
  // keep NH_KEEP_DAYS
  for (const [id, r] of Object.entries(rec)) if (now - (r.first || 0) > NH_KEEP_DAYS * 864e5) { delete rec[id]; changed = true; }
  if (changed) await kvWrite(env, key, rec);
  return rec;
}
async function effCheck(env, u, cid, day, d) {
  const em = d && d.company_employees; if (!em || typeof em !== "object") return null;
  const type = num(d.company && d.company.company_type) || u.company_type;
  const reqs = await posReqs(env, type, u.pid), B = await wsBonus(env, u.pid);
  if (!Object.keys(reqs).length) return null;
  // the previous record's roles: someone who moved since then is left out (Torn's score can lag a role change)
  const pr = await env.DB.prepare("SELECT data FROM company_day WHERE company_id = ? AND day < ? AND (source IS NULL OR source <> 'import') ORDER BY day DESC LIMIT 1").bind(cid, day).first();
  let prevPos = {}; try { const pd = pr ? JSON.parse(pr.data) : null; Object.entries((pd && pd.company_employees) || {}).forEach(([id, e]) => { prevPos[id] = String((e || {}).position || ""); }); } catch (e) { prevPos = {}; }
  const out = {day, at: Date.now(), m: B.m, verified: B.verified, compared: 0, match: 0, moved: 0, unknown: 0, diffs: []};
  for (const [id, e] of Object.entries(em)) {
    const ws = e && e.effectiveness ? num(e.effectiveness.working_stats) : null; if (ws == null) continue;
    const pos = String(e.position || ""), r = reqs[pos];
    if (!r || !(r.man || r.int || r.end)) { out.unknown++; continue; }
    if (prevPos[id] != null && prevPos[id] !== pos) { out.moved++; continue; }
    const st = {man: num(e.manual_labor) || 0, int: num(e.intelligence) || 0, end: num(e.endurance) || 0};
    const est = ["man", "int", "end"].filter(k => r[k] > 0).reduce((t, k) => t + effStat(st[k], r[k], B.m), 0);
    out.compared++;
    if (est === ws) out.match++; else out.diffs.push({id, name: String(e.name || id), position: pos, est, torn: ws});
  }
  await kvWrite(env, "effchk:" + cid, out);
  await clog(env, cid, "effcheck", out.diffs.length ? 0 : 1, "Efficiency check: " + out.match + " of " + out.compared + " employees match Torn's working-stats score" +
    (out.diffs.length ? " - " + out.diffs.length + " differ" : "") + (out.moved ? " · " + out.moved + " changed role (not compared)" : "") + (B.verified ? " · HR Management bonus counted" : " · no HR Management bonus"));
  return out;
}

// =====================================================================================================
// EMPLOYEE VALUE WATCH (Dec 18 2026) - user: "when a secretary is eventually selected, I will select a single employee
// to change roles. I want to measure what that change does to our overall production/sales/efficiency/etc." Their
// choices: "1. Automatically, once a secretary is in place this should always be keeping track of employees reported
// value from the secretary role and making comparisons. 2. No need for a window length, just record values based on
// the changes that are made. Always ongoing. 3. No [don't exclude]. Flag them so the reader can understand other
// factors. 4. All [measurements]. 5. Hub for now."
// SOURCE: Torn v2 company/employees - for the director with a Limited key it returns every employee's stats, the
// effectiveness breakdown, wage and `value` ("This value is null if you don't have a secretary.", Torn's API docs).
// Units aren't documented: the Hub compares the employees' total with the daily income to find out what it is.
// WHEN (one call each): after every daily read and Update HUB (so a new secretary is noticed), and - while the last
// read showed a secretary - every 15 minutes (VALUE_GAP_MS) on the existing timer. No secretary -> daily only.
// STORED: emp_reading (a row only when something about that employee changed) + emp_event (move / join / leave /
// secretary_on / secretary_off, found by comparing a read with the employees' previous rows). kv 'ev:<company>' =
// {at, secretary, ids} of the last read. Comparisons are worked out when the page asks (op valuewatch).
// =====================================================================================================
const EV_FIELDS = ["name", "position", "value", "wage", "st_man", "st_int", "st_end", "eff_total", "eff_ws", "eff_settled",
  "eff_merits", "eff_mgmt", "eff_addict", "eff_inact", "eff_book", "eff_edu", "eff_gender"];
function evRow(e) {
  const st = e.stats || {}, ef = e.effectiveness || {}, pos = e.position;
  return {emp_id: num(e.id), name: String(e.name || ""), position: String(pos && typeof pos === "object" ? (pos.name || "") : (pos || "")),
    value: e.value === null || e.value === undefined ? null : num(e.value), wage: num(e.wage),
    st_man: num(st.manual_labor), st_int: num(st.intelligence), st_end: num(st.endurance),
    eff_total: num(ef.total), eff_ws: num(ef.working_stats), eff_settled: num(ef.settled_in), eff_merits: num(ef.merits),
    eff_mgmt: num(ef.management), eff_addict: num(ef.addiction), eff_inact: num(ef.inactivity), eff_book: num(ef.book),
    eff_edu: num(ef.director_education), eff_gender: num(ef.wrong_gender)};
}
async function readValues(env, u, why) {
  if (!u.director || !u.company_id || u.key_state !== "ok" || !u.key_sealed) return "skip";
  let key; try { key = await openKey(env, u.key_sealed); } catch (e) { return "fail: stored key unreadable"; }
  let d;
  // [Torn API call - TornCompanyDirector] v2 company/employees - each employee's secretary value + effectiveness breakdown
  try { d = await torn(`https://api.torn.com/v2/company/employees?key=${encodeURIComponent(key)}`); }
  catch (e) {
    if (e.code === 7) return "skip";                    // not the director any more - the daily read handles that
    await keyFailed(env, u, e);
    return "fail: " + (e.code ? "Torn " + e.code : e.message);
  }
  const list = (Array.isArray(d.employees) ? d.employees : []).map(evRow).filter(r => r.emp_id);
  const cid = u.company_id, at = Date.now();
  const stRow = await env.DB.prepare("SELECT v FROM kv WHERE k = ?").bind("ev:" + cid).first();
  let prev = null; try { prev = stRow ? JSON.parse(stRow.v) : null; } catch (e) { prev = null; }
  // each employee's newest stored row
  const last = new Map((((await env.DB.prepare(`SELECT r.* FROM emp_reading r JOIN (SELECT emp_id, MAX(at) m FROM emp_reading WHERE company_id = ? GROUP BY emp_id) x
      ON r.emp_id = x.emp_id AND r.at = x.m WHERE r.company_id = ?`).bind(cid, cid).all()).results) || []).map(r => [r.emp_id, r]));
  const st = [], ev = (kind, o) => st.push(env.DB.prepare("INSERT INTO emp_event (company_id, at, prev_at, kind, emp_id, name, from_pos, to_pos) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(cid, at, prev ? prev.at : null, kind, o.emp_id ?? null, o.name ?? null, o.from ?? null, o.to ?? null));
  const ins = env.DB.prepare(`INSERT OR REPLACE INTO emp_reading (company_id, emp_id, at, ${EV_FIELDS.join(", ")}) VALUES (?, ?, ?, ${EV_FIELDS.map(() => "?").join(", ")})`);
  let changed = 0;
  for (const r of list) {
    const p = last.get(r.emp_id);
    if (p && EV_FIELDS.every(f => (p[f] ?? null) === (r[f] ?? null))) continue;
    st.push(ins.bind(cid, r.emp_id, at, ...EV_FIELDS.map(f => r[f] ?? null))); changed++;
    if (prev && p && p.position !== r.position) ev("move", {emp_id: r.emp_id, name: r.name, from: p.position, to: r.position});
  }
  if (prev) {
    const now = new Set(list.map(r => r.emp_id)), was = new Set(prev.ids || []);
    list.forEach(r => { if (!was.has(r.emp_id)) ev("join", {emp_id: r.emp_id, name: r.name, to: r.position}); });
    (prev.ids || []).forEach(id => { if (!now.has(id)) { const p = last.get(id); ev("leave", {emp_id: id, name: p ? p.name : null, from: p ? p.position : null}); } });
  }
  const secretary = list.some(r => r.value !== null);
  if (prev && !!prev.secretary !== secretary) ev(secretary ? "secretary_on" : "secretary_off", {});
  st.push(env.DB.prepare("INSERT INTO kv (k, at, v) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at, v = excluded.v")
    .bind("ev:" + cid, at, JSON.stringify({at, secretary, ids: list.map(r => r.emp_id), why})));
  await env.DB.batch(st);
  return "done " + changed;
}
// the 15-minute value reads: companies whose last read showed a secretary, at most once per VALUE_GAP_MS
async function runValues(env) {
  const users = (await env.DB.prepare("SELECT * FROM users WHERE key_state = 'ok' AND key_sealed IS NOT NULL AND director = 1 AND company_id IS NOT NULL").all()).results || [];
  const seen = new Set(), now = Date.now();
  for (const u of users) {
    if (seen.has(u.company_id)) continue; seen.add(u.company_id);
    const k = await env.DB.prepare("SELECT v FROM kv WHERE k = ?").bind("ev:" + u.company_id).first();
    let s = null; try { s = k ? JSON.parse(k.v) : null; } catch (e) { s = null; }
    if (!s || !s.secretary || now - s.at < VALUE_GAP_MS) continue;
    await readValues(env, u, "timer").catch(() => {});
    await sleep(TORN_GAP_MS);
  }
}
// op valuewatch: the comparisons. For every move (newest first): each employee's row just before it and the newest
// row before the next move (or now), the mover's first row after it, the daily records around it, and the flags.
async function valueWatch(env, cid) {
  const k = await env.DB.prepare("SELECT v FROM kv WHERE k = ?").bind("ev:" + cid).first();
  let s = null; try { s = k ? JSON.parse(k.v) : null; } catch (e) { s = null; }
  const R = ((await env.DB.prepare("SELECT * FROM emp_reading WHERE company_id = ? ORDER BY at").bind(cid).all()).results) || [];
  const E = ((await env.DB.prepare("SELECT * FROM emp_event WHERE company_id = ? ORDER BY at, id").bind(cid).all()).results) || [];
  const strip = r => { if (!r) return null; const o = {at: r.at}; EV_FIELDS.forEach(f => { o[f] = r[f]; }); o.emp_id = r.emp_id; return o; };
  // everyone's row as of time t (newest row at or before t), for employees present at t
  const asOf = (t, ids) => { const m = new Map(); for (const r of R) { if (r.at > t) break; m.set(r.emp_id, r); }
    return [...m.values()].filter(r => !ids || ids.has(r.emp_id)).map(strip); };
  // who was employed at time t: had a row by t, and no 'leave' after it (a later 'join' brings them back)
  const idsAt = t => { const m = new Set(); for (const r of R) { if (r.at > t) break; m.add(r.emp_id); }
    E.forEach(e => { if (e.at > t) return; if (e.kind === "leave") m.delete(e.emp_id); if (e.kind === "join") m.add(e.emp_id); });
    return m; };
  // daily records (summary + stock analysis) to set against the moves
  const days = ((await env.DB.prepare("SELECT day, captured, source, summary FROM company_day WHERE company_id = ? ORDER BY day DESC LIMIT 120").bind(cid).all()).results || [])
    .reverse().map(r => { let x = {}; try { x = JSON.parse(r.summary || "{}") || {}; } catch (e) { x = {}; }
      return {day: r.day, captured: r.captured, source: r.source, customers: x.customers ?? null, income: x.income ?? null, totEff: x.totEff ?? null, ads: x.ads ?? null, stock: x.stock || null}; });
  // stock per day (stockAnalysis leaves out days without a stock record; items are keyed by product name) - summed over
  // the company's products, prices kept per product
  const sa = stockAnalysis(days, {}), byDay = new Map(sa.days.map(x => [x.day, x]));
  const sumOf = (its, f) => { const v = its.map(i => i[f]).filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
  const dayRows = days.map(d => { const a = byDay.get(d.day) || {}, its = Object.values(a.items || {}), prices = {};
    Object.keys(a.items || {}).forEach(n => { prices[n] = a.items[n].price ?? null; });
    const vals = asOf(d.captured, idsAt(d.captured)), withV = vals.filter(v => v.value !== null);
    return {day: d.day, captured: d.captured, income: d.income, customers: d.customers, totEff: d.totEff, ads: d.ads,
      made: sumOf(its, "made"), sold: sumOf(its, "sold"), worth: sumOf(its, "worth"), prices, out: its.some(i => i.out), full: !!a.full,
      valueTotal: withV.length ? withV.reduce((t, v) => t + v.value, 0) : null, valueStaff: withV.length}; });
  const mv = E.filter(e => e.kind === "move");
  const moves = mv.map(m => {
    // the comparison runs until the next reading that showed another move (moves seen in the same reading are flagged)
    const nx = mv.find(x => x.at > m.at), next = nx ? nx.at : null, beforeAt = m.at - 1, afterAt = next ? next - 1 : Date.now();
    const before = asOf(beforeAt, idsAt(beforeAt)), after = asOf(afterAt, idsAt(afterAt));
    const firstAfter = R.find(r => r.emp_id === m.emp_id && r.at >= m.at) || null;
    const others = E.filter(e => e.id !== m.id && e.at >= m.at && (!next || e.at < next));
    return {id: m.id, at: m.at, prev_at: m.prev_at, emp_id: m.emp_id, name: m.name, from: m.from_pos, to: m.to_pos, next_at: next,
      before, after, first_after: strip(firstAfter),
      events: others.map(e => ({at: e.at, kind: e.kind, name: e.name, from: e.from_pos, to: e.to_pos}))};
  }).reverse().slice(0, 30);
  const cur = s ? asOf(Date.now(), new Set(s.ids || [])) : [];
  return {ok: true, secretary: !!(s && s.secretary), checked_at: s ? s.at : null, current: cur, moves, days: dayRows,
    events: E.slice(-40).reverse().map(e => ({at: e.at, kind: e.kind, name: e.name, from: e.from_pos, to: e.to_pos}))};
}

// THE 15-MINUTE STAFF RUNS: every company whose today's record is stored and still has trains left, at most once per
// STAFF_GAP_MS. Stops for the day when Torn shows 0 trains; the next daily read (with the new day's trains) starts
// it again. A company with no stored record yet (18:00 until its daily read) is not read.

// =====================================================================================================
// RANKINGS (Dec 19 2026). The user's decisions: a Rankings tab on the Hub (and its own tab in the script, replacing the
// Finance section); compare against "Everyone of your type"; all six sections (standing, movement, star decisions,
// re-rank forecast, rival history, role composition); one month of history; ONLY THE SAME REPORT DAY IS EVER COMPARED.
// Data: the midnight snapshot (field_day, every company, report day = the 18:00 report it holds) + the 18:00 BAND READS:
// "For companies within your band, (+/- 1star) I want the normal API checks to pull the daily data at 18:00 TCT. Ensure
// this does not overwhelm the API request allowance" -> a toggle "Within Your Range (Count of API calls)" / "All (Count of
// API calls)" (All = every company of your type: "Your company type. Snapshot can deal with all other company types."),
// an enable/disable on the Hub, Hub API key only ("not available solely through the script, to ensure data is pulled
// every day and on time"), "Midnight snapshot can cover any data that was not pulled". Rankings start OFF; default
// mode "range".
// BAND READ: Torn v2 company/search, 100 companies a call, one star level at a time (filters type + rating) or the whole
// type. Tested Dec 19 2026: rating filter and paging work; the figures are live (today's report after 18:00).
// Schedule: every 5 minutes 18:05-18:40, plus 19:00 (RANK_READS = 9 reads at most), stopping as soon as every company
// has updated. A company counts as UPDATED once any of its daily/weekly income or customers differs from its previous
// report day in the snapshot (Torn processes companies one by one from 18:00); at the 19:00 try any company still
// showing the day before's figures is kept as UNCONFIRMED. The midnight snapshot then verifies each row (band_day.snap_diff).
// =====================================================================================================
const RANK_READS = 9;
const RANK_REFRESH_MS = 2 * 60 * 1000;   // Dec 25 2026: "2 minute cooldown on rankings refresh."                      // 18:05, 18:10, ... 18:40 and 19:00
const rankCfgDefault = () => ({on: false, mode: "range"});
async function rankCfg(env, cid) {
  const r = await env.DB.prepare("SELECT v FROM kv WHERE k = ?").bind("rank:" + cid).first();
  let c = null; try { c = r ? JSON.parse(r.v) : null; } catch (e) { c = null; }
  return Object.assign(rankCfgDefault(), c || {});
}
// the latest report day the snapshot has saved for a type, and the company's stars on it
async function rankLatest(env, type) {
  const r = await env.DB.prepare("SELECT day FROM field_run WHERE type = ? AND complete = 1 ORDER BY day DESC LIMIT 1").bind(type).first();
  return r ? r.day : null;
}
// what a read costs: the star levels in range (your stars +/- 1) and pages of 100 per level, or the whole type
async function rankCost(env, type, cid) {
  const day = await rankLatest(env, type);
  if (!day) return null;
  const me = cid ? await env.DB.prepare("SELECT rating FROM field_day WHERE type = ? AND day = ? AND company_id = ?").bind(type, day, cid).first() : null;
  const per = {}; (((await env.DB.prepare("SELECT rating, COUNT(*) n FROM field_day WHERE type = ? AND day = ? GROUP BY rating").bind(type, day).all()).results) || []).forEach(r => { per[r.rating] = r.n; });
  const stars = me ? me.rating : null, levels = stars == null ? [] : [stars - 1, stars, stars + 1].filter(x => x >= 0 && x <= 10);
  const rc = levels.reduce((t, l) => t + (per[l] || 0), 0), rp = levels.reduce((t, l) => t + Math.max(1, Math.ceil((per[l] || 0) / 100)), 0);
  const ac = Object.values(per).reduce((t, n) => t + n, 0), ap = Math.max(1, Math.ceil(ac / 100));
  return {day, stars, levels, range: {companies: rc, calls: rp, max: rp * RANK_READS}, all: {companies: ac, calls: ap, max: ap * RANK_READS}};
}
// THE 18:00 BAND READ - one run (called by the timer at 18:05-18:40 every 5 minutes and at 19:00)
// RETIRED SCHEDULE Dec 25 2026: runBand (every 5 minutes 18:05-18:40 + 19:00) is no longer called - user: "Require a
// manual refresh to update the rankings information." Kept for bandType's history; op rank_refresh reads one type.
async function runBand(env, final) {
  const day = hubDay(), prevDay = addDays(day, -1), sunday = new Date(day + "T12:00:00Z").getUTCDay() === 0;
  const users = (await env.DB.prepare("SELECT * FROM users WHERE director = 1 AND key_state = 'ok' AND key_sealed IS NOT NULL AND company_id IS NOT NULL AND company_type IS NOT NULL ORDER BY last_pull DESC").all()).results || [];
  // per company type: the union of what its enabled directors asked for (any "all" = the whole type)
  const byType = new Map();
  for (const u of users) {
    const c = await rankCfg(env, u.company_id); if (!c.on) continue;
    const cost = await rankCost(env, u.company_type, u.company_id); if (!cost) continue;
    const t = byType.get(u.company_type) || {u, all: false, levels: new Set()};
    if (c.mode === "all") t.all = true; cost.levels.forEach(l => t.levels.add(l));
    byType.set(u.company_type, t);
  }
  for (const [type, t] of byType) await bandType(env, type, t, final, false);
}
// ONE BAND READ of one company type (Dec 25 2026: split out of runBand for the manual "Refresh rankings" - op
// rank_refresh; the scheduled 18:05-19:00 reads are no longer run). t = {u: the director whose key reads, all: true for
// every company of the type / false for t.levels (star levels)}. manual = a refresh: always reads (no "done" / Sunday
// wait), and never marks unchanged companies "unconfirmed" (the midnight snapshot settles those).
// the benchmark's companies, from the latest complete snapshot day for the type (no Torn calls)
async function benchTargets(env, cid, type) {
  const run = await env.DB.prepare("SELECT day FROM field_run WHERE type = ? AND complete = 1 ORDER BY day DESC LIMIT 1").bind(type).first();
  if (!run) return null;
  const me = await env.DB.prepare("SELECT rating, hired FROM field_day WHERE type = ? AND day = ? AND company_id = ?").bind(type, run.day, cid).first();
  if (!me || me.rating == null || !(me.hired > 0)) return {day: run.day, me: me || null, list: []};
  const list = (await env.DB.prepare(`SELECT company_id AS id, name, rating, weekly_income AS weekly, hired FROM field_day
      WHERE type = ? AND day = ? AND company_id != ? AND rating IN (?, ?) AND hired > 0 AND hired BETWEEN ? AND ? AND weekly_income > 0
      ORDER BY CAST(weekly_income AS REAL) / hired DESC LIMIT ?`).bind(type, run.day, cid, me.rating, me.rating + 1, me.hired - BENCH_SIZE, me.hired + BENCH_SIZE, BENCH_N).all()).results || [];
  list.forEach(r => { r.perEmp = Math.round(r.weekly / r.hired); });
  return {day: run.day, me, list};
}
// saved staff lists for those companies: {id: {at, count, comp}} (only lists younger than BENCH_TTL count)
async function benchSaved(env, ids) {
  const out = {};
  for (const id of ids) {
    const hit = await env.DB.prepare("SELECT at, v FROM kv WHERE k = ?").bind("comp:" + id).first();
    if (hit && Date.now() - hit.at < BENCH_TTL) { try { out[id] = Object.assign({at: hit.at}, JSON.parse(hit.v)); } catch (e) { /* unreadable: read again */ } }
  }
  return out;
}
// Refresh rankings: read up to BENCH_READS of the benchmark's missing / out-of-date staff lists with the director's key
async function benchTopUp(env, u, key) {
  const T = await benchTargets(env, u.company_id, u.company_type);
  if (!T || !T.list.length) return {read: 0, missing: 0};
  const have = await benchSaved(env, T.list.map(c => c.id));
  const todo = T.list.filter(c => !have[c.id]).slice(0, BENCH_READS);
  let read = 0;
  for (const c of todo) {
    if (read) await sleep(TORN_GAP_MS);
    try {
      // [Torn API call - TornCompanyDirector] v2 company/<id>/employees - a benchmark company's staff list (positions only)
      const r = await torn(`https://api.torn.com/v2/company/${c.id}/employees?striptags=true&key=${encodeURIComponent(key)}`);
      const lst = r && (r.employees || r.company_employees);
      const arr = Array.isArray(lst) ? lst : lst && typeof lst === "object" ? Object.keys(lst).map(k => lst[k]) : [];
      const comp = {};
      arr.forEach(e => { const pos = (e.position && e.position.name) || e.position || ""; if (pos) comp[pos] = (comp[pos] || 0) + 1; });
      await env.DB.prepare("INSERT INTO kv (k, at, v) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at, v = excluded.v").bind("comp:" + c.id, Date.now(), JSON.stringify({count: arr.length, comp})).run();
      read++;
    } catch (e) {
      if (await keyFailed(env, u, e)) break;
      if (e.code === 5) break;    // too many requests: the rest waits for the next press
      read++;                     // counted as a call made
    }
  }
  return {read, missing: Math.max(0, T.list.filter(c => !have[c.id]).length - todo.length)};
}
async function bandType(env, type, t, final, manual) {
  const day = hubDay(), prevDay = addDays(day, -1), sunday = new Date(day + "T12:00:00Z").getUTCDay() === 0;
  {
    const sk = "band:" + type + ":" + day;
    const sr = await env.DB.prepare("SELECT v FROM kv WHERE k = ?").bind(sk).first();
    let st = null; try { st = sr ? JSON.parse(sr.v) : null; } catch (e) { st = null; }
    st = st || {reads: 0, calls: 0, total: 0, updated: 0, unconfirmed: 0, done: false};
    if (st.done && !manual) return st;
    // Dec 20 2026 (user chose "1-3" for rivals' star ratings): on a SUNDAY report day Torn changes a company's stars a
    // minute or two after its report, so the evening doesn't end when every company has updated - it waits for the 19:00
    // read (sundayWait), which re-reads them all once every star change has landed
    if (st.sundayWait && !final && !manual) return st;
    let key; try { key = await openKey(env, t.u.key_sealed); } catch (e) { return {error: "stored key unreadable"}; }
    // the previous report day's figures (snapshot) to tell an updated company from one Torn hasn't processed yet
    const prev = new Map((((await env.DB.prepare("SELECT company_id, weekly_income, daily_income, weekly_customers, daily_customers FROM field_day WHERE type = ? AND day = ?").bind(type, prevDay).all()).results) || []).map(r => [r.company_id, r]));
    const have = new Set((((await env.DB.prepare("SELECT company_id FROM band_day WHERE type = ? AND day = ? AND status = 'updated'").bind(type, day).all()).results) || []).map(r => r.company_id));
    const filters = t.all ? ["type:Equal:" + type] : [...t.levels].sort().map(l => "type:Equal:" + type + ",rating:Equal:" + l);
    const seen = []; let calls = 0, err = null;
    for (const f of filters) {
      for (let off = 0; off < 5000; off += 100) {
        let d;
        // [Torn API call - TornCompanyDirector] v2 company/search - Rankings 18:00 band read (one page of 100)
        try { d = await torn(`https://api.torn.com/v2/company/search?filters=${encodeURIComponent(f)}&limit=100&offset=${off}&key=${encodeURIComponent(key)}`); }
        catch (e) { err = e.code ? "Torn " + e.code : e.message; if (await keyFailed(env, t.u, e)) err += " (key)"; break; }
        calls++;
        const list = Array.isArray(d && (d.search || d.companies || d.results)) ? (d.search || d.companies || d.results) : [];
        list.forEach(c => seen.push(c));
        await sleep(TORN_GAP_MS);
        if (list.length < 100) break;
      }
      if (err) break;
    }
    const now = Date.now(), up = [], unc = [], again = [];
    // Dec 20 2026: one row per company - a company that changed stars between two star-level searches can come back
    // twice; the later search (read later) wins
    const once = new Map(); seen.forEach(c => { const id = num(c.id); if (id) once.set(id, c); });
    for (const c of once.values()) {
      const id = num(c.id); if (!id) continue;
      // already updated earlier this evening: its figures are final, but its STAR RATING is refreshed from every later
      // read (Torn changes stars just after the report - the latest reading wins)
      if (have.has(id)) { if (num(c.rating) != null) again.push([id, num(c.rating)]); continue; }
      const row = [id, String(c.name || ""), num(c.rating), num(c.income && c.income.weekly), num(c.income && c.income.daily),
        num(c.customers && c.customers.weekly), num(c.customers && c.customers.daily), num(c.employees && c.employees.hired), num(c.employees && c.employees.capacity)];
      const p = prev.get(id);
      const changed = !p || p.daily_income !== row[4] || p.weekly_income !== row[3] || p.daily_customers !== row[6] || p.weekly_customers !== row[5];
      if (changed) up.push(row); else if (final) unc.push(row);
    }
    const ins = `INSERT INTO band_day (type, day, company_id, name, rating, weekly_income, daily_income, weekly_customers, daily_customers, hired, capacity, read_at, status)
      SELECT ?, ?, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'), json_extract(value, '$[4]'),
        json_extract(value, '$[5]'), json_extract(value, '$[6]'), json_extract(value, '$[7]'), json_extract(value, '$[8]'), ?, ? FROM json_each(?) WHERE true
      ON CONFLICT(type, day, company_id) DO UPDATE SET name = excluded.name, rating = excluded.rating, weekly_income = excluded.weekly_income,
        daily_income = excluded.daily_income, weekly_customers = excluded.weekly_customers, daily_customers = excluded.daily_customers,
        hired = excluded.hired, capacity = excluded.capacity, read_at = excluded.read_at, status = excluded.status`;
    const stm = [];
    for (let i = 0; i < up.length; i += 500) stm.push(env.DB.prepare(ins).bind(type, day, now, "updated", JSON.stringify(up.slice(i, i + 500))));
    for (let i = 0; i < unc.length; i += 500) stm.push(env.DB.prepare(ins).bind(type, day, now, "unconfirmed", JSON.stringify(unc.slice(i, i + 500))));
    for (let i = 0; i < again.length; i += 500) stm.push(env.DB.prepare(`UPDATE band_day SET rating = (SELECT json_extract(j.value, '$[1]') FROM json_each(?1) j WHERE json_extract(j.value, '$[0]') = band_day.company_id)
      WHERE type = ?2 AND day = ?3 AND company_id IN (SELECT json_extract(value, '$[0]') FROM json_each(?1))`).bind(JSON.stringify(again.slice(i, i + 500)), type, day));
    const total = once.size || st.total;
    const updated = have.size + up.length;
    st = {reads: st.reads + 1, calls: st.calls + calls, total, updated, unconfirmed: unc.length, last: now, mode: t.all ? "all" : "range",
      levels: [...t.levels].sort(), done: !err && total > 0 && (final || (updated >= total && !sunday)), error: err};
    if (!err && total > 0 && updated >= total && sunday && !final) st.sundayWait = true;
    stm.push(env.DB.prepare("INSERT INTO kv (k, at, v) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at, v = excluded.v").bind(sk, now, JSON.stringify(st)));
    await env.DB.batch(stm);
    await log(env, "band", !err, `type ${type} day ${day} | ${manual ? "refresh · " : ""}${t.all ? "all" : "range " + st.levels.join(",") + "★"} | ${calls} calls | ${updated} of ${total} updated`
      + (unc.length ? `, ${unc.length} unconfirmed` : "") + (err ? " | stopped: " + err : "") + (st.done ? " | done" : ""));
    return st;
  }
}
// MIDNIGHT-ONLY SNAPSHOT (Dec 19 2026) - the user: "Snapshot checks at midnight." + asked whether they need to recur
// after a new snapshot is registered (answer given: no). Torn builds the file at 00:00 TCT with the 18:00 report just
// gone (watched Dec 17-19). So: from 00:00, every 30 minutes until the file for report day hubDay() is saved, then
// nothing until the next midnight. Before 18:00 only - after 18:00 hubDay() is the new report, whose file comes at 00:00.
async function snapNeeded(env) {
  const h = new Date(Date.now()).getUTCHours(); if (h >= 18) return false;
  const r = await env.DB.prepare("SELECT v FROM kv WHERE k = 'snap:day'").first();
  let have = r ? r.v : null;
  if (!have) { const f = await env.DB.prepare("SELECT MAX(day) d FROM field_run WHERE complete = 1").first(); have = f && f.d; }
  return !have || have < hubDay();
}
// HOURLY COMPANY SNAPSHOT - user, Dec 17 2026: "Run this command hourly and always save the result. Even if there's
// no change, an hourly call costs almost nothing and can keep the HUB relatively up to date for ranking/etc."
// The user's choices (Dec 17 2026): save the companies only when the file has changed, but log every call; keep ALL
// 39 company types; the snapshot REPLACES the paged company search (pullField) for Rankings, star bands and the
// re-rank forecast. The Hub is on Cloudflare Workers Paid.
// Torn v2 company/snapshot (public key level, standalone selection): ONE call returns a CSV of every company of every
// type - columns id, name, created_at, days_old, image, type, rating, director_id, employees_hired,
// employees_capacity, daily_income, daily_customers, weekly_income, weekly_customers, applications_allowed.
// Measured Dec 17 2026: 15,564 companies, 1.6 MB, ~0.3 s; two reads 46 s apart were byte-identical (Torn builds it
// once a day); the file read at 07:16 TCT held companies created up to 20:18 TCT the evening before, i.e. it is built
// some time after the 18:00 report.
// WHICH DAY a new file belongs to: the report day at the moment it is first seen (hubDay()). A file built after the
// 18:00 report is first seen within the hour, so it lands on that report's day; an unchanged file is never saved
// again, so yesterday's file can't be written under today's day. The log line checks this: for every Hub company in
// the file whose own day is stored, the snapshot's daily income should equal the stored one ("own check").
// Saved as: field_day rows (one per company; director_id / created_at / applications_allowed too) + field_run per
// type (complete = 1, so every Rankings / stars / rerank read works as before). image and days_old are not kept
// (a picture link; days_old follows from created_at). kv 'snap:hash' = the last saved file's SHA-256.
function parseCsv(text) {
  const rows = []; let row = [], f = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; continue; }
    if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(f); f = ""; if (row.length > 1 || row[0] !== "") rows.push(row); row = []; }
    else f += c;
  }
  if (f !== "" || row.length) { row.push(f); rows.push(row); }
  return rows;
}
async function pullSnapshot(env) {
  const users = (await env.DB.prepare("SELECT * FROM users WHERE key_state = 'ok' AND key_sealed IS NOT NULL ORDER BY last_pull DESC").all()).results || [];
  let lastErr = "no usable key";
  for (const u of users) {
    let key; try { key = await openKey(env, u.key_sealed); } catch (e) { continue; }
    let text;
    try {
      // [Torn API call - TornCompanyDirector] v2 company/snapshot - the daily CSV of every company (hourly check)
      const r = await fetch(`https://api.torn.com/v2/company/snapshot?comment=${API_COMMENT}&key=${encodeURIComponent(key)}`, {headers: {"User-Agent": "tcd-hub"}});
      text = await r.text();
      if (text.trimStart().startsWith("{")) {   // Torn answers errors as JSON
        let d; try { d = JSON.parse(text); } catch (e) { throw new Error("Torn answered with something unreadable (" + r.status + ")"); }
        if (d && d.error) { const e = new Error(d.error.error || "Torn error " + d.error.code); e.code = Number(d.error.code); throw e; }
        throw new Error("Torn answered without a CSV (" + r.status + ")");
      }
      if (!r.ok) throw new Error("Torn answered " + r.status);
    } catch (e) {
      lastErr = e.code ? "Torn " + e.code : e.message;
      if (await keyFailed(env, u, e)) continue;          // that key is out - try the next player's
      break;                                            // anything else (too many requests, Torn down): next hour
    }
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text)))].map(b => b.toString(16).padStart(2, "0")).join("");
    const prev = await env.DB.prepare("SELECT at, v FROM kv WHERE k = 'snap:hash'").first();
    if (prev && prev.v === hash) {
      const since = new Date(prev.at).toISOString().slice(0, 16).replace("T", " ");
      await log(env, "snapshot", true, `unchanged (file saved ${since} TCT) | ${text.length.toLocaleString("en-US")} bytes`);
      return "unchanged";
    }
    const rows = parseCsv(text), head = rows.shift() || [], col = {};
    head.forEach((h, i) => { col[h.trim()] = i; });
    const need = ["id", "type", "rating", "daily_income", "weekly_income"];
    if (need.some(n => col[n] === undefined)) { await log(env, "snapshot", false, "fail: the CSV is missing columns (" + head.join(",").slice(0, 200) + ")"); return "fail: columns"; }
    const g = (r, n) => (col[n] === undefined ? null : r[col[n]]);
    const list = rows.filter(r => num(g(r, "id")) && num(g(r, "type"))).map(r => [num(g(r, "type")), num(g(r, "id")), String(g(r, "name") || ""),
      num(g(r, "rating")), num(g(r, "weekly_income")), num(g(r, "daily_income")), num(g(r, "weekly_customers")), num(g(r, "daily_customers")),
      num(g(r, "employees_hired")), num(g(r, "employees_capacity")), num(g(r, "director_id")), num(g(r, "created_at")), num(g(r, "applications_allowed"))]);
    if (!list.length) { await log(env, "snapshot", false, "fail: the CSV had no companies"); return "fail: empty"; }
    const day = hubDay(), now = Date.now(), perType = {};
    list.forEach(c => { perType[c[0]] = (perType[c[0]] || 0) + 1; });
    // one statement per SNAP_CHUNK companies: the rows go in as one JSON parameter (D1 allows 100 bound values per
    // statement, so a plain multi-row INSERT would need thousands of statements)
    const ins = `INSERT INTO field_day (type, day, company_id, name, rating, weekly_income, daily_income, weekly_customers, daily_customers,
        hired, capacity, director_id, created_at, applications_allowed)
      SELECT json_extract(value, '$[0]'), ?, json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'),
        json_extract(value, '$[4]'), json_extract(value, '$[5]'), json_extract(value, '$[6]'), json_extract(value, '$[7]'),
        json_extract(value, '$[8]'), json_extract(value, '$[9]'), json_extract(value, '$[10]'), json_extract(value, '$[11]'), json_extract(value, '$[12]')
      FROM json_each(?) WHERE true
      ON CONFLICT(type, day, company_id) DO UPDATE SET name = excluded.name, rating = excluded.rating, weekly_income = excluded.weekly_income,
        daily_income = excluded.daily_income, weekly_customers = excluded.weekly_customers, daily_customers = excluded.daily_customers,
        hired = excluded.hired, capacity = excluded.capacity, director_id = excluded.director_id, created_at = excluded.created_at,
        applications_allowed = excluded.applications_allowed`;
    const st = [];
    for (let i = 0; i < list.length; i += SNAP_CHUNK) st.push(env.DB.prepare(ins).bind(day, JSON.stringify(list.slice(i, i + SNAP_CHUNK))));
    const runSt = env.DB.prepare(`INSERT INTO field_run (type, day, captured, companies, complete, by_pid) VALUES (?, ?, ?, ?, 1, ?)
        ON CONFLICT(type, day) DO UPDATE SET captured = excluded.captured, companies = excluded.companies, complete = 1, by_pid = excluded.by_pid`);
    Object.keys(perType).forEach(t => st.push(runSt.bind(Number(t), day, now, perType[t], u.pid)));
    st.push(env.DB.prepare("INSERT INTO kv (k, at, v) VALUES ('snap:hash', ?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at, v = excluded.v").bind(now, hash));
    // Dec 19 2026: the report day this file was saved for - the midnight-only schedule stops once it has today's file
    st.push(env.DB.prepare("INSERT INTO kv (k, at, v) VALUES ('snap:day', ?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at, v = excluded.v").bind(now, day));
    // Dec 19 2026: verify the day's 18:xx band reads against the snapshot (0 = same figures, 1 = the snapshot differed)
    st.push(env.DB.prepare(`UPDATE band_day SET snap_diff = CASE WHEN EXISTS (SELECT 1 FROM field_day f WHERE f.type = band_day.type AND f.day = band_day.day
        AND f.company_id = band_day.company_id AND f.daily_income IS band_day.daily_income AND f.weekly_income IS band_day.weekly_income
        AND f.daily_customers IS band_day.daily_customers AND f.weekly_customers IS band_day.weekly_customers AND f.rating IS band_day.rating) THEN 0 ELSE 1 END WHERE day = ?`).bind(day));
    // Dec 20 2026: rivals' star ratings too - the midnight file is built after every change, so its rating is the one kept
    st.push(env.DB.prepare(`UPDATE band_day SET rating = (SELECT f.rating FROM field_day f WHERE f.type = band_day.type AND f.day = band_day.day AND f.company_id = band_day.company_id)
      WHERE day = ? AND EXISTS (SELECT 1 FROM field_day f WHERE f.type = band_day.type AND f.day = band_day.day AND f.company_id = band_day.company_id AND f.rating IS NOT NULL AND f.rating IS NOT band_day.rating)`).bind(day));
    await env.DB.batch(st);
    // own check: the Hub's own stored days for this report day against the snapshot's daily income
    const mine = (await env.DB.prepare("SELECT company_id, daily_income FROM company_day WHERE day = ? AND daily_income IS NOT NULL").bind(day).all()).results || [];
    const byId = new Map(list.map(c => [c[1], c[5]]));
    const inFile = mine.filter(m => byId.has(m.company_id)), same = inFile.filter(m => byId.get(m.company_id) === m.daily_income).length;
    // Dec 20 2026: and each Hub company's star rating for that report day (Torn changes it just after the report; the
    // file is built later, so it has the new one) - corrected on the stored record (fixRating)
    const rateById = new Map(list.map(c => [c[1], c[3]]));
    let fixed = 0; for (const m of inFile) { if (await fixRating(env, m.company_id, day, rateById.get(m.company_id), "Torn's midnight company list").catch(() => false)) fixed++; }
    // the newest company's created_at: the file was built after that moment - with the time this new file was first
    // seen (the log line's own time) it brackets when Torn built it (Dec 17 2026, for the build-time watch)
    const newest = list.reduce((m, c) => Math.max(m, c[11] || 0), 0);
    const newestAt = newest ? new Date(newest * 1000).toISOString().slice(0, 16).replace("T", " ") + " TCT" : "unknown";
    await log(env, "snapshot", true, `new file -> day ${day} | ${list.length.toLocaleString("en-US")} companies, ${Object.keys(perType).length} types, newest company created ${newestAt}, `
      + `${text.length.toLocaleString("en-US")} bytes | own check: ${inFile.length ? same + " of " + inFile.length + " Hub companies match their stored daily income" + (fixed ? ", " + fixed + " star rating" + (fixed === 1 ? "" : "s") + " corrected" : "") : "no Hub company stored for this day yet"}`);
    return "saved " + list.length;
  }
  await log(env, "snapshot", false, "fail: " + lastErr);
  return "fail: " + lastErr;
}

// THE DAILY READ (18:05-19:00 TCT every 5 minutes, see wrangler.toml). Does only what today's report day is still
// missing, so the runs after a company's day is stored cost nothing for it.
// ---------------------------------------------------------------------------------------------------------------
// RECRUITMENT PLAYER LIST (Dec 27 2026). User: "For recruitment, there is an API call for the snapshot of all active
// users. Lets use this for building lists of possible applicants. /user/snapshot" then "Filters: Unemployed/Employed,
// Level Range, Account Age Range. Track contacted recruits. Hub only for now. Paid workers plan."
// Torn v2 user/snapshot (public key level, standalone selection): ONE call returns Torn's daily CSV of every active
// player (~9 MB; columns id, name, gender, signed_up, level, rank, donator, faction, company, job, spouse,
// display_case, bazaar, fed, fed_reason, time_played, awards). Pulled once per UTC day at the :00 / :30 ticks (not in
// the 18:xx daily window) with any working stored key; a file identical to the last saved one (same SHA-256) isn't
// saved again and the next tick tries again, so each day ends with that day's file. Read row by row (csvEach) so the
// 9 MB never becomes one big array; players in federal jail are left out. Saved in USNAP_CHUNK-row statements into
// recruit_pool (upsert by player id). No work stats: Torn keeps those private.
// Dec 27 2026 HISTORY ("Recently left a company"): the upsert compares each player with their stored row before it
// changes it - in a company before and not in that company now -> left_day = this file's day, left_company = the old
// company (SQLite evaluates every SET expression on the old row). Players missing from a file keep their row (day =
// the last file they were in) for RECRUIT_KEEP_DAYS, so a day away doesn't lose the history.
// ---------------------------------------------------------------------------------------------------------------
// RECRUIT_KEEP_DAYS (Dec 27 2026, user chose "1" of the cache plan: 14 days for players who drop off the list;
// contacted marks are kept for good)
const USNAP_CHUNK = 500, USNAP_BATCH = 40, RECRUIT_KEEP_DAYS = 14, RECRUIT_LEFT_DAYS = 7;
// Dec 28 2026 CITY JOBS (user picked "City job filter"): the file's job column; a player with no company whose job is
// one of Torn's city jobs (JobTypeEnum in Torn's v2 spec) is in a city job - Unemployed now means no company and no
// city job. The column's exact values weren't visible when this was built (assumed the job names, any case); each
// saved file logs its most common job values so this can be checked.
// Dec 28 2026 ACTIVE DAYS - user: "Add daily tracking for the 14 day window that players are cached. Show "Active
// 3/14 Days", 14 being the total number of cache'd days until we reach the max." Each player's time_played is kept
// (tp); when a new day's file shows it went up, that day counts as active. act_mask holds the last RECRUIT_ACT_DAYS
// days as bits (bit 0 = act_day, the day of the player's newest file; each newer file shifts it by the days between).
// The "of" number is the days tracked so far (kv usnap:actbase = the first file with time_played), up to 14.
// No backfill: Torn's snapshot only serves the current file (its `timestamp` parameter only gets past the API's
// short cache), so the count builds up from the first file after this change.
const CITY_JOBS = ["army", "casino", "education", "grocer", "law", "medical"], RECRUIT_ACT_DAYS = 14;
const CITY_SQL = "LOWER(TRIM(COALESCE(p.job, ''))) IN (" + CITY_JOBS.map(j => "'" + j + "'").join(", ") + ")";
const utcDay = ms => new Date(ms === undefined ? Date.now() : ms).toISOString().slice(0, 10);
async function usnapNeeded(env) {
  const r = await env.DB.prepare("SELECT v FROM kv WHERE k = 'usnap:day'").first();
  return !r || !r.v || r.v < utcDay();
}
/* RFC 4180 CSV, one callback per row (quoted fields may hold commas / newlines) - no array of every row */
function csvEach(text, onRow) {
  const n = text.length; let i = 0;
  while (i < n) {
    const f = [];
    for (;;) {
      let v;
      if (text.charCodeAt(i) === 34) {
        let j = i + 1; v = "";
        for (;;) { const q = text.indexOf('"', j); if (q < 0) { v += text.slice(j); j = n; break; } v += text.slice(j, q); if (text.charCodeAt(q + 1) === 34) { v += '"'; j = q + 2; } else { j = q + 1; break; } }
        i = j; while (i < n) { const c = text.charCodeAt(i); if (c === 44 || c === 10 || c === 13) break; i++; }
      } else {
        let j = i; while (j < n) { const c = text.charCodeAt(j); if (c === 44 || c === 10 || c === 13) break; j++; }
        v = text.slice(i, j); i = j;
      }
      f.push(v);
      if (text.charCodeAt(i) === 44) { i++; continue; }
      if (text.charCodeAt(i) === 13) i++;
      if (text.charCodeAt(i) === 10) i++;
      break;
    }
    if (f.length > 1 || f[0] !== "") onRow(f);
  }
}
async function pullUserSnapshot(env) {
  const users = (await env.DB.prepare("SELECT * FROM users WHERE key_state = 'ok' AND key_sealed IS NOT NULL ORDER BY last_pull DESC").all()).results || [];
  let lastErr = "no usable key";
  for (const u of users) {
    let key; try { key = await openKey(env, u.key_sealed); } catch (e) { continue; }
    let text;
    try {
      // [Torn API call - TornCompanyDirector] v2 user/snapshot - Torn's daily CSV of every active player (Recruitment)
      const r = await fetch(`https://api.torn.com/v2/user/snapshot?comment=${API_COMMENT}&key=${encodeURIComponent(key)}`, {headers: {"User-Agent": "tcd-hub"}});
      text = await r.text();
      if (text.trimStart().startsWith("{")) {   // Torn answers errors as JSON
        let d; try { d = JSON.parse(text); } catch (e) { throw new Error("Torn answered with something unreadable (" + r.status + ")"); }
        if (d && d.error) { const e = new Error(d.error.error || "Torn error " + d.error.code); e.code = Number(d.error.code); throw e; }
        throw new Error("Torn answered without a CSV (" + r.status + ")");
      }
      if (!r.ok) throw new Error("Torn answered " + r.status);
    } catch (e) {
      lastErr = e.code ? "Torn " + e.code : e.message;
      if (await keyFailed(env, u, e)) continue;          // that key is out - try the next player's
      break;                                            // anything else (too many requests, Torn down): next tick
    }
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text)))].map(b => b.toString(16).padStart(2, "0")).join("");
    const prev = await env.DB.prepare("SELECT at, v FROM kv WHERE k = 'usnap:hash'").first();
    if (prev && prev.v === hash) { await log(env, "usersnap", true, `unchanged | ${text.length.toLocaleString("en-US")} bytes`); return "unchanged"; }
    let col = null, bad = false, fed = 0;
    const list = [], jobs = {};
    csvEach(text, f => {
      if (!col) { col = {}; f.forEach((h, i) => { col[h.trim()] = i; }); if (["id", "level", "signed_up", "company"].some(c => col[c] === undefined)) bad = true; return; }
      if (bad) return;
      const g = c => (col[c] === undefined ? null : f[col[c]]);
      const id = num(g("id")); if (!id) return;
      const fv = g("fed"); if (fv && fv !== "0" && fv.toLowerCase() !== "false") { fed++; return; }
      const job = String(g("job") || "").trim().slice(0, 40), tpv = g("time_played");
      if (job) jobs[job] = (jobs[job] || 0) + 1;
      list.push([id, String(g("name") || ""), num(g("level")), num(g("signed_up")), num(g("company")) || 0, num(g("faction")) || 0, num(g("awards")), num(g("donator")), num(g("spouse")) || 0,
        job, tpv === null || tpv === "" ? null : num(tpv)]);
    });
    const hasTp = !!col && col.time_played !== undefined;
    text = null;
    if (bad || !col) { await log(env, "usersnap", false, "fail: the CSV is missing columns"); return "fail: columns"; }
    if (!list.length) { await log(env, "usersnap", false, "fail: the CSV had no players"); return "fail: empty"; }
    const day = utcDay(), now = Date.now();
    // Dec 28 2026: + job, tp (time_played) and the active-day bits (see RECRUIT_ACT_DAYS): shift by the days since the
    // player's last file, then set today's bit if time played went up since then
    const ins = `INSERT INTO recruit_pool (id, name, level, signed_up, company, faction, awards, donator, spouse, job, tp, act_mask, act_day, day)
      SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'),
        json_extract(value, '$[4]'), json_extract(value, '$[5]'), json_extract(value, '$[6]'), json_extract(value, '$[7]'), json_extract(value, '$[8]'),
        json_extract(value, '$[9]'), json_extract(value, '$[10]'), 0, ?1, ?1
      FROM json_each(?2) WHERE true
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, level = excluded.level, signed_up = excluded.signed_up, company = excluded.company,
        faction = excluded.faction, awards = excluded.awards, donator = excluded.donator, spouse = excluded.spouse, day = excluded.day, job = excluded.job,
        tp = COALESCE(excluded.tp, recruit_pool.tp), act_day = excluded.day,
        act_mask = (((COALESCE(recruit_pool.act_mask, 0) << MIN(${RECRUIT_ACT_DAYS}, MAX(0, CAST(ROUND(julianday(excluded.day) - julianday(COALESCE(recruit_pool.act_day, excluded.day))) AS INTEGER)))) & ${(1 << RECRUIT_ACT_DAYS) - 1})
          | (CASE WHEN recruit_pool.tp IS NOT NULL AND excluded.tp > recruit_pool.tp THEN 1 ELSE 0 END)),
        left_day = CASE WHEN COALESCE(recruit_pool.company, 0) <> 0 AND COALESCE(excluded.company, 0) <> COALESCE(recruit_pool.company, 0) THEN excluded.day ELSE recruit_pool.left_day END,
        left_company = CASE WHEN COALESCE(recruit_pool.company, 0) <> 0 AND COALESCE(excluded.company, 0) <> COALESCE(recruit_pool.company, 0) THEN recruit_pool.company ELSE recruit_pool.left_company END`;
    let st = [];
    for (let i = 0; i < list.length; i += USNAP_CHUNK) {
      st.push(env.DB.prepare(ins).bind(day, JSON.stringify(list.slice(i, i + USNAP_CHUNK))));
      if (st.length >= USNAP_BATCH) { await env.DB.batch(st); st = []; }
    }
    st.push(env.DB.prepare("DELETE FROM recruit_pool WHERE day < ?").bind(utcDay(now - RECRUIT_KEEP_DAYS * 864e5)));
    st.push(env.DB.prepare("DELETE FROM recruit_check WHERE at < ?").bind(now - RECRUIT_KEEP_DAYS * 864e5));   // Check now results: 14 days
    if (hasTp) st.push(env.DB.prepare("INSERT OR IGNORE INTO kv (k, at, v) VALUES ('usnap:actbase', ?, ?)").bind(now, day));   // first file with time played
    st.push(env.DB.prepare("INSERT INTO kv (k, at, v) VALUES ('usnap:hash', ?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at, v = excluded.v").bind(now, hash));
    st.push(env.DB.prepare("INSERT INTO kv (k, at, v) VALUES ('usnap:day', ?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at, v = excluded.v").bind(now, day));
    await env.DB.batch(st);
    const topJobs = Object.entries(jobs).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => k + " " + n.toLocaleString("en-US")).join(", ");
    await log(env, "usersnap", true, `saved ${list.length.toLocaleString("en-US")} players (${fed.toLocaleString("en-US")} in federal jail left out)${hasTp ? "" : " | no time_played column"} | jobs: ${topJobs || "none"}`);
    return "saved";
  }
  await log(env, "usersnap", false, "fail: " + lastErr);
  return "fail";
}

// FACTION NAMES (Dec 28 2026). User: "Recruitment tab. Factions are showing up as their ID, is there a way to pull the
// faction names without excessive API pulls?" then "faction snapshot is the way to go. build and deploy this."
// Torn v2 faction/snapshot: ONE call returns Torn's daily CSV of factions. Pulled once per UTC day at the :00 / :30
// ticks after the player list, never in the 18:xx window, with the same rules as pullUserSnapshot (any working stored
// key, a file identical to the last saved one isn't saved again and the next tick tries again). Only faction id -> name
// is kept, in faction_name, replaced by each new file (rows not in the newest file are removed). The Recruitment list
// joins it, so a faction created after the newest file shows its id until the next day's file.
// The CSV's column names weren't visible when this was built: the id is read from "id" (or "faction_id") and the name
// from "name" (or "faction_name"); if neither is there the log line lists the header so it can be fixed.
const FSNAP_CHUNK = 500, FSNAP_BATCH = 40;
async function fsnapNeeded(env) {
  const r = await env.DB.prepare("SELECT v FROM kv WHERE k = 'fsnap:day'").first();
  return !r || !r.v || r.v < utcDay();
}
async function pullFactionSnapshot(env) {
  const users = (await env.DB.prepare("SELECT * FROM users WHERE key_state = 'ok' AND key_sealed IS NOT NULL ORDER BY last_pull DESC").all()).results || [];
  let lastErr = "no usable key";
  for (const u of users) {
    let key; try { key = await openKey(env, u.key_sealed); } catch (e) { continue; }
    let text;
    try {
      // [Torn API call - TornCompanyDirector] v2 faction/snapshot - Torn's daily CSV of factions (Recruitment faction names)
      const r = await fetch(`https://api.torn.com/v2/faction/snapshot?comment=${API_COMMENT}&key=${encodeURIComponent(key)}`, {headers: {"User-Agent": "tcd-hub"}});
      text = await r.text();
      if (text.trimStart().startsWith("{")) {   // Torn answers errors as JSON
        let d; try { d = JSON.parse(text); } catch (e) { throw new Error("Torn answered with something unreadable (" + r.status + ")"); }
        if (d && d.error) { const e = new Error(d.error.error || "Torn error " + d.error.code); e.code = Number(d.error.code); throw e; }
        throw new Error("Torn answered without a CSV (" + r.status + ")");
      }
      if (!r.ok) throw new Error("Torn answered " + r.status);
    } catch (e) {
      lastErr = e.code ? "Torn " + e.code : e.message;
      if (await keyFailed(env, u, e)) continue;          // that key is out - try the next player's
      break;                                            // anything else (too many requests, Torn down): next tick
    }
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text)))].map(b => b.toString(16).padStart(2, "0")).join("");
    const prev = await env.DB.prepare("SELECT at, v FROM kv WHERE k = 'fsnap:hash'").first();
    if (prev && prev.v === hash) { await log(env, "factionsnap", true, `unchanged | ${text.length.toLocaleString("en-US")} bytes`); return "unchanged"; }
    let col = null, ic = -1, nc = -1, head = "";
    const list = [];
    csvEach(text, f => {
      if (!col) { col = {}; f.forEach((h, i) => { col[h.trim().toLowerCase()] = i; }); head = f.map(h => h.trim()).join(", ").slice(0, 300);
        ic = col.id ?? col.faction_id ?? -1; nc = col.name ?? col.faction_name ?? -1; return; }
      if (ic < 0 || nc < 0) return;
      const id = num(f[ic]), name = String(f[nc] || "").trim();
      if (id && name) list.push([id, name.slice(0, 80)]);
    });
    text = null;
    if (!col || ic < 0 || nc < 0) { await log(env, "factionsnap", false, "fail: no id / name column (header: " + (head || "none") + ")"); return "fail: columns"; }
    if (!list.length) { await log(env, "factionsnap", false, "fail: the CSV had no factions"); return "fail: empty"; }
    const day = utcDay(), now = Date.now();
    const ins = `INSERT INTO faction_name (id, name, day) SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), ? FROM json_each(?) WHERE true
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, day = excluded.day`;
    let st = [];
    for (let i = 0; i < list.length; i += FSNAP_CHUNK) {
      st.push(env.DB.prepare(ins).bind(day, JSON.stringify(list.slice(i, i + FSNAP_CHUNK))));
      if (st.length >= FSNAP_BATCH) { await env.DB.batch(st); st = []; }
    }
    st.push(env.DB.prepare("DELETE FROM faction_name WHERE day < ?").bind(day));   // replaced by the newest file
    st.push(env.DB.prepare("INSERT INTO kv (k, at, v) VALUES ('fsnap:hash', ?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at, v = excluded.v").bind(now, hash));
    st.push(env.DB.prepare("INSERT INTO kv (k, at, v) VALUES ('fsnap:day', ?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at, v = excluded.v").bind(now, day));
    await env.DB.batch(st);
    await log(env, "factionsnap", true, `saved ${list.length.toLocaleString("en-US")} faction names`);
    return "saved";
  }
  await log(env, "factionsnap", false, "fail: " + lastErr);
  return "fail";
}

// COMPANY SNAPSHOT RETENTION (Dec 27 2026). User asked for "a reasonable sized cache ... I want to preserve the
// already-collected data, but I also don't want to overload the server with excess unnecessary data" and chose "2":
// every company type a Hub company belongs to is kept for good; every other type keeps FIELD_KEEP_DAYS report days
// (enough for Rankings, star estimates and the Sunday re-rank forecast). Each Hub company's own daily records
// (company_day) are never trimmed here. Runs once per daily run, one statement per type (the field_day primary key
// starts with type, day), and logs what it removed.
const FIELD_KEEP_DAYS = 90;
async function pruneField(env) {
  const keep = new Set(((await env.DB.prepare("SELECT DISTINCT company_type t FROM users WHERE director = 1 AND company_type IS NOT NULL").all()).results || []).map(r => Number(r.t)));
  const types = ((await env.DB.prepare("SELECT DISTINCT type FROM field_run").all()).results || []).map(r => Number(r.type)).filter(t => !keep.has(t));
  if (!types.length) return 0;
  const cut = new Date(Date.parse(hubDay() + "T12:00:00Z") - FIELD_KEEP_DAYS * 864e5).toISOString().slice(0, 10);
  const st = [];
  types.forEach(t => {
    st.push(env.DB.prepare("DELETE FROM field_day WHERE type = ? AND day < ?").bind(t, cut));
    st.push(env.DB.prepare("DELETE FROM field_run WHERE type = ? AND day < ?").bind(t, cut));
  });
  const res = await env.DB.batch(st);
  const gone = res.filter((r, i) => i % 2 === 0).reduce((n, r) => n + ((r && r.meta && r.meta.changes) || 0), 0);
  if (gone) await log(env, "prune", true, `company snapshot: removed ${gone.toLocaleString("en-US")} rows older than ${cut} of ${types.length} other company types (kept for good: ${[...keep].join(", ") || "none"})`);
  return gone;
}

async function runDaily(env) {
  const users = (await env.DB.prepare("SELECT * FROM users WHERE key_state = 'ok' AND key_sealed IS NOT NULL").all()).results || [];
  let done = 0, have = 0, bad = 0;
  // own companies: one director per company is enough (two directors can't exist, but a key may be stored twice
  // over time) - the first key that works wins
  const seen = new Set();
  // the 18:05 run is "timer"; the later 5-minute reads (Torn hadn't processed the company yet) are "retry"
  const nowD = new Date(Date.now());
  const source = nowD.getUTCHours() === REPORT_HOUR && nowD.getUTCMinutes() < WINDOW_START_MIN + 4 ? "timer" : "retry";
  let notyet = 0;
  for (const u of users) {
    if (!u.director || !u.company_id || seen.has(u.company_id)) continue;
    const r = await pullCompany(env, u, source);
    if (r === "done") { done++; seen.add(u.company_id); await sleep(TORN_GAP_MS); }
    else if (r === "have") { have++; seen.add(u.company_id); }
    else if (r === "notyet") { notyet++; await sleep(TORN_GAP_MS); }
    else if (r.startsWith("fail")) bad++;
  }
  // Dec 17 2026: the field of each company type is no longer read here - the hourly snapshot (pullSnapshot) saves
  // every type's company list from one Torn call.
  // housekeeping: the run log keeps 60 days
  await env.DB.prepare("DELETE FROM run_log WHERE at < ?").bind(Date.now() - 60 * 864e5).run();
  await pruneField(env).catch(e => log(env, "prune", false, "crashed: " + (e && e.message)));
  // nothing new this run (every company already stored): no log line, so the 5-minute runs don't flood it
  if (!done && !bad && !notyet) return "nothing to do";
  const note = `day ${hubDay()} | companies: ${done} read, ${have} already had, ${notyet} not processed by Torn yet, ${bad} failed`;
  await log(env, "daily", bad === 0, note);
  return note;
}

// =====================================================================================================
// OPS - POST /api {s, op, ...}
//   me                      who am I, key state, what the Hub last did, `warning` (collection warning line or null)
//   pull                    "Update HUB" (10-minute limit): today missing -> read my company (rollover check) + my
//                           type's field now; today stored -> a staff update (employees + trains). Dec 7 2026: a
//                           stored day is never re-read ("Records never change once they are processed.")
//   history {days}          (director) my company's stored days, summary columns + source (default 120, max 800)
//   day {day}               (director) my company's full stored record for one day: Torn's whole answer, or for an
//                           imported day {console: <the Company Console's snapshot>}
//   export                  (director) every stored day with its full record - "Download my data"
//   import {days:{YYYY-MM-DD: snapshot}}   (director) Company Console history; never overwrites a stored day;
//                           at most IMPORT_MAX_DAYS per request -> {added, skipped, invalid}
//   days {days:[...]}       (director) full records for up to 31 listed days - the script's History cache
//   overview                (director, Dec 11 2026) the Hub page's data: every day's summary (imports included), the
//                           newest employees (staff update over the record) and the company's collection log
//   latest                  (director) the newest day the Hub COLLECTED (not imported) with its full record - what
//                           every tab of the script shows - plus `staff` (the newest 15-minute staff update)
//   reference               torn/companies (position stat requirements), cached a week on the Hub
//   compositions {ids:[...]}   up to 8 rival companies' position counts, each cached a day on the Hub
//   settings_get            OPT-IN SETTINGS SYNC (user, Dec 7 2026: "Yes, make this an opt-in setting."): the copy
//                           saved by "Sync settings between devices" -> {updated, data} (updated null = none)
//   settings_put {data, updated}   save it (newest `updated` wins; at most SETTINGS_MAX bytes)
//   settings_delete         remove it (the script does this when sync is turned off)
//   check {ids:[...]}       Hiring: up to 10 players' public profiles (name, level, age, last action, job,
//                           status); one request per 10 s
//   field {day}             the field of my company type on a day (default: latest complete capture)
//   field_days              which days the field was captured
//   stars {weeks}           per captured Sunday (default 8, max 52) + the latest day: for each rating, how many
//                           companies and their lowest / highest weekly income - what the star-threshold tracker draws
//   data                    what the Hub holds for my company: each stored day (when collected, size) + the
//                           shared field's size
//   delete_day {day}        (director) delete one stored day        delete_data   (director) delete every stored day
//   signout                 "Logout - Continue Collection": clear this browser's pass only; key and collection stay
//   logout                  "Logout - Stop Collection": remove my stored key -> collection stops, signed out
//                           everywhere; stored days are kept
//   logout_delete {confirm:"DELETE"}   "Logout - Stop Collection & Delete Data": remove my key AND (director) every
//                           stored day of my company
//   forget {data}           older name for the two above (data:true = also delete)
// =====================================================================================================
async function doApi(env, ctx, req) {
  let b; try { b = await body(req); } catch (e) { return fail(e.message); }
  const pid = await readSession(env, b.s || cookieSession(req));
  if (!pid) return fail("Sign in again.", 401, {signin: true});
  const self = await env.DB.prepare("SELECT * FROM users WHERE pid = ?").bind(pid).first();
  // LOGGED OUT = no stored key (user, Dec 6 2026: "Logging out would stop collection"). Logging out removes the
  // key, and a player with no key is signed out on EVERY device - an old session stops working without any
  // session list to keep. (A key Torn rejected, state 'bad', still lets them in to see why and sign in again.
  // A shared viewer, state 'viewer', never had a key stored.)
  if (!self || self.key_state === "none") return fail("Sign in again.", 401, {signin: true});
  const op = String(b.op || "");
  const LEAVE_OPS = ["signout", "logout", "logout_delete", "forget"];
  // SHARED COMPANY (Dec 14 2026): `company` names a company shared with this player -> read-only, as that company.
  let u = self, viewing = null;
  // Dec 16 2026: on a shared company the stored key is the DIRECTOR's - a problem with it must not sign the viewer
  // out (that would drop their session over someone else's key). Only the key's own owner is asked to sign in again.
  const keyGone = () => u.viewer ? fail("The director's stored key isn't usable right now, so this can't be read from Torn.", 409, {owner_key: true})
    : fail("Your stored key isn't usable - sign in again.", 409, {signin: true});
  const co = num(b.company);
  if (co && !(self.director && co === self.company_id) && !LEAVE_OPS.includes(op)) {
    const sh = await env.DB.prepare("SELECT owner_pid, last_view FROM shares WHERE company_id = ? AND viewer_pid = ?").bind(co, pid).first();
    if (!sh) return fail("This company isn't shared with you any more.", 403, {not_shared: true});
    if (!VIEW_OPS.has(op)) return fail("A shared company is read-only.", 403, {read_only: true});
    const owner = await env.DB.prepare("SELECT * FROM users WHERE pid = ?").bind(sh.owner_pid).first();
    if (!owner) return fail("This company isn't shared with you any more.", 403, {not_shared: true});
    viewing = {company_id: co, company_name: owner.company_name || "Company " + co, owner_pid: owner.pid, owner_name: owner.name || ""};
    // Dec 15 2026: the request runs AS THE DIRECTOR's account for that company (their key state, cooldowns and stored
    // key for Update HUB / Hiring checks / rival rosters / reference data - read on the Hub, never sent to the viewer).
    // `self` stays the signed-in player (me, sharedWith).
    u = Object.assign({}, owner, {director: 1, company_id: co, viewer: true, owner_pid: owner.pid, viewer_pid: pid});
    if (!sh.last_view || Date.now() - sh.last_view > 5 * 60000)
      await env.DB.prepare("UPDATE shares SET last_view = ? WHERE company_id = ? AND viewer_pid = ?").bind(Date.now(), co, pid).run();
  }
  // DIRECTORS ONLY: a stored player who isn't (or is no longer) a director can only log out - and a shared viewer
  // can also ask `me` (which lists what is shared with them) and read a shared company (above).
  if (!u.director && !LEAVE_OPS.includes(op) && !(self.key_state === "viewer" && op === "me"))
    return fail("Torn Company Director is for company directors only.", 403, {not_director: true, signin: true});
  const signedOut = {"Set-Cookie": setCookie("", 0)};

  // A company's stored days are its DIRECTOR's alone (user, Dec 6 2026: "Directors only.").
  const directorOnly = () => (!u.director || !u.company_id) ? fail("Only your company's director can see or change its stored days.", 403, {director_only: true}) : null;

  if (op === "me") {
    const last = await env.DB.prepare("SELECT at, ok, note FROM run_log WHERE kind = 'daily' ORDER BY id DESC LIMIT 1").first();
    const today = u.director && u.company_id ? await env.DB.prepare("SELECT captured, source, staff_at, trains_left FROM company_day WHERE company_id = ? AND day = ?").bind(u.company_id, hubDay()).first() : null;
    return json({ok: true, me: publicUser(self), day: hubDay(), today_captured: today ? today.captured : null, today_source: today ? today.source : null,
      last_run: last ? {at: last.at, ok: !!last.ok} : null, warning: u.director && u.company_id ? warningFor(u, today ? today.captured : null) : null,
      pull_ready_in: u.last_manual ? Math.max(0, MANUAL_GAP_MS - (Date.now() - u.last_manual)) : 0,
      settings_updated: ((await env.DB.prepare("SELECT updated FROM user_settings WHERE pid = ?").bind(viewing ? viewing.owner_pid : pid).first()) || {}).updated || null,
      // Dec 14 2026: the companies shared with this player, and (with `company`) the shared company being read
      shared: await sharedWith(env, pid), viewing,
      today_staff_at: today ? today.staff_at || null : null, today_trains_left: today ? today.trains_left : null,
      schedule: "18:05 TCT daily, every 5 minutes until Torn has processed the day (last try 19:00); an hourly backup of your company (skipped after a newer script reading); company list at midnight"});
  }

  if (op === "pull") {
    if (u.key_state !== "ok") return keyGone();
    if (u.last_manual && Date.now() - u.last_manual < MANUAL_GAP_MS) return fail("Update HUB can be used once a minute.", 429, {retry_in: MANUAL_GAP_MS - (Date.now() - u.last_manual)});
    await env.DB.prepare("UPDATE users SET last_manual = ? WHERE pid = ?").bind(Date.now(), u.pid).run();   // a viewer's Update HUB counts as the director's
    // UPDATE HUB (Dec 7 2026): today missing -> the daily read now (with the rollover check); today stored -> a staff
    // update (employees + trains) - a stored day's figures never change.
    // Dec 25 2026: one call either way - today stored -> a live reading (pullLive, which also stores the day if it turns
    // out to be processed); today missing -> the daily read
    const stored = await env.DB.prepare("SELECT 1 FROM company_day WHERE company_id = ? AND day = ?").bind(u.company_id, hubDay()).first();
    const r = stored ? {company: "have", staff: await pullLive(env, u, "pull")} : await collectFor(env, u, "pull");
    return json({ok: true, result: r, day: hubDay()});
  }

  // Dec 25 2026: op valuewatch removed with the value watch (user: "Remove value watch. This isnt necessary anymore.")

  // DAILY INCOME / EXPENSES BREAKDOWN (Dec 18 2026) - user: "Give a breakdown of the income/expenses each day for the
  // total profit." Their choices: on the Hub's Days tab and Overview; lines = income, wages (each employee's wage),
  // ads, profit, + stock bought, + income split by product. Profit stays income - wages - ad budget (the figure used
  // everywhere else); stock bought is shown as its own expense with a "profit after stock bought" line.
  // Stock bought = stock received that day (in stock - the day before's + sold; stockAnalysis) x the item's cost, for
  // items with a cost (a Mining Corp's own output has none). Products = each item's sold amount and sold worth.
  // Input: days [YYYY-MM-DD, …] (max 31). Reads only the Hub's stored records - no Torn calls.
  if (op === "breakdown") {
    const no = directorOnly(); if (no) return no;
    const want = [...new Set((Array.isArray(b.days) ? b.days : []).map(String).filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x)))].slice(0, 31);
    if (!want.length) return fail("No days asked for.", 400);
    const ask = [...new Set(want.concat(want.map(d => addDays(d, -1))))];
    const rows = ((await env.DB.prepare(`SELECT day, source, data, summary FROM company_day WHERE company_id = ? AND day IN (${ask.map(() => "?").join(",")})`)
      .bind(u.company_id, ...ask).all()).results) || [];
    const recs = {}, sums = {};
    rows.forEach(r => { let d = null, sm = null; try { d = JSON.parse(r.data); } catch (e) { d = null; } try { sm = JSON.parse(r.summary || "null"); } catch (e) { sm = null; }
      if (!sm || sm.sv !== SUMMARY_V) sm = summarize(d); recs[r.day] = {d, source: r.source}; sums[r.day] = sm || {}; });
    const out = want.filter(day => recs[day]).sort().map(day => {
      const sm = sums[day], d = recs[day].d || {}, prevDay = addDays(day, -1);
      // each employee's wage on that day's record (imported Company Console days carry their own employee list)
      let staff = [];
      if (d.company_employees) staff = Object.values(d.company_employees).filter(e => e && typeof e === "object")
        .map(e => ({name: String(e.name || ""), position: String(e.position || ""), wage: num(e.wage)}));
      else if (d.console && Array.isArray(d.console.emp)) staff = d.console.emp.map(e => ({name: String(e.name || ""), position: String(e.position || ""), wage: num(e.wage)}));
      staff.sort((a, b) => (b.wage || 0) - (a.wage || 0));
      const st = sm.stock, pv = sums[prevDay] && sums[prevDay].stock;
      // Dec 19 2026 (Overview revamp: "an indication of produced/remaining stock"): each product also carries what was
      // made / received that day (Torn's created_amount, else in stock - the day before's in stock + sold; blank when
      // the day before isn't stored or the sum comes out negative), what is left in stock, on order, and the storage
      const products = st ? st.items.map(i => { const p = pv ? pv.items.find(x => x.name === i.name) : null;
        let made = i.made != null ? i.made : (p && i.in != null && p.in != null && i.sold != null) ? i.in - p.in + i.sold : null;
        if (made != null && made < 0) made = null;
        // prev (Dec 19 2026, user: "Stock needs to show an indicator of stock that existed before that daily inventory,
        // and then the final count." e.g. 800 previous, 1500 made, 2100 sold, 200 current): the day before's in stock;
        // without that record, Torn's own made figure (created_amount) gives it as in stock - made + sold
        const prev = p && p.in != null ? p.in : (i.made != null && i.in != null && i.sold != null && i.in - i.made + i.sold >= 0 ? i.in - i.made + i.sold : null);
        return {name: i.name, sold: i.sold, worth: i.worth, price: i.price, made, prev, in: i.in, ord: i.ord, bought: i.cost > 0, unit: unitOf(i.name)}; }) : [];
      // received = in stock - the day before's in stock + sold (the same sum as the Stock tab's "made / received");
      // needs the day before's record; a negative result (a manual change the sum can't explain) counts as unknown
      const bought = [];
      if (st) st.items.forEach(i => { if (!(i.cost > 0)) return;
        const p = pv ? pv.items.find(x => x.name === i.name) : null;
        let qty = i.made != null ? i.made : (p && i.in != null && p.in != null && i.sold != null) ? i.in - p.in + i.sold : null;
        if (qty != null && qty < 0) qty = null;
        bought.push({name: i.name, qty, cost: i.cost, total: qty != null ? qty * i.cost : null}); });
      const bt = bought.filter(b => b.total != null);
      return {day, source: recs[day].source || null, income: sm.income ?? null, wages: sm.wages ?? null, ads: sm.ads ?? null, profit: sm.profit ?? null,
        staff, products, space: st ? st.space : null, bought, boughtTotal: bt.length ? bt.reduce((t, b) => t + b.total, 0) : (bought.length ? null : 0),
        boughtKnown: bought.every(b => b.total != null)};
    });
    return json({ok: true, days: out});
  }

  // RANKINGS (Dec 19 2026) - everything the Rankings tab shows; only ever one report day per comparison.
  //   settings + what a read costs; the latest snapshot report day (everyone of your type): your place overall and at
  //   your stars, the companies around you; movement over the last month (one place per full report day); star
  //   decisions (Sunday reports: final standing + companies that changed stars); rival history (the companies just above
  //   and below you); today's 18:00 band read (only its own updated companies, never mixed with the report day).
  if (op === "rankings") {
    if (!u.company_type || !u.company_id) return fail("No company on record for you.", 404);
    const type = u.company_type, cid = u.company_id, cfg = await rankCfg(env, cid), cost = await rankCost(env, type, cid);
    // Dec 25 2026: rankings always show (from the midnight snapshot); there's no on/off any more - only the director's
    // manual refresh (op rank_refresh) reads Torn. canRefresh / refresh_in: the director's own button and its wait.
    const lastRef = await kvRead(env, "rkref:" + cid);
    const out = {ok: true, on: true, mode: cfg.mode, canEdit: !u.viewer, canRefresh: !u.viewer && u.key_state === "ok", cost, hub_day: hubDay(),
      refresh_in: lastRef ? Math.max(0, RANK_REFRESH_MS - (Date.now() - lastRef.at)) : 0, refreshed_at: lastRef ? lastRef.at : null};
    // the company type's name for the "All <type>" toggle (Torn's public company list, cached on the Hub)
    try { const ref = await env.DB.prepare("SELECT v FROM kv WHERE k = 'ref:all'").first();
      const list = ref ? (JSON.parse(ref.v) || {}).companies : null, arr = Array.isArray(list) ? list : list ? Object.values(list) : [];
      const tn = arr.find(c => Number(c.id) === Number(type)); out.typeName = tn ? tn.name : null; } catch (e) { out.typeName = null; }
    const sd = await env.DB.prepare("SELECT v FROM kv WHERE k = 'snap:day'").first();
    out.snap_day = sd ? sd.v : null;
    const hNow = new Date(Date.now()).getUTCHours();
    out.late = !!(out.snap_day && hNow >= 2 && hNow < 18 && out.snap_day < hubDay());
    const day = cost && cost.day; out.day = day;
    if (!day) return json(out);
    const rows = (((await env.DB.prepare(`SELECT company_id AS id, name, rating, weekly_income AS weekly, daily_income AS daily, weekly_customers AS wc,
        daily_customers AS dc, hired, capacity FROM field_day WHERE type = ? AND day = ? ORDER BY weekly_income DESC, company_id`).bind(type, day).all()).results) || []);
    rows.forEach((r, i) => { r.place = i + 1; });
    const me = rows.find(r => r.id === cid) || null;
    out.total = rows.length;
    const prevRun = await env.DB.prepare("SELECT day FROM field_run WHERE type = ? AND complete = 1 AND day < ? ORDER BY day DESC LIMIT 1").bind(type, day).first();
    const placeOn = async d => { if (!d) return null; const r = await env.DB.prepare(`SELECT f.rating, f.weekly_income w,
        (SELECT COUNT(*) FROM field_day g WHERE g.type = f.type AND g.day = f.day AND (g.weekly_income > f.weekly_income OR (g.weekly_income = f.weekly_income AND g.company_id < f.company_id))) + 1 AS place,
        (SELECT COUNT(*) FROM field_day g WHERE g.type = f.type AND g.day = f.day AND g.rating = f.rating AND (g.weekly_income > f.weekly_income OR (g.weekly_income = f.weekly_income AND g.company_id < f.company_id))) + 1 AS splace
        FROM field_day f WHERE f.type = ? AND f.day = ? AND f.company_id = ?`).bind(type, d, cid).first(); return r || null; };
    if (me) {
      const star = rows.filter(r => r.rating === me.rating), sp = star.findIndex(r => r.id === cid) + 1;
      const prev = await placeOn(prevRun && prevRun.day);
      // the last Sunday report before this day (stars are set at Sunday's report)
      const sun = await env.DB.prepare("SELECT day FROM field_run WHERE type = ? AND complete = 1 AND day <= ? AND CAST(strftime('%w', day) AS INTEGER) = 0 ORDER BY day DESC LIMIT 1").bind(type, day).first();
      const atSun = sun && sun.day !== day ? await placeOn(sun.day) : null;
      out.me = {place: me.place, rating: me.rating, starPlace: sp, starSize: star.length, weekly: me.weekly, daily: me.daily,
        ahead: rows.length > 1 ? Math.round((rows.length - me.place) / (rows.length - 1) * 1000) / 10 : null,
        prevPlace: prev ? prev.place : null, prevDay: prevRun ? prevRun.day : null, sunDay: atSun ? sun.day : null, sunStarPlace: atSun && atSun.rating === me.rating ? atSun.splace : null};
      const i = me.place - 1;
      out.near = rows.slice(Math.max(0, i - 5), i + 6).map(r => Object.assign({}, r, {mine: r.id === cid}));
      out.gapAbove = i > 0 ? rows[i - 1].weekly - me.weekly : null;
      out.gapBelow = rows[i + 1] ? me.weekly - rows[i + 1].weekly : null;
      // STANDING FILTERS (Dec 19 2026) - user: "Add filters on the "Standings" This should help showing your ranking
      // compared to the same, or higher rated companies, or both." Same report day; your company is always placed in
      // the list (for "higher" it is ranked among companies rated above you). place = your place in that list.
      const st = {all: () => true, same: r => r.rating === me.rating, higher: r => r.rating > me.rating, both: r => r.rating >= me.rating};
      out.standings = {};
      Object.keys(st).forEach(k => {
        const f = rows.filter(r => r.id === cid || st[k](r)), j = f.findIndex(r => r.id === cid);
        out.standings[k] = {size: f.length, others: f.length - 1, place: j + 1,
          ahead: f.length > 1 ? Math.round((f.length - 1 - j) / (f.length - 1) * 1000) / 10 : null,
          near: f.slice(Math.max(0, j - 5), j + 6).map(r => Object.assign({}, r, {mine: r.id === cid, list: f.indexOf(r) + 1})),
          gapAbove: j > 0 ? f[j - 1].weekly - me.weekly : null, gapBelow: f[j + 1] ? me.weekly - f[j + 1].weekly : null};
      });
      // movement: your place on every full report day in the last month, with the companies just above / below
      const since = addDays(day, -30);
      const runs = (((await env.DB.prepare("SELECT day FROM field_run WHERE type = ? AND complete = 1 AND day >= ? AND day <= ? ORDER BY day DESC").bind(type, since, day).all()).results) || []).map(r => r.day);
      out.movement = [];
      for (const d of runs) {
        const r = await env.DB.prepare(`SELECT f.weekly_income w, f.rating,
            (SELECT COUNT(*) FROM field_day g WHERE g.type = f.type AND g.day = f.day AND (g.weekly_income > f.weekly_income OR (g.weekly_income = f.weekly_income AND g.company_id < f.company_id))) + 1 AS place,
            (SELECT COUNT(*) FROM field_day g WHERE g.type = f.type AND g.day = f.day) AS total,
            (SELECT MIN(weekly_income) FROM field_day g WHERE g.type = f.type AND g.day = f.day AND g.weekly_income > f.weekly_income) AS above,
            (SELECT MAX(weekly_income) FROM field_day g WHERE g.type = f.type AND g.day = f.day AND g.weekly_income < f.weekly_income) AS below
            FROM field_day f WHERE f.type = ? AND f.day = ? AND f.company_id = ?`).bind(type, d, cid).first();
        if (r) out.movement.push({day: d, place: r.place, total: r.total, rating: r.rating, weekly: r.w, above: r.above == null ? null : r.above - r.w, below: r.below == null ? null : r.w - r.below});
      }
      // Dec 25 2026: rival history removed (user: "Some data is repeating its self in charts and not necessary")
    }
    // star decisions: each Sunday report in the month - your final place/stars and how many companies changed stars
    const sundays = (((await env.DB.prepare("SELECT day FROM field_run WHERE type = ? AND complete = 1 AND day >= ? AND CAST(strftime('%w', day) AS INTEGER) = 0 ORDER BY day DESC").bind(type, addDays(day, -35)).all()).results) || []).map(r => r.day);
    out.sundays = [];
    for (const sday of sundays) {
      const pv = addDays(sday, -1);
      const mv = await env.DB.prepare(`SELECT SUM(CASE WHEN a.rating > b.rating THEN 1 ELSE 0 END) AS up, SUM(CASE WHEN a.rating < b.rating THEN 1 ELSE 0 END) AS down, COUNT(*) AS n
          FROM field_day a JOIN field_day b ON b.type = a.type AND b.day = ? AND b.company_id = a.company_id WHERE a.type = ? AND a.day = ?`).bind(pv, type, sday).first();
      const p = await placeOn(sday);
      out.sundays.push({day: sday, up: mv && mv.n ? mv.up : null, down: mv && mv.n ? mv.down : null, place: p ? p.place : null, rating: p ? p.rating : null, starPlace: p ? p.splace : null});
    }
    // today's 18:00 band read (its own companies only)
    const bs = await env.DB.prepare("SELECT v FROM kv WHERE k = ?").bind("band:" + type + ":" + hubDay()).first();
    let band = null; try { band = bs ? JSON.parse(bs.v) : null; } catch (e) { band = null; }
    if (band) {
      const br = (((await env.DB.prepare(`SELECT company_id AS id, name, rating, weekly_income AS weekly, daily_income AS daily, daily_customers AS dc, hired, capacity, status, snap_diff
          FROM band_day WHERE type = ? AND day = ? ORDER BY weekly_income DESC, company_id`).bind(type, hubDay()).all()).results) || []);
      br.forEach((r, k) => { r.place = k + 1; r.mine = r.id === cid; });
      const bm = br.find(r => r.mine);
      // Dec 25 2026: + your place among the companies at your star level in the refreshed read
      const bs2 = bm ? br.filter(r => r.rating === bm.rating) : [];
      out.band = Object.assign({}, band, {day: hubDay(), rows: bm ? br.slice(Math.max(0, bm.place - 6), bm.place + 5) : br.slice(0, 11), mePlace: bm ? bm.place : null, size: br.length,
        me: bm ? {weekly: bm.weekly, daily: bm.daily, rating: bm.rating, starPlace: bs2.findIndex(r => r.mine) + 1, starSize: bs2.length} : null});
    }
    return json(out);
  }
  // REFRESH RANKINGS (Dec 25 2026) - user: "Require a manual refresh to update the rankings information. Outside of manual
  // refreshes, use the midnight snapshots to provide rankings." + "2 minute cooldown on rankings refresh." + "Directors
  // only." One band read of your type in your chosen mode (All: ~10 calls for 973 companies; Within your range: the
  // star levels next to yours), with your stored key. Not a viewer op.
  if (op === "rank_refresh") {
    const no = directorOnly(); if (no) return no;
    if (u.viewer) return fail("Only the director can refresh the rankings.", 403);
    if (u.key_state !== "ok") return keyGone();
    if (!u.company_type) return fail("No company on record for you.", 404);
    const lk = "rkref:" + u.company_id, last = await kvRead(env, lk);
    if (last && Date.now() - last.at < RANK_REFRESH_MS) return fail("Rankings can be refreshed every 2 minutes.", 429, {retry_in: RANK_REFRESH_MS - (Date.now() - last.at)});
    await kvWrite(env, lk, {at: Date.now(), by: u.pid});
    const cfg = await rankCfg(env, u.company_id), cost = await rankCost(env, u.company_type, u.company_id);
    if (!cost) return fail("The Hub has no company list for your type yet (it comes with the midnight snapshot).", 409);
    const st = await bandType(env, u.company_type, {u, all: cfg.mode === "all", levels: new Set(cost.levels)}, false, true);
    if (st && st.error && !st.total) return json({ok: false, error: "Torn didn't answer: " + st.error});
    // Dec 25 2026: the benchmark's staff lists ride along with this press (same key, same cooldown)
    let bench = {read: 0, missing: 0};
    try { const key = u.key_state === "ok" && u.key_sealed ? await openKey(env, u.key_sealed) : null; if (key) bench = await benchTopUp(env, u, key); }
    catch (e) { bench = {read: 0, missing: 0, error: e.message || String(e)}; }
    return json({ok: true, result: {updated: st.updated, total: st.total, calls: st.calls + bench.read, error: st.error || null, bench}});
  }
  // "Within your range" / "All" - the director's own (a shared member can't change it); Dec 25 2026: the on/off is gone
  if (op === "rank_set") {
    const no = directorOnly(); if (no) return no;
    if (u.viewer) return fail("Only the director can change this.", 403);
    if (u.key_state !== "ok") return fail("Rankings need your API key stored on the Hub - sign in on the Hub first.", 409);
    const c = await rankCfg(env, u.company_id);
    if (typeof b.on === "boolean") c.on = b.on;
    if (b.mode === "range" || b.mode === "all") c.mode = b.mode;
    c.by = u.pid; c.at = Date.now();
    await env.DB.prepare("INSERT INTO kv (k, at, v) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at, v = excluded.v").bind("rank:" + u.company_id, c.at, JSON.stringify(c)).run();
    return json({ok: true, on: c.on, mode: c.mode});
  }

  if (op === "history") {
    const no = directorOnly(); if (no) return no;
    const n = Math.max(1, Math.min(800, Number(b.days) || 120));
    const rows = (await env.DB.prepare(`SELECT day, captured, source, rating, weekly_income, daily_income, weekly_customers, daily_customers, employees
        FROM company_day WHERE company_id = ? ORDER BY day DESC LIMIT ?`).bind(u.company_id, n).all()).results || [];
    return json({ok: true, company: u.company_id, days: rows});
  }

  // DOWNLOAD MY DATA (user approved, Dec 6 2026): every stored day with its full record, as one JSON answer.
  if (op === "export") {
    const no = directorOnly(); if (no) return no;
    const rows = (await env.DB.prepare(`SELECT day, captured, source, rating, weekly_income, daily_income, weekly_customers, daily_customers, employees, data
        FROM company_day WHERE company_id = ? ORDER BY day`).bind(u.company_id).all()).results || [];
    rows.forEach(r => { try { r.data = JSON.parse(r.data); } catch (e) { r.data = null; } });
    const st = await env.DB.prepare("SELECT updated, data FROM user_settings WHERE pid = ?").bind(pid).first();
    let settings = null; if (st) { try { settings = {updated: st.updated, data: JSON.parse(st.data)}; } catch (e) { settings = null; } }
    return json({ok: true, hub: "Torn Company Director Hub", exported: Date.now(), company: {id: u.company_id, name: u.company_name, type: u.company_type},
      director: {id: u.pid, name: u.name}, days: rows, synced_settings: settings});
  }

  // IMPORT COMPANY CONSOLE HISTORY (user, Dec 6 2026: "Add an import button onto the new script."). The script reads
  // the Console's history (Firebase cloud copy or Export JSON) on the device and sends it here, IMPORT_MAX_DAYS at a
  // time. Each entry is the Console's own daily snapshot, stored as-is under {console: …}; the summary columns are
  // copied from it so History and Finance can list imported days like collected ones.
  //   - a day the Hub already has is NEVER overwritten (skipped)
  //   - weekly roll-ups and partial entries from the Console, malformed days and days after today are refused (invalid)
  if (op === "import") {
    const no = directorOnly(); if (no) return no;
    const src = b.days && typeof b.days === "object" && !Array.isArray(b.days) ? b.days : null;
    if (!src) return fail("Nothing to import.", 400);
    const keys = Object.keys(src);
    if (keys.length > IMPORT_MAX_DAYS) return fail("Send at most " + IMPORT_MAX_DAYS + " days at a time.", 400);
    const have = new Set(((await env.DB.prepare("SELECT day FROM company_day WHERE company_id = ?").bind(u.company_id).all()).results || []).map(r => r.day));
    const today = hubDay();
    const st = env.DB.prepare(`INSERT INTO company_day (company_id, day, captured, by_pid, rating, weekly_income, daily_income, weekly_customers, daily_customers, employees, data, source)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'import') ON CONFLICT(company_id, day) DO NOTHING`);
    const writes = [];
    let skipped = 0, invalid = 0;
    for (const day of keys) {
      const s = src[day];
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day > today || !s || typeof s !== "object" || Array.isArray(s) || s.weekly || s.partial) { invalid++; continue; }
      if (have.has(day)) { skipped++; continue; }
      const text = JSON.stringify({console: s});
      if (text.length > IMPORT_MAX_DAY_BYTES) { invalid++; continue; }
      const captured = (num(s.reportTs) ? num(s.reportTs) * 1000 : null) || num(s.ts) || Date.parse(day + "T18:00:00Z");
      writes.push(st.bind(u.company_id, day, captured, pid, num(s.rating), num(s.weeklyIncome), num(s.dailyIncome), num(s.weeklyCustomers),
        num(s.dailyCustomers), num(s.employees), text));
      have.add(day);
    }
    if (writes.length) await env.DB.batch(writes);
    // pre_skipped (first batch only): days the script left out because the Hub already had them - counted in the
    // "Last import" line so it matches what the player was shown before importing.
    const pre = b.first ? Math.max(0, Math.min(5000, Number(b.pre_skipped) || 0)) : 0;
    const res = {at: Date.now(), added: writes.length, skipped: skipped + pre, invalid};
    // the last import, as shown under the Import button (batches of one import add up within 10 minutes)
    let prev = null; try { prev = u.last_import ? JSON.parse(u.last_import) : null; } catch (e) { prev = null; }
    const sum = b.first || !prev || Date.now() - prev.at > 10 * 60000 ? res
      : {at: res.at, added: prev.added + res.added, skipped: prev.skipped + res.skipped, invalid: prev.invalid + res.invalid};
    await env.DB.prepare("UPDATE users SET last_import = ? WHERE pid = ?").bind(JSON.stringify(sum), pid).run();
    return json({ok: true, added: res.added, skipped, invalid, total: sum});
  }

  if (op === "settings_get") {
    // a shared company's viewer reads its director's synced settings (Dec 14 2026: "3. Shared.")
    const r = await env.DB.prepare("SELECT updated, data FROM user_settings WHERE pid = ?").bind(u.pid).first();   // a viewer: the director's
    let data = null; if (r) { try { data = JSON.parse(r.data); } catch (e) { data = null; } }
    return json({ok: true, updated: r ? r.updated : null, data});
  }
  if (op === "settings_put") {
    if (!b.data || typeof b.data !== "object" || Array.isArray(b.data)) return fail("Nothing to save.", 400);
    const text = JSON.stringify(b.data);
    if (text.length > SETTINGS_MAX) return fail("Those settings are too large to sync.", 413);
    const at = Math.min(Date.now() + 60000, Number(b.updated) || Date.now());
    // newest wins: an older copy (a device that was offline) never replaces a newer one
    await env.DB.prepare(`INSERT INTO user_settings (pid, updated, data) VALUES (?, ?, ?)
        ON CONFLICT(pid) DO UPDATE SET updated = excluded.updated, data = excluded.data WHERE excluded.updated >= user_settings.updated`).bind(pid, at, text).run();
    const r = await env.DB.prepare("SELECT updated FROM user_settings WHERE pid = ?").bind(pid).first();
    return json({ok: true, updated: r ? r.updated : at, kept: !!r && r.updated === at});
  }
  if (op === "settings_delete") {
    await env.DB.prepare("DELETE FROM user_settings WHERE pid = ?").bind(pid).run();
    return json({ok: true});
  }

  // latest: the newest stored day + its newest live reading (`staff` - Dec 25 2026: the whole company as last read,
  // shown by the script over the day's record; the record's own figures stay the day's)
  const latestAnswer = async extra => {
    const r = await env.DB.prepare("SELECT day, captured, source, data, staff, staff_at, trains_left FROM company_day WHERE company_id = ? AND (source IS NULL OR source <> 'import') ORDER BY day DESC LIMIT 1").bind(u.company_id).first();
    if (!r) return json(Object.assign({ok: true, day: null, data: null}, extra || {}));
    let data = null; try { data = JSON.parse(r.data); } catch (e) { data = null; }
    let staff = null; try { staff = r.staff ? JSON.parse(r.staff) : null; } catch (e) { staff = null; }
    // Dec 22 2026: ws_bonus = the HR Management multiplier for the equation (the efficiency check stays on the Hub)
    return json(Object.assign({ok: true, day: r.day, captured: r.captured, source: r.source, data, staff, staff_at: r.staff_at || null, trains_left: r.trains_left,
      ws_bonus: await wsBonus(env, u.pid), hub_day: hubDay()}, extra || {}));
  };
  if (op === "latest") {
    const no = directorOnly(); if (no) return no;
    return latestAnswer();
  }
  // SCRIPT READING (Dec 25 2026, answer 1 "A"): the director's own script read Torn with their key on their device (the
  // key never comes here) and sends the answer. Only the director's own company is accepted; it is stored exactly like
  // a Hub read: the day's record when today's report is processed and not stored yet (answer 3: checked against the
  // daily sales report in the news), otherwise the live reading. Answers like `latest`, so the script paints at once.
  // Not a viewer op (VIEW_OPS): a shared member's script shows the Hub's data.
  if (op === "push") {
    const no = directorOnly(); if (no) return no;
    if (u.viewer) return fail("Only the director's own script sends readings.", 403);
    const d0 = b && b.data;
    if (!d0 || typeof d0 !== "object" || !d0.company) return fail("No company reading was sent.", 400);
    const cid = num(d0.company.ID);
    if (!cid || cid !== u.company_id) return fail("That reading isn't your company's.", 409);
    const last = await kvRead(env, "push:" + u.pid);
    if (last && Date.now() - last.at < PUSH_GAP_MS) return fail("Sent too quickly.", 429, {retry_in: PUSH_GAP_MS - (Date.now() - last.at)});
    await kvWrite(env, "push:" + u.pid, {at: Date.now()});
    const d = keepReading(normReading(d0)), day = hubDay();
    const have = await env.DB.prepare("SELECT 1 FROM company_day WHERE company_id = ? AND day = ?").bind(cid, day).first();
    let result;
    if (!have && await reportProcessed(env, cid, day, d)) { await storeDay(env, u, cid, day, d, "script"); result = "day"; }
    else result = await storeLive(env, u, cid, d, "script");
    return latestAnswer({result});
  }

  // FULL RECORDS FOR SEVERAL DAYS - the script keeps a History cache on the device and asks only for the days it
  // doesn't have yet (or whose `captured` changed, e.g. after Pull Data).
  if (op === "days") {
    const no = directorOnly(); if (no) return no;
    const want = Array.isArray(b.days) ? b.days.filter(x => /^\d{4}-\d{2}-\d{2}$/.test(String(x))).slice(0, 31) : [];
    const out = [];
    for (const day of want) {
      const r = await env.DB.prepare("SELECT day, captured, source, data FROM company_day WHERE company_id = ? AND day = ?").bind(u.company_id, day).first();
      if (!r) continue;
      let data = null; try { data = JSON.parse(r.data); } catch (e) { data = null; }
      out.push({day: r.day, captured: r.captured, source: r.source, data});
    }
    return json({ok: true, days: out});
  }

  // Reads made with the director's stored key on the script's behalf. A key Torn refuses is retired as usual.
  const withKey = async () => {
    if (u.key_state !== "ok" || !u.key_sealed) return null;
    try { return await openKey(env, u.key_sealed); } catch (e) { return null; }
  };
  const tornFail = async e => { await keyFailed(env, u, e); return fail(e.code ? "Torn said: " + e.message : "Couldn't reach Torn just now.", e.code ? 502 : 504, {torn_code: e.code || null}); };

  // POSITION REQUIREMENTS (torn/companies) - public reference data, one read a week for everyone.
  if (op === "reference") {
    const hit = await env.DB.prepare("SELECT at, v FROM kv WHERE k = 'ref:all'").first();
    if (hit && Date.now() - hit.at < REF_TTL && !b.force) return json({ok: true, at: hit.at, data: JSON.parse(hit.v)});
    const key = await withKey(); if (!key) return hit ? json({ok: true, at: hit.at, data: JSON.parse(hit.v), stale: true}) : keyGone();
    let d; try { d = await torn(`https://api.torn.com/v2/torn/companies?key=${encodeURIComponent(key)}`); }
    catch (e) { if (hit) return json({ok: true, at: hit.at, data: JSON.parse(hit.v), stale: true}); return tornFail(e); }
    await env.DB.prepare("INSERT INTO kv (k, at, v) VALUES ('ref:all', ?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at, v = excluded.v").bind(Date.now(), JSON.stringify(d)).run();
    return json({ok: true, at: Date.now(), data: d});
  }

  // RIVAL ROSTERS for the Roster benchmark: per company, how many employees hold each position (Torn v2
  // company/<id>/employees - the same read the Company Console made). Cached a day per company on the Hub.
  // BENCHMARK (Dec 25 2026): the chosen companies and their saved staff lists - no Torn calls (they are read by Refresh rankings)
  if (op === "bench") {
    if (!u.company_type) return json({ok: true, targets: [], have: 0, total: 0});
    const T = await benchTargets(env, u.company_id, u.company_type);
    if (!T) return json({ok: true, targets: [], have: 0, total: 0, note: "The Hub has no company list for your type yet."});
    const saved = await benchSaved(env, T.list.map(c => c.id));
    const targets = T.list.map(c => Object.assign({}, c, {roster: saved[c.id] || null}));
    const ats = targets.filter(c => c.roster).map(c => c.roster.at);
    return json({ok: true, day: T.day, me: T.me, targets, have: ats.length, total: targets.length, oldest: ats.length ? Math.min(...ats) : null,
      rule: {n: BENCH_N, size: BENCH_SIZE, days: BENCH_TTL / 864e5}});
  }
  if (op === "compositions") {
    const ids = Array.isArray(b.ids) ? [...new Set(b.ids.map(Number).filter(x => Number.isInteger(x) && x > 0))].slice(0, COMP_MAX) : [];
    const out = {}; let key = null, fresh = 0;
    for (const id of ids) {
      const hit = await env.DB.prepare("SELECT at, v FROM kv WHERE k = ?").bind("comp:" + id).first();
      if (hit && Date.now() - hit.at < COMP_TTL) { out[id] = JSON.parse(hit.v); continue; }
      if (key === null) key = (await withKey()) || "";
      if (!key) { out[id] = hit ? JSON.parse(hit.v) : null; continue; }
      if (fresh++) await sleep(TORN_GAP_MS);
      try {
        const r = await torn(`https://api.torn.com/v2/company/${id}/employees?striptags=true&key=${encodeURIComponent(key)}`);
        const list = r && (r.employees || r.company_employees);
        const arr = Array.isArray(list) ? list : list && typeof list === "object" ? Object.keys(list).map(k => list[k]) : [];
        const comp = {};
        arr.forEach(e => { const pos = (e.position && e.position.name) || e.position || ""; if (pos) comp[pos] = (comp[pos] || 0) + 1; });
        const v = {count: arr.length, comp};
        await env.DB.prepare("INSERT INTO kv (k, at, v) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at, v = excluded.v").bind("comp:" + id, Date.now(), JSON.stringify(v)).run();
        out[id] = v;
      } catch (e) {
        if (await keyFailed(env, u, e)) return fail("Torn refused your stored key - sign in again.", 409, {signin: true});
        if (e.code === 5) { out[id] = hit ? JSON.parse(hit.v) : null; key = ""; continue; }   // too many requests: stop reading, use what's cached
        out[id] = hit ? JSON.parse(hit.v) : null;
      }
    }
    return json({ok: true, rosters: out});
  }

  // HIRING CHECKS: public profiles of up to CHECK_MAX players per request, one request per CHECK_GAP_MS.
  if (op === "check") {
    const ids = Array.isArray(b.ids) ? [...new Set(b.ids.map(Number).filter(x => Number.isInteger(x) && x > 0))].slice(0, CHECK_MAX) : [];
    if (!ids.length) return fail("Which players?", 400);
    if (u.last_check && Date.now() - u.last_check < CHECK_GAP_MS) return fail("Checking too quickly.", 429, {retry_in: CHECK_GAP_MS - (Date.now() - u.last_check)});
    const key = await withKey(); if (!key) return keyGone();
    await env.DB.prepare("UPDATE users SET last_check = ? WHERE pid = ?").bind(Date.now(), u.pid).run();   // shared with viewers of the company
    const out = {};
    for (let i = 0; i < ids.length; i++) {
      if (i) await sleep(TORN_GAP_MS);
      try {
        const d = await torn(`https://api.torn.com/user/${ids[i]}?selections=profile&key=${encodeURIComponent(key)}`);
        out[ids[i]] = {name: d.name, level: d.level, age: d.age, last_action: d.last_action || null, job: d.job || null, status: d.status || null};
      } catch (e) {
        if (await keyFailed(env, u, e)) return json({ok: false, error: "Torn refused your stored key - sign in again.", signin: true, players: out}, 409);
        if (e.code === 5) return json({ok: true, players: out, stopped: "too many requests"});
        out[ids[i]] = {error: e.code || "failed"};
      }
    }
    return json({ok: true, players: out});
  }

  if (op === "day") {
    const no = directorOnly(); if (no) return no;
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(b.day || "")) ? b.day : hubDay();
    const row = await env.DB.prepare("SELECT day, captured, data FROM company_day WHERE company_id = ? AND day = ?").bind(u.company_id, day).first();
    if (!row) return fail("Nothing stored for that day.", 404);
    let data = null; try { data = JSON.parse(row.data); } catch (e) { data = null; }
    return json({ok: true, day: row.day, captured: row.captured, data});
  }

  if (op === "field_days") {
    if (!u.company_type) return json({ok: true, days: []});
    const rows = (await env.DB.prepare("SELECT day, captured, companies FROM field_run WHERE type = ? AND complete = 1 ORDER BY day DESC LIMIT 400").bind(u.company_type).all()).results || [];
    return json({ok: true, type: u.company_type, days: rows});
  }

  if (op === "field") {
    if (!u.company_type) return fail("No company on record for you.", 404);
    let day = /^\d{4}-\d{2}-\d{2}$/.test(String(b.day || "")) ? b.day : null;
    if (!day) { const r = await env.DB.prepare("SELECT day FROM field_run WHERE type = ? AND complete = 1 ORDER BY day DESC LIMIT 1").bind(u.company_type).first(); day = r && r.day; }
    if (!day) return json({ok: true, type: u.company_type, day: null, companies: []});
    const rows = (await env.DB.prepare(`SELECT company_id AS id, name, rating, weekly_income, daily_income, weekly_customers, daily_customers, hired, capacity
        FROM field_day WHERE type = ? AND day = ? ORDER BY weekly_income DESC`).bind(u.company_type, day).all()).results || [];
    return json({ok: true, type: u.company_type, day, mine: u.company_id, companies: rows});
  }

  // RE-RANK FORECAST (Dec 15 2026, suggestion 1 "Yes"): every company of your type projected to Sunday's re-rank from
  // the Hub's daily company list (field_day): the days of this Monday-Sunday week already reported (their daily
  // income) + the days still to come at each company's own pace (latest weekly income / 7). Your projected place
  // overall and among the companies at your star rating, and the companies around you. No Torn calls.
  // Torn doesn't publish how stars move, and companies at the same rating overlap widely in weekly income, so this
  // says where you'll stand, not which star you'll get.
  if (op === "rerank") {
    if (!u.company_type) return fail("No company on record for you.", 404);
    const L = await env.DB.prepare("SELECT day, captured FROM field_run WHERE type = ? AND complete = 1 ORDER BY day DESC LIMIT 1").bind(u.company_type).first();
    if (!L) return json({ok: true, ready: false, note: "The Hub hasn't stored a company list for your type yet."});
    // the week being ranked next: a Sunday list is read after that day's re-rank, so it starts the next week
    let wk = weekEndOf(L.day); if (wk === L.day) wk = addDays(wk, 7);
    const start = addDays(wk, -6);
    const runs = ((await env.DB.prepare("SELECT day FROM field_run WHERE type = ? AND complete = 1 AND day >= ? AND day <= ?").bind(u.company_type, start, wk).all()).results || []).map(r => r.day);
    const rows = (await env.DB.prepare("SELECT company_id AS id, name, rating, weekly_income AS weekly, daily_income AS daily FROM field_day WHERE type = ? AND day = ?").bind(u.company_type, L.day).all()).results || [];
    const known = {};
    if (runs.length) {
      const q = "SELECT company_id AS id, SUM(daily_income) AS s, COUNT(*) AS n FROM field_day WHERE type = ? AND day IN (" + runs.map(() => "?").join(",") + ") GROUP BY company_id";
      ((await env.DB.prepare(q).bind(u.company_type, ...runs).all()).results || []).forEach(r => { known[r.id] = r; });
    }
    const left = 7 - runs.length;
    const list = rows.map(c => { const k = known[c.id] || {s: 0, n: 0}, pace = (c.weekly || 0) / 7;
      return {id: c.id, name: c.name, rating: c.rating, weekly: c.weekly || 0, projected: Math.round((k.s || 0) + (7 - (k.n || 0)) * pace)}; })
      .sort((a, b) => b.projected - a.projected);
    list.forEach((c, i) => { c.place = i + 1; });
    const me = list.find(c => c.id === u.company_id) || null;
    let out = {ok: true, ready: true, day: L.day, week: wk, start, knownDays: runs.length, leftDays: left, total: list.length};
    if (me) {
      const band = list.filter(c => c.rating === me.rating), bi = band.findIndex(c => c.id === me.id);
      const i = me.place - 1, above = list[i - 1] || null;
      const pick = c => ({id: c.id, name: c.name, rating: c.rating, projected: c.projected, place: c.place, mine: c.id === me.id});
      out = Object.assign(out, {me: Object.assign(pick(me), {weekly: me.weekly, pct: Math.round((me.place / list.length) * 1000) / 10}),
        band: {rating: me.rating, size: band.length, place: bi + 1, pct: band.length ? Math.round(((bi + 1) / band.length) * 1000) / 10 : null,
          top: band[0] ? band[0].projected : null, bottom: band[band.length - 1] ? band[band.length - 1].projected : null},
        near: list.slice(Math.max(0, i - 2), i + 3).map(pick),
        gap: above ? {name: above.name, amount: above.projected - me.projected, perDay: left > 0 ? Math.round((above.projected - me.projected) / left) : null} : null});
      out.estimate = await starEstimate(env, u.company_id, list, me, wk, L.day, left);
    }
    return json(out);
  }

  if (op === "stars") {
    if (!u.company_type) return json({ok: true, weeks: [], latest: null});
    const weeks = Math.max(1, Math.min(52, Number(b.weeks) || 8));
    const runs = (await env.DB.prepare("SELECT day FROM field_run WHERE type = ? AND complete = 1 ORDER BY day DESC LIMIT 400").bind(u.company_type).all()).results || [];
    const days = runs.map(r => r.day);
    const sundays = days.filter(d => weekday(d) === 0).slice(0, weeks);
    const want = [...new Set([days[0], ...sundays].filter(Boolean))];
    const out = {};
    for (const d of want) {
      // Dec 28 2026: + avg - user: "I want the average to be the average of all the companies in that star rating for
      // that week." (helps with outlier companies that stretch the lowest / highest)
      const g = (await env.DB.prepare(`SELECT rating, COUNT(*) AS n, MIN(weekly_income) AS low, MAX(weekly_income) AS high, ROUND(AVG(weekly_income)) AS avg
          FROM field_day WHERE type = ? AND day = ? AND weekly_income > 0 GROUP BY rating ORDER BY rating DESC`).bind(u.company_type, d).all()).results || [];
      const mine = u.company_id ? await env.DB.prepare("SELECT rating, weekly_income FROM field_day WHERE type = ? AND day = ? AND company_id = ?").bind(u.company_type, d, u.company_id).first() : null;
      out[d] = {day: d, ratings: g, mine: mine || null};
    }
    return json({ok: true, type: u.company_type, latest: days[0] ? out[days[0]] : null, weeks: sundays.map(d => out[d])});
  }

  // What the Hub holds for my company (the account page and the script's "Logged in as" section).
  // Directors only: an employee gets an empty list and director_only:true (the page says why).
  // OVERVIEW (Dec 11 2026, the Hub's dashboard pages): every stored day's summary (imported days included, marked by
  // source), the newest collected record's employees with the newest staff update over them, and this company's
  // collection log. Days stored before summaries existed are summarised here, OVERVIEW_BACKFILL per request
  // (`more` = how many are still waiting; the page asks again).
  if (op === "overview") {
    const no = directorOnly(); if (no) return no;
    const cid = u.company_id;
    const left = {n: await backfillSummaries(env, cid)};
    const rows = (await env.DB.prepare("SELECT day, captured, source, summary, staff_at, trains_left FROM company_day WHERE company_id = ? ORDER BY day DESC LIMIT 800").bind(cid).all()).results || [];
    const days = rows.map(r => { let s = {}; try { s = JSON.parse(r.summary || "{}") || {}; } catch (e) { s = {}; } return Object.assign({day: r.day, captured: r.captured, source: r.source}, s); });
    // employees: newest collected (not imported) record, with its newest staff update over it
    const lr = await env.DB.prepare("SELECT day, captured, data, staff, staff_at, trains_left FROM company_day WHERE company_id = ? AND (source IS NULL OR source <> 'import') ORDER BY day DESC LIMIT 1").bind(cid).first();
    let employees = [], latest = null;
    if (lr) {
      let d = null, st = null; try { d = JSON.parse(lr.data); } catch (e) { d = null; } try { st = lr.staff ? JSON.parse(lr.staff) : null; } catch (e) { st = null; }
      const em = (st && st.company_employees) || (d && d.company_employees) || {};
      employees = Object.keys(em).map(id => { const e = em[id] || {}, ef = e.effectiveness || {};
        return {id, name: e.name || id, position: e.position || "", eff: num(ef.total), wage: num(e.wage), man: num(e.manual_labor), int: num(e.intelligence), end: num(e.endurance),
          days: num(e.days_in_company), addiction: num(ef.addiction), inactivity: num(ef.inactivity), settled: num(ef.settled_in),
          ws: num(ef.working_stats),   // ws (Dec 17 2026): the Employees tab's Suggested roster needs it (effInPos)
          // Dec 26 2026 MANAGEMENT ESTIMATE (user: "Enable this equation into the script and HUB as a "Best Manager"
          // selection" and "ensure that management bonuses are determined and accounted for when changing employees
          // roles"): the rest of Torn's breakdown, so the page can rebuild each employee's base effectiveness
          merits: num(ef.merits), edu: num(ef.director_education), mgmt: num(ef.management)}; });
      latest = {day: lr.day, captured: lr.captured, staff_at: lr.staff_at || null, trains_left: lr.trains_left, staff_from: st ? "staff" : "record"};
    }
    // created (Dec 19 2026, user: "This still isnt working for a newly created company."): the company's start date (TCT),
    // so the Overview counts the days before it as nothing (the company didn't exist - no wages, no ads) instead of
    // missing. From Torn's company list (snapshot created_at, exact), else the newest record's days_old.
    // first_report (Dec 19 2026, user: "This still isnt working for my newly started company." - a company started on
    // Dec 13 after 18:00 TCT had no Dec 13 report, so that day paid nothing): the first day whose 18:00 TCT report the
    // company existed for. A day's record is that date's 18:00 report, so created before 18:00 -> that date, else the
    // next. Exact from Torn's company list (created_at); the days_old fallback only knows the creation moment to within
    // a day, so it takes the earliest possible moment (never counts a day as $0 that might have had a report).
    let created = null, created_at = null, first_report = null;
    const firstOf = ms => { const d = new Date(ms).toISOString().slice(0, 10); return new Date(ms).getUTCHours() < 18 ? d : addDays(d, 1); };
    const fc = await env.DB.prepare("SELECT created_at FROM field_day WHERE company_id = ? AND created_at IS NOT NULL ORDER BY day DESC LIMIT 1").bind(cid).first();
    if (fc && fc.created_at > 0) { created_at = fc.created_at * 1000; created = new Date(created_at).toISOString().slice(0, 10); first_report = firstOf(created_at); }
    if (!created && lr) { let d2 = null; try { d2 = JSON.parse(lr.data); } catch (e) { d2 = null; }
      const old = d2 && d2.company ? num(d2.company.days_old) : null;
      if (old != null && old >= 0 && lr.captured) { const earliest = lr.captured - (old + 1) * 864e5; created = new Date(earliest).toISOString().slice(0, 10); first_report = firstOf(earliest); } }
    const log = (await env.DB.prepare("SELECT at, kind, ok, note FROM collect_log WHERE company_id = ? ORDER BY id DESC LIMIT 60").bind(cid).all()).results || [];
    // type (Dec 17 2026): the company type, so the Hub page's Suggested roster finds its position requirements
    // total (Dec 19 2026, user: "Add a total net income for all recorded data on the overview."): every stored day
    // added up - Torn's daily income minus that day's wages, ad budget and stock bought (the same sums as the day
    // tiles). Stock bought = received (Torn's figure, else in stock - the day before's in stock + sold) x cost, for
    // products with a buy cost; a day where that can't be worked out (no record the day before) is counted in
    // boughtUnknown and the net is not given. Days with no income figure are skipped and counted.
    const total = {days: 0, skipped: 0, income: 0, wages: 0, ads: 0, bought: 0, boughtUnknown: 0, first: null, last: null, span: 0};
    { const asc = days.slice().sort((a, b) => a.day < b.day ? -1 : 1), byDay = {}; asc.forEach(d => { byDay[d.day] = d; });
      asc.forEach(d => { if (d.income == null) { total.skipped++; return; }
        total.days++; total.income += d.income; total.wages += d.wages || 0; total.ads += d.ads || 0;
        if (!total.first) total.first = d.day; total.last = d.day;
        const pv = byDay[addDays(d.day, -1)];
        ((d.stock && d.stock.items) || []).forEach(i => { if (!(i.cost > 0)) return;
          const p = pv && pv.stock && pv.stock.items ? pv.stock.items.find(x => x.name === i.name) : null;
          const q = i.made != null ? i.made : (p && i.in != null && p.in != null && i.sold != null) ? i.in - p.in + i.sold : null;
          if (q == null || q < 0) total.boughtUnknown++; else total.bought += q * i.cost; }); });
      if (total.first) total.span = dayGap(total.first, total.last) + 1;
      total.net = total.boughtUnknown ? null : total.income - total.wages - total.ads - total.bought; }
    return json({ok: true, days: days.map(x => { const y = Object.assign({}, x); delete y.stock; delete y.sv; return y; }), latest, employees, log, more: left ? left.n : 0, total,
      type: u.company_type || null, created, created_at, first_report,
      ws_bonus: await wsBonus(env, u.pid)});   // Dec 22 2026: the HR Management multiplier (see HR MANAGEMENT BONUS)
  }

  // BREAK EVEN (Dec 20 2026 - user: "I want directors to be able to set a "Break Even" point ... company purchase price
  // and any upgrade costs, along with net income changes ... a manual entry field for directors to set their own
  // factors." Decisions: profit based; every factor has a check box; estimate from the 7-day average with a 30-day
  // toggle; a sell-back value line; its own tab.)
  //   invested  = start-up cost (Torn's company list; or what the director paid another player) + size, staff room and
  //               storage upgrades from a new company up to the current level (Torn wiki: % of the start-up cost)
  //               + the director's own cost items
  //   recovered = net income on record (income - wages - ads - stock bought, as the Overview) + net income before
  //               the Hub (entered) + the director's own income items [+ sell-back value if sold today]
  //   estimate  = (invested - recovered) / average daily net income of the last 7 (or 30) recorded days
  // op breakeven returns the figures and the saved settings (kv be:<company>); the page adds up what is ticked.
  // op breakeven_set saves the settings - the director only (shared viewers can look, not change).
  if (op === "breakeven") {
    const no = directorOnly(); if (no) return no;
    const cid = u.company_id;
    await backfillSummaries(env, cid);
    const rows = (await env.DB.prepare("SELECT day, source, summary FROM company_day WHERE company_id = ? ORDER BY day ASC LIMIT 800").bind(cid).all()).results || [];
    const days = rows.map(r => { let x = {}; try { x = JSON.parse(r.summary || "{}") || {}; } catch (e) { x = {}; } return Object.assign({day: r.day, source: r.source}, x); });
    // per-day net income, the same sums as the Overview's total (stock bought = received x cost, needs the day before)
    const byDay = {}; days.forEach(d => { byDay[d.day] = d; });
    const nets = []; let revenue = 0, unknown = 0;
    days.forEach(d => { if (d.income == null) return; revenue += d.income; let bought = 0, ok = true;
      const pv = byDay[addDays(d.day, -1)];
      ((d.stock && d.stock.items) || []).forEach(i => { if (!(i.cost > 0)) return;
        const p = pv && pv.stock && pv.stock.items ? pv.stock.items.find(x => x.name === i.name) : null;
        const q = i.made != null ? i.made : (p && i.in != null && p.in != null && i.sold != null) ? i.in - p.in + i.sold : null;
        if (q == null || q < 0) ok = false; else bought += q * i.cost; });
      if (!ok) unknown++;
      nets.push({day: d.day, net: ok ? d.income - (d.wages || 0) - (d.ads || 0) - bought : null, source: d.source || null}); });
    const known = nets.filter(x => x.net != null), total = unknown ? null : known.reduce((t, x) => t + x.net, 0);
    const avgOver = n => { const w = known.slice(-n); return w.length ? {avg: Math.round(w.reduce((t, x) => t + x.net, 0) / w.length), n: w.length, from: w[0].day, to: w[w.length - 1].day} : null; };
    // Torn's company list (cached on the Hub): the type's start-up cost and starting size
    let startup = null, typeName = null, defSize = null;
    try { const ref = await env.DB.prepare("SELECT v FROM kv WHERE k = 'ref:all'").first();
      const list = ref ? (JSON.parse(ref.v) || {}).companies : null, arr = Array.isArray(list) ? list : list ? Object.values(list) : [];
      const t = arr.find(c => Number(c.id) === Number(u.company_type));
      if (t) { startup = num(t.cost); typeName = t.name || null; defSize = num(t.default_employees != null ? t.default_employees : t.employees_default != null ? t.employees_default : t.employees); } } catch (e) { /* none */ }
    // the current upgrades (newest collected record) and every change seen day to day
    const recs = (await env.DB.prepare("SELECT day, data FROM company_day WHERE company_id = ? AND (source IS NULL OR source <> 'import') ORDER BY day ASC LIMIT 800").bind(cid).all()).results || [];
    const lvl = data => { let d = null; try { d = JSON.parse(data); } catch (e) { d = null; } if (!d) return null;
      const up = (d.company_detailed && d.company_detailed.upgrades) || {}, co = d.company || {};
      return {cap: num(co.employees_capacity), staff: up.staffroom_size ? String(up.staffroom_size) : null, storage: up.storage_size ? String(up.storage_size) : null}; };
    const sizeStep = cap => { if (!defSize || cap == null) return null; for (let k = 0; k < BE_SIZE_PCT.length; k++) if (Math.floor(defSize * (1 + 0.25 * k)) === cap) return k; return null; };
    const idxOf = (list, v) => v == null ? null : (i => i >= 0 ? i : null)(list.findIndex(x => x.toLowerCase() === String(v).toLowerCase()));
    const cum = (pcts, k) => k == null || startup == null ? null : Math.round(startup * pcts.slice(1, k + 1).reduce((t, x) => t + x, 0) / 100);
    const step = (pcts, k) => k == null || startup == null ? null : Math.round(startup * pcts[k] / 100);
    let cur = null; const history = [];
    recs.forEach(r => { const l = lvl(r.data); if (!l) return;
      if (cur) {
        if (l.cap != null && cur.cap != null && l.cap > cur.cap) { const a = sizeStep(cur.cap), b2 = sizeStep(l.cap); let c = null;
          if (a != null && b2 != null) { c = 0; for (let k = a + 1; k <= b2; k++) c += step(BE_SIZE_PCT, k) || 0; }
          history.push({day: r.day, what: "Company size", from: cur.cap + " employees", to: l.cap + " employees", cost: c}); }
        [["staff", "Staff room", BE_STAFF, BE_STAFF_PCT], ["storage", "Storage", STORAGE_STEPS, STORAGE_PCT]].forEach(([f, label, list, pcts]) => {
          const a = idxOf(list, cur[f]), b2 = idxOf(list, l[f]);
          if (a != null && b2 != null && b2 > a) { let c = 0; for (let k = a + 1; k <= b2; k++) c += step(pcts, k) || 0; history.push({day: r.day, what: label, from: list[a], to: list[b2], cost: c}); } });
      }
      cur = l; });
    const sk = cur ? sizeStep(cur.cap) : null, fk = cur ? idxOf(BE_STAFF, cur.staff) : null, gk = cur ? idxOf(STORAGE_STEPS, cur.storage) : null;
    const upgrades = {
      size: {level: cur && cur.cap != null ? cur.cap + " employees" : null, from: defSize != null ? defSize + " employees" : null, steps: sk, cost: cum(BE_SIZE_PCT, sk)},
      staff: {level: cur ? cur.staff : null, steps: fk, cost: cum(BE_STAFF_PCT, fk)},
      storage: {level: cur ? cur.storage : null, steps: gk, cost: cum(STORAGE_PCT, gk)}};
    const upAll = [upgrades.size.cost, upgrades.staff.cost, upgrades.storage.cost];
    // sell-back if sold to the system today (Torn wiki, Company page): 75% of the start-up cost and of the upgrades,
    // plus 5% of the company's lifetime revenue (the Hub only knows the revenue on its own records - a minimum)
    const resale = startup == null || upAll.some(x => x == null) ? null
      : Math.round(0.75 * (startup + upAll.reduce((t, x) => t + x, 0)) + 0.05 * revenue);
    let cfg = null; try { const hit = await env.DB.prepare("SELECT v FROM kv WHERE k = ?").bind("be:" + cid).first(); cfg = hit ? JSON.parse(hit.v) : null; } catch (e) { cfg = null; }
    return json({ok: true, cfg: Object.assign(beDefaults(), cfg || {}), canEdit: !u.viewer, typeName, startup, defSize, upgrades, history,
      net: {total, days: nets.length, unknown, first: nets.length ? nets[0].day : null, last: nets.length ? nets[nets.length - 1].day : null},
      cumulative: nets.map(x => ({day: x.day, net: x.net})), avg7: avgOver(7), avg30: avgOver(30), revenue, resale});
  }
  if (op === "breakeven_set") {
    const no = directorOnly(); if (no) return no;
    if (u.viewer) return fail("Only the director can change the break-even settings.", 403);
    const c = b.cfg || {}, d = beDefaults(), out = {on: {}, bought: null, prehub: 0, items: [], avg: c.avg === 30 ? 30 : 7};
    Object.keys(d.on).forEach(k => { out.on[k] = c.on && typeof c.on[k] === "boolean" ? c.on[k] : d.on[k]; });
    const money = v => { const n = Number(v); return Number.isFinite(n) ? Math.round(n) : null; };
    if (c.bought != null && c.bought !== "") { const v = money(c.bought); if (v == null || v < 0) return fail("The price paid must be a positive amount."); out.bought = v; }
    if (c.prehub != null && c.prehub !== "") { const v = money(c.prehub); if (v == null) return fail("Income before the Hub must be an amount."); out.prehub = v; }
    if (Array.isArray(c.items)) { if (c.items.length > 50) return fail("Up to 50 items.");
      for (const it of c.items) { const amt = money(it && it.amount); if (amt == null || amt < 0) return fail("Each item needs a positive amount.");
        const label = String((it && it.label) || "").trim().slice(0, 60); if (!label) return fail("Each item needs a name.");
        const date = /^\d{4}-\d{2}-\d{2}$/.test(String(it.date || "")) ? String(it.date) : "";
        out.items.push({label, amount: amt, kind: it.kind === "income" ? "income" : "cost", date, on: it.on !== false}); } }
    await env.DB.prepare("INSERT INTO kv (k, at, v) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at, v = excluded.v").bind("be:" + u.company_id, Date.now(), JSON.stringify(out)).run();
    return json({ok: true, cfg: out});
  }

  // STOCK (Dec 15 2026) - {days: 1-400 (default 120), level?: alert %}. The analysis is the same for the Hub page and
  // the script. Alert settings come from the request, else from the director's synced script settings (stockAlert).
  // LAB (Dec 26 2026): measurement only - see labAnalysis. Director only, no Torn calls.
  // RECRUITMENT (Dec 27 2026, see pullUserSnapshot): directors list possible applicants from the newest player snapshot
  // with the user's filters - "Unemployed/Employed, Level Range, Account Age Range" - and track who they contacted
  // ("Track contacted recruits"). No Torn calls. Own employees are left out. recruits: {emp: "unemployed" | "employed" |
  // "all", lvMin, lvMax, ageMin, ageMax (days), contacted: "all" | "hide" | "only", sort: "level" | "age" | "awards",
  // dir: "asc" | "desc", offset} -> 50 rows per page + total. recruit_mark: {id, name, on} marks / unmarks one player.
  // Dec 27 2026 checkboxes (user: "Checkboxes - Donator, Faction, Married." + "Recently Left a Company ... within the
  // past 7 days and is still unemployed (if selected)"): donator / faction / married / left = true keeps only players
  // who are donators / in a faction / married / left a company in the RECRUIT_LEFT_DAYS before the newest file (the
  // Employment choice still applies, so with Unemployed they must still be unemployed). Only players in the newest
  // file are listed.
  if (op === "recruits") {
    const no = directorOnly(); if (no) return no;
    const meta = await env.DB.prepare("SELECT at, v FROM kv WHERE k = 'usnap:day'").first(), latest = meta ? meta.v : "";
    const cl = (v, lo, hi, d) => { const n = Math.round(Number(v)); return isNaN(n) || v === "" || v === null || v === undefined ? d : Math.max(lo, Math.min(hi, n)); };
    const lvMin = cl(b.lvMin, 1, 100, 1), lvMax = cl(b.lvMax, 1, 100, 100), ageMin = cl(b.ageMin, 0, 100000, 0), ageMax = cl(b.ageMax, 0, 100000, 100000);
    const nowS = Math.floor(Date.now() / 1000), where = ["p.day = ?", "p.level BETWEEN ? AND ?", "p.signed_up BETWEEN ? AND ?", "COALESCE(p.company, 0) <> ?"];
    const args = [latest, Math.min(lvMin, lvMax), Math.max(lvMin, lvMax), nowS - Math.max(ageMin, ageMax) * 86400 - 86399, nowS - Math.min(ageMin, ageMax) * 86400, u.company_id || -1];
    if (b.donator === true) where.push("COALESCE(p.donator, 0) <> 0");
    if (b.faction === true) where.push("COALESCE(p.faction, 0) <> 0");
    if (b.married === true) where.push("COALESCE(p.spouse, 0) <> 0");
    if (b.left === true && latest) { where.push("p.left_day >= ?"); args.push(utcDay(Date.parse(latest + "T12:00:00Z") - RECRUIT_LEFT_DAYS * 864e5)); }
    const emp = b.emp === "employed" || b.emp === "all" || b.emp === "city" ? b.emp : "unemployed";   // the page's default: Unemployed
    // Dec 28 2026: Unemployed = no company and no city job; City job = no company, one of Torn's city jobs
    if (emp === "unemployed") where.push("COALESCE(p.company, 0) = 0 AND NOT " + CITY_SQL);
    else if (emp === "city") where.push("COALESCE(p.company, 0) = 0 AND " + CITY_SQL);
    else if (emp === "employed") where.push("COALESCE(p.company, 0) <> 0");
    const ctd = b.contacted === "all" || b.contacted === "only" ? b.contacted : "hide";   // the page's default: Hide contacted
    if (ctd === "hide") where.push("c.player_id IS NULL"); else if (ctd === "only") where.push("c.player_id IS NOT NULL");
    // Dec 28 2026 HIDE LIST - user: "Add a hide/ignore list for players on the recruitment list. This should be retained
    // and continue to apply even after later updates to the list. Hidden players should be independent between
    // different directors/users." recruit_hide is keyed by the signed-in player (u.pid), never pruned, and joined to
    // every list; hidden = "hide" (default) leaves them out, "only" lists just them (to unhide).
    const hid = b.hidden === "only" ? "only" : "hide";
    where.push(hid === "only" ? "h.player_id IS NOT NULL" : "h.player_id IS NULL");
    const sortCol = {level: "p.level", age: "p.signed_up", awards: "p.awards"}[b.sort] || "p.level";
    // account age sorts on signed_up the other way round (older account = smaller timestamp)
    let dir = b.dir === "asc" ? "ASC" : "DESC"; if (sortCol === "p.signed_up") dir = dir === "ASC" ? "DESC" : "ASC";
    const off = cl(b.offset, 0, 100000, 0);
    const from = `FROM recruit_pool p LEFT JOIN recruit_contact c ON c.company_id = ? AND c.player_id = p.id
      LEFT JOIN recruit_hide h ON h.pid = ? AND h.player_id = p.id WHERE ${where.join(" AND ")}`;
    const tot = await env.DB.prepare(`SELECT COUNT(*) n ${from}`).bind(u.company_id || -1, u.pid, ...args).first();
    const rows = (await env.DB.prepare(`SELECT p.id, p.name, p.level, p.signed_up, p.company, p.faction, p.awards, p.donator, p.spouse, p.left_day, p.left_company, c.at contacted_at,
        p.job, p.act_mask, p.act_day, ${CITY_SQL} city_job,
        (SELECT f.name FROM field_day f WHERE f.company_id = p.left_company ORDER BY f.day DESC LIMIT 1) left_company_name,
        (SELECT f.name FROM field_day f WHERE f.company_id = p.company ORDER BY f.day DESC LIMIT 1) company_name,
        (SELECT f.type FROM field_day f WHERE f.company_id = p.company ORDER BY f.day DESC LIMIT 1) company_type,
        (SELECT f.rating FROM field_day f WHERE f.company_id = p.company ORDER BY f.day DESC LIMIT 1) company_rating,
        (SELECT n.name FROM faction_name n WHERE n.id = p.faction) faction_name
      ${from} ORDER BY ${sortCol} ${dir}, p.id LIMIT 50 OFFSET ?`).bind(u.company_id || -1, u.pid, ...args, off).all()).results || [];
    const pool = await env.DB.prepare("SELECT COUNT(*) n FROM recruit_pool WHERE day = ?").bind(latest).first();
    const cc = await env.DB.prepare("SELECT COUNT(*) n FROM recruit_contact WHERE company_id = ?").bind(u.company_id || -1).first();
    const hc = await env.DB.prepare("SELECT COUNT(*) n FROM recruit_hide WHERE pid = ?").bind(u.pid).first();   // your hidden players (in today's list or not)
    // company type names for the employer column (Torn's public company list, cached on the Hub)
    let types = {}; try { const ref = await env.DB.prepare("SELECT v FROM kv WHERE k = 'ref:all'").first();
      const list = ref ? (JSON.parse(ref.v) || {}).companies : null, arr = Array.isArray(list) ? list : list ? Object.values(list) : [];
      arr.forEach(c => { if (c && c.id != null) types[Number(c.id)] = c.name; }); } catch (e) { types = {}; }
    rows.forEach(r => { r.company_type_name = r.company_type != null ? types[Number(r.company_type)] || null : null; });
    // "left recently" for each row: within RECRUIT_LEFT_DAYS of the newest file
    const leftFrom = latest ? utcDay(Date.parse(latest + "T12:00:00Z") - RECRUIT_LEFT_DAYS * 864e5) : "9999";
    rows.forEach(r => { r.left_recent = !!(r.left_day && r.left_day >= leftFrom); });
    // Dec 28 2026: each player's last Check now result (recruit_check), so it is still shown after a refresh
    if (rows.length) {
      const ck = (await env.DB.prepare("SELECT player_id, data FROM recruit_check WHERE company_id = ? AND player_id IN (SELECT value FROM json_each(?))")
        .bind(u.company_id || -1, JSON.stringify(rows.map(r => r.id))).all()).results || [];
      const byId = {}; ck.forEach(c => { try { byId[c.player_id] = JSON.parse(c.data); } catch (e) { /* skip a bad row */ } });
      rows.forEach(r => { if (byId[r.id]) r.chk = byId[r.id]; });
    }
    // Dec 28 2026 active days: of = days tracked since the first file with time played (up to RECRUIT_ACT_DAYS); each
    // player's bits are lined up with the newest file (a player missing from the newest files shifts by the gap)
    const ab = await env.DB.prepare("SELECT v FROM kv WHERE k = 'usnap:actbase'").first();
    const dd = (a, z) => Math.round((Date.parse(z + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 864e5);
    const actOf = ab && ab.v && latest ? Math.max(0, Math.min(RECRUIT_ACT_DAYS, dd(ab.v, latest))) : 0;
    rows.forEach(r => {
      const sh = r.act_day && latest ? Math.max(0, dd(r.act_day, latest)) : RECRUIT_ACT_DAYS;
      let m = sh >= RECRUIT_ACT_DAYS ? 0 : ((Number(r.act_mask) || 0) << sh) & ((1 << actOf) - 1), c = 0;
      while (m) { c += m & 1; m >>= 1; }
      r.active = actOf ? c : null; r.city_job = !!r.city_job; delete r.act_mask; delete r.act_day;
    });
    return json({ok: true, day: meta ? meta.v : null, saved_at: meta ? meta.at : null, pool: pool ? pool.n : 0, contacted: cc ? cc.n : 0, left_days: RECRUIT_LEFT_DAYS, hidden: hc ? hc.n : 0,
      act_of: actOf, act_max: RECRUIT_ACT_DAYS, act_base: ab ? ab.v : null,
      total: tot ? tot.n : 0, offset: off, rows: rows.map(r => Object.assign(r, {age: r.signed_up ? Math.max(0, Math.floor((nowS - r.signed_up) / 86400)) : null}))});
  }
  // Dec 27 2026 (user: "Pull the API request without waiting for the scheduled check." then "add the manual button
  // and deploy."): the director's "Pull player list now" button - the same pullUserSnapshot as the scheduled one
  // (1 Torn call), at most once per 10 minutes for the whole Hub.
  if (op === "recruit_pull") {
    const no = directorOnly(); if (no) return no;
    const last = await env.DB.prepare("SELECT at FROM kv WHERE k = 'usnap:manual'").first();
    if (last && Date.now() - last.at < 10 * 60000) return fail("The player list was pulled less than 10 minutes ago - try again in " + Math.ceil((10 * 60000 - (Date.now() - last.at)) / 60000) + " min.", 429);
    await env.DB.prepare("INSERT INTO kv (k, at, v) VALUES ('usnap:manual', ?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at, v = excluded.v").bind(Date.now(), String(u.pid)).run();
    const result = await pullUserSnapshot(env);
    const meta = await env.DB.prepare("SELECT v FROM kv WHERE k = 'usnap:day'").first();
    const pool = await env.DB.prepare("SELECT COUNT(*) n FROM recruit_pool WHERE day = ?").bind(meta ? meta.v : "").first();
    const okr = result === "saved" || result === "unchanged";
    return json({ok: okr, result, day: meta ? meta.v : null, pool: pool ? pool.n : 0, error: okr ? undefined : "Couldn't pull the player list (" + result + "). The Collection tab's log has the details."});
  }
  // Dec 28 2026 "Check now" (user picked it from the Recruitment suggestions): one player's last action and status,
  // read live from Torn with the director's stored key - 1 call per click, at most one every 3 seconds per director.
  if (op === "recruit_check") {
    const no = directorOnly(); if (no) return no;
    const id = Math.round(Number(b.id)); if (!(id > 0)) return fail("no player");
    const last = await env.DB.prepare("SELECT at FROM kv WHERE k = ?").bind("rchk:" + u.pid).first();
    if (last && Date.now() - last.at < 3000) return fail("One check every few seconds - try again in a moment.", 429);
    await env.DB.prepare("INSERT INTO kv (k, at, v) VALUES (?, ?, '') ON CONFLICT(k) DO UPDATE SET at = excluded.at").bind("rchk:" + u.pid, Date.now()).run();
    if (u.key_state !== "ok" || !u.key_sealed) return keyGone();
    let key; try { key = await openKey(env, u.key_sealed); } catch (e) { return keyGone(); }
    // Dec 28 2026 - user: "Add Company History, Trains Received and Job Points used. Current/Best Activity streak.
    // Xanax taken, drugs taken, rehabs." The profile and the player's public personal stats come in ONE call
    // (selections=profile,personalstats; with no stat/cat Torn answers its "popular" set, which holds jobs, drugs and
    // activity). If Torn answers without one of the two parts, that part is read on its own (a 2nd call).
    // Dec 28 2026 fix: the first live check answered "Incorrect category" - personalstats needs a category when it is
    // asked for with another selection, so the call names cat=popular (the set holding jobs, drugs and activity). If
    // the combined call is still refused (anything but a dead key), the profile and the stats are read separately.
    let d;
    try {
      try {
        // [Torn API call - TornCompanyDirector] v2 user/<id> profile + personalstats (cat=popular) - a recruit's last action, status, trains, activity, drugs (Check now)
        d = await torn(`https://api.torn.com/v2/user/${id}?selections=profile,personalstats&cat=popular&key=${encodeURIComponent(key)}`);
      } catch (e) { if (KEY_DEAD.has(e.code)) throw e; d = {}; }
      // [Torn API call - TornCompanyDirector] v2 user/<id>/profile - only if the combined call came back without it
      if (!d || !d.profile) d = Object.assign({}, d, await torn(`https://api.torn.com/v2/user/${id}/profile?key=${encodeURIComponent(key)}`));
      // [Torn API call - TornCompanyDirector] v2 user/<id>/personalstats (cat=popular) - only if the combined call came back without it
      if (!d.personalstats) d = Object.assign({}, d, await torn(`https://api.torn.com/v2/user/${id}/personalstats?cat=popular&key=${encodeURIComponent(key)}`).catch(() => ({})));
    } catch (e) { if (KEY_DEAD.has(e.code)) { await keyFailed(env, u, e); return keyGone(); } return fail("Torn didn't answer: " + (e.message || "error"), 502); }
    const pr = (d && d.profile) || {}, la = pr.last_action || {}, stt = pr.status || {}, ps = d.personalstats;
    // personal stats: the nested "popular" shape (jobs / drugs / other.activity), or a list of {name, value}
    const flat = {}; if (Array.isArray(ps)) ps.forEach(x => { if (x && x.name) flat[x.name] = x.value; });
    const pick = (path, name) => { if (Array.isArray(ps)) return flat[name] ?? null; let o = ps; for (const k of path) { if (o == null) return null; o = o[k]; } return typeof o === "number" ? o : null; };
    const rehab = pick(["drugs", "rehabilitations", "amount"], "rehabs") ?? pick(["drugs", "rehabilitations"], "rehabs");
    const stats = ps ? {trains: pick(["jobs", "trains_received"], "trainsreceived"), job_points: pick(["jobs", "job_points_used"], "jobpointsused"),
      streak: pick(["other", "activity", "streak", "current"], "activestreak"), best_streak: pick(["other", "activity", "streak", "best"], "bestactivestreak"),
      xanax: pick(["drugs", "xanax"], "xantaken"), drugs: pick(["drugs", "total"], "drugsused"), rehabs: rehab} : null;
    const res = {id, at: Date.now(), last_action: {status: la.status || null, relative: la.relative || null, timestamp: la.timestamp || null},
      status: {state: stt.state || null, description: stt.description || null, until: stt.until || null}, stats};
    // Dec 28 2026 - user: "Cache results from API pulls for each member when they are pulled so that they are still
    // visible after a refresh." Each check is kept per company (recruit_check) and comes back with the player list;
    // kept RECRUIT_KEEP_DAYS like the list itself (trimmed with each new player list).
    await env.DB.prepare(`INSERT INTO recruit_check (company_id, player_id, at, data) VALUES (?, ?, ?, ?)
      ON CONFLICT(company_id, player_id) DO UPDATE SET at = excluded.at, data = excluded.data`).bind(u.company_id || -1, id, res.at, JSON.stringify(res)).run();
    return json(Object.assign({ok: true}, res));
  }
  // Dec 28 2026 hide / unhide a player on YOUR Recruitment list (recruit_hide, per signed-in player, kept for good)
  if (op === "recruit_hide") {
    const no = directorOnly(); if (no) return no;
    const id = Math.round(Number(b.id)); if (!(id > 0)) return fail("no player");
    if (b.on === false) await env.DB.prepare("DELETE FROM recruit_hide WHERE pid = ? AND player_id = ?").bind(u.pid, id).run();
    else await env.DB.prepare(`INSERT INTO recruit_hide (pid, player_id, name, at) VALUES (?, ?, ?, ?)
      ON CONFLICT(pid, player_id) DO UPDATE SET at = excluded.at, name = excluded.name`).bind(u.pid, id, String(b.name || "").slice(0, 40), Date.now()).run();
    return json({ok: true});
  }
  if (op === "recruit_mark") {
    const no = directorOnly(); if (no) return no;
    const id = Math.round(Number(b.id)); if (!(id > 0)) return fail("no player");
    if (b.on === false) await env.DB.prepare("DELETE FROM recruit_contact WHERE company_id = ? AND player_id = ?").bind(u.company_id || -1, id).run();
    else await env.DB.prepare(`INSERT INTO recruit_contact (company_id, player_id, name, at, by_pid) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(company_id, player_id) DO UPDATE SET at = excluded.at, by_pid = excluded.by_pid, name = excluded.name`).bind(u.company_id || -1, id, String(b.name || "").slice(0, 40), Date.now(), u.pid).run();
    return json({ok: true});
  }

  if (op === "lab") {
    const no = directorOnly(); if (no) return no;
    const rows = ((await env.DB.prepare("SELECT day, data FROM company_day WHERE company_id = ? ORDER BY day DESC LIMIT ?").bind(u.company_id, LAB_DAYS).all()).results || []).reverse();
    const recs = rows.map(r => { let d = null; try { d = JSON.parse(r.data || "null"); } catch (e) { d = null; } return {day: r.day, d}; });
    return json(Object.assign({ok: true}, labAnalysis(recs)));
  }

  if (op === "stock") {
    const no = directorOnly(); if (no) return no;
    const cid = u.company_id;
    const left = await backfillSummaries(env, cid);
    const n = Math.max(1, Math.min(400, Number(b.days) || 120));
    const rows = ((await env.DB.prepare("SELECT day, source, summary FROM company_day WHERE company_id = ? ORDER BY day DESC LIMIT ?").bind(cid, n).all()).results || [])
      .reverse().map(r => { let s = {}; try { s = JSON.parse(r.summary || "{}") || {}; } catch (e) { s = {}; } return {day: r.day, source: r.source, customers: s.customers, income: s.income, totEff: s.totEff ?? null, stock: s.stock || null}; });
    let cfg = null;
    try { const st = await env.DB.prepare("SELECT data FROM user_settings WHERE pid = ?").bind(u.pid).first(); cfg = st ? (JSON.parse(st.data) || {}).stockAlert || null : null; } catch (e) { cfg = null; }
    const opt = Object.assign({}, cfg || {});
    if (b.level != null && Number(b.level) >= 1 && Number(b.level) <= 100) opt.level = Number(b.level);
    if (b.storageAlert != null) opt.storageAlert = !!b.storageAlert;
    if (b.soldOutAlert != null) opt.soldOutAlert = !!b.soldOutAlert;
    // the company type's start-up cost (Torn's public company list, cached on the Hub) prices the storage upgrades
    try { const ref = await env.DB.prepare("SELECT v FROM kv WHERE k = 'ref:all'").first();
      const list = ref ? (JSON.parse(ref.v) || {}).companies : null, arr = Array.isArray(list) ? list : list ? Object.values(list) : [];
      const t = arr.find(c => Number(c.id) === Number(u.company_type)); opt.startupCost = t ? num(t.cost) : null; opt.typeName = t ? t.name : null; } catch (e) { opt.startupCost = null; }
    return json(Object.assign({ok: true, more: left, has: rows.some(r => r.stock && r.stock.items && r.stock.items.length)}, stockAnalysis(rows, opt)));
  }

  if (op === "data") {
    const days = u.director && u.company_id ? ((await env.DB.prepare("SELECT day, captured, source, length(data) AS bytes FROM company_day WHERE company_id = ? ORDER BY day DESC LIMIT 800").bind(u.company_id).all()).results || []) : [];
    let field = {companies: null, days: 0};
    if (u.company_type) {
      const f = await env.DB.prepare("SELECT COUNT(*) AS days FROM field_run WHERE type = ? AND complete = 1").bind(u.company_type).first();
      const l = await env.DB.prepare("SELECT companies FROM field_run WHERE type = ? AND complete = 1 ORDER BY day DESC LIMIT 1").bind(u.company_type).first();
      field = {companies: l ? l.companies : null, days: f ? f.days : 0};
    }
    return json({ok: true, company: u.company_id || null, director_only: !u.director, days, bytes: days.reduce((t, d) => t + (d.bytes || 0), 0),
      imported: days.filter(d => d.source === "import").length, field});
  }

  // Deleting stored days: the company's director only.
  if (op === "delete_day" || op === "delete_data") {
    if (!u.director || !u.company_id) return fail("Only the company's director can delete its stored days.", 403);
    if (op === "delete_day") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.day || ""))) return fail("Which day?", 400);
      await env.DB.prepare("DELETE FROM company_day WHERE company_id = ? AND day = ?").bind(u.company_id, b.day).run();
    } else {
      await env.DB.prepare("DELETE FROM company_day WHERE company_id = ?").bind(u.company_id).run();
      await env.DB.prepare("DELETE FROM collect_log WHERE company_id = ?").bind(u.company_id).run();
      // Dec 18 2026: the employee value watch goes with the company's data
      await env.DB.prepare("DELETE FROM emp_reading WHERE company_id = ?").bind(u.company_id).run();
      await env.DB.prepare("DELETE FROM emp_event WHERE company_id = ?").bind(u.company_id).run();
      await env.DB.prepare("DELETE FROM kv WHERE k = ?").bind("ev:" + u.company_id).run();
      await env.DB.prepare("DELETE FROM kv WHERE k = ?").bind("be:" + u.company_id).run();   // Dec 20 2026: break-even settings
      await env.DB.prepare("DELETE FROM kv WHERE k = ?").bind("effchk:" + u.company_id).run();   // Dec 22 2026: the efficiency check
      await env.DB.prepare("DELETE FROM kv WHERE k = ? OR k LIKE ?").bind("rkref:" + u.company_id, "starest:" + u.company_id + ":%").run();   // Dec 25 2026: rankings refresh + star estimates
    }
    return json({ok: true});
  }

  // SHARING (Dec 14 2026) - the director's own company only (a viewer never gets here: not in VIEW_OPS).
  //   share_list                      who the company is shared with
  //   share_add {pid}                 Torn names the player (one call with the director's key) - then they can sign in
  //   share_remove {pid}              revoke: their next request is refused
  if (op === "share_list" || op === "share_add" || op === "share_remove") {
    const no = directorOnly(); if (no) return no;
    const cid = u.company_id;
    if (op === "share_add") {
      const vp = num(b.pid);
      if (!vp || vp < 1 || vp > 99999999) return fail("Enter the player's Torn ID (numbers only).", 400);
      if (vp === pid) return fail("That's you.", 400);
      const have = await env.DB.prepare("SELECT 1 FROM shares WHERE company_id = ? AND viewer_pid = ?").bind(cid, vp).first();
      if (have) return fail("Already shared with that player.", 409);
      const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM shares WHERE company_id = ?").bind(cid).first();
      if (n && n.n >= SHARES_MAX) return fail("A company can be shared with up to " + SHARES_MAX + " players.", 409);
      if (u.key_state !== "ok" || !u.key_sealed) return keyGone();
      let key; try { key = await openKey(env, u.key_sealed); } catch (e) { return fail("Your stored key couldn't be read - sign in again.", 409); }
      let p;
      // [Torn API call - TornCompanyDirector] who the new viewer is (name), with the director's key
      try { p = await torn(`https://api.torn.com/user/${vp}?selections=basic&key=${encodeURIComponent(key)}`); }
      catch (e) { return fail(e.code === 6 ? "Torn has no player with that ID." : e.code ? "Torn said: " + e.message : "Couldn't reach Torn just now - try again.", e.code ? 404 : 502); }
      await env.DB.prepare("INSERT INTO shares (company_id, viewer_pid, viewer_name, owner_pid, created) VALUES (?, ?, ?, ?, ?)")
        .bind(cid, vp, String(p.name || ""), pid, Date.now()).run();
    }
    if (op === "share_remove") await env.DB.prepare("DELETE FROM shares WHERE company_id = ? AND viewer_pid = ?").bind(cid, num(b.pid)).run();
    const rows = (await env.DB.prepare("SELECT viewer_pid, viewer_name, created, last_view FROM shares WHERE company_id = ? ORDER BY created").bind(cid).all()).results || [];
    return json({ok: true, shares: rows.map(r => ({pid: r.viewer_pid, name: r.viewer_name, since: r.created, last_view: r.last_view || null})), max: SHARES_MAX});
  }

  // LOGOUT - CONTINUE COLLECTION (user, Dec 6 2026: three log-out options): only this browser's pass is cleared.
  // The stored key stays, so the timer keeps recording, and other devices stay signed in.
  if (op === "signout") return json({ok: true}, 200, signedOut);

  // LOGOUT - STOP COLLECTION: the stored key is removed, so collection stops; the stored days stay for when they sign in again.
  if (op === "logout") {
    await env.DB.prepare("UPDATE users SET key_sealed = NULL, key_state = 'none', key_err = NULL WHERE pid = ?").bind(pid).run();
    return json({ok: true}, 200, signedOut);
  }

  // LOG OUT AND DELETE MY DATA: key gone, and (for a director) every stored day of their company. The caller has
  // to send confirm:"DELETE" - the pages ask the player to type it. ("forget" with data:true is the older name.)
  if (op === "logout_delete" || op === "forget") {
    const wipe = op === "logout_delete" ? true : !!b.data;
    if (op === "logout_delete" && b.confirm !== "DELETE") return fail("Type DELETE to confirm.", 400);
    await env.DB.prepare("UPDATE users SET key_sealed = NULL, key_state = 'none', key_err = NULL WHERE pid = ?").bind(pid).run();
    if (wipe && u.director && u.company_id) {
      await env.DB.prepare("DELETE FROM company_day WHERE company_id = ?").bind(u.company_id).run();
      await env.DB.prepare("DELETE FROM collect_log WHERE company_id = ?").bind(u.company_id).run();
      // Dec 18 2026: the employee value watch goes with the company's data
      await env.DB.prepare("DELETE FROM emp_reading WHERE company_id = ?").bind(u.company_id).run();
      await env.DB.prepare("DELETE FROM emp_event WHERE company_id = ?").bind(u.company_id).run();
      await env.DB.prepare("DELETE FROM kv WHERE k = ?").bind("ev:" + u.company_id).run();
      await env.DB.prepare("DELETE FROM kv WHERE k = ?").bind("be:" + u.company_id).run();   // Dec 20 2026: break-even settings
      await env.DB.prepare("DELETE FROM kv WHERE k = ?").bind("effchk:" + u.company_id).run();   // Dec 22 2026: the efficiency check
      await env.DB.prepare("DELETE FROM kv WHERE k = ? OR k LIKE ?").bind("rkref:" + u.company_id, "starest:" + u.company_id + ":%").run();   // Dec 25 2026: rankings refresh + star estimates
      await env.DB.prepare("DELETE FROM shares WHERE company_id = ?").bind(u.company_id).run();   // Dec 14 2026: its shares too
    }
    // the opt-in synced settings are this player's data too
    if (wipe) await env.DB.prepare("DELETE FROM user_settings WHERE pid = ?").bind(pid).run();
    if (wipe) await env.DB.prepare("DELETE FROM kv WHERE k = ?").bind("hrm:" + pid).run();   // Dec 22 2026: the HR Management check (asked again after a new sign-in)
    return json({ok: true}, 200, signedOut);
  }

  return fail("Unknown request.", 400);
}

// =====================================================================================================
// ACCOUNT PAGE (GET /) - the Hub's own page for a signed-in player (user, Dec 6 2026: "There needs to be a
// 'Logged in as' section that shows your companies data that has been collected on the hub. This information
// needs to be able to be deleted, as well as a logout button, and a 'logout and delete my data'" and then
// "I wanted the logout buttons on the HUB. Having the options on the tool are good still too, but primarily want
// the option enabled on the HUB.").
// One self-contained page. It reads everything through POST /api with the pass cookie (ops me + data) and draws
// it with textContent only, so nothing stored can turn into markup.
//   Delete a day / all my data              -> op delete_day / delete_data   (director only; stays signed in)
//   Logout - Continue Collection            -> op signout        this browser's pass only; key + collection stay
//   Logout - Stop Collection                -> op logout         removes the stored key (collection STOPS), keeps
//                                                                the stored days, signed out everywhere
//   Logout - Stop Collection & Delete Data  -> op logout_delete  key + every stored day gone; asks to type DELETE
//   The four buttons are stacked together at the bottom of the page, with "Download my data" (op export) above them.
//   Also (Dec 6 2026): the collection warning line at the top (op me -> warning), a Pull Data button under Hub
//   collection (op pull force:true, once per minute since Dec 19 2026), each day's source + an "Imported" tag, and - directors
//   only - stored days are listed only for the company's director.
// The shared public company list is never deleted by these - it isn't tied to a player.
// =====================================================================================================
const PAGE_CSS = `
body{margin:0;background:#17171b;color:#e8e8ea;font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:560px;margin:0 auto;padding:20px 14px 40px}
h1{font-size:20px;margin:0 0 2px;color:#f0a020}
h2{font-size:13.5px;margin:22px 0 8px;color:#f0a020}
h2.red{color:#f87171}
p{margin:6px 0}.dim{color:#a6a6b0;font-size:12.5px}
.card{background:#0e0e12;border:1px solid #2a2a31;border-radius:10px;padding:12px}
.card.red{border-color:#f87171}
.who{display:flex;align-items:center;gap:10px}
.who b{font-size:17px}.who span.id{color:#a6a6b0;font-size:12.5px;font-weight:400}
.badge{font-size:11px;font-weight:700;padding:2px 8px;border-radius:6px;background:#3a2a10;color:#f0c060;margin-left:auto;flex:none}
.grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin:10px 0}
.grid.two{grid-template-columns:repeat(2,minmax(0,1fr))}
.cell{background:#17171b;border-radius:7px;padding:6px 9px;min-width:0}
.tile{background:#0e0e12;border:1px solid #2a2a31;border-radius:9px;padding:8px 10px;min-width:0}
.k{font-size:11px;color:#a6a6b0}.v{font-size:15px;font-weight:700;overflow-wrap:anywhere}
.ok{color:#4ade80}.bad{color:#f87171}.amber{color:#f0a020}
button{min-height:44px;padding:0 16px;border-radius:8px;font:700 14px system-ui,sans-serif;cursor:pointer}
button:disabled{opacity:.5;cursor:default}
.b1{border:none;background:#f0a020;color:#141418}
.b2{border:1px solid #f0a020;background:transparent;color:#f0a020}
.b3{border:1px solid #f87171;background:transparent;color:#f87171}
.b4{border:none;background:#f87171;color:#141418}
.b5{border:1px solid #34343c;background:transparent;color:#c8c8d0}
.full{width:100%}
.days{background:#0e0e12;border:1px solid #2a2a31;border-radius:10px;margin:10px 0}
.day{display:flex;align-items:center;gap:10px;padding:8px 12px}
.day + .day{border-top:1px solid #2a2a31}
.day div{flex:1;min-width:0}
.day button{min-height:40px;width:44px;padding:0;flex:none}
input{width:100%;box-sizing:border-box;height:44px;background:#0e0e12;border:1px solid #3a3a44;border-radius:8px;color:#e8e8ea;font:15px system-ui,sans-serif;padding:0 12px}
label{display:block;font-size:12.5px;color:#a6a6b0;margin:14px 0 4px}
table{width:100%;border-collapse:collapse;margin:14px 0;font-size:12.5px}
td{border:1px solid #2a2a31;padding:6px 8px;vertical-align:top}td:first-child{color:#a6a6b0;width:38%}
#msg{margin:12px 0;padding:10px 12px;border-radius:8px;background:#0e0e12;border:1px solid #2a2a31;display:none}
#msg.ok{border-color:#4ade80;color:#e8e8ea}#msg.bad{border-color:#f87171;color:#e8e8ea}
#veil{position:fixed;inset:0;background:rgba(0,0,0,.7);display:none;align-items:center;justify-content:center;padding:14px}
#veil .card{max-width:420px;width:100%;background:#17171b}
#veil ul{margin:6px 0 10px;padding-left:18px}
.two-btn{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:12px}
.stack p{margin:4px 0 14px}.stack p:last-child{margin-bottom:0}
.tag{font-size:10.5px;font-weight:700;padding:1px 6px;border-radius:4px;background:#1f2a3a;color:#8ab4f8;margin-left:6px}
.warn{background:#2a1416;border:1px solid #f87171;border-radius:10px;padding:10px 12px;margin:12px 0 0;display:flex;gap:10px;align-items:flex-start}
.warn b{color:#f87171}
`;
const PAGE_HEAD = title => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${title}</title><style>${PAGE_CSS}</style></head><body><main>`;
// =====================================================================================================
// ACCOUNT PAGE (GET /) - Dec 11 2026: the Hub's own data pages (user: "Data should be viewable on the HUB.", chose
// layout B of the examples: "a dashboard with tabs"; collection log "Yes"; imported Company Console days shown with
// the Hub's own days, marked "Imported" - "Yes"). Tabs: Overview · Days · Employees · Collection · Account (the tab is
// kept in the address, #days etc.). Wide on desktop, one column on a phone. Everything comes from ops me + data +
// overview; nothing here calls Torn except Update HUB (op pull). Plain DOM building - no template literals inside
// this page, because the whole page is itself one template literal in this file.
// =====================================================================================================
const ACCOUNT_CSS = `
main{max-width:1080px}
.top{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.top .t{flex:1;min-width:0}
.pill{font-size:11.5px;font-weight:700;padding:3px 10px;border-radius:999px;background:#0e0e12;border:1px solid #2a2a31;white-space:nowrap}
.pill i{display:inline-block;width:7px;height:7px;border-radius:50%;background:#4ade80;margin-right:5px;vertical-align:1px}
.pill i.off{background:#f87171}
.tabs{display:flex;gap:2px;border-bottom:1px solid #2a2a31;margin:14px 0 12px;overflow-x:auto;scrollbar-width:none}
.tabs a{padding:9px 12px;font-weight:700;font-size:13px;color:#a6a6b0;text-decoration:none;border-bottom:2px solid transparent;white-space:nowrap}
.tabs a.on{color:#f0a020;border-color:#f0a020}
.g4{grid-template-columns:repeat(4,minmax(0,1fr))}.g5{grid-template-columns:repeat(5,minmax(0,1fr))}.g5 .tile .bar{margin-top:6px}
.s{font-size:11px;color:#a6a6b0}
.strip{display:flex;gap:8px;align-items:center;flex-wrap:wrap;background:#0e0e12;border:1px solid #2a2a31;border-radius:10px;padding:8px 12px;margin:6px 0}
.getscript{border-color:#6b4a18;align-items:center}.getscript .dim{font-size:12.5px;margin-top:2px;line-height:1.4}
.getscript .dl{margin-top:0;padding:0 16px;flex:0 0 auto}
@media(max-width:600px){.getscript{flex-direction:column;align-items:stretch}.getscript .dl{margin-top:8px}}
.dl{display:flex;align-items:center;justify-content:center;margin-top:10px;min-height:44px;border-radius:8px;border:1px solid #f0a020;color:#f0a020;font-weight:700;text-decoration:none}
.dl:hover,.dl:focus-visible{background:#2a2414}
.strip select{background:#141418;color:#e8e8ea;border:1px solid #3a3a44;border-radius:8px;padding:8px 10px;font:inherit;font-size:14px;min-height:38px}
.tag.am{background:#3a2a10;color:#f0c060;margin-left:0}.tag.ok{background:#12301c;color:#4ade80;margin-left:0}
/* Overview (Dec 19 2026): figure tiles with up/down markers, grouped breakdown tiles */
.ovk{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:6px 0 4px}
.ovt{padding:10px 12px}.ovt .v{font-size:21px;margin-top:2px}.ovt .s{font-size:11.5px;color:#a6a6b0;margin-top:6px}
.ovk.two{grid-template-columns:repeat(2,minmax(0,1fr));margin-top:0}.tni{white-space:nowrap}.tni .k{font-size:13px;color:#a6a6b0;font-weight:400}.tni b{font-size:15px}.tnip{margin-left:auto}@media(max-width:600px){.tnip{margin-left:0;width:100%;margin-top:6px}}.ovt.sm .v{font-size:17px}
.chips{display:flex;flex-wrap:wrap;gap:4px;margin-top:8px}
.chip{font-size:11.5px;font-weight:600;padding:3px 7px;border-radius:6px;background:#1b1b21;color:#a6a6b0;white-space:nowrap}
.chip.ok{background:#12301c;color:#4ade80}.chip.bad{background:#3a1616;color:#f87171}
.bkt{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;align-items:stretch;margin:6px 0 8px}
.grp.stockw{margin-bottom:8px}.grp.stockw .sbody{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(0,1fr);gap:18px;align-items:center}.grp.stockw .st4{grid-template-columns:repeat(4,minmax(0,1fr))}.grp.stockw .sr .en.est{border-top:0;padding-top:0}.grp.stockw .sr .bar{margin-top:6px}
.grp.wages .wl{column-count:3;column-gap:22px}.grp.wages .wl .en{break-inside:avoid}
.grp{padding:10px 12px}.grp .gh{display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin-bottom:4px}
.grp .gh .k{font-size:12px;font-weight:700;color:#e8e8ea;text-transform:uppercase;letter-spacing:.04em}.grp .gh .v{font-size:16px}
.grp .en{display:flex;justify-content:space-between;align-items:baseline;gap:10px;padding:6px 0;border-top:1px solid #222229;font-size:13px}
.grp .en .n{min-width:0;overflow-wrap:anywhere}.grp .en small{font-size:11.5px;color:#a6a6b0;margin-left:7px}
.grp .st3{display:grid;grid-template-columns:repeat(auto-fit,minmax(70px,1fr));gap:6px;margin-top:6px}.grp .st3 .c{background:#17171b;border-radius:7px;padding:6px 8px}.grp .st3 .k{font-size:11px;color:#a6a6b0}.grp .st3 .v{font-size:14px;font-weight:700}.grp .sn{font-size:12px;font-weight:600;margin-top:8px}
.grp .st4{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;margin-top:6px}.grp .st4 .c{background:#17171b;border-radius:7px;padding:6px 8px;border:1px solid transparent}.grp .st4 .k{font-size:11px;color:#a6a6b0}.grp .st4 .v{font-size:15px;font-weight:700}.grp .st4 .c.now{border-color:#f0a020}.grp .st4 .c.now .v{color:#f0a020}.grp .en>span:last-child{white-space:nowrap;font-weight:600}
.grp .en.tot{border-top:1px solid #3a3a44;font-weight:700}.grp .en.est{border-top:1px dashed #3a3a44}.grp .st4+.en.est{margin-top:8px}.grp .s{font-size:11.5px;color:#a6a6b0;margin-top:6px}
.grp .bar{height:6px;background:#222229;border-radius:4px;margin-top:8px;overflow:hidden}.grp .bar i{display:block;height:100%;background:#f0a020}
@media(max-width:600px){.ovk.two{grid-template-columns:repeat(2,minmax(0,1fr))}.ovt.sm{display:block}}
/* Break even tab (Dec 20 2026) */
.betop{padding:14px 16px}.beh{display:flex;align-items:center;gap:14px}.bebig{font-size:38px;font-weight:800;line-height:1}.betop .k{font-size:15px;font-weight:700}.betop .s{font-size:13px;color:#a6a6b0}
.bebar{height:10px;margin:12px 0 8px;background:#222229;border-radius:6px;overflow:hidden}.bebar i{display:block;height:100%;background:#f0a020}
.berow{display:flex;align-items:center;flex-wrap:wrap;gap:6px 10px;padding:8px 0;border-top:1px solid #222229}.berow .bel{display:flex;align-items:center;gap:10px;flex:1;min-width:0;cursor:pointer}
.berow .n{min-width:0}.berow .n small{display:block;font-size:11.5px;color:#a6a6b0}.berow .bev{font-weight:700;white-space:nowrap}.berow .bev.off{opacity:.4;text-decoration:line-through}
.berow input[type=checkbox]{width:20px;height:20px;min-width:20px;flex:0 0 20px;accent-color:#f0a020}.bein{flex-basis:100%;display:flex;align-items:center;gap:8px;padding-left:30px}.bein .dim{font-size:12px;flex:0 1 auto}.bein input{height:38px;max-width:180px}
.bex{min-height:30px;padding:0 9px}.betot{display:flex;justify-content:space-between;padding:10px 0 2px;border-top:1px solid #3a3a44;font-weight:700}
.beform{display:grid;grid-template-columns:2fr 1.2fr 1.2fr 1fr auto;gap:8px;align-items:center}.beform input{height:40px}
@media(max-width:600px){.beform{grid-template-columns:1fr 1fr}.beform input:first-child{grid-column:1/-1}.bebig{font-size:30px}.bein{padding-left:0}.bein input{max-width:none}}
/* Overview day picker + calendar (Dec 19 2026) */
.dpk{background:#0e0e12;border:1px solid #2a2a31;border-radius:10px;padding:10px 12px;margin:8px 0 4px}
.dprow{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.dprow .tag{margin-left:4px}
.b5.arr{min-width:44px;padding:0 12px;font-size:15px}
.dbtn{display:inline-flex;align-items:center;gap:10px;background:#17171b;color:#f0a020;border:1px solid #3a3a44;font-size:16px;padding:0 14px}.dbtn .dc{color:#a6a6b0;font-size:12px}
.dpi{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-top:8px;font-size:12.5px}.b5.sm{min-height:34px;padding:0 12px;font-size:12.5px}
.cal{margin-top:10px;max-width:360px;background:#141418;border:1px solid #2a2a31;border-radius:10px;padding:10px}
.calh{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px}.calh .b5.arr{min-height:36px;min-width:40px}
.calg{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px;text-align:center}
.cw{font-size:11px;color:#a6a6b0;padding:2px 0}
.cd{min-height:38px;display:flex;align-items:center;justify-content:center;border-radius:7px;font-size:13px;padding:0}
.cd.no{color:#4a4a52}.cd.blank{visibility:hidden}
button.cd{border:1px solid transparent;font-weight:600}button.cd.rec{background:#2a1f0c;color:#f0c060}button.cd.imp{background:#202026;color:#c8c8d0}
button.cd.on{background:#f0a020;color:#141418;border-color:#f0a020}button.cd:hover{border-color:#f0a020}
.cal .s{font-size:11.5px;color:#a6a6b0;margin-top:8px}
@media(max-width:600px){.cal{max-width:none}.dbtn{flex:1;justify-content:space-between;font-size:15px}}
@media(max-width:900px){.g5{grid-template-columns:repeat(3,minmax(0,1fr))}.grp.stockw .sbody{grid-template-columns:minmax(0,1fr);gap:8px}.grp.wages .wl{column-count:2}}
@media(max-width:600px){.g5{grid-template-columns:repeat(2,minmax(0,1fr))}.g5>.tile:last-child:nth-child(odd){grid-column:1/-1}.bkt{grid-template-columns:minmax(0,1fr)}.grp.stockw .st4{grid-template-columns:repeat(2,minmax(0,1fr))}.grp.wages .wl{column-count:1}.ovk{grid-template-columns:minmax(0,1fr)}.ovt{display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:8px}.ovt .chips{margin-top:0;flex-direction:column;align-items:flex-end;grid-row:1/3;grid-column:2}.ovt .s{grid-column:1}}
.cols{display:grid;gap:14px}
@media(min-width:900px){.cols.c2{grid-template-columns:minmax(0,1.6fr) minmax(0,1fr)}.cols.c2r{grid-template-columns:minmax(0,1fr) minmax(0,1.6fr)}}
.cols h2:first-child{margin-top:0}
.rows{background:#0e0e12;border:1px solid #2a2a31;border-radius:10px;overflow:hidden}
.row{display:flex;align-items:center;gap:10px;padding:8px 12px}.row+.row{border-top:1px solid #2a2a31}
.row .m{flex:1;min-width:0}.row .r{text-align:right;flex:none}
.bar{height:6px;border-radius:3px;background:#2a2a31;overflow:hidden;margin-top:4px}.bar i{display:block;height:100%}
.tw{overflow-x:auto;background:#0e0e12;border:1px solid #2a2a31;border-radius:10px}
.tw table{margin:0;font-size:12.5px}
.tw th{font-size:11px;color:#a6a6b0;font-weight:600;text-align:right;padding:7px 8px;border-bottom:1px solid #2a2a31;white-space:nowrap}
.tw td{border:0;border-bottom:1px solid #1f1f25;padding:7px 8px;text-align:right;white-space:nowrap;width:auto;color:#e8e8ea}
.tw th:first-child,.tw td:first-child{text-align:left}.tw tr:last-child td{border-bottom:0}
.tw td.ok{color:#4ade80}.tw td.bad{color:#f87171}.tw td.amber{color:#f0a020}.tw td.dim{color:#a6a6b0}
.show-s{display:none}
.tw td button{min-height:30px;width:34px;padding:0}
.stkcfg label{display:flex;gap:8px;align-items:center;margin:0;font-size:13px;color:#e8e8ea;flex-wrap:wrap}
.stkcfg input[type=checkbox]{width:18px;height:18px;min-height:0;margin:0;flex:0 0 auto;accent-color:#f0a020}
.stkcfg input[type=number]{width:74px;min-height:34px;padding:4px 8px;margin:0;flex:0 0 auto}
.rcf{display:flex;flex-wrap:wrap;gap:12px 22px}.rcg .k{font-size:12px;color:#a6a6b0;margin-bottom:4px}.rcr{display:flex;align-items:center;gap:6px}
.rcr input[type=number]{width:84px;height:38px;max-width:none;padding:4px 8px;margin:0}
.rcw{flex-wrap:wrap;gap:8px 18px}.rcc{display:inline-flex;align-items:center;gap:6px;font-size:14px;color:#e8e8ea;cursor:pointer;margin:0}.rcc input{width:18px;height:18px;margin:0;accent-color:#f0c060;max-width:none}
.rct a.rl{color:#f0c060;text-decoration:none;font-weight:700}.rct a.rl:hover{text-decoration:underline}.rct a.rl2{color:#e8e8ea;text-decoration:none}.rct a.rl2:hover{color:#f0c060}
.rcb{display:flex;flex-direction:column;align-items:flex-end;gap:5px}
.estg{display:grid;grid-template-columns:max-content 1fr;gap:6px 14px;margin:10px 0 4px;font-size:13.5px}.estg .ek{color:#8a8a94;font-size:11px;text-transform:uppercase;letter-spacing:.05em;padding-top:2px}
@media (max-width:600px){.estg{grid-template-columns:1fr;gap:2px}.estg .ek{padding-top:6px}}
.rck{display:grid;grid-template-columns:max-content 1fr;gap:5px 12px;margin-top:7px;padding:8px 10px;border:1px solid #2c2c36;border-radius:9px;background:#14141a;max-width:520px;white-space:normal}
.rck .rk{color:#8a8a94;font-size:10.5px;text-transform:uppercase;letter-spacing:.06em;font-weight:600;padding-top:2px}
.rck .rv{display:flex;flex-wrap:wrap;gap:2px 14px;font-size:12.5px}.rck .ri{white-space:nowrap}.rck .rl3{color:#a6a6b0}.rck b{color:#ededf0;font-weight:600;font-variant-numeric:tabular-nums}
tr.rckp td{border-bottom:0!important}tr.rckr td{padding-top:0!important}tr.rckr .rck{margin-top:0}
@media (max-width:600px){.rck{gap:4px 10px;padding:7px 9px;max-width:none}.rck .rk{font-size:10px;padding-top:3px}.rck .rv{font-size:12px;gap:1px 12px}}.rcb .b5.sm{min-height:30px;padding:0 10px;font-size:12px;width:auto;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center;border-radius:8px;text-decoration:none;box-sizing:border-box}
.warn.am{background:#2a2414;border-color:#f0a020}.warn.am b{color:#f0c060}
.legend{display:flex;gap:12px;flex-wrap:wrap;font-size:11px;color:#a6a6b0;margin-top:6px}.legend i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:4px;vertical-align:-1px}
.narrowcol{max-width:600px}
.seg{display:inline-flex;border:1px solid #34343c;border-radius:8px;overflow:hidden;max-width:100%}
.seg button{min-height:38px;border:0;border-radius:0;background:transparent;color:#c8c8d0;padding:0 14px;font-size:13px}
.seg button+button{border-left:1px solid #34343c}.seg button.on{background:#f0a020;color:#141418}
.tw select{background:#141418;color:#e8e8ea;border:1px solid #3a3a44;border-radius:7px;padding:5px 6px;font:inherit;font-size:12.5px;max-width:200px}
.tw select.mv{border-color:#f0a020}
.tw input.slot{width:68px;height:34px;padding:0 8px;font-size:14px;text-align:right}
.tw td .sub{display:block;font-size:10.5px;color:#a6a6b0;white-space:normal}
.tw td.l{text-align:left;white-space:normal}
.tw th.l{text-align:left}.tw td.l.ind{padding-left:24px;color:#c8c8d0}.tw.vw td.l{min-width:120px}.tw td .sub.show-s{display:none}
.tw td .ord{min-height:30px;width:30px;padding:0;margin-right:3px;font-size:12px}
.asbtns{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}.asbtns button{min-height:40px}
.chg{display:inline-block;margin-right:12px}
@media(max-width:600px){.tw.vw td,.tw.vw th{font-size:12px;padding:8px 6px}.tw.vw td.l{min-width:92px}.tw td .sub.show-s{display:block}.seg button{padding:0 10px}.tw select{max-width:170px}.g4{grid-template-columns:repeat(2,minmax(0,1fr))}.hide-s{display:none}.show-s{display:inline}.tw td,.tw th{padding:7px 6px}.tabs a{padding:9px 5px;font-size:12px}}
`;
const ACCOUNT_PAGE = PAGE_HEAD("Torn Company Director Hub") + `<style>${ACCOUNT_CSS}</style>
<div class="top"><div class="t"><h1>Torn Company Director Hub</h1><div class="dim" id="sub">Your company's records, read from Torn every day from 18:05 TCT.</div></div><span class="pill" id="who" hidden></span></div>
<div id="msg" role="status"></div>
<div id="app"><p class="dim">Loading…</p></div>
</main>
<div id="veil" role="dialog" aria-modal="true" aria-labelledby="vt"><div class="card red">
<b id="vt" style="font-size:16px">Log out, stop collection and delete data?</b>
<p class="dim" style="margin-top:10px">Removed from the Hub:</p><ul id="vl"></ul>
<p class="dim">Not removed: the shared public list of companies of your type, which isn't tied to you.</p>
<p style="color:#f0c060;font-size:12.5px">This cannot be undone. Signing in again later starts a new history from that day.</p>
<label for="vc">Type DELETE to confirm</label><input id="vc" autocomplete="off">
<div class="two-btn"><button class="b5" id="vn" type="button">Cancel</button><button class="b4" id="vy" type="button" disabled>Delete and log out</button></div>
</div></div>
<script>
const $=id=>document.getElementById(id),app=$("app"),msg=$("msg");
const el=(t,c,x)=>{const e=document.createElement(t);if(c)e.className=c;if(x!==undefined)e.textContent=x;return e};
const say=(t,ok)=>{msg.textContent=t;msg.className=ok?"ok":"bad";msg.style.display="block";msg.scrollIntoView({block:"nearest"})};
// CO = the shared company being viewed (Dec 14 2026 sharing), null = your own company; sent with every request
let CO=null;
async function api(op,extra){const r=await fetch("/api",{method:"POST",headers:{"Content-Type":"application/json"},credentials:"same-origin",body:JSON.stringify(Object.assign({op},CO?{company:CO}:{},extra||{}))});
const d=await r.json();if(d.signin){location.href="/signin";throw new Error("signin")}return d}
const D=s=>{const d=new Date(s+"T12:00:00Z");return d.toLocaleDateString("en-GB",{weekday:"short",day:"numeric",month:"short",year:"numeric",timeZone:"UTC"})};
const T=ms=>ms?new Date(ms).toISOString().slice(11,16)+" TCT":"";
const DT=ms=>ms?new Date(ms).toLocaleDateString("en-GB",{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"}):"—";
const size=b=>b>=1048576?(b/1048576).toFixed(1)+" MB":b>=1024?Math.round(b/1024)+" KB":(b||0)+" bytes";
const SRC={signin:"first sign-in",timer:"timer",retry:"retry",pull:"Update HUB",import:"imported from Company Console"};
const mins=ms=>Math.max(1,Math.ceil(ms/60000));
// money in full ($33,000,000) and short ($33.0m); counts; dates as "Dec 7" / "Thu"
const money=v=>v==null?"—":(v<0?"-$":"$")+Math.abs(Math.round(v)).toLocaleString("en-US");
const ms=v=>{if(v==null)return "—";const a=Math.abs(v),s=v<0?"-$":"$";return a>=1e9?s+(a/1e9).toFixed(2)+"b":a>=1e6?s+(a/1e6).toFixed(1)+"m":a>=1e3?s+Math.round(a/1e3)+"k":s+Math.round(a)};
const fmt=v=>v==null?"—":Math.round(v).toLocaleString("en-US");
const addD=(k,n)=>new Date(Date.parse(k+"T12:00:00Z")+n*864e5).toISOString().slice(0,10);
const md=k=>new Date(k+"T12:00:00Z").toLocaleDateString("en-US",{month:"short",day:"numeric",timeZone:"UTC"});
const wd=k=>new Date(k+"T12:00:00Z").toLocaleDateString("en-US",{weekday:"short",timeZone:"UTC"});
const effCol=v=>v==null?"#a6a6b0":v>=100?"#4ade80":v>=60?"#f0a020":"#f87171";
const cell=(k,v,c)=>{const e=el("div","cell");e.append(el("div","k",k),el("div","v"+(c?" "+c:""),v));return e};
const tile=(k,v,c,s)=>{const e=el("div","tile");e.append(el("div","k",k),el("div","v"+(c?" "+c:""),v));if(s)e.append(el("div","s",s));return e};
// the next daily read: 18:05 TCT (it repeats every 5 minutes until Torn has processed the day; last try 19:00)
function nextRun(){const n=new Date(),t=new Date(Date.UTC(n.getUTCFullYear(),n.getUTCMonth(),n.getUTCDate(),18,5,0));if(t<=n)t.setUTCDate(t.getUTCDate()+1);
const m=Math.round((t-n)/60000);return {in:Math.floor(m/60)+"h "+(m%60)+"m",at:DT(t.getTime())+", 18:05"}}
const TABS=[["overview","Overview"],["stock","Stock"],["breakeven","Break even"],["rankings","Rankings"],["employees","Employees"],["recruit","Recruitment"],["lab","Lab"],["collection","Collection"],["account","Account"]];   /* Dec 26 2026: + Lab (measurement only) */   /* Dec 19 2026: + Rankings */
let TAB=(location.hash||"").slice(1);if(!TABS.some(t=>t[0]===TAB))TAB="overview";
window.addEventListener("hashchange",()=>{const h=location.hash.slice(1);if(TABS.some(t=>t[0]===h)&&h!==TAB){TAB=h;if(ME)draw()}});
let ME=null,DATA=null,OV=null,SELF=null,SHARES=null,showAll=false,STK=null,STKLOAD=false,RR=null,RRLOAD=false;
// which company to show: your own (a director), or one shared with you (remembered on this browser)
const ownCo=()=>SELF&&SELF.me.director&&SELF.me.company?SELF.me.company.id:null;
function pickCo(){const sh=SELF.shared||[];let want=null;try{want=Number(localStorage.getItem("tcd_view"))||null}catch(e){}
if(want&&sh.some(x=>x.company_id===want))return want;return ownCo()?null:(sh[0]?sh[0].company_id:null)}
async function load(){try{CO=null;STK=null;RR=null;BE=null;AS=null;ASMSG="";VW=null;BK={};RK=null;STR=null;SELF=await api("me");if(!SELF.ok){say(SELF.error||"Could not load.",false);return}CO=pickCo();
const [a,b]=await Promise.all([CO?api("me"):Promise.resolve(SELF),(CO||ownCo())?api("data"):Promise.resolve({ok:true,days:[],bytes:0,field:{companies:null,days:0}})]);
if(!a.ok){if(a.not_shared){try{localStorage.removeItem("tcd_view")}catch(e){}return load()}say(a.error||b.error||"Could not load.",false);return}ME=a;DATA=b.ok?b:{days:[],bytes:0,field:{companies:null,days:0}};
if(CO||ownCo()){let o=await api("overview"),n=0;while(o.ok&&o.more>0&&n<30){o=await api("overview");n++}OV=o.ok?o:null}else OV=null;
SHARES=null;if(!CO&&ownCo()){const sl=await api("share_list");SHARES=sl.ok?sl:null}
draw()}
catch(e){if(e.message!=="signin")say("Couldn't reach the Hub - try again.",false)}}
function setCo(v){try{if(v)localStorage.setItem("tcd_view",String(v));else localStorage.removeItem("tcd_view")}catch(e){}TAB="overview";history.replaceState(null,"","#overview");app.innerHTML="<p class='dim'>Loading…</p>";load()}
// --- the weeks (Monday to Sunday) and their sums --------------------------------------------------------------
const byDay=()=>{const o={};(OV?OV.days:[]).forEach(d=>{o[d.day]=d});return o};
const weekEnd=k=>{const d=new Date(k+"T12:00:00Z").getUTCDay();return addD(k,(7-d)%7)};
function wsum(B,wk,only){const ds=[];for(let i=6;i>=0;i--){const k=addD(wk,-i);if(B[k]&&(!only||only.indexOf(i)>=0))ds.push(B[k])}
const s=f=>ds.reduce((t,d)=>t+(d[f]||0),0),av=f=>{const x=ds.map(d=>d[f]).filter(v=>v!=null);return x.length?Math.round(x.reduce((a,b)=>a+b,0)/x.length):null};
return {n:ds.length,income:s("income"),profit:s("profit"),customers:s("customers"),avgEff:av("avgEff"),present:ds.map(d=>{const g=new Date(d.day+"T12:00:00Z").getUTCDay();return (7-g)%7})}}
// --- shared pieces -------------------------------------------------------------------------------------------
/* (Dec 19 2026: the old Overview tiles, trains strip, employee bars and income/profit graph were removed with the
   Overview revamp; the Overview is now drawn by ovTiles / ovBreakdown below) */
function logRows(n){const box=el("div","rows");const L=(OV.log||[]).slice(0,n);if(!L.length)box.append(el("div","row dim","Nothing yet. The first entry appears at the next read."));
L.forEach(x=>{const r=el("div","row"),m=el("div","m"),h=el("div");const wait=!x.ok&&/hadn't processed/.test(x.note||""),chk=!x.ok&&(x.kind==="effcheck"||x.kind==="education");   /* Dec 22 2026: + efficiency check / education entries (a difference is a note, not a failed read) */
const KL={staff:"live reading",rating:"star rating",effcheck:"efficiency check",education:"education",newhire:"new hire estimate"};
h.append(el("b",x.ok?"ok":wait||chk?"amber":"bad",x.ok?"OK":wait?"Waiting":chk?"Note":"Problem"),el("span","dim"," "+(KL[x.kind]||"daily read")+" · "+DT(x.at)+", "+T(x.at)));
m.append(h,el("div","s",x.note||""));r.append(m);box.append(r)});return box}
// the 30-day chart: income (faded amber) with net profit (green, red below 0) inside it; the axis carries its scale
/* --- STOCK tab (Dec 15 2026: "A. Stock tab, build it into the HUB and Script. B. Yes. C. Yes. D. Yes.") ----------
   One Hub request (op stock) gives the days, the latest position, weeks, price groups and alerts. The alert level and
   switches are remembered on this browser (tcd_stock_alert) and sent with the request. */
function stkCfg(){let c={};try{c=JSON.parse(localStorage.getItem("tcd_stock_alert")||"{}")||{}}catch(e){c={}}return {level:Number(c.level)>0?Number(c.level):90,storageAlert:c.storageAlert!==false,soldOutAlert:c.soldOutAlert!==false}}
async function loadStock(){STKLOAD=true;const c=stkCfg();let r=await api("stock",{days:120,level:c.level,storageAlert:c.storageAlert,soldOutAlert:c.soldOutAlert}),n=0;
while(r.ok&&r.more>0&&n<30){r=await api("stock",{days:120,level:c.level,storageAlert:c.storageAlert,soldOutAlert:c.soldOutAlert});n++}STK=r;STKLOAD=false;if(TAB==="stock")draw()}
/* amounts in the products' own unit ("t" for tons; plain numbers when the name has none or products differ) */
const qty=(v,u)=>{if(v==null)return "—";const un=u===undefined?(STK&&STK.unit)||"":u;return fmt(v)+(un?" "+un:"")};
const ML=()=>(STK&&STK.madeLabel)||"Made";
const pctTxt=v=>v==null?"—":(Math.round(v*10)/10)+"%";
function drawStock(){if(!STK){app.append(el("p","dim","Loading stock…"));if(!STKLOAD)loadStock();return}
if(!STK.ok){app.append(el("p","bad",STK.error||"Couldn't load the stock records."));return}
if(!STK.has){app.append(el("p","dim","No stock in the stored days. A company that sells products shows its stock here from the next daily read."));return}
(STK.alerts||[]).forEach(a=>{const w=el("div",a.kind==="storage"?"warn am":"warn");w.setAttribute("role","alert");
const t=el("div");t.append(el("b","",a.kind==="storage"?"Storage alert":"Sold out"),el("div","",a.text));w.append(t);app.append(w)});
/* Dec 19 2026 revamp (user: "Stocks Page: Previous Stock / Most Recent Made / Most Recent Sold / Current Stock / Max
   Stock / Estimated Value. Recent Sales ledger, including sales volume, sales prices, and total sales value. Remove
   Production Rate / Remove Weeks / Remove Price Testing"). Per product, from the newest stored day:
     previous stock = the day before's in stock (that record), else in stock - made + sold (Torn's made figure)
     made / sold    = the newest day's figures (made needs the day before, or Torn's own made figure)
     current / max  = in stock (+ on order) of the storage space, with the fill bar
     estimated value= in stock x the average price it actually sold at (sold worth / amount) on the newest day with sales
   then the Recent sales ledger (stkLedger). The 30-day chart, storage upgrade and alert settings stay below. */
const P=STK.products,D0=STK.days[0],D1=STK.days[1]&&addD(STK.days[1].day,1)===D0.day?STK.days[1]:null;
P.forEach(p=>{const u=p.unit,it=D0.items[p.name]||{},pv=D1&&D1.items[p.name]&&D1.items[p.name].in!=null?D1.items[p.name].in:null;
const prev=pv!=null?pv:(it.made!=null&&it.in!=null&&it.sold!=null&&it.in-it.made+it.sold>=0?it.in-it.made+it.sold:null);
const sp=(()=>{for(const d of STK.days){const x=d.items[p.name];if(x&&x.avg!=null)return {price:x.avg,day:d.day}}return null})();
if(P.length>1){const h=el("h2","",p.name);app.append(h)}
const g=el("div","grid g5");g.style.marginTop="12px";
const cur=el("div","tile");cur.append(el("div","k","Current / max stock"),el("div","v amber",qty(it.in,u)+(D0.space?" / "+qty(D0.space,u):"")));
if(D0.space){const pc=Math.min(100,Math.round((D0.used||0)/D0.space*100)),bar=el("div","bar"),i=el("i");i.style.width=pc+"%";if(pc>=90)i.style.background="#f87171";bar.append(i);cur.append(bar,el("div","s",pc+"% full · "+qty(Math.max(0,D0.space-(D0.used||0)),u)+" free"+(D0.size?" · "+D0.size:"")+(it.ord?" · "+qty(it.ord,u)+" on order":"")))}   /* Dec 19 2026: free space ("4. Yes") */
else cur.append(el("div","s","storage size unknown"));
g.append(tile("Previous stock",qty(prev,u),"",pv!=null?"close of "+md(D1.day):prev!=null?"worked out from "+md(D0.day)+"'s figures":"no record the day before"),
tile("Most recent "+(p.producer?"made":"received"),qty(it.made,u),"",it.made!=null?md(D0.day):"needs the day before's record"),
tile("Most recent sold",qty(it.sold,u),it.out?"bad":"",md(D0.day)+(it.out?" · sold out":"")+(D0.customers!=null?" · "+fmt(D0.customers)+(D0.customers===1?" customer":" customers"):"")),
cur,tile("Estimated value",sp&&it.in!=null?money(it.in*sp.price):"—","amber",sp?qty(it.in,u)+" × "+money(sp.price)+(u?"/"+u:" each")+" · avg sold "+md(sp.day):"no recent sales to price it"));app.append(g)});
const cols=el("div","cols c2");cols.style.marginTop="14px";const L=el("div"),R=el("div");
L.append(el("h2","","Recent sales"),stkLedger());
R.append(el("h2","",ML()+", sold and storage"),stockChart());if(STK.storage)R.append(el("h2","","Storage upgrade"),storageCard());R.append(el("h2","","Alerts"),alertCfg());cols.append(L,R);app.append(cols)}
/* RECENT SALES LEDGER (Dec 19 2026): per product, the last 7 recorded days' totals (volume, average sold price, total
   value), then one row per day: amount sold, the average price it sold at (the listed price beside it when different),
   the day's sales value and customers. Prices are Torn's figures: sold worth / amount sold. */
function stkLedger(){const box=el("div");STK.products.forEach(p=>{const u=p.unit,rows=STK.days.filter(d=>d.items[p.name]);if(STK.products.length>1)box.append(el("p","sn",p.name));
const wk=rows.slice(0,7),vol=wk.reduce((t,d)=>t+(d.items[p.name].sold||0),0),val=wk.reduce((t,d)=>t+(d.items[p.name].worth||0),0);
const g=el("div","grid");g.append(tile("Sold · last "+wk.length+" days",qty(vol,u),"ok",wk.length?md(wk[wk.length-1].day)+" – "+md(wk[0].day):""),tile("Average price",vol>0?money(Math.round(val/vol))+(u?"/"+u:""):"—","","sales value ÷ amount sold"),(()=>{const t=tile("Total sales value","","amber",wk.length+" recorded days"),v=t.querySelector(".v");v.append(el("span","hide-s",money(val)),el("span","show-s",ms(val)));return t})());box.append(g);
const w=el("div","tw"),t=el("table");/* Dec 19 2026 ("2. Yes"): Net change = made (received) - sold that day, so stock building up (+) or running down (-) shows */
/* Dec 27 2026 (user: "History rows need to show: Date, Made, Sold, Remaining Stock(+/- net change), Sales Price, Sales
   Value, Customers."): Made / received column; Remaining stock = the day's closing stock with the net change under it
   (made - sold, or the change from the day before's closing stock when Torn gave no made figure). On a phone the price
   moves under the sales value and the customers under the date, so the row fits. */
t.innerHTML="<tr><th class='l'>Date</th><th>"+(p.producer?"Made":"Received")+"</th><th>Sold</th><th>Remaining stock</th><th class='hide-s'>Sales price</th><th>Sales value</th><th class='hide-s'>Customers</th></tr>";
rows.slice(0,showAll?400:14).forEach((d,ri)=>{const it=d.items[p.name],tr=el("tr"),a=el("td","l");a.append(el("b","",wd(d.day)+" "+md(d.day)));if(it.out)a.append(el("span","tag","Sold out"));if(d.source==="import")a.append(el("span","tag","Imported"));
if(d.customers!=null)a.append(el("span","sub show-s",fmt(d.customers)+(d.customers===1?" customer":" customers")));
const pc=el("td","hide-s");pc.append(document.createTextNode(it.avg!=null?money(it.avg):"—"));if(it.price!=null&&it.avg!=null&&it.price!==it.avg)pc.append(el("span","sub","listed "+money(it.price)));else if(it.avg==null&&it.price!=null)pc.append(el("span","sub","listed "+money(it.price)));
/* net change: made - sold; without Torn's made figure, the change from the previous stored day's closing stock (only when that day is the day before) */
const pd=rows[ri+1],pIn=pd&&addD(pd.day,1)===d.day&&pd.items[p.name]?pd.items[p.name].in:null;
const nc=it.made!=null&&it.sold!=null?it.made-it.sold:(it.in!=null&&pIn!=null?it.in-pIn:null);
const rs=el("td","");rs.append(document.createTextNode(qty(it.in,u)));const ns=el("span","sub "+(nc==null?"dim":nc>0?"ok":nc<0?"bad":"dim"),nc==null?"—":nc===0?"±0":(nc>0?"+":"−")+qty(Math.abs(nc),u));if(nc==null)ns.title="Needs the day before's record";else if(nc)ns.style.color=nc>0?"#4ade80":"#f87171";rs.append(ns);
const sv=el("td","amber");sv.append(el("span","hide-s",money(it.worth)),el("span","show-s",ms(it.worth)));if(it.avg!=null)sv.append(el("span","sub show-s","@ "+money(it.avg)));a.style.whiteSpace="nowrap";
tr.append(a,el("td","",qty(it.made,u)),el("td","ok",qty(it.sold,u)),rs,pc,sv,el("td","hide-s",d.customers==null?"—":fmt(d.customers)));t.append(tr)});
w.append(t);box.append(w);if(rows.length>14){const b=el("button","b2",showAll?"Show the last 14 days":"Show all "+rows.length+" days");b.type="button";b.style.marginTop="8px";b.onclick=()=>{showAll=!showAll;draw()};box.append(b)}});
box.append(el("p","dim","Remaining stock = closing stock that day, with the net change under it (made − sold). Sales price = what it actually sold at on average that day (sales value ÷ amount sold); the listed price is shown under it when different."));return box}
/* (Dec 19 2026: the Stock page's price testing - suggested price + price table -, production rate, weeks and the old
   every-day table were removed with the Stock page revamp; the Hub's op stock still returns that data for the script) */
/* Dec 15 2026 (suggestion 6): what the next storage size costs and how fast it would pay for itself */
function storageCard(){const S=STK.storage,c=el("div","card");const g=el("div","grid g3");
g.append(tile("Storage",S.size||"—","",S.next?"next: "+S.next:""),tile("Next upgrade",S.cost!=null?ms(S.cost):"—","amber",S.degree?"needs a Bachelor of Commerce":S.next?"from Torn's start-up cost":""),
tile("Pays back in",S.payback!=null?fmt(S.payback)+" days":"—",S.payback!=null&&S.payback<=60?"ok":"",S.fullDays+" full of the last "+S.window+" days"));c.append(g,el("p","dim",S.note));return c}
/* STOCK CHART (Dec 19 2026 - user: "Bar graph for stock page needs to be better defined for stock levels." Chose layout A
   (one chart) and made / sold as lines ("#2")). Last 30 recorded days on one scale in the products' unit, 0 up to the
   storage max (or the highest level): closing stock as a blue filled area with a line and points (the newest level
   labelled with its % of storage), the storage max as a red dashed line, made / received (amber) and sold (green, red
   point on a sold-out day) as lines. Hover any point for that day's exact figure. */
function svgOf(W,H,s,label){const sv=document.createElementNS("http://www.w3.org/2000/svg","svg");sv.setAttribute("viewBox","0 0 "+W+" "+H);sv.setAttribute("width","100%");sv.setAttribute("role","img");sv.setAttribute("aria-label",label);sv.innerHTML=s;return sv}
function stockChart(){const ds=STK.days.slice(0,30).reverse(),names=STK.products.map(p=>p.name),wrap=el("div","card");
const sum=(d,f)=>{let t=0,any=false;names.forEach(n=>{const it=d.items[n];if(it&&it[f]!=null){t+=it[f];any=true}});return any?t:null};
const W=Math.max(300,Math.min(640,(app.clientWidth||640)-26)),H=W<500?220:240,pl=56,pr=12,top=14,h=H-14-24,bw=(W-pl-pr)/Math.max(1,ds.length);
const cap=Math.max(0,...ds.map(d=>d.space||0)),mx=Math.max(1,cap,...ds.map(d=>Math.max(sum(d,"in")||0,sum(d,"made")||0,sum(d,"sold")||0)));
const X=i=>pl+i*bw+bw/2,y=v=>top+h-(v/(mx*1.08))*h,txt=(x,yy,t,c,a)=>"<text x='"+x+"' y='"+yy+"' fill='"+(c||"#a6a6b0")+"' font-size='10'"+(a?" text-anchor='"+a+"'":"")+">"+t+"</text>";
let s="";[0,mx/2,mx].forEach(v=>{s+="<line x1='"+pl+"' x2='"+(W-pr)+"' y1='"+y(v)+"' y2='"+y(v)+"' stroke='#2a2a31'/>"+txt(pl-6,y(v)+4,qty(Math.round(v)),"#a6a6b0","end")});
/* stock level: area + line + points */
let line="";ds.forEach((d,i)=>{const v=sum(d,"in");if(v!=null)line+=(line?" L":"M")+X(i)+" "+y(v)});
if(line){const f=ds.findIndex(d=>sum(d,"in")!=null);let l=ds.length-1;while(l>0&&sum(ds[l],"in")==null)l--;
s+="<path d='"+line+" L"+X(l)+" "+y(0)+" L"+X(f)+" "+y(0)+" Z' fill='#8ab4f8' opacity='.22'/><path d='"+line+"' fill='none' stroke='#8ab4f8' stroke-width='2.2'/>"}
ds.forEach((d,i)=>{const v=sum(d,"in");if(v!=null)s+="<circle cx='"+X(i)+"' cy='"+y(v)+"' r='2.4' fill='#8ab4f8'><title>"+md(d.day)+": "+qty(v)+" in stock"+(d.space?" ("+Math.round(v/d.space*100)+"% of storage)":"")+"</title></circle>"});
/* storage max */
if(cap)s+="<line x1='"+pl+"' x2='"+(W-pr)+"' y1='"+y(cap)+"' y2='"+y(cap)+"' stroke='#f87171' stroke-dasharray='5 4' stroke-width='1.5'/>"+txt(W-pr-4,y(cap)-4,"Max "+qty(cap),"#f87171","end");
/* made / received and sold as lines with points */
const ln=(f,c)=>{let l="";ds.forEach((d,i)=>{const v=sum(d,f);if(v!=null)l+=(l?" L":"M")+X(i)+" "+y(v)});return l?"<path d='"+l+"' fill='none' stroke='"+c+"' stroke-width='2'/>":""};
s+=ln("made","#f0a020")+ln("sold","#4ade80");
ds.forEach((d,i)=>{const m=sum(d,"made"),so=sum(d,"sold");
if(m!=null)s+="<circle cx='"+X(i)+"' cy='"+y(m)+"' r='2.2' fill='#f0a020'><title>"+md(d.day)+": "+ML().toLowerCase()+" "+qty(m)+"</title></circle>";
if(so!=null)s+="<circle cx='"+X(i)+"' cy='"+y(so)+"' r='2.2' fill='"+(d.out.length?"#f87171":"#4ade80")+"'><title>"+md(d.day)+": sold "+qty(so)+(d.out.length?" (sold out)":"")+"</title></circle>"});
/* newest level label, then the dates (every 7th, and the last when it doesn't collide) */
let li=ds.length-1;while(li>0&&sum(ds[li],"in")==null)li--;const lv=ds.length?sum(ds[li],"in"):null;
if(lv!=null)s+=txt(X(li)-6,y(lv)-8,qty(lv)+(ds[li].space?" ("+Math.round(lv/ds[li].space*100)+"%)":""),"#c8dcff","end");
ds.forEach((d,i)=>{if(i%7===0||(i===ds.length-1&&i%7>=4))s+=txt(X(i),H-7,md(d.day),"#a6a6b0","middle")});
const lg=el("div","legend");lg.innerHTML="<span><i style='background:#8ab4f8'></i>In stock</span><span><i style='background:#f87171'></i>Storage max</span><span><i style='background:#f0a020'></i>"+ML()+"</span><span><i style='background:#4ade80'></i>Sold</span>";
wrap.append(svgOf(W,H,s,"Stock level, "+ML().toLowerCase()+" and sold, last "+ds.length+" recorded days"),lg);
if(!ds.some(d=>sum(d,"made")!=null))wrap.append(el("p","dim",ML()+" needs two days in a row on record: stock now, minus stock the day before, plus what sold."));return wrap}
function alertCfg(){const c=stkCfg(),card=el("div","card stack stkcfg");
const row=(lab,inp)=>{const l=el("label","");l.append(inp,el("span","",lab));return l};
const cb1=el("input");cb1.type="checkbox";cb1.checked=c.storageAlert;const lv=el("input");lv.type="number";lv.min="1";lv.max="100";lv.value=String(c.level);lv.style.width="70px";lv.setAttribute("aria-label","Storage alert level, percent");
const cb2=el("input");cb2.type="checkbox";cb2.checked=c.soldOutAlert;
const l1=row("Alert when storage reaches",cb1);l1.append(lv,el("span","","%"));card.append(l1,row("Alert when a product sells out",cb2));
const save=()=>{const v=Math.max(1,Math.min(100,Number(lv.value)||90));try{localStorage.setItem("tcd_stock_alert",JSON.stringify({level:v,storageAlert:cb1.checked,soldOutAlert:cb2.checked}))}catch(e){}STK=null;draw()};
cb1.onchange=save;cb2.onchange=save;lv.onchange=save;card.append(el("p","dim","Checked at each daily read. Saved on this browser; the script has its own setting."));return card}
function weeksTable(n){const B=byDay(),weeks=[...new Set(OV.days.map(d=>weekEnd(d.day)))].sort().reverse().slice(0,n);
const w=el("div","tw"),t=el("table");t.innerHTML="<tr><th>Week</th><th>Income</th><th>Profit</th><th class='hide-s'>Customers</th><th class='hide-s'>Avg eff</th><th title='Profit against the same weekdays of the week before'>vs prev</th></tr>";
weeks.forEach(wk=>{const s=wsum(B,wk),p=wsum(B,addD(wk,-7),s.present),c=wsum(B,wk,p.present);const tr=el("tr");
const a=el("td"),b=el("b","",md(addD(wk,-6))+" – "+md(wk));a.append(b);if(s.n<7)a.append(el("span","dim"," "+s.n+"/7"));
tr.append(a,el("td","",ms(s.income)),el("td",s.profit>=0?"ok":"bad",ms(s.profit)),el("td","hide-s",fmt(s.customers)),el("td","hide-s",s.avgEff==null?"—":String(s.avgEff)));
const vs=el("td");if(p.n){const pct=p.profit?Math.round((c.profit/p.profit-1)*100):0;vs.append(el("span",c.profit>=p.profit?"ok":"bad",(c.profit>=p.profit?"▲ ":"▼ ")+Math.abs(pct)+"%"))}else vs.append(el("span","dim","—"));
tr.append(vs);t.append(tr)});w.append(t);return w}
// --- the tabs ------------------------------------------------------------------------------------------------
function draw(){const m=ME.me,V=ME.viewing,c=V?{id:V.company_id,name:V.company_name}:m.company;app.textContent="";
const w=$("who");w.hidden=false;w.textContent="";const dot=el("i",m.key.state==="ok"||m.key.state==="viewer"?"":"off");w.append(dot,document.createTextNode(m.name+(m.director&&m.company?" · "+m.company.name:m.key.state==="viewer"?" · viewer":"")));
const d0=OV&&OV.days[0];$("sub").textContent=c?c.name+(d0&&d0.rating!=null?" · "+d0.rating+"★":"")+(d0&&d0.staff!=null?" · "+d0.staff+(d0.cap?"/"+d0.cap:"")+" staff":""):"Your company's records, read from Torn every day from 18:05 TCT.";
// SHARED COMPANIES (Dec 14 2026): a switcher when there is more than one company to look at, and a read-only line
const sh=SELF.shared||[];if(sh.length+(ownCo()?1:0)>1){const box=el("div","strip"),lab=el("label","","Company");lab.htmlFor="cosel";lab.style.margin="0";const se=el("select");se.id="cosel";se.style.flex="1";se.style.minWidth="0";
if(ownCo()){const o=el("option","",SELF.me.company.name+" (yours)");o.value="";se.append(o)}
sh.forEach(x=>{const o=el("option","",x.company_name+" (shared by "+x.owner_name+")");o.value=String(x.company_id);se.append(o)});se.value=CO?String(CO):"";se.onchange=()=>setCo(Number(se.value)||null);box.append(lab,se);app.append(box)}
if(V){const b=el("div","strip");b.append(el("span","tag","Shared with you"),el("span","dim","by "+V.owner_name+" · read-only · it lasts until "+V.owner_name+" stops sharing it"));app.append(b)}
// collection warning (every tab): Update HUB is on the Collection tab and in the warning itself. Dec 15 2026: a viewer
// gets it too (it runs with the director's stored key) unless the problem is that key.
if(ME.warning){const wn=el("div","warn");wn.setAttribute("role","alert");const t=el("div");t.style.flex="1";t.append(el("b","","Collection problem"),el("div","",ME.warning.text));wn.append(t);
if(V?ME.warning.kind==="missing":(m.director&&c&&m.key.state==="ok")){const ub=el("button","b2","Update HUB");ub.type="button";ub.onclick=()=>pull(ub);wn.append(ub)}app.append(wn)}
const nav=el("nav","tabs");TABS.forEach(([k,l])=>{const a=el("a",k===TAB?"on":"",l);a.href="#"+k;a.onclick=e=>{e.preventDefault();TAB=k;history.replaceState(null,"","#"+k);draw()};nav.append(a)});app.append(nav);
const noData=!c||!OV;
if(noData&&TAB!=="account"){if(TAB==="overview")app.append(scriptStrip());app.append(el("p","dim",!c?(m.key.state==="viewer"?"No company is shared with you. A director can share theirs with you from the Hub (Account › Sharing).":"No company is on record for you."):"Couldn't load the company's records."));return}
if(!noData&&!OV.days.length&&TAB!=="account"&&TAB!=="collection"){app.append(el("p","dim","No days stored yet. The first record is read right after sign-in, then every day from 18:05 TCT."));return}
({overview:drawOverview,stock:drawStock,breakeven:drawBreakeven,rankings:drawRankings,employees:drawEmployees,recruit:drawRecruit,lab:drawLab,collection:drawCollection,account:drawAccount})[TAB]()}
/* RE-RANK FORECAST (Dec 15 2026, suggestion 1): every company of your type projected to Sunday's re-rank (op rerank) */
/* SUNDAY RE-RANK + STAR ESTIMATE (Dec 25 2026): projected weekly income and place at Sunday's re-rank (op rerank), and
   the estimated star level (estimate - starEstimate on the Hub: your place among the companies at your star, the share
   of each star that drops / goes up on a Sunday, the next star's hold line). */
function rerankCard(){const c=el("div","card");if(!RR){c.append(el("p","dim","Loading…"));if(!RRLOAD){RRLOAD=true;api("rerank").then(r=>{RR=r;RRLOAD=false;if(TAB==="overview"||TAB==="rankings")draw()})}return c}
if(!RR.ok||!RR.ready||!RR.me){c.append(el("p","dim",RR.error||RR.note||"Your company isn't in the Hub's company list yet."));return c}
const M=RR.me,B=RR.band,E=RR.estimate;const g=el("div","grid two");g.style.margin="0 0 8px";
g.append(tile("Projected weekly",ms(M.projected),""),tile("Projected place",M.place+" of "+fmt(RR.total),"amber",B?B.place+" of "+B.size+" at "+B.rating+"★":""));c.append(g);
if(E&&E.ready){const eb=el("div","estbox");eb.style.cssText="border-top:1px solid #2a2a31;margin-top:4px;padding-top:10px";
const head=el("div");head.style.cssText="display:flex;align-items:baseline;gap:10px;flex-wrap:wrap";
/* Dec 28 2026 reworded - user: "the description under Estimated Stars needs reworded to be easier to understand."
   Three labelled rows (dropping a star / going up / track record) and a plain "how it's worked out" note. Same numbers. */
const R0=E.rating,R1=R0+1,per=v=>RR.leftDays>0?" (about "+ms(Math.round(v/RR.leftDays))+" a day)":"";
head.append(el("span","dim","Estimated stars"),el("b",E.call==="up"?"ok":E.call==="down"?"bad":"amber",E.est+"★"),el("span",E.call==="up"?"ok":E.call==="down"?"bad":"dim",E.call==="up"?"likely up to "+E.est+"★":E.call==="down"?"likely down to "+E.est+"★":"likely stays at "+E.est+"★"));
head.querySelector("b").style.fontSize="22px";eb.append(head);
const gl=el("div","estg"),row=(k,parts)=>{const b2=el("div","");parts.forEach(x=>b2.append(typeof x==="string"?document.createTextNode(x):x));gl.append(el("div","ek",k),b2)};
if(E.call==="down")row("Dropping a star",[el("span","bad","At risk")," — you're in the bottom "+E.dropShare+"% of "+R0+"★ companies, which usually drop a star."+(E.belowHold!=null?" "+ms(E.belowHold)+" more by Sunday"+per(E.belowHold)+" gets you out.":"")]);
else row("Dropping a star",[el("span","ok","Safe")," — "+(E.aboveDrop!=null?ms(E.aboveDrop)+" ahead of the bottom "+E.dropShare+"% of "+R0+"★ companies, the ones that usually drop on Sunday.":"few "+R0+"★ companies drop a star.")]);
const need="To go up you need to finish in the top "+E.upShare+"% of "+R0+"★ companies and beat the weakest "+R1+"★ company that keeps its star.";
if(R0<10){if(E.call==="up")row("Going up to "+R1+"★",[el("span","ok","On track")," — you're in the top "+E.upShare+"% of "+R0+"★ companies and ahead of the weakest "+R1+"★ company that keeps its star."]);
else if(E.toUp!=null&&E.toUp>0)row("Going up to "+R1+"★",[ms(E.toUp)+" more by Sunday"+(E.perDay!=null?", about "+ms(E.perDay)+" a day":"")+". "+need]);else row("Going up to "+R1+"★",[need])}
const rec=E.record||[];if(rec.length)row("Track record",["Right "+rec.filter(x=>x.right).length+" of the last "+rec.length+" Sunday"+(rec.length===1?"":"s")+"."]);
eb.append(gl,el("p","s","How it's worked out: from "+E.sundays+" Sunday"+(E.sundays===1?"":"s")+" of every company type — each Sunday about the bottom "+E.dropShare+"% of "+R0+"★ companies drop a star"+(R0<10?" and the top "+E.upShare+"% go up one":"")+". A company moves at most one star a week, and going up is harder to predict than dropping."));c.append(eb)}
if(RR.gap)c.append(el("p","",RR.gap.perDay!=null?"To pass "+RR.gap.name+" ("+(M.place-1)+"): "+ms(RR.gap.amount)+" more by Sunday, about "+ms(RR.gap.perDay)+" a day.":"To pass "+RR.gap.name+": "+ms(RR.gap.amount)+" more."));
c.append(el("p","s",RR.knownDays+" of 7 days reported; the other "+RR.leftDays+" at each company's own pace."));return c}
/* THE SCRIPT (Dec 16 2026: "Add a download link to the HUB for the script. This should inform new users about the script
   that works in connection with the hub." -> "hidden behind the login page, only for users who have logged in" -> "on the
   main page of the HUB after you login, not hidden on the account tab."): a strip at the top of the main page (Overview,
   or the "nothing shared" screen a player without a company lands on). Greasy Fork listing 609468. */
function scriptStrip(){const s=el("div","strip getscript");const t=el("div");t.style.flex="1";t.style.minWidth="0";
t.append(el("b","amber","Torn Company Director script"),el("div","dim","Shows these records inside Torn: roster, training, wages, hiring, finance, stock and history. It reads from this Hub, and its refresh reads Torn with your own key on that device (sent nowhere else) and keeps the Hub up to date. Desktop browsers with Tampermonkey or Violentmonkey, and Torn PDA. Sign in to it with the same key."));
const a=el("a","dl","Install from Greasy Fork");a.href="https://greasyfork.org/en/scripts/609468";a.target="_blank";a.rel="noopener";s.append(t,a);return s}
/* ===== DAILY INCOME / EXPENSES BREAKDOWN (Dec 18 2026) - user: "Give a breakdown of the income/expenses each day for
   the total profit." Choices: Days tab + Overview; lines: income, wages (each employee), ads, profit, + stock bought,
   + income split by product. Data: op breakdown (the stored records; no Torn calls), cached per day in BK.
   Profit = income - wages - ad budget (as everywhere on the Hub); stock bought is its own expense line, with
   "Profit after stock bought" when there is any.
   Dec 19 2026: the Days tab (its day table with tap-open breakdowns, the week breakdown, stored size, last import) was
   removed - user: "Remove Days tab. This can be incorporated into the Overview tab." / "Breakdown is already provided
   on Overview. Weeks Table can be provided on the Overview tab at the bottom. Popularity and Total Effectiveness can be
   provided on the overview tab under the daily report. stored-size can be removed and last import." The breakdown is
   now the Overview's grouped tiles (ovBreakdown) for the day picked there. */
let BK={};
async function loadBK(days){const need=days.filter(d=>!BK[d]);if(!need.length)return;need.forEach(d=>{BK[d]={loading:true}});
try{const r=await api("breakdown",{days:need});if(r.ok)(r.days||[]).forEach(x=>{BK[x.day]=x});need.forEach(d=>{if(BK[d]&&BK[d].loading)BK[d]={missing:true}})}
catch(e){need.forEach(d=>{BK[d]={missing:true}})}draw()}
/* LAST SUNDAY'S STARS (op stars): lowest and highest weekly income at each star level on the last Sunday report. Dec 25
   2026: your level and the two above it, "Show all star levels" for the rest; how you finished; no week-before column. */
let STR=null,STRLOAD=false,STRALL=false;
function starTable(){const box=el("div");if(!STR){box.append(el("p","dim","Loading…"));if(!STRLOAD){STRLOAD=true;api("stars",{weeks:2}).then(r=>{STR=r;STRLOAD=false;if(TAB==="rankings")draw()})}return box}
const W=(STR.weeks||[]).filter(Boolean);if(!W.length){box.append(el("p","dim","No Sunday report stored yet."));return box}
const a=W[0],mine=a.mine&&a.mine.rating;box.append(el("p","s","Sun "+md(a.day)+" report"));
const rs=STRALL||mine==null?a.ratings:a.ratings.filter(r=>r.rating>=mine&&r.rating<=mine+2);
const w=el("div","tw"),t=el("table");/* Dec 28 2026: Average weekly = the average of every company at that star that week (user's choice) */
t.innerHTML="<tr><th class='l'>Stars</th><th>Lowest weekly</th><th>Average weekly</th><th>Highest weekly</th></tr>";
rs.forEach(r=>{const tr=el("tr"),me=r.rating===mine;if(me)tr.style.background="#2a2110";tr.append(el("td","l"+(me?" amber":""),r.rating+"★"+(me?" (you)":"")),el("td",me?"amber":"",ms(r.low)),el("td","",r.avg==null?"—":ms(r.avg)),el("td","",ms(r.high)));t.append(tr)});w.append(t);box.append(w);
const S0=RK&&(RK.sundays||[])[0];if(S0&&S0.day===a.day&&S0.place!=null)box.append(el("p","s","You finished "+S0.place+(S0.place%10===1&&S0.place%100!==11?"st":S0.place%10===2&&S0.place%100!==12?"nd":S0.place%10===3&&S0.place%100!==13?"rd":"th")+" at "+S0.rating+"★ · "+fmt(S0.up)+" companies went up a star, "+fmt(S0.down)+" went down. Ranges overlap, so a weekly figure alone doesn't decide a star."));
if(mine!=null&&a.ratings.length>rs.length||STRALL){const b=el("button","b5",STRALL?"Show fewer":"Show all star levels");b.type="button";b.style.marginTop="4px";b.onclick=()=>{STRALL=!STRALL;draw()};box.append(b)}return box}
/* ===== RANKINGS TAB (Dec 19 2026) - op rankings / rank_set. The user's decisions: its own tab; everyone of your type;
   all six sections; one month; only the same report day is ever compared; 18:00 band reads with a toggle "Within your
   range (calls)" / "All (calls)", on/off on the Hub with the Hub key (the script can't switch it on); the midnight
   snapshot covers anything not read. Starts off. Today's band read is shown on its own, never mixed with the report day. */
/* LAB (Dec 26 2026; user: "I want to measure some things for the Production Rates and Sales Rates ... None of this
   should be used in any decisions yet" and "The HUB should detect role changes from the daily rosters automatically").
   Measurement only - op lab. The models compete on how well they predict a stored day they weren't fitted to; the
   typical miss is their accuracy. Mixed days (the roster changed, or the day before isn't stored) never count. */
let LAB=null,LABLOAD=false;
/* RECRUITMENT (Dec 27 2026). User: "For recruitment, there is an API call for the snapshot of all active users. Lets
   use this for building lists of possible applicants." / "Filters: Unemployed/Employed, Level Range, Account Age Range.
   Track contacted recruits. Hub only for now." Players from Torn's newest daily player snapshot (op recruits, 50 per
   page; the filters are remembered on this browser in tcd_recruit_f), each with links to their profile and to write
   them a Torn message (Torn has no company invites and the API can't send mail), and Mark contacted (op recruit_mark,
   kept per company on the Hub). Director only; Torn keeps work stats private, so the list can't show them. */
let RC=null,RCLOAD=false,RCF={emp:"unemployed",lvMin:"",lvMax:"",ageMin:"",ageMax:"",contacted:"hide",hidden:"hide",donator:false,faction:false,married:false,left:false,sort:"level",dir:"desc",offset:0};
try{const f=JSON.parse(localStorage.getItem("tcd_recruit_f")||"null");if(f)RCF=Object.assign(RCF,f,{offset:0})}catch(e){}
function rcSave(){try{localStorage.setItem("tcd_recruit_f",JSON.stringify(Object.assign({},RCF,{offset:0})))}catch(e){}}
async function loadRecruits(){RCLOAD=true;try{RC=await api("recruits",RCF)}catch(e){RC={ok:false,error:"Couldn't load the player list."}}RCLOAD=false;if(TAB==="recruit")draw()}
function rcSet(k,v){RCF[k]=v;if(k!=="offset")RCF.offset=0;rcSave();RC=null;loadRecruits();draw()}
function drawRecruit(){const m=ME.me;if(ME.viewing||!m.director){app.append(el("p","dim","Recruitment is for the company's director only."));return}
/* filters: employment, level range, account age range (days), contacted */
const fb=el("div","card"),r1=el("div","rcf");
const seg=(k,opts)=>{const s=el("div","seg");opts.forEach(o=>{const b=el("button",RCF[k]===o[0]?"on":"",o[1]);b.type="button";b.onclick=()=>rcSet(k,o[0]);s.append(b)});return s};
const nin=(k,ph,lab)=>{const i=el("input");i.type="number";i.inputMode="numeric";i.min="0";i.placeholder=ph;i.value=RCF[k];i.setAttribute("aria-label",lab);i.onchange=()=>rcSet(k,i.value.trim());return i};
const grp=(t,...xs)=>{const g=el("div","rcg");g.append(el("div","k",t));const row=el("div","rcr");xs.forEach((x,ix)=>{if(ix)row.append(el("span","dim","to"));row.append(x)});g.append(row);return g};
r1.append(grp("Employment",seg("emp",[["unemployed","Unemployed"],["city","City job"],["employed","Employed"],["all","All"]])),grp("Level",nin("lvMin","1","Lowest level"),nin("lvMax","100","Highest level")),
grp("Account age (days)",nin("ageMin","0","Youngest account in days"),nin("ageMax","any","Oldest account in days")),grp("Contacted",seg("contacted",[["hide","Hide"],["all","Show"],["only","Only"]])),
/* Dec 28 2026 hide list: your hidden players stay out of every list until you unhide them (Hidden › Only to see them) */
grp("Hidden",seg("hidden",[["hide","Hide"],["only","Only"]])));
/* Dec 27 2026 checkboxes (user: "Checkboxes - Donator, Faction, Married." + "Recently Left a Company") - ticked = only those players */
const cbx=(k,l)=>{const lb=el("label","rcc"),i=el("input");i.type="checkbox";i.checked=!!RCF[k];i.onchange=()=>rcSet(k,i.checked);lb.append(i,document.createTextNode(" "+l));return lb};
const r2=el("div","rcf");r2.style.marginTop="12px";const g2=el("div","rcg");g2.append(el("div","k","Only players who"));const cr=el("div","rcr rcw");
cr.append(cbx("donator","are donators"),cbx("faction","are in a faction"),cbx("married","are married"),cbx("left","left a company in the last 7 days"));g2.append(cr);r2.append(g2);
fb.append(r1,r2);app.append(fb);
if(!RC){app.append(el("p","dim","Loading players…"));if(!RCLOAD)loadRecruits();return}
if(!RC.ok){app.append(el("p","bad",RC.error||"Couldn't load the player list."));return}
/* Dec 27 2026: "Pull player list now" (op recruit_pull - one Torn call, at most once per 10 minutes) */
const pullBtn=()=>{const pb=el("button","b2","Pull player list now");pb.type="button";pb.onclick=async()=>{pb.disabled=true;pb.textContent="Pulling… (about a minute)";
const r=await api("recruit_pull");say(r.ok?(r.result==="saved"?"Player list saved: "+fmt(r.pool)+" players.":"Torn's list hasn't changed since the last pull ("+fmt(r.pool)+" players)."):(r.error||"Couldn't pull the player list."),!!r.ok);RC=null;loadRecruits();draw()};return pb};
if(!RC.pool){app.append(el("p","dim","No player list yet. The Hub reads Torn's daily list of active players once a day; it shows here after the first read."),pullBtn());return}
const st=el("div","strip");st.append(el("span","tag am",fmt(RC.total)+(RC.total===1?" player":" players")),el("span","dim","of "+fmt(RC.pool)+" active players in Torn's list of "+(RC.day?md(RC.day):"—")+" · "+fmt(RC.contacted)+" contacted"+(RC.hidden?" · "+fmt(RC.hidden)+" hidden by you":"")+" · players in federal jail and your own staff are left out"+(RC.act_of?" · active days counted over the last "+RC.act_of+(RC.act_of===1?" day":" days")+(RC.act_of<RC.act_max?" (builds to "+RC.act_max+")":""):" · active days start counting with the next daily list")));const sb=pullBtn();sb.className="b5 sm";sb.style.marginLeft="auto";st.append(sb);app.append(st);
/* table: click Level / Account age / Awards to sort */
const w=el("div","tw rct");w.style.marginTop="10px";const t=el("table"),hr=el("tr"),narrow=window.matchMedia("(max-width:600px)").matches;
const sortTh=(k,l,cls)=>{const th=el("th",cls,l+(RCF.sort===k?(RCF.dir==="desc"?" ▼":" ▲"):""));th.style.cursor="pointer";if(RCF.sort===k)th.style.color="#f0c060";th.onclick=()=>{if(RCF.sort===k)RCF.dir=RCF.dir==="desc"?"asc":"desc";else{RCF.sort=k;RCF.dir="desc"}rcSet("offset",0)};return th};
hr.append(el("th","l","Player"),sortTh("level","Level",""),sortTh("age","Account age",""),el("th","l hide-s","Employment"),el("th","l hide-s","Faction"),sortTh("awards","Awards","hide-s"),el("th","","Contact"));t.append(hr);
if(!RC.rows.length){const tr=el("tr"),td=el("td","dim","No players match these filters.");td.colSpan=7;tr.append(td);t.append(tr)}
RC.rows.forEach(p=>{const tr=el("tr"),c0=el("td","l"),a=el("a","rl",p.name||("#"+p.id));a.href="https://www.torn.com/profiles.php?XID="+p.id;a.target="_blank";a.rel="noopener";c0.append(a,el("span","dim"," ["+p.id+"]"));
const emp=p.company?(p.company_name||"Company "+p.company)+(p.company_type_name?" · "+p.company_type_name:"")+(p.company_rating!=null?" · "+p.company_rating+"★":""):p.city_job?"City job · "+p.job:"Unemployed";
/* Dec 28 2026: active days (time played went up that day) - "Active 3/14 days" */
if(RC.act_of&&p.active!=null){const av=el("span","sub","Active "+p.active+"/"+RC.act_of+" days");if(p.active===0)av.style.color="#8a8a94";c0.append(av)}
/* Dec 28 2026 Check now result: last action + status, read from Torn when clicked */
if(p.chk){const k=p.chk,la=k.last_action||{},s2=k.status||{},cs=el("span","sub"),dot=el("span","",la.status==="Online"?"● ":la.status==="Idle"?"● ":"○ ");dot.style.color=la.status==="Online"?"#4ade80":la.status==="Idle"?"#f0c060":"#8a8a94";
/* Dec 28 2026: kept checks come back after a refresh - the last action is worked out from its time, and "checked X ago" says how old the reading is */
const rel=sec=>sec<90?"just now":sec<5400?Math.round(sec/60)+" minutes ago":sec<129600?Math.round(sec/3600)+" hours ago":Math.round(sec/86400)+" days ago";
const fresh=Date.now()-(k.at||0)<120000,laTxt=fresh&&la.status==="Online"?"Online now":fresh?"Last action "+(la.relative||"unknown"):(la.status==="Online"?"Online":"Last action "+(la.timestamp?rel(Math.max(0,(k.at/1000)-la.timestamp)):la.relative||"unknown"));
cs.append(dot,document.createTextNode(laTxt+(s2.state&&s2.state!=="Okay"?" · "+(s2.description||s2.state):"")+(fresh?"":" · checked "+rel((Date.now()-k.at)/1000))));c0.append(cs);
/* Dec 28 2026: Company history, Activity and Drugs from the player's public personal stats (same check) */
const S=k.stats;if(S){const box=el("div","rck"),nv=v=>v==null?"—":fmt(v),dy=v=>v==null?"—":fmt(v)+(v===1?" day":" days");
const row=(lab,items)=>{box.append(el("div","rk",lab));const vv=el("div","rv");items.forEach(([l,v])=>{const it=el("span","ri");it.append(el("span","rl3",l+" "),el("b","",v));vv.append(it)});box.append(vv)};
row("Company history",[["Trains received",nv(S.trains)],["Job points used",nv(S.job_points)]]);
row("Activity streak",[["Current",dy(S.streak)],["Best",dy(S.best_streak)]]);
row("Drugs",[["Xanax taken",nv(S.xanax)],["Drugs taken",nv(S.drugs)],["Rehabs",nv(S.rehabs)]]);
p._box=box}}
/* Dec 28 2026 Check now (op recruit_check - 1 Torn call per click on your stored key), under the player's name */
const chk=el("button","b5 sm",p.chk?"Recheck":"Check now");chk.type="button";chk.title="Read this player's last action and status from Torn (1 API call)";chk.style.cssText="min-height:26px;width:auto;padding:0 8px;white-space:nowrap;font-size:13px";
chk.onclick=async()=>{chk.disabled=true;chk.textContent="Checking…";const r=await api("recruit_check",{id:p.id});if(r.ok)p.chk=r;else say(r.error||"Couldn't check this player.",false);draw()};
c0.append(el("span","sub show-s",emp+(p.faction?" · in a faction":"")));
const ce=el("td","l hide-s");
/* recently left (Dec 27 2026): "Left <company> · <date>" under the employment */
const lt=p.left_recent?"Left "+(p.left_company_name||"company "+p.left_company)+" · "+md(p.left_day):"";
if(lt)c0.append(el("span","sub show-s",lt));
/* Dec 28 2026 Hide / Unhide (op recruit_hide) beside Check now: your own hide list; hiding takes the row off this list straight away */
const hd=RCF.hidden==="only",hb=el("button","b5 sm",hd?"Unhide":"Hide");hb.type="button";hb.title=hd?"Show this player in your lists again":"Hide this player from your Recruitment lists (only for you; Hidden › Only to undo)";hb.style.cssText=chk.style.cssText;
hb.onclick=async()=>{hb.disabled=true;const r=await api("recruit_hide",{id:p.id,name:p.name,on:!hd});if(r.ok){RC.rows=RC.rows.filter(x=>x!==p);RC.total=Math.max(0,RC.total-1);RC.hidden=Math.max(0,RC.hidden+(hd?-1:1));say(hd?(p.name||p.id)+" is back in your lists.":(p.name||p.id)+" hidden. Hidden › Only shows your hidden players.",true)}else say(r.error||"Couldn't change that.",false);draw()};
const ab=el("div","");ab.style.cssText="display:flex;gap:6px;margin-top:4px;flex-wrap:wrap";ab.append(chk,hb);c0.append(ab);
if(p.company){const ca=el("a","rl2",p.company_name||"Company "+p.company);ca.href="https://www.torn.com/joblist.php#/p=corpinfo&ID="+p.company;ca.target="_blank";ca.rel="noopener";ce.append(ca);
const sub=[p.company_type_name,p.company_rating!=null?p.company_rating+"★":null].filter(Boolean).join(" · ");if(sub)ce.append(el("span","sub",sub))}else if(p.city_job){ce.append(el("span","","City job"),el("span","sub",p.job))}else ce.append(el("span","ok","Unemployed"));if(lt){const ls=el("span","sub",lt);ls.style.color="#f0c060";ce.append(ls)}
/* Dec 28 2026: the faction's name from Torn's daily faction snapshot (id in the tooltip); a faction newer than that file shows its id */
const fe=el("td","l hide-s");if(p.faction){const fa=el("a","rl2",p.faction_name||"Faction "+p.faction);fa.title="Faction ID "+p.faction;fa.href="https://www.torn.com/factions.php?step=profile&ID="+p.faction;fa.target="_blank";fa.rel="noopener";fe.append(fa)}else fe.append(el("span","dim","—"));
const ag=el("td","",p.age==null?"—":fmt(p.age)+"d");if(p.signed_up&&!narrow)ag.append(el("span","sub","since "+new Date(p.signed_up*1000).toISOString().slice(0,10)));
const ct=el("td",""),cb=el("div","rcb");ct.append(cb);const msg=el("a","b5 sm","Message");msg.href="https://www.torn.com/messages.php#/p=compose&XID="+p.id;msg.target="_blank";msg.rel="noopener";

if(p.contacted_at){const tg=el("span","tag ok","Contacted "+md(new Date(p.contacted_at).toISOString().slice(0,10)));const x=el("button","b5 sm","✕");x.type="button";x.title="Undo";x.setAttribute("aria-label","Unmark "+(p.name||p.id));x.style.cssText="min-height:26px;width:auto;padding:0 8px;margin-left:4px";
x.onclick=async()=>{x.disabled=true;const r=await api("recruit_mark",{id:p.id,on:false});if(r.ok){p.contacted_at=null;RC.contacted=Math.max(0,RC.contacted-1)}draw()};const tw=el("span");tw.style.whiteSpace="nowrap";tw.append(tg,x);cb.append(msg,tw)}
else{const mk=el("button","b5 sm","Mark contacted");mk.type="button";mk.onclick=async()=>{mk.disabled=true;const r=await api("recruit_mark",{id:p.id,name:p.name,on:true});if(r.ok){p.contacted_at=Date.now();RC.contacted++}draw()};cb.append(msg,mk)}
tr.append(c0,el("td","",String(p.level==null?"—":p.level)),ag,ce,fe,el("td","hide-s",p.awards==null?"—":fmt(p.awards)),ct);t.append(tr);
/* the checked stats get their own full-width row under the player, so the table keeps its columns on a phone */
if(p._box){const dr=el("tr","rckr"),dt=el("td","l");dt.colSpan=7;dt.append(p._box);dr.append(dt);t.append(dr);tr.classList.add("rckp")}});
w.append(t);app.append(w);
/* pages of 50 */
if(RC.total>50){const pg=el("div","strip");const pv=el("button","b2","‹ Previous");pv.type="button";pv.disabled=RC.offset<=0;pv.onclick=()=>rcSet("offset",Math.max(0,RC.offset-50));
const nx=el("button","b2","Next ›");nx.type="button";nx.disabled=RC.offset+50>=RC.total;nx.onclick=()=>rcSet("offset",RC.offset+50);
pg.append(pv,el("span","dim",fmt(RC.offset+1)+"–"+fmt(Math.min(RC.total,RC.offset+50))+" of "+fmt(RC.total)),nx);app.append(pg)}
app.append(el("p","dim","From Torn's daily list of active players (read by the Hub once a day). Torn keeps work stats private, so they can't be shown here; Message opens a new Torn message to the player. Contacted marks are kept on the Hub for your company."))}
async function loadLab(){LABLOAD=true;try{LAB=await api("lab")}catch(e){LAB={ok:false,error:"Couldn't load the Lab."}}LABLOAD=false;if(TAB==="lab")draw()}
const labPct=v=>v==null?"—":(Math.round(v*1000)/10)+"%";
const labN=v=>v==null?"—":Math.round(v).toLocaleString("en-US");
function labNum(v){if(v==null||!isFinite(v))return "—";const a=Math.abs(v);return a>=100?Math.round(v).toLocaleString("en-US"):a>=1?v.toFixed(2):v.toFixed(4)}
function labModels(title,list,unit,emptyTxt){const out=el("div"),box=el("div","card");out.append(el("h2","",title),box);
if(!list||!list.length){box.append(el("p","dim",emptyTxt));return out}
const ranked=list.slice().sort((a,b)=>(a.miss==null)-(b.miss==null)||(a.miss||0)-(b.miss||0));
const w=el("div","tw"),t=el("table");t.innerHTML="<tr><th class='l'>Model</th><th>Typical miss</th><th>Days</th><th class='l'>Measured</th></tr>";
ranked.forEach((m,i)=>{const tr=el("tr"),a=el("td","l");a.append(el("b","",m.name));if(i===0&&m.miss!=null)a.append(el("span","tag","best so far"));a.append(el("span","sub",m.formula));
const ms=el("td","");if(m.miss!=null){ms.append(document.createTextNode(labPct(m.miss)));ms.append(el("span","sub",labN(m.missUnits)+" "+unit))}else ms.textContent="—";
const dn=el("td","",String(m.n||0));const me=el("td","l");
if(m.need)me.append(el("span","dim","needs "+m.need+" more clean day"+(m.need===1?"":"s")));
else if(m.params)m.terms.forEach((tm,j)=>{me.append(el("div","",tm+": "+labNum(m.params[j])))});
if(m.warn)me.append(el("span","sub bad",m.warn));
tr.append(a,ms,dn,me);t.append(tr)});w.append(t);box.append(w);
const best=ranked[0];if(best&&best.preds&&best.miss!=null){const d=el("details"),sm=el("summary","","Each day: "+best.name+", predicted from the other days");d.append(sm);
const w2=el("div","tw"),t2=el("table");t2.innerHTML="<tr><th class='l'>Day</th><th>Actual</th><th>Predicted</th><th>Miss</th></tr>";
best.preds.slice().reverse().forEach(p=>{const tr=el("tr");tr.append(el("td","l",wd(p.day)+" "+md(p.day)),el("td","",labN(p.actual)),el("td","",labN(p.pred)),el("td",p.miss!=null&&Math.abs(p.miss)>0.15?"bad":"",p.miss==null?"—":(p.miss>0?"+":"")+labPct(p.miss)));t2.append(tr)});
w2.append(t2);d.append(w2);box.append(d)}
out.box=box;return out}
function drawLab(){const m=ME.me;if(ME.viewing||!m.director){app.append(el("p","dim","The Lab is for the company's director only."));return}
if(!LAB){app.append(el("p","dim","Loading the Lab…"));if(!LABLOAD)loadLab();return}
if(!LAB.ok){app.append(el("p","bad",LAB.error||"Couldn't load the Lab."));return}
const L=LAB,cn=L.counts,unit=(L.days[0]&&L.days[0].product&&/[(]ton/i.test(L.days[0].product))?"t":"";
const top=el("div","strip");top.append(el("span","tag","Measurement only"),el("span","dim","Nothing on the Hub or in the script uses these numbers. Each model is judged by predicting days it wasn't fitted to."));app.append(top);
const g=el("div","grid g4");g.append(tile("Days stored",String(cn.days)),tile("Clean production days",String(cn.prodDays),"","roster unchanged, storage not full"),tile("Clean sales days",String(cn.salesDays),"",cn.outDays+" sold-out day"+(cn.outDays===1?"":"s")+" left out"),tile("Mixed days",String(cn.mixedDays),"","roster changed or day before missing"));app.append(g);
app.append(labModels("Production",L.production,unit||"made","No days with stock made yet."));
const sb=labModels("Sales",L.sales,unit||"sold","No clean sales days yet - days that sold out are left out, because they show the stock rather than the demand.");
if(L.censored&&L.censored.days)(sb.box||sb).append(el("p","dim","Sold-out days check: the best model says demand was at least what sold on "+L.censored.consistent+" of "+L.censored.days+" sold-out days."));
app.append(sb);
app.append(labModels("Customers",L.customers,"customers","No days with customers yet."));
/* role changes found from the daily rosters */
app.append(el("h2","","Roster changes"));const rc=el("div","card");
if(!L.changes.length)rc.append(el("p","dim","No role changes between stored days yet."));
else{const w=el("div","tw"),t=el("table");t.innerHTML="<tr><th class='l'>Report day</th><th class='l'>Employee</th><th class='l'>Change</th></tr>";
L.changes.slice(0,60).forEach(c=>{const tr=el("tr");tr.append(el("td","l",wd(c.day)+" "+md(c.day)),el("td","l",c.name),el("td","l",c.kind==="moved"?c.from+" → "+c.to:c.kind==="joined"?"joined as "+c.to:"left ("+c.from+")"));t.append(tr)});w.append(t);rc.append(w)}
app.append(rc);
/* every day: status, stock, sales drivers and each role's effectiveness */
app.append(el("h2","","Days"));const dc=el("div","card");const w=el("div","tw"),t=el("table");
let h="<tr><th class='l'>Day</th><th>Made</th><th>Sold</th><th>Left</th><th>Customers</th><th>Price % RRP</th><th>Popularity</th><th>Ads</th><th>Total eff</th>";
L.roles.forEach(r=>{h+="<th>"+r.replace(/&/g,"&amp;").replace(/</g,"&lt;")+"</th>"});t.innerHTML=h+"</tr>";
L.days.forEach(d=>{const tr=el("tr"),a=el("td","l");a.append(el("b","",wd(d.day)+" "+md(d.day)));
if(d.mixed)a.append(el("span","tag",d.why||"mixed"));if(d.out)a.append(el("span","tag","sold out"));if(d.full)a.append(el("span","tag","storage full"));
tr.append(a,el("td","",labN(d.made)),el("td","",labN(d.sold)),el("td","",labN(d.left)),el("td","",labN(d.customers)),el("td","",d.rrp?Math.round(d.price/d.rrp*100)+"%":"—"),el("td","",labN(d.pop)),el("td","",d.ad!=null?money(d.ad):"—"),el("td","",labN(d.totEff)));
L.roles.forEach(r=>{const x=d.roles[r],c=el("td","",x?labN(x.eff):"—");if(x){c.title=x.n+" employee"+(x.n===1?"":"s")+(x.value!=null?" · secretary value "+x.value.toLocaleString("en-US"):"");c.append(el("span","sub",x.n+" staff"))}tr.append(c)});t.append(tr)});
w.append(t);dc.append(w);app.append(dc);
const rb=el("button","b2","Reload");rb.type="button";rb.onclick=()=>{LAB=null;draw()};app.append(rb)}
let RK=null,RKLOAD=false,RKALL=false;
/* ===== BREAK EVEN tab (Dec 20 2026 - user: "I want directors to be able to set a "Break Even" point. For me, my "Break
   Even" point would be company purchase price and any upgrade costs, along with net income changes." Decisions: profit
   based; every factor is a check box; estimate from the 7-day average with a 30-day toggle; a sell-back value line;
   its own tab). The Hub (op breakeven) gives the figures; the page adds up what is ticked:
     invested  = start-up cost (or the price paid to another player) + size / staff room / storage upgrades + own costs
     recovered = net income on record + net income before the Hub + own income items [+ sell-back value]
     estimate  = what is left / average daily net income (7 or 30 recorded days) - always labelled an estimate
   Directors change it (saved on the Hub, op breakeven_set, half a second after the last change); shared viewers
   only look. Money fields take 25m / 1.5bn / 250k / 1,000,000. ===== */
let BE=null,BELOAD=false,BESAVE=null;
async function loadBE(){BELOAD=true;try{let r=await api("breakeven");
/* the start-up cost comes from Torn's company list cached on the Hub - read it (one public call a week) if missing */
if(r.ok&&r.startup==null){const f=await api("reference");if(f.ok)r=await api("breakeven")}BE=r}catch(e){BE={ok:false,error:"Couldn't load the break-even figures."}}BELOAD=false;if(TAB==="breakeven")draw()}
function beMoney(v){const t=String(v==null?"":v).trim().toLowerCase().replace(/[$, ]/g,"");if(!t)return null;const m=/^(-?[0-9]+(?:[.][0-9]+)?)(k|m|b|bn|t)?$/.exec(t);   /* (no backslashes: this page code sits in a template string) */if(!m)return NaN;
return Math.round(Number(m[1])*({k:1e3,m:1e6,b:1e9,bn:1e9,t:1e12}[m[2]]||1))}
function beSave(){if(!BE||!BE.canEdit)return;clearTimeout(BESAVE);BESAVE=setTimeout(async()=>{const r=await api("breakeven_set",{cfg:BE.cfg});if(r.ok){BE.cfg=r.cfg;say("Break-even settings saved.",true)}else say(r.error||"Could not save.",false)},500)}
function beCalc(){const C=BE.cfg,on=C.on,U=BE.upgrades,its=C.items||[];
const start=C.bought!=null?C.bought:BE.startup;let inv=0,invMissing=[];
const add=(f,v,label)=>{if(!on[f])return;if(v==null)invMissing.push(label);else inv+=v};
add("startup",start,"start-up cost");add("size",U.size.cost,"company size");add("staff",U.staff.cost,"staff room");add("storage",U.storage.cost,"storage");
if(on.items)its.filter(i=>i.kind==="cost"&&i.on).forEach(i=>{inv+=i.amount});
let rec=0,recMissing=[],steady=0;
if(on.net){if(BE.net.total==null)recMissing.push("net income on record");else rec+=BE.net.total}
if(on.prehub){rec+=C.prehub||0;steady+=C.prehub||0}
if(on.items)its.filter(i=>i.kind==="income"&&i.on).forEach(i=>{rec+=i.amount;steady+=i.amount});
if(on.resale){if(BE.resale==null)recMissing.push("sell-back value");else{rec+=BE.resale;steady+=BE.resale}}
return {inv,rec,start,invMissing,recMissing,steady,left:inv-rec}}
function beRow(chk,label,note,amount,cls,extra){const r=el("div","berow"),cb=el("input");cb.type="checkbox";cb.checked=!!chk.get();cb.disabled=!BE.canEdit;cb.setAttribute("aria-label","Count "+label);
cb.onchange=()=>{chk.set(cb.checked);beSave();draw()};const t=el("label","bel");t.append(cb);const n=el("span","n",label);if(note)n.append(el("small","",note));t.append(n);
r.append(t,el("span","bev "+(cls||"")+(chk.get()?"":" off"),amount));if(extra)r.append(extra);return r}
function drawBreakeven(){if(!BE){if(!BELOAD)loadBE();app.append(el("p","dim","Loading the break-even figures…"));return}
if(!BE.ok){app.append(el("p","dim",BE.error||"Couldn't load the break-even figures."));return}
const C=BE.cfg,on=C.on,U=BE.upgrades,R=beCalc(),av=C.avg===30?BE.avg30:BE.avg7,setOn=f=>({get:()=>on[f],set:v=>{on[f]=v}});
/* 1. progress */
const top=el("div","card betop"),pct=R.inv>0?Math.max(0,R.rec/R.inv*100):0,done=R.inv>0&&R.left<=0;
const h=el("div","beh");h.append(el("div","bebig "+(done?"ok":"amber"),R.inv>0?Math.floor(pct)+"%":"—"),(()=>{const d=el("div");d.append(el("div","k",done?"Broken even":"Recovered so far"),el("div","s",money(R.rec)+" of "+money(R.inv)+" invested"));return d})());top.append(h);
const bar=el("div","bar bebar"),bi=el("i");bi.style.width=Math.min(100,pct)+"%";if(done)bi.style.background="#4ade80";bar.append(bi);top.append(bar);
if(done){/* the first recorded day the running total reached the target (amounts without a date count from the start) */
let run=R.steady,when=null;if(!on.resale)for(const x of BE.cumulative){if(x.net==null)continue;run+=x.net;if(on.net&&run>=R.inv){when=x.day;break}}   /* no date when the sell-back value (today's) is counted */
top.append(el("p","ok",money(-R.left)+" ahead of break-even"+(when?" · reached on "+wd(when)+" "+md(when)+", "+when.slice(0,4):"")+"."))}
else{const ln=el("p","");ln.append(el("b","",money(R.left)+" still to go. "));
if(av&&av.avg>0){const n=Math.ceil(R.left/av.avg),dt=addD(BE.net.last||OV.days[0].day,n);ln.append(document.createTextNode("Estimate: about "+fmt(n)+" day"+(n===1?"":"s")+", around "+wd(dt)+" "+md(dt)+", "+dt.slice(0,4)+" - at "+money(av.avg)+"/day, the average of the last "+av.n+" recorded day"+(av.n===1?"":"s")+"."))}
else ln.append(document.createTextNode(av?"No estimate: the average daily net income ("+money(av.avg)+") isn't positive.":"No estimate yet: no recorded days."));top.append(ln)}
const sg=el("div","seg");[[7,"7-day average"],[30,"30-day average"]].forEach(x=>{const b=el("button",C.avg===x[0]?"on":"",x[1]);b.type="button";b.onclick=()=>{C.avg=x[0];beSave();draw()};sg.append(b)});top.append(sg);
if(R.invMissing.length||R.recMissing.length)top.append(el("p","bad","Not known yet, left out: "+R.invMissing.concat(R.recMissing).join(", ")+"."));
if(!BE.canEdit)top.append(el("p","dim","Shared view: only the director can change these settings."));app.append(top);
/* 2. invested / recovered */
const cols=el("div","cols c2");cols.style.marginTop="12px";const L=el("div","card"),Rr=el("div","card");
L.append(el("h3","","Invested"));
const bi2=el("input");bi2.inputMode="decimal";bi2.placeholder="e.g. 450m";bi2.value=C.bought!=null?fmt(C.bought):"";bi2.disabled=!BE.canEdit;bi2.setAttribute("aria-label","Price paid to another player");
bi2.onchange=()=>{const v=beMoney(bi2.value);if(Number.isNaN(v)||v<0){say("Enter an amount like 450m or 450,000,000.",false);return}C.bought=v;beSave();draw()};
const bw2=el("div","bein");bw2.append(el("span","dim","Bought from another player for"),bi2);
L.append(beRow(setOn("startup"),C.bought!=null?"Price paid":"Start-up cost",C.bought!=null?"replaces Torn's start-up cost of "+money(BE.startup):(BE.typeName||"company")+" · Torn's company list",money(R.start),"",bw2));
L.append(beRow(setOn("size"),"Company size",U.size.level?(U.size.from?U.size.from+" → ":"")+U.size.level+(U.size.steps!=null?" · "+U.size.steps+" upgrade"+(U.size.steps===1?"":"s"):""):"not in the records",U.size.cost==null?"—":money(U.size.cost)));
L.append(beRow(setOn("staff"),"Staff room",U.staff.level||"not in the records",U.staff.cost==null?"—":money(U.staff.cost)));
L.append(beRow(setOn("storage"),"Storage",U.storage.level||"not in the records",U.storage.cost==null?"—":money(U.storage.cost)));
Rr.append(el("h3","","Recovered"));
Rr.append(beRow(setOn("net"),"Net income on record",BE.net.days?BE.net.days+" recorded day"+(BE.net.days===1?"":"s")+(BE.net.first?" · "+md(BE.net.first)+" – "+md(BE.net.last):""):"no records yet",BE.net.total==null?"—":money(BE.net.total),BE.net.total!=null&&BE.net.total<0?"bad":"ok"));
const pi=el("input");pi.inputMode="decimal";pi.placeholder="e.g. 120m";pi.value=C.prehub?fmt(C.prehub):"";pi.disabled=!BE.canEdit;pi.setAttribute("aria-label","Net income before the Hub");
pi.onchange=()=>{const v=beMoney(pi.value);if(Number.isNaN(v)){say("Enter an amount like 120m.",false);return}C.prehub=v||0;beSave();draw()};
const pw=el("div","bein");pw.append(el("span","dim","Net income the company made before the Hub's records"),pi);
Rr.append(beRow(setOn("prehub"),"Before the Hub","entered by you",money(C.prehub||0),"",pw));
Rr.append(beRow(setOn("resale"),"Sell-back value","if sold to Torn today: 75% of the start-up cost and upgrades + 5% of the revenue on record (Torn wiki)",BE.resale==null?"—":money(BE.resale)));
/* own items: costs go under Invested, income under Recovered */
(C.items||[]).forEach((it,ix)=>{const x=el("button","b5 sm bex","✕");x.type="button";x.setAttribute("aria-label","Remove "+it.label);x.disabled=!BE.canEdit;x.onclick=()=>{C.items.splice(ix,1);beSave();draw()};
const row=beRow({get:()=>it.on&&on.items,set:v=>{it.on=v;if(v)on.items=true}},it.label,(it.date?md(it.date)+", "+it.date.slice(0,4)+" · ":"")+"your "+(it.kind==="cost"?"cost":"income"),money(it.amount),it.kind==="cost"?"":"ok",BE.canEdit?x:null);(it.kind==="cost"?L:Rr).append(row)});
const tl=el("div","betot");tl.append(el("span","","Total invested"),el("b","amber",money(R.inv)));L.append(tl);
const tr=el("div","betot");tr.append(el("span","","Total recovered"),el("b",R.rec>=0?"ok":"bad",money(R.rec)));Rr.append(tr);
cols.append(L,Rr);app.append(cols);
/* 3. add your own item (directors) */
if(BE.canEdit){const f=el("div","card beadd");f.append(el("h3","","Add your own cost or income"));const g=el("div","beform");
const nm=el("input");nm.placeholder="Name, e.g. Funds deposited";nm.maxLength=60;nm.setAttribute("aria-label","Item name");
const am=el("input");am.inputMode="decimal";am.placeholder="Amount, e.g. 25m";am.setAttribute("aria-label","Amount");
const kd=el("select");kd.setAttribute("aria-label","Cost or income");[["cost","Cost (invested)"],["income","Income (recovered)"]].forEach(o=>{const op=el("option","",o[1]);op.value=o[0];kd.append(op)});
const dt=el("input");dt.type="date";dt.setAttribute("aria-label","Date (optional)");
const ab=el("button","b2","Add");ab.type="button";ab.onclick=()=>{const v=beMoney(am.value);if(!nm.value.trim()){say("Give the item a name.",false);return}if(v==null||Number.isNaN(v)||v<0){say("Enter an amount like 25m.",false);return}
C.items=C.items||[];C.items.push({label:nm.value.trim().slice(0,60),amount:v,kind:kd.value,date:dt.value||"",on:true});on.items=true;beSave();draw()};
g.append(nm,am,kd,dt,ab);f.append(g);app.append(f)}
/* 4. upgrades the Hub saw happen */
if(BE.history.length){app.append(el("h2","","Upgrades seen by the Hub"));const w=el("div","tw"),t=el("table");t.innerHTML="<tr><th class='l'>Day</th><th class='l'>Upgrade</th><th>Cost</th></tr>";
BE.history.slice().reverse().forEach(x=>{const r=el("tr");r.append(el("td","l",wd(x.day)+" "+md(x.day)),el("td","l",x.what+": "+x.from+" → "+x.to),el("td","",x.cost==null?"—":money(x.cost)));t.append(r)});w.append(t);app.append(w)}
app.append(el("p","dim","Upgrade costs are Torn's: company size 10% of the start-up cost for the first step, then 20%, 30%… (up to 60%); staff rooms 2.5% to 15%; storage 5% to 30% (Torn wiki, Company page). Upgrades are counted from a new company up to today's level - if an earlier owner paid for them, untick them or enter what you paid."))}
async function loadRK(){RKLOAD=true;try{RK=await api("rankings")}catch(e){RK={ok:false,error:"Couldn't load the rankings."}}RKLOAD=false;if(TAB==="rankings")draw()}
async function rkSet(o,btn){if(btn)btn.disabled=true;const r=await api("rank_set",o);if(!r.ok)say(r.error||"Couldn't change it.",false);RK=null;RR=null;STR=null;draw()}
const rkDelta=(now,was,lowerIsBetter)=>{if(now==null||was==null||now===was)return el("span","dim",now==null||was==null?"":" –");const up=lowerIsBetter?now<was:now>was;return el("span",up?"ok":"bad"," "+(up?"▲":"▼")+Math.abs(now-was))};
/* RANKINGS (Dec 25 2026 rework). User: "I want the rankings tab to be easier to read. Some data is repeating its self in
   charts and not necessary, some data is confusing to read." From the examples: role composition moved to Employees;
   "Standings filters should be removed. Simply show all standings." "Rankings should sort by the rank #, basically
   resetting it to normal with the option of ascending/descending." "Your Company should always remain centered."
   Refresh: "Require a manual refresh to update the rankings information. Outside of manual refreshes, use the midnight
   snapshots to provide rankings." - "2 minute cooldown", "Directors only", no greyed-out state. Star estimate under the
   Sunday re-rank (starEstimate on the Hub). Removed: the "Today so far" table (a refresh now feeds Standing), the 18:00
   reads card, rival history, the Last Sunday tile, the "Lowest vs week before" column, Cust/day and $/cust, the
   re-rank's five-company table, the "Below you" column. Only the same report day is ever compared: after a refresh the
   standing is the NEW report day among the companies that already have it (as Torn showed them). */
let RKDESC=false;try{RKDESC=localStorage.getItem("tcd_rank_desc")==="1"}catch(e){}
async function rkRefresh(btn){btn.disabled=true;btn.textContent="Refreshing…";let r;try{r=await api("rank_refresh")}catch(e){r={ok:false,error:"Couldn't reach the Hub."}}
if(r.ok){const x=r.result||{};say("Rankings refreshed: "+fmt(x.updated)+" of "+fmt(x.total)+" companies have today's report"+(x.error?" (stopped: "+x.error+")":"")+".",true)}
else say(r.retry_in?"Rankings can be refreshed again in "+Math.ceil(r.retry_in/1000)+" s.":(r.error||"Couldn't refresh the rankings."),false);RK=null;RR=null;STR=null;draw()}
function drawRankings(){if(!RK){app.append(el("p","dim","Loading the rankings…"));if(!RKLOAD)loadRK();return}
if(!RK.ok){app.append(el("p","bad",RK.error||"Couldn't load the rankings."));return}
const R=RK,C=R.cost,Bd=R.band&&R.band.rows&&R.band.rows.length&&R.band.me&&R.band.day>(R.day||"")?R.band:null;
/* top bar: which report, mode, Refresh rankings (directors) */
const bar=el("div","strip");bar.style.justifyContent="space-between";const bl=el("div");bl.style.cssText="display:flex;gap:8px;align-items:center;flex-wrap:wrap";
bl.append(el("span","tag am",(Bd?md(Bd.day):R.day?md(R.day):"No")+" report"),el("span","dim",Bd?"Refreshed "+T(Bd.last)+" · "+fmt(Bd.updated)+" of "+fmt(Bd.total)+" companies have it":"Midnight snapshot · next one ~00:00 TCT"));bar.append(bl);
if(R.canEdit&&C&&C.stars!=null){const br=el("div");br.style.cssText="display:flex;gap:8px;align-items:center;flex-wrap:wrap";const sg=el("div","seg");
const lv=C.levels.length?C.levels[0]+"–"+C.levels[C.levels.length-1]+"★":"";
[["all","All · "+fmt(C.all.companies)],["range","Within your range · "+lv]].forEach(x=>{const b=el("button",R.mode===x[0]?"on":"",x[1]);b.type="button";b.onclick=()=>{if(R.mode!==x[0])rkSet({mode:x[0]},b)};sg.append(b)});br.append(sg);
if(R.canRefresh){const rb=el("button","b1","Refresh rankings");rb.type="button";rb.onclick=()=>rkRefresh(rb);br.append(rb)}bar.append(br)}
app.append(bar);
if(R.canEdit&&C&&C.stars!=null)app.append(el("p","s","Refresh reads today's figures from Torn: about "+C.all.calls+" calls (All) or "+C.range.calls+" (your range) · once every 2 minutes · directors only."));
if(!R.day||!R.me){app.append(el("p","dim",R.day?"This company isn't in the "+md(R.day)+" report yet - it appears after the next midnight snapshot.":"The Hub has no company list for your type yet."));return}
const M=R.me,BM=Bd?Bd.me:null,g=el("div","grid");
const sub=(t,txt)=>{let e=t.querySelector(".s");if(!e){e=el("div","s",txt||"");t.append(e)}return e};
const t1=tile("Your place",(Bd?Bd.mePlace+" of "+fmt(Bd.size):M.place+" of "+fmt(R.total)),"amber");if(!Bd&&M.prevPlace!=null)sub(t1).append(rkDelta(M.place,M.prevPlace,true),el("span","dim"," since "+md(M.prevDay)));else if(Bd)sub(t1,"among those with today's report");
const rt=BM?BM.rating:M.rating,t2=tile("Among "+rt+"★ companies",BM?BM.starPlace+" of "+BM.starSize:M.starPlace+" of "+M.starSize,"");if(!Bd&&M.sunStarPlace!=null)sub(t2).append(rkDelta(M.starPlace,M.sunStarPlace,true),el("span","dim"," since Sun "+md(M.sunDay)));
g.append(t1,t2,tile("Weekly income",ms(BM?BM.weekly:M.weekly),"","daily "+ms(BM?BM.daily:M.daily)));app.append(g);
const cols=el("div","cols c2"),L=el("div"),Rt=el("div");
/* Standing: everyone, by rank #, ascending or descending, your company in the middle */
const h1=el("div");h1.style.cssText="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap";const hh=el("h2","","Standing ");hh.append(el("span","dim","companies around you"));
const so=el("div","seg");[[false,"# ascending"],[true,"# descending"]].forEach(x=>{const b=el("button",RKDESC===x[0]?"on":"",x[1]);b.type="button";b.onclick=()=>{RKDESC=x[0];try{localStorage.setItem("tcd_rank_desc",x[0]?"1":"0")}catch(e){}draw()};so.append(b)});h1.append(hh,so);L.append(h1);
let rows=(Bd?Bd.rows:R.near).slice();const mi=rows.findIndex(r=>r.mine);if(mi>=0){const k=Math.min(mi,rows.length-1-mi);rows=rows.slice(mi-k,mi+k+1)}if(RKDESC)rows.reverse();
let w=el("div","tw"),t=el("table");t.innerHTML="<tr><th class='l'>#</th><th class='l'>Company</th><th>★</th><th>Weekly</th><th class='hide-s'>Daily</th><th class='hide-s'>Staff</th></tr>";
rows.forEach(r=>{const tr=el("tr");if(r.mine)tr.style.background="#2a2110";const nm=el("td","l"+(r.mine?" amber":""));nm.append(r.mine?el("b","",r.name+" (you)"):document.createTextNode(r.name));
tr.append(el("td","l"+(r.mine?" amber":""),String(r.place)),nm,el("td","",String(r.rating)),el("td",r.mine?"amber":"",ms(r.weekly)),el("td","hide-s",ms(r.daily)),el("td","hide-s",r.hired==null?"—":r.hired+"/"+r.capacity));t.append(tr)});w.append(t);L.append(w);
const ix=(Bd?Bd.rows:R.near).findIndex(r=>r.mine),all=Bd?Bd.rows:R.near,ab=all[ix-1],be=all[ix+1],mw=all[ix]?all[ix].weekly:null;
L.append(el("p","s",(ab?ms(ab.weekly-mw)+" behind the company above":"Top of the list")+(be?" · "+ms(mw-be.weekly)+" ahead of the one below":"")+"."));
/* the last report days (snapshots) */
L.append(el("h2","",RKALL?"The last month":"Last 7 report days"));
w=el("div","tw");t=el("table");t.innerHTML="<tr><th class='l'>Day</th><th>Place</th><th>Weekly</th><th class='hide-s'>To the one above</th></tr>";
const MV=R.movement||[];MV.slice(0,RKALL?MV.length:7).forEach((m,i)=>{const tr=el("tr"),pl=el("td","",String(m.place)),nx=MV[i+1];if(nx)pl.append(rkDelta(m.place,nx.place,true));tr.append(el("td","l",wd(m.day)+" "+md(m.day)),pl,el("td","",ms(m.weekly)),el("td","hide-s",m.above==null?"—":ms(m.above)));t.append(tr)});
w.append(t);L.append(w);if(MV.length>7){const mb=el("button","b5",RKALL?"Show the last 7 days":"Show the month");mb.type="button";mb.style.marginTop="8px";mb.onclick=()=>{RKALL=!RKALL;draw()};L.append(mb)}
/* Sunday re-rank + star estimate; last Sunday's stars */
const h4=el("h2","","Sunday re-rank ");if(RR&&RR.week)h4.append(el("span","dim",md(RR.week)));Rt.append(h4,rerankCard());
const h3=el("h2","","Last Sunday's stars ");Rt.append(h3,starTable());
cols.append(L,Rt);app.append(cols)}
/* OVERVIEW (Dec 19 2026 revamp - user: "make it much easier to read while removing guesses and only reporting accurate
   information." Asked for: daily income / expenses / net, weekly income / expenses / net, up/down markers against
   earlier days and weeks, the income and profit as a breakdown (not a graph) in grouped tiles: sales, expenses and
   made / remaining stock. Removed from the Overview: trains, the graph, the re-rank forecast, the collection log and
   the employees (they have their own tab)).
   Nothing is estimated. Every figure is Torn's own (from the stored daily records) or a plain sum of them; a figure
   that needs a day the Hub doesn't have shows "—" and names the missing days.
     daily expenses = wages + advertising + stock bought (stock bought only for products with a buy cost)
     net            = income - expenses
     weekly income  = Torn's own rolling 7-day figure on that day's record
     weekly expenses= the same 7 days' expenses added up (needs all 7 stored - or filled, below)
   MISSING DAY (Dec 19 2026, user on "No record for Dec 13 - can't be totalled": "These can be calculated using the
   existing figures."): a day the Hub has no record of takes its expenses from the stored records on either side of it
   - only when both sides have exactly the same employees on the same wages and the same advertising budget, and the
   stock has no buy cost (stock bought across a gap can't be worked out). Wages and the ad budget only change when the
   director changes them, so identical records on both sides mean the missing day paid the same. If the two sides
   differ (someone joined / left, a wage or the budget changed) the day still can't be totalled and the tile says why.
   Filled days are named on the tile; they are used for the weekly totals only (daily markers compare recorded days).
   NEW COMPANY (Dec 19 2026): days before the company's first 18:00 report (op overview "first_report": started
   before 18:00 TCT -> that day, after -> the next day) count as $0 - no report ran, so nothing was paid. A day from the
   first report up to the Hub's first record still can't be totalled (it had a report the Hub didn't read).
   Markers: the change against the day before and the same weekday a week earlier (daily), and against the 7 days
   ending 1 / 2 / 3 weeks earlier (weekly). Green = better for the company (income up, expenses down). */
const OVW=4; // weeks on the weekly tiles: this Monday-Sunday week (so far) + the 3 weeks before
function ovDay(k){const s=OV.days.find(x=>x.day===k);if(!s||s.income==null)return null;const b=BK[k],known=b&&!b.loading&&!b.missing;
const bought=known?b.boughtTotal:null,ok=known&&bought!=null,exp=(s.wages||0)+(s.ads||0)+(bought||0);
return {day:k,income:s.income,weekly:s.weekly,customers:s.customers,pop:s.pop,totEff:s.totEff,avgEff:s.avgEff,staff:s.staff,wages:s.wages,ads:s.ads,bought,exp:ok?exp:null,net:ok?s.income-exp:null,loading:!known&&!(b&&b.missing)}}
/* a missing day's expenses from the stored records either side (see MISSING DAY above): {day, filled, exp, wages, ads,
   from: [before, after]} | {day, unfillable: reason} | {day, loading} */
function ovFill(k){if(OV.first_report&&k<OV.first_report)return {day:k,filled:true,before:true,wages:0,ads:0,exp:0};
const bf=OV.days.find(x=>x.day<k),af=OV.days.slice().reverse().find(x=>x.day>k);
if(!bf||!af)return {day:k,unfillable:!bf&&OV.first_report?"the company's first report was "+md(OV.first_report)+(OV.created_at?" (started "+T(OV.created_at)+" on "+md(OV.created)+")":"")+" and the Hub's first record is "+md(af?af.day:OV.days[0].day):"no record "+(bf?"after":"before")+" it"};
const A=BK[bf.day],B=BK[af.day];if(!A||!B)loadBK([bf.day,af.day]);if(!A||A.loading||!B||B.loading)return {day:k,loading:true};if(A.missing||B.missing)return {day:k,unfillable:"no record either side"};
if((B.products||[]).some(p=>p.bought)||(A.products||[]).some(p=>p.bought))return {day:k,unfillable:"stock bought can't be worked out across a missing day"};
const sig=x=>(x.staff||[]).map(e=>e.name+"|"+e.wage).sort().join(";");
if(sig(A)!==sig(B))return {day:k,unfillable:"employees or wages differ on "+md(bf.day)+" and "+md(af.day)};
if(A.ads!==B.ads)return {day:k,unfillable:"the ad budget differs on "+md(bf.day)+" and "+md(af.day)};
return {day:k,filled:true,wages:A.wages,ads:A.ads,exp:(A.wages||0)+(A.ads||0),from:[bf.day,af.day]}}
/* Dec 29 2026 CALENDAR WEEK - user: "This week should be the current week that we are working on, not the previous weeks
   data included. Starting Monday - Sunday." The week is Monday to Sunday around the picked day, counted up to that day
   (n = days so far); income and expenses are each day's figures added up (no longer Torn's rolling 7-day weekly). Earlier
   weeks (w = 1..3) use the same days of their week (Mon to the same weekday), so the % changes compare like with like.
   A day with no record: expenses can still come from ovFill (before the first report: $0 income too), but its income
   can't be worked out, so the income and net are "—" with the reason. */
function ovWeek(w){const D=selDay(),dow=(new Date(D+"T12:00:00Z").getUTCDay()+6)%7,start=addD(D,-dow-7*w),n=dow+1,ks=[];for(let i=0;i<n;i++)ks.push(addD(start,i));
const ds=ks.map(k=>ovDay(k)||ovFill(k)),miss=ds.filter(x=>x.unfillable),filled=ds.filter(x=>x.filled),all=!miss.length&&ds.every(x=>x.exp!=null);
const noInc=ds.filter(x=>!x.unfillable&&!x.loading&&x.income==null&&!x.before),incOk=!miss.length&&!noInc.length&&ds.every(x=>x.income!=null||x.before);
const exp=all?ds.reduce((t,x)=>t+x.exp,0):null,inc=incOk?ds.reduce((t,x)=>t+(x.income||0),0):null;
return {start,end:addD(start,6),last:ks[n-1],n,income:inc,exp,net:inc!=null&&exp!=null?inc-exp:null,miss:miss.map(x=>x.day).concat(noInc.map(x=>x.day)),
why:miss.map(x=>md(x.day)+" not recorded ("+x.unfillable+")").concat(noInc.map(x=>md(x.day)+" not recorded (its income isn't known)")),filled,loading:ds.some(x=>x&&x.loading)}}
/* one marker: the % change from an earlier figure; "—" when that figure isn't stored */
function chip(lbl,cur,prev,goodUp){const c=el("span","chip");if(cur==null||prev==null||prev===0){c.textContent=lbl+" —";c.title="No stored figure to compare with";return c}
const p=(cur-prev)/Math.abs(prev)*100,up=p>=0.05,dn=p<=-0.05;c.textContent=(up?"▲ ":dn?"▼ ":"= ")+(up||dn?Math.abs(p).toFixed(1)+"% ":"")+lbl;
if(up||dn)c.classList.add(up===goodUp?"ok":"bad");c.title=lbl+": "+money(prev);return c}
function ovTile(k,v,cls,chips,sub){const t=el("div","tile ovt"),a=el("div","ovh");a.append(el("div","k",k),el("div","v"+(v!=null&&cls?" "+cls:""),v==null?"—":money(v)));t.append(a);
const c=el("div","chips");(chips||[]).forEach(x=>c.append(x));t.append(c);if(sub)t.append(el("div","s",sub));return t}
const missTxt=m=>"No record for "+m.map(md).join(", ");
/* TOTAL NET INCOME (Dec 19 2026): "Total Net Income: ##" only (user: "This needs a smaller footprint. No description
   info"), on the right of the day picker's row (user chose placement A: "It doesn't need its own row"); a phone puts it
   on its own line under the date. The figure is every recorded day added up (op overview "total"), "—" when it can't be
   totalled. */
function tniEl(){const T=OV.total,sp=el("span","tni");sp.append(el("span","k","Total Net Income: "),el("b",T.net==null?"":T.net>=0?"ok":"bad",T.net==null?"—":money(T.net)));return sp}
function ovTiles(){const D=selDay(),late=D===OV.days[0].day,d0=ovDay(D)||{},d1=ovDay(addD(D,-1)),d7=ovDay(addD(D,-7)),y="vs "+wd(addD(D,-1)),lw="vs last "+wd(D),box=el("div");
const g1=el("div","ovk");
g1.append(ovTile("Daily income",d0.income,"amber",[chip(y,d0.income,d1&&d1.income,true),chip(lw,d0.income,d7&&d7.income,true)],d0.customers!=null?fmt(d0.customers)+(d0.customers===1?" customer":" customers"):""),
ovTile("Daily expenses",d0.exp,"bad",[chip(y,d0.exp,d1&&d1.exp,false),chip(lw,d0.exp,d7&&d7.exp,false)],d0.loading?"Loading…":"wages "+ms(d0.wages)+" · ads "+ms(d0.ads)+(d0.bought?" · stock "+ms(d0.bought):"")),
ovTile("Net daily income",d0.net,d0.net>=0?"ok":"bad",[chip(y,d0.net,d1&&d1.net,true),chip(lw,d0.net,d7&&d7.net,true)],"income − expenses"));
/* Dec 19 2026 ("Popularity and Total Effectiveness ... under the daily report"): Torn's figures on the picked day's record */
const g1b=el("div","ovk two"),num1=(k,v,sub)=>{const t=el("div","tile ovt sm");t.append(el("div","k",k),el("div","v",v==null?"—":fmt(v)));if(sub)t.append(el("div","s",sub));return t};
g1b.append(num1("Popularity",d0.pop,"Torn's figure on the report"),num1("Total effectiveness",d0.totEff,d0.avgEff!=null?"all employees added up · average "+d0.avgEff+(d0.staff!=null?" across "+d0.staff:""):"all employees added up"));
const W=[];for(let w=0;w<OVW;w++)W.push(ovWeek(w));const w0=W[0],wl=j=>j===1?"vs last week":"vs "+j+" weeks ago";
const span=w0.n===7?"Mon – Sun":w0.n===1?"Mon":"Mon – "+wd(w0.last);
const ch=(f,good)=>W.slice(1).map((x,i)=>{const c=chip(wl(i+1),w0[f],x[f],good);if(x[f]==null&&x.miss.length)c.title=missTxt(x.miss);else if(x[f]!=null)c.title=(w0.n<7?span+" of that week ("+md(x.start)+" – "+md(x.last)+"): ":md(x.start)+" – "+md(x.end)+": ")+money(x[f]);return c});
const fB=w0.filled.filter(x=>x.before),fN=w0.filled.filter(x=>!x.before);
const fillTxt=[fB.length?"The company started "+(OV.created_at?T(OV.created_at)+" on ":"")+md(OV.created)+", first report "+md(OV.first_report)+" - "+fB.map(x=>md(x.day)).join(", ")+" had no report, so $0":"",
fN.length?fN.map(x=>md(x.day)).join(", ")+" not recorded - "+(fN.length>1?"their":"its")+" wages and ads are the same on the records either side, so those are used":""].filter(Boolean).join(" · ");
const g2=el("div","ovk"),why=w0.loading?"Loading…":w0.miss.length?w0.why.join(" · ")+" - can't be totalled":fillTxt;
const sameD=w0.n<7?" · compared with "+span+" of earlier weeks":"";
g2.append(ovTile("Weekly income",w0.income,"amber",ch("income",true),why||"daily income added up, "+span+sameD),
ovTile("Weekly expenses",w0.exp,"bad",ch("exp",false),why||"daily expenses added up, "+span),
ovTile("Net weekly income",w0.net,w0.net>=0?"ok":"bad",ch("net",true),why||"weekly income − weekly expenses"));
const h1=el("h2","",late?"Today ":"Day ");h1.append(el("span","dim",wd(D)+" "+md(D)+" report"));
const h2=el("h2","",late?"This week ":"Week ");h2.append(el("span","dim",md(w0.start)+" – "+md(w0.end)+(w0.n<7?" · "+w0.n+" of 7 days":"")));
/* Dec 19 2026 ("Add a total net income for all recorded data on the overview."): every stored day added up (op overview
   "total"); days the Hub has no record of aren't in it */
box.append(h1,g1,g1b,h2,g2);return box}
/* the picked day's breakdown as grouped tiles. group(title, total text, colour, [[label, value, small note, colour]], note)
   Dec 19 2026 clean-up (user: "Clean up the Income and Profit section, there's a lot of unused dead space."): notes sit
   on the entry's own line (not under it), the stock figures are one row of three, the net income tile's total is its
   header (no repeated total line). Layout (user: "There can be up to 30 employees in some companies, will this hold
   up?" - a wages column beside the others left big gaps): sales, running costs and net income in one row of equal
   heights (3 desktop + tablet / 1 phone), the stock strip full width under them, then wages full width with its employee list in columns (3 desktop / 2 tablet / 1
   phone), so 6 or 30 employees both fill the width without gaps. */
function ovGroup(title,total,cls,rows,note){const t=el("div","tile grp"),h=el("div","gh");h.append(el("span","k",title),el("span","v"+(cls?" "+cls:""),total));t.append(h);
rows.forEach(r=>{const e=el("div","en"),a=el("span","n",r[0]);if(r[2])a.append(el("small","",r[2]));e.append(a,el("span",r[3]||"",r[1]));t.append(e)});
if(note)t.append(el("div","s",note));return t}
/* the average price a product actually sold at: the picked day's sold worth / amount sold, else the most recent earlier
   stored (and loaded) day with sales of it -> {price, day} | null */
function soldPrice(k,name){const ds=OV.days.filter(x=>x.day<=k).map(x=>x.day);for(const d of ds){const b=BK[d];if(!b||b.loading||b.missing)continue;
const p=(b.products||[]).find(x=>x.name===name);if(p&&p.sold>0&&p.worth!=null)return {price:Math.round(p.worth/p.sold),day:d}}return null}
function ovBreakdown(k){const b=BK[k],box=el("div"),top=el("div","bkt"),ca=top,cc=top;if(!b||b.loading){box.append(el("p","dim","Loading…"));return box}if(b.missing){box.append(el("p","dim","No stored record."));return box}
const s=OV.days.find(x=>x.day===k)||{},P=b.products||[];
/* sales: each product's amount sold and what it brought in (Torn's sold worth) */
const sales=P.map(p=>[p.name,p.worth==null?"—":money(p.worth),qty(p.sold,p.unit||"")+" sold"]);if(s.customers!=null)sales.push(["Customers",fmt(s.customers)]);
ca.append(ovGroup("Sales",money(b.income),"amber",sales,P.length?null:"No products on this record."));
/* stock: previous / made (received) / sold / now per product (on order too when the stock is bought), the estimated
   value of what is left, then the storage bar */
/* Dec 19 2026 (user: "Is there a better way to display this so that the stock tab isnt throwing off the layout"): the
   stock tile is a full-width strip under the sales / running costs / net income row - left: each product's four boxes
   in one line; right: estimated value and storage. Tablet: the right part goes under the boxes; phone: boxes 2x2. */
let stockW=null;
if(P.length){const inAll=P.reduce((t,p)=>t+(p.in||0),0),g=ovGroup("Stock",P.length===1?qty(P[0].in,P[0].unit||"")+" left":fmt(inAll)+" left","",[]);g.classList.add("stockw");
const sb=el("div","sbody"),L=el("div","sl"),Rt=el("div","sr");sb.append(L,Rt);g.append(sb);
P.forEach(p=>{const u=p.unit||"";if(P.length>1)L.append(el("div","sn",p.name));const mk=p.bought?"Received":"Made";
/* Dec 19 2026 (user chose layout B of the examples): previous stock -> + made / received -> - sold -> = now, as a 2x2
   grid with "now" outlined; a box shows "—" (hover: why) when the day before isn't stored */
const r=el("div","st4");const cell=(k2,v,cls,tip)=>{const c=el("div","c"+(cls?" "+cls:""));c.append(el("div","k",k2),el("div","v",v));if(tip)c.title=tip;r.append(c)};
cell("Previous",qty(p.prev,u),"",p.prev==null?"No record the day before":"");cell("+ "+mk,qty(p.made,u),"",p.made==null?"No record the day before":"");cell("− Sold",qty(p.sold,u));cell("= Now",qty(p.in,u),"now");L.append(r);
if(p.bought||p.ord){const e=el("div","en"),a=el("span","n",(P.length>1?p.name+" · ":"")+"On order");e.append(a,el("span","",qty(p.ord,u)));Rt.append(e)}
/* estimated value (Dec 19 2026, user: "Also add an estimated value based on the recently sold price."): stock left x
   the average price it actually sold at (Torn's sold worth / amount sold) on the picked day, else on the most recent
   earlier stored day with sales of it. An estimate - labelled as one, with the price and the day it comes from. */
const sp=soldPrice(k,p.name),ev=el("div","en est"),ea=el("span","n",(P.length>1?p.name+" · ":"")+"Estimated value");
ea.append(el("small","",sp?qty(p.in,u)+" × "+money(sp.price)+(u?"/"+u:"")+" · avg sold "+md(sp.day):"no recent sales to price it"));
ev.append(ea,el("span","amber",sp&&p.in!=null?money(p.in*sp.price):"—"));Rt.append(ev)});
if(b.space){const pc=Math.min(100,Math.round(inAll/b.space*100)),bar=el("div","bar"),i=el("i");i.style.width=pc+"%";if(pc>=90)i.style.background="#f87171";bar.append(i);Rt.append(bar,el("div","s","Storage "+pc+"% full · "+fmt(inAll)+" of "+fmt(b.space)))}stockW=g}
/* wages: each employee's wage on that day's record (position beside the name) */
const wg=ovGroup("Wages",money(b.wages),"bad",[],null),wl=el("div","wl");(b.staff||[]).forEach(e=>{const r=el("div","en"),a=el("span","n",e.name);a.append(el("small","",e.position));r.append(a,el("span","",money(e.wage)));wl.append(r)});
wg.append(wl,el("div","s",(b.staff||[]).length+" employees · highest wage first"));wg.classList.add("wages");
/* running costs: advertising and stock bought */
const rc=[["Advertising",money(b.ads),"daily budget"]];if(P.some(p=>p.bought)){(b.bought||[]).forEach(x=>rc.push([x.name,x.total==null?"unknown":money(x.total),x.qty==null?"no record the day before":fmt(x.qty)+" × "+money(x.cost)]))}
else rc.push(["Stock bought","none","no buy cost","dim"]);
cc.append(ovGroup("Running costs",money((b.ads||0)+(b.boughtTotal||0)),"bad",rc));
/* net income: the day's sum (the header is the total) */
const net=b.boughtTotal==null?null:b.income-(b.wages||0)-(b.ads||0)-b.boughtTotal,nr=[["Income",money(b.income),"","amber"],["Wages","−"+money(b.wages),"","bad"],["Advertising","−"+money(b.ads),"","bad"]];
if(P.some(p=>p.bought))nr.push(["Stock bought",b.boughtTotal==null?"unknown":"−"+money(b.boughtTotal),"","bad"]);
cc.append(ovGroup("Net income",money(net),net==null?"":net>=0?"ok":"bad",nr,b.boughtTotal==null?"Stock bought isn't known (no stock record the day before), so this can't be totalled.":null));box.append(top);if(stockW)box.append(stockW);box.append(wg);return box}
/* DAY PICKER (Dec 19 2026 - user: "Remove Days tab. This can be incorporated into the Overview tab. On the Overview
   tab, add an option to select recorded daily entries. Use a calendar style selection, or arrows next to the selected
   date."). ◀ ▶ step through the recorded days only (a day the Hub has no record of is skipped); tapping the date opens
   a month calendar where only recorded days can be picked (collected = amber, imported = grey). Everything on the
   Overview (the day and week tiles, their markers and the breakdown) follows the picked day. The picked day's line
   says when / how it was recorded, and a director can delete that day's record there (was on the Days tab). */
let OVSEL=null,CALO=false,CALM=null;
function selDay(){return OVSEL&&OV.days.some(x=>x.day===OVSEL)?OVSEL:OV.days[0].day}
function pickDay(k){OVSEL=k===OV.days[0].day?null:k;CALO=false;CALM=null;draw()}
const monthOf=k=>new Date(k.slice(0,7)+"-01T12:00:00Z").toLocaleDateString("en-US",{month:"long",year:"numeric",timeZone:"UTC"});
const addM=(m,n)=>{const d=new Date(m+"-01T12:00:00Z");d.setUTCMonth(d.getUTCMonth()+n);return d.toISOString().slice(0,7)};
function dayPicker(){const k=selDay(),i=OV.days.findIndex(x=>x.day===k),x=OV.days[i],box=el("div","dpk"),row=el("div","dprow");
const older=OV.days[i+1],newer=OV.days[i-1];
const prev=el("button","b5 arr","◀");prev.type="button";prev.setAttribute("aria-label","Previous recorded day");prev.disabled=!older;if(older){prev.title=D(older.day);prev.onclick=()=>pickDay(older.day)}
const next=el("button","b5 arr","▶");next.type="button";next.setAttribute("aria-label","Next recorded day");next.disabled=!newer;if(newer){next.title=D(newer.day);next.onclick=()=>pickDay(newer.day)}
const db=el("button","dbtn");db.type="button";db.setAttribute("aria-expanded",CALO?"true":"false");db.setAttribute("aria-label","Pick a recorded day");
db.append(el("span","dd",wd(k)+" "+md(k)+", "+k.slice(0,4)),el("span","dc",CALO?"▴":"▾"));db.onclick=()=>{CALO=!CALO;CALM=null;draw()};
row.append(prev,db,next);if(i===0)row.append(el("span","tag ok","Latest"));if(OV.total&&OV.total.days){const sp=tniEl();sp.classList.add("tnip");row.append(sp)}if(x.source==="import")row.append(el("span","tag","Imported"));box.append(row);
if(CALO)box.append(calendar());
const info=el("div","dpi");info.append(el("span","dim",x.source==="import"?"Recorded by the Company Console and imported to the Hub.":"Torn's daily report, read by the Hub at "+T(x.captured)+(x.source&&SRC[x.source]?" ("+SRC[x.source]+")":"")+"."));
if(!ME.viewing){const del=el("button","b5 sm","Delete this day");del.type="button";del.setAttribute("aria-label","Delete the record for "+D(k));
del.onclick=async()=>{if(!confirm("Delete the stored record for "+D(k)+"? This cannot be undone."))return;del.disabled=true;const r=await api("delete_day",{day:k});if(r.ok){say("Deleted "+D(k)+".",true);OVSEL=older?older.day:null;load()}else{say(r.error||"Could not delete.",false);del.disabled=false}};info.append(del)}
box.append(info);return box}
function calendar(){const rec={};OV.days.forEach(x=>{rec[x.day]=x});const k=selDay(),first=OV.days[OV.days.length-1].day,last=OV.days[0].day;if(!CALM)CALM=k.slice(0,7);
const c=el("div","cal"),h=el("div","calh");
const pm=el("button","b5 arr","‹");pm.type="button";pm.setAttribute("aria-label","Previous month");pm.disabled=CALM<=first.slice(0,7);pm.onclick=()=>{CALM=addM(CALM,-1);draw()};
const nm=el("button","b5 arr","›");nm.type="button";nm.setAttribute("aria-label","Next month");nm.disabled=CALM>=last.slice(0,7);nm.onclick=()=>{CALM=addM(CALM,1);draw()};
h.append(pm,el("b","",monthOf(CALM)),nm);c.append(h);
const g=el("div","calg");["Mo","Tu","We","Th","Fr","Sa","Su"].forEach(w=>g.append(el("span","cw",w)));
const d1=CALM+"-01",lead=(new Date(d1+"T12:00:00Z").getUTCDay()+6)%7;for(let j=0;j<lead;j++)g.append(el("span","cd blank",""));
for(let d=d1;d.slice(0,7)===CALM;d=addD(d,1)){const r=rec[d],n=String(Number(d.slice(8)));
if(!r){const sp=el("span","cd no",n);sp.title=D(d)+" - no record";g.append(sp);continue}
const b=el("button","cd "+(r.source==="import"?"imp":"rec")+(d===k?" on":""),n);b.type="button";b.title=D(d)+" · income "+money(r.income);b.setAttribute("aria-label",D(d));b.onclick=()=>pickDay(d);g.append(b)}
c.append(g);const imp=OV.days.filter(x=>x.source==="import").length;
c.append(el("div","s",OV.days.length+" days recorded ("+md(first)+", "+first.slice(0,4)+" – "+md(last)+")"+(imp?" · "+imp+" imported from the Company Console (grey)":"")+". Days without a record can't be picked."));return c}
document.addEventListener("keydown",e=>{if(e.key==="Escape"&&CALO){CALO=false;draw()}});
document.addEventListener("click",e=>{if(CALO&&e.target&&e.target.closest&&!e.target.closest(".dpk")){CALO=false;draw()}});
function drawOverview(){app.append(scriptStrip());if(!OV.days.length){app.append(el("p","dim","No days yet."));return}
const D=selDay(),need=[];for(let i=0;i<7*OVW+1;i++)need.push(addD(D,-i));loadBK(need.slice(0,31).filter(k=>OV.days.some(x=>x.day===k)));
app.append(dayPicker());
app.append(ovTiles());const h=el("h2","","Income and profit ");h.append(el("span","dim",wd(D)+" "+md(D)));app.append(h,ovBreakdown(D));
/* Dec 19 2026 ("Weeks Table can be provided on the Overview tab at the bottom."): every recorded week, as on the old Days tab */
const hw=el("h2","","Weeks ");hw.append(el("span","dim","Monday – Sunday, newest first"));app.append(hw,weeksTable(1000))}
/* ===== EMPLOYEE ASSIGNMENT (Dec 17 2026) - user: "Add the Employee Assignment features from the script to the HUB."
   The script's Roster tab > Suggested roster, ported to the Employees tab. The user's choices (Dec 17 2026):
   - placement: inside Employees, with a Current roster / Suggested roster switch (remembered: localStorage tcd_emp_view)
   - saving: a director's changes (role slots, priority order, optimisation mode, forced roles, reset) are saved as the
     director's synced script settings (rosterPlan in op settings_put, the other synced keys kept as they are), so the
     script uses them when its opt-in settings sync is on, and the script's synced plan shows here
   - a shared member (viewer) sees the director's plan and can try changes, which are never saved
   Same equation and solver as the script: effPerStat (Torn's work-stat formula, FLOOR per stat), effInPos (only the
   work-stat difference between the two positions is applied to Torn's reported total - management, settle-in, merits
   and education stay as they are), the Hungarian algorithm, priority weight 1 + 0.2 per place from the bottom.
   Position requirements: op reference (torn/companies, cached a week on the Hub) for the company's type, with the
   director's synced position overrides (settings.positions) where they set any stat.
   Benchmark vs higher-rated companies: as the script - the 6 closest companies above you by weekly income in the
   Hub's company list (default rating filter, dormant ones left out), their rosters read by op compositions (cached a
   day on the Hub); the last benchmark is kept on this browser (localStorage tcd_bench_<company>) to show changes. */
const AS_STEP=0.2;
let EV="current";try{const v=localStorage.getItem("tcd_emp_view");if(v==="suggested"||v==="manager")EV=v}catch(e){}   /* Dec 25 2026: the value watch view is gone */
let AS=null,ASLOAD=false,ASMSG="";
const asViewer=()=>!!(ME&&ME.viewing);
function asReq(p){const ws=p.working_stats||{},q=ws.required||p.required||p.requirement||p.requirements||p.stats||{};
const g=(o,ks)=>{for(const k of ks)if(o&&o[k]!=null&&!isNaN(Number(o[k])))return Number(o[k]);return 0};
let man=g(q,["manual_labor","man","manual"]),int=g(q,["intelligence","int"]),end=g(q,["endurance","end"]);
if(!man&&!int&&!end){man=g(p,["man_required","manual_required","manual_labor_required"]);int=g(p,["int_required","intelligence_required"]);end=g(p,["end_required","endurance_required"])}
return {man,int,end}}
async function asLoad(){ASLOAD=true;try{const rs=await Promise.all([api("settings_get"),api("reference")]),s=rs[0],r=rs[1];
const data=s.ok&&s.data&&typeof s.data==="object"?s.data:null,syn=(data&&data.positions)||{};
let list=r.ok&&r.data?(r.data.companies||r.data.company):null;if(list&&!Array.isArray(list))list=Object.keys(list).map(k=>Object.assign({id:Number(k)},list[k]));
const co=(list||[]).find(c=>Number(c.id!=null?c.id:c.company_type)===Number(OV.type));
let ps=co?(co.positions||co.position||[]):[];if(!Array.isArray(ps))ps=Object.keys(ps).map(k=>Object.assign({name:k},ps[k]));
const pos={};ps.forEach(p=>{const n=String(p.name||p.title||"").trim();if(!n)return;const o=syn[n];
pos[n]=o&&(Number(o.man)||Number(o.int)||Number(o.end))?{man:Number(o.man)||0,int:Number(o.int)||0,end:Number(o.end)||0}:asReq(p)});
/* Dec 26 2026: the company type's manager role is the position Torn marks with the "Manager" ability (Site Manager, Team Leader, Store Manager...) */
const mp=ps.find(p=>/^manager$/i.test(String(p.ability||"").trim()));
AS={pos,mgr:mp?String(mp.name||mp.title||"").trim():null,plan:data&&data.rosterPlan&&typeof data.rosterPlan==="object"?data.rosterPlan:null,
err:co?"":(r.ok?"Torn's reference data has no positions for this company type.":(r.error||"Couldn't load the position requirements."))}}
catch(e){AS={pos:{},plan:null,err:"Couldn't load the position requirements."}}ASLOAD=false;if(TAB==="employees"||TAB==="rankings")draw()}
/* Jan 1 2027: + mode ("max" / "priority" / "balance") and bal (the roles ticked for Balance role averages; null = every
   role). usePriority stays for the script, which reads the same synced plan and knows only the first two modes - a plan
   in balance mode reads there as Maximum total effectiveness (usePriority false). */
function asCfg(){const c=(AS&&AS.plan)||{},mode=c.mode==="balance"?"balance":c.usePriority===true?"priority":"max";
return {slots:c.slots||{},order:Array.isArray(c.order)?c.order:null,pins:c.pins||{},excluded:c.excluded||[],usePriority:mode==="priority",mode,bal:Array.isArray(c.bal)?c.bal:null}}
function asReqs(p){if(!AS||!AS.pos)return [];const c=AS.pos[p];if(!c)return [];return ["man","int","end"].filter(s=>Number(c[s])>0).map(s=>({stat:s,req:Number(c[s])})).sort((a,b)=>b.req-a.req)}
function asPositions(){return Object.keys(AS.pos).filter(p=>asReqs(p).length)}
function asOrder(){const c=asCfg(),ps=asPositions(),o=(c.order||[]).filter(p=>ps.includes(p));ps.forEach(p=>{if(!o.includes(p))o.push(p)});return o}
function asWeight(p){const o=asOrder(),i=o.indexOf(p);return i<0?1:1+(o.length-1-i)*AS_STEP}
/* Torn's work-stat efficiency formula (wiki: Company > Employee Effectiveness), FLOOR applied per required stat -
   identical to the script's effPerStat ("always follow the equation").
   Dec 22 2026: each stat is multiplied by the HR Management bonus first (WSM = OV.ws_bonus.m: 1.2 once the director's
   BUS2110 is verified from Torn - "a 20% passive bonus to employee working stats" - else 1). See the worker's
   HR MANAGEMENT BONUS notes: all 318 stored readings matched Torn's score this way. */
const WSM=()=>(OV&&OV.ws_bonus&&Number(OV.ws_bonus.m))||1;
function effPerStat(stat,req){if(!req||req<=0||!stat||stat<=0)return 0;const s=stat*WSM();return Math.floor(Math.min(45,(45/req)*s)+Math.max(0,5*(Math.log(s/req)/Math.log(2))))}
function modelWs(e,p){const r=asReqs(p);if(!r.length)return null;return r.reduce((t,x)=>t+effPerStat(Number(e[x.stat]||0),x.req),0)}
function effInPos(e,p){const tg=modelWs(e,p);if(tg===null)return null;const tot=e.eff==null?0:e.eff,here=modelWs(e,e.position);
if(here===null)return (tot-(e.ws==null?0:e.ws))+tg;return tot+(tg-here)}
/* Hungarian algorithm (maximisation via negation): cost[i][j] = value of employee i in slot j; returns assign[i] = j or -1 */
function hungarian(cost){const n=cost.length,m=cost[0].length,INF=1e18,N=Math.max(n,m),a=[];
for(let i=0;i<N;i++){a.push([]);for(let j=0;j<N;j++)a[i].push(i<n&&j<m?-cost[i][j]:0)}
const u=new Array(N+1).fill(0),v=new Array(N+1).fill(0),p=new Array(N+1).fill(0),way=new Array(N+1).fill(0);
for(let i=1;i<=N;i++){p[0]=i;let j0=0;const minv=new Array(N+1).fill(INF),used=new Array(N+1).fill(false);
do{used[j0]=true;const i0=p[j0];let delta=INF,j1=0;
for(let j=1;j<=N;j++)if(!used[j]){const cur=a[i0-1][j-1]-u[i0]-v[j];if(cur<minv[j]){minv[j]=cur;way[j]=j0}if(minv[j]<delta){delta=minv[j];j1=j}}
for(let j=0;j<=N;j++){if(used[j]){u[p[j]]+=delta;v[j]-=delta}else minv[j]-=delta}j0=j1}while(p[j0]!==0);
do{const j1=way[j0];p[j0]=p[j1];j0=j1}while(j0)}
const as=new Array(n).fill(-1);for(let j=1;j<=N;j++){const i=p[j]-1;if(i>=0&&i<n&&j-1<m)as[i]=j-1}return as}
/* MANAGEMENT ESTIMATE (Dec 26 2026). User: "Enable this equation into the script and HUB as a "Best Manager" selection,
   along with the amount of estimated management points they would add." and "Can we ensure that management bonuses are
   determined and accounted for when changing employees roles?" (Suggested roster, Best manager and the move suggestions;
   "Mgmt column + total line"; with 2+ manager slots "Best one only").
   The rule (fitted on FAFO Mining Corp's 13 stored days, 14-26 Dec 2026, three different Site Managers: 121 of 123
   employee-days exact; project doc claude/manager-bonus-findings.md):
     bonus = MIN(30, CEIL(MG_K x M x (MG_T - base)))
     base  = working stats + settled in + merits + director education (Torn's whole-number working-stats score)
     M     = the manager's own TOTAL effectiveness, his addiction / inactivity included
   Addiction and inactivity are not part of base (the wiki: the manager "cannot mitigate inactivity"); the manager
   gets no bonus himself; no manager = no bonus. Each employee's projection is anchored to Torn's reported figures:
   staying in the same role under the same manager returns exactly Torn's total (reported management included);
   anything else Torn adds that isn't modelled (rest) passes through unchanged. */
const MG_T=125,MG_K=0.00239,MG_CAP=30;
const mgRole=()=>(AS&&AS.mgr&&AS.pos&&AS.pos[AS.mgr]&&asReqs(AS.mgr).length)?AS.mgr:null;
function mgBonus(base,M){if(!(M>0)||base===null)return 0;return Math.min(MG_CAP,Math.max(0,Math.ceil(MG_K*M*(MG_T-base))))}
const mgFixed=e=>(Number(e.settled)||0)+(Number(e.merits)||0)+(Number(e.edu)||0);
const mgDeb=e=>(Number(e.addiction)||0)+(Number(e.inactivity)||0);
/* NEW HIRE ESTIMATES (Dec 28 2026, user: "This user is showing 0 effectiveness, because they are a new employee ... How
   can we estimate their effectiveness in the currently set role in this case? Include estimated bonuses from management
   or other factors." then "1. Both 2. Yes, but show that there is an estimated value ... Estimates are only there to
   fill in the blank data before its actually received."). nhU = Torn hasn't reported them yet (total 0, no part of the
   breakdown above 0). Their base = working stats from the equation (no Torn score to anchor to) + settled-in (0, or
   full with the planning option) + the company's director education (nhEdu: the most common value among reported
   employees); merits, addiction and inactivity unknown = 0; management by the rule. Shown as "~58" with an "est."
   tag; Torn's real numbers replace it at the next update (the server records both: newHireTrack). */
const nhU=e=>!!e&&!(Number(e.eff)>0)&&!["ws","settled","merits","edu","mgmt"].some(k=>Number(e[k])>0);
function nhEdu(){const c={};((OV&&OV.employees)||[]).forEach(e=>{if(!nhU(e)&&e.edu!=null)c[e.edu]=(c[e.edu]||0)+1});return Number(Object.keys(c).sort((a,b)=>c[b]-c[a])[0]||0)}
const nhCount=list=>(list||[]).filter(nhU).length;
const mgRest=e=>nhU(e)?0:(e.eff==null?0:Number(e.eff))-((Number(e.ws)||0)+mgFixed(e)+(Number(e.mgmt)||0)+mgDeb(e));
/* PLANNING OPTIONS (Dec 27 2026, user: "Include #6, 7, 8." / "Only 6,7,8. Deploy." with "Both on"): used by Suggested
   roster and Best manager (never by Current roster or the Estimate check, which stay Torn's own figures).
   #6 clean   - ignore addiction and inactivity: they're temporary, and the manager's debuffs would understate the bonus
                he gives everyone (PAUL's -15 inactivity on 24 Dec)
   #7 settle  - count everyone at the full 10 settled-in points (new hires reach it in 10 days); a higher base also
                means a smaller management bonus, so both are worked out
   Kept on this browser (localStorage tcd_plan_opts); "now" figures in those views use the same options, so the
   change shown is only what the moves do. */
const SETTLE_FULL=10;
let MGO={clean:true,settle:true};try{const o=JSON.parse(localStorage.getItem("tcd_plan_opts")||"null");if(o)MGO={clean:o.clean!==false,settle:o.settle!==false}}catch(e){}
function mgOptsSet(k){MGO[k]=!MGO[k];try{localStorage.setItem("tcd_plan_opts",JSON.stringify(MGO))}catch(e){}draw()}
function mgOptsBar(){const s=el("div","seg");s.style.marginTop="8px";[["clean","Ignore addiction & inactivity"],["settle","Full settled-in"]].forEach(x=>{const b=el("button",MGO[x[0]]?"on":"",(MGO[x[0]]?"✓ ":"")+x[1]);b.type="button";b.onclick=()=>mgOptsSet(x[0]);s.append(b)});return s}
const mgSettled=e=>MGO.settle?Math.max(Number(e.settled)||0,SETTLE_FULL):(Number(e.settled)||0);
const mgDebP=e=>MGO.clean?0:mgDeb(e);
/* base effectiveness in position p: the reported working-stats score plus the equation's difference between p and the
   current role; real = Torn's settled-in as it is (the Estimate check), otherwise the planning options apply */
function mgBaseIn(e,p,real){const tg=modelWs(e,p);if(tg===null)return null;if(nhU(e))return tg+(real?0:mgSettled(e))+nhEdu();const here=modelWs(e,e.position);
return (here===null?tg:(Number(e.ws)||0)+(tg-here))+(real?Number(e.settled)||0:mgSettled(e))+(Number(e.merits)||0)+(Number(e.edu)||0)}
/* the current manager(s): employees in the manager role; the one with the highest total counts ("Best one only").
   M = his real total (Estimate check); Mp = his total under the planning options */
function mgNow(){const r=mgRole();if(!r||!OV||!OV.employees)return {M:0,Mp:0,who:null};let b=null;const tot=e=>nhU(e)?(mgBaseIn(e,r,true)||0):(Number(e.eff)||0);
OV.employees.forEach(e=>{if(e.position===r&&(!b||tot(e)>tot(b)))b=e});
const pr=b?mgProj(b,r,0,true,0):null;return {M:b?tot(b):0,Mp:pr?pr.tot:(b?tot(b):0),who:b}}
/* projected total of employee e in position p under a manager whose (planning) total is M (isMgr: e is the manager that
   counts - no bonus). Torn's own management figure is kept when nothing that sets it changes: same role, M equal to
   the real manager's real total (Mnow), same settled-in. */
function mgProj(e,p,M,isMgr,Mnow){const base=mgBaseIn(e,p);if(base===null)return null;const r=mgRole();
let b;if(isMgr||(r&&p===r))b=0;else if(!nhU(e)&&p===e.position&&M===Mnow&&mgSettled(e)===(Number(e.settled)||0))b=Number(e.mgmt)||0;else b=mgBonus(base,M);
return {tot:base+b+mgDebP(e)+mgRest(e),base,mg:b}}
/* a new hire's estimate as Torn would show it today (settled-in 0, today's manager): the Current roster's "~58" */
function nhReal(e){const r=mgRole(),n=mgNow(),w=modelWs(e,e.position);if(w===null)return null;const edu=nhEdu(),base=w+edu,isM=!!(r&&e.position===r),mg=isM?0:mgBonus(base,n.M);return {tot:base+mg,ws:w,edu,mg,mgr:n.who?(n.who.name||n.who.id):null}}
/* each employee's planning "now": their current role under today's manager, with the planning options */
function mgNowTot(e,n){const pr=mgProj(e,e.position,n.Mp,!!(n.who&&e===n.who),n.M);return pr?pr:{tot:e.eff==null?0:Number(e.eff),mg:Number(e.mgmt)||0}}
/* today's estimate for the whole staff against Torn's real figures (the Estimate check tile) */
function mgCheck(){const n=mgNow(),r=mgRole();if(!r||!n.who)return null;let est=0,rep=0;OV.employees.forEach(e=>{if(e===n.who||e.position===r||nhU(e))return;est+=mgBonus(mgBaseIn(e,e.position,true),n.M);rep+=Number(e.mgmt)||0});return {est,rep}}
/* the optimal roster under the plan; with no slots set yet it mirrors the current roster's shape (as the script).
   Dec 26 2026: management counted - when the plan has a manager slot, every eligible employee is tried as the manager
   (their total sets everyone's bonus) and the rest are assigned around them; the best overall arrangement wins. */
function asBuild(){const c=asCfg(),emps=OV.employees.filter(e=>!c.excluded.includes(String(e.id))),ps=asPositions();if(!emps.length||!ps.length)return null;
const any=ps.some(p=>Number(c.slots[p])>0),sl=[];
ps.forEach(p=>{let n=Number(c.slots[p]);if(!any)n=OV.employees.filter(e=>e.position===p).length;n=Math.max(0,Math.min(50,n||0));for(let i=0;i<n;i++)sl.push(p)});
if(!sl.length)return {rows:[],slotList:[],totalNow:0,totalNew:0,unassigned:[],mgNow:0,mgNew:0};
const r=mgRole(),mN=mgNow(),Mnow=mN.M,mi=r?sl.indexOf(r):-1,nowOf={};OV.employees.forEach(e=>{nowOf[String(e.id)]=mgNowTot(e,mN)});
const wOf=p=>{const w=c.usePriority?asWeight(p):1;return isNaN(w)||w<=0?1:w};
const pinAdj=(e,p,y)=>{const pin=c.pins[String(e.id)];return pin?(pin===p?y+1e6:y-1e6):y};
/* Dec 27 2026 ROLE PRIORITY = PROTECT HIGHER ROLES. User: "Secretary is currently supposed to be a higher priority than
   Mill Operator, however its suggesting that I switch my higher ranked Secretary over to Mill Operator, because of the
   slight increase of effectiveness" -> chose "Protect higher roles" judged on "Total effectiveness". Weights alone let a
   large enough gain lower down outweigh a loss higher up, so in priority mode every role except the lowest-priority one
   in the plan gets a floor per seat: today's totals of its current holders, strongest first (seat 1 = the best holder's
   total, seat 2 = the next...). A seat filled below its floor is penalised (FLOOR_PEN) so the solver only weakens the
   lowest role; a forced role (pin, 1e6) still wins. Weights still order the choices that pass. */
const FLOOR_PEN=1e4,fls={};
if(c.usePriority){const used=asOrder().filter(p=>sl.includes(p)),low=used[used.length-1];
used.forEach(p=>{if(p!==low)fls[p]=OV.employees.filter(e=>e.position===p).map(e=>nowOf[String(e.id)].tot).sort((a,b)=>b-a)})}
const seat={},slotFl=sl.map(p=>{const k=seat[p]||0;seat[p]=k+1;return fls[p]&&k<fls[p].length?fls[p][k]:null});
const flAdj=(j,tot,y)=>slotFl[j]!==null&&tot<slotFl[j]?y-FLOOR_PEN:y;
/* one assignment with manager cand (or none) fixed in slot mi */
function solve(cand){const M=cand?mgProj(cand,r,0,true,Mnow).tot:0,others=cand?emps.filter(e=>e!==cand):emps,idx=sl.map((p,k)=>k).filter(k=>!cand||k!==mi),slots=idx.map(k=>sl[k]);
const out={cand,M,score:0,rows:[]};
if(cand){const pr=mgProj(cand,r,0,true,Mnow);out.score+=flAdj(mi,pr.tot,pinAdj(cand,r,pr.tot*wOf(r)));out.rows.push({e:cand,to:r,pr})}
if(!others.length||!slots.length){others.forEach(e=>out.rows.push({e,to:null,pr:null}));return out}
const val=[],raw=[];others.forEach(e=>{const rv=[],rr=[];slots.forEach((p,q)=>{let pr=mgProj(e,p,M,false,Mnow);if(!pr)pr={tot:0,base:0,mg:0};rr.push(pr);rv.push(flAdj(idx[q],pr.tot,pinAdj(e,p,pr.tot*wOf(p))))});val.push(rv);raw.push(rr)});
const as=hungarian(val);others.forEach((e,i)=>{const j=as[i];if(j>=0){out.score+=val[i][j];out.rows.push({e,to:slots[j],pr:raw[i][j]})}else out.rows.push({e,to:null,pr:null})});return out}
let best=null;if(mi>=0){const pinned=emps.filter(e=>c.pins[String(e.id)]===r),pool=pinned.length?pinned:emps.filter(e=>!c.pins[String(e.id)]);
pool.forEach(e=>{const o=solve(e);if(!best||o.score>best.score)best=o})}
if(!best)best=solve(null);
/* Jan 1 2027 BALANCE ROLE AVERAGES. User: "I want to add a third optimization mode for the rosters. This will be based
   on all roles having a total average effectiveness. Some roles, like Mill Operator have multiple employees, so this
   would be the average of those employees, compared to the other roles. Prioritize distributing members between
   selected roles to best match effectiveness." - chose "Make averages as even as possible" (even if the total drops),
   "Tick roles to include", "Hub only". Starting from the maximum-total arrangement above (and from today's roster),
   employees are swapped between seats (or with unassigned staff) while the gap between the highest and lowest average
   of the ticked roles shrinks; a tie keeps the higher company total. Forced roles stay put; unticked roles only count
   toward the total. Every try is scored with the same management estimate (whoever sits in the manager seat sets
   everyone's bonus). Local search, so it is the best arrangement it finds - not proven optimal. */
let balInfo=null;
if(c.mode==="balance"){const inc=p=>!c.bal||c.bal.includes(p),broles=[...new Set(sl)].filter(inc);
if(broles.length>=2){const N=sl.length,pinOk=(e,j)=>{const pn=e&&c.pins[String(e.id)];return !pn||pn===sl[j]};
function evalA(A){const mg=mi>=0?A[mi]:null,M=mg?mgProj(mg,r,0,true,Mnow).tot:0,prs=A.map((e,j)=>{if(!e)return null;if(j===mi)return mgProj(e,r,0,true,Mnow)||{tot:0,base:0,mg:0};return mgProj(e,sl[j],M,false,Mnow)||{tot:0,base:0,mg:0}});
const sum={},cnt={};let tot=0;sl.forEach((p,j)=>{const v=prs[j]?prs[j].tot:0;tot+=v;sum[p]=(sum[p]||0)+v;cnt[p]=(cnt[p]||0)+1});
const av=broles.map(p=>sum[p]/cnt[p]);return {A,prs,tot,gap:Math.max(...av)-Math.min(...av),avg:broles.reduce((o,p,k)=>{o[p]=av[k];return o},{}),mg}}
const better=(a,b)=>a.gap<b.gap-1e-9||(Math.abs(a.gap-b.gap)<=1e-9&&a.tot>b.tot+1e-9);
function climb(A0){let cur=evalA(A0.slice()),extra=emps.filter(e=>!cur.A.includes(e)),imp=true,guard=0;
while(imp&&guard++<60){imp=false;
for(let i=0;i<N;i++)for(let j=i+1;j<N;j++){if(sl[i]===sl[j])continue;const a=cur.A[i],b=cur.A[j];if(!pinOk(b,i)||!pinOk(a,j))continue;const B=cur.A.slice();B[i]=b;B[j]=a;const t=evalA(B);if(better(t,cur)){cur=t;imp=true}}
for(let i=0;i<N;i++)for(let x=0;x<extra.length;x++){const a=cur.A[i],b=extra[x];if(a&&c.pins[String(a.id)])continue;if(!pinOk(b,i))continue;const B=cur.A.slice();B[i]=b;const t=evalA(B);if(better(t,cur)){extra[x]=a;extra=extra.filter(Boolean);cur=t;imp=true}}}
return cur}
const fromBest=new Array(N).fill(null),taken=new Array(N).fill(false);if(best.cand&&mi>=0){fromBest[mi]=best.cand;taken[mi]=true}
best.rows.forEach(x=>{if(!x.to||x.e===best.cand)return;for(let j=0;j<N;j++)if(!taken[j]&&sl[j]===x.to){fromBest[j]=x.e;taken[j]=true;break}});
const fromNow=new Array(N).fill(null),tk2=new Array(N).fill(false);emps.forEach(e=>{for(let j=0;j<N;j++)if(!tk2[j]&&sl[j]===e.position&&pinOk(e,j)){fromNow[j]=e;tk2[j]=true;break}});
const pinsFit=A=>emps.every(e=>{const pn=c.pins[String(e.id)];return !pn||A.some((x,j)=>x===e&&sl[j]===pn)});
let win=climb(fromBest);if(pinsFit(fromNow)){const w2=climb(fromNow);if(better(w2,win))win=w2}
const rowsB=[];win.A.forEach((e,j)=>{if(e)rowsB.push({e,to:sl[j],pr:win.prs[j]})});emps.forEach(e=>{if(!win.A.includes(e))rowsB.push({e,to:null,pr:null})});
best={cand:win.mg,rows:rowsB};
const nowAvg={};broles.forEach(p=>{const hs=OV.employees.filter(e=>e.position===p);nowAvg[p]=hs.length?hs.reduce((t,e)=>t+nowOf[String(e.id)].tot,0)/hs.length:null});
const nv=broles.map(p=>nowAvg[p]).filter(v=>v!==null);
balInfo={roles:broles.map(p=>({pos:p,seats:sl.filter(x=>x===p).length,now:nowAvg[p],nowN:OV.employees.filter(e=>e.position===p).length,after:win.avg[p]})),gapNow:nv.length>=2?Math.max(...nv)-Math.min(...nv):null,gapNew:win.gap}}
else balInfo={tooFew:true}}
const byId={};best.rows.forEach(x=>{byId[String(x.e.id)]=x});
const rows=emps.map(e=>{const x=byId[String(e.id)]||{to:null,pr:null},nt=nowOf[String(e.id)],now=nt.tot,nw=x.pr?x.pr.tot:null;
return {id:e.id,name:e.name||e.id,from:e.position||"—",to:x.to,nowEff:now,newEff:nw,delta:nw===null?null:nw-now,pinned:!!c.pins[String(e.id)],mgNow:nt.mg,mgNew:x.pr?x.pr.mg:null}});
return {rows,slotList:sl,totalNow:rows.reduce((t,r)=>t+(r.nowEff||0),0),totalNew:rows.reduce((t,r)=>t+(r.newEff===null?0:r.newEff),0),unassigned:rows.filter(r=>!r.to).map(r=>r.name),
mgRole:r,mgNow:rows.reduce((t,r)=>t+r.mgNow,0),mgNew:rows.reduce((t,r)=>t+(r.mgNew||0),0),mgr:best.cand?(best.cand.name||best.cand.id):null,mgSlots:sl.filter(p=>p===r).length,bal:balInfo}}
/* save a director's plan into their synced settings (null = reset); a viewer's changes stay on screen only */
async function asSave(plan){AS.plan=plan;
if(asViewer()){ASMSG="Trying changes: nothing is saved, and "+ME.viewing.owner_name+"'s plan stays as it is.";draw();return}
ASMSG="Saving…";draw();
try{const g=await api("settings_get");const data=g.ok&&g.data&&typeof g.data==="object"&&!Array.isArray(g.data)?g.data:{};
if(plan)data.rosterPlan=plan;else delete data.rosterPlan;
const r=await api("settings_put",{data,updated:Date.now()});ASMSG=r.ok?"Saved to the Hub. The script uses this plan when its settings sync is on.":(r.error||"Couldn't save the plan.")}
catch(e){ASMSG="Couldn't save the plan."}if(TAB==="employees")draw()}
const asPlanCopy=()=>JSON.parse(JSON.stringify(Object.assign({},asCfg(),{order:asCfg().order})));
const agoS=t=>{const s=Math.max(0,Math.floor((Date.now()-t)/1000));return s<3600?Math.max(1,Math.floor(s/60))+"m":s<86400?Math.floor(s/3600)+"h":Math.floor(s/86400)+"d"};
/* --- benchmark vs higher-rated companies --- */
const benchKey=()=>"tcd_bench_"+(CO||ownCo()||"");
function benchGet(){try{return JSON.parse(localStorage.getItem(benchKey())||"null")}catch(e){return null}}
function benchCalc(rec){if(!rec||!rec.rosters||!rec.rosters.length)return null;const mine={};OV.employees.forEach(e=>{const p=e.position||"—";mine[p]=(mine[p]||0)+1});const my=OV.employees.length;
const st={},ps={};rec.rosters.forEach(r=>{Object.keys(r.comp).forEach(p=>{ps[p]=true;st[p]=(st[p]||0)+r.comp[p]/r.count})});Object.keys(mine).forEach(p=>{ps[p]=true});const n=rec.rosters.length;
const rows=Object.keys(ps).map(p=>{const sh=(st[p]||0)/n,tr=sh*my;return {pos:p,mine:mine[p]||0,share:sh,targetRaw:tr,target:Math.round(tr)}});
let diff=my-rows.reduce((t,r)=>t+r.target,0);const ord=rows.slice().sort((a,b)=>(b.targetRaw-b.target)-(a.targetRaw-a.target));let gi=0;
while(diff!==0&&ord.length){const r=ord[gi%ord.length];if(diff>0){r.target++;diff--}else if(r.target>0){r.target--;diff++}gi++;if(gi>400)break}
rows.forEach(r=>{r.delta=r.target-r.mine});rows.sort((a,b)=>Math.abs(b.delta)-Math.abs(a.delta)||b.target-a.target);
return {rows,rosters:rec.rosters,total:rec.total||null,myCount:my,at:rec.at,changes:rec.changes||null,firstRun:!!rec.firstRun,prevAt:rec.prevAt||null}}
async function benchFetch(btn){btn.disabled=true;btn.textContent="Loading…";
/* Dec 25 2026: the benchmark is the Hub's top companies by weekly income per employee at your star and the next, within 2 staff of your size (op bench) - their staff lists are read by Refresh rankings, so this costs no Torn calls */
try{const res=await api("bench");if(!res.ok)throw new Error(res.error||"The Hub could not load the benchmark.");
const rosters=[];(res.targets||[]).forEach(t=>{const r=t.roster;if(r&&r.count)rosters.push({id:t.id,name:t.name,rating:t.rating,weekly:t.weekly,count:r.count,comp:r.comp})});
if(!rosters.length)throw new Error((res.total?"None of the "+res.total+" benchmark companies have been read yet":"No benchmark companies yet")+" - press Refresh rankings on the Rankings tab.");
const prev=benchGet(),before=benchCalc(prev),pt={};if(before)before.rows.forEach(r=>{pt[r.pos]=r.target});
const out={at:Date.now(),rosters,prevTargets:pt,prevAt:prev?prev.at:null,sampled:rosters.length,total:res.total},after=benchCalc(out),ch=[];
if(after&&before){after.rows.forEach(r=>{const w=pt[r.pos];if(w===undefined&&r.target>0)ch.push({pos:r.pos,from:0,to:r.target});else if(w!==undefined&&w!==r.target)ch.push({pos:r.pos,from:w,to:r.target})});
Object.keys(pt).forEach(p=>{if(!after.rows.some(r=>r.pos===p)&&pt[p]>0)ch.push({pos:p,from:pt[p],to:0})})}
out.changes=ch;out.firstRun=!before;try{localStorage.setItem(benchKey(),JSON.stringify(out))}catch(e){}}
catch(e){say(e.message,false)}if(TAB==="employees"||TAB==="rankings")draw()}
function benchCard(){const box=el("div","card"),b=benchCalc(benchGet());
const fb=el("button","b2",b?"Reload benchmark":"Load benchmark");fb.type="button";fb.onclick=()=>benchFetch(fb);
if(!b){box.append(el("p","dim","Compare your role mix with the top companies by weekly income per employee at your star and the next one, within 2 staff of your size."));const r=el("div","asbtns");r.append(fb);box.append(r);return box}
const diffs=b.rows.filter(r=>r.delta!==0);
if(b.firstRun){const t=el("div","tile");t.style.marginBottom="8px";t.append(el("div","k amber","Benchmark captured"),el("div","v","First fetch: "+b.rosters.length+" compan"+(b.rosters.length===1?"y":"ies")+" sampled"),el("div","s","Fetch again later to see whether the typical role mix has shifted."));box.append(t)}
else if(b.changes&&b.changes.length){const t=el("div","warn am");t.style.marginTop="0";t.style.marginBottom="8px";const d=el("div");d.append(el("b","","Composition changed since last fetch"));
const l=el("div");b.changes.forEach(c=>{const s=el("span","chg",c.pos+" "+c.from+" → ");s.append(el("b",c.to>c.from?"ok":"bad",String(c.to)));l.append(s)});d.append(l,el("div","s","Higher-rated companies are running a different mix than when you last checked."));t.append(d);box.append(t)}
else if(b.changes){const t=el("div","tile");t.style.marginBottom="8px";t.append(el("div","k ok","No change since last fetch"),el("div","v ok","Benchmark is stable"),el("div","s","The typical role mix among higher-rated companies is the same as last time"+(b.prevAt?" (checked "+agoS(b.prevAt)+" ago)":"")+"."));box.append(t)}
const nt=el("p","dim","Based on "+b.rosters.length+(b.total?" of "+b.total:"")+" compan"+(b.rosters.length===1?"y":"ies")+", scaled to your "+b.myCount+" employees. ");nt.append(el("b",diffs.length?"amber":"ok",diffs.length?diffs.length+" role"+(diffs.length===1?"":"s")+" differ.":"Your mix already matches."));box.append(nt);
const w=el("div","tw"),t=el("table");t.innerHTML="<tr><th>Position</th><th>You</th><th>Typical</th><th>Change</th></tr>";
b.rows.forEach(r=>{const tr=el("tr"),ty=el("td","",String(r.target)),c=(b.changes||[]).find(x=>x.pos===r.pos);if(c)ty.append(el("span","tag am",(c.to>c.from?"▲":"▼")+" was "+c.from));ty.append(el("span","sub",(r.share*100).toFixed(0)+"% of staff"));
const dl=el("td",r.delta>0?"ok":r.delta<0?"bad":"dim",r.delta>0?"+"+r.delta:r.delta?String(r.delta):"—");if(r.delta)dl.style.fontWeight="700";tr.append(el("td","",r.pos),el("td","",String(r.mine)),ty,dl);t.append(tr)});w.append(t);box.append(w);
/* who to move: for each surplus role, the employee who loses least by leaving it; for each shortfall, whoever gains most by taking it */
/* Dec 19 2026 fix: the Rankings tab shows this card too, where the position requirements (AS) may not be loaded yet -
   the move suggestions wait for them instead of failing (that error blanked the whole page) */
if(diffs.length&&!AS){if(!ASLOAD)asLoad();box.append(el("p","dim","Loading position requirements for the move suggestions…"))}
if(diffs.length&&AS){const sur=b.rows.filter(r=>r.delta<0),sho=b.rows.filter(r=>r.delta>0),cand=[];
/* Dec 26 2026: "Eff after" includes the estimated management bonus under the current manager; moves into or out of the
   manager role are left to Employees > Best manager (they change everyone's bonus) */
const mN=mgNow(),mR=mgRole();
sur.forEach(sp=>{if(mR&&sp.pos===mR)return;OV.employees.filter(e=>e.position===sp.pos).forEach(e=>{sho.forEach(sf=>{if(mR&&sf.pos===mR)return;const now=mR?mgNowTot(e,mN).tot:(Number(e.eff)||0),pr=mR?mgProj(e,sf.pos,mN.Mp,false,mN.M):null,to=pr?pr.tot:effInPos(e,sf.pos);if(to===null)return;cand.push({name:e.name||e.id,from:sp.pos,to:sf.pos,now,after:Math.round(to),delta:Math.round(to)-now})})})});
cand.sort((a,c)=>c.delta-a.delta);const pk=[],used={},fill={};sho.forEach(sf=>{fill[sf.pos]=sf.delta});cand.forEach(c=>{if(used[c.name]||!(fill[c.to]>0))return;used[c.name]=1;fill[c.to]--;pk.push(c)});
if(pk.length){box.append(el("p","dim","Best employees to move, ranked by effectiveness change:"));const w2=el("div","tw"),t2=el("table");t2.innerHTML="<tr><th>Employee</th><th class='hide-s l'>From</th><th class='l'>To</th><th class='hide-s'>Eff now</th><th>Eff after</th><th>Δ</th></tr>";
pk.forEach(c=>{const tr=el("tr"),nm=el("td","l",c.name);nm.append(el("span","sub show-s","from "+c.from));const dl=el("td",c.delta>0?"ok":c.delta<0?"bad":"dim",(c.delta>0?"+":"")+c.delta);dl.style.fontWeight="700";
tr.append(nm,el("td","hide-s l",c.from),el("td","amber l",c.to),el("td","hide-s",String(c.now)),el("td","",String(c.after)),dl);t2.append(tr)});w2.append(t2);box.append(w2)}}
const r=el("div","asbtns");r.style.alignItems="center";r.append(fb,el("span","dim","from "+b.rosters.map(x=>x.name).slice(0,4).join(", ")+(b.rosters.length>4?" +"+(b.rosters.length-4)+" more":"")+" · fetched "+agoS(b.at)+" ago"));box.append(r);
box.append(el("p","s","Rival work stats are usually hidden, so this compares role mix only; move suggestions are scored against your own employees' stats."));return box}
function empSwitch(){const s=el("div","seg"),vs=[["current","Current roster"],["suggested","Suggested roster"]];if(!AS||mgRole())vs.push(["manager","Best manager"]);vs.forEach(x=>{const b=el("button",EV===x[0]?"on":"",x[1]);b.type="button";
b.onclick=()=>{EV=x[0];try{localStorage.setItem("tcd_emp_view",x[0])}catch(e){}draw()};s.append(b)});return s}
function fmt1(v){return (Math.round(v*10)/10).toLocaleString("en-US",{minimumFractionDigits:1,maximumFractionDigits:1})}
function drawSuggested(){if(!AS){app.append(el("p","dim","Loading position requirements…"));if(!ASLOAD)asLoad();return}
if(AS.err){app.append(el("p","dim",AS.err));return}
const ps=asOrder();if(!ps.length){app.append(el("p","dim","No position requirements for this company type yet."));return}
const c=asCfg(),plan=asBuild(),cur={};OV.employees.forEach(e=>{cur[e.position]=(cur[e.position]||0)+1});
const L=OV.latest||{},s0=el("div","strip");s0.append(el("span","tag am",L.staff_from==="staff"?"Live reading "+T(L.staff_at):"Daily record "+(L.day?md(L.day):"")),
el("span","dim",asViewer()?"Plan: "+ME.viewing.owner_name+"'s (changes here are only tried, never saved).":AS.plan?"Plan: your synced plan.":"Plan: none saved yet. Slots follow your current roster."));app.append(s0,mgOptsBar());
if(plan&&plan.rows.length){const mv=plan.rows.filter(r=>r.to&&r.to!==r.from),gain=plan.totalNew-plan.totalNow,g=el("div","grid g4");
const nhN=nhCount(OV.employees),nhS=nhN?"incl. "+nhN+" estimate"+(nhN===1?"":"s"):"";   /* Dec 28 2026: totals include new hires' estimates, and say so */
g.append(tile("Slots configured",String(plan.slotList.length),"amber"),tile("Total eff now",(nhN?"~":"")+fmt(plan.totalNow),"",nhS),tile("Total eff suggested",(nhN?"~":"")+fmt(plan.totalNew),"ok",nhS),tile("Change",(gain>=0?"+":"")+fmt(gain),gain>=0?"ok":"bad"));app.append(g);
/* Dec 26 2026: management line ("Mgmt column + total line") - the estimated bonus total now and after, and who manages */
if(plan.mgRole){const ms=el("div","strip"),dm=plan.mgNew-plan.mgNow;ms.append(el("span","tag am","Estimate"));
const tx=el("span","dim","Management bonus "+plan.mgNow+" → ");tx.append(el("b",dm>0?"ok":dm<0?"bad":"","" +plan.mgNew),document.createTextNode(plan.mgr?" · "+plan.mgRole+": "+plan.mgr+(plan.mgSlots>1?" (only the best manager is counted)":""):" · no "+plan.mgRole+" in this plan, so no bonus"));ms.append(tx);app.append(ms)}
/* Jan 1 2027: Balance role averages - each ticked role's average now and suggested, and the gap between them */
if(plan.bal&&plan.bal.tooFew)app.append(el("p","bad","Tick at least two roles with slots to balance - until then this is the maximum-total roster."));
if(plan.bal&&plan.bal.roles){const B=plan.bal,bs=el("div","strip");bs.append(el("span","tag am","Balance"));const bt=el("span","dim","Gap between role averages "+(B.gapNow===null?"—":fmt1(B.gapNow))+" → ");bt.append(el("b",B.gapNow!==null&&B.gapNew<B.gapNow?"ok":"",fmt1(B.gapNew)),document.createTextNode(" (highest role average minus lowest)"));bs.append(bt);app.append(bs);
const bw=el("div","tw"),btb=el("table");btb.innerHTML="<tr><th class='l'>Role</th><th>Seats</th><th>Avg now</th><th>Avg suggested</th></tr>";
B.roles.slice().sort((a,b)=>b.after-a.after).forEach(x=>{const tr=el("tr");tr.append(el("td","l",x.pos),el("td","",String(x.seats)+(x.nowN!==x.seats?" (now "+x.nowN+")":"")),el("td","dim",x.now===null?"—":fmt1(x.now)),el("td","",fmt1(x.after)));btb.append(tr)});bw.append(btb);app.append(bw)}
const h=el("h2","","Assignment ");h.append(el("span","tag am",mv.length?mv.length+" move"+(mv.length===1?"":"s"):"already optimal"));app.append(h);
const w=el("div","tw"),t=el("table");t.innerHTML="<tr><th>Employee</th><th class='hide-s l'>From</th><th class='l'>To</th><th class='hide-s'>Eff now</th>"+(plan.mgRole?"<th class='hide-s'>Mgmt</th>":"")+"<th>Eff after</th><th>Δ</th></tr>";
plan.rows.slice().sort((a,b)=>(b.delta==null?-1e9:b.delta)-(a.delta==null?-1e9:a.delta)).forEach(r=>{const id=String(r.id),pin=c.pins[id]||"",moved=r.to&&r.to!==r.from,tr=el("tr");
const nm=el("td","l",r.name),isNew=nhU(OV.employees.find(e=>String(e.id)===String(r.id)));if(isNew){const tg=el("span","tag am","est.");tg.style.marginLeft="6px";nm.append(tg)}
nm.append(el("span","sub show-s","from "+r.from+(plan.mgRole&&r.mgNew!==null&&(r.mgNow||r.mgNew)?" · mgmt "+(r.mgNew===r.mgNow?r.mgNow:r.mgNow+"→"+r.mgNew):"")));
const sel=el("select",moved?"mv":"");sel.setAttribute("aria-label","Position for "+r.name);const o0=el("option","",(r.to?r.to:"unassigned")+" — auto");o0.value="";sel.append(o0);
ps.forEach(p=>{const o=el("option","","force: "+p);o.value=p;if(pin===p)o.selected=true;sel.append(o)});
sel.onchange=()=>{const pl=asPlanCopy();if(sel.value)pl.pins[id]=sel.value;else delete pl.pins[id];asSave(pl)};
const tc=el("td","l");tc.append(sel);if(pin)tc.append(el("span","tag","forced"));
const dl=el("td",(r.delta||0)>0?"ok":(r.delta||0)<0?"bad":"dim",r.delta===null?"—":(r.delta>0?"+":"")+fmt(r.delta));
const mc=el("td","hide-s "+(r.mgNew===null?"dim":r.mgNew>r.mgNow?"ok":r.mgNew<r.mgNow?"bad":"dim"),r.mgNew===null?"—":r.mgNew===r.mgNow?String(r.mgNow):r.mgNow+" → "+r.mgNew);
const nwc=el("td","hide-s",(isNew?"~":"")+fmt(r.nowEff)),afc=el("td","",r.newEff===null?"—":(isNew?"~":"")+fmt(r.newEff));if(isNew){nwc.style.cssText=afc.style.cssText="font-style:italic;color:#f0c060"}
tr.append(nm,el("td","hide-s l",r.from),tc,nwc);if(plan.mgRole)tr.append(mc);tr.append(afc,dl);t.append(tr)});w.append(t);app.append(w);
if(plan.unassigned.length)app.append(el("p","bad","Unassigned (more employees than slots): "+plan.unassigned.join(", ")))}
else app.append(el("p","dim","Set at least one role slot below to get a suggested roster."));
if(ASMSG)app.append(el("p",/^Couldn|^Those/.test(ASMSG)?"bad":"dim",ASMSG));
const cols=el("div","cols c2r");cols.style.marginTop="6px";const left=el("div"),right=el("div");
left.append(el("h2","","Benchmark vs higher-rated companies"),benchCard());
right.append(el("h2","","Optimisation mode"));const sg=el("div","seg");sg.style.flexWrap="wrap";[["max","Maximum total effectiveness"],["priority","Respect role priority"],["balance","Balance role averages"]].forEach(x=>{const b=el("button",c.mode===x[0]?"on":"",x[1]);b.type="button";
b.onclick=()=>{if(c.mode===x[0])return;const pl=asPlanCopy();pl.mode=x[0];pl.usePriority=x[0]==="priority";asSave(pl)};sg.append(b)});right.append(sg);
right.append(el("p","dim",c.mode==="priority"?"Higher roles are protected: no seat in a role above your lowest-priority one ends up weaker than today (by total effectiveness). Only the lowest role in the list can give ground; within that, roles higher up are weighted more."
:c.mode==="balance"?"The roles you tick are balanced: employees are spread so those roles' average effectiveness is as even as possible (the smallest gap between the highest and lowest role average), even if the company total drops. Unticked roles are still filled. When two arrangements are equally even, the higher total wins. Slot counts and forced roles are respected.":"Every role counts equally: the solver returns the arrangement with the highest total effectiveness. Slot counts are still respected."));
const h2=el("h2","",c.usePriority?"Role slots & priority ":"Role slots ");h2.append(el("span","dim",c.usePriority?"highest priority first":c.mode==="balance"?"tick the roles to balance":"order ignored in this mode"));right.append(h2);
const w=el("div","tw"),t=el("table");t.innerHTML="<tr><th>Position</th><th>Slots</th>"+(c.mode==="balance"?"<th>Balance</th>":"")+"</tr>";const inputs={};
ps.forEach((p,i)=>{const tr=el("tr"),pc=el("td","l");
if(c.usePriority){const mk=(lab,dir,dis)=>{const b=el("button","b5 ord",lab);b.type="button";b.disabled=dis;b.setAttribute("aria-label",(dir<0?"Move up: ":"Move down: ")+p);
b.onclick=()=>{const o=asOrder(),k=o.indexOf(p);o.splice(k,1);o.splice(k+dir,0,p);const pl=asPlanCopy();pl.order=o;asSave(pl)};return b};
pc.append(mk("▲",-1,i===0),mk("▼",1,i===ps.length-1),el("span","tag am","#"+(i+1)),document.createTextNode(" "))}
pc.append(document.createTextNode(p));pc.append(el("span","sub","now: "+(cur[p]||0)+(c.usePriority?" · weight ×"+asWeight(p).toFixed(1):"")));
const planned=c.slots[p],val=planned===undefined||planned===""?(cur[p]||0):planned,inp=el("input","slot");inp.type="number";inp.min="0";inp.max="50";inp.value=String(val);inp.setAttribute("aria-label","Slots: "+p);inputs[p]=inp;
const sc=el("td");sc.append(inp);tr.append(pc,sc);
/* Jan 1 2027: Balance role averages - a tick per role (all ticked until you change one) */
if(c.mode==="balance"){const bc=el("td"),cb=el("input");cb.type="checkbox";cb.checked=!c.bal||c.bal.includes(p);cb.setAttribute("aria-label","Balance "+p);cb.style.cssText="width:20px;height:20px;accent-color:#f0a020";
cb.onchange=()=>{const pl=asPlanCopy(),all=ps.slice();let b2=pl.bal?pl.bal.slice():all;if(cb.checked){if(!b2.includes(p))b2.push(p)}else b2=b2.filter(x=>x!==p);pl.bal=b2;asSave(pl)};bc.append(cb);tr.append(bc)}
t.append(tr)});w.append(t);right.append(w);
const bt=el("div","asbtns"),ap=el("button","b1","Apply slots"),mi=el("button","b5","Match current roster"),rs=el("button","b3","Reset plan");[ap,mi,rs].forEach(b=>{b.type="button"});
ap.onclick=()=>{const pl=asPlanCopy();ps.forEach(p=>{pl.slots[p]=Math.max(0,Number(inputs[p].value)||0)});asSave(pl)};
mi.onclick=()=>{const pl=asPlanCopy();pl.slots={};ps.forEach(p=>{pl.slots[p]=cur[p]||0});asSave(pl)};
rs.onclick=()=>{if(!confirm("Reset the roster plan (slots, priority order, forced roles)?"))return;asSave(null)};
bt.append(ap,mi,rs);right.append(bt);cols.append(right,left);app.append(cols);
app.append(el("p","s",(c.mode==="balance"?"Balance role averages starts from the maximum-total arrangement (solved exactly, Hungarian algorithm) and swaps employees between seats until the ticked roles' averages are as even as it can find - a search, so it is the best it found, not a proven best.":"Assignment is solved exactly (Hungarian algorithm) for maximum total effectiveness under your plan.")+" Set a role in the To column to force that employee; leave it on auto to let the solver choose."+(mgRole()?" Management is estimated: each employee tried as "+mgRole()+" sets everyone's bonus (max 30 each, from their base effectiveness and the manager's total), and the best arrangement wins. Staying put under the same manager keeps Torn's own figure.":"")+" Planning options: "+(MGO.clean?"addiction and inactivity ignored":"addiction and inactivity counted")+", "+(MGO.settle?"everyone at full settled-in":"settled-in as it is today")+" - Eff now uses the same options, so Change is only what the moves do."))}
/* BEST MANAGER (Dec 26 2026). User: "Enable this equation into the script and HUB as a "Best Manager" selection, along
   with the amount of estimated management points they would add. Show examples of this." - approved layout: a third
   Employees view; tiles (manager now, best manager, Estimate check: "Keep it"); one row per employee tried as the
   manager - they swap roles with the current manager, everyone else keeps their role; columns As manager (their own
   total in the manager role), Mgmt pts (the estimated bonus they'd give everyone else), Company eff, vs now; sorted by
   company total ("Company total"), click a heading to sort; tap a row for who gains what. Uses the MANAGEMENT ESTIMATE
   above; no Torn calls. */
let BMS={k:"tot",d:-1},BMO=null;
function bmScen(c,cur,Mnow){const r=mgRole();if(mgBaseIn(c,r)===null)return null;const M=mgProj(c,r,0,true,Mnow).tot;let tot=0,mg=0;const per=[];
OV.employees.forEach(e=>{const p=e===c?r:(cur&&e===cur&&cur!==c)?c.position:e.position;let pr=e===c?mgProj(c,r,0,true,Mnow):mgProj(e,p,M,false,Mnow);
if(!pr)pr={tot:Number(e.eff)||0,mg:Number(e.mgmt)||0};tot+=pr.tot;if(e!==c)mg+=pr.mg;per.push({e,p,tot:pr.tot,mg:pr.mg})});
return {c,M,tot,mg,per,swapTo:cur&&cur!==c?c.position:null}}
function drawBestManager(){if(!AS){app.append(el("p","dim","Loading position requirements…"));if(!ASLOAD)asLoad();return}
if(AS.err){app.append(el("p","dim",AS.err));return}
const r=mgRole();if(!r){app.append(el("p","dim","This company type has no manager role, so there's no management bonus."));return}
const n=mgNow(),cur=n.who,base=OV.employees.reduce((t,e)=>t+mgNowTot(e,n).tot,0),sg=v=>v>0?"+"+v:v<0?"−"+(-v):"0";
const sc=OV.employees.map(e=>bmScen(e,cur,n.M)).filter(Boolean);if(!sc.length){app.append(el("p","dim","No employee data to compare yet."));return}
const best=sc.slice().sort((a,b)=>b.tot-a.tot)[0],next=sc.filter(x=>x!==best).sort((a,b)=>b.tot-a.tot)[0],now=cur?sc.find(x=>x.c===cur):null,chk=mgCheck();
const L=OV.latest||{},s0=el("div","strip");s0.append(el("span","tag am","Estimate"),el("span","dim","from the "+(L.staff_from==="staff"?"live reading "+T(L.staff_at):"daily record "+(L.day?md(L.day):""))+" · "+(cur?"each candidate swaps roles with "+(cur.name||cur.id)+", everyone else keeps their role.":"no "+r+" today: each candidate moves into the role, everyone else stays.")+(nhCount(OV.employees)?" Includes "+nhCount(OV.employees)+" new hire estimate"+(nhCount(OV.employees)===1?"":"s")+" (est.).":"")));app.append(s0,mgOptsBar());
const g=el("div","grid g3");
g.append(tile(r+" now",cur?String(cur.name||cur.id):"None","",cur?"adds "+(now?now.mg:0)+" management points":"no management bonus today"),
tile("Best manager",String(best.c.name||best.c.id),"ok",best.c===cur?(next?"keep · next best "+(next.c.name||next.c.id)+" "+sg(next.tot-base):"keep"):sg(best.tot-base)+" company eff"),
chk?tile("Estimate check",chk.est+(chk.est===chk.rep?" = ":" vs ")+"Torn "+chk.rep,chk.est===chk.rep?"":"amber",chk.est===chk.rep?"today's bonuses match":"off by "+Math.abs(chk.est-chk.rep)+" today - treat estimates with care"):tile("Estimate check","—","","needs a current "+r));app.append(g);
const key={name:x=>String(x.c.name||x.c.id).toLowerCase(),role:x=>String(x.c.position||"").toLowerCase(),M:x=>x.M,mg:x=>x.mg,tot:x=>x.tot,d:x=>x.tot-base},ac=key[BMS.k]||key.tot;
sc.sort((a,b)=>{const x=ac(a),y=ac(b);return x<y?-BMS.d:x>y?BMS.d:0});
const w=el("div","tw");w.style.marginTop="12px";const t=el("table"),hr=el("tr");
[["name","Candidate","l"],["role","Role now","l hide-s"],["M","As manager","hide-s"],["mg","Mgmt pts",""],["tot","Company eff",""],["d","vs now",""]].forEach(h=>{const th=el("th",h[2],h[1]+(BMS.k===h[0]?(BMS.d<0?" ▼":" ▲"):""));th.style.cursor="pointer";if(BMS.k===h[0])th.style.color="#f0c060";
th.onclick=()=>{if(BMS.k===h[0])BMS.d=-BMS.d;else BMS={k:h[0],d:h[0]==="name"||h[0]==="role"?1:-1};draw()};hr.append(th)});t.append(hr);
sc.forEach(x=>{const nm=String(x.c.name||x.c.id),open=BMO===nm,tr=el("tr"),d=x.tot-base;tr.style.cursor="pointer";if(open)tr.style.background="#2a2414";
const c0=el("td","l");c0.append(el("b","",nm));if(nhU(x.c)){const ne=el("span","tag am","est.");ne.style.marginLeft="6px";c0.append(ne)}if(x.c===cur)c0.append(el("span","tag","now"));if(x===best){const b2=el("span","tag ok","best");b2.style.marginLeft="6px";c0.append(b2)}
c0.append(el("span","sub show-s",(x.c.position||"—")+" · "+x.M+" as mgr"));
tr.append(c0,el("td","l dim hide-s",x.c.position||"—"),el("td","hide-s",String(x.M)),el("td","amber","+"+x.mg),el("td","",fmt(x.tot)),el("td",d>0?"ok":d<0?"bad":"dim",d===0?"—":sg(d)));
tr.onclick=()=>{BMO=open?null:nm;draw()};t.append(tr);
if(open){const dt=el("tr"),td=el("td","l");td.colSpan=6;td.style.cssText="white-space:normal;color:#c8c8d0;background:#221d14";
if(x.swapTo){const mv=el("div","",(cur.name||cur.id)+" would move to ");mv.append(el("b","",x.swapTo));const cp=x.per.find(q=>q.e===cur);mv.append(document.createTextNode(" ("+(cp?cp.tot:"—")+" eff)."));mv.style.marginBottom="6px";td.append(mv)}
td.append(el("div","dim","Estimated management points each employee gets:"));const gr=el("div");gr.style.cssText="display:grid;grid-template-columns:repeat(auto-fill,minmax(132px,1fr));gap:2px 12px;margin-top:4px";
x.per.filter(q=>q.e!==x.c).sort((a,b)=>b.mg-a.mg).forEach(q=>{const sp=el("span","",String(q.e.name||q.e.id)+" "),v=el("b","",q.mg?"+"+q.mg:"0");v.style.cssText="float:right;color:"+(q.mg?"#f0c060":"#5a5a64");sp.append(v);gr.append(sp)});td.append(gr);dt.append(td);t.append(dt)}});
w.append(t);app.append(w);
app.append(el("p","dim","As manager = their effectiveness in the "+r+" role. Mgmt pts = the management bonus they'd give everyone else (max 30 each): CEIL(0.239% × manager's total × (125 − base)), base = working stats + settled in + merits + education. Fitted on FAFO Mining Corp's stored days (121 of 123 exact); the Estimate check shows whether it still matches Torn for this company."))}
/* VALUE WATCH removed Dec 25 2026 - user: "Remove value watch. This isnt necessary anymore." (was Employees › Value watch,
   op valuewatch, the 15-minute secretary reads) */
function drawEmployees(){app.append(empSwitch());if(EV==="suggested"){drawSuggested();return}if(EV==="manager"){drawBestManager();return}
const L=OV.latest||{};const s=el("div","strip");
s.append(el("span","tag am",L.staff_from==="staff"?"Live reading "+T(L.staff_at):"Daily record "+(L.day?md(L.day):"")),el("span","dim",(L.trains_left==null?"":L.trains_left+" trains left · ")+"working stats and effectiveness as Torn showed them then."));app.append(s);
const w=el("div","tw"),t=el("table");t.innerHTML="<tr><th>Employee</th><th>Position</th><th>Eff</th><th class='hide-s'>Manual</th><th class='hide-s'>Intelligence</th><th class='hide-s'>Endurance</th><th>Wage</th><th class='hide-s'>Days</th><th class='hide-s'>Addiction</th><th class='hide-s'>Inactivity</th></tr>";
/* Dec 28 2026: new hires Torn hasn't reported yet show an estimate ("~58", New · est.) - needs the position requirements */
const anyNew=OV.employees.some(nhU);if(anyNew&&!AS&&!ASLOAD)asLoad();
const effOf=e=>{if(!nhU(e))return e.eff||0;const x=AS?nhReal(e):null;return x?x.tot:0};
OV.employees.slice().sort((a,b)=>effOf(b)-effOf(a)).forEach(e=>{const tr=el("tr"),nw=nhU(e),x=nw&&AS?nhReal(e):null,ef=el("td","",nw?(x?"~"+x.tot:"…"):e.eff==null?"—":String(e.eff));
if(nw){ef.style.color="#f0c060";ef.style.fontStyle="italic";if(x)ef.title="Estimate until Torn's first update: working stats "+x.ws+" + education "+x.edu+" + management ~"+x.mg+(x.mgr?" (from "+x.mgr+")":"")+"; merits and addiction unknown (0)"}else ef.style.color=effCol(e.eff);ef.style.fontWeight="700";
const neg=v=>{const c=el("td","hide-s",v?String(v):"0");if(v)c.className="hide-s bad";return c};
const nc=el("td","",e.name);if(nw){const tg=el("span","tag am","New · est.");tg.style.marginLeft="6px";nc.append(tg);if(x)nc.append(el("span","sub","stats "+x.ws+" · edu "+x.edu+" · mgmt ~"+x.mg+" · merits / addiction not known yet"))}
tr.append(nc,el("td","dim",e.position),ef,el("td","hide-s",fmt(e.man)),el("td","hide-s",fmt(e.int)),el("td","hide-s",fmt(e.end)),el("td","",ms(e.wage)),el("td","hide-s",fmt(e.days)),neg(e.addiction),neg(e.inactivity));t.append(tr)});
w.append(t);app.append(w);
const wt=OV.employees.reduce((a,e)=>a+(e.wage||0),0);app.append(el("p","dim",OV.employees.length+" employees · wages "+money(wt)+" a day. Wage changes count from the next daily report."+(anyNew?" New · est. = Torn hasn't reported that employee's effectiveness yet; the estimate is working stats from the equation + your education + the estimated management bonus (settled-in 0; merits and addiction unknown). Torn's numbers replace it at the next update.":"")));
/* Dec 25 2026: role composition moved here from Rankings (user: "Move to Employees tab.") */
const rh=el("h2","","Role composition ");rh.append(el("span","dim","companies just above you"));app.append(rh,benchCard())}
function drawCollection(){const m=ME.me,V=ME.viewing,c=V?{id:V.company_id}:m.company,on=V?!(ME.warning&&(ME.warning.kind==="key"||ME.warning.kind==="level")):m.key.state==="ok",nr=nextRun(),L=(OV&&OV.latest)||{};
const hg=el("div","grid g3");hg.append(tile("Today's record",ME.today_captured?"Collected":"Not yet",ME.today_captured?"ok":"amber",ME.today_captured?T(ME.today_captured)+(ME.today_source&&SRC[ME.today_source]?" · "+SRC[ME.today_source]:""):"report day "+ME.day),
tile("Live reading",ME.today_staff_at?"Last "+T(ME.today_staff_at):"Hourly","",ME.today_trains_left==null?"":ME.today_trains_left+" trains left"),
tile("Next daily read",on?nr.in:"Paused",on?"":"bad",on?nr.at+" TCT":"no usable key"));app.append(hg);
app.append(el("p","dim","The Hub reads your company from 18:05 TCT every 5 minutes until Torn has processed the day (by 19:00). After that it keeps an hourly backup of your company - skipped when your script has sent a newer reading. Each day's record stays as it was; changes show in the next one. Rankings come from Torn's midnight company list; the director's Refresh rankings reads the newest figures."));
if((V||m.director)&&c&&on){const pb=el("button","b2","Update HUB");pb.type="button";const pn=el("p","dim","");const wait=ME.pull_ready_in||0;
const idle=ME.today_captured?"Today's record is stored; this updates your employees and trains from Torn now. Once a minute.":"Reads today's report from Torn now. Once a minute.";
pn.textContent=wait>0?"Available again in "+Math.max(1,Math.ceil(wait/1000))+" s.":idle;if(wait>0){pb.disabled=true;setTimeout(()=>{pb.disabled=false;pn.textContent=idle},wait+300)}   /* Dec 19 2026: 1-minute cooldown, the button comes back by itself */
pb.onclick=()=>pull(pb);app.append(pb,pn)}
app.append(el("h2","","Collection log"),logRows(60))}
async function pull(pb){pb.disabled=true;const old=pb.textContent;pb.textContent="Updating…";const r=await api("pull",{});
if(r.ok){const res=r.result||{};const ok=res.company==="done"||res.staff==="done"||res.staff==="day";say(res.company==="done"||res.staff==="day"?"Today's record is stored.":res.staff==="done"?"Live reading updated.":res.company==="notyet"?"Torn is still showing yesterday's figures. Try again in a few minutes.":(res.company||res.staff||"").startsWith("fail")?"Torn didn't answer: "+(res.company||res.staff).slice(6):"Nothing new.",ok);load()}
else{say(r.retry_in?"Update HUB can be used again in "+Math.max(1,Math.ceil(r.retry_in/1000))+" s.":(r.error||"Could not update."),false);pb.textContent=old;pb.disabled=false}}
function drawAccount(){const m=ME.me,c=m.company,d=DATA;const col=el("div","narrowcol");app.append(col);
// a shared viewer (no company of their own): who they are, what is shared with them, log out
if(m.key.state==="viewer"||!m.director){col.append(el("h2","","Logged in as"));const card=el("div","card"),who=el("div","who"),nm=el("div");const b=el("b","",m.name+" ");b.append(el("span","id","["+m.id+"]"));
nm.append(b,el("div","dim","Viewing companies shared with you"));who.append(nm,el("span","badge","Viewer"));card.append(who,el("p","dim","Your key was used once to confirm who you are. It isn't stored on the Hub and nothing is read from Torn with it."));col.append(card);
drawSharedWithMe(col);col.append(el("h2","","Log out"));const g=el("div","card stack");const lo=el("button","b2 full","Log out");lo.type="button";
lo.onclick=async()=>{lo.disabled=true;const r=await api("logout");if(r.ok)location.href="/signin?out=1";else{say(r.error||"Could not log out.",false);lo.disabled=false}};g.append(lo,el("p","dim","Signs you out everywhere. You can sign in again at any time."));col.append(g);return}
// --- Logged in as ---
col.append(el("h2","","Logged in as"));
const card=el("div","card"),who=el("div","who"),nm=el("div");const b=el("b","",m.name+" ");b.append(el("span","id","["+m.id+"]"));nm.append(b,el("div","dim",c?c.name:"No company on record"));
who.append(nm);if(c)who.append(el("span","badge",m.director?"Director":"Employee"));card.append(who);
const g=el("div","grid");g.append(cell("Signed in since",DT(m.since)),cell("Stored key",m.key.state==="ok"?"Working":m.key.state==="bad"?"Rejected by Torn":"Removed",m.key.state==="ok"?"ok":"bad"),
cell("Key access",({1:"Public",2:"Minimal",3:"Limited",4:"Full"})[m.key.level]||"Unknown"));card.append(g);
if(m.key.state==="bad")card.append(el("p","bad","Torn refused your stored key"+(m.key.error?" ("+m.key.error+")":"")+". Collection is paused - sign in again with a working key."));
if(m.director&&m.key.level&&m.key.level<3)card.append(el("p","bad","This key is below Limited Access, so your company can't be read. Sign in again with a Limited Access key."));
card.append(el("p","dim","Your key is stored encrypted on the Hub and used only by its timed reads and Update HUB."));
if(m.key.state!=="ok"){const si=el("button","b1 full","Sign in again");si.type="button";si.onclick=()=>location.href="/signin";card.append(si)}
col.append(card);
// --- SHARING (Dec 14 2026): your company with named players, read-only, until you stop sharing it ---
if(SHARES)drawSharing(col);
if((SELF.shared||[]).length)drawSharedWithMe(col);
// --- shared ---
col.append(el("h2","","Shared data"));
const sh=el("div","card"),sg=el("div","grid two");sg.append(cell("Companies of your type",d.field.companies===null?"—":String(d.field.companies)),cell("Days captured",String(d.field.days)));
sh.append(sg,el("p","dim","The daily list of companies of your type is public Torn data. It is shared with other signed-in players of the same company type and isn't tied to you, so it is not removed when you delete your data."));col.append(sh);
// --- data and log out: the four actions grouped and stacked at the bottom (user, Dec 6 2026: "Log Out should have 3
// separate options. Stack these options ontop of eachother at the bottom of the page so that they're grouped together,
// with the 'Delete my companies data' button.") ---
col.append(el("h2","","Data and log out"));
const grp=el("div","card stack");
const act=(cls,label,note,fn,off)=>{const bt=el("button",cls+" full",label);bt.type="button";if(off)bt.disabled=true;bt.onclick=()=>fn(bt);grp.append(bt,el("p","dim",note))};
// DOWNLOAD MY DATA (user approved, Dec 6 2026) - one JSON file of every stored day, saved on this device
if(m.director&&c)act("b5","Download my data","Saves every stored day for "+c.name+" as one JSON file on this device.",async bt=>{bt.disabled=true;
try{const r=await api("export");if(!r.ok){say(r.error||"Could not download.",false);return}
const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([JSON.stringify(r,null,1)],{type:"application/json"}));
a.download="torn-company-director-"+c.id+"-"+new Date().toISOString().slice(0,10)+".json";document.body.append(a);a.click();a.remove();
setTimeout(()=>URL.revokeObjectURL(a.href),5000);say("Downloaded "+r.days.length+" stored day"+(r.days.length===1?"":"s")+".",true)}finally{bt.disabled=false}},!d.days.length);
if(m.director&&c)act("b3","Delete my company's data","Deletes every stored day for "+c.name+", including imported days, and its collection log. You stay signed in and collection continues from the next run.",async bt=>{
if(!confirm("Delete all "+d.days.length+" stored days for "+c.name+"? This cannot be undone. You stay signed in and collection continues from the next run."))return;bt.disabled=true;
const r=await api("delete_data");if(r.ok){say("All stored days deleted.",true);load()}else{say(r.error||"Could not delete.",false);bt.disabled=false}},!d.days.length);
act("b2","Logout - Continue Collection","Signs this browser out. Your key stays on the Hub and daily collection continues.",async bt=>{
bt.disabled=true;const r=await api("signout");if(r.ok)location.href="/signin?bye=1";else{say(r.error||"Could not log out.",false);bt.disabled=false}});
act("b2","Logout - Stop Collection","Removes your stored key and signs you out everywhere, so daily collection stops. Your stored days are kept for when you sign in again.",async bt=>{
if(!confirm("Log out and stop collection? Your stored key is removed and the Hub stops recording your company. Your stored days are kept."))return;
bt.disabled=true;const r=await api("logout");if(r.ok)location.href="/signin?out=1";else{say(r.error||"Could not log out.",false);bt.disabled=false}});
act("b4","Logout - Stop Collection & Delete Data",m.director&&c?"Removes your stored key, every stored day for "+c.name+", its collection log and any synced settings, and signs you out everywhere. This cannot be undone.":"Removes your stored key and signs you out everywhere. This cannot be undone.",()=>{
const ul=$("vl");ul.textContent="";ul.append(el("li","","Your stored Torn API key"));
if(m.director&&c)ul.append(el("li","",(d.days.length?"All "+d.days.length+" stored day"+(d.days.length===1?"":"s"):"Any stored days")+" for "+c.name+" and its collection log"));
if(ME.settings_updated)ul.append(el("li","","Your synced settings (position requirements, roster plan, wage rules)"));
ul.append(el("li","","Daily collection with your key stops"));$("vc").value="";$("vy").disabled=true;$("veil").style.display="flex";$("vc").focus()});
col.append(grp)}
function drawSharing(col){col.append(el("h2","","Sharing"));const card=el("div","card");
card.append(el("p","dim","Share "+ME.me.company.name+" with a player: they sign in here or in the script with their own key and see everything on the Hub for it, read-only (no download). Their key isn't stored. It lasts until you stop sharing."));
const row=el("div","two-btn");row.style.alignItems="stretch";const inp=el("input");inp.id="shpid";inp.inputMode="numeric";inp.placeholder="Player ID, e.g. 1234567";inp.setAttribute("aria-label","Player ID to share with");inp.style.margin="0";inp.style.flex="1";
const add=el("button","b2","Share");add.type="button";add.style.flex="none";add.style.width="auto";add.style.padding="0 18px";
add.onclick=async()=>{const v=inp.value.replace(/\D/g,"");if(!v){say("Enter the player's Torn ID.",false);return}add.disabled=true;const r=await api("share_add",{pid:Number(v)});add.disabled=false;
if(r.ok){SHARES=r;say("Shared with "+r.shares[r.shares.length-1].name+".",true);draw()}else say(r.error||"Could not share.",false)};
row.append(inp,add);card.append(row);
const list=el("div","rows");list.style.marginTop="10px";if(!SHARES.shares.length)list.append(el("div","row dim","Not shared with anyone."));
SHARES.shares.forEach(x=>{const r=el("div","row"),mm=el("div","m"),nb=el("b","",x.name+" ");nb.append(el("span","id","["+x.pid+"]"));
mm.append(nb,el("div","s","Since "+DT(x.since)+" · "+(x.last_view?"last looked "+DT(x.last_view)+", "+T(x.last_view):"hasn't looked yet")));
const rv=el("button","b5","Stop sharing");rv.type="button";rv.style.width="auto";rv.style.padding="0 12px";
rv.onclick=async()=>{if(!confirm("Stop sharing "+ME.me.company.name+" with "+x.name+"? They lose access straight away."))return;rv.disabled=true;const q=await api("share_remove",{pid:x.pid});if(q.ok){SHARES=q;say("Stopped sharing with "+x.name+".",true);draw()}else{say(q.error||"Could not stop sharing.",false);rv.disabled=false}};
r.append(mm,rv);list.append(r)});card.append(list);
card.append(el("p","s",SHARES.shares.length+" of "+SHARES.max+" players."));col.append(card)}
function drawSharedWithMe(col){const sh=SELF.shared||[];col.append(el("h2","","Shared with you"));const list=el("div","rows");if(!sh.length)list.append(el("div","row dim","Nothing is shared with you."));
sh.forEach(x=>{const r=el("div","row"),mm=el("div","m");mm.append(el("b","",x.company_name),el("div","s","by "+x.owner_name+" · since "+DT(x.since)));const vb=el("button","b5",CO===x.company_id?"Viewing":"View");vb.type="button";vb.style.width="auto";vb.style.padding="0 12px";if(CO===x.company_id)vb.disabled=true;vb.onclick=()=>setCo(x.company_id);r.append(mm,vb);list.append(r)});col.append(list)}
$("vc").addEventListener("input",()=>{$("vy").disabled=$("vc").value.trim()!=="DELETE"});
$("vn").onclick=()=>{$("veil").style.display="none"};
$("vy").onclick=async()=>{$("vy").disabled=true;try{const r=await api("logout_delete",{confirm:"DELETE"});if(r.ok)location.href="/signin?gone=1";else{$("veil").style.display="none";say(r.error||"Could not delete.",false)}}catch(e){$("veil").style.display="none"}};
document.addEventListener("keydown",e=>{if(e.key==="Escape")$("veil").style.display="none"});
load();
</script></body></html>`;

// =====================================================================================================
// SIGN-IN PAGE (GET /signin) - one self-contained page, no external files. It says plainly what is stored and
// how the key is used (Torn asks tools that keep a key to tell the player), posts the key to /login and shows
// who Torn says they are. The session it gets back is not kept by this page - the userscript signs in itself.
// =====================================================================================================
const SIGNIN_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Torn Company Director Hub</title>
<style>
body{margin:0;background:#17171b;color:#e8e8ea;font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:460px;margin:0 auto;padding:24px 16px}
h1{font-size:20px;margin:0 0 4px;color:#f0a020}
p{margin:8px 0}.dim{color:#a6a6b0;font-size:12.5px}
label{display:block;font-size:12.5px;color:#a6a6b0;margin:16px 0 4px}
input{width:100%;box-sizing:border-box;height:44px;background:#0e0e12;border:1px solid #3a3a44;border-radius:8px;color:#e8e8ea;font:15px system-ui,sans-serif;padding:0 12px}
button{margin-top:12px;width:100%;height:44px;border:none;border-radius:8px;background:#f0a020;color:#141418;font:700 15px system-ui,sans-serif;cursor:pointer}
button:disabled{opacity:.5;cursor:default}
table{width:100%;border-collapse:collapse;margin:14px 0;font-size:12.5px}
td{border:1px solid #2a2a31;padding:6px 8px;vertical-align:top}td:first-child{color:#a6a6b0;width:38%}
#out{margin-top:14px;padding:10px 12px;border-radius:8px;background:#0e0e12;border:1px solid #2a2a31;display:none}
#out.ok{border-color:#4ade80}#out.bad{border-color:#f87171}
</style></head><body><main>
<h1>Torn Company Director Hub</h1>
<p class="dim">Records your company every day from 18:05 Torn time, whether or not you have Torn open.</p>
<table>
<tr><td>Data storage</td><td>Your API key, encrypted. Your company's daily record. The public list of companies of your type.</td></tr>
<tr><td>Data sharing</td><td>Your company's record: only your company's director, and players they share it with. The public company list: signed-in players with the same company type.</td></tr>
<tr><td>Purpose of use</td><td>Daily company history and star-rating tracking.</td></tr>
<tr><td>Key storage</td><td>Stored encrypted on this Hub, used only by its daily timer. Never shown again or sent anywhere but Torn. You can remove it at any time.</td></tr>
<tr><td>Key access level</td><td>Limited Access (a director's company data needs it).</td></tr>
<tr><td>Who can sign in</td><td>Any player. Directors' companies are recorded; other players see only companies a director has shared with them, and their key is only checked, not stored.</td></tr>
</table>
<form id="f"><label for="k">Torn API key</label>
<input id="k" name="key" type="password" autocomplete="off" maxlength="16" required>
<button id="b" type="submit">Sign in</button></form>
<div id="out" role="status"></div>
</main><script>
const f=document.getElementById("f"),b=document.getElementById("b"),o=document.getElementById("out");
const show=(t,ok)=>{o.textContent=t;o.className=ok?"ok":"bad";o.style.display="block"};
if(/[?&]bye=1/.test(location.search))show("Logged out of this browser. Your key is still on the Hub and daily collection continues.",true);
if(/[?&]out=1/.test(location.search))show("Logged out. Your stored key was removed and daily collection has stopped. Your stored days are kept.",true);
if(/[?&]gone=1/.test(location.search))show("Logged out. Your stored key and your company's stored days were deleted.",true);
f.addEventListener("submit",async e=>{e.preventDefault();b.disabled=true;
try{const r=await fetch("/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({key:document.getElementById("k").value.trim()})});
const d=await r.json();
if(!d.ok)show(d.error||"Sign-in failed.",false);
else{const m=d.me,c=m.company;document.getElementById("k").value="";
show("Signed in as "+m.name+" ["+m.id+"]. "+(c?(m.director?"Director of ":"Employee of ")+c.name+". ":"No company on record. ")+
(m.director?"Today's record is being collected now, and then every day from 18:05 Torn time.":"The Hub records a company through its director's key.")+
(m.director&&m.key.level&&m.key.level<3?" This key is below Limited Access, so the company read will fail - sign in again with a Limited Access key.":"")+" Opening your account…",true);
setTimeout(()=>{location.href="/"},1200)}}
catch(x){show("Couldn't reach the Hub - try again.",false)}b.disabled=false});
</script></body></html>`;

// MANUAL HOURLY RUN - user, Dec 17 2026: "Trigger the hourly run manually." POST /run/snapshot runs pullSnapshot
// now, exactly as the :00 timer does (same key choice, same log line). Only the "Snapshot now" GitHub Action calls
// it: it sends the TCD_SECRET repository secret as a bearer token (compared as SHA-256 digests). Anyone else gets
// "Not found". The answer holds only the run's outcome line - never a key.
async function runSnapshotNow(env, req) {
  const want = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode("Bearer " + env.TCD_SECRET)));
  const got = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(req.headers.get("Authorization") || "")));
  let diff = 0; for (let i = 0; i < want.length; i++) diff |= want[i] ^ got[i];
  if (diff) return fail("Not found.", 404);
  const result = await pullSnapshot(env);
  const last = await env.DB.prepare("SELECT note FROM run_log WHERE kind = 'snapshot' ORDER BY id DESC LIMIT 1").first();
  return json({ok: !String(result).startsWith("fail"), result, log: last ? last.note : null});
}

// ---------------------------------------------------------------------------------------------------------------
// 🗂 FACTION RECRUITS - read-only link for the Heart Breakers faction Hub (Dec 28 2026). User: "Can I use the same
// user/snapshot data from the Company Console Script HUB as the recruitment tool database? I don't want to re-pull
// this data if I can use the already-saved data. This only needs to be available on the HUB." Chose the private link
// between the two Hubs; filters: no faction, level range, account age range, donator ("we can add more later"); no
// extra snapshot columns kept.
// The faction Hub's Worker (hb-gate, same Cloudflare account) reaches this class through a service binding with
// entrypoint = "FactionRecruits". A named entrypoint has no URL of its own - nothing on the internet can call it, only
// Workers in this account that are bound to it. It answers ONE thing: a page of recruit_pool (the daily Torn
// user/snapshot this Hub already saves). No Torn call, no write, nothing from users / keys / companies.
// players(f): f = {noFaction, donator, exceptFaction, levelMin, levelMax, ageMinDays, ageMaxDays, sort: level|age|name,
//   dir: asc|desc, offset, limit (<= 50), skip: [player ids to leave out, <= 20000]}
//   -> {day, pool, total, offset, act_of, act_max, rows: [{id, name, level, signed_up, faction, donator, company, spouse, active}]}
// Dec 28 2026 (user: "Activity can be updated from snapshot records, if available"): active = the player's active days
// (time played went up) over the last act_of days - the same count as this Hub's own Recruitment list (op recruits);
// null until the first files with time played are in.
// ---------------------------------------------------------------------------------------------------------------
export class FactionRecruits extends WorkerEntrypoint {
  async players(f) {
    f = f && typeof f === "object" ? f : {};
    const env = this.env;
    const meta = await env.DB.prepare("SELECT v FROM kv WHERE k = 'usnap:day'").first(), latest = meta ? meta.v : "";
    if (!latest) return {day: null, pool: 0, total: 0, offset: 0, rows: []};
    const cl = (v, lo, hi, d) => { const n = Math.round(Number(v)); return v === "" || v === null || v === undefined || isNaN(n) ? d : Math.max(lo, Math.min(hi, n)); };
    const lvMin = cl(f.levelMin, 1, 100, 1), lvMax = cl(f.levelMax, 1, 100, 100);
    const ageMin = cl(f.ageMinDays, 0, 100000, 0), ageMax = cl(f.ageMaxDays, 0, 100000, 100000);
    const nowS = Math.floor(Date.now() / 1000);
    const where = ["day = ?", "level BETWEEN ? AND ?", "signed_up BETWEEN ? AND ?"];
    const args = [latest, Math.min(lvMin, lvMax), Math.max(lvMin, lvMax), nowS - Math.max(ageMin, ageMax) * 86400 - 86399, nowS - Math.min(ageMin, ageMax) * 86400];
    if (f.noFaction === true) where.push("COALESCE(faction, 0) = 0");
    const exF = cl(f.exceptFaction, 0, 1e9, 0); if (exF) { where.push("COALESCE(faction, 0) <> ?"); args.push(exF); }
    if (f.donator === true) where.push("COALESCE(donator, 0) <> 0");
    // (Dec 28 2026) up to 20000 - the faction Hub's hidden / don't-contact players must stay hidden as that list grows
    const skip = Array.isArray(f.skip) ? f.skip.map(Number).filter(n => Number.isInteger(n) && n > 0).slice(0, 20000) : [];
    if (skip.length) { where.push("id NOT IN (SELECT value FROM json_each(?))"); args.push(JSON.stringify(skip)); }
    const col = {level: "level", age: "signed_up", name: "name COLLATE NOCASE"}[f.sort] || "level";
    // account age sorts on signed_up the other way round (older account = smaller timestamp)
    let dir = f.dir === "asc" ? "ASC" : "DESC"; if (col === "signed_up") dir = dir === "ASC" ? "DESC" : "ASC";
    const lim = cl(f.limit, 1, 50, 50), off = cl(f.offset, 0, 1e6, 0), w = where.join(" AND ");
    const [pool, tot, rows] = await Promise.all([
      env.DB.prepare("SELECT COUNT(*) n FROM recruit_pool WHERE day = ?").bind(latest).first(),
      env.DB.prepare(`SELECT COUNT(*) n FROM recruit_pool WHERE ${w}`).bind(...args).first(),
      env.DB.prepare(`SELECT id, name, level, signed_up, faction, donator, company, spouse, act_mask, act_day FROM recruit_pool WHERE ${w}
        ORDER BY ${col} ${dir}, id LIMIT ? OFFSET ?`).bind(...args, lim, off).all()]);
    // active days - lined up with the newest file exactly as in op "recruits"
    const ab = await env.DB.prepare("SELECT v FROM kv WHERE k = 'usnap:actbase'").first();
    const dd = (a, z) => Math.round((Date.parse(z + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 864e5);
    const actOf = ab && ab.v ? Math.max(0, Math.min(RECRUIT_ACT_DAYS, dd(ab.v, latest))) : 0;
    const out = ((rows && rows.results) || []).map(r => {
      const sh = r.act_day ? Math.max(0, dd(r.act_day, latest)) : RECRUIT_ACT_DAYS;
      let m = sh >= RECRUIT_ACT_DAYS ? 0 : ((Number(r.act_mask) || 0) << sh) & ((1 << actOf) - 1), c = 0;
      while (m) { c += m & 1; m >>= 1; }
      return {id: r.id, name: r.name, level: r.level, signed_up: r.signed_up, faction: r.faction, donator: r.donator, company: r.company,
        spouse: r.spouse, active: actOf ? c : null};
    });
    return {day: latest, pool: pool ? pool.n : 0, total: tot ? tot.n : 0, offset: off, act_of: actOf, act_max: RECRUIT_ACT_DAYS, rows: out};
  }
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    try {
      if (req.method === "OPTIONS") return new Response(null, {status: 204, headers: CORS});
      if (!env.DB || !env.TCD_SECRET) return fail("The Hub isn't set up yet.", 503);
      if (url.pathname === "/login" && req.method === "POST") return await doLogin(env, ctx, req);
      if (url.pathname === "/api" && req.method === "POST") return await doApi(env, ctx, req);
      if (url.pathname === "/signin" && req.method === "GET") return new Response(SIGNIN_PAGE, {headers: {"Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer"}});
      if (url.pathname === "/run/snapshot" && req.method === "POST") return await runSnapshotNow(env, req);   // manual hourly run (Snapshot now action)
      if (url.pathname === "/ping" && req.method === "GET") return new Response("Torn Company Director Hub is running.", {headers: {"Content-Type": "text/plain; charset=utf-8", "X-Robots-Tag": "noindex"}});
      if (url.pathname === "/" && req.method === "GET") {
        // the account page for a signed-in player; anyone else goes to the sign-in page
        const pid = await readSession(env, cookieSession(req));
        const u = pid ? await env.DB.prepare("SELECT key_state, director FROM users WHERE pid = ?").bind(pid).first() : null;
        if (!u || u.key_state === "none" || (!u.director && u.key_state !== "viewer")) return new Response(null, {status: 302, headers: {Location: "/signin", "Cache-Control": "no-store"}});
        return new Response(ACCOUNT_PAGE, {headers: {"Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex",
          "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff"}});
      }
      return fail("Not found.", 404);
    } catch (e) {
      return fail("Something went wrong on the Hub.", 500);
    }
  },
  // Dec 7 2026: 18:05-18:55 every 5 minutes + every 15 minutes the rest of the day (wrangler.toml); Dec 17 2026: + 18:00.
  //   18:05-19:00 -> the daily read (19:00 is its last try);  every run -> staff updates that are due;
  //   every :00 and :30 -> the company snapshot (Dec 17 2026, every 30 minutes while its build time is watched).
  async scheduled(event, env, ctx) {
    if (!env.DB || !env.TCD_SECRET) return;
    const t = new Date(event && event.scheduledTime ? event.scheduledTime : Date.now());
    const h = t.getUTCHours(), m = t.getUTCMinutes();
    const daily = (h === REPORT_HOUR && m >= WINDOW_START_MIN) || (h === WINDOW_LAST_HOUR && m < 5);
    ctx.waitUntil((async () => {
      if (daily) await runDaily(env).catch(e => log(env, "daily", false, "crashed: " + (e && e.message)));
      // Dec 25 2026: the hourly backup (replaces the 15-minute staff updates; the value watch is removed - user: "Remove
      // value watch. This isnt necessary anymore.")
      if (m === 0 && h !== REPORT_HOUR) await runHourly(env).catch(e => log(env, "staff", false, "crashed: " + (e && e.message)));
      // Dec 17 2026: Torn's company snapshot (pullSnapshot); last, so it never delays the above. First hourly; then the
      // user: "Watch the logs and report back to me when a determination exists on if data stops updating, and if that
      // time changes at all each day, and why. Until then, request every 30 minutes, not hourly." -> every :00 and :30.
      // (Back to hourly = drop "|| m === 30" once that is settled.)
      // Dec 19 2026: midnight-only (see snapNeeded) - was every :00 and :30 all day while its timing was being watched
      if ((m === 0 || m === 30) && await snapNeeded(env)) await pullSnapshot(env).catch(e => log(env, "snapshot", false, "crashed: " + (e && e.message)));
      // Dec 27 2026: Recruitment - Torn's daily player snapshot (pullUserSnapshot) and (Dec 28) faction names
      // (pullFactionSnapshot). Dec 28 2026 MIDNIGHT CAPTURE - user: "User and Faction snapshots can run at midnight TCT.
      // Detect when a new snapshot is available and then capture it. These don't need to follow the same company
      // update schedule." and chose: check every 15 minutes from midnight, slow to every 30 minutes after 2 hours, one
      // capture per day. LIST_TICK: 00:00-01:45 every 15 minutes (cron "15,45 0-1"), then every :00 / :30. A list is
      // only checked while it has no file saved for today's UTC day (usnapNeeded / fsnapNeeded); a file identical to
      // the last saved one (Torn hasn't built today's yet) isn't saved and the next tick checks again; once today's
      // file is saved, nothing more until the next midnight. 18:00 / 18:30 stay skipped (the daily report capture runs
      // then) - only matters if Torn hasn't built the day's file by 18:00.
      const listTick = h !== REPORT_HOUR && (h < 2 ? m % 15 === 0 : (m === 0 || m === 30));
      if (listTick && await usnapNeeded(env)) await pullUserSnapshot(env).catch(e => log(env, "usersnap", false, "crashed: " + (e && e.message)));
      if (listTick && await fsnapNeeded(env)) await pullFactionSnapshot(env).catch(e => log(env, "factionsnap", false, "crashed: " + (e && e.message)));
      // Dec 25 2026: the scheduled Rankings band reads are gone - user: "Require a manual refresh to update the rankings
      // information. Outside of manual refreshes, use the midnight snapshots to provide rankings." (op rank_refresh)
    })());
  },
};
