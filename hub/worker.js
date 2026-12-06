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
//   - Per director per day: ONE call (company profile+detailed+employees+stock in one request).
//   - Per company type per day: one company-search call per 100 companies, made with ONE player's key.
//   - Work that is already done for the day is never repeated, so the retry runs cost nothing when all is well.
//
// ROUTES
//   GET  /            a plain "it's running" line (no data)
//   POST /login       {key}                 -> {ok, session, me}      sign in / refresh the stored key
//   GET  /signin      a small sign-in page for a browser (posts to /login). Added Dec 6 2026 so collection
//                     can start before the userscript exists; the script will sign in through /login itself.
//   POST /api         {s: session, op, ...} -> JSON                   everything the script reads (see OPS)
//   POST only for the script routes, so Torn PDA's PDA_httpPost works as well as GM_xmlhttpRequest.
//
// SETTINGS: binding DB (D1), secret TCD_SECRET (any long random text; changing it signs everyone out AND makes
// the stored keys unreadable - players then just sign in again).
// =====================================================================================================

const API_COMMENT = "TornCompanyDirector";
const SESSION_DAYS = 30;
const PAGE = 100;                 // Torn's company search page size
const MAX_PAGES = 40;             // safety cap: 4,000 companies of one type
const TORN_GAP_MS = 350;          // pause between Torn calls made with the same key
const MANUAL_GAP_MS = 10 * 60 * 1000;   // "pull now" from the script: once per 10 minutes per player
const REPORT_HOUR = 18;           // Torn's daily company report (TCT = UTC)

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
const json = (obj, status) => new Response(JSON.stringify(obj), {status: status || 200,
  headers: {"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...CORS}});
const fail = (msg, status, extra) => json({ok: false, error: msg, ...(extra || {})}, status || 400);
async function body(req) {
  const t = await req.text();
  if (t.length > 200000) throw new Error("request too large");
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
});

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
  await env.DB.prepare(`INSERT INTO users (pid, name, key_sealed, key_state, key_err, key_level, company_id, company_name, company_type, director, created, last_login)
      VALUES (?1, ?2, ?3, 'ok', NULL, ?4, ?5, ?6, ?7, ?8, ?9, ?9)
      ON CONFLICT(pid) DO UPDATE SET name = ?2, key_sealed = ?3, key_state = 'ok', key_err = NULL, key_level = ?4,
        company_id = ?5, company_name = ?6, company_type = ?7, director = ?8, last_login = ?9`)
    .bind(pid, String(prof.name || ""), await sealKey(env, key), info ? num(info.access_level) : null,
          cid, cid ? String(job.company_name || "") : null, cid ? num(job.company_type) : null, director ? 1 : 0, now).run();
  const u = await env.DB.prepare("SELECT * FROM users WHERE pid = ?").bind(pid).first();
  // start collecting straight away instead of waiting for 19:00 (only what today is still missing)
  ctx.waitUntil(collectFor(env, u).catch(() => {}));
  return json({ok: true, session: await makeSession(env, pid), me: publicUser(u), day: hubDay()});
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

// One director's own company for today's report day. Returns "done" | "have" | "skip" | "fail: …".
async function pullCompany(env, u, force) {
  if (!u.director || !u.company_id || u.key_state !== "ok" || !u.key_sealed) return "skip";
  const day = hubDay();
  if (!force) {
    const have = await env.DB.prepare("SELECT 1 FROM company_day WHERE company_id = ? AND day = ?").bind(u.company_id, day).first();
    if (have) return "have";
  }
  let key; try { key = await openKey(env, u.key_sealed); } catch (e) { return "fail: stored key unreadable"; }
  let d;
  try { d = await torn(`https://api.torn.com/company/?selections=profile,detailed,employees,stock&key=${encodeURIComponent(key)}`); }
  catch (e) {
    // 7 = "incorrect ID-entity relation": no longer the director of a company
    if (e.code === 7) { await env.DB.prepare("UPDATE users SET director = 0 WHERE pid = ?").bind(u.pid).run(); return "skip"; }
    await keyFailed(env, u, e);
    return "fail: " + (e.code ? "Torn " + e.code : e.message);
  }
  const c = d.company || {};
  const cid = num(c.ID) || u.company_id;
  await env.DB.prepare(`INSERT INTO company_day (company_id, day, captured, by_pid, rating, weekly_income, daily_income, weekly_customers, daily_customers, employees, data)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(company_id, day) DO UPDATE SET captured = excluded.captured, by_pid = excluded.by_pid, rating = excluded.rating,
        weekly_income = excluded.weekly_income, daily_income = excluded.daily_income, weekly_customers = excluded.weekly_customers,
        daily_customers = excluded.daily_customers, employees = excluded.employees, data = excluded.data`)
    .bind(cid, day, Date.now(), u.pid, num(c.rating), num(c.weekly_income), num(c.daily_income), num(c.weekly_customers), num(c.daily_customers),
          num(c.employees_hired), JSON.stringify(d)).run();
  await env.DB.prepare("UPDATE users SET last_pull = ?, company_id = ?, company_name = ?, company_type = ? WHERE pid = ?")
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

// everything one player's sign-in / "pull now" can fill in for today
async function collectFor(env, u, force) {
  const out = {company: await pullCompany(env, u, force), field: "skip"};
  if (u.company_type) out.field = await pullField(env, u.company_type, [u]);
  return out;
}

// THE TIMED RUN (19:00 TCT + retries, see wrangler.toml). Does only what today's report day is still missing.
async function runDaily(env) {
  const users = (await env.DB.prepare("SELECT * FROM users WHERE key_state = 'ok' AND key_sealed IS NOT NULL").all()).results || [];
  let done = 0, have = 0, bad = 0;
  // own companies: one director per company is enough (two directors can't exist, but a key may be stored twice
  // over time) - the first key that works wins
  const seen = new Set();
  for (const u of users) {
    if (!u.director || !u.company_id || seen.has(u.company_id)) continue;
    const r = await pullCompany(env, u, false);
    if (r === "done") { done++; seen.add(u.company_id); await sleep(TORN_GAP_MS); }
    else if (r === "have") { have++; seen.add(u.company_id); }
    else if (r.startsWith("fail")) bad++;
  }
  // the field of every company type that has at least one signed-in player
  const byType = {};
  users.forEach(u => { if (u.company_type) (byType[u.company_type] = byType[u.company_type] || []).push(u); });
  const fields = [];
  for (const t of Object.keys(byType)) fields.push(`${t}: ${await pullField(env, Number(t), byType[t])}`);
  // housekeeping: the run log keeps 60 days
  await env.DB.prepare("DELETE FROM run_log WHERE at < ?").bind(Date.now() - 60 * 864e5).run();
  const note = `day ${hubDay()} | companies: ${done} read, ${have} already had, ${bad} failed | fields: ${fields.join("; ") || "none"}`;
  await log(env, "daily", bad === 0 && !fields.some(f => f.includes("fail")), note);
  return note;
}

// =====================================================================================================
// OPS - POST /api {s, op, ...}
//   me                      who am I, key state, what the Hub last did
//   pull                    read my company + my type's field now if today is missing (10-minute limit); force:true
//                           re-reads my own company even if today is already stored
//   history {days}          my company's stored days, summary columns only (default 120, max 800)
//   day {day}               my company's full stored record for one day (Torn's whole answer)
//   field {day}             the field of my company type on a day (default: latest complete capture)
//   field_days              which days the field was captured
//   stars {weeks}           per captured Sunday (default 8, max 52) + the latest day: for each rating, how many
//                           companies and their lowest / highest weekly income - what the star-threshold tracker draws
//   forget {data}           remove my stored key (data:true also deletes my company's stored days when I'm its
//                           director)
// =====================================================================================================
async function doApi(env, ctx, req) {
  let b; try { b = await body(req); } catch (e) { return fail(e.message); }
  const pid = await readSession(env, b.s);
  if (!pid) return fail("Sign in again.", 401, {signin: true});
  const u = await env.DB.prepare("SELECT * FROM users WHERE pid = ?").bind(pid).first();
  if (!u) return fail("Sign in again.", 401, {signin: true});
  const op = String(b.op || "");

  if (op === "me") {
    const last = await env.DB.prepare("SELECT at, ok, note FROM run_log WHERE kind = 'daily' ORDER BY id DESC LIMIT 1").first();
    const today = u.company_id ? await env.DB.prepare("SELECT captured FROM company_day WHERE company_id = ? AND day = ?").bind(u.company_id, hubDay()).first() : null;
    return json({ok: true, me: publicUser(u), day: hubDay(), today_captured: today ? today.captured : null,
      last_run: last ? {at: last.at, ok: !!last.ok} : null, schedule: "19:00 TCT daily, retried 19:20, 19:40, 21:00 and 23:00"});
  }

  if (op === "pull") {
    if (u.key_state !== "ok") return fail("Your stored key isn't usable - sign in again.", 409, {signin: true});
    if (u.last_manual && Date.now() - u.last_manual < MANUAL_GAP_MS) return fail("Already refreshed in the last 10 minutes.", 429, {retry_in: MANUAL_GAP_MS - (Date.now() - u.last_manual)});
    await env.DB.prepare("UPDATE users SET last_manual = ? WHERE pid = ?").bind(Date.now(), pid).run();
    const r = await collectFor(env, u, !!b.force);
    return json({ok: true, result: r, day: hubDay()});
  }

  if (op === "history") {
    if (!u.company_id) return json({ok: true, days: []});
    const n = Math.max(1, Math.min(800, Number(b.days) || 120));
    const rows = (await env.DB.prepare(`SELECT day, captured, rating, weekly_income, daily_income, weekly_customers, daily_customers, employees
        FROM company_day WHERE company_id = ? ORDER BY day DESC LIMIT ?`).bind(u.company_id, n).all()).results || [];
    return json({ok: true, company: u.company_id, days: rows});
  }

  if (op === "day") {
    if (!u.company_id) return fail("No company on record for you.", 404);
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

  if (op === "forget") {
    await env.DB.prepare("UPDATE users SET key_sealed = NULL, key_state = 'none', key_err = NULL WHERE pid = ?").bind(pid).run();
    if (b.data && u.director && u.company_id) await env.DB.prepare("DELETE FROM company_day WHERE company_id = ?").bind(u.company_id).run();
    return json({ok: true});
  }

  return fail("Unknown request.", 400);
}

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
<tr><td>Data sharing</td><td>Your company's record: only players of your company. The public company list: signed-in players with the same company type.</td></tr>
<tr><td>Purpose of use</td><td>Daily company history and star-rating tracking.</td></tr>
<tr><td>Key storage</td><td>Stored encrypted on this Hub, used only by its daily timer. Never shown again or sent anywhere but Torn. You can remove it at any time.</td></tr>
<tr><td>Key access level</td><td>Limited Access (a director's company data needs it).</td></tr>
</table>
<form id="f"><label for="k">Torn API key</label>
<input id="k" name="key" type="password" autocomplete="off" maxlength="16" required>
<button id="b" type="submit">Sign in</button></form>
<div id="out" role="status"></div>
</main><script>
const f=document.getElementById("f"),b=document.getElementById("b"),o=document.getElementById("out");
const show=(t,ok)=>{o.textContent=t;o.className=ok?"ok":"bad";o.style.display="block"};
f.addEventListener("submit",async e=>{e.preventDefault();b.disabled=true;
try{const r=await fetch("/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({key:document.getElementById("k").value.trim()})});
const d=await r.json();
if(!d.ok)show(d.error||"Sign-in failed.",false);
else{const m=d.me,c=m.company;document.getElementById("k").value="";
show("Signed in as "+m.name+" ["+m.id+"]. "+(c?(m.director?"Director of ":"Employee of ")+c.name+". ":"No company on record. ")+
(m.director?"Today's record is being collected now, and then every day at 19:00 Torn time.":"The Hub records a company through its director's key.")+
(m.director&&m.key.level&&m.key.level<3?" This key is below Limited Access, so the company read will fail - sign in again with a Limited Access key.":""),true)}}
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
      if (url.pathname === "/" && req.method === "GET") return new Response("Torn Company Director Hub is running.", {headers: {"Content-Type": "text/plain; charset=utf-8", "X-Robots-Tag": "noindex"}});
      return fail("Not found.", 404);
    } catch (e) {
      return fail("Something went wrong on the Hub.", 500);
    }
  },
  async scheduled(event, env, ctx) {
    if (!env.DB || !env.TCD_SECRET) return;
    ctx.waitUntil(runDaily(env).catch(e => log(env, "daily", false, "crashed: " + (e && e.message))));
  },
};
