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

const API_COMMENT = "TornCompanyDirector";
const SESSION_DAYS = 30;
const PAGE = 100;                 // Torn's company search page size
const MAX_PAGES = 40;             // safety cap: 4,000 companies of one type
const TORN_GAP_MS = 350;          // pause between Torn calls made with the same key
const MANUAL_GAP_MS = 60 * 1000;   // Update HUB ("pull now"): once per minute per player (user, Dec 19 2026: "Update Hub cooldown should be once per minute."; was 10 minutes)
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
const CHECK_MAX = 10;             // players per Hiring check request
const CHECK_GAP_MS = 10000;       // one check request per 10 s per director
const SETTINGS_MAX = 100000;     // synced settings JSON at most
const SOURCES = {signin: "first sign-in", timer: "timer", retry: "retry", pull: "Update HUB", import: "imported from Company Console"};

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
const VIEW_OPS = new Set(["me", "latest", "history", "days", "overview", "breakeven", "data", "settings_get", "reference", "compositions",
  "field", "field_days", "stars",   // read-only; the type's company list is Hub data too (Rankings)
  // Dec 15 2026 (user: "Allow actions that are restricted to directors to shared members. None of these actions actually
  // change anything related to the business, so its all already read-only."): Update HUB and Hiring checks too. They
  // read Torn with the DIRECTOR's stored key on the Hub (the key never leaves it) and share the director's cooldowns.
  "pull", "check", "stock", "rerank",
  "valuewatch",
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
  try { prof = await torn(`https://api.torn.com/user/?selections=profile&key=${encodeURIComponent(key)}`); }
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
// source = where the day came from (see SOURCES): signin | timer | retry | pull.
// ROLLOVER CHECK (Dec 7 2026): the 18:05 read can come before Torn has processed this company's report (the user:
// "Sometimes Torn takes 15-30 minutes"). If today's daily income, daily customers AND weekly income all equal the
// previous stored day's, Torn is still showing yesterday's figures: nothing is stored ("notyet") and the next
// 5-minute read tries again. A stored day is never re-read ("Records never change once they are processed.") - the
// `force` argument is gone; Update HUB on a day that is already stored does a staff update instead (op pull).
async function pullCompany(env, u, source) {
  if (!u.director || !u.company_id || u.key_state !== "ok" || !u.key_sealed) return "skip";
  const day = hubDay();
  const have = await env.DB.prepare("SELECT 1 FROM company_day WHERE company_id = ? AND day = ?").bind(u.company_id, day).first();
  if (have) return "have";
  let key; try { key = await openKey(env, u.key_sealed); } catch (e) { await pullFailed(env, u, "stored key unreadable"); return "fail: stored key unreadable"; }
  let d;
  try { d = await torn(`https://api.torn.com/company/?selections=profile,detailed,employees,stock&key=${encodeURIComponent(key)}`); }
  catch (e) {
    // 7 = "incorrect ID-entity relation": no longer the director of a company. Directors only -> their stored key is
    // removed (collection stops, signed out everywhere); the company's stored days are kept.
    if (e.code === 7) { await env.DB.prepare("UPDATE users SET director = 0, key_sealed = NULL, key_state = 'none', key_err = NULL WHERE pid = ?").bind(u.pid).run(); return "skip"; }
    await keyFailed(env, u, e);
    const why = e.code ? "Torn " + e.code + (e.message ? ": " + e.message : "") : e.message;
    await pullFailed(env, u, why);
    await clog(env, u.company_id, "daily", 0, "Daily read failed (" + why + ")");
    return "fail: " + (e.code ? "Torn " + e.code : e.message);
  }
  const c = d.company || {};
  const cid = num(c.ID) || u.company_id;
  // the rollover check comes before the two v2 calls, so a "not processed yet" read costs one Torn call, not three
  const prev = await env.DB.prepare("SELECT daily_income, daily_customers, weekly_income FROM company_day WHERE company_id = ? AND day < ? AND (source IS NULL OR source <> 'import') ORDER BY day DESC LIMIT 1").bind(cid, day).first();
  if (prev && prev.daily_income === num(c.daily_income) && prev.daily_customers === num(c.daily_customers) && prev.weekly_income === num(c.weekly_income)) {
    await pullFailed(env, u, "Torn was still showing yesterday's figures");
    await clog(env, cid, "daily", 0, "Torn hadn't processed today's report yet");
    return "notyet";
  }
  // v2 applications + news (non-fatal: the day is still stored without them). The script turns this raw answer into
  // the same shape the Company Console built from Torn, so every tab reads it unchanged.
  try { await sleep(TORN_GAP_MS); const a = await torn(`https://api.torn.com/v2/company/applications?key=${encodeURIComponent(key)}`); d.applications_v2 = Array.isArray(a && a.applications) ? a.applications : []; }
  catch (e) { d.applications_v2 = null; }
  try { await sleep(TORN_GAP_MS); const n = await torn(`https://api.torn.com/v2/company/news?striptags=true&limit=100&sort=DESC&cat=all&key=${encodeURIComponent(key)}`);
    const list = n && (n.news || n.company_news); d.news_v2 = Array.isArray(list) ? list : list && typeof list === "object" ? Object.keys(list).map(k => Object.assign({id: k}, list[k])) : null; }
  catch (e) { d.news_v2 = null; }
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
  // Dec 18 2026: the employee value watch reads straight after every daily read (notices a new secretary)
  await sleep(TORN_GAP_MS); await readValues(env, u, "daily").catch(() => {});
  // Dec 22 2026: HR Management (BUS2110) from the API until verified (then never again), then the efficiency check
  // (C) on the record just stored - no Torn call
  await sleep(TORN_GAP_MS); await hrmCheck(env, Object.assign({}, u, {company_id: cid}), key).catch(() => {});
  await effCheck(env, Object.assign({}, u, {company_type: num(c.company_type) || u.company_type}), cid, day, d).catch(() => {});
  return "done";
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
async function pullStaff(env, u) {
  if (!u.director || !u.company_id || u.key_state !== "ok" || !u.key_sealed) return "skip";
  const day = hubDay();
  const row = await env.DB.prepare("SELECT 1 FROM company_day WHERE company_id = ? AND day = ?").bind(u.company_id, day).first();
  if (!row) return "skip";
  let key; try { key = await openKey(env, u.key_sealed); } catch (e) { return "fail: stored key unreadable"; }
  let d;
  // Dec 20 2026: + profile in the same request (no extra call) - the company's star rating, which Torn changes a minute or
  // two after the Sunday report (fixRating, above)
  try { d = await torn(`https://api.torn.com/company/?selections=profile,detailed,employees&key=${encodeURIComponent(key)}`); }
  catch (e) {
    if (e.code === 7) { await env.DB.prepare("UPDATE users SET director = 0, key_sealed = NULL, key_state = 'none', key_err = NULL WHERE pid = ?").bind(u.pid).run(); return "skip"; }
    await keyFailed(env, u, e);
    await clog(env, u.company_id, "staff", 0, "Staff update failed (" + (e.code ? "Torn " + e.code : e.message) + ")");
    return "fail: " + (e.code ? "Torn " + e.code : e.message);
  }
  const trains = num(d.company_detailed && d.company_detailed.trains_available);
  const at = Date.now();
  const staff = {at, trains_left: trains, company_employees: d.company_employees || null, trains_available: trains};
  await env.DB.prepare("UPDATE company_day SET staff = ?, staff_at = ?, trains_left = ? WHERE company_id = ? AND day = ?")
    .bind(JSON.stringify(staff), at, trains, u.company_id, day).run();
  await clog(env, u.company_id, "staff", 1, "Employees and trains updated · " + (trains ?? "?") + " trains left" + (trains === 0 ? " - updates stop until the next daily read" : ""));
  await fixRating(env, u.company_id, day, num(d.company && d.company.rating), "staff update").catch(() => {});
  return "done";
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
//     score can lag a role change). kv 'effchk:<company>' = the latest result; a line in the collection log; shown on
//     the Hub's Employees tab and the script's Employees tab.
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
async function runStaff(env) {
  const users = (await env.DB.prepare("SELECT * FROM users WHERE key_state = 'ok' AND key_sealed IS NOT NULL AND director = 1 AND company_id IS NOT NULL").all()).results || [];
  const day = hubDay(), now = Date.now(), seen = new Set();
  let done = 0, bad = 0;
  for (const u of users) {
    if (seen.has(u.company_id)) continue;
    seen.add(u.company_id);
    const row = await env.DB.prepare("SELECT captured, staff_at, trains_left FROM company_day WHERE company_id = ? AND day = ?").bind(u.company_id, day).first();
    if (!row || row.trains_left === 0 || row.trains_left === null) continue;
    if (now - (row.staff_at || row.captured) < STAFF_GAP_MS) continue;
    const r = await pullStaff(env, u);
    if (r === "done") { done++; await sleep(TORN_GAP_MS); } else if (r.startsWith("fail")) bad++;
  }
  if (done || bad) await log(env, "staff", bad === 0, `day ${day} | staff updates: ${done} read, ${bad} failed`);
}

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
const RANK_READS = 9;                      // 18:05, 18:10, ... 18:40 and 19:00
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
  for (const [type, t] of byType) {
    const sk = "band:" + type + ":" + day;
    const sr = await env.DB.prepare("SELECT v FROM kv WHERE k = ?").bind(sk).first();
    let st = null; try { st = sr ? JSON.parse(sr.v) : null; } catch (e) { st = null; }
    st = st || {reads: 0, calls: 0, total: 0, updated: 0, unconfirmed: 0, done: false};
    if (st.done) continue;
    // Dec 20 2026 (user chose "1-3" for rivals' star ratings): on a SUNDAY report day Torn changes a company's stars a
    // minute or two after its report, so the evening doesn't end when every company has updated - it waits for the 19:00
    // read (sundayWait), which re-reads them all once every star change has landed
    if (st.sundayWait && !final) continue;
    let key; try { key = await openKey(env, t.u.key_sealed); } catch (e) { continue; }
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
    await log(env, "band", !err, `type ${type} day ${day} | ${t.all ? "all" : "range " + st.levels.join(",") + "★"} | ${calls} calls | ${updated} of ${total} updated`
      + (unc.length ? `, ${unc.length} unconfirmed` : "") + (err ? " | stopped: " + err : "") + (st.done ? " | done" : ""));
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
      schedule: "18:05 TCT daily, every 5 minutes until Torn has processed the day (last try 19:00); staff every 15 minutes until 0 trains; company list every 30 minutes"});
  }

  if (op === "pull") {
    if (u.key_state !== "ok") return keyGone();
    if (u.last_manual && Date.now() - u.last_manual < MANUAL_GAP_MS) return fail("Update HUB can be used once a minute.", 429, {retry_in: MANUAL_GAP_MS - (Date.now() - u.last_manual)});
    await env.DB.prepare("UPDATE users SET last_manual = ? WHERE pid = ?").bind(Date.now(), u.pid).run();   // a viewer's Update HUB counts as the director's
    // UPDATE HUB (Dec 7 2026): today missing -> the daily read now (with the rollover check); today stored -> a staff
    // update (employees + trains) - a stored day's figures never change.
    const stored = await env.DB.prepare("SELECT 1 FROM company_day WHERE company_id = ? AND day = ?").bind(u.company_id, hubDay()).first();
    const r = stored ? {company: "have", staff: await pullStaff(env, u), field: "skip"} : await collectFor(env, u, "pull");
    // Dec 18 2026: Update HUB also reads the employee value watch (when the day was stored already - a new daily read does it itself)
    if (stored) r.values = await readValues(env, u, "pull").catch(e => "fail: " + (e && e.message));
    // Dec 22 2026: HR Management (BUS2110) - asked only while not verified, at most once an hour (a new daily read asks itself)
    if (stored) { let k = null; try { k = await openKey(env, u.key_sealed); } catch (e) { k = null; } if (k) r.education = await hrmCheck(env, u, k).catch(() => "fail"); }
    return json({ok: true, result: r, day: hubDay()});
  }

  // Dec 18 2026: the employee value watch (Employees › Value watch on the Hub page)
  if (op === "valuewatch") {
    const no = directorOnly(); if (no) return no;
    return json(await valueWatch(env, u.company_id));
  }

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
    const out = {ok: true, on: !!cfg.on, mode: cfg.mode, canEdit: !u.viewer, cost, hub_day: hubDay()};
    // the company type's name for the "All <type>" toggle (Torn's public company list, cached on the Hub)
    try { const ref = await env.DB.prepare("SELECT v FROM kv WHERE k = 'ref:all'").first();
      const list = ref ? (JSON.parse(ref.v) || {}).companies : null, arr = Array.isArray(list) ? list : list ? Object.values(list) : [];
      const tn = arr.find(c => Number(c.id) === Number(type)); out.typeName = tn ? tn.name : null; } catch (e) { out.typeName = null; }
    const sd = await env.DB.prepare("SELECT v FROM kv WHERE k = 'snap:day'").first();
    out.snap_day = sd ? sd.v : null;
    const hNow = new Date(Date.now()).getUTCHours();
    out.late = !!(out.snap_day && hNow >= 2 && hNow < 18 && out.snap_day < hubDay());
    if (!cfg.on) return json(out);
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
      // rival history: the companies just above and below you on this report day, weekly income over the month
      const riv = [rows[i - 1], me, rows[i + 1]].filter(Boolean);
      const hist = ((await env.DB.prepare(`SELECT day, company_id, weekly_income FROM field_day WHERE type = ? AND day >= ? AND company_id IN (${riv.map(() => "?").join(",")}) ORDER BY day`)
        .bind(type, since, ...riv.map(r => r.id)).all()).results) || [];
      out.rivals = riv.map(r => ({id: r.id, name: r.name, mine: r.id === cid, rel: r.place < me.place ? "above" : r.place > me.place ? "below" : "you",
        days: hist.filter(h => h.company_id === r.id && runs.includes(h.day)).map(h => ({day: h.day, weekly: h.weekly_income}))}));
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
      out.band = Object.assign({}, band, {day: hubDay(), rows: bm ? br.slice(Math.max(0, bm.place - 6), bm.place + 5) : br.slice(0, 11), mePlace: bm ? bm.place : null, size: br.length});
    }
    return json(out);
  }
  // Rankings on/off + "Within your range" / "All" - the director's own (a shared member can't change it)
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

  if (op === "latest") {
    const no = directorOnly(); if (no) return no;
    const r = await env.DB.prepare("SELECT day, captured, source, data, staff, staff_at, trains_left FROM company_day WHERE company_id = ? AND (source IS NULL OR source <> 'import') ORDER BY day DESC LIMIT 1").bind(u.company_id).first();
    if (!r) return json({ok: true, day: null, data: null});
    let data = null; try { data = JSON.parse(r.data); } catch (e) { data = null; }
    let staff = null; try { staff = r.staff ? JSON.parse(r.staff) : null; } catch (e) { staff = null; }
    // staff = the newest 15-minute staff update (employees + trains), shown by the script over the day's record
    // Dec 22 2026: ws_bonus = the HR Management multiplier for the equation; eff_check = the last efficiency check (C)
    return json({ok: true, day: r.day, captured: r.captured, source: r.source, data, staff, staff_at: r.staff_at || null, trains_left: r.trains_left,
      ws_bonus: await wsBonus(env, u.pid), eff_check: await kvRead(env, "effchk:" + u.company_id)});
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
      const g = (await env.DB.prepare(`SELECT rating, COUNT(*) AS n, MIN(weekly_income) AS low, MAX(weekly_income) AS high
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
          ws: num(ef.working_stats)}; });   // ws (Dec 17 2026): the Employees tab's Suggested roster needs it (effInPos)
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
      ws_bonus: await wsBonus(env, u.pid), eff_check: await kvRead(env, "effchk:" + cid)});   // Dec 22 2026 (see HR MANAGEMENT BONUS)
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
const TABS=[["overview","Overview"],["stock","Stock"],["breakeven","Break even"],["rankings","Rankings"],["employees","Employees"],["collection","Collection"],["account","Account"]];   /* Dec 19 2026: + Rankings */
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
const KL={staff:"staff update",rating:"star rating",effcheck:"efficiency check",education:"education"};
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
t.innerHTML="<tr><th class='l'>Day</th><th>Sold</th><th>Price</th><th>Sales value</th><th>Net change</th><th class='hide-s'>Customers</th></tr>";
rows.slice(0,showAll?400:14).forEach(d=>{const it=d.items[p.name],tr=el("tr"),a=el("td","l");a.append(el("b","",wd(d.day)+" "+md(d.day)));if(it.out)a.append(el("span","tag","Sold out"));if(d.source==="import")a.append(el("span","tag","Imported"));
const pc=el("td","");pc.append(document.createTextNode(it.avg!=null?money(it.avg):"—"));if(it.price!=null&&it.avg!=null&&it.price!==it.avg)pc.append(el("span","sub","listed "+money(it.price)));else if(it.avg==null&&it.price!=null)pc.append(el("span","sub","listed "+money(it.price)));
const nc=it.made!=null&&it.sold!=null?it.made-it.sold:null,ncTd=el("td",nc==null?"dim":nc>0?"ok":nc<0?"bad":"",nc==null?"—":(nc>0?"+":nc<0?"−":"")+qty(Math.abs(nc),u));if(nc==null)ncTd.title="Needs the day before's record";
const sv=el("td","amber");sv.append(el("span","hide-s",money(it.worth)),el("span","show-s",ms(it.worth)));a.style.whiteSpace="nowrap";
tr.append(a,el("td","ok",qty(it.sold,u)),pc,sv,ncTd,el("td","hide-s",d.customers==null?"—":fmt(d.customers)));t.append(tr)});
w.append(t);box.append(w);if(rows.length>14){const b=el("button","b2",showAll?"Show the last 14 days":"Show all "+rows.length+" days");b.type="button";b.style.marginTop="8px";b.onclick=()=>{showAll=!showAll;draw()};box.append(b)}});
box.append(el("p","dim","Price = what it actually sold at on average that day (sales value ÷ amount sold); the listed price is shown under it when different."));return box}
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
({overview:drawOverview,stock:drawStock,breakeven:drawBreakeven,rankings:drawRankings,employees:drawEmployees,collection:drawCollection,account:drawAccount})[TAB]()}
/* RE-RANK FORECAST (Dec 15 2026, suggestion 1): every company of your type projected to Sunday's re-rank (op rerank) */
function rerankCard(){const c=el("div","card");if(!RR){c.append(el("p","dim","Loading…"));if(!RRLOAD){RRLOAD=true;api("rerank").then(r=>{RR=r;RRLOAD=false;if(TAB==="overview"||TAB==="rankings")draw()})}return c}
if(!RR.ok||!RR.ready||!RR.me){c.append(el("p","dim",RR.error||RR.note||"Your company isn't in the Hub's company list yet."));return c}
const M=RR.me,B=RR.band;const g=el("div","grid g3");
g.append(tile("Projected weekly",ms(M.projected),"amber","at Sun "+md(RR.week)+" re-rank"),tile("Place",M.place+" of "+RR.total,"",(M.pct<=50?"top "+M.pct+"%":"bottom "+Math.round((100-M.pct+100/RR.total)*10)/10+"%")+" of your type"),
tile("Among "+B.rating+"★",B.place+" of "+B.size,"",B.size<2?"the only one at your rating":B.place===1?"highest at your rating":B.place===B.size?"lowest at your rating":(B.pct<=50?"top "+B.pct+"%":"bottom "+Math.round((100-B.pct+100/B.size)*10)/10+"%")+" at your rating"));c.append(g);
if(RR.gap)c.append(el("p","",RR.gap.perDay!=null?"To pass "+RR.gap.name+": "+ms(RR.gap.amount)+" more by Sunday, about "+ms(RR.gap.perDay)+" a day.":"To pass "+RR.gap.name+": "+ms(RR.gap.amount)+" more."));
const w=el("div","tw"),t=el("table");t.innerHTML="<tr><th>Place</th><th style='text-align:left'>Company</th><th>Stars</th><th>Projected</th></tr>";
RR.near.forEach(x=>{const tr=el("tr");if(x.mine)tr.style.background="#1c1a12";const nm=el("td",x.mine?"amber":"",x.name||("#"+x.id));nm.style.textAlign="left";tr.append(el("td",x.mine?"amber":"",String(x.place)),nm,el("td","",x.rating+"★"),el("td","",ms(x.projected)));t.append(tr)});w.append(t);c.append(w);
c.append(el("p","dim",RR.knownDays+" of 7 days reported this week; the other "+RR.leftDays+" at each company's own pace (weekly income ÷ 7). Torn doesn't publish how stars move, and companies at the same rating overlap widely, so this shows where you'll stand, not your next stars."));return c}
/* THE SCRIPT (Dec 16 2026: "Add a download link to the HUB for the script. This should inform new users about the script
   that works in connection with the hub." -> "hidden behind the login page, only for users who have logged in" -> "on the
   main page of the HUB after you login, not hidden on the account tab."): a strip at the top of the main page (Overview,
   or the "nothing shared" screen a player without a company lands on). Greasy Fork listing 609468. */
function scriptStrip(){const s=el("div","strip getscript");const t=el("div");t.style.flex="1";t.style.minWidth="0";
t.append(el("b","amber","Torn Company Director script"),el("div","dim","Shows these records inside Torn: roster, training, wages, hiring, finance, stock and history. It reads from this Hub (no Torn API calls; your key isn't stored in it). Desktop browsers with Tampermonkey or Violentmonkey, and Torn PDA. Sign in to it with the same key."));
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
/* star thresholds per Sunday report (op stars, the last 5 weeks): lowest and highest weekly income at each star level */
let STR=null,STRLOAD=false;
function starTable(){const box=el("div");if(!STR){box.append(el("p","dim","Loading…"));if(!STRLOAD){STRLOAD=true;api("stars",{weeks:5}).then(r=>{STR=r;STRLOAD=false;if(TAB==="rankings")draw()})}return box}
const W=(STR.weeks||[]).filter(Boolean);if(!W.length){box.append(el("p","dim","No Sunday report stored yet."));return box}
const a=W[0],b=W[1],mine=a.mine&&a.mine.rating,prev={};(b?b.ratings:[]).forEach(r=>{prev[r.rating]=r});
box.append(el("p","s","Sun "+md(a.day)+" report"+(b?" · change vs Sun "+md(b.day):"")));
const w=el("div","tw"),t=el("table");t.innerHTML="<tr><th class='l'>Stars</th><th>Lowest weekly</th><th>Highest</th><th class='hide-s'>Lowest vs week before</th></tr>";
a.ratings.forEach(r=>{const tr=el("tr"),me=r.rating===mine,p=prev[r.rating];tr.append(el("td","l"+(me?" amber":""),r.rating+"★"+(me?" (you)":"")),el("td",me?"amber":"",ms(r.low)),el("td","",ms(r.high)));
const d=p?r.low-p.low:null;tr.append(el("td","hide-s "+(d==null?"dim":d>=0?"ok":"bad"),d==null?"—":(d>=0?"+":"−")+ms(Math.abs(d))));t.append(tr)});w.append(t);box.append(w);return box}
/* ===== RANKINGS TAB (Dec 19 2026) - op rankings / rank_set. The user's decisions: its own tab; everyone of your type;
   all six sections; one month; only the same report day is ever compared; 18:00 band reads with a toggle "Within your
   range (calls)" / "All (calls)", on/off on the Hub with the Hub key (the script can't switch it on); the midnight
   snapshot covers anything not read. Starts off. Today's band read is shown on its own, never mixed with the report day. */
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
function rkCard(){const R=RK,c=el("div","card");c.style.marginBottom="14px";const top=el("div");top.style.cssText="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap";
const t=el("div");t.append(el("b","","Rankings"),el("span","tag "+(R.on?"ok":""),R.on?"On":"Off"));t.querySelector(".tag").style.marginLeft="6px";
t.append(el("div","s",R.on?"Runs on the Hub with your stored API key every day, 18:05–19:00 TCT. Needs a Hub sign-in; the script can't switch it on.":"Turn on to rank your company against every company of your type. The Hub reads at 18:00 TCT with your stored API key and checks the midnight snapshot. Nothing is read while it's off."));top.append(t);
if(R.canEdit){const b=el("button",R.on?"b3":"b1",R.on?"Turn off":"Turn on");b.type="button";b.onclick=()=>rkSet({on:!R.on},b);top.append(b)}c.append(top);
const C=R.cost;c.append(el("h2","","18:00 reads"));
if(!C||C.stars==null){c.append(el("p","dim","Waiting for the Hub's company list to include your company (the midnight snapshot)."));return c}
const lv=C.levels.length?C.levels[0]+"–"+C.levels[C.levels.length-1]+"★":"";const sg=el("div","seg");
[["range","Within your range · "+lv+" · ≤"+C.range.max+" calls"],["all","All "+(R.typeName||"of your type")+" · ≤"+C.all.max+" calls"]].forEach(x=>{const b=el("button",R.mode===x[0]?"on":"",x[1]);b.type="button";b.disabled=!R.canEdit;b.onclick=()=>{if(R.mode!==x[0])rkSet({mode:x[0]},b)};sg.append(b)});c.append(sg);
c.append(el("p","s","One read every 5 minutes from 18:05, stopping as soon as every company has updated (last try 19:00). Within your range: "+fmt(C.range.companies)+" companies, "+C.range.calls+" call"+(C.range.calls===1?"":"s")+" a read. All: "+fmt(C.all.companies)+" companies, "+C.all.calls+" calls a read. Anything not read by 19:00 comes from the midnight snapshot (1 call)."+(R.canEdit?"":" Only the director can change this.")));
return c}
function drawRankings(){if(!RK){app.append(el("p","dim","Loading the rankings…"));if(!RKLOAD)loadRK();return}
if(!RK.ok){app.append(el("p","bad",RK.error||"Couldn't load the rankings."));return}
const R=RK;
/* status line: which report day, and today's band read */
if(R.on&&R.day){const s=el("div","strip");s.append(el("span","tag am",md(R.day)+" report"+(R.snap_day&&R.snap_day>=R.day?" · from the midnight snapshot":"")));
const B=R.band;s.append(el("span","dim",(B?"Today's "+(B.mode==="all"?"read":"band")+": "+fmt(B.updated)+" of "+fmt(B.total)+" updated"+(B.last?" at "+T(B.last):"")+(B.unconfirmed?" · "+B.unconfirmed+" unconfirmed":"")+(B.error?" · stopped: "+B.error:"")+" · ":"")+(R.late?"The midnight snapshot is late - still on "+md(R.day)+".":"Everyone's next report day arrives ~00:00 TCT.")));app.append(s)}
app.append(rkCard());if(!R.on)return;
if(!R.day||!R.me){app.append(el("p","dim",R.day?"This company isn't in the "+md(R.day)+" report yet - it appears after the next midnight snapshot.":"The Hub has no company list for your type yet."));return}
const M=R.me,g=el("div","grid g4");
const sub=(t,txt)=>{let e=t.querySelector(".s");if(!e){e=el("div","s",txt||"");t.append(e)}return e};
const t1=tile("Your place · everyone of your type",M.place+" of "+fmt(R.total),"amber","ahead of "+M.ahead+"%");if(M.prevPlace!=null)sub(t1).append(rkDelta(M.place,M.prevPlace,true),el("span","dim"," since "+md(M.prevDay)));
const t2=tile("At "+M.rating+"★",M.starPlace+" of "+M.starSize,"");if(M.sunStarPlace!=null)sub(t2).append(rkDelta(M.starPlace,M.sunStarPlace,true),el("span","dim"," since Sun "+md(M.sunDay)));else sub(t2,"your star level");
const S0=(R.sundays||[])[0];g.append(t1,t2,tile("Weekly income",ms(M.weekly),"","daily "+ms(M.daily)),tile("Last Sunday",S0&&S0.place?S0.place+" · "+S0.rating+"★":"—","",S0?"Sun "+md(S0.day)+" report":"no Sunday report yet"));app.append(g);
const cols=el("div","cols c2"),L=el("div"),Rt=el("div");
/* 1 standing - with the Dec 19 2026 filters (everyone / same stars / higher stars / same + higher), remembered on this browser */
const h1=el("h2","","1 · Standing ");h1.append(el("span","dim",md(R.day)+" report · companies around you"));L.append(h1);
const SF=[["all","Everyone"],["same",M.rating+"★"],["higher","Above "+M.rating+"★"],["both",M.rating+"★ and above"]];
let fk="all";try{fk=localStorage.getItem("tcd_rank_filter")||"all"}catch(e){}if(!R.standings||!R.standings[fk])fk="all";
const fs=el("div","seg");fs.style.marginBottom="8px";SF.forEach(x=>{const bt=el("button",fk===x[0]?"on":"",x[1]);bt.type="button";bt.onclick=()=>{try{localStorage.setItem("tcd_rank_filter",x[0])}catch(e){}draw()};fs.append(bt)});L.append(fs);
const SD=(R.standings&&R.standings[fk])||{near:R.near,gapAbove:R.gapAbove,gapBelow:R.gapBelow,place:M.place,size:R.total,others:R.total-1,ahead:M.ahead};
L.append(el("p","s",SD.others?"You: "+SD.place+" of "+fmt(SD.size)+(fk==="higher"?" (ranked among the "+fmt(SD.others)+" companies rated above you)":"")+" · ahead of "+(SD.ahead==null?"—":SD.ahead+"%"):"No "+(fk==="higher"?"companies rated above you":"other companies")+" on this report day."));
let w=el("div","tw"),t=el("table");t.innerHTML="<tr><th class='l'>#</th><th class='l'>Company</th><th>★</th><th>Weekly</th><th class='hide-s'>Daily</th><th class='hide-s'>Cust/day</th><th class='hide-s'>$ / cust</th><th>Staff</th></tr>";
SD.near.forEach(r=>{const tr=el("tr");if(r.mine)tr.style.background="#2a2110";const nm=el("td","l"+(r.mine?" amber":""));nm.append(r.mine?el("b","",r.name+" (you)"):document.createTextNode(r.name));
tr.append(el("td","l"+(r.mine?" amber":""),String(r.list||r.place)),nm,el("td","",String(r.rating)),el("td",r.mine?"amber":"",ms(r.weekly)),el("td","hide-s",ms(r.daily)),el("td","hide-s",r.dc==null?"—":fmt(r.dc)),el("td","hide-s",r.dc?ms(Math.round(r.daily/r.dc)):"—"),el("td","",r.hired==null?"—":r.hired+"/"+r.capacity));t.append(tr)});w.append(t);L.append(w);
L.append(el("p","s",(SD.gapAbove!=null?"Gap: "+ms(SD.gapAbove)+" to the company above":"Top of this list")+(SD.gapBelow!=null?", "+ms(SD.gapBelow)+" ahead of the one below":"")+". Staff counted around midnight."));
/* today's band read, on its own */
if(R.band&&R.band.rows&&R.band.rows.length){const hb=el("h2","","Today so far ");hb.append(el("span","dim",md(R.band.day)+" · "+(R.band.mode==="all"?"every company of your type":"your range only")+" · "+fmt(R.band.updated)+" of "+fmt(R.band.total)+" updated"));L.append(hb);
w=el("div","tw");t=el("table");t.innerHTML="<tr><th class='l'>#</th><th class='l'>Company</th><th>★</th><th>Weekly</th><th class='hide-s'>Daily</th><th class='hide-s'>Read</th></tr>";
R.band.rows.forEach(r=>{const tr=el("tr");if(r.mine)tr.style.background="#2a2110";const nm=el("td","l"+(r.mine?" amber":""),r.name+(r.mine?" (you)":""));if(r.status==="unconfirmed")nm.append(el("span","tag","unconfirmed"));if(r.snap_diff===1)nm.append(el("span","tag am","snapshot differed"));
tr.append(el("td","l",String(r.place)),nm,el("td","",String(r.rating)),el("td",r.mine?"amber":"",ms(r.weekly)),el("td","hide-s",ms(r.daily)),el("td","hide-s",r.snap_diff===0?"verified":"18:xx"));t.append(tr)});w.append(t);L.append(w);
L.append(el("p","s","Ranked only among the companies the 18:00 read has seen updated today"+(R.band.mePlace?" (you: "+R.band.mePlace+" of "+R.band.size+")":"")+". Not mixed with the report day above."))}
/* 2 movement */
const h2=el("h2","","2 · Movement ");h2.append(el("span","dim","same report days only"));L.append(h2);
w=el("div","tw");t=el("table");t.innerHTML="<tr><th class='l'>Report day</th><th>Place</th><th>Weekly</th><th class='hide-s'>Above you</th><th class='hide-s'>Below you</th></tr>";
const MV=R.movement||[];MV.slice(0,RKALL?MV.length:10).forEach((m,i)=>{const tr=el("tr"),pl=el("td","",String(m.place)),nx=MV[i+1];if(nx)pl.append(rkDelta(m.place,nx.place,true));tr.append(el("td","l",wd(m.day)+" "+md(m.day)),pl,el("td","",ms(m.weekly)),el("td","hide-s",m.above==null?"—":"+"+ms(m.above)),el("td","hide-s",m.below==null?"—":"−"+ms(m.below)));t.append(tr)});
w.append(t);L.append(w);if(MV.length>10){const mb=el("button","b5",RKALL?"Show the last 10 days":"Show the month ("+MV.length+" days)");mb.type="button";mb.style.marginTop="8px";mb.onclick=()=>{RKALL=!RKALL;draw()};L.append(mb)}
/* 5 rival history */
const h5=el("h2","","5 · Rival history ");h5.append(el("span","dim","just above and below you on "+md(R.day)+" · weekly income"));L.append(h5);
const days=[...new Set((R.rivals||[]).flatMap(r=>r.days.map(d=>d.day)))].sort().slice(-7);w=el("div","tw");t=el("table");
const hr=el("tr");hr.append(el("th","l","Company"));days.forEach((d,i)=>hr.append(el("th",i<days.length-3?"hide-s":"",md(d))));hr.append(el("th","","Trend"));t.append(hr);
(R.rivals||[]).forEach(rv=>{const tr=el("tr"),by={};rv.days.forEach(d=>{by[d.day]=d.weekly});tr.append(el("td","l"+(rv.mine?" amber":""),(rv.mine?"You":rv.name)+(rv.rel==="above"?" ▲":rv.rel==="below"?" ▼":"")));
days.forEach((d,i)=>tr.append(el("td",i<days.length-3?"hide-s":"",by[d]==null?"—":ms(by[d]))));const f=by[days[0]],l=by[days[days.length-1]],pc=f&&l!=null?Math.round((l-f)/f*1000)/10:null;tr.append(el("td",pc==null?"dim":pc>=0?"ok":"bad",pc==null?"—":(pc>=0?"+":"")+pc+"%"));t.append(tr)});
w.append(t);L.append(w);
/* 3 star decisions */
const h3=el("h2","","3 · Star decisions ");h3.append(el("span","dim","Sunday reports"));Rt.append(h3);Rt.append(starTable());
if((R.sundays||[]).length){w=el("div","tw");t=el("table");t.innerHTML="<tr><th class='l'>Sunday</th><th>Your place</th><th>Stars</th><th class='hide-s'>Moved up</th><th class='hide-s'>Moved down</th></tr>";
R.sundays.forEach(x=>{const tr=el("tr");tr.append(el("td","l",md(x.day)),el("td","",x.place==null?"—":String(x.place)),el("td","",x.rating==null?"—":x.rating+"★"),el("td","hide-s ok",x.up==null?"—":String(x.up)),el("td","hide-s bad",x.down==null?"—":String(x.down)));t.append(tr)});w.append(t);Rt.append(w)}
/* 4 re-rank forecast */
const h4=el("h2","","4 · Re-rank forecast ");h4.append(el("span","dim","same known days for every company"));Rt.append(h4,rerankCard());
if(new Date().getUTCDay()===0&&new Date().getUTCHours()>=18)Rt.append(el("p","s amber","Sunday evening: the final standing for this week arrives with Monday's 00:00 snapshot."));
/* 6 role composition */
const h6=el("h2","","6 · Role composition ");h6.append(el("span","dim","6 companies just above you on "+md(R.day)));Rt.append(h6,benchCard());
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
const OVW=4; // weeks on the weekly tiles: these 7 days + the 3 weeks before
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
function ovWeek(w){const end=addD(selDay(),-7*w),ks=[];for(let i=6;i>=0;i--)ks.push(addD(end,-i));
const ds=ks.map(k=>ovDay(k)||ovFill(k)),miss=ds.filter(x=>x.unfillable),filled=ds.filter(x=>x.filled),e=ds[6],all=!miss.length&&ds.every(x=>x.exp!=null);
const exp=all?ds.reduce((t,x)=>t+x.exp,0):null,inc=e&&e.weekly!=null?e.weekly:null;
return {end,start:ks[0],income:inc,exp,net:inc!=null&&exp!=null?inc-exp:null,miss:miss.map(x=>x.day),why:miss.map(x=>md(x.day)+" not recorded ("+x.unfillable+")"),filled,loading:ds.some(x=>x&&x.loading)}}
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
const ch=(f,good)=>W.slice(1).map((x,i)=>{const c=chip(wl(i+1),w0[f],x[f],good);if(x[f]==null&&x.miss.length)c.title=missTxt(x.miss);return c});
const fB=w0.filled.filter(x=>x.before),fN=w0.filled.filter(x=>!x.before);
const fillTxt=[fB.length?"The company started "+(OV.created_at?T(OV.created_at)+" on ":"")+md(OV.created)+", first report "+md(OV.first_report)+" - "+fB.map(x=>md(x.day)).join(", ")+" had no report, so $0":"",
fN.length?fN.map(x=>md(x.day)).join(", ")+" not recorded - "+(fN.length>1?"their":"its")+" wages and ads are the same on the records either side, so those are used":""].filter(Boolean).join(" · ");
const g2=el("div","ovk"),why=w0.loading?"Loading…":w0.miss.length?w0.why.join(" · ")+" - can't be totalled":fillTxt;
g2.append(ovTile("Weekly income",w0.income,"amber",ch("income",true),"Torn's rolling 7 days"),
ovTile("Weekly expenses",w0.exp,"bad",ch("exp",false),why||"the same 7 days added up"),
ovTile("Net weekly income",w0.net,w0.net>=0?"ok":"bad",ch("net",true),why||"weekly income − weekly expenses"));
const h1=el("h2","",late?"Today ":"Day ");h1.append(el("span","dim",wd(D)+" "+md(D)+" report"));
const h2=el("h2","",late?"This week ":"Week ");h2.append(el("span","dim",md(w0.start)+" – "+md(w0.end)));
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
let EV="current";try{const v=localStorage.getItem("tcd_emp_view");if(v==="suggested"||v==="value")EV=v}catch(e){}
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
AS={pos,plan:data&&data.rosterPlan&&typeof data.rosterPlan==="object"?data.rosterPlan:null,
err:co?"":(r.ok?"Torn's reference data has no positions for this company type.":(r.error||"Couldn't load the position requirements."))}}
catch(e){AS={pos:{},plan:null,err:"Couldn't load the position requirements."}}ASLOAD=false;if(TAB==="employees"||TAB==="rankings")draw()}
function asCfg(){const c=(AS&&AS.plan)||{};return {slots:c.slots||{},order:Array.isArray(c.order)?c.order:null,pins:c.pins||{},excluded:c.excluded||[],usePriority:c.usePriority===true}}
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
/* the optimal roster under the plan; with no slots set yet it mirrors the current roster's shape (as the script) */
function asBuild(){const c=asCfg(),emps=OV.employees.filter(e=>!c.excluded.includes(String(e.id))),ps=asPositions();if(!emps.length||!ps.length)return null;
const any=ps.some(p=>Number(c.slots[p])>0),sl=[];
ps.forEach(p=>{let n=Number(c.slots[p]);if(!any)n=OV.employees.filter(e=>e.position===p).length;n=Math.max(0,Math.min(50,n||0));for(let i=0;i<n;i++)sl.push(p)});
if(!sl.length)return {rows:[],slotList:[],totalNow:0,totalNew:0,unassigned:[]};
const val=[],raw=[];emps.forEach(e=>{const rv=[],rr=[];sl.forEach(p=>{const pin=c.pins[String(e.id)];let x=effInPos(e,p);if(x===null)x=0;rr.push(x);
const w=c.usePriority?asWeight(p):1;let y=x*(isNaN(w)||w<=0?1:w);if(pin)y=pin===p?y+1e6:y-1e6;rv.push(y)});val.push(rv);raw.push(rr)});
const as=hungarian(val);const rows=emps.map((e,i)=>{const j=as[i],to=j>=0?sl[j]:null,now=e.eff==null?0:e.eff,nw=j>=0?raw[i][j]:null;
return {id:e.id,name:e.name||e.id,from:e.position||"—",to,nowEff:now,newEff:nw,delta:nw===null?null:nw-now,pinned:!!c.pins[String(e.id)]}});
return {rows,slotList:sl,totalNow:rows.reduce((t,r)=>t+(r.nowEff||0),0),totalNew:rows.reduce((t,r)=>t+(r.newEff===null?0:r.newEff),0),unassigned:rows.filter(r=>!r.to).map(r=>r.name)}}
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
return {rows,rosters:rec.rosters,myCount:my,at:rec.at,changes:rec.changes||null,firstRun:!!rec.firstRun,prevAt:rec.prevAt||null}}
async function benchFetch(btn){btn.disabled=true;btn.textContent="Fetching…";
try{const f=await api("field");if(!f.ok||!f.companies||!f.companies.length)throw new Error(f.error||"The Hub has no company list yet.");
const me=f.companies.find(c=>c.id===f.mine);if(!me)throw new Error("This company isn't in the Hub's company list yet.");
const mw=Number(me.weekly_income)||0,mr=Number(me.rating)||0;
const ab=f.companies.filter(c=>(Number(c.weekly_income)||0)>mw&&(mr>=10?Number(c.rating)<=mr:Number(c.rating)>mr)&&(Number(c.weekly_income)>0||Number(c.daily_income)>0||Number(c.weekly_customers)>0))
.sort((a,b)=>(Number(a.weekly_income)||0)-(Number(b.weekly_income)||0)).slice(0,6);
if(!ab.length)throw new Error("No higher-rated companies above you in the Hub's company list.");
const res=await api("compositions",{ids:ab.map(c=>c.id)});if(!res.ok)throw new Error(res.error||"The Hub could not read the rival rosters.");
const rosters=[];ab.forEach(t=>{const r=res.rosters&&res.rosters[t.id];if(r&&r.count)rosters.push({id:t.id,name:t.name,rating:t.rating,weekly:t.weekly_income,count:r.count,comp:r.comp})});
if(!rosters.length)throw new Error("No rival rosters could be read.");
const prev=benchGet(),before=benchCalc(prev),pt={};if(before)before.rows.forEach(r=>{pt[r.pos]=r.target});
const out={at:Date.now(),rosters,prevTargets:pt,prevAt:prev?prev.at:null,sampled:rosters.length},after=benchCalc(out),ch=[];
if(after&&before){after.rows.forEach(r=>{const w=pt[r.pos];if(w===undefined&&r.target>0)ch.push({pos:r.pos,from:0,to:r.target});else if(w!==undefined&&w!==r.target)ch.push({pos:r.pos,from:w,to:r.target})});
Object.keys(pt).forEach(p=>{if(!after.rows.some(r=>r.pos===p)&&pt[p]>0)ch.push({pos:p,from:pt[p],to:0})})}
out.changes=ch;out.firstRun=!before;try{localStorage.setItem(benchKey(),JSON.stringify(out))}catch(e){}}
catch(e){say(e.message,false)}if(TAB==="employees"||TAB==="rankings")draw()}
function benchCard(){const box=el("div","card"),b=benchCalc(benchGet());
const fb=el("button","b2",b?"Refresh compositions":"Fetch rival compositions");fb.type="button";fb.onclick=()=>benchFetch(fb);
if(!b){box.append(el("p","dim","Compare your role mix with the companies ranked above you (from the Hub's company list)."));const r=el("div","asbtns");r.append(fb);box.append(r);return box}
const diffs=b.rows.filter(r=>r.delta!==0);
if(b.firstRun){const t=el("div","tile");t.style.marginBottom="8px";t.append(el("div","k amber","Benchmark captured"),el("div","v","First fetch: "+b.rosters.length+" compan"+(b.rosters.length===1?"y":"ies")+" sampled"),el("div","s","Fetch again later to see whether the typical role mix has shifted."));box.append(t)}
else if(b.changes&&b.changes.length){const t=el("div","warn am");t.style.marginTop="0";t.style.marginBottom="8px";const d=el("div");d.append(el("b","","Composition changed since last fetch"));
const l=el("div");b.changes.forEach(c=>{const s=el("span","chg",c.pos+" "+c.from+" → ");s.append(el("b",c.to>c.from?"ok":"bad",String(c.to)));l.append(s)});d.append(l,el("div","s","Higher-rated companies are running a different mix than when you last checked."));t.append(d);box.append(t)}
else if(b.changes){const t=el("div","tile");t.style.marginBottom="8px";t.append(el("div","k ok","No change since last fetch"),el("div","v ok","Benchmark is stable"),el("div","s","The typical role mix among higher-rated companies is the same as last time"+(b.prevAt?" (checked "+agoS(b.prevAt)+" ago)":"")+"."));box.append(t)}
const nt=el("p","dim","Averaged across "+b.rosters.length+" compan"+(b.rosters.length===1?"y":"ies")+" ranked above you, scaled to your "+b.myCount+" employees. ");nt.append(el("b",diffs.length?"amber":"ok",diffs.length?diffs.length+" role"+(diffs.length===1?"":"s")+" differ.":"Your mix already matches."));box.append(nt);
const w=el("div","tw"),t=el("table");t.innerHTML="<tr><th>Position</th><th>You</th><th>Typical</th><th>Change</th></tr>";
b.rows.forEach(r=>{const tr=el("tr"),ty=el("td","",String(r.target)),c=(b.changes||[]).find(x=>x.pos===r.pos);if(c)ty.append(el("span","tag am",(c.to>c.from?"▲":"▼")+" was "+c.from));ty.append(el("span","sub",(r.share*100).toFixed(0)+"% of staff"));
const dl=el("td",r.delta>0?"ok":r.delta<0?"bad":"dim",r.delta>0?"+"+r.delta:r.delta?String(r.delta):"—");if(r.delta)dl.style.fontWeight="700";tr.append(el("td","",r.pos),el("td","",String(r.mine)),ty,dl);t.append(tr)});w.append(t);box.append(w);
/* who to move: for each surplus role, the employee who loses least by leaving it; for each shortfall, whoever gains most by taking it */
/* Dec 19 2026 fix: the Rankings tab shows this card too, where the position requirements (AS) may not be loaded yet -
   the move suggestions wait for them instead of failing (that error blanked the whole page) */
if(diffs.length&&!AS){if(!ASLOAD)asLoad();box.append(el("p","dim","Loading position requirements for the move suggestions…"))}
if(diffs.length&&AS){const sur=b.rows.filter(r=>r.delta<0),sho=b.rows.filter(r=>r.delta>0),cand=[];
sur.forEach(sp=>{OV.employees.filter(e=>e.position===sp.pos).forEach(e=>{sho.forEach(sf=>{const now=Number(e.eff)||0,to=effInPos(e,sf.pos);if(to===null)return;cand.push({name:e.name||e.id,from:sp.pos,to:sf.pos,now,after:Math.round(to),delta:Math.round(to)-now})})})});
cand.sort((a,c)=>c.delta-a.delta);const pk=[],used={},fill={};sho.forEach(sf=>{fill[sf.pos]=sf.delta});cand.forEach(c=>{if(used[c.name]||!(fill[c.to]>0))return;used[c.name]=1;fill[c.to]--;pk.push(c)});
if(pk.length){box.append(el("p","dim","Best employees to move, ranked by effectiveness change:"));const w2=el("div","tw"),t2=el("table");t2.innerHTML="<tr><th>Employee</th><th class='hide-s l'>From</th><th class='l'>To</th><th class='hide-s'>Eff now</th><th>Eff after</th><th>Δ</th></tr>";
pk.forEach(c=>{const tr=el("tr"),nm=el("td","l",c.name);nm.append(el("span","sub show-s","from "+c.from));const dl=el("td",c.delta>0?"ok":c.delta<0?"bad":"dim",(c.delta>0?"+":"")+c.delta);dl.style.fontWeight="700";
tr.append(nm,el("td","hide-s l",c.from),el("td","amber l",c.to),el("td","hide-s",String(c.now)),el("td","",String(c.after)),dl);t2.append(tr)});w2.append(t2);box.append(w2)}}
const r=el("div","asbtns");r.style.alignItems="center";r.append(fb,el("span","dim","from "+b.rosters.map(x=>x.name).slice(0,4).join(", ")+(b.rosters.length>4?" +"+(b.rosters.length-4)+" more":"")+" · fetched "+agoS(b.at)+" ago"));box.append(r);
box.append(el("p","s","Rival work stats are usually hidden, so this compares role mix only; move suggestions are scored against your own employees' stats."));return box}
function empSwitch(){const s=el("div","seg");[["current","Current roster"],["suggested","Suggested roster"],["value","Value watch"]].forEach(x=>{const b=el("button",EV===x[0]?"on":"",x[1]);b.type="button";
b.onclick=()=>{EV=x[0];try{localStorage.setItem("tcd_emp_view",x[0])}catch(e){}draw()};s.append(b)});return s}
function drawSuggested(){if(!AS){app.append(el("p","dim","Loading position requirements…"));if(!ASLOAD)asLoad();return}
if(AS.err){app.append(el("p","dim",AS.err));return}
const ps=asOrder();if(!ps.length){app.append(el("p","dim","No position requirements for this company type yet."));return}
const c=asCfg(),plan=asBuild(),cur={};OV.employees.forEach(e=>{cur[e.position]=(cur[e.position]||0)+1});
const L=OV.latest||{},s0=el("div","strip");s0.append(el("span","tag am",L.staff_from==="staff"?"Staff update "+T(L.staff_at):"Daily record "+(L.day?md(L.day):"")),
el("span","dim",asViewer()?"Plan: "+ME.viewing.owner_name+"'s (changes here are only tried, never saved).":AS.plan?"Plan: your synced plan.":"Plan: none saved yet. Slots follow your current roster."));app.append(s0);
if(plan&&plan.rows.length){const mv=plan.rows.filter(r=>r.to&&r.to!==r.from),gain=plan.totalNew-plan.totalNow,g=el("div","grid g4");
g.append(tile("Slots configured",String(plan.slotList.length),"amber"),tile("Total eff now",fmt(plan.totalNow)),tile("Total eff suggested",fmt(plan.totalNew),"ok"),tile("Change",(gain>=0?"+":"")+fmt(gain),gain>=0?"ok":"bad"));app.append(g);
const h=el("h2","","Assignment ");h.append(el("span","tag am",mv.length?mv.length+" move"+(mv.length===1?"":"s"):"already optimal"));app.append(h);
const w=el("div","tw"),t=el("table");t.innerHTML="<tr><th>Employee</th><th class='hide-s l'>From</th><th class='l'>To</th><th class='hide-s'>Eff now</th><th>Eff after</th><th>Δ</th></tr>";
plan.rows.slice().sort((a,b)=>(b.delta==null?-1e9:b.delta)-(a.delta==null?-1e9:a.delta)).forEach(r=>{const id=String(r.id),pin=c.pins[id]||"",moved=r.to&&r.to!==r.from,tr=el("tr");
const nm=el("td","l",r.name);nm.append(el("span","sub show-s","from "+r.from));
const sel=el("select",moved?"mv":"");sel.setAttribute("aria-label","Position for "+r.name);const o0=el("option","",(r.to?r.to:"unassigned")+" — auto");o0.value="";sel.append(o0);
ps.forEach(p=>{const o=el("option","","force: "+p);o.value=p;if(pin===p)o.selected=true;sel.append(o)});
sel.onchange=()=>{const pl=asPlanCopy();if(sel.value)pl.pins[id]=sel.value;else delete pl.pins[id];asSave(pl)};
const tc=el("td","l");tc.append(sel);if(pin)tc.append(el("span","tag","forced"));
const dl=el("td",(r.delta||0)>0?"ok":(r.delta||0)<0?"bad":"dim",r.delta===null?"—":(r.delta>0?"+":"")+fmt(r.delta));
tr.append(nm,el("td","hide-s l",r.from),tc,el("td","hide-s",fmt(r.nowEff)),el("td","",r.newEff===null?"—":fmt(r.newEff)),dl);t.append(tr)});w.append(t);app.append(w);
if(plan.unassigned.length)app.append(el("p","bad","Unassigned (more employees than slots): "+plan.unassigned.join(", ")))}
else app.append(el("p","dim","Set at least one role slot below to get a suggested roster."));
if(ASMSG)app.append(el("p",/^Couldn|^Those/.test(ASMSG)?"bad":"dim",ASMSG));
const cols=el("div","cols c2r");cols.style.marginTop="6px";const left=el("div"),right=el("div");
left.append(el("h2","","Benchmark vs higher-rated companies"),benchCard());
right.append(el("h2","","Optimisation mode"));const sg=el("div","seg");[[false,"Maximum total effectiveness"],[true,"Respect role priority"]].forEach(x=>{const b=el("button",c.usePriority===x[0]?"on":"",x[1]);b.type="button";
b.onclick=()=>{if(c.usePriority===x[0])return;const pl=asPlanCopy();pl.usePriority=x[0];asSave(pl)};sg.append(b)});right.append(sg);
right.append(el("p","dim",c.usePriority?"Roles higher in the list below are weighted more heavily, so the solver will give up some total effectiveness to strengthen them.":"Every role counts equally: the solver returns the arrangement with the highest total effectiveness. Slot counts are still respected."));
const h2=el("h2","",c.usePriority?"Role slots & priority ":"Role slots ");h2.append(el("span","dim",c.usePriority?"highest priority first":"order ignored in this mode"));right.append(h2);
const w=el("div","tw"),t=el("table");t.innerHTML="<tr><th>Position</th><th>Slots</th></tr>";const inputs={};
ps.forEach((p,i)=>{const tr=el("tr"),pc=el("td","l");
if(c.usePriority){const mk=(lab,dir,dis)=>{const b=el("button","b5 ord",lab);b.type="button";b.disabled=dis;b.setAttribute("aria-label",(dir<0?"Move up: ":"Move down: ")+p);
b.onclick=()=>{const o=asOrder(),k=o.indexOf(p);o.splice(k,1);o.splice(k+dir,0,p);const pl=asPlanCopy();pl.order=o;asSave(pl)};return b};
pc.append(mk("▲",-1,i===0),mk("▼",1,i===ps.length-1),el("span","tag am","#"+(i+1)),document.createTextNode(" "))}
pc.append(document.createTextNode(p));pc.append(el("span","sub","now: "+(cur[p]||0)+(c.usePriority?" · weight ×"+asWeight(p).toFixed(1):"")));
const planned=c.slots[p],val=planned===undefined||planned===""?(cur[p]||0):planned,inp=el("input","slot");inp.type="number";inp.min="0";inp.max="50";inp.value=String(val);inp.setAttribute("aria-label","Slots: "+p);inputs[p]=inp;
const sc=el("td");sc.append(inp);tr.append(pc,sc);t.append(tr)});w.append(t);right.append(w);
const bt=el("div","asbtns"),ap=el("button","b1","Apply slots"),mi=el("button","b5","Match current roster"),rs=el("button","b3","Reset plan");[ap,mi,rs].forEach(b=>{b.type="button"});
ap.onclick=()=>{const pl=asPlanCopy();ps.forEach(p=>{pl.slots[p]=Math.max(0,Number(inputs[p].value)||0)});asSave(pl)};
mi.onclick=()=>{const pl=asPlanCopy();pl.slots={};ps.forEach(p=>{pl.slots[p]=cur[p]||0});asSave(pl)};
rs.onclick=()=>{if(!confirm("Reset the roster plan (slots, priority order, forced roles)?"))return;asSave(null)};
bt.append(ap,mi,rs);right.append(bt);cols.append(right,left);app.append(cols);
app.append(el("p","s","Assignment is solved exactly (Hungarian algorithm) for maximum total effectiveness under your plan. Set a role in the To column to force that employee; leave it on auto to let the solver choose. Management bonus is held at each employee's current value: Torn derives it from whoever holds the manager roles, which the API doesn't show, so a manager swap's knock-on effect isn't modelled."))}
/* ===== VALUE WATCH (Dec 18 2026) - Employees > Value watch. User: "when a secretary is eventually selected, I will
   select a single employee to change roles. I want to measure what that change does to our overall
   production/sales/efficiency/etc."; choices: automatic once a secretary is in place, always ongoing (each move is
   compared until the next one - no fixed windows), other factors FLAGGED not excluded, every measurement, Hub only.
   Data: op valuewatch (the Hub's employee readings + moves + daily records). Predicted work stats use the same
   equation as the Suggested roster (effPerStat / modelWs, position requirements from asLoad).
   "Adjusted" effectiveness = the change in total minus the changes in addiction, inactivity and settled in. */
let VW=null,VWLOAD=false;
async function loadVW(){VWLOAD=true;try{VW=await api("valuewatch")}catch(e){VW={ok:false,error:"Couldn't load the value watch."}}VWLOAD=false;if(TAB==="employees")draw()}
/* phones: compact figures ($33.5m) so the before/after tables fit a narrow screen */
const vSm=()=>window.innerWidth<600,vShort=v=>{const a=Math.abs(v),f=(x,u)=>(Math.round(x*10)/10)+u;return a>=1e9?f(v/1e9,"b"):a>=1e6?f(v/1e6,"m"):a>=1e4?f(v/1e3,"k"):fmt(v)};
const vNum=v=>v==null?"—":(vSm()?vShort(v):fmt(v)),vMoney=v=>v==null?"—":(vSm()?(v<0?"-$":"$")+vShort(Math.abs(v)):money(v));
function vDelta(a,b,isMoney){if(a==null||b==null)return el("td","dim","—");const d=b-a;return el("td",d>0?"ok":d<0?"bad":"dim",d===0?"0":(d>0?"+":"−")+(isMoney?vMoney(Math.abs(d)):vNum(Math.abs(d))))}
function vRow(t,label,a,b,isMoney,extra){const tr=el("tr");tr.append(el("td","l",label),el("td","",isMoney?vMoney(a):vNum(a)));const af=el("td","",isMoney?vMoney(b):vNum(b));if(extra)af.append(el("span","sub",extra));tr.append(af,vDelta(a,b,isMoney));t.append(tr)}
const vSum=(rows,f)=>{const x=rows.filter(r=>r[f]!=null);return x.length?x.reduce((t,r)=>t+r[f],0):null};
const vAvg=(rows,f)=>{const x=rows.filter(r=>r[f]!=null);return x.length?Math.round(x.reduce((t,r)=>t+r[f],0)/x.length):null};
const vWd=d=>["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][new Date(d+"T12:00:00Z").getUTCDay()];
function vTable(head){const w=el("div","tw vw"),t=el("table");t.innerHTML=head;w.append(t);return [w,t]}
function moveCard(m){const box=el("div","card");box.style.marginBottom="12px";
const h=el("div");h.style.cssText="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:6px";h.append(el("b","",(m.name||"Employee")+": "),el("span","",(m.from||"—")+" → "),el("b","amber",m.to||"—"),el("span","tag "+(m.next_at?"":"am"),m.next_at?"until "+T(m.next_at):"ongoing"));box.append(h);
box.append(el("p","s","Seen "+T(m.at)+(m.prev_at?" (changed between "+T(m.prev_at)+" and "+T(m.at)+")":"")+". "+(m.first_after&&m.first_after.value!=null?"First value after the move: "+fmt(m.first_after.value)+" at "+T(m.first_after.at)+".":"No secretary value after the move yet.")));
const B=new Map((m.before||[]).map(r=>[r.emp_id,r])),A=new Map((m.after||[]).map(r=>[r.emp_id,r])),b0=B.get(m.emp_id),a0=A.get(m.emp_id);
/* the employee who moved */
box.append(el("h2","","Employee"));let [w,t]=vTable("<tr><th class='l'>Measure</th><th>Before</th><th>After</th><th>Change</th></tr>");
if(b0&&a0){vRow(t,"Secretary value",b0.value,a0.value);vRow(t,"Effectiveness (total)",b0.eff_total,a0.eff_total);
const adj=(a0.eff_total!=null&&b0.eff_total!=null)?(a0.eff_total-b0.eff_total)-((a0.eff_addict||0)-(b0.eff_addict||0))-((a0.eff_inact||0)-(b0.eff_inact||0))-((a0.eff_settled||0)-(b0.eff_settled||0)):null;
const tr=el("tr"),lb=el("td","l","Adjusted effectiveness");lb.append(el("span","sub","without addiction, inactivity and settled in changes"));tr.append(lb,el("td","dim","—"),el("td","dim","—"),adj==null?el("td","dim","—"):el("td",adj>0?"ok":adj<0?"bad":"dim",(adj>0?"+":adj<0?"−":"")+fmt(Math.abs(adj))));t.append(tr);
let pred=null;if(AS&&!AS.err){pred=modelWs({man:b0.st_man,int:b0.st_int,end:b0.st_end},m.to)}
vRow(t,"Work stats part",b0.eff_ws,a0.eff_ws,false,pred==null?null:"predicted "+fmt(pred)+" by the equation");
vRow(t,"Management",b0.eff_mgmt,a0.eff_mgmt);vRow(t,"Settled in",b0.eff_settled,a0.eff_settled);vRow(t,"Addiction",b0.eff_addict,a0.eff_addict);vRow(t,"Inactivity",b0.eff_inact,a0.eff_inact);vRow(t,"Wage",b0.wage,a0.wage,true)}
else t.append(el("tr","",""));box.append(w);if(!(b0&&a0))box.append(el("p","dim",a0?"No reading from before the move.":"They are no longer in the company."));
/* everyone else */
const oth=(m.after||[]).filter(r=>r.emp_id!==m.emp_id&&B.has(r.emp_id));
if(oth.length){box.append(el("h2","","Everyone else"));[w,t]=vTable("<tr><th class='l'>Employee</th><th class='hide-s l'>Position</th><th>Value</th><th>Δ value</th><th>Δ eff</th><th class='hide-s'>Δ mgmt</th></tr>");
oth.forEach(a=>{const b=B.get(a.emp_id),tr=el("tr"),nm=el("td","l",a.name);nm.append(el("span","sub show-s",a.position));const vv=el("td","",vNum(a.value));tr.append(nm,el("td","hide-s l",a.position),vv,vDelta(b.value,a.value),vDelta(b.eff_total,a.eff_total));const mg=vDelta(b.eff_mgmt,a.eff_mgmt);mg.classList.add("hide-s");tr.append(mg);t.append(tr)});
const tb=(m.before||[]).filter(r=>A.has(r.emp_id)),ta=(m.after||[]).filter(r=>B.has(r.emp_id));box.append(w)}
/* the company */
box.append(el("h2","","Company"));const D=(VW.days||[]),bd=D.filter(d=>d.captured<m.at).slice(-1),ad=D.filter(d=>d.captured>=m.at&&(!m.next_at||d.captured<m.next_at));
[w,t]=vTable("<tr><th class='l'>Measure</th><th>Before</th><th>After</th><th>Change</th></tr>");
vRow(t,"Total secretary value",vSum(m.before||[],"value"),vSum(m.after||[],"value"));vRow(t,"Total effectiveness",vSum(m.before||[],"eff_total"),vSum(m.after||[],"eff_total"));
const b1=bd[0]||{},nA=ad.length,ex=nA?"avg of "+nA+" day"+(nA===1?"":"s"):"next 18:00 report";
vRow(t,"Daily income",b1.income,nA?vAvg(ad,"income"):null,true,ex);vRow(t,"Customers",b1.customers,nA?vAvg(ad,"customers"):null,false,ex);
vRow(t,"Made / received",b1.made,nA?vAvg(ad,"made"):null,false,ex);vRow(t,"Sold",b1.sold,nA?vAvg(ad,"sold"):null,false,ex);vRow(t,"Sold worth",b1.worth,nA?vAvg(ad,"worth"):null,true,ex);
const ppe=d=>d&&d.made!=null&&d.totEff?Math.round(d.made/d.totEff*1000)/10:null;const pa=ad.map(ppe).filter(v=>v!=null);
const tr2=el("tr");tr2.append(el("td","l","Made per 100 effectiveness"),el("td","",ppe(b1)==null?"—":String(ppe(b1))));const pc=el("td","",pa.length?String(Math.round(pa.reduce((x,y)=>x+y,0)/pa.length*10)/10):"—");pc.append(el("span","sub","unproven measurement"));tr2.append(pc,el("td","dim",""));t.append(tr2);
box.append(w);if(bd.length)box.append(el("p","s","Before = the "+md(b1.day)+" report ("+vWd(b1.day)+"). After = "+(nA?ad.map(d=>md(d.day)+" ("+vWd(d.day)+")").join(", "):"no report since the move yet")+"."));
/* flags: everything else that changed while this comparison ran */
const fl=[];(m.events||[]).forEach(e=>{const at=" ("+T(e.at)+")";if(e.kind==="move")fl.push("Another move in the same period: "+(e.name||"?")+" "+(e.from||"—")+" → "+(e.to||"—")+at);
else if(e.kind==="join")fl.push((e.name||"Someone")+" joined"+(e.to?" as "+e.to:"")+at);else if(e.kind==="leave")fl.push((e.name||"Someone")+" left"+(e.from?" ("+e.from+")":"")+at);
else if(e.kind==="secretary_on")fl.push("Secretary values started"+at);else if(e.kind==="secretary_off")fl.push("Secretary values stopped (no secretary)"+at)});
(m.after||[]).forEach(a=>{const b=B.get(a.emp_id);if(!b)return;const parts=[];[["eff_addict","addiction"],["eff_inact","inactivity"],["eff_settled","settled in"]].forEach(x=>{const d=(a[x[0]]||0)-(b[x[0]]||0);if(d)parts.push(x[1]+" "+(d>0?"+":"")+d)});
if(a.st_man!==b.st_man||a.st_int!==b.st_int||a.st_end!==b.st_end)parts.push("stats trained");if(parts.length)fl.push(a.name+": "+parts.join(", "))});
ad.forEach(d=>{const p=[];Object.keys(d.prices||{}).forEach(n=>{const was=(b1.prices||{})[n],now=d.prices[n];if(was!=null&&now!=null&&was!==now)p.push(n+" price "+money(was)+" → "+money(now))});if(b1.ads!=null&&d.ads!=null&&d.ads!==b1.ads)p.push("ad budget "+money(b1.ads)+" → "+money(d.ads));if(d.out)p.push("sold out");if(d.full)p.push("storage full");if(p.length)fl.push(md(d.day)+": "+p.join(", "))});
if(bd.length&&ad.length&&ad.some(d=>vWd(d.day)!==vWd(b1.day)))fl.push("Different weekdays before and after - weekday swings can show up as a change.");
if(fl.length){const f=el("div","warn am");f.style.marginTop="8px";const d=el("div");d.append(el("b","","Other changes during this comparison"));fl.forEach(x=>d.append(el("div","s",x)));f.append(d);box.append(f)}
else box.append(el("p","s ok","No other changes seen during this comparison."));return box}
function drawValue(){if(!VW){app.append(el("p","dim","Loading the value watch…"));if(!VWLOAD)loadVW();if(!AS&&!ASLOAD)asLoad();return}
if(!VW.ok){app.append(el("p","bad",VW.error||"Couldn't load the value watch."));return}
const s=el("div","strip");s.append(el("span","tag "+(VW.secretary?"ok":""),VW.secretary?"Secretary in place":"No secretary values"),el("span","dim",VW.checked_at?"Employees last read "+T(VW.checked_at)+". "+(VW.secretary?"Read every 15 minutes; each role change is compared automatically.":"Read after each daily report and Update HUB."):"Not read yet - the next daily report or Update HUB reads it."));app.append(s);
if(!VW.secretary&&!(VW.moves||[]).length)app.append(el("p","dim","Values appear once the company has a secretary. From then on the Hub reads every employee's value every 15 minutes, and whenever someone changes role it compares the employee, everyone else and the company before and after the move - until the next move. Other changes in that time (addiction, inactivity, settled in, trains, joins/leaves, price, ads, sell-outs, full storage) are flagged."));
const cur=(VW.current||[]);if(cur.length){app.append(el("h2","","Current values"));const [w,t]=vTable("<tr><th class='l'>Employee</th><th class='l'>Position</th><th>Value</th><th>Eff</th><th class='hide-s'>Wage</th></tr>");
cur.slice().sort((a,b)=>(b.value||0)-(a.value||0)).forEach(r=>{const tr=el("tr");tr.append(el("td","l",r.name),el("td","l",r.position),el("td","amber",vNum(r.value)),el("td","",vNum(r.eff_total)),el("td","hide-s",vMoney(r.wage)));t.append(tr)});
const tv=vSum(cur,"value"),tr=el("tr");tr.append(el("td","l","Total"),el("td",""),el("td","amber",vNum(tv)),el("td","",vNum(vSum(cur,"eff_total"))),el("td","hide-s",vMoney(vSum(cur,"wage"))));tr.style.fontWeight="700";t.append(tr);app.append(w)}
const vd=(VW.days||[]).filter(d=>d.valueTotal!=null).slice(-14).reverse();
if(vd.length){app.append(el("h2","","Value vs daily income"));app.append(el("p","s","Torn doesn't say what the secretary's figure measures. If the employees' total tracks the daily income, it is money per day."));
const [w,t]=vTable("<tr><th class='l'>Day</th><th>Total value</th><th>Daily income</th><th>Value ÷ income</th></tr>");vd.forEach(d=>{const tr=el("tr");tr.append(el("td","l",md(d.day)+" "+vWd(d.day)),el("td","",vNum(d.valueTotal)),el("td","",vMoney(d.income)),el("td","",d.income?(Math.round(d.valueTotal/d.income*100))+"%":"—"));t.append(tr)});app.append(w)}
const mv=VW.moves||[];app.append(el("h2","","Role changes"));if(!mv.length)app.append(el("p","dim","No role changes seen yet."));mv.forEach(m=>app.append(moveCard(m)))}
function drawEmployees(){app.append(empSwitch());if(EV==="suggested"){drawSuggested();return}if(EV==="value"){drawValue();return}
const L=OV.latest||{};const s=el("div","strip");
s.append(el("span","tag am",L.staff_from==="staff"?"Staff update "+T(L.staff_at):"Daily record "+(L.day?md(L.day):"")),el("span","dim",(L.trains_left==null?"":L.trains_left+" trains left · ")+"working stats and effectiveness as Torn showed them then."));app.append(s);
const w=el("div","tw"),t=el("table");t.innerHTML="<tr><th>Employee</th><th>Position</th><th>Eff</th><th class='hide-s'>Manual</th><th class='hide-s'>Intelligence</th><th class='hide-s'>Endurance</th><th>Wage</th><th class='hide-s'>Days</th><th class='hide-s'>Addiction</th><th class='hide-s'>Inactivity</th></tr>";
OV.employees.slice().sort((a,b)=>(b.eff||0)-(a.eff||0)).forEach(e=>{const tr=el("tr"),ef=el("td","",e.eff==null?"—":String(e.eff));ef.style.color=effCol(e.eff);ef.style.fontWeight="700";
const neg=v=>{const c=el("td","hide-s",v?String(v):"0");if(v)c.className="hide-s bad";return c};
tr.append(el("td","",e.name),el("td","dim",e.position),ef,el("td","hide-s",fmt(e.man)),el("td","hide-s",fmt(e.int)),el("td","hide-s",fmt(e.end)),el("td","",ms(e.wage)),el("td","hide-s",fmt(e.days)),neg(e.addiction),neg(e.inactivity));t.append(tr)});
w.append(t);app.append(w);app.append(effCheckCard());
const wt=OV.employees.reduce((a,e)=>a+(e.wage||0),0);app.append(el("p","dim",OV.employees.length+" employees · wages "+money(wt)+" a day. Wage changes count from the next daily report."))}
/* EFFICIENCY CHECK (Dec 22 2026, user: "A, with C running as a backup check occasionally"): after each daily read the
   Hub compares the equation's working-stats score (with the HR Management bonus when BUS2110 is verified) with
   Torn's own score for every employee (op overview: eff_check, ws_bonus). No Torn calls. */
function effCheckCard(){const C=OV.eff_check,B=OV.ws_bonus||{},c=el("div","card effchk");c.style.marginTop="12px";
const top=el("div");top.style.cssText="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap";
top.append(el("b","","Efficiency check"),el("span","tag "+(B.verified?"ok":"am"),B.verified?"HR Management ✓ +20% work stats":"HR Management not verified"));c.append(top);
if(!C){c.append(el("p","dim","Runs after the next daily read: the Hub's working-stats estimate for each employee is compared with Torn's own score."));return c}
const all=C.compared&&C.match===C.compared;
c.append(el("p",all?"ok":"amber",(all?"✓ ":"")+C.match+" of "+C.compared+" employees match Torn's working-stats score"+(C.day?" ("+md(C.day)+")":"")+"."));
if(C.diffs&&C.diffs.length){const t=el("table");t.innerHTML="<tr><th>Employee</th><th>Position</th><th>Estimate</th><th>Torn</th><th>Off by</th></tr>";
C.diffs.forEach(x=>{const tr=el("tr"),d=x.est-x.torn;tr.append(el("td","",x.name),el("td","dim",x.position),el("td","",String(x.est)),el("td","",String(x.torn)),el("td","amber",(d>0?"+":"")+d));t.append(tr)});
const w=el("div","tw");w.append(t);c.append(w)}
const n=[];if(C.moved)n.push(C.moved+" changed role since the day before (not compared)");if(C.unknown)n.push(C.unknown+" in a role with no stat requirement");
if(!B.verified)n.push(B.err?"BUS2110 couldn't be checked: "+B.err:"BUS2110 isn't on the director's completed courses, so no bonus is counted");
if(n.length)c.append(el("p","dim",n.join(" · ")+"."));return c}
function drawCollection(){const m=ME.me,V=ME.viewing,c=V?{id:V.company_id}:m.company,on=V?!(ME.warning&&(ME.warning.kind==="key"||ME.warning.kind==="level")):m.key.state==="ok",nr=nextRun(),L=(OV&&OV.latest)||{};
const hg=el("div","grid g3");hg.append(tile("Today's record",ME.today_captured?"Collected":"Not yet",ME.today_captured?"ok":"amber",ME.today_captured?T(ME.today_captured)+(ME.today_source&&SRC[ME.today_source]?" · "+SRC[ME.today_source]:""):"report day "+ME.day),
tile("Staff updates",ME.today_trains_left===0?"Done for today":ME.today_staff_at?"Last "+T(ME.today_staff_at):ME.today_captured?"Every 15 min":"After the record",ME.today_trains_left===0?"ok":"",ME.today_trains_left==null?"":ME.today_trains_left+" trains left"),
tile("Next daily read",on?nr.in:"Paused",on?"":"bad",on?nr.at+" TCT":"no usable key"));app.append(hg);
app.append(el("p","dim","The Hub reads your company from 18:05 TCT every 5 minutes until Torn has processed the day (by 19:00), then stops. After that it updates your employees and trains every 15 minutes until no trains are left. The list of all companies (Rankings) is checked every 30 minutes."));
if((V||m.director)&&c&&on){const pb=el("button","b2","Update HUB");pb.type="button";const pn=el("p","dim","");const wait=ME.pull_ready_in||0;
const idle=ME.today_captured?"Today's record is stored; this updates your employees and trains from Torn now. Once a minute.":"Reads today's report from Torn now. Once a minute.";
pn.textContent=wait>0?"Available again in "+Math.max(1,Math.ceil(wait/1000))+" s.":idle;if(wait>0){pb.disabled=true;setTimeout(()=>{pb.disabled=false;pn.textContent=idle},wait+300)}   /* Dec 19 2026: 1-minute cooldown, the button comes back by itself */
pb.onclick=()=>pull(pb);app.append(pb,pn)}
app.append(el("h2","","Collection log"),logRows(60))}
async function pull(pb){pb.disabled=true;const old=pb.textContent;pb.textContent="Updating…";const r=await api("pull",{});
if(r.ok){const res=r.result||{};const ok=res.company==="done"||res.staff==="done";say(res.company==="done"?"Today's record is stored.":res.staff==="done"?"Employees and trains updated.":res.company==="notyet"?"Torn is still showing yesterday's figures. Try again in a few minutes.":(res.company||res.staff||"").startsWith("fail")?"Torn didn't answer: "+(res.company||res.staff).slice(6):"Nothing new.",ok);load()}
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
      await runStaff(env).catch(e => log(env, "staff", false, "crashed: " + (e && e.message)));
      // Dec 18 2026: the employee value watch, every 15 minutes while a secretary is in place (runValues)
      await runValues(env).catch(e => log(env, "values", false, "crashed: " + (e && e.message)));
      // Dec 17 2026: Torn's company snapshot (pullSnapshot); last, so it never delays the above. First hourly; then the
      // user: "Watch the logs and report back to me when a determination exists on if data stops updating, and if that
      // time changes at all each day, and why. Until then, request every 30 minutes, not hourly." -> every :00 and :30.
      // (Back to hourly = drop "|| m === 30" once that is settled.)
      // Dec 19 2026: midnight-only (see snapNeeded) - was every :00 and :30 all day while its timing was being watched
      if ((m === 0 || m === 30) && await snapNeeded(env)) await pullSnapshot(env).catch(e => log(env, "snapshot", false, "crashed: " + (e && e.message)));
      // Dec 19 2026: Rankings 18:00 band reads - every 5 minutes 18:05-18:40 and a last try at 19:00 (runBand)
      if ((h === 18 && m >= 5 && m <= 40) || (h === 19 && m === 0)) await runBand(env, h === 19).catch(e => log(env, "band", false, "crashed: " + (e && e.message)));
    })());
  },
};
