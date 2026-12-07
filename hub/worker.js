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
const MANUAL_GAP_MS = 10 * 60 * 1000;   // "pull now" from the script: once per 10 minutes per player
const REPORT_HOUR = 18;           // Torn's daily company report (TCT = UTC)
// DAILY READ WINDOW (user, Dec 7 2026: "move the hub read to 18:05 with reads every 5 minutes until a new record is
// captured. Once captured, no more polls. Sometimes Torn takes 15-30 minutes to fully process all company updates,
// so the timing which is normally 18:00 TCT can be delayed a bit." and "An update should happen by 19:00. If not,
// add a manual 'Update HUB' button with an alert that it failed to pull todays data.")
const WINDOW_START_MIN = 5;       // first daily read: 18:05
const WINDOW_LAST_HOUR = 19;      // last timed daily read: 19:00 - after it a missing day is reported (warning)
const FIELD_FROM_MIN = 30;        // the field (every company of a type) is read from 18:30, once Torn has usually
                                  // processed every company - read earlier, part of it would still be yesterday's
// STAFF UPDATES (user, Dec 7 2026, trains: "Start at 18:05 and end when there are no trains remaining, every 15
// minutes." / "Continue polling if all trains haven't been used. Only when 0 trains remain should the updates stop.")
const STAFF_GAP_MS = 15 * 60 * 1000 - 60 * 1000;   // 15 minutes between staff reads (a minute of slack for cron jitter)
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

// COLLECTION WARNING (user, Dec 6 2026: approved "If a timed run fails ... show a red line at the top of the script
// and on the Hub, instead of a day just quietly going missing"). One line or null, for the signed-in player only.
//   - Torn refused the stored key                          -> collection is paused until they sign in again
//   - a director's key is below Limited Access             -> the company can't be read
//   - (Dec 7 2026) today's record still missing after the 19:00 read -> "failed to pull today's data" + Update HUB
//     (the reason is added when Torn answered with an error, or still showed yesterday's figures)
// Before 19:00 TCT on a report day the 5-minute reads are still running, so nothing is reported.
function warningFor(u, todayCaptured, now) {
  now = now || Date.now();
  if (u.key_state === "bad") return {kind: "key", text: "Torn refused your stored key" + (u.key_err ? " (" + u.key_err + ")" : "") + ". Collection is paused until you sign in again with a working key."};
  if (!u.director || !u.company_id || u.key_state !== "ok") return null;
  if (u.key_level && u.key_level < 3) return {kind: "level", text: "Your stored key is below Limited Access, so your company can't be read. Sign in again with a Limited Access key."};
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
  // DIRECTORS ONLY (user, Dec 6 2026): a player who isn't a company director gets an error and nothing is stored.
  if (!director) return fail("Torn Company Director is for company directors only. Torn doesn't list " + String(prof.name || "this player") +
    " as the director of a company, so nothing was stored.", 403, {not_director: true});
  const now = Date.now();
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
    return "fail: " + (e.code ? "Torn " + e.code : e.message);
  }
  // v2 applications + news (non-fatal: the day is still stored without them). The script turns this raw answer into
  // the same shape the Company Console built from Torn, so every tab reads it unchanged.
  try { await sleep(TORN_GAP_MS); const a = await torn(`https://api.torn.com/v2/company/applications?key=${encodeURIComponent(key)}`); d.applications_v2 = Array.isArray(a && a.applications) ? a.applications : []; }
  catch (e) { d.applications_v2 = null; }
  try { await sleep(TORN_GAP_MS); const n = await torn(`https://api.torn.com/v2/company/news?striptags=true&limit=100&sort=DESC&cat=all&key=${encodeURIComponent(key)}`);
    const list = n && (n.news || n.company_news); d.news_v2 = Array.isArray(list) ? list : list && typeof list === "object" ? Object.keys(list).map(k => Object.assign({id: k}, list[k])) : null; }
  catch (e) { d.news_v2 = null; }
  const c = d.company || {};
  const cid = num(c.ID) || u.company_id;
  const prev = await env.DB.prepare("SELECT daily_income, daily_customers, weekly_income FROM company_day WHERE company_id = ? AND day < ? AND (source IS NULL OR source <> 'import') ORDER BY day DESC LIMIT 1").bind(cid, day).first();
  if (prev && prev.daily_income === num(c.daily_income) && prev.daily_customers === num(c.daily_customers) && prev.weekly_income === num(c.weekly_income)) {
    await pullFailed(env, u, "Torn was still showing yesterday's figures");
    return "notyet";
  }
  const trains = num(d.company_detailed && d.company_detailed.trains_available);
  await env.DB.prepare(`INSERT INTO company_day (company_id, day, captured, by_pid, rating, weekly_income, daily_income, weekly_customers, daily_customers, employees, data, source, trains_left)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(company_id, day) DO NOTHING`)
    .bind(cid, day, Date.now(), u.pid, num(c.rating), num(c.weekly_income), num(c.daily_income), num(c.weekly_customers), num(c.daily_customers),
          num(c.employees_hired), JSON.stringify(d), SOURCES[source] ? source : null, trains).run();
  await env.DB.prepare("UPDATE users SET last_pull = ?, pull_err = NULL, pull_err_at = NULL, company_id = ?, company_name = ?, company_type = ? WHERE pid = ?")
    .bind(Date.now(), cid, String(c.name || u.company_name || ""), num(c.company_type) || u.company_type, u.pid).run();
  return "done";
}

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

