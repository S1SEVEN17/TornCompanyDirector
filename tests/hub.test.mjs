// Offline test of the Hub: the real worker.js against an in-memory SQLite database standing in for D1 and a
// fake Torn. Run: node --experimental-sqlite tests/hub.test.mjs   (no network, no Cloudflare)
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { register } from "node:module";
const here = path.dirname(fileURLToPath(import.meta.url));
// (Dec 28 2026) worker.js imports WorkerEntrypoint from "cloudflare:workers" (the faction Hub's FactionRecruits link),
// which only exists on Cloudflare - this resolve hook hands Node a stand-in class with the same constructor (ctx, env).
register("data:text/javascript," + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s === "cloudflare:workers") return {shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(
    "export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }")};
  return next(s, c); }`));
const workerMod = await import(path.join(here, "../hub/worker.js"));
const worker = workerMod.default;
// A fixed clock: 18:40 TCT today - inside the 18:05-19:00 daily read window, and after 18:30 so the field is read too.
const T0 = Date.parse(new Date().toISOString().slice(0, 10) + "T18:40:00Z");
Date.now = () => T0;

// ---- D1 stand-in ----
function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(path.join(here, "../hub/schema.sql"), "utf8"));
  // the columns added later, applied the way the deploy does (one at a time; twice to prove re-running is harmless)
  for (let i = 0; i < 2; i++) readFileSync(path.join(here, "../hub/alter.sql"), "utf8").split("\n").filter(l => l.startsWith("ALTER")).forEach(l => {
    try { db.exec(l); } catch (e) { if (!/duplicate column/i.test(e.message)) throw e; }
  });
  const fix = v => (v === undefined ? null : typeof v === "boolean" ? (v ? 1 : 0) : v);
  const prep = sql => {
    // D1 allows ?1 ?2 numbered parameters reused; node:sqlite does too.
    const mk = args => ({
      bind: (...a) => mk(a.map(fix)),
      run: async () => { db.prepare(sql).run(...args); return {success: true}; },
      first: async () => db.prepare(sql).get(...args) ?? null,
      all: async () => ({results: db.prepare(sql).all(...args)}),
      _run: () => db.prepare(sql).run(...args),
    });
    return mk([]);
  };
  return {prepare: prep, batch: async list => { list.forEach(s => s._run()); return []; }, _db: db};
}

// ---- fake Torn ----
const KEYS = {
  AAAAAAAAAAAAAAAA: {pid: 974757, name: "Chris5295", job: {job: "Director", company_id: 105904, company_name: "FAFO LLC", company_type: 37}, level: 3},
  BBBBBBBBBBBBBBBB: {pid: 222, name: "Rival", job: {job: "Director", company_id: 700, company_name: "Sentinel Group", company_type: 37}, level: 3},
  CCCCCCCCCCCCCCCC: {pid: 333, name: "Worker", job: {job: "Employee", position: "Guard", company_id: 105904, company_name: "FAFO LLC", company_type: 37}, level: 1},
  DDDDDDDDDDDDDDDD: {pid: 444, name: "Jobless", job: {job: "None", company_id: 0}, level: 1},
  EEEEEEEEEEEEEEEE: {pid: 555, name: "Director5", job: {job: "Director", company_id: 800, company_name: "Late Co", company_type: 37}, level: 3},
};
let dead = new Set(), calls = [], callKeys = [], fieldSize = 230, failSearchOnce = false, failSnapOnce = false;
// Dec 19 2026: Rankings band reads - companies Torn has "processed" today show a changed daily income in the search
const bandDone = new Set();
// stale = Torn still shows yesterday's figures (its report for this company not processed yet); trainsLeft = trains
let stale = false, trainsLeft = 9, mockRating = 7, mockWs = 92, hrmDone = new Set([974757]), mockNewsNoReport = false;   // mockWs (Dec 22 2026): Torn's working-stats score for "Wren"   // mockRating (Dec 20 2026): the star rating /company/ answers
// Dec 18 2026: the employee value watch's v2 company/employees (director view: stats, effectiveness breakdown, wage, value)
let vwSecretary = false;
const vwEmps = [
  {id: 101, name: "Harlan", position: {id: 1, name: "Guard"}, stats: {manual_labor: 1000, intelligence: 500, endurance: 2000}, wage: 100000,
   effectiveness: {working_stats: 80, settled_in: 10, merits: 0, management: 5, addiction: 0, inactivity: 0, book: 0, director_education: 0, wrong_gender: 0, total: 95}, v: 1000},
  {id: 102, name: "Ysolde", position: {id: 2, name: "Trainer"}, stats: {manual_labor: 900, intelligence: 900, endurance: 900}, wage: 90000,
   effectiveness: {working_stats: 70, settled_in: 10, merits: 0, management: 5, addiction: 0, inactivity: 0, book: 0, director_education: 0, wrong_gender: 0, total: 85}, v: 800}];
let userSnapCalls = 0, recruitLeft = false, facSnapCalls = 0, listFreeze = null, echoGrocer = false;   // listFreeze: the day number Torn's player / faction files are stuck on; echoGrocer: Echo takes a city job (Grocer)
globalThis.fetch = async url => {
  const u = new URL(url); const key = u.searchParams.get("key"); const who = KEYS[key];
  calls.push(u.pathname + "?" + (u.searchParams.get("selections") || u.searchParams.get("offset") || "")); callKeys.push(key);
  if (u.searchParams.get("comment") !== "TornCompanyDirector") throw new Error("missing comment on " + u.pathname);
  const J = o => new Response(JSON.stringify(o));
  if (!who || dead.has(key)) return J({error: {code: 2, error: "Incorrect key"}});
  // Dec 25 2026: the sign-in read asks for profile,education in one call (BUS2110 from education_completed)
  if (u.pathname === "/user/") return J(Object.assign({player_id: who.pid, name: who.name, job: who.job},
    /education/.test(u.searchParams.get("selections") || "") ? {education_completed: hrmDone.has(who.pid) ? [2, 11, 23] : [2, 11]} : {}));
  const um = /^\/user\/(\d+)$/.exec(u.pathname);
  if (um) return um[1] === "404" ? J({error: {code: 6, error: "Incorrect ID"}}) : J({player_id: Number(um[1]), name: "P" + um[1], level: 12, age: 300, last_action: {timestamp: 1, status: "Offline"}, job: {job: "None"}, status: {state: "Okay"}, secret: "not passed on"});
  // Dec 28 2026: Recruitment "Check now" - a player's profile (last action + status)
  const pm = /^\/v2\/user\/(\d+)\/profile$/.exec(u.pathname);
  // Dec 28 2026: Check now reads profile + personalstats in one call (Torn's "popular" personal stats shape)
  const pc = /^\/v2\/user\/(\d+)$/.exec(u.pathname);
  if (pc && /personalstats/.test(u.searchParams.get("selections") || "") && !u.searchParams.get("cat")) return J({error: {code: 3, error: "Incorrect category"}});   // as Torn answered live
  if (pc && /profile/.test(u.searchParams.get("selections") || "")) return J({profile: {id: Number(pc[1]), name: "P" + pc[1], last_action: {status: "Idle", relative: "5 minutes ago", timestamp: 1}, status: {state: "Hospital", description: "In hospital for 20 mins", until: 2}},
    personalstats: {jobs: {job_points_used: 1230, trains_received: 42}, drugs: {xanax: 1204, total: 1350, overdoses: 3, rehabilitations: {amount: 18, fees: 9e6}}, other: {activity: {time: 9e6, streak: {best: 340, current: 12}}}}});
  if (pm) return J({profile: {id: Number(pm[1]), name: "P" + pm[1], last_action: {status: "Idle", relative: "5 minutes ago", timestamp: 1}, status: {state: "Hospital", description: "In hospital for 20 mins", until: 2}}});
  if (u.pathname === "/v2/company/applications") return J({applications: [{user: {id: 9, name: "Applicant"}, status: "active"}]});
  if (u.pathname === "/v2/company/news") return J({news: [{id: "n1", text: "Saturday report: We had a total of 73 customers and made a gross income of $78,300,000.", timestamp: 1}]});
  // Dec 22 2026: HR Management (BUS2110) - Torn's course list and each player's completed courses (only the director 974757 has it)
  if (u.pathname === "/v2/torn/education") return J({education: [{id: 1, name: "Biology", courses: [{id: 2, code: "BIO1100", name: "Intro"}]},
    {id: 3, name: "Business Management", courses: [{id: 11, code: "BUS1100", name: "Introduction to Business"}, {id: 23, code: "BUS2110", name: "Human Resource Management"}]}]});
  if (u.pathname === "/v2/user/education") return J({education: {complete: hrmDone.has(who.pid) ? [2, 11, 23] : [2, 11], current: null}});
  if (u.pathname === "/v2/torn/companies") return J({companies: [{id: 37, name: "Private Security Firm", positions: [{name: "Guard", working_stats: {required: {manual_labor: 1000, intelligence: 0, endurance: 2000}}}]}]});
  const cm = /^\/v2\/company\/(\d+)\/employees$/.exec(u.pathname);
  if (cm) return J({employees: [{id: 1, position: {name: "Guard"}}, {id: 2, position: {name: "Guard"}}, {id: 3, position: {name: "Trainer"}}]});
  if (u.pathname === "/v2/company/employees") return J({employees: vwEmps.map(e => Object.assign({}, e, {v: undefined, value: vwSecretary ? e.v : null}))});
  if (u.pathname === "/key/") return J({access_level: who.level});
  if (u.pathname === "/company/") {
    if (who.job.job !== "Director") return J({error: {code: 7, error: "Incorrect ID-entity relation"}});
    // the day's figures change every report day (so the rollover check sees a new day), unless `stale`
    const dn = Math.floor((Date.now() - 18 * 3600e3) / 864e5) - (stale ? 1 : 0), v = (dn % 100) * 1000;
    return J(Object.assign({company: {ID: who.job.company_id, name: who.job.company_name, company_type: 37, rating: mockRating, weekly_income: 512000000 + v, daily_income: 78300000 + v,
      weekly_customers: 480, daily_customers: 73, employees_hired: 6}, company_detailed: {company_funds: 1, trains_available: trainsLeft},
      company_employees: {101: {name: "Harlan", manual_labor: 1000 + (9 - trainsLeft) * 50},
        // Dec 22 2026: an employee with Torn's working-stats score, for the efficiency check (Guard: man 1000, end 2000)
        102: {name: "Wren", position: "Guard", manual_labor: 1000, intelligence: 10, endurance: 2000, effectiveness: {working_stats: mockWs, total: mockWs + 10}}}, company_stock: {}},
      // Dec 25 2026: ONE call - applications and news in v1 shapes when asked for (COMPANY_SEL); the daily sales report is
      // dated at the report it belongs to (18:01 TCT of report day dn), so a `stale` read carries yesterday's
      /applications/.test(u.searchParams.get("selections") || "") ? {
        applications: {9: {userID: 9, name: "Applicant", level: 5, stats: {manual_labor: 1, intelligence: 2, endurance: 3}, message: "hi", expires: 2000000000, status: "active"}},
        news: Object.assign({n1: {news: "<a href='x'>Saturday</a> report: We had a total of 73 customers and made a gross income of $78,300,000.", timestamp: Math.floor((dn * 864e5 + 18 * 3600e3) / 1000) + 60}},
          mockNewsNoReport ? {} : {}), } : {}));
  }
  // Dec 17 2026: Torn's daily company snapshot (CSV) - the 230 type-37 companies, the two Hub companies (their daily
  // income matching what /company/ answers, for the "own check"), and three type-38 companies, one with a quoted name.
  // The file changes once per report day (days_old), like Torn's.
  if (u.pathname === "/v2/company/snapshot") {
    if (failSnapOnce) { failSnapOnce = false; return J({error: {code: 5, error: "Too many requests"}}); }
    const dn = Math.floor((Date.now() - 18 * 3600e3) / 864e5), v = (dn % 100) * 1000;
    const L = ["id,name,created_at,days_old,image,type,rating,director_id,employees_hired,employees_capacity,daily_income,daily_customers,weekly_income,weekly_customers,applications_allowed"];
    for (let i = 0; i < fieldSize; i++) L.push([1000 + i, "Co " + i, 1700000000, dn, "", 37, 10 - Math.floor(i / 25), 5000 + i, 8, 8, 100000000, 70, 900000000 - i * 3000000, 500, 1].join(","));
    L.push([105904, "FAFO LLC", 1600000000, dn, "", 37, 7, 974757, 6, 10, 78300000 + v, 73, 512000000 + v, 480, 0].join(","));
    L.push([700, "Sentinel Group", 1600000000, dn, "", 37, 7, 222, 6, 10, 78300000 + v, 73, 512000000 + v, 480, 1].join(","));
    L.push([2001, '"Rock, Paper ""Mines"""', 1650000000, dn, "img.png", 38, 5, 9001, 10, 12, 5000000, 40, 35000000, 280, 1].join(","));
    L.push([2002, "Deep Dig", 1650000000, dn, "", 38, 9, 9002, 20, 20, 9000000, 60, 63000000, 420, 1].join(","));
    L.push([2003, "Ore Ok", 1650000000, dn, "", 38, 3, 9003, 4, 10, 1000000, 10, 7000000, 70, 0].join(","));
    return new Response(L.join("\n") + "\n", {headers: {"content-type": "text/csv"}});
  }
  // Dec 27 2026: Torn's daily player snapshot (CSV, Recruitment) - changes once per UTC day (time_played)
  if (u.pathname === "/v2/user/snapshot") {
    userSnapCalls++;
    const dn = listFreeze ?? Math.floor(Date.now() / 864e5), ago = d => (dn - d) * 86400;   // fixed within a file, like Torn's
    const L = ["id,name,gender,signed_up,level,rank,donator,faction,company,job,spouse,display_case,bazaar,fed,fed_reason,time_played,awards",
      [5001, "Alpha", "Male", ago(400), 20, "Average", 1, 0, 0, "", 6001, 1, 0, 0, "", 1000 + dn, 50].join(","),
      [5002, '"Beta, ""Jr"""', "Female", ago(30), 5, "Beginner", 0, 77, recruitLeft ? 0 : 2002, "", "", 0, 0, 0, "", 2000 + dn, 10].join(","),
      [5003, "Gamma", "Male", ago(1000), 60, "Champion", 1, 0, 0, "", "", 0, 0, 1, "Multiple accounts", 3000 + dn, 300].join(","),
      [5004, "Delta", "Male", ago(200), 35, "Average", 0, 0, 900, "", "", 0, 0, 0, "", 4000 + dn, 80].join(","),
      [5005, "Echo", "Female", ago(10), 2, "Beginner", 0, 0, 0, echoGrocer ? "Grocer" : "", "", 0, 1, 0, "", 5000 + dn, 3].join(",")];
    return new Response(L.join("\n") + "\n", {headers: {"content-type": "text/csv"}});
  }
  // Dec 28 2026: Torn's daily faction snapshot (CSV, Recruitment faction names) - column names assumed (id, name, ...)
  if (u.pathname === "/v2/faction/snapshot") {
    facSnapCalls++;
    const dn = listFreeze ?? Math.floor(Date.now() / 864e5);   // respect changes each day, so each UTC day has a new file
    const L = ["id,name,tag,respect,members", [77, '"Heart, ""Breakers"""', "HB", 1000000 + dn, 90].join(","), [88, "Other Fac", "OF", 5000, 10].join(",")];
    return new Response(L.join("\n") + "\n", {headers: {"content-type": "text/csv"}});
  }
  if (u.pathname === "/v2/company/search") {
    if (failSearchOnce) { failSearchOnce = false; return J({error: {code: 5, error: "Too many requests"}}); }
    const off = Number(u.searchParams.get("offset")), lim = Number(u.searchParams.get("limit"));
    const rf = /rating:Equal:(\d+)/.exec(u.searchParams.get("filters") || ""), want = rf ? Number(rf[1]) : null;
    const dn = Math.floor((Date.now() - 18 * 3600e3) / 864e5), v = (dn % 100) * 1000, all = [];
    for (let i = 0; i < fieldSize; i++) all.push({id: 1000 + i, name: "Co " + i, rating: 10 - Math.floor(i / 25),
      income: {weekly: 900000000 - i * 3000000, daily: 100000000 + (bandDone.has(1000 + i) ? 1000 : 0)}, customers: {weekly: 500, daily: 70}, employees: {hired: 8, capacity: 8}});
    all.push({id: 105904, name: "FAFO LLC", rating: 7, income: {weekly: 512000000 + v, daily: 78300000 + v}, customers: {weekly: 480, daily: 73}, employees: {hired: 6, capacity: 10}});
    all.push({id: 700, name: "Sentinel Group", rating: 7, income: {weekly: 512000000 + v, daily: 78300000 + v}, customers: {weekly: 480, daily: 73}, employees: {hired: 6, capacity: 10}});
    const hits = all.filter(c => want === null || c.rating === want);
    return J({search: hits.slice(off, off + lim)});
  }
  return J({error: {code: 4, error: "Wrong fields"}});
};

// ---- helpers ----
const env = {DB: d1(), TCD_SECRET: "test-secret-test-secret-test-secret-0123456789"};
const waits = []; const ctx = {waitUntil: p => waits.push(p)};
const post = async (p, b) => { const r = await worker.fetch(new Request("https://hub.test" + p, {method: "POST", body: JSON.stringify(b)}), env, ctx); return {status: r.status, ...(await r.json())}; };
const settle = async () => { await Promise.all(waits.splice(0)); };
let n = 0, bad = 0;
const ok = (cond, what) => { n++; if (!cond) { bad++; console.log("FAIL:", what); } };
const q = (sql, ...a) => env.DB._db.prepare(sql).all(...a);

// 1. sign-in
ok((await post("/login", {key: "nope"})).status === 400, "bad key format refused");
ok((await post("/login", {key: "ZZZZZZZZZZZZZZZZ"})).status === 403, "key Torn refuses");
const a = await post("/login", {key: "AAAAAAAAAAAAAAAA"}); await settle();
ok(a.ok && a.me.director && a.me.company.id === 105904 && a.me.key.state === "ok", "director signs in");
ok(!JSON.stringify(a).includes("AAAAAAAAAAAAAAAA"), "key is not echoed back");
const stored = q("SELECT key_sealed FROM users WHERE pid = 974757")[0].key_sealed;
ok(stored && !stored.includes("AAAAAAAA"), "key stored sealed, not plain");
ok(q("SELECT COUNT(*) c FROM company_day")[0].c === 1, "sign-in collects the company at once");
ok(q("SELECT source FROM company_day")[0].source === "signin", "sign-in day tagged source signin");
// Dec 17 2026: the field comes from the hourly company snapshot, not from sign-in
ok(q("SELECT COUNT(*) c FROM field_run")[0].c === 0 && !calls.some(x => x.startsWith("/v2/company/search")), "sign-in no longer reads the field (no paged search)");
// Dec 19 2026: midnight-only - Torn builds the file at 00:00 TCT; the Hub checks from 00:00 until it has today's file
calls = []; callKeys = []; await worker.scheduled({scheduledTime: T0 + 20 * 60000}, env, ctx); await settle();
ok(!calls.some(x => x.startsWith("/v2/company/snapshot")), "no snapshot check in the evening (19:00) - the file comes at midnight");
const at00 = T0 + 320 * 60000;   // 00:00 the next calendar day (report day = T0's day)
// Dec 20 2026: the stored record still holds the rating from before Torn changed it (6); the midnight file says 7
env.DB._db.prepare("UPDATE company_day SET rating = 6, data = json_set(data, '$.company.rating', 6), summary = json_set(summary, '$.rating', 6) WHERE company_id = 105904").run();
mockRating = 6;   // (Torn's company read still says 6 here, so only the snapshot can correct it in this test)
Date.now = () => at00; calls = []; callKeys = []; await worker.scheduled({scheduledTime: at00}, env, ctx); await settle();
ok(calls.filter(x => x.startsWith("/v2/company/snapshot")).length === 1 && callKeys[calls.findIndex(x => x.startsWith("/v2/company/snapshot"))] === "AAAAAAAAAAAAAAAA", "00:00 run: ONE snapshot call, with a stored key");
ok(q("SELECT companies, complete FROM field_run WHERE type = 37")[0].companies === 232 && q("SELECT companies FROM field_run WHERE type = 38")[0].companies === 3, "snapshot saves every type (37: 232, 38: 3), marked complete");
ok(q("SELECT COUNT(*) c FROM field_day")[0].c === 235, "field rows written for all types");
const rp = q("SELECT name, rating, weekly_income, daily_income, hired, capacity, director_id, created_at, applications_allowed FROM field_day WHERE company_id = 2001")[0];
ok(rp.name === 'Rock, Paper "Mines"' && rp.rating === 5 && rp.weekly_income === 35000000 && rp.daily_income === 5000000 && rp.hired === 10 && rp.capacity === 12
   && rp.director_id === 9001 && rp.created_at === 1650000000 && rp.applications_allowed === 1, "CSV parsed: quoted name with a comma, every column stored");
const snapLog = () => q("SELECT ok, note FROM run_log WHERE kind = 'snapshot' ORDER BY id");
ok(snapLog().length === 1 && snapLog()[0].ok === 1 && /new file -> day .* 235 companies, 2 types/.test(snapLog()[0].note) && /own check: 1 of 1 Hub companies match/.test(snapLog()[0].note), "snapshot logged: new file, own check matches");
mockRating = 7;
{ const fr = q("SELECT rating, data, summary FROM company_day WHERE company_id = 105904")[0];
  ok(fr.rating === 7 && JSON.parse(fr.data).company.rating === 7 && JSON.parse(fr.data).company.rating_before === 6 && JSON.parse(fr.summary).rating === 7
     && /1 star rating corrected/.test(snapLog()[0].note) && q("SELECT COUNT(*) c FROM collect_log WHERE company_id = 105904 AND kind = 'rating' AND note LIKE '%6★ → 7★%midnight%'")[0].c === 1,
     "midnight snapshot corrects a star rating Torn changed after the report (6★ → 7★), keeps the old one as rating_before (" + JSON.stringify({r: fr.rating, d: JSON.parse(fr.data).company, s: JSON.parse(fr.summary || "null"), log: snapLog()[0].note, cl: q("SELECT kind, note FROM collect_log WHERE company_id = 105904 ORDER BY id DESC LIMIT 2")}) + ")"); }
Date.now = () => at00 + 30 * 60000; calls = []; await worker.scheduled({scheduledTime: at00 + 30 * 60000}, env, ctx); await settle();
ok(snapLog().length === 1 && !calls.some(x => x.startsWith("/v2/company/snapshot")), "00:30: today's file is saved - no more checks until the next midnight");
const runNow = auth => worker.fetch(new Request("https://hub.test/run/snapshot", {method: "POST", headers: auth ? {Authorization: auth} : {}}), env, ctx);
ok((await runNow()).status === 404 && (await runNow("Bearer wrong")).status === 404, "manual run: refused without the secret");
const rn = await (await runNow("Bearer " + env.TCD_SECRET)).json();
ok(rn.ok && rn.result === "unchanged" && /^unchanged/.test(rn.log) && !JSON.stringify(rn).includes("AAAAAAAA") && q("SELECT COUNT(*) c FROM field_day")[0].c === 235, "manual run with the secret: same file -> unchanged, nothing rewritten");
Date.now = () => T0;
ok(/newest company created 2023-11-14 22:13 TCT/.test(snapLog()[0].note), "new-file line gives the newest company's creation time");

// 2. sessions
ok((await post("/api", {s: "tcd1.974757.9999999999999.forged", op: "me"})).status === 401, "forged session refused");
ok((await post("/api", {s: a.session.replace("974757", "222"), op: "me"})).status === 401, "session for another player refused");
const me = await post("/api", {s: a.session, op: "me"});
ok(me.ok && me.me.id === 974757 && me.today_captured, "me");

// 3. the timed run does nothing twice
calls = []; await worker.scheduled({scheduledTime: Date.now()}, env, ctx); await settle();
ok(calls.length === 0, "timed run makes no Torn call when the day is complete (made " + calls.length + ")");
ok(q("SELECT ok FROM run_log WHERE kind='daily'").length === 0, "a run with nothing to do writes no log line (the 5-minute runs stay quiet)");

// 4. a second company, an employee and a jobless player
const b = await post("/login", {key: "BBBBBBBBBBBBBBBB"}); await settle();
const c = await post("/login", {key: "CCCCCCCCCCCCCCCC"}); await settle();
const d = await post("/login", {key: "DDDDDDDDDDDDDDDD"}); await settle();
// Dec 15 2026: an employee and a jobless player can sign in, but see nothing until a company is shared with them
ok(c.ok && c.session && !c.me.director && c.shared.length === 0 && d.ok && d.session && d.shared.length === 0, "non-directors can sign in (nothing shared)");
ok(q("SELECT COUNT(*) c FROM users WHERE pid IN (333, 444) AND (key_sealed IS NOT NULL OR key_state != 'viewer')")[0].c === 0, "no key stored for a non-director");
const cme = await post("/api", {s: c.session, op: "me"});
ok(cme.ok && (cme.shared || []).length === 0 && !cme.viewing, "non-director me: nothing shared");
ok((await post("/api", {s: c.session, op: "overview"})).status === 403 && (await post("/api", {s: c.session, op: "history"})).status === 403 &&
   (await post("/api", {s: c.session, op: "overview", company: 105904})).not_shared, "non-director: no company data (not even their employer's)");
ok(q("SELECT COUNT(*) c FROM company_day WHERE company_id = 105904")[0].c === 1 && calls.filter(x => /company/.test(x)).length >= 0, "nothing collected for a non-director");
ok(q("SELECT COUNT(*) c FROM company_day")[0].c === 2, "second director's company collected");
// privacy: each director sees only their own company; the employee sees their company's
const ha = await post("/api", {s: a.session, op: "history"}), hb = await post("/api", {s: b.session, op: "history"});
ok(ha.company === 105904 && hb.company === 700 && ha.days.length === 1, "history is per company");

// import (Company Console history)
const snap = (dd, extra) => Object.assign({ts: Date.parse(dd + "T18:30:00Z"), reportTs: Date.parse(dd + "T18:07:00Z") / 1000, locked: true, rating: 7, weeklyIncome: 500000000,
  dailyIncome: 70000000, weeklyCustomers: 470, dailyCustomers: 70, employees: 6, emp: [{id: 1, name: "Harlan", position: "Guard", total: 120}], stock: []}, extra || {});
const today0 = me.day, y1 = new Date(Date.parse(today0 + "T12:00:00Z") - 864e5).toISOString().slice(0, 10), y2 = new Date(Date.parse(today0 + "T12:00:00Z") - 2 * 864e5).toISOString().slice(0, 10);
const fut = new Date(Date.parse(today0 + "T12:00:00Z") + 864e5).toISOString().slice(0, 10);
const before0 = q("SELECT data FROM company_day WHERE company_id = 105904 AND day = ?", today0)[0].data;
const im = await post("/api", {s: a.session, op: "import", first: true, days: {[today0]: snap(today0), [y1]: snap(y1), [y2]: snap(y2), "2026-13-99x": snap(y1), [fut]: snap(fut), "2026-01-04": snap("2026-01-04", {weekly: true})}});
ok(im.ok && im.added === 2 && im.skipped === 1 && im.invalid === 3, "import: 2 added, today's collected day skipped, 3 unusable (" + JSON.stringify(im) + ")");
ok(q("SELECT data FROM company_day WHERE company_id = 105904 AND day = ?", today0)[0].data === before0, "import never overwrites a collected day");
const irow = q("SELECT source, rating, weekly_income, captured, data FROM company_day WHERE company_id = 105904 AND day = ?", y1)[0];
ok(irow.source === "import" && irow.rating === 7 && irow.weekly_income === 500000000 && irow.captured === Date.parse(y1 + "T18:07:00Z") && JSON.parse(irow.data).console.emp[0].name === "Harlan", "imported day stored with summary columns + console snapshot");
const im2 = await post("/api", {s: a.session, op: "import", days: {[y1]: snap(y1)}});
ok(im2.ok && im2.added === 0 && im2.skipped === 1 && im2.total.added === 2 && im2.total.skipped === 2, "import again: skipped, running total kept for the batch");
const big = {}; for (let i = 0; i < 61; i++) big["2025-01-" + String(i).padStart(2, "0")] = snap(y1);
ok((await post("/api", {s: a.session, op: "import", days: big})).status === 400, "import: more than 60 days per request refused");
const hist = await post("/api", {s: a.session, op: "history"});
ok(hist.days.length === 3 && hist.days.some(x => x.source === "import") && hist.days.some(x => x.source === "signin"), "history lists imported + collected days with their source");
const iday = await post("/api", {s: a.session, op: "day", day: y1});
ok(iday.ok && iday.data.console && iday.data.console.rating === 7, "day returns an imported day's console snapshot");
const ex = await post("/api", {s: a.session, op: "export"});
ok(ex.ok && ex.days.length === 3 && ex.days[0].day === y2 && ex.days.every(x => x.data && typeof x.data === "object") && ex.company.id === 105904 && !JSON.stringify(ex).includes("AAAAAAAAAAAAAAAA"), "export: every day with its full record, oldest first, no key");
const ad = await post("/api", {s: a.session, op: "data"});
ok(ad.imported === 2 && ad.days.length === 3 && (await post("/api", {s: a.session, op: "me"})).me.last_import.added === 2, "data + me report the import");
await post("/api", {s: a.session, op: "delete_day", day: y1}); await post("/api", {s: a.session, op: "delete_day", day: y2});
const day = await post("/api", {s: b.session, op: "day"});
ok(day.ok && day.data.company.ID === 700, "day returns the caller's own company only");
const fld = await post("/api", {s: a.session, op: "field"});
ok(fld.ok && fld.companies.length === 232 && fld.companies[0].weekly_income >= fld.companies[1].weekly_income, "field shared with same-type players, sorted");

// 5. stars
const st = await post("/api", {s: a.session, op: "stars"});
ok(st.ok && st.latest && st.latest.ratings.length >= 2 && st.latest.ratings[0].rating === 10 && st.latest.ratings[0].low <= st.latest.ratings[0].high
  && st.latest.ratings.every(r => r.avg >= r.low && r.avg <= r.high), "stars: per-rating low/average/high for the latest day");

// 6. next day: a dead key is retired, the other director is still collected, the field survives a 429
const realNow = Date.now; Date.now = () => realNow() + 86400000;
dead.add("AAAAAAAAAAAAAAAA"); failSnapOnce = true; calls = [];
await worker.scheduled({scheduledTime: Date.now()}, env, ctx); await settle();
ok(q("SELECT key_state FROM users WHERE pid = 974757")[0].key_state === "bad", "refused key marked bad");
ok(q("SELECT COUNT(*) c FROM company_day WHERE company_id = 700")[0].c === 2, "other company still collected next day");
ok(["timer", "retry"].includes(q("SELECT source FROM company_day WHERE company_id = 700 ORDER BY day DESC LIMIT 1")[0].source), "timed run tags its day timer/retry");
{ const n6 = Date.now;
  Date.now = () => n6() + 320 * 60000; await worker.scheduled({scheduledTime: Date.now()}, env, ctx); await settle();   // 00:00, Torn answers 429
  ok(q("SELECT COUNT(*) c FROM field_run WHERE type = 37 AND complete = 1")[0].c === 1 && /fail: Torn 5/.test(snapLog().pop().note), "snapshot not saved after a 429 (logged as failed)");
  Date.now = () => n6() + 350 * 60000; await worker.scheduled({scheduledTime: Date.now()}, env, ctx); await settle();   // 00:30
  ok(q("SELECT COUNT(*) c FROM field_run WHERE type = 37 AND complete = 1")[0].c === 2 && /new file/.test(snapLog().pop().note), "the 00:30 check saves the new day's file");
  Date.now = n6; }
const me2 = await post("/api", {s: a.session, op: "me"});
ok(me2.me.key.state === "bad", "player is told their key stopped working");
ok(me2.warning && me2.warning.kind === "key", "collection warning: key refused");
ok((await post("/api", {s: a.session, op: "pull"})).status === 409, "pull refused with a bad key");

// 7. pull limit + forget
const p1 = await post("/api", {s: b.session, op: "pull"}), p2 = await post("/api", {s: b.session, op: "pull"});
ok(p1.ok && p1.result.company === "have" && p1.result.staff === "done" && p2.status === 429 && p2.retry_in > 0 && p2.retry_in <= 60000, "Update HUB on a stored day: a live reading, then rate limited (once a minute)");
ok((await post("/api", {s: b.session, op: "me"})).pull_ready_in > 0, "me says when Update HUB is available again");
// Dec 20 2026: a live reading carries the star rating and corrects the day's record (no extra call); Dec 25: one combined call
{ mockRating = 8; env.DB._db.prepare("UPDATE users SET last_manual = NULL WHERE company_id = 700").run(); calls = [];
  const pr = await post("/api", {s: b.session, op: "pull"});
  const rr = q("SELECT rating, data, summary FROM company_day WHERE company_id = 700 ORDER BY day DESC LIMIT 1")[0];
  ok(pr.ok && pr.result.staff === "done" && calls.filter(c => c.startsWith("/company/")).length === 1 && calls.length === 1 && rr.rating === 8 && JSON.parse(rr.data).company.rating_before === 7 && JSON.parse(rr.summary).rating === 8
     && q("SELECT COUNT(*) c FROM collect_log WHERE company_id = 700 AND kind = 'rating' AND note LIKE '%7★ → 8★%Update HUB%'")[0].c === 1,
     "live reading: the star rating changed after the report (7★ → 8★) is put on the day's record, one Torn call in all");
  mockRating = 7; }
const kept700 = q("SELECT data, source, staff_at, trains_left FROM company_day WHERE company_id = 700 ORDER BY day DESC LIMIT 1")[0];
ok(["timer", "retry"].includes(kept700.source) && kept700.staff_at > 0 && kept700.trains_left === 9, "a stored day's record is never re-read; the live reading sits beside it");
// 7b. account: data summary, per-day delete, delete all, logout keeps days, logout_delete wipes; cookie flow
const dsum = await post("/api", {s: b.session, op: "data"});
ok(dsum.ok && dsum.days.length === 2 && dsum.bytes > 0 && dsum.field.days === 2 && dsum.field.companies === 232, "data: stored days + shared field summary");
await post("/api", {s: b.session, op: "delete_day", day: dsum.days[1].day});
ok(q("SELECT COUNT(*) c FROM company_day WHERE company_id = 700")[0].c === 1, "delete_day removes one day");
ok((await post("/api", {s: b.session, op: "logout_delete"})).status === 400, "logout_delete needs DELETE typed");
// cookie: /login sets it, / serves the page with it, /api works with the cookie alone
const lr = await worker.fetch(new Request("https://hub.test/login", {method: "POST", body: JSON.stringify({key: "BBBBBBBBBBBBBBBB"})}), env, ctx); await settle();
const ck = (lr.headers.get("Set-Cookie") || "").split(";")[0];
ok(/^tcd_s=tcd1\./.test(ck) && /HttpOnly/.test(lr.headers.get("Set-Cookie")) && /SameSite=Strict/.test(lr.headers.get("Set-Cookie")), "login sets an HttpOnly pass cookie");
const home0 = await worker.fetch(new Request("https://hub.test/"), env, ctx);
ok(home0.status === 302 && home0.headers.get("Location") === "/signin", "/ without a pass goes to sign-in");
const home1 = await worker.fetch(new Request("https://hub.test/", {headers: {Cookie: ck}}), env, ctx); const homeT = await home1.text();
ok(home1.status === 200 && homeT.includes("Logged in as") && homeT.includes("logout_delete") && !homeT.includes("${"), "/ with a pass serves the account page");
ok(homeT.includes("Download my data") && homeT.includes("Update HUB") && homeT.includes("Collection problem"), "account page has Download my data, Update HUB and the warning line");
const viaCookie = await (await worker.fetch(new Request("https://hub.test/api", {method: "POST", headers: {Cookie: ck}, body: JSON.stringify({op: "me"})}), env, ctx)).json();
ok(viaCookie.ok && viaCookie.me.id === 222, "/api accepts the pass cookie");
// signout (Logout - Continue Collection): cookie cleared, key kept, session still good elsewhere
const so = await worker.fetch(new Request("https://hub.test/api", {method: "POST", headers: {Cookie: ck}, body: JSON.stringify({op: "signout"})}), env, ctx);
ok((await so.json()).ok && /tcd_s=;.*Max-Age=0/.test(so.headers.get("Set-Cookie")) && q("SELECT key_state FROM users WHERE pid = 222")[0].key_state === "ok", "signout clears the cookie and keeps the key (collection continues)");
ok(homeT.includes("Logout - Continue Collection") && homeT.includes("Logout - Stop Collection & Delete Data"), "page has the three log-out options");
// logout: key gone, days kept, every session dead, timer skips them
const lo = await worker.fetch(new Request("https://hub.test/api", {method: "POST", headers: {Cookie: ck}, body: JSON.stringify({op: "logout"})}), env, ctx);
ok((await lo.json()).ok && /tcd_s=;.*Max-Age=0/.test(lo.headers.get("Set-Cookie")), "logout clears the cookie");
ok(q("SELECT key_sealed, key_state FROM users WHERE pid = 222")[0].key_sealed === null && q("SELECT COUNT(*) c FROM company_day WHERE company_id = 700")[0].c === 1, "logout removes the key, keeps the stored days");
ok((await post("/api", {s: b.session, op: "me"})).status === 401, "after logout the old session is dead on every device");
ok((await worker.fetch(new Request("https://hub.test/", {headers: {Cookie: ck}}), env, ctx)).status === 302, "after logout / goes to sign-in");
const before = q("SELECT COUNT(*) c FROM company_day WHERE company_id = 700")[0].c; Date.now = () => realNow() + 2 * 86400000;
await worker.scheduled({scheduledTime: Date.now()}, env, ctx); await settle();
ok(q("SELECT COUNT(*) c FROM company_day WHERE company_id = 700")[0].c === before, "logged-out company is not collected (collection stopped)");
// sign in again: days are still there; then log out and delete
const b2 = await post("/login", {key: "BBBBBBBBBBBBBBBB"}); await settle();
ok((await post("/api", {s: b2.session, op: "data"})).days.length >= 2, "signing in again finds the kept days and resumes collection");
await post("/api", {s: b2.session, op: "logout_delete", confirm: "DELETE"});
ok(q("SELECT key_sealed, key_state FROM users WHERE pid = 222")[0].key_sealed === null && q("SELECT COUNT(*) c FROM company_day WHERE company_id = 700")[0].c === 0, "logout_delete removes the key and the company's days");
ok(q("SELECT COUNT(*) c FROM field_day")[0].c > 0, "the shared field is not deleted");
Date.now = realNow;

// 7c. collection warning: nothing before 19:00, "failed" after a failed read, "missing" after the last retry
dead.delete("AAAAAAAAAAAAAAAA");
const a3 = await post("/login", {key: "AAAAAAAAAAAAAAAA"}); await settle();
const rday = (await post("/api", {s: a3.session, op: "me"})).day;
env.DB._db.prepare("DELETE FROM company_day WHERE company_id = 105904").run();
const at = (hh, mm) => Date.parse(rday + "T" + hh + ":" + mm + ":00Z");
Date.now = () => at("18", "30");
ok((await post("/api", {s: a3.session, op: "me"})).warning === null, "warning: none while the 5-minute reads run");
Date.now = () => at("19", "01");
ok((await post("/api", {s: a3.session, op: "me"})).warning === null, "warning: the 19:00 read gets two minutes");
env.DB._db.prepare("UPDATE users SET pull_err = 'Torn 5: Too many requests', pull_err_at = ? WHERE pid = 974757").run(at("19", "00"));
Date.now = () => at("19", "30");
const w1 = (await post("/api", {s: a3.session, op: "me"})).warning;
ok(w1 && w1.kind === "missing" && w1.text.includes("failed to pull today's data") && w1.text.includes("Too many requests") && w1.text.includes("Update HUB"), "warning after 19:00: failed to pull today's data, why, Update HUB");
env.DB._db.prepare("UPDATE users SET pull_err = NULL, pull_err_at = NULL WHERE pid = 974757").run();
Date.now = () => at("23", "30");
const w2 = (await post("/api", {s: a3.session, op: "me"})).warning;
ok(w2 && w2.kind === "missing", "warning: still missing late in the day");
Date.now = realNow;

// 7d. a director who loses the role: the company read gets Torn 7 -> key removed, signed out, days kept; can't sign in
await post("/api", {s: a3.session, op: "pull"});           // re-collect today so there is a day to keep
const keptDays = q("SELECT COUNT(*) c FROM company_day WHERE company_id = 105904")[0].c;
KEYS.AAAAAAAAAAAAAAAA.job = {job: "Employee", position: "Guard", company_id: 105904, company_name: "FAFO LLC", company_type: 37};
env.DB._db.prepare("UPDATE users SET last_manual = NULL WHERE pid = 974757").run();
await post("/api", {s: a3.session, op: "pull", force: true});
const lost = q("SELECT director, key_sealed, key_state FROM users WHERE pid = 974757")[0];
ok(lost.director === 0 && lost.key_sealed === null && lost.key_state === "none", "lost director role: stored key removed, collection stops");
ok((await post("/api", {s: a3.session, op: "me"})).status === 401, "lost director role: signed out everywhere");
ok(keptDays >= 1 && q("SELECT COUNT(*) c FROM company_day WHERE company_id = 105904")[0].c === keptDays, "lost director role: company days kept");
const lostIn = await post("/login", {key: "AAAAAAAAAAAAAAAA"});   // Dec 15 2026: signs in as a non-director - sees nothing unless shared
ok(lostIn.ok && !lostIn.me.director && lostIn.shared.length === 0 && (await post("/api", {s: lostIn.session, op: "history"})).status === 403 &&
   q("SELECT key_sealed FROM users WHERE pid = 974757")[0].key_sealed === null, "lost director role: signs in as a non-director, key not stored, no company data");

// 7e. what the script reads besides its own days
const e1 = await post("/login", {key: "EEEEEEEEEEEEEEEE"}); await settle();
const eday = await post("/api", {s: e1.session, op: "day"});
ok(eday.ok && eday.data.applications_v2.length === 1 && eday.data.news_v2[0].text.includes("report"), "company read also stores v2 applications + news");
const elat = await post("/api", {s: e1.session, op: "latest"});
ok(elat.ok && elat.day === eday.day && elat.data.company.ID === 800 && elat.source === "signin", "latest: newest collected day with its record");
const edays = await post("/api", {s: e1.session, op: "days", days: [eday.day, "2001-01-01", "bad"]});
ok(edays.ok && edays.days.length === 1 && edays.days[0].data.company.ID === 800 && edays.days[0].source === "signin", "days: full records for listed days only");
calls = [];
const ref1 = await post("/api", {s: e1.session, op: "reference"}), ref2 = await post("/api", {s: e1.session, op: "reference"});
ok(ref1.ok && ref1.data.companies[0].positions[0].name === "Guard" && ref2.ok && calls.filter(c => c.startsWith("/v2/torn/companies")).length === 1, "reference: read once, then cached");
calls = [];
const cp1 = await post("/api", {s: e1.session, op: "compositions", ids: [1001, 1002, "x", 1001]}), cp2 = await post("/api", {s: e1.session, op: "compositions", ids: [1001]});
ok(cp1.ok && cp1.rosters[1001].count === 3 && cp1.rosters[1001].comp.Guard === 2 && Object.keys(cp1.rosters).length === 2 && calls.length === 2 && cp2.rosters[1002] === undefined && cp2.rosters[1001].count === 3, "compositions: position counts, cached a day (" + calls.length + " calls)");
const ck1 = await post("/api", {s: e1.session, op: "check", ids: [123, 404, 125]});
ok(ck1.ok && ck1.players[123].name === "P123" && ck1.players[123].level === 12 && ck1.players[404].error === 6 && !JSON.stringify(ck1).includes("not passed on"), "check: public profile fields only, not-found marked");
const ck2 = await post("/api", {s: e1.session, op: "check", ids: [126]});
ok(ck2.status === 429 && ck2.retry_in > 0, "check: one request per 10 s");
const many = Array.from({length: 15}, (_, i) => 200 + i); env.DB._db.prepare("UPDATE users SET last_check = NULL WHERE pid = 555").run();
ok(Object.keys((await post("/api", {s: e1.session, op: "check", ids: many})).players).length === 10, "check: at most 10 players per request");

// 7f. opt-in settings sync
const sx = await post("/login", {key: "EEEEEEEEEEEEEEEE"}); await settle();
ok((await post("/api", {s: sx.session, op: "settings_get"})).updated === null, "settings sync: nothing saved until turned on");
const sp1 = await post("/api", {s: sx.session, op: "settings_put", updated: 2000, data: {positions: {Guard: {man: 1}}}});
const sp2 = await post("/api", {s: sx.session, op: "settings_put", updated: 1000, data: {positions: {Guard: {man: 99}}}});
const sg = await post("/api", {s: sx.session, op: "settings_get"});
ok(sp1.ok && sp1.kept && sp2.ok && !sp2.kept && sg.updated === 2000 && sg.data.positions.Guard.man === 1, "settings sync: newest copy wins");
ok((await post("/api", {s: sx.session, op: "me"})).settings_updated === 2000, "me reports when settings were last synced");
ok((await post("/api", {s: sx.session, op: "settings_put", data: {x: "y".repeat(100001)}})).status === 413, "settings sync: size limit");
ok((await post("/api", {s: sx.session, op: "export"})).synced_settings.data.positions.Guard.man === 1, "export includes synced settings");
await post("/api", {s: sx.session, op: "settings_delete"});
ok((await post("/api", {s: sx.session, op: "settings_get"})).updated === null, "settings sync: turned off removes the Hub copy");
await post("/api", {s: sx.session, op: "settings_put", updated: 3000, data: {a: 1}});
await post("/api", {s: sx.session, op: "logout_delete", confirm: "DELETE"});
ok(q("SELECT COUNT(*) c FROM user_settings WHERE pid = 555")[0].c === 0, "Stop Collection & Delete Data removes synced settings");

// 7g. Dec 7 2026: the 18:05 window with the rollover check; Dec 25 2026: the hourly backup, the script's push
dead.clear(); stale = false; trainsLeft = 9;
KEYS.FFFFFFFFFFFFFFFF = {pid: 666, name: "Director6", job: {job: "Director", company_id: 900, company_name: "Window Co", company_type: 37}, level: 3};
const f1 = await post("/login", {key: "FFFFFFFFFFFFFFFF"}); await settle();
const fday0 = (await post("/api", {s: f1.session, op: "me"})).day;
const nextDay = new Date(Date.parse(fday0 + "T12:00:00Z") + 864e5).toISOString().slice(0, 10);
const atN = (hh, mm) => Date.parse(nextDay + "T" + hh + ":" + mm + ":00Z");
const rows900 = () => q("SELECT day, source, trains_left, staff_at FROM company_day WHERE company_id = 900 ORDER BY day");
// (Dec 27 2026: the daily player snapshot for Recruitment is left out of these counts - it has its own checks below)
const tick = async (hh, mm) => { Date.now = () => atN(hh, mm); calls = []; await worker.scheduled({scheduledTime: Date.now()}, env, ctx); await settle(); calls = calls.filter(c => !c.startsWith("/v2/user/snapshot") && !c.startsWith("/v2/faction/snapshot")); };
const ALL = "/company/?profile,detailed,employees,stock,applications,news";
// the reading the script would send: Torn's own answer to the same combined call (the mock, with Director6's key)
const scriptReading = async () => (await fetch("https://api.torn.com/company/?selections=profile,detailed,employees,stock,applications,news&key=FFFFFFFFFFFFFFFF&comment=TornCompanyDirector")).json();
// keep the other signed-in companies out of the counts
env.DB._db.prepare("UPDATE users SET key_state = 'none' WHERE pid <> 666").run();
await tick("17", "00");
ok(rows900().length === 1 && calls.filter(c => c === ALL).length === 1 && calls.length === 1 && rows900()[0].staff_at === atN("17", "00"), "17:00: hourly backup - one combined call, kept as yesterday's live reading");
await tick("17", "30");
ok(calls.length === 0, "17:30: no hourly backup (on the hour only)");
stale = true;
await tick("18", "05");
ok(rows900().length === 1 && calls.filter(c => c === ALL).length === 1 && calls.length === 1, "18:05: the sales report in the news is yesterday's -> nothing stored, one call");
await tick("18", "10");
ok(rows900().length === 1, "18:10: still not processed -> still nothing stored");
stale = false;
await tick("18", "15");
ok(rows900().length === 2 && rows900()[1].day === nextDay && rows900()[1].source === "retry" && rows900()[1].trains_left === 9 && calls.filter(c => c.startsWith("/company/")).length === 1, "18:15: Torn processed the day -> stored (retry) from one call, trains noted");
{ const d = JSON.parse(q("SELECT data FROM company_day WHERE company_id = 900 AND day = ?", nextDay)[0].data);
  ok(d.applications_v2.length === 1 && d.applications_v2[0].player.id === 9 && d.applications_v2[0].expires_at === 2000000000 && d.news_v2[0].text.startsWith("Saturday report")
     && !d.applications && !d.news, "the combined read stores applications and news in the old shapes (tags stripped)"); }
await tick("18", "20");
ok(calls.length === 0, "18:20: day stored -> no Torn call");
trainsLeft = 4;
await tick("19", "00");
ok(calls.length === 0, "19:00: hourly backup skipped - the record is under an hour old");
await tick("20", "00");
ok(calls.filter(c => c === ALL).length === 1 && rows900()[1].trains_left === 4, "20:00: hourly backup, 4 trains left");
const lat = await post("/api", {s: f1.session, op: "latest"});
ok(lat.ok && lat.staff && lat.staff.trains_left === 4 && lat.staff.company_employees[101].manual_labor === 1250 && lat.staff.company_stock && lat.staff.news_v2 && lat.data.company_detailed.trains_available === 9,
   "latest: the day's record unchanged + the newest live reading (the whole company) beside it");
// the script's refresh: Torn read on the device, sent here
trainsLeft = 0; Date.now = () => atN("20", "30");
const rd = await scriptReading();
const ps = await post("/api", {s: f1.session, op: "push", data: rd});
ok(ps.ok && ps.result === "done" && ps.staff && ps.staff.trains_left === 0 && ps.staff.source === "script" && ps.data.company_detailed.trains_available === 9, "push: the script's reading is the live reading; the day's record unchanged; answers like latest");
ok((await post("/api", {s: f1.session, op: "push", data: rd})).status === 429, "push: at most every 20 seconds");
Date.now = () => atN("20", "31");
ok((await post("/api", {s: f1.session, op: "push", data: Object.assign({}, rd, {company: Object.assign({}, rd.company, {ID: 123})})})).status === 409, "push: only your own company");
ok((await post("/api", {s: f1.session, op: "push", data: {}})).status === 400, "push: needs a reading");
await tick("21", "00");
ok(calls.length === 0, "21:00: hourly backup skipped - the script's reading is newer than an hour");
// ---- Dec 27 2026: RECRUITMENT - the daily player snapshot (once per UTC day, fed players left out) + op recruits / recruit_mark ----
{
  const n0 = userSnapCalls, pool = () => q("SELECT id FROM recruit_pool ORDER BY id").map(r => r.id);
  ok(pool().length === 4 && !pool().includes(5003) && userSnapCalls > 0, "player snapshot saved: every player but the one in federal jail (4 of 5)");
  const n1 = userSnapCalls, fc1 = facSnapCalls; await tick("21", "30");
  ok(userSnapCalls === n1, "player snapshot: no second call the same UTC day");
  ok(facSnapCalls === fc1 && fc1 === q("SELECT COUNT(*) n FROM run_log WHERE kind = 'factionsnap' AND note LIKE 'saved%'")[0].n, "faction snapshot: one call per UTC day, none again the same day");
  const R = o => post("/api", Object.assign({s: f1.session, op: "recruits"}, o || {}));
  const r0 = await R({});
  ok(r0.ok && r0.pool === 4 && r0.rows.map(x => x.id).join() === "5001,5005" && r0.rows[0].age >= 399 && r0.rows[0].age <= 400 && r0.rows[0].company === 0,
    "recruits: unemployed by default, level high to low, account age in days; own staff (company 900) left out");
  const r1 = await R({emp: "employed"});
  ok(r1.rows.length === 1 && r1.rows[0].id === 5002 && r1.rows[0].name === 'Beta, "Jr"' && r1.rows[0].company === 2002 && r1.rows[0].faction === 77, "recruits: employed - quoted name, employer and faction");
  // Dec 28 2026: faction names from the daily faction snapshot (one call per UTC day)
  ok(r1.rows[0].faction_name === 'Heart, "Breakers"' && q("SELECT COUNT(*) n FROM faction_name")[0].n === 2, "faction snapshot: names saved (quoted name read right) and shown for each player's faction");
  const r2 = await R({emp: "all", lvMin: 3, lvMax: 30, ageMin: 20, ageMax: 500});
  ok(r2.total === 2 && r2.rows.map(x => x.id).join() === "5001,5002", "recruits: level range 3-30 and account age 20-500 days");
  const r3 = await R({emp: "all", sort: "age", dir: "asc"});
  ok(r3.rows.map(x => x.id).join() === "5005,5002,5001", "recruits: sorted by account age, youngest first");
  const m1 = await post("/api", {s: f1.session, op: "recruit_mark", id: 5001, name: "Alpha", on: true});
  const r4 = await R({}), r5 = await R({contacted: "only"}), r6 = await R({contacted: "all"});
  ok(m1.ok && r4.rows.map(x => x.id).join() === "5005" && r5.rows.length === 1 && r5.rows[0].contacted_at > 0 && r6.rows.length === 2 && r4.contacted === 1,
    "recruit_mark: a contacted player is hidden by default, shown with Only / Show");
  await post("/api", {s: f1.session, op: "recruit_mark", id: 5001, on: false});
  ok((await R({})).rows.length === 2, "recruit_mark: unmarking brings the player back");
  // Dec 27 2026 checkboxes: donator / in a faction / married (ticked = only those)
  const d1 = await R({emp: "all", donator: true}), d2 = await R({emp: "all", faction: true}), d3 = await R({emp: "all", married: true}), d4 = await R({emp: "all", donator: true, married: true, faction: true});
  ok(d1.rows.map(x => x.id).join() === "5001" && d2.rows.map(x => x.id).join() === "5002" && d3.rows.map(x => x.id).join() === "5001" && d3.rows[0].spouse === 6001 && d4.total === 0,
    "recruits: Donator, Faction and Married checkboxes keep only those players (and combine)");
  ok((await R({emp: "all", left: true})).total === 0, "recruits: nobody has left a company yet (first file)");
  // Dec 27 2026: "Pull player list now" - one Torn call (an unchanged file isn't saved again), then 10 minutes' wait
  const c0 = userSnapCalls, p1 = await post("/api", {s: f1.session, op: "recruit_pull"}), p2 = await post("/api", {s: f1.session, op: "recruit_pull"});
  ok(p1.ok && (p1.result === "unchanged" || p1.result === "saved") && p1.pool === 4 && userSnapCalls === c0 + 1 && !p2.ok && p2.status === 429 && userSnapCalls === c0 + 1,
    "recruit_pull: pulls now (one call; same file = unchanged), a second pull within 10 minutes is refused without a call");
  void n0;
}
const mf = await post("/api", {s: f1.session, op: "me"});
ok(mf.today_trains_left === 0 && mf.today_staff_at > 0 && mf.warning === null, "me: today's trains + live time, no warning");
// a day Torn never processes by 19:00 -> warning; Update HUB tries again
const nextDay2 = new Date(Date.parse(nextDay + "T12:00:00Z") + 864e5).toISOString().slice(0, 10);
const atM = (hh, mm) => Date.parse(nextDay2 + "T" + hh + ":" + mm + ":00Z");
stale = true;
for (const t of [["18", "05"], ["18", "30"], ["19", "00"]]) { Date.now = () => atM(...t); await worker.scheduled({scheduledTime: Date.now()}, env, ctx); await settle(); }
Date.now = () => atM("19", "05");
const mw = await post("/api", {s: f1.session, op: "me"});
ok(rows900().length === 2 && mw.warning && mw.warning.text.includes("failed to pull today's data") && mw.warning.text.includes("yesterday's figures"), "not processed by 19:00: nothing stored, warning says why");
const u1 = await post("/api", {s: f1.session, op: "pull"});
ok(u1.ok && u1.result.company === "notyet", "Update HUB while Torn still shows yesterday: notyet");
stale = false; env.DB._db.prepare("UPDATE users SET last_manual = NULL WHERE pid = 666").run();
const u2 = await post("/api", {s: f1.session, op: "pull"});
ok(u2.ok && u2.result.company === "done" && rows900().length === 3 && rows900()[2].source === "pull" && (await post("/api", {s: f1.session, op: "me"})).warning === null, "Update HUB after Torn processed: stored (Update HUB), warning gone");
// 7h. Dec 11 2026: the Hub page's overview - summaries, employees, collection log
const ov = await post("/api", {s: f1.session, op: "overview"});
// Dec 17 2026: the Employees tab's Suggested roster (assignment) needs the company type and each employee's working-stats part
ok(ov.type === 37 && "ws" in ov.employees[0], "overview: company type + working-stats effectiveness for the Suggested roster");
ok(homeT.includes("Suggested roster") && homeT.includes("function hungarian(") && homeT.includes("const s=stat*WSM();return Math.floor(Math.min(45,(45/req)*s)+Math.max(0,5*(Math.log(s/req)/Math.log(2))))")
   && homeT.includes('api("settings_put",{data,updated:Date.now()})') && homeT.includes("asViewer()"), "page: Suggested roster with the script's equation + solver; saves to synced settings, viewers never save");
// Dec 26 2026: management estimate - overview carries the rest of the breakdown; the page has the rule, Best manager
// and the management-aware Suggested roster; the rule reproduces FAFO's observed bonuses
ok("merits" in ov.employees[0] && "edu" in ov.employees[0] && "mgmt" in ov.employees[0], "overview: merits, director education and management for the management estimate");
{ const i = homeT.indexOf("const MG_T="), j = homeT.indexOf("const mgFixed=");
  const mg = new Function(homeT.slice(i, j).replace(/const mgRole=[^\n]*\n/, "") + "return mgBonus;")();
  ok(mg(35, 132) === 29 && mg(35, 115) === 25 && mg(13, 93) === 25 && mg(25, 127) === 30 && mg(97, 132) === 9 && mg(124, 132) === 1 && mg(140, 132) === 0 && mg(50, 0) === 0,
    "management rule: FAFO's observed bonuses (manager 93-132), the 30 cap, nothing above base 125 or without a manager"); }
ok(homeT.includes("function drawBestManager(") && homeT.includes('["manager","Best manager"]') && homeT.includes("Estimate check") && homeT.includes("pool.forEach(e=>{const o=solve(e)"),
  "page: Best manager view (with Estimate check) and the Suggested roster tries each employee as the manager");
// Jan 1 2027: third optimisation mode - Balance role averages (Hub only), ticked roles, gap then total
ok(homeT.includes('["balance","Balance role averages"]') && homeT.includes('mode=c.mode==="balance"?"balance"') && homeT.includes("pl.usePriority=x[0]===\"priority\"")
  && homeT.includes("Gap between role averages") && homeT.includes("<th>Balance</th>") && homeT.includes("const better=(a,b)=>a.gap<b.gap") && homeT.includes("Tick at least two roles"),
  "page: Balance role averages mode (ticks per role, gap strip, role averages table; script still sees usePriority false)");
ok(homeT.includes("const FLOOR_PEN=1e4,fls={}") && homeT.includes("flAdj(idx[q],pr.tot,pinAdj(e,p,pr.tot*wOf(p)))"), "page: Role priority protects higher roles (a floor per seat, only the lowest role gives ground)");
ok(homeT.includes('["recruit","Recruitment"]') && homeT.includes("function drawRecruit(") && homeT.includes('api("recruit_mark"') && homeT.includes('cbx("left","left a company in the last 7 days")') && homeT.includes('p.faction_name||"Faction "+p.faction'), "page: Recruitment tab (filters, checkboxes, contacted marks)");
ok(homeT.includes('localStorage.getItem("tcd_plan_opts")') && homeT.includes("const mgDebP=e=>MGO.clean?0:mgDeb(e)") && homeT.includes("Math.max(Number(e.settled)||0,SETTLE_FULL)") && homeT.includes("mgBaseIn(e,e.position,true),n.M)"),
  "page: planning options (ignore addiction & inactivity, full settled-in) - the Estimate check stays on Torn's real figures");
// ---- Dec 22 2026: HR Management (BUS2110) from the API + the efficiency check after each daily read ----
{ const kvv = k => { const r = q("SELECT v FROM kv WHERE k = ?", k)[0]; return r ? JSON.parse(r.v) : null; };
  // Director6 (666) hasn't completed BUS2110: no bonus; Wren (Guard, man 1000 / end 2000) = 45 + 45 = 90, Torn says 92
  ok(kvv("hrm:666") && kvv("hrm:666").verified === false && !kvv("hrm:666").err, "BUS2110 checked at the daily read: not completed -> not verified");
  ok(kvv("ref:edu_hrm") && kvv("ref:edu_hrm").id === 23, "the course's id is found by its code in Torn's course list and kept");
  const c9 = kvv("effchk:900");
  ok(c9 && c9.m === 1 && c9.compared === 1 && c9.match === 0 && c9.diffs.length === 1 && c9.diffs[0].est === 90 && c9.diffs[0].torn === 92 && c9.diffs[0].name === "Wren",
     "efficiency check: estimate vs Torn's score per employee, a difference listed (no bonus: 90 vs 92)");
  ok(ov.ws_bonus && ov.ws_bonus.m === 1 && ov.ws_bonus.verified === false && !("eff_check" in ov), "overview: HR Management multiplier (the check isn't sent - no panel)");
  ok(q("SELECT COUNT(*) c FROM collect_log WHERE company_id = 900 AND kind = 'effcheck' AND ok = 0")[0].c >= 1, "efficiency check logged (a difference is a note)");
  // not verified -> asked again at most once an hour
  env.DB._db.prepare("UPDATE users SET last_manual = NULL WHERE pid = 666").run(); calls = [];
  await post("/api", {s: f1.session, op: "pull"});
  ok(!calls.some(x => x.startsWith("/v2/user/education")), "not verified: not asked again within the hour");
  // Director6 completes BUS2110: Dec 25 2026 - found from the sign-in read itself (profile,education in one call), then
  // x1.2 is counted (Wren: 46 + 46 = 92 = Torn's score)
  hrmDone.add(666); env.DB._db.prepare("UPDATE kv SET v = ? WHERE k = 'hrm:666'").run(JSON.stringify({verified: false, checked: 1, err: null}));
  calls = []; await post("/login", {key: "FFFFFFFFFFFFFFFF"}); await settle();
  ok(kvv("hrm:666").verified === true && calls.some(x => x === "/user/?profile,education") && !calls.some(x => x.startsWith("/v2/user/education"))
     && !calls.some(x => x.startsWith("/v2/torn/education")), "BUS2110 verified from the sign-in read (no call of its own; course list not read again)");
  ok(q("SELECT COUNT(*) c FROM collect_log WHERE company_id = 900 AND kind = 'education' AND ok = 1")[0].c === 1, "verification logged once");
  // a daily read now counts the bonus (today's record removed and read again for the test)
  env.DB._db.prepare("DELETE FROM company_day WHERE company_id = 900 AND day = ?").run(rows900()[rows900().length - 1].day);
  env.DB._db.prepare("UPDATE users SET last_manual = NULL WHERE pid = 666").run(); calls = [];
  const pr2 = await post("/api", {s: f1.session, op: "pull"});
  const c2 = kvv("effchk:900");
  ok(pr2.ok && pr2.result.company === "done" && c2 && c2.m === 1.2 && c2.verified && c2.compared === 1 && c2.match === 1 && !c2.diffs.length && !calls.some(x => x.includes("education")),
     "verified: the daily check counts x1.2 and matches Torn (92); Torn isn't asked about BUS2110 again");
  const lt = await post("/api", {s: f1.session, op: "latest"});
  ok(lt.ws_bonus && lt.ws_bonus.m === 1.2 && lt.ws_bonus.verified && !("eff_check" in lt), "latest (the script's read) carries the multiplier");
  ok(!homeT.includes("effCheckCard") && !homeT.includes("Efficiency check"), "page: no efficiency check panel");
}
ok(ov.ok && ov.days.length === 3 && ov.days[0].income != null && ov.days[0].profit === ov.days[0].income && ov.more === 0, "overview: a summary per stored day (no wages/ads in the fake -> profit = income)");
ok(ov.employees.length === 2 && ov.employees[0].name === "Harlan" && ov.latest && ov.latest.day === rows900()[2].day && ov.latest.staff_from === "record", "overview: employees from the newest collected record (no staff update on it yet)");
ok(ov.log.some(x => x.kind === "daily" && x.ok === 1) && ov.log.some(x => x.kind === "daily" && x.ok === 0 && /processed/.test(x.note)) && ov.log.some(x => x.kind === "staff" && /0 trains left/.test(x.note)), "overview: collection log has stored / not processed / staff entries");
env.DB._db.prepare("UPDATE company_day SET summary = NULL WHERE company_id = 900").run();
const ov2 = await post("/api", {s: f1.session, op: "overview"});
ok(ov2.ok && ov2.more === 0 && ov2.days.every(d => d.income != null), "overview: days without a summary are summarised on request");
// Dec 19 2026: total net income over every stored day = income - wages - ads (- stock bought), with the day count
{ const T = ov2.total, sum = f => ov2.days.reduce((x, d) => x + (d[f] || 0), 0);
  ok(T && T.days === ov2.days.length && T.income === sum("income") && T.net === sum("income") - sum("wages") - sum("ads") && T.first <= T.last && T.span >= T.days,
     "overview: total net income over all recorded days (" + JSON.stringify(T) + ")"); }
// Dec 19 2026: a newly created company's first 18:00 report - from the record's days_old (earliest possible start),
// then exactly from Torn's company list (created_at): started before 18:00 TCT -> that day, after -> the next day
{ const lr = env.DB._db.prepare("SELECT day, captured, data FROM company_day WHERE company_id = 900 AND (source IS NULL OR source <> 'import') ORDER BY day DESC LIMIT 1").get();
  const d = JSON.parse(lr.data); d.company.days_old = 3; env.DB._db.prepare("UPDATE company_day SET data = ? WHERE company_id = 900 AND day = ?").run(JSON.stringify(d), lr.day);
  const c1 = await post("/api", {s: f1.session, op: "overview"});
  const e = lr.captured - 4 * 864e5, ed = new Date(e).toISOString().slice(0, 10), want = new Date(e).getUTCHours() < 18 ? ed : new Date(Date.parse(ed + "T12:00:00Z") + 864e5).toISOString().slice(0, 10);
  ok(c1.first_report === want && c1.created_at === null, "overview: first report from days_old uses the earliest possible start (" + c1.first_report + ")");
  const fd = env.DB._db.prepare("INSERT OR REPLACE INTO field_day (type, day, company_id, name, rating, weekly_income, daily_income, weekly_customers, daily_customers, hired, capacity, created_at) VALUES (37, '2026-12-18', 900, 'X', 0, 0, 0, 0, 0, 1, 10, ?)");
  fd.run(Date.parse("2026-12-13T09:30:00Z") / 1000);
  const c2 = await post("/api", {s: f1.session, op: "overview"});
  ok(c2.created === "2026-12-13" && c2.first_report === "2026-12-13", "overview: started 09:30 TCT Dec 13 -> first report Dec 13");
  fd.run(Date.parse("2026-12-13T20:15:00Z") / 1000);
  const c3 = await post("/api", {s: f1.session, op: "overview"});
  ok(c3.created === "2026-12-13" && c3.first_report === "2026-12-14" && c3.created_at === Date.parse("2026-12-13T20:15:00Z"), "overview: started 20:15 TCT Dec 13 -> no Dec 13 report, first report Dec 14");
  env.DB._db.prepare("DELETE FROM field_day WHERE company_id = 900 AND day = '2026-12-18'").run(); }
// 7i. Dec 14 2026: sharing a company with a named player (read-only, key not stored, until revoked)
env.DB._db.prepare("UPDATE users SET key_state = 'ok' WHERE pid = 666").run();
const j0 = await post("/login", {key: "DDDDDDDDDDDDDDDD"});
ok(j0.ok && j0.shared.length === 0 && (await post("/api", {s: j0.session, op: "overview", company: 900})).not_shared, "not shared yet: a non-director signs in but sees nothing");
calls = [];
const sa = await post("/api", {s: f1.session, op: "share_add", pid: 444});
ok(sa.ok && sa.shares.length === 1 && sa.shares[0].name === "P444" && calls.some(c => c.startsWith("/user/444")), "share_add: Torn names the player (one call), listed");
ok((await post("/api", {s: f1.session, op: "share_add", pid: 444})).status === 409 && (await post("/api", {s: f1.session, op: "share_add", pid: 404})).status === 404 && (await post("/api", {s: f1.session, op: "share_add", pid: 666})).status === 400, "share_add: duplicate / unknown ID / yourself refused");
const j1 = await post("/login", {key: "DDDDDDDDDDDDDDDD"}); await settle();
const vrow = q("SELECT key_sealed, key_state, director FROM users WHERE pid = 444")[0];
ok(j1.ok && j1.shared.length === 1 && j1.shared[0].company_id === 900 && j1.shared[0].owner_name === "Director6" && vrow.key_sealed === null && vrow.key_state === "viewer", "shared viewer signs in: key NOT stored, sees what is shared with them");
const vm = await post("/api", {s: j1.session, op: "me"});
ok(vm.ok && vm.shared.length === 1 && vm.viewing === null && vm.warning === null, "viewer me: the shared list");
ok((await post("/api", {s: j1.session, op: "overview"})).status === 403, "viewer without a company: no data");
const vo = await post("/api", {s: j1.session, op: "overview", company: 900});
ok(vo.ok && vo.days.length === 3 && vo.employees.length === 2, "viewer reads the shared company's overview");
const vl = await post("/api", {s: j1.session, op: "latest", company: 900});
ok(vl.ok && vl.data && (await post("/api", {s: j1.session, op: "history", company: 900})).ok && (await post("/api", {s: j1.session, op: "data", company: 900})).ok, "viewer reads latest / history / data");
const vme = await post("/api", {s: j1.session, op: "me", company: 900});
ok(vme.ok && vme.viewing && vme.viewing.company_name === "Window Co" && vme.viewing.owner_name === "Director6", "viewer me with company: what is being viewed");
env.DB._db.prepare("INSERT OR REPLACE INTO user_settings (pid, updated, data) VALUES (666, 123, ?)").run(JSON.stringify({positions: {Guard: {man: 1}}}));
const vs = await post("/api", {s: j1.session, op: "settings_get", company: 900});
ok(vs.ok && vs.updated === 123 && vs.data.positions.Guard.man === 1, "viewer reads the director's synced settings");
const vf = await post("/api", {s: j1.session, op: "field", company: 900});
ok(vf.ok && vf.mine === 900 && (await post("/api", {s: j1.session, op: "stars", company: 900})).ok, "viewer reads the type's company list (Rankings)");
env.DB._db.prepare("UPDATE users SET key_state = 'bad' WHERE pid = 666").run();
const vw = await post("/api", {s: j1.session, op: "me", company: 900});
env.DB._db.prepare("UPDATE users SET key_state = 'ok' WHERE pid = 666").run();
ok(vw.warning && vw.warning.kind === "key" && /director's stored key/.test(vw.warning.text), "viewer: the director's collection problem is shown, naming the director");
// Dec 15 2026: the read-only actions run with the DIRECTOR's stored key (rival rosters, Hiring checks, Update HUB)
calls = []; callKeys = [];
const vc = await post("/api", {s: j1.session, op: "compositions", company: 900, ids: [123456]});
ok(vc.ok && vc.rosters[123456] && vc.rosters[123456].count === 3 && callKeys.length && callKeys.every(k => k === "FFFFFFFFFFFFFFFF"), "viewer: rival rosters read with the director's stored key");
env.DB._db.prepare("UPDATE users SET last_check = NULL WHERE pid = 666").run();
const vk = await post("/api", {s: j1.session, op: "check", company: 900, ids: [555]});
ok(vk.ok && vk.players[555] && vk.players[555].name === "P555" && callKeys.slice(-1)[0] === "FFFFFFFFFFFFFFFF", "viewer: Hiring checks run with the director's key");
ok(q("SELECT last_check FROM users WHERE pid = 666")[0].last_check > 0 && (await post("/api", {s: j1.session, op: "check", company: 900, ids: [556]})).status === 429, "viewer: Hiring checks share the director's cooldown");
env.DB._db.prepare("UPDATE users SET last_manual = NULL WHERE pid = 666").run();
const vpl = await post("/api", {s: j1.session, op: "pull", company: 900});
ok(vpl.ok && q("SELECT last_manual FROM users WHERE pid = 666")[0].last_manual > 0 && (await post("/api", {s: j1.session, op: "pull", company: 900})).status === 429, "viewer: Update HUB runs for the company and shares the director's 10-minute wait");
ok(!JSON.stringify([vc, vk, vpl]).includes("FFFFFFFFFFFFFFFF"), "viewer: the director's key is never in an answer");
let ro = true;
for (const opx of ["export", "delete_day", "delete_data", "import", "settings_put", "share_add"]) { const r = await post("/api", {s: j1.session, op: opx, company: 900, day: "2026-01-01", confirm: "DELETE", data: {}, days: [], ids: [1], pid: 5}); if (r.ok || r.status !== 403) ro = false; }
ok(ro && rows900().length === 3, "viewer: export / delete / import / settings / share still refused (they change or hand out the director's records)");
ok((await post("/api", {s: j1.session, op: "overview", company: 105904})).status === 403, "viewer: a company not shared with them is refused");
// Dec 18 2026: a viewer who becomes director of the shared company no longer sees it listed as shared (no double entry)
env.DB._db.prepare("UPDATE users SET director = 1, company_id = 900 WHERE pid = 444").run();
ok(((await post("/api", {s: j1.session, op: "me"})).shared || []).length === 0, "viewer now directs the shared company: it isn't listed as shared too");
env.DB._db.prepare("UPDATE users SET director = 0, company_id = NULL WHERE pid = 444").run();
ok((await post("/api", {s: j1.session, op: "me"})).shared.length === 1, "...and is listed again once they no longer direct it");
const sl = await post("/api", {s: f1.session, op: "share_list"});
ok(sl.ok && sl.shares[0].last_view > 0, "share_list: when the viewer last looked");
const sr = await post("/api", {s: f1.session, op: "share_remove", pid: 444});
ok(sr.ok && sr.shares.length === 0 && (await post("/api", {s: j1.session, op: "overview", company: 900})).not_shared, "revoked: the viewer's next request is refused");
const jr = await post("/login", {key: "DDDDDDDDDDDDDDDD"});
ok(jr.ok && jr.shared.length === 0, "revoked: a non-director can still sign in, with nothing shared");
// an employee of the shared company can be a viewer too; the director's own log out & delete removes the shares
await post("/api", {s: f1.session, op: "share_add", pid: 333});
const wv1 = await post("/login", {key: "CCCCCCCCCCCCCCCC"});
ok(wv1.ok && wv1.shared.length === 1 && (await post("/api", {s: wv1.session, op: "overview", company: 900})).ok, "an employee can be a shared viewer");
ok((await post("/api", {s: wv1.session, op: "signout", company: 900})).ok, "a viewer can log out");
Date.now = () => T0;

// 7j. Dec 15 2026: STOCK - a producer (salt, no buy cost) over consecutive days; the analysis behind the Stock tab
{
  env.DB._db.prepare("DELETE FROM company_day WHERE company_id = 900").run();
  const salt = [   // day, price, in_stock, sold, worth, storage space, customers
    ["2026-11-30", 7000, 1000, 400, 2800000, 5000, 60], ["2026-12-01", 7000, 1300, 400, 2800000, 5000, 61],
    ["2026-12-02", 7500, 1650, 300, 2250000, 5000, 50], ["2026-12-03", 7500, 2000, 300, 2250000, 5000, 52],
    ["2026-12-04", 7500, 2300, 350, 2625000, 5000, 55], ["2026-12-05", 6500, 0, 900, 5850000, 5000, 90],
    ["2026-12-06", 6500, 400, 500, 3250000, 5000, 80], ["2026-12-08", 7000, 4900, 450, 3150000, 5000, 70]];
  const ins = env.DB._db.prepare("INSERT INTO company_day (company_id, day, captured, by_pid, rating, weekly_income, daily_income, weekly_customers, daily_customers, employees, data, source) VALUES (900, ?, ?, 666, 5, 1, ?, 1, ?, 5, ?, 'timer')");
  salt.forEach(([day, price, inS, sold, worth, space, cust], i) => ins.run(day, Date.parse(day + "T18:10:00Z"), worth, cust, JSON.stringify({
    company: {ID: 900, daily_income: worth, daily_customers: cust}, company_detailed: {upgrades: {storage_size: "Large room", storage_space: space}},
    company_employees: {1: {name: "A", position: "Mill Operator", effectiveness: {total: 100 + i * 5}}, 2: {name: "B", position: "Electrician", effectiveness: {total: 90}}},
    company_stock: {"Salt (ton)": {cost: 0, rrp: 7500, price, in_stock: inS, on_order: 0, sold_amount: sold, sold_worth: worth}}})));
  env.DB._db.prepare("INSERT OR REPLACE INTO user_settings (pid, updated, data) VALUES (666, 200, ?)").run(JSON.stringify({stockAlert: {level: 95}}));
  let st = await post("/api", {s: f1.session, op: "stock", days: 30});
  ok(st.ok && st.has && st.days.length === 8 && st.products.length === 1 && st.products[0].name === "Salt (ton)" && st.products[0].producer === true, "stock: 8 days, one product (a producer: no buy cost)");
  ok(st.unit === "t" && st.products[0].unit === "t" && st.madeLabel === "Made", "stock: unit from the product name (ton -> t), 'Made' for a producer");
  const D = k => st.days.find(d => d.day === k);
  ok(D("2026-11-30").items["Salt (ton)"].made === null && D("2026-12-01").items["Salt (ton)"].made === 700 && D("2026-12-02").items["Salt (ton)"].made === 650, "stock: made = stock change + sold (first day blank)");
  ok(D("2026-12-08").items["Salt (ton)"].made === null, "stock: a missing day before leaves made blank");
  ok(D("2026-12-05").out[0] === "Salt (ton)" && D("2026-12-05").items["Salt (ton)"].out && !D("2026-12-08").full, "stock: sold-out day flagged; 98% isn't 'full'");
  ok(D("2026-12-08").fill === 98 && !D("2026-12-08").full && D("2026-12-02").items["Salt (ton)"].rrpPct === 100 && D("2026-12-05").items["Salt (ton)"].avg === 6500, "stock: storage %, price as % of RRP, average price per ton");
  const P = st.products[0];
  ok(P.groups.length === 3 && P.groups.find(x => x.price === 6500).outDays === 1 && P.groups.find(x => x.price === 6500).used === 1 && P.groups.find(x => x.price === 6500).soldAvg === 500, "price groups: a sold-out day is left out of the averages");
  ok(P.best === 7000 && P.groups.find(x => x.price === 7000).worthAvg === 2916667, "price groups: best price needs two prices with 2+ usable days (7000: " + JSON.stringify(P.groups.map(x => [x.price, x.used, x.worthAvg])) + ")");
  ok(st.now && st.now.used === 4900 && st.now.free === 100 && st.now.space === 5000 && st.now.size === "Large room", "stock now: used / free / storage size");
  ok(st.now.customers === 70 && st.now.custAvg === 65 && st.weeks[1].customers === 448 && st.weeks[1].custDays === 7 && P.groups.find(x => x.price === 7500).custAvg === 52, "customers: latest, 7-day average, per week and per price");
  ok(st.weeks.length === 2 && st.weeks[0].week === "2026-12-13" && st.weeks[1].week === "2026-12-06" && st.weeks[1].outDays === 1 && st.weeks[1].sold === 3150 && st.weeks[1].days === 7, "weeks: Monday-Sunday, sold and sold-out days (" + JSON.stringify(st.weeks) + ")");
  ok(st.level === 95 && st.alerts.length === 1 && st.alerts[0].kind === "storage", "alerts: the director's synced level (95%) - 98% is over it");
ok((await post("/api", {s: f1.session, op: "stock", days: 30, level: 99})).alerts.length === 0, "alerts: under the chosen level, no storage alert");
  st = await post("/api", {s: f1.session, op: "stock", days: 30, level: 90});
  ok(st.alerts.some(a => a.kind === "storage" && /98% full/.test(a.text)), "alerts: storage over the chosen level");
  env.DB._db.prepare("UPDATE company_day SET data = ?, summary = NULL WHERE company_id = 900 AND day = '2026-12-08'").run(JSON.stringify({company: {ID: 900}, company_detailed: {upgrades: {storage_size: "Large room", storage_space: 5000}},
    company_stock: {"Salt (ton)": {cost: 0, rrp: 7500, price: 7000, in_stock: 0, on_order: 0, sold_amount: 450, sold_worth: 3150000}}}));
  st = await post("/api", {s: f1.session, op: "stock", days: 30});
  ok(st.alerts.some(a => a.kind === "soldout" && /Salt \(ton\) sold out/.test(a.text)), "alerts: a sell-out at the latest read");
  ok((await post("/api", {s: f1.session, op: "overview"})).days.every(d => d.stock === undefined), "overview: days come without the stock detail");
  // Dec 15 2026 (suggestions 2, 3, 6): suggested price, production measurement, storage payback
  env.DB._db.prepare("INSERT OR REPLACE INTO kv (k, at, v) VALUES ('ref:all', ?, ?)").run(Date.now(), JSON.stringify({companies: [{id: 37, name: "Private Security Firm", cost: 4500000000}]}));
  env.DB._db.prepare("UPDATE company_day SET data = ?, summary = NULL WHERE company_id = 900 AND day = '2026-12-04'").run(JSON.stringify({company: {ID: 900, daily_income: 2625000, daily_customers: 55},
    company_detailed: {upgrades: {storage_size: "Large room", storage_space: 2300}}, company_employees: {1: {effectiveness: {total: 120}}, 2: {effectiveness: {total: 90}}},
    company_stock: {"Salt (ton)": {cost: 0, rrp: 7500, price: 7500, in_stock: 2300, on_order: 0, sold_amount: 350, sold_worth: 2625000}}}));
  st = await post("/api", {s: f1.session, op: "stock", days: 30});
  const sg = st.products[0].suggest;
  ok(sg && sg.kind === "fit" && sg.price >= 5850 && sg.price <= 8250 && ["high", "medium", "low"].includes(sg.confidence) && sg.prices === 3 && sg.days === 6, "suggested price: fitted on 6 usable days (sold-out days left out) at 3 prices (" + JSON.stringify(sg) + ")");
  ok(st.production && st.production.n >= 5 && st.production.avg > 0 && st.production.r !== null && st.production.days[0].per100 > 0, "production: made per 100 effectiveness, with r (" + JSON.stringify({n: st.production.n, avg: st.production.avg, r: st.production.r}) + ")");
  ok(st.storage && st.storage.size === "Large room" && st.storage.next === "Huge room" && st.storage.cost === 675000000 && st.storage.fullDays === 1 && st.storage.held === 75 && st.storage.payback > 0, "storage payback: next room priced from start-up cost, output held back on full days (" + JSON.stringify(st.storage) + ")");
  // Dec 20 2026: Break even - start-up cost + upgrades from a new company to today's level (Torn wiki %), the changes the
  // Hub saw, net income on record, sell-back value; settings saved by the director only
  { env.DB._db.prepare("INSERT OR REPLACE INTO kv (k, at, v) VALUES ('ref:all', ?, ?)").run(Date.now(), JSON.stringify({companies: [{id: 37, name: "Private Security Firm", cost: 4500000000, default_employees: 4}]}));
    const two = env.DB._db.prepare("SELECT day, data FROM company_day WHERE company_id = 900 AND (source IS NULL OR source <> 'import') ORDER BY day DESC LIMIT 2").all();
    const setUp = (day, data, cap, staff, store) => { const d = JSON.parse(data); d.company = Object.assign(d.company || {}, {employees_capacity: cap});
      d.company_detailed = Object.assign(d.company_detailed || {}, {upgrades: Object.assign((d.company_detailed || {}).upgrades || {}, {staffroom_size: staff, storage_size: store})});
      env.DB._db.prepare("UPDATE company_day SET data = ? WHERE company_id = 900 AND day = ?").run(JSON.stringify(d), day); };
    setUp(two[1].day, two[1].data, 6, "Small staff room", "Large room"); setUp(two[0].day, two[0].data, 7, "Standard staff room", "Large room");
    const be = await post("/api", {s: f1.session, op: "breakeven"});
    const U = be.upgrades, h = be.history || [];
    ok(be.ok && be.startup === 4500000000 && U.size.steps === 3 && U.size.cost === 2700000000 && U.staff.cost === 337500000 && U.storage.cost === 675000000,
       "break even: start-up 4.5bn + size 4 -> 7 (3 steps, 60%) + Standard staff room (7.5%) + Large room (15%) (" + JSON.stringify(U) + ")");
    ok(h.some(x => x.what === "Company size" && x.cost === 1350000000 && x.day === two[0].day) && h.some(x => x.what === "Staff room" && x.cost === 225000000),
       "break even: upgrades the Hub saw happen, priced per step (6 -> 7 employees 30%, Small -> Standard staff room 5%)");
    ok(be.resale === Math.round(0.75 * (4500000000 + 2700000000 + 337500000 + 675000000) + 0.05 * be.revenue) && be.net.days > 0 && be.avg7 && be.avg7.n >= 1 && be.cfg.avg === 7 && be.cfg.on.resale === false && be.canEdit === true,
       "break even: sell-back 75% of costs + 5% of revenue on record; 7-day average; defaults (sell-back off)");
    const s1 = await post("/api", {s: f1.session, op: "breakeven_set", cfg: {on: {resale: true}, bought: 3000000000, prehub: 50000000, items: [{label: "Funds deposited", amount: 100000000, kind: "cost", date: "2026-12-14"}], avg: 30}});
    const be2 = await post("/api", {s: f1.session, op: "breakeven"});
    ok(s1.ok && be2.cfg.avg === 30 && be2.cfg.on.resale === true && be2.cfg.on.size === true && be2.cfg.bought === 3000000000 && be2.cfg.prehub === 50000000 && be2.cfg.items.length === 1 && be2.cfg.items[0].on === true,
       "break even: director saves factors, price paid, income before the Hub, own items, 30-day average");
    ok((await post("/api", {s: f1.session, op: "breakeven_set", cfg: {items: [{label: "x", amount: -5}]}})).status === 400, "break even: a negative item is refused");
    const vpid = 444, opid = env.DB._db.prepare("SELECT pid FROM users WHERE company_id = 900 AND director = 1").get().pid;
    env.DB._db.prepare("INSERT OR IGNORE INTO shares (company_id, viewer_pid, viewer_name, owner_pid, created) VALUES (900, ?, 'Viewer', ?, ?)").run(vpid, opid, Date.now());
    const bv = await post("/api", {s: j1.session, op: "breakeven", company: 900}), bvs = await post("/api", {s: j1.session, op: "breakeven_set", company: 900, cfg: {avg: 7}});
    ok(bv.ok && bv.canEdit === false && bv.cfg.avg === 30 && bvs.status === 403, "break even: a shared viewer sees it, can't change it (" + JSON.stringify({ok: bv.ok, e: bv.error, st: bv.status, ce: bv.canEdit, s: bvs.status}) + ")");
    env.DB._db.prepare("DELETE FROM shares WHERE company_id = 900 AND viewer_pid = ? AND viewer_name = 'Viewer'").run(vpid); }
  // a single price: a test plan instead of a fit
  env.DB._db.prepare("UPDATE company_day SET data = replace(replace(replace(data, '\"price\":6500', '\"price\":7500'), '\"price\":7000', '\"price\":7500'), '\"price\":8000', '\"price\":7500'), summary = NULL WHERE company_id = 900").run();
  st = await post("/api", {s: f1.session, op: "stock", days: 30});
  ok(st.products[0].suggest.kind === "test" && st.products[0].suggest.test && st.products[0].suggest.test.days === 3 && /Only one price/.test(st.products[0].suggest.test.why), "suggested price: one price tried -> a 3-day test plan (" + JSON.stringify(st.products[0].suggest) + ")");

  // Dec 15 2026 (suggestion 1): RE-RANK FORECAST from the daily company list
  env.DB._db.prepare("DELETE FROM field_day WHERE type = 37").run(); env.DB._db.prepare("DELETE FROM field_run WHERE type = 37").run();
  const fco = [[900, "Window Co", 5, 7e8, [1.1e8, 1.0e8, 1.2e8]], [901, "Above One", 5, 7.7e8, [1.1e8, 1.1e8, 1.1e8]], [902, "Way Up", 6, 1.4e9, [2e8, 2e8, 2e8]], [903, "Below", 5, 3.5e8, [5e7, 5e7, 5e7]], [904, "Low Six", 6, 7e8, [1e8, 1e8, 1e8]]];
  ["2026-12-07", "2026-12-08", "2026-12-09"].forEach((day, di) => {
    env.DB._db.prepare("INSERT INTO field_run (type, day, captured, companies, complete) VALUES (37, ?, ?, 5, 1)").run(day, Date.parse(day + "T19:00:00Z"));
    fco.forEach(([id, name, rating, weekly, daily]) => env.DB._db.prepare("INSERT INTO field_day (type, day, company_id, name, rating, weekly_income, daily_income) VALUES (37, ?, ?, ?, ?, ?, ?)").run(day, id, name, rating, weekly, daily[di])); });
  const rr = await post("/api", {s: f1.session, op: "rerank"});
  // Window Co: 3.3e8 known + 4 x 1e8 = 7.3e8; Above One 3.3e8 + 4 x 1.1e8 = 7.7e8; Low Six 3e8 + 4e8 = 7e8; Way Up 6e8 + 8e8 = 1.4e9; Below 1.5e8 + 2e8 = 3.5e8
  ok(rr.ok && rr.ready && rr.week === "2026-12-13" && rr.knownDays === 3 && rr.leftDays === 4 && rr.total === 5, "rerank: Mon-Sun week, 3 days reported, 4 to come (" + JSON.stringify({w: rr.week, k: rr.knownDays}) + ")");
  ok(rr.me && rr.me.projected === 730000000 && rr.me.place === 3 && rr.band.rating === 5 && rr.band.place === 2 && rr.band.size === 3, "rerank: projected weekly, place overall (3 of 5) and in the 5-star band (2 of 3)");
  ok(rr.gap && rr.gap.name === "Above One" && rr.gap.amount === 40000000 && rr.gap.perDay === 10000000 && rr.near.length === 5 && rr.near.find(c => c.mine), "rerank: gap to the next company up, per day left; the companies around you");

  // Dec 15 2026: dynamic for every company type - bought stock with no unit in its name
  env.DB._db.prepare("UPDATE company_day SET data = ?, summary = NULL WHERE company_id = 900 AND day = '2026-12-08'").run(JSON.stringify({company: {ID: 900}, company_detailed: {upgrades: {storage_space: 5000}},
    company_stock: {"Teddy Bear": {cost: 300, rrp: 600, price: 550, in_stock: 5000, on_order: 0, sold_amount: 20, sold_worth: 11000}}}));
  st = await post("/api", {s: f1.session, op: "stock", days: 30});
  const tb = st.products.find(p => p.name === "Teddy Bear");
  ok(tb && tb.unit === "" && tb.producer === false && st.unit === "" && st.madeLabel === "Made / received" && st.alerts.some(a => a.kind === "storage" && /new stock won't fit/.test(a.text)), "stock: bought stock -> no unit, 'Received', storage-full wording (" + st.madeLabel + ")");
  // shared viewers read it too
  await post("/api", {s: f1.session, op: "share_add", pid: 333});
  const wv2 = await post("/login", {key: "CCCCCCCCCCCCCCCC"});
  ok((await post("/api", {s: wv2.session, op: "stock", company: 900})).ok, "stock: a shared viewer can read it");
  ok((await post("/api", {s: wv2.session, op: "rerank", company: 900})).ok, "rerank: a shared viewer can read it");
}

// Dec 16 2026: a director's unusable key never signs a shared viewer out
{ env.DB._db.prepare("DELETE FROM kv WHERE k = 'ref:all'").run();
  env.DB._db.prepare("INSERT OR REPLACE INTO shares (company_id, viewer_pid, owner_pid, created) VALUES (900, 333, 666, ?)").run(Date.now());
  const vs = (await post("/login", {key: "CCCCCCCCCCCCCCCC"})).session;
  env.DB._db.prepare("UPDATE users SET key_state = 'none', key_sealed = NULL WHERE pid = 666").run();
  const r = await post("/api", {s: vs, op: "reference", company: 900});
  ok(r.status === 409 && r.owner_key && !r.signin, "viewer: the director's missing key gives an error, not a sign-out");
  ok((await post("/api", {s: vs, op: "me", company: 900})).ok, "viewer: still signed in afterwards");
  env.DB._db.prepare("UPDATE users SET key_state = 'ok' WHERE pid = 666").run(); }

// Dec 16 2026: the script's download link is on the main page after sign-in, not on the sign-in page
{ const sp = await (await worker.fetch(new Request("https://hub.test/signin"), env, ctx)).text();
  ok(!/greasyfork/.test(sp) && !sp.includes("${"), "sign-in page: no download link (signed-in users only)");
  const ap = await (await worker.fetch(new Request("https://hub.test/", {headers: {Cookie: "tcd_s=" + f1.session}}), env, ctx)).text();
  ok(ap.includes("https://greasyfork.org/en/scripts/609468") && ap.includes("Install from Greasy Fork") && /function drawOverview\(\)\{app\.append\(scriptStrip\(\)\)/.test(ap), "signed-in page: the script's download link on the main page (Overview)"); }

// Dec 25 2026: the value watch is removed (user: "Remove value watch. This isnt necessary anymore.")
{ const base = T0 + 60 * 86400000;   // well after every earlier test's clock (cooldowns, last reads)
  Date.now = () => base; calls = [];
  var s9 = (await post("/login", {key: "FFFFFFFFFFFFFFFF"})).session; await settle();   // sign-in -> daily read
  ok(!calls.some(c => c.startsWith("/v2/company/employees")) && (await post("/api", {s: s9, op: "valuewatch"})).ok === false, "value watch removed: no employee value reads, no op");
  // Dec 18 2026: daily income / expenses breakdown
  const bdays = q("SELECT day FROM company_day WHERE company_id = 900 ORDER BY day").map(r => r.day);
  const bk = await post("/api", {s: s9, op: "breakdown", days: bdays.slice(-2).concat(["2001-01-01", "bad"])});
  const bx = bk.days && bk.days[bk.days.length - 1];
  ok(bk.ok && bk.days.length === Math.min(2, bdays.length) && bx.staff.length > 0 && bx.wages === bx.staff.reduce((t, e) => t + (e.wage || 0), 0)
     && bx.profit === bx.income - bx.wages - bx.ads && Array.isArray(bx.products) && Array.isArray(bx.bought), "breakdown: income, each wage, ads, profit, products, stock bought (unknown days skipped)");
  ok((await post("/api", {s: s9, op: "breakdown", days: []})).ok === false, "breakdown: needs days");
  { const rec = (inS, sold) => JSON.stringify({company: {ID: 900, daily_income: 2000000, company_type: 1}, company_detailed: {advertising_budget: 100000},
      company_employees: {"1": {name: "Ann", position: "Clerk", wage: 50000}},
      company_stock: {"Teddy Bear": {cost: 5000, rrp: 9000, price: 9500, in_stock: inS, on_order: 0, sold_amount: sold, sold_worth: sold * 9500}}});
    env.DB._db.prepare("INSERT INTO company_day (company_id, day, captured, by_pid, data, source) VALUES (900, '2030-01-01', 1, 666, ?, 'timer')").run(rec(100, 40));
    env.DB._db.prepare("INSERT INTO company_day (company_id, day, captured, by_pid, data, source) VALUES (900, '2030-01-02', 2, 666, ?, 'timer')").run(rec(80, 50));
    const bb = (await post("/api", {s: s9, op: "breakdown", days: ["2030-01-02"]})).days[0];
    ok(bb.bought.length === 1 && bb.bought[0].qty === 30 && bb.boughtTotal === 150000 && bb.products[0].worth === 475000 && bb.profit === 2000000 - 50000 - 100000,
      "breakdown: stock bought = received (80 - 100 + 50 = 30) x cost $5,000; product sold worth; profit unchanged");
    // Dec 19 2026 (Overview revamp): each product carries received / in stock / on order for the Stock tile
    const pp = bb.products[0];
    ok(pp.made === 30 && pp.in === 80 && pp.ord === 0 && pp.bought === true && pp.sold === 50, "breakdown: product received 30, 80 left in stock, nothing on order");
    ok(pp.prev === 100, "breakdown: previous stock = the day before's in stock (100)");
    const b1 = (await post("/api", {s: s9, op: "breakdown", days: ["2030-01-01"]})).days[0];
    ok(b1.products[0].made === null && b1.boughtTotal === null, "breakdown: no day before stored -> received and stock bought unknown (never estimated)");
    env.DB._db.prepare("DELETE FROM company_day WHERE company_id = 900 AND day LIKE '2030-%'").run(); }
  // Dec 19 2026: the Days tab is gone; its day picking, delete, Weeks table, popularity and total effectiveness are on the Overview
  ok(!homeT.includes('["days","Days"]') && !homeT.includes("function drawDays(") && !homeT.includes("function bkCard(") && !homeT.includes("Stored size")
    && homeT.includes("function dayPicker(") && homeT.includes("function calendar(") && homeT.includes("Delete this day") && homeT.includes('"Weeks "')
    && homeT.includes('"Total effectiveness"') && homeT.includes('"Popularity"') && homeT.includes("function ovFill(") && homeT.includes("the same on the records either side") && homeT.includes("OV.first_report&&k<OV.first_report") && homeT.includes('"= Now"') && homeT.includes("function soldPrice(") && homeT.includes("Estimated value") && homeT.includes("function stkLedger(") && homeT.includes("Total Net Income:") && homeT.includes("Storage max") && homeT.includes('["breakeven","Break even"]') && homeT.includes("function drawBreakeven(") && homeT.includes("Net change") && homeT.includes('" free"') && !homeT.includes("function priceTable(") && !homeT.includes("function prodCard(") && !homeT.includes("function stockWeeks("), "page: Days tab removed; day picker (arrows + calendar), delete, weeks, popularity + effectiveness on the Overview");
  ok(homeT.includes("function ovTiles(") && homeT.includes("Net weekly income") && homeT.includes("can't be totalled") && !homeT.includes("Trains left") && !homeT.includes("function chart(")
    && !homeT.includes('el("h2","","Re-rank forecast")'), "page: revamped Overview (figure tiles + markers, no trains / graph / re-rank / log / employees)");
  ok(!homeT.includes('["value","Value watch"]') && !homeT.includes("function moveCard("), "page: no Value watch (removed Dec 25 2026)");
  Date.now = () => T0; }

// Dec 19 2026: RANKINGS - settings (off by default, director only), cost per read, 18:00 band reads (one star level a
// call, updated vs unconfirmed, stops when done), the midnight snapshot verifying them, and the rankings answer
{ const d2 = T0 + 2 * 86400000 - 35 * 60000;   // 18:05, two days after T0
  // fresh type-37 company lists for report days T0 and T0+1 (an earlier test replaced them): two midnight snapshots
  env.DB._db.prepare("DELETE FROM field_day WHERE type = 37").run(); env.DB._db.prepare("DELETE FROM field_run WHERE type = 37").run();
  env.DB._db.prepare("DELETE FROM kv WHERE k = 'snap:hash'").run(); env.DB._db.prepare("INSERT OR REPLACE INTO kv (k, at, v) VALUES ('snap:day', 0, '2000-01-01')").run();
  for (const t of [T0 + 320 * 60000, T0 + 86400000 + 320 * 60000]) { Date.now = () => t; await worker.scheduled({scheduledTime: t}, env, ctx); await settle(); }
  Date.now = () => d2;
  const rs = (await post("/login", {key: "BBBBBBBBBBBBBBBB"})).session; await settle();
  const r0 = await post("/api", {s: rs, op: "rankings"});
  ok(r0.ok && r0.on === true && r0.mode === "range" && r0.canEdit && r0.canRefresh && r0.cost.stars === 7 && r0.cost.levels.join() === "6,7,8"
     && r0.cost.range.companies === 77 && r0.cost.range.calls === 3 && r0.cost.all.companies === 232 && r0.cost.all.calls === 3,
     "rankings always on (snapshot); cost: range 6-8★ = 77 companies, 3 calls, all = 232, 3 calls");
  // Dec 25 2026: no scheduled band reads - only the director's Refresh rankings (2-minute cooldown)
  calls = []; await worker.scheduled({scheduledTime: d2}, env, ctx); await settle();
  ok(!calls.some(c => c.startsWith("/v2/company/search")), "18:05: no scheduled band read");
  const vw = (await post("/login", {key: "CCCCCCCCCCCCCCCC"})).session;
  ok((await post("/api", {s: vw, op: "rank_set", mode: "all"})).ok !== true, "someone else can't change it");
  calls = []; const rf = await post("/api", {s: rs, op: "rank_refresh"});
  const sc = calls.filter(c => c.startsWith("/v2/company/search"));
  ok(rf.ok && rf.result.updated === 2 && rf.result.total === 77 && sc.length === 3, "Refresh rankings: one search call per star level (6, 7, 8), 2 of 77 have today's report");
  // Dec 25 2026: the benchmark's staff lists ride along with the press (top 10 by weekly income per employee at your
  // star and the next one, within 2 staff of your size), and are saved for 7 days
  const bc = calls.filter(c => /^\/v2\/company\/\d+\/employees/.test(c));
  ok(rf.result.bench && rf.result.bench.read === bc.length && bc.length > 0 && bc.length <= 10 && rf.result.calls === 3 + bc.length, "Refresh rankings also reads the benchmark's staff lists (up to 10), counted in its calls");
  const bn = await post("/api", {s: rs, op: "bench"});
  const me38 = bn.me, per = bn.targets.map(t => t.weekly / t.hired);
  ok(bn.ok && bn.total === bn.targets.length && bn.total <= 10 && bn.have === bc.length && bn.targets.every(t => (t.rating === me38.rating || t.rating === me38.rating + 1) && Math.abs(t.hired - me38.hired) <= 2)
     && per.every((v, i) => !i || per[i - 1] >= v) && bn.rule.days === 7, "op bench: your star + the next, within 2 staff, best weekly income per employee first, saved lists marked");
  const rf2 = await post("/api", {s: rs, op: "rank_refresh"});
  ok(rf2.status === 429 && rf2.retry_in > 0 && rf2.retry_in <= 120000, "Refresh rankings: once every 2 minutes");
  let rk = await post("/api", {s: rs, op: "rankings"});
  ok(rk.band && rk.band.updated === 2 && rk.band.rows.some(r => r.mine) && rk.band.me && rk.band.me.starPlace >= 1 && rk.refresh_in > 0, "rankings: the refreshed read, your row + your place at your stars");
  for (let i = 75; i < 105; i++) bandDone.add(1000 + i);
  Date.now = () => d2 + 2 * 60000 + 1000; calls = [];
  const rf3 = await post("/api", {s: rs, op: "rank_refresh"});
  ok(rf3.result.updated === 32, "a later refresh: 32 have the report (nothing marked unconfirmed)");
  ok(rf3.result.bench.read === 0 && !calls.some(c => /^\/v2\/company\/\d+\/employees/.test(c)), "a later refresh: the saved staff lists (7 days) aren't read again");
  rk = await post("/api", {s: rs, op: "rankings"});
  ok(rk.band.unconfirmed === 0 && rk.day && rk.band.day > rk.day && rk.me && rk.me.place >= 1 && rk.near.some(r => r.mine), "report day and the refreshed day are kept apart");
  // midnight: the snapshot for that report day verifies the band rows
  Date.now = () => d2 + 355 * 60000; await worker.scheduled({scheduledTime: Date.now()}, env, ctx); await settle();
  const vd = q("SELECT snap_diff, COUNT(*) c FROM band_day GROUP BY snap_diff ORDER BY snap_diff");
  ok(vd.reduce((t, x) => t + x.c, 0) === 32 && vd.some(x => x.snap_diff === 1 && x.c === 30), "midnight snapshot verifies the refreshed rows: 30 differed (flagged)");
  rk = await post("/api", {s: rs, op: "rankings"});
  ok(rk.day === q("SELECT MAX(day) d FROM field_run WHERE complete = 1")[0].d && rk.movement.length >= 2 && rk.movement.every(m => m.total > 0)
     && !rk.rivals && Array.isArray(rk.sundays) && rk.typeName !== undefined, "rankings: newest full report day, movement per day, Sundays (no rival history)");
  ok((await post("/api", {s: rs, op: "rank_set", mode: "all"})).mode === "all", "toggle: All of your type");
  ok(rk.standings && rk.standings.all.place === rk.me.place && rk.near.some(r => r.mine), "standing: everyone, you in it");
  // STAR ESTIMATE (Dec 25 2026): shares learnt from a Saturday -> Sunday pair (10 companies at 7★: 2 drop, 2 go up)
  { const ins = env.DB._db.prepare("INSERT OR REPLACE INTO field_day (type, day, company_id, name, rating, weekly_income) VALUES (55, ?, ?, 'x', ?, ?)");
    for (let k = 0; k < 10; k++) { ins.run("2026-11-28", 9000 + k, 7, 100); ins.run("2026-11-29", 9000 + k, k < 2 ? 8 : k >= 8 ? 6 : 7, 100); }
    env.DB._db.prepare("INSERT OR REPLACE INTO field_run (type, day, captured, companies, complete) VALUES (55, '2026-11-28', 1, 10, 1), (55, '2026-11-29', 1, 10, 1)").run();
    env.DB._db.prepare("DELETE FROM kv WHERE k = 'starshares'").run();
    const rr = await post("/api", {s: rs, op: "rerank"}), E = rr.estimate;
    ok(rr.ok && E && E.ready && E.sundays >= 1 && E.rating === rr.me.rating && [E.rating - 1, E.rating, E.rating + 1].includes(E.est) && ["up", "down", "stay"].includes(E.call)
       && E.dropShare > 0 && E.upShare > 0, "re-rank: star estimate from the share of each star that moved (drop + up shares learnt from the Sundays)");
    ok(q("SELECT COUNT(*) c FROM kv WHERE k LIKE 'starest:%'")[0].c >= 1, "the week's estimate is kept for the track record");
    env.DB._db.prepare("DELETE FROM field_day WHERE type = 55").run(); env.DB._db.prepare("DELETE FROM field_run WHERE type = 55").run(); env.DB._db.prepare("DELETE FROM kv WHERE k = 'starshares'").run(); }
  ok(homeT.includes('["rankings","Rankings"]') && homeT.includes("function drawRankings(") && homeT.includes("Within your range") && homeT.includes("Refresh rankings")
     && homeT.includes("# descending") && homeT.includes("Estimated stars") && !homeT.includes('el("h2","","Today so far ")'), "page: Rankings tab (refresh, rank sort, star estimate)");
  ok(homeT.includes("function asReqs(p){if(!AS||!AS.pos)return [];") && homeT.includes("if(diffs.length&&!AS){if(!ASLOAD)asLoad();") && homeT.includes('rh.append(el("span","dim","companies just above you"));app.append(rh,benchCard())'),
     "page: role composition on Employees, waits for the position requirements (no blank page)");
  bandDone.clear(); Date.now = () => T0; }

// 7m. Dec 26 2026: LAB - measurement only. Twelve consecutive days built from a known rule (made = 20 per 100 Mill
// Operator effectiveness x (1 + 0.5 x Foreman effectiveness / 100)); one employee moves on day 7, so that day is mixed.
{
  env.DB._db.prepare("DELETE FROM company_day WHERE company_id = 900").run();
  const ins = env.DB._db.prepare("INSERT INTO company_day (company_id, day, captured, by_pid, rating, daily_income, daily_customers, employees, data, source) VALUES (900, ?, ?, 666, 5, ?, ?, 4, ?, 'timer')");
  const mo = [300, 320, 310, 340, 360, 330, 350, 370, 365, 390, 380, 400], pf = [80, 60, 100, 70, 90, 110, 85, 65, 120, 95, 75, 105];
  for (let i = 0; i < 12; i++) {
    const day = new Date(Date.parse("2026-12-01T12:00:00Z") + i * 864e5).toISOString().slice(0, 10);
    const made = Math.round(20 * mo[i] / 100 * (1 + 0.5 * pf[i] / 100)), cust = 40 + i, sold = i % 4 === 3 ? made + 200 : Math.round(made * 0.8);
    const left = i % 4 === 3 ? 0 : 500;
    const emp = {1: {name: "Mo1", position: "Mill Operator", effectiveness: {total: mo[i] / 2}}, 2: {name: "Mo2", position: "Mill Operator", effectiveness: {total: mo[i] / 2}},
      3: {name: "Fo", position: "Production Foreman", effectiveness: {total: pf[i]}}, 4: {name: "Sa", position: i >= 6 ? "Secretary" : "Sales Executive", effectiveness: {total: 90}}};
    ins.run(day, Date.parse(day + "T18:10:00Z"), sold * 7000, cust, JSON.stringify({company: {ID: 900, daily_customers: cust}, company_detailed: {popularity: 30 + i, advertising_budget: 500000, upgrades: {storage_size: "Small room", storage_space: 10000}},
      company_employees: emp, company_stock: {"Salt (ton)": {cost: 0, rrp: 7500, price: 7500, in_stock: left, on_order: 0, sold_amount: sold, sold_worth: sold * 7500, created_amount: made}}}));
  }
  const lab = await post("/api", {s: f1.session, op: "lab"});
  const best = lab.production.filter(m => m.miss != null).sort((a, b) => a.miss - b.miss)[0];
  ok(lab.ok && lab.counts.days === 12 && lab.counts.mixedDays === 2 && lab.changes.length === 1 && lab.changes[0].kind === "moved" && lab.changes[0].to === "Secretary" && lab.changes[0].day === "2026-12-07",
     "lab: roster change found from the daily rosters (Sales Executive -> Secretary on 7 Dec); the first day and that day are mixed");
  // a 3-term model containing the same two can tie it (its extra strength fits ~0); the Foreman multiplier must be in the winner
  ok(best && /^Mill Operator × Production Foreman/.test(best.name) && best.miss < 0.01 && Math.abs(best.params[0] - 20) < 0.5 && Math.abs(best.params[1] - 0.5) < 0.02,
     "lab: the Foreman-as-multiplier model wins and recovers the rule (rate " + (best && best.params[0].toFixed(2)) + ", strength " + (best && best.params[1].toFixed(3)) + ")");
  ok(lab.counts.salesDays === lab.days.filter(d => !d.mixed && !d.out).length && lab.counts.outDays === 3 && lab.censored && lab.censored.days >= 1, "lab: sold-out days left out of sales and checked afterwards");
  ok((await post("/api", {s: wv1 ? wv1.session : "x", op: "lab"})).ok !== true, "lab: not for anyone but the director");
  const hp = homeT;
  const scr = [...hp.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(x => x[1]).join("\n");
  let parsed = true; try { new Function(scr); } catch (e) { parsed = e.message; }
  ok(parsed === true, "page: its script still parses after the Lab (" + parsed + ")");
  ok(hp.includes('["lab","Lab"]') && hp.includes("function drawLab(") && hp.includes("Measurement only"), "page: Lab tab");
}

// ---- Dec 27 2026: RECRUITMENT HISTORY - a later file shows Beta out of company 2002 -> "left a company in the last 7 days" ----
{
  recruitLeft = true;
  const lastFile = q("SELECT v FROM kv WHERE k = 'usnap:day'")[0].v;
  const later = Date.parse(lastFile + "T03:30:00Z") + 2 * 864e5;
  Date.now = () => later; await worker.scheduled({scheduledTime: later}, env, ctx); await settle();
  const row = q("SELECT company, left_day, left_company, day FROM recruit_pool WHERE id = 5002")[0];
  ok(row && row.company === 0 && row.left_company === 2002 && row.left_day === new Date(later).toISOString().slice(0, 10), "player snapshot: leaving company 2002 is recorded (day + company)");
  const L1 = await post("/api", {s: f1.session, op: "recruits", left: true}), L2 = await post("/api", {s: f1.session, op: "recruits", emp: "employed", left: true});
  ok(L1.ok && L1.rows.map(x => x.id).join() === "5002" && L1.rows[0].left_recent && L1.rows[0].left_company_name === "Deep Dig" && L2.total === 0,
    "recruits: Left a company (7 days) + Unemployed shows Beta with the company left; with Employed nobody");
  const keep = q("SELECT COUNT(*) n FROM recruit_pool")[0].n;
  ok(keep === 4, "player snapshot: rows kept between files (history)");
  Date.now = () => later + 9 * 864e5;
  ok((await post("/api", {s: f1.session, op: "recruits", left: true})).total === 1, "recruits: the newest file is still the one from that day, so its 7 days still count");
}

// ---- Dec 27 2026: COMPANY SNAPSHOT RETENTION - other company types keep 90 days, Hub companies' types are kept for good ----
{
  const t0 = Date.parse(q("SELECT v FROM kv WHERE k = 'usnap:day'")[0].v + "T18:05:00Z") + 864e5, hd = new Date(t0 - 18 * 3600e3).toISOString().slice(0, 10);
  const old = new Date(Date.parse(hd + "T12:00:00Z") - 120 * 864e5).toISOString().slice(0, 10), recent = new Date(Date.parse(hd + "T12:00:00Z") - 10 * 864e5).toISOString().slice(0, 10);
  const add = (type, day, id) => { env.DB._db.prepare("INSERT OR REPLACE INTO field_day (type, day, company_id, name, rating) VALUES (?, ?, ?, 'x', 3)").run(type, day, id);
    env.DB._db.prepare("INSERT OR REPLACE INTO field_run (type, day, captured, companies, complete) VALUES (?, ?, 1, 1, 1)").run(type, day); };
  add(99, old, 9901); add(99, recent, 9902); add(37, old, 3701);
  Date.now = () => t0; await worker.scheduled({scheduledTime: t0}, env, ctx); await settle();
  const f99 = q("SELECT company_id FROM field_day WHERE type = 99 ORDER BY company_id").map(r => r.company_id), f37 = q("SELECT COUNT(*) n FROM field_day WHERE type = 37 AND day = ?", old)[0].n;
  ok(f99.join() === "9902" && f37 === 1 && q("SELECT COUNT(*) n FROM field_run WHERE type = 99 AND day = ?", old)[0].n === 0,
    "retention: another type's 120-day-old snapshot rows are removed, its recent ones and the Hub companies' type (37) are kept");
}

// ---- Dec 28 2026: NEW HIRE ESTIMATES - the Hub keeps the estimate of an employee Torn hasn't reported, then records Torn's first numbers ----
{
  const kvv = k => { const r = q("SELECT v FROM kv WHERE k = ?", k)[0]; return r ? JSON.parse(r.v) : null; };
  env.DB._db.prepare("INSERT OR REPLACE INTO kv (k, at, v) VALUES ('ref:all', ?, ?)").run(Date.now(), JSON.stringify({companies: [{id: 37, name: "Private Security Firm",
    positions: [{name: "Guard", ability: "None", working_stats: {required: {manual_labor: 1000, intelligence: 0, endurance: 2000}}}]}]}));
  const base = await scriptReading(), t1 = Date.now() + 3600e3;
  const withNew = ef => Object.assign({}, base, {company_employees: Object.assign({}, base.company_employees, {103: {name: "Newbie", position: "Guard", manual_labor: 500, intelligence: 10, endurance: 1000, effectiveness: ef}})});
  Date.now = () => t1;
  const a1 = await post("/api", {s: f1.session, op: "push", data: withNew({total: 0})});
  const n1 = kvv("nh:900");
  ok(a1.ok && n1 && n1["103"] && n1["103"].est.position === "Guard" && n1["103"].est.ws === 54 && n1["103"].est.total === 54 && !n1["103"].actual,
    "new hire: Torn hasn't reported Newbie -> estimate kept (Guard, HR bonus x1.2: 27 + 27 working stats, no education / manager in this company)");
  Date.now = () => t1 + 60000;
  await post("/api", {s: f1.session, op: "push", data: withNew({working_stats: 46, settled_in: 0, director_education: 0, total: 46})});
  const n2 = kvv("nh:900"), lg = q("SELECT note FROM collect_log WHERE company_id = 900 AND kind = 'newhire' ORDER BY id DESC LIMIT 1")[0];
  ok(n2["103"].actual && n2["103"].actual.total === 46 && n2["103"].actual.ws === 46 && n2["103"].est.total === 54 && lg && /Newbie - estimated 54 as Guard, Torn 46/.test(lg.note),
    "new hire: Torn's first numbers recorded next to the estimate, with a collection-log line");
}
ok(homeT.includes("const nhU=e=>") && homeT.includes('"New · est."') && homeT.includes("function nhReal(e)") && homeT.includes('"incl. "+nhN+" estimate"'),
  "page: new hires show an estimate (New · est., ~ totals that say they include estimates)");

// ---- Dec 28 2026: MIDNIGHT CAPTURE - player + faction lists checked every 15 min from 00:00 TCT until Torn's new file
//      appears, every 30 min after 02:00, nothing more once the day's file is saved ----
{
  const lastDay = q("SELECT v FROM kv WHERE k = 'usnap:day'")[0].v;
  const D = Date.parse(lastDay + "T00:00:00Z") + 864e5, at = (hh, mm) => D + hh * 3600e3 + mm * 60e3;
  const run = async t => { Date.now = () => t; await worker.scheduled({scheduledTime: t}, env, ctx); await settle(); };
  listFreeze = Math.floor((D - 864e5) / 864e5);   // Torn still serves yesterday's files after midnight
  const u0 = userSnapCalls, f0 = facSnapCalls;
  await run(at(0, 0)); await run(at(0, 15));
  ok(userSnapCalls === u0 + 2 && facSnapCalls === f0 + 2 && q("SELECT v FROM kv WHERE k = 'usnap:day'")[0].v === lastDay && q("SELECT v FROM kv WHERE k = 'fsnap:day'")[0].v === lastDay,
    "midnight capture: 00:00 and 00:15 check both lists; yesterday's unchanged files aren't saved under today");
  listFreeze = null;   // Torn builds today's files
  await run(at(0, 30));
  const today = new Date(D).toISOString().slice(0, 10);
  ok(userSnapCalls === u0 + 3 && facSnapCalls === f0 + 3 && q("SELECT v FROM kv WHERE k = 'usnap:day'")[0].v === today && q("SELECT v FROM kv WHERE k = 'fsnap:day'")[0].v === today,
    "midnight capture: the 00:30 check finds the new files and saves both");
  await run(at(0, 45)); await run(at(1, 0)); await run(at(3, 0)); await run(at(18, 30)); await run(at(23, 30));
  ok(userSnapCalls === u0 + 3 && facSnapCalls === f0 + 3, "midnight capture: one capture per day - no more checks once the day's file is saved");
  // Dec 28 2026 ACTIVE DAYS: time played went up on every saved day after the first file (the mock adds to it each day)
  const base = q("SELECT v FROM kv WHERE k = 'usnap:actbase'")[0].v, dd = (a, z) => Math.round((Date.parse(z + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 864e5);
  const savedDays = [...new Set(q("SELECT at FROM run_log WHERE kind = 'usersnap' AND note LIKE 'saved%'").map(r => new Date(r.at).toISOString().slice(0, 10)))];
  const of = Math.min(14, dd(base, today)), want = savedDays.filter(d => d > base && dd(d, today) < of).length;
  const ra = await post("/api", {s: f1.session, op: "recruits", emp: "all"}), alpha = ra.rows.find(x => x.id === 5001);
  ok(ra.act_of === of && ra.act_max === 14 && alpha && alpha.active === want && want >= 2 && !("act_mask" in alpha),
    "active days: Alpha active " + (alpha && alpha.active) + "/" + ra.act_of + " (a day counts when time played went up; of = days tracked so far, up to 14)");
  // Dec 28 2026 CITY JOBS: Echo takes a Grocer job in the next file -> out of Unemployed, in City job
  echoGrocer = true; listFreeze = null;
  await post("/api", {s: f1.session, op: "recruit_pull"});
  const cu = await post("/api", {s: f1.session, op: "recruits"}), cc = await post("/api", {s: f1.session, op: "recruits", emp: "city"});
  ok(!cu.rows.some(x => x.id === 5005) && cc.rows.map(x => x.id).join() === "5005" && cc.rows[0].city_job === true && cc.rows[0].job === "Grocer",
    "city jobs: a Grocer leaves Unemployed and shows under City job");
  ok(q("SELECT note FROM run_log WHERE kind = 'usersnap' ORDER BY id DESC LIMIT 1")[0].note.includes("jobs: Grocer 1"), "city jobs: the log lists the job values in the file");
  // next day Torn is late: 15-minute checks until 02:00, then every 30 minutes (02:15 is not a check)
  listFreeze = Math.floor(D / 864e5);
  const E = D + 864e5, at2 = (hh, mm) => E + hh * 3600e3 + mm * 60e3, u1 = userSnapCalls;
  for (const [hh, mm] of [[0, 0], [0, 15], [0, 30], [0, 45], [1, 0], [1, 15], [1, 30], [1, 45], [2, 0], [2, 15], [2, 30]]) await run(at2(hh, mm));
  ok(userSnapCalls === u1 + 10, "midnight capture: a late file is checked every 15 minutes until 02:00, then every 30 minutes (" + (userSnapCalls - u1) + " checks)");
  listFreeze = null; echoGrocer = false;
}

// ---- Dec 28 2026: HIDE LIST - per signed-in director, kept through new player lists ----
{
  const all0 = await post("/api", {s: f1.session, op: "recruits", emp: "all", contacted: "all"});
  const h1 = await post("/api", {s: f1.session, op: "recruit_hide", id: 5001, name: "Alpha", on: true});
  const all1 = await post("/api", {s: f1.session, op: "recruits", emp: "all", contacted: "all"}), only1 = await post("/api", {s: f1.session, op: "recruits", emp: "all", contacted: "all", hidden: "only"});
  ok(h1.ok && !all1.rows.some(x => x.id === 5001) && all1.total === all0.total - 1 && only1.rows.map(x => x.id).join() === "5001" && all1.hidden === 1,
    "hide list: a hidden player leaves the list; Hidden > Only shows just them");
  await post("/api", {s: f1.session, op: "recruit_pull"});
  const all2 = await post("/api", {s: f1.session, op: "recruits", emp: "all", contacted: "all"});
  ok(!all2.rows.some(x => x.id === 5001), "hide list: still hidden after a new player list");
  env.DB._db.prepare("INSERT INTO recruit_hide (pid, player_id, name, at) VALUES (424242, 5002, 'Beta', 1)").run();   // another director hides Beta
  const mine = await post("/api", {s: f1.session, op: "recruits", emp: "all", contacted: "all"});
  ok(mine.rows.some(x => x.id === 5002) && mine.hidden === 1, "hide list: another director's hidden players don't affect yours");
  env.DB._db.prepare("DELETE FROM recruit_hide WHERE pid = 424242").run();
  const h2 = await post("/api", {s: f1.session, op: "recruit_hide", id: 5001, on: false}), all3 = await post("/api", {s: f1.session, op: "recruits", emp: "all", contacted: "all"});
  ok(h2.ok && all3.rows.some(x => x.id === 5001) && all3.hidden === 0, "hide list: Unhide brings them back");
}

// ---- Dec 28 2026: CHECK NOW - one player's last action + status from Torn (1 call, director only, 1 per 3 s) ----
{
  const cc0 = calls.length; const k1 = await post("/api", {s: f1.session, op: "recruit_check", id: 5001}); const oneCall = calls.length - cc0; const k2 = await post("/api", {s: f1.session, op: "recruit_check", id: 5002});
  ok(k1.ok && k1.last_action.status === "Idle" && k1.last_action.relative === "5 minutes ago" && k1.status.state === "Hospital" && k1.status.description === "In hospital for 20 mins"
    && JSON.stringify(k1.stats) === JSON.stringify({trains: 42, job_points: 1230, streak: 12, best_streak: 340, xanax: 1204, drugs: 1350, rehabs: 18}) && oneCall === 1,
    "check now: last action, status, trains, job points, activity streaks, Xanax, drugs and rehabs - one Torn call");
  ok(!k2.ok && k2.status === 429, "check now: a second check within 3 seconds waits");
  const kr = await post("/api", {s: f1.session, op: "recruits", emp: "all", contacted: "all"}), a1 = kr.rows.find(x => x.id === 5001);
  ok(a1 && a1.chk && a1.chk.stats && a1.chk.stats.trains === 42 && a1.chk.last_action.status === "Idle" && a1.chk.at === k1.at, "check now: the result is kept and comes back with the player list (after a refresh)");
}
ok(homeT.includes('["city","City job"]') && homeT.includes('api("recruit_check",{id:p.id})') && homeT.includes('"Active "+p.active+"/"+RC.act_of+" days"') && homeT.includes('row("Company history",[["Trains received"') && homeT.includes(".rck{") && homeT.includes("<th>Average weekly</th>") && homeT.includes('row("Dropping a star"') && homeT.includes('grp("Hidden",seg("hidden"') && homeT.includes('"daily income added up, "+span+sameD'), "page: City job filter, Check now, Active N/14 days");

// 7b. FactionRecruits (Dec 28 2026): the faction Hub's read-only link to the saved player list (service binding)
{
  const fr = new workerMod.FactionRecruits(ctx, env);
  const day = (await env.DB.prepare("SELECT v FROM kv WHERE k = 'usnap:day'").first() || {}).v;
  const all = await fr.players({});
  ok(day ? all.day === day && all.pool > 0 && all.total === all.pool && all.rows.length === Math.min(50, all.pool) : all.day === null && all.rows.length === 0,
    "faction link: newest day's players, 50 a page");
  ok(all.rows.every(r => Object.keys(r).join() === "id,name,level,signed_up,faction,donator,company,spouse,active") && "act_of" in all, "faction link: only the list's own columns + active days");
  const nf = await fr.players({noFaction: true, donator: true, levelMin: 1, levelMax: 100});
  ok(nf.rows.every(r => !Number(r.faction) && Number(r.donator)), "faction link: no faction + donator filters");
  if (all.rows.length) {
    const sk = await fr.players({skip: [all.rows[0].id]});
    ok(sk.total === all.total - 1 && !sk.rows.some(r => r.id === all.rows[0].id), "faction link: don't-contact ids left out");
  }
}

// 8. misc
const g = await worker.fetch(new Request("https://hub.test/ping"), env, ctx);
ok(g.status === 200 && (await g.text()).includes("running"), "GET /");
const sp = await worker.fetch(new Request("https://hub.test/signin"), env, ctx); const spt = await sp.text();
ok(sp.status === 200 && spt.includes('fetch("/login"') && spt.includes("Key storage") && !spt.includes("${"), "sign-in page served");
ok((await worker.fetch(new Request("https://hub.test/api", {method: "OPTIONS"}), env, ctx)).status === 204, "CORS preflight");
ok((await worker.fetch(new Request("https://hub.test/login", {method: "POST", body: "{}"}), {DB: env.DB}, ctx)).status === 503, "no secret = not set up");

console.log(`${n - bad}/${n} checks passed`);
if (bad) process.exit(1);