// everything one player's sign-in / Update HUB can fill in for today (the field only from 18:30, see FIELD_FROM_MIN)
async function collectFor(env, u, source) {
  const out = {company: await pullCompany(env, u, source), field: "skip"};
  if (u.company_type && fieldReady()) out.field = await pullField(env, u.company_type, [u]);
  return out;
}
function fieldReady(now) {
  const d = new Date(now || Date.now());
  return !(d.getUTCHours() === REPORT_HOUR && d.getUTCMinutes() < FIELD_FROM_MIN);
}

// STAFF UPDATE - one company's employees and trains for today's stored day, ONE Torn call (v1 detailed+employees).
// Stored next to the day's record (company_day.staff / staff_at / trains_left); the record itself - Torn's answer at
// the daily read - is never changed. The script shows the newest staff over the record. Returns "done" | "skip" |
// "fail: …". Used by the 15-minute runs (runStaff) and by Update HUB on a day that is already stored.
async function pullStaff(env, u) {
  if (!u.director || !u.company_id || u.key_state !== "ok" || !u.key_sealed) return "skip";
  const day = hubDay();
  const row = await env.DB.prepare("SELECT 1 FROM company_day WHERE company_id = ? AND day = ?").bind(u.company_id, day).first();
  if (!row) return "skip";
  let key; try { key = await openKey(env, u.key_sealed); } catch (e) { return "fail: stored key unreadable"; }
  let d;
  try { d = await torn(`https://api.torn.com/company/?selections=detailed,employees&key=${encodeURIComponent(key)}`); }
  catch (e) {
    if (e.code === 7) { await env.DB.prepare("UPDATE users SET director = 0, key_sealed = NULL, key_state = 'none', key_err = NULL WHERE pid = ?").bind(u.pid).run(); return "skip"; }
    await keyFailed(env, u, e);
    return "fail: " + (e.code ? "Torn " + e.code : e.message);
  }
  const trains = num(d.company_detailed && d.company_detailed.trains_available);
  const at = Date.now();
  const staff = {at, trains_left: trains, company_employees: d.company_employees || null, trains_available: trains};
  await env.DB.prepare("UPDATE company_day SET staff = ?, staff_at = ?, trains_left = ? WHERE company_id = ? AND day = ?")
    .bind(JSON.stringify(staff), at, trains, u.company_id, day).run();
  return "done";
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
  // the field of every company type that has at least one signed-in player
  const byType = {};
  users.forEach(u => { if (u.company_type) (byType[u.company_type] = byType[u.company_type] || []).push(u); });
  const fields = [];
  if (fieldReady()) for (const t of Object.keys(byType)) fields.push(`${t}: ${await pullField(env, Number(t), byType[t])}`);
  // housekeeping: the run log keeps 60 days
  await env.DB.prepare("DELETE FROM run_log WHERE at < ?").bind(Date.now() - 60 * 864e5).run();
  // nothing new this run (every company already stored, fields done): no log line, so the 5-minute runs don't flood it
  if (!done && !bad && !notyet && !fields.some(f => !f.endsWith(": have"))) return "nothing to do";
  const note = `day ${hubDay()} | companies: ${done} read, ${have} already had, ${notyet} not processed by Torn yet, ${bad} failed | fields: ${fields.join("; ") || "from 18:30"}`;
  await log(env, "daily", bad === 0 && !fields.some(f => f.includes("fail")), note);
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
  const u = await env.DB.prepare("SELECT * FROM users WHERE pid = ?").bind(pid).first();
  // LOGGED OUT = no stored key (user, Dec 6 2026: "Logging out would stop collection"). Logging out removes the
  // key, and a player with no key is signed out on EVERY device - an old session stops working without any
  // session list to keep. (A key Torn rejected, state 'bad', still lets them in to see why and sign in again.)
  if (!u || u.key_state === "none") return fail("Sign in again.", 401, {signin: true});
  const op = String(b.op || "");
  // DIRECTORS ONLY: a stored player who isn't (or is no longer) a director can only log out.
  if (!u.director && !["signout", "logout", "logout_delete", "forget"].includes(op))
    return fail("Torn Company Director is for company directors only.", 403, {not_director: true, signin: true});
  const signedOut = {"Set-Cookie": setCookie("", 0)};

  // A company's stored days are its DIRECTOR's alone (user, Dec 6 2026: "Directors only.").
  const directorOnly = () => (!u.director || !u.company_id) ? fail("Only your company's director can see or change its stored days.", 403, {director_only: true}) : null;

  if (op === "me") {
    const last = await env.DB.prepare("SELECT at, ok, note FROM run_log WHERE kind = 'daily' ORDER BY id DESC LIMIT 1").first();
    const today = u.director && u.company_id ? await env.DB.prepare("SELECT captured, source, staff_at, trains_left FROM company_day WHERE company_id = ? AND day = ?").bind(u.company_id, hubDay()).first() : null;
    return json({ok: true, me: publicUser(u), day: hubDay(), today_captured: today ? today.captured : null, today_source: today ? today.source : null,
      last_run: last ? {at: last.at, ok: !!last.ok} : null, warning: warningFor(u, today ? today.captured : null),
      pull_ready_in: u.last_manual ? Math.max(0, MANUAL_GAP_MS - (Date.now() - u.last_manual)) : 0,
      settings_updated: ((await env.DB.prepare("SELECT updated FROM user_settings WHERE pid = ?").bind(pid).first()) || {}).updated || null,
      today_staff_at: today ? today.staff_at || null : null, today_trains_left: today ? today.trains_left : null,
      schedule: "18:05 TCT daily, every 5 minutes until Torn has processed the day (last try 19:00); staff every 15 minutes until 0 trains"});
  }

  if (op === "pull") {
    if (u.key_state !== "ok") return fail("Your stored key isn't usable - sign in again.", 409, {signin: true});
    if (u.last_manual && Date.now() - u.last_manual < MANUAL_GAP_MS) return fail("Update HUB can be used once every 10 minutes.", 429, {retry_in: MANUAL_GAP_MS - (Date.now() - u.last_manual)});
    await env.DB.prepare("UPDATE users SET last_manual = ? WHERE pid = ?").bind(Date.now(), pid).run();
    // UPDATE HUB (Dec 7 2026): today missing -> the daily read now (with the rollover check); today stored -> a staff
    // update (employees + trains) - a stored day's figures never change.
    const stored = await env.DB.prepare("SELECT 1 FROM company_day WHERE company_id = ? AND day = ?").bind(u.company_id, hubDay()).first();
    const r = stored ? {company: "have", staff: await pullStaff(env, u), field: "skip"} : await collectFor(env, u, "pull");
    return json({ok: true, result: r, day: hubDay()});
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
    const r = await env.DB.prepare("SELECT updated, data FROM user_settings WHERE pid = ?").bind(pid).first();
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
    return json({ok: true, day: r.day, captured: r.captured, source: r.source, data, staff, staff_at: r.staff_at || null, trains_left: r.trains_left});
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
    const key = await withKey(); if (!key) return hit ? json({ok: true, at: hit.at, data: JSON.parse(hit.v), stale: true}) : fail("Your stored key isn't usable - sign in again.", 409, {signin: true});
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
    const key = await withKey(); if (!key) return fail("Your stored key isn't usable - sign in again.", 409, {signin: true});
    await env.DB.prepare("UPDATE users SET last_check = ? WHERE pid = ?").bind(Date.now(), pid).run();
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
    }
    return json({ok: true});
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
    if (wipe && u.director && u.company_id) await env.DB.prepare("DELETE FROM company_day WHERE company_id = ?").bind(u.company_id).run();
    // the opt-in synced settings are this player's data too
    if (wipe) await env.DB.prepare("DELETE FROM user_settings WHERE pid = ?").bind(pid).run();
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
//   collection (op pull force:true, once per 10 minutes), each day's source + an "Imported" tag, and - directors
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

const ACCOUNT_PAGE = PAGE_HEAD("Torn Company Director Hub") + `
<h1>Torn Company Director Hub</h1>
<p class="dim">Records your company once a day at 19:00 Torn time, whether or not you have Torn open.</p>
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
async function api(op,extra){const r=await fetch("/api",{method:"POST",headers:{"Content-Type":"application/json"},credentials:"same-origin",body:JSON.stringify(Object.assign({op},extra||{}))});
const d=await r.json();if(d.signin){location.href="/signin";throw new Error("signin")}return d}
const D=s=>{const d=new Date(s+"T12:00:00Z");return d.toLocaleDateString("en-GB",{weekday:"short",day:"numeric",month:"short",year:"numeric",timeZone:"UTC"})};
const T=ms=>ms?new Date(ms).toISOString().slice(11,16)+" TCT":"";
const DT=ms=>ms?new Date(ms).toLocaleDateString("en-GB",{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"}):"—";
const size=b=>b>=1048576?(b/1048576).toFixed(1)+" MB":b>=1024?Math.round(b/1024)+" KB":(b||0)+" bytes";
const SRC={signin:"first sign-in",timer:"timer",retry:"retry",pull:"Update HUB",import:"imported from Company Console"};
const mins=ms=>Math.max(1,Math.ceil(ms/60000));
const cell=(k,v,c)=>{const e=el("div","cell");e.append(el("div","k",k),el("div","v"+(c?" "+c:""),v));return e};
const tile=(k,v,c,s)=>{const e=el("div","tile");e.append(el("div","k",k),el("div","v"+(c?" "+c:""),v));if(s)e.append(el("div","k",s));return e};
function nextRun(){const n=new Date(),t=new Date(Date.UTC(n.getUTCFullYear(),n.getUTCMonth(),n.getUTCDate(),19,0,0));if(t<=n)t.setUTCDate(t.getUTCDate()+1);
const m=Math.round((t-n)/60000);return {in:Math.floor(m/60)+"h "+(m%60)+"m",at:DT(t.getTime())+", 19:00"}}
let ME=null,DATA=null,showAll=false;
async function load(){try{const a=await api("me"),b=await api("data");if(!a.ok||!b.ok){say((a.error||b.error)||"Could not load.",false);return}ME=a;DATA=b;draw()}
catch(e){if(e.message!=="signin")say("Couldn't reach the Hub - try again.",false)}}
function draw(){const m=ME.me,c=m.company,d=DATA;app.textContent="";
// --- collection warning (user approved: a red line instead of a day quietly going missing) ---
if(ME.warning){const w=el("div","warn");w.setAttribute("role","alert");const t=el("div");t.append(el("b","","Collection problem"),el("div","",ME.warning.text));w.append(t);app.append(w)}
// --- Logged in as ---
app.append(el("h2","","Logged in as"));
const card=el("div","card"),who=el("div","who"),nm=el("div");const b=el("b","",m.name+" ");b.append(el("span","id","["+m.id+"]"));nm.append(b,el("div","dim",c?c.name:"No company on record"));
who.append(nm);if(c)who.append(el("span","badge",m.director?"Director":"Employee"));card.append(who);
const g=el("div","grid");g.append(cell("Signed in since",DT(m.since)),cell("Stored key",m.key.state==="ok"?"Working":m.key.state==="bad"?"Rejected by Torn":"Removed",m.key.state==="ok"?"ok":"bad"),
cell("Key access",({1:"Public",2:"Minimal",3:"Limited",4:"Full"})[m.key.level]||"Unknown"));card.append(g);
if(m.key.state==="bad")card.append(el("p","bad","Torn refused your stored key"+(m.key.error?" ("+m.key.error+")":"")+". Collection is paused - sign in again with a working key."));
if(m.director&&m.key.level&&m.key.level<3)card.append(el("p","bad","This key is below Limited Access, so your company can't be read. Sign in again with a Limited Access key."));
card.append(el("p","dim","Your key is stored encrypted on the Hub and used only by its daily timer."));
if(m.key.state!=="ok"){const si=el("button","b1 full","Sign in again");si.type="button";si.onclick=()=>location.href="/signin";card.append(si)}
app.append(card);
// --- Hub collection ---
app.append(el("h2","","Hub collection"));
const hg=el("div","grid"),nr=nextRun(),on=m.key.state==="ok";
hg.append(tile("Today's record",!m.director?"Not a director":ME.today_captured?"Collected":"Not yet",ME.today_captured?"ok":"amber",ME.today_captured?T(ME.today_captured):"report day "+ME.day),
tile("Last timed run",ME.last_run?(ME.last_run.ok?"OK":"Had a problem"):"None yet",ME.last_run?(ME.last_run.ok?"ok":"bad"):"",ME.last_run?DT(ME.last_run.at)+", "+T(ME.last_run.at):"first run at 19:00 TCT"),
tile("Next run",on?nr.in:"Paused",on?"":"bad",on?nr.at:"no usable key"));app.append(hg);
// PULL DATA (user, Dec 6 2026: "add an option to run another data pull as well") - reads the company from Torn
// now and replaces today's stored record with the fresher read. Once every 10 minutes (the Hub enforces it).
if(m.director&&c&&on){const pb=el("button","b2 full","Update HUB");pb.type="button";const pn=el("p","dim","");
const wait=ME.pull_ready_in||0;pn.textContent=wait>0?"Available again in "+mins(wait)+" min.":(ME.today_captured?"Today's record is stored; this updates your employees and trains. Once every 10 minutes.":"Reads today's report from Torn now. Once every 10 minutes.");if(wait>0)pb.disabled=true;
pb.onclick=async()=>{pb.disabled=true;pb.textContent="Updating…";const r=await api("pull",{});
if(r.ok){const res=r.result||{};const ok=res.company==="done"||res.staff==="done";say(res.company==="done"?"Today's record is stored.":res.staff==="done"?"Employees and trains updated.":res.company==="notyet"?"Torn is still showing yesterday's figures. Try again in a few minutes.":(res.company||res.staff||"").startsWith("fail")?"Torn didn't answer: "+(res.company||res.staff).slice(6):"Nothing new.",ok);load()}
else{say(r.retry_in?"Update HUB can be used again in "+mins(r.retry_in)+" min.":(r.error||"Could not update."),false);pb.textContent="Update HUB"}};app.append(pb,pn)}
// --- data ---
app.append(el("h2","","Your company's data on the Hub"));
if(!c){app.append(el("p","dim","No company is on record for you, so nothing is stored."))}
else if(d.director_only){app.append(el("p","dim","Your company's stored days can be seen only by its director."))}
else{const tg=el("div","grid two");tg.append(tile("Days recorded",String(d.days.length),"amber",d.imported?(d.days.length-d.imported)+" collected · "+d.imported+" imported":""),tile("Stored size",size(d.bytes)),
tile("First day",d.days.length?D(d.days[d.days.length-1].day):"—"),tile("Latest day",d.days.length?D(d.days[0].day):"—"));app.append(tg);
const what=el("div","card");what.append(el("b","","Each day's record holds"),el("p","dim","Rating, daily and weekly income and customers; company funds, popularity, efficiency, environment and advertising budget; every employee's position, working stats, effectiveness and wage; stock, prices and amounts sold."),
el("p","dim",(d.imported?"Imported days hold what the Company Console recorded: no per-employee wages or raw working stats. ":"")+"Readable only by the director of "+c.name+"."));app.append(what);
if(m.last_import)app.append(el("p","dim","Last import: "+DT(m.last_import.at)+", "+T(m.last_import.at)+" · "+m.last_import.added+" day"+(m.last_import.added===1?"":"s")+" added, "+m.last_import.skipped+" skipped (already on the Hub)"+(m.last_import.invalid?", "+m.last_import.invalid+" not usable":"")+"."));
if(d.days.length){const list=el("div","days");(showAll?d.days:d.days.slice(0,5)).forEach(x=>{const row=el("div","day"),t=el("div"),nb=el("b","",D(x.day));if(x.source==="import")nb.append(el("span","tag","Imported"));
t.append(nb,el("div","k",(x.source==="import"?"from Company Console · recorded "+T(x.captured):"collected "+DT(x.captured)+", "+T(x.captured)+(x.source&&SRC[x.source]?" · "+SRC[x.source]:""))+" · "+size(x.bytes)));row.append(t);
if(m.director){const del=el("button","b5","✕");del.type="button";del.setAttribute("aria-label","Delete the record for "+D(x.day));del.title="Delete this day";
del.onclick=async()=>{if(!confirm("Delete the stored record for "+D(x.day)+"? This cannot be undone."))return;del.disabled=true;const r=await api("delete_day",{day:x.day});if(r.ok){say("Deleted "+D(x.day)+".",true);load()}else{say(r.error||"Could not delete.",false);del.disabled=false}};row.append(del)}
list.append(row)});
if(d.days.length>5){const row=el("div","day"),mb=el("button","b5 full",showAll?"Show fewer":"Show all "+d.days.length+" days");mb.type="button";mb.style.width="100%";mb.onclick=()=>{showAll=!showAll;draw()};row.append(mb);list.append(row)}
app.append(list)}
}
// --- shared ---
app.append(el("h2","","Shared data"));
const sh=el("div","card"),sg=el("div","grid two");sg.append(cell("Companies of your type",d.field.companies===null?"—":String(d.field.companies)),cell("Days captured",String(d.field.days)));
sh.append(sg,el("p","dim","The daily list of companies of your type is public Torn data. It is shared with other signed-in players of the same company type and isn't tied to you, so it is not removed when you delete your data."));app.append(sh);
// --- data and log out: the four actions grouped and stacked at the bottom (user, Dec 6 2026: "Log Out should have 3
// separate options. Stack these options ontop of eachother at the bottom of the page so that they're grouped together,
// with the 'Delete my companies data' button." - Logout - Continue Collection / Stop Collection / Stop Collection &
// Delete Data) ---
app.append(el("h2","","Data and log out"));
const grp=el("div","card stack");
const act=(cls,label,note,fn,off)=>{const bt=el("button",cls+" full",label);bt.type="button";if(off)bt.disabled=true;bt.onclick=()=>fn(bt);grp.append(bt,el("p","dim",note))};
// DOWNLOAD MY DATA (user approved, Dec 6 2026) - one JSON file of every stored day, saved on this device
if(m.director&&c)act("b5","Download my data","Saves every stored day for "+c.name+" as one JSON file on this device.",async bt=>{bt.disabled=true;
try{const r=await api("export");if(!r.ok){say(r.error||"Could not download.",false);return}
const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([JSON.stringify(r,null,1)],{type:"application/json"}));
a.download="torn-company-director-"+c.id+"-"+new Date().toISOString().slice(0,10)+".json";document.body.append(a);a.click();a.remove();
setTimeout(()=>URL.revokeObjectURL(a.href),5000);say("Downloaded "+r.days.length+" stored day"+(r.days.length===1?"":"s")+".",true)}finally{bt.disabled=false}},!d.days.length);
if(m.director&&c)act("b3","Delete my company's data","Deletes every stored day for "+c.name+", including imported days. You stay signed in and collection continues from the next run.",async bt=>{
if(!confirm("Delete all "+d.days.length+" stored days for "+c.name+"? This cannot be undone. You stay signed in and collection continues from the next run."))return;bt.disabled=true;
const r=await api("delete_data");if(r.ok){say("All stored days deleted.",true);load()}else{say(r.error||"Could not delete.",false);bt.disabled=false}},!d.days.length);
act("b2","Logout - Continue Collection","Signs this browser out. Your key stays on the Hub and daily collection continues.",async bt=>{
bt.disabled=true;const r=await api("signout");if(r.ok)location.href="/signin?bye=1";else{say(r.error||"Could not log out.",false);bt.disabled=false}});
act("b2","Logout - Stop Collection","Removes your stored key and signs you out everywhere, so daily collection stops. Your stored days are kept for when you sign in again.",async bt=>{
if(!confirm("Log out and stop collection? Your stored key is removed and the Hub stops recording your company. Your stored days are kept."))return;
bt.disabled=true;const r=await api("logout");if(r.ok)location.href="/signin?out=1";else{say(r.error||"Could not log out.",false);bt.disabled=false}});
act("b4","Logout - Stop Collection & Delete Data",m.director&&c?"Removes your stored key, every stored day for "+c.name+" and any synced settings, and signs you out everywhere. This cannot be undone.":"Removes your stored key and signs you out everywhere. This cannot be undone.",()=>{
const ul=$("vl");ul.textContent="";ul.append(el("li","","Your stored Torn API key"));
if(m.director&&c)ul.append(el("li","",(d.days.length?"All "+d.days.length+" stored day"+(d.days.length===1?"":"s"):"Any stored days")+" for "+c.name));
if(ME.settings_updated)ul.append(el("li","","Your synced settings (position requirements, roster plan, wage rules)"));
ul.append(el("li","","Daily collection with your key stops"));$("vc").value="";$("vy").disabled=true;$("veil").style.display="flex";$("vc").focus()});
app.append(grp)}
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
<p class="dim">Records your company once a day at 19:00 Torn time, whether or not you have Torn open.</p>
<table>
<tr><td>Data storage</td><td>Your API key, encrypted. Your company's daily record. The public list of companies of your type.</td></tr>
<tr><td>Data sharing</td><td>Your company's record: only your company's director. The public company list: signed-in players with the same company type.</td></tr>
<tr><td>Purpose of use</td><td>Daily company history and star-rating tracking.</td></tr>
<tr><td>Key storage</td><td>Stored encrypted on this Hub, used only by its daily timer. Never shown again or sent anywhere but Torn. You can remove it at any time.</td></tr>
<tr><td>Key access level</td><td>Limited Access (a director's company data needs it).</td></tr>
<tr><td>Who can sign in</td><td>Company directors only.</td></tr>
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
(m.director?"Today's record is being collected now, and then every day at 19:00 Torn time.":"The Hub records a company through its director's key.")+
(m.director&&m.key.level&&m.key.level<3?" This key is below Limited Access, so the company read will fail - sign in again with a Limited Access key.":"")+" Opening your account…",true);
setTimeout(()=>{location.href="/"},1200)}}
catch(x){show("Couldn't reach the Hub - try again.",false)}b.disabled=false});
</script></body></html>`;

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
      if (url.pathname === "/ping" && req.method === "GET") return new Response("Torn Company Director Hub is running.", {headers: {"Content-Type": "text/plain; charset=utf-8", "X-Robots-Tag": "noindex"}});
      if (url.pathname === "/" && req.method === "GET") {
        // the account page for a signed-in player; anyone else goes to the sign-in page
        const pid = await readSession(env, cookieSession(req));
        const u = pid ? await env.DB.prepare("SELECT key_state, director FROM users WHERE pid = ?").bind(pid).first() : null;
        if (!u || u.key_state === "none" || !u.director) return new Response(null, {status: 302, headers: {Location: "/signin", "Cache-Control": "no-store"}});
        return new Response(ACCOUNT_PAGE, {headers: {"Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex",
          "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff"}});
      }
      return fail("Not found.", 404);
    } catch (e) {
      return fail("Something went wrong on the Hub.", 500);
    }
  },
  // Dec 7 2026: 18:05-18:55 every 5 minutes + every 15 minutes the rest of the day (wrangler.toml).
  //   18:05-19:00 -> the daily read (19:00 is its last try);  every run -> staff updates that are due.
  async scheduled(event, env, ctx) {
    if (!env.DB || !env.TCD_SECRET) return;
    const t = new Date(event && event.scheduledTime ? event.scheduledTime : Date.now());
    const h = t.getUTCHours(), m = t.getUTCMinutes();
    const daily = (h === REPORT_HOUR && m >= WINDOW_START_MIN) || (h === WINDOW_LAST_HOUR && m < 5);
    ctx.waitUntil((async () => {
      if (daily) await runDaily(env).catch(e => log(env, "daily", false, "crashed: " + (e && e.message)));
      await runStaff(env).catch(e => log(env, "staff", false, "crashed: " + (e && e.message)));
    })());
  },
};
