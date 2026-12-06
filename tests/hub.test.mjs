// Offline test of the Hub: the real worker.js against an in-memory SQLite database standing in for D1 and a
// fake Torn. Run: node --experimental-sqlite tests/hub.test.mjs   (no network, no Cloudflare)
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
const here = path.dirname(fileURLToPath(import.meta.url));
const worker = (await import(path.join(here, "../hub/worker.js"))).default;

// ---- D1 stand-in ----
function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(path.join(here, "../hub/schema.sql"), "utf8"));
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
};
let dead = new Set(), calls = [], fieldSize = 230, failSearchOnce = false;
globalThis.fetch = async url => {
  const u = new URL(url); const key = u.searchParams.get("key"); const who = KEYS[key];
  calls.push(u.pathname + "?" + (u.searchParams.get("selections") || u.searchParams.get("offset") || ""));
  if (u.searchParams.get("comment") !== "TornCompanyDirector") throw new Error("missing comment on " + u.pathname);
  const J = o => new Response(JSON.stringify(o));
  if (!who || dead.has(key)) return J({error: {code: 2, error: "Incorrect key"}});
  if (u.pathname === "/user/") return J({player_id: who.pid, name: who.name, job: who.job});
  if (u.pathname === "/key/") return J({access_level: who.level});
  if (u.pathname === "/company/") {
    if (who.job.job !== "Director") return J({error: {code: 7, error: "Incorrect ID-entity relation"}});
    return J({company: {ID: who.job.company_id, name: who.job.company_name, company_type: 37, rating: 7, weekly_income: 512000000, daily_income: 78300000,
      weekly_customers: 480, daily_customers: 73, employees_hired: 6}, company_detailed: {company_funds: 1}, company_employees: {101: {name: "Harlan"}}, company_stock: {}});
  }
  if (u.pathname === "/v2/company/search") {
    if (failSearchOnce) { failSearchOnce = false; return J({error: {code: 5, error: "Too many requests"}}); }
    const off = Number(u.searchParams.get("offset")), lim = Number(u.searchParams.get("limit"));
    const out = [];
    for (let i = off; i < Math.min(off + lim, fieldSize); i++) out.push({id: 1000 + i, name: "Co " + i, rating: 10 - Math.floor(i / 25),
      income: {weekly: 900000000 - i * 3000000, daily: 100000000}, customers: {weekly: 500, daily: 70}, employees: {hired: 8, capacity: 8}});
    return J({search: out});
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
ok(q("SELECT companies, complete FROM field_run")[0].companies === 230, "sign-in collects the field (3 pages, 230 companies)");
ok(q("SELECT COUNT(*) c FROM field_day")[0].c === 230, "field rows written");

// 2. sessions
ok((await post("/api", {s: "tcd1.974757.9999999999999.forged", op: "me"})).status === 401, "forged session refused");
ok((await post("/api", {s: a.session.replace("974757", "222"), op: "me"})).status === 401, "session for another player refused");
const me = await post("/api", {s: a.session, op: "me"});
ok(me.ok && me.me.id === 974757 && me.today_captured, "me");

// 3. the timed run does nothing twice
calls = []; await worker.scheduled({}, env, ctx); await settle();
ok(calls.length === 0, "timed run makes no Torn call when the day is complete (made " + calls.length + ")");
ok(q("SELECT ok FROM run_log WHERE kind='daily'").length === 1, "run logged");

// 4. a second company, an employee and a jobless player
const b = await post("/login", {key: "BBBBBBBBBBBBBBBB"}); await settle();
const c = await post("/login", {key: "CCCCCCCCCCCCCCCC"}); await settle();
const d = await post("/login", {key: "DDDDDDDDDDDDDDDD"}); await settle();
ok(q("SELECT COUNT(*) c FROM company_day")[0].c === 2, "second director's company collected");
ok(c.ok && !c.me.director && c.me.company.id === 105904, "employee signs in, not a director");
ok(d.ok && d.me.company === null, "jobless player signs in with no company");
// privacy: each director sees only their own company; the employee sees their company's
const ha = await post("/api", {s: a.session, op: "history"}), hb = await post("/api", {s: b.session, op: "history"}), hd = await post("/api", {s: d.session, op: "history"});
ok(ha.company === 105904 && hb.company === 700 && ha.days.length === 1 && hd.days.length === 0, "history is per company");
const day = await post("/api", {s: b.session, op: "day"});
ok(day.ok && day.data.company.ID === 700, "day returns the caller's own company only");
const fld = await post("/api", {s: c.session, op: "field"});
ok(fld.ok && fld.companies.length === 230 && fld.companies[0].weekly_income >= fld.companies[1].weekly_income, "field shared with same-type players, sorted");
ok((await post("/api", {s: d.session, op: "field"})).status === 404, "no field for a player without a company");

// 5. stars
const st = await post("/api", {s: a.session, op: "stars"});
ok(st.ok && st.latest && st.latest.ratings.length >= 2 && st.latest.ratings[0].rating === 10 && st.latest.ratings[0].low <= st.latest.ratings[0].high, "stars: per-rating low/high for the latest day");

// 6. next day: a dead key is retired, the other director is still collected, the field survives a 429
const realNow = Date.now; Date.now = () => realNow() + 86400000;
dead.add("AAAAAAAAAAAAAAAA"); failSearchOnce = true; calls = [];
await worker.scheduled({}, env, ctx); await settle();
ok(q("SELECT key_state FROM users WHERE pid = 974757")[0].key_state === "bad", "refused key marked bad");
ok(q("SELECT COUNT(*) c FROM company_day WHERE company_id = 700")[0].c === 2, "other company still collected next day");
ok(q("SELECT COUNT(*) c FROM field_run WHERE complete = 1")[0].c === 1, "field not marked complete after a 429");
await worker.scheduled({}, env, ctx); await settle();
ok(q("SELECT COUNT(*) c FROM field_run WHERE complete = 1")[0].c === 2, "retry run completes the field");
const me2 = await post("/api", {s: a.session, op: "me"});
ok(me2.me.key.state === "bad", "player is told their key stopped working");
ok((await post("/api", {s: a.session, op: "pull"})).status === 409, "pull refused with a bad key");

// 7. pull limit + forget
const p1 = await post("/api", {s: b.session, op: "pull"}), p2 = await post("/api", {s: b.session, op: "pull"});
ok(p1.ok && p1.result.company === "have" && p2.status === 429, "pull: nothing to do, then rate limited");
// 7b. account: data summary, per-day delete, delete all, logout keeps days, logout_delete wipes; cookie flow
const dsum = await post("/api", {s: b.session, op: "data"});
ok(dsum.ok && dsum.days.length === 2 && dsum.bytes > 0 && dsum.field.days === 2 && dsum.field.companies === 230, "data: stored days + shared field summary");
ok((await post("/api", {s: c.session, op: "delete_data"})).status === 403, "an employee cannot delete the company's days");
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
await worker.scheduled({}, env, ctx); await settle();
ok(q("SELECT COUNT(*) c FROM company_day WHERE company_id = 700")[0].c === before, "logged-out company is not collected (collection stopped)");
// sign in again: days are still there; then log out and delete
const b2 = await post("/login", {key: "BBBBBBBBBBBBBBBB"}); await settle();
ok((await post("/api", {s: b2.session, op: "data"})).days.length >= 2, "signing in again finds the kept days and resumes collection");
await post("/api", {s: b2.session, op: "logout_delete", confirm: "DELETE"});
ok(q("SELECT key_sealed, key_state FROM users WHERE pid = 222")[0].key_sealed === null && q("SELECT COUNT(*) c FROM company_day WHERE company_id = 700")[0].c === 0, "logout_delete removes the key and the company's days");
ok(q("SELECT COUNT(*) c FROM field_day")[0].c > 0, "the shared field is not deleted");
Date.now = realNow;

// 8. misc
const g = await worker.fetch(new Request("https://hub.test/ping"), env, ctx);
ok(g.status === 200 && (await g.text()).includes("running"), "GET /");
const sp = await worker.fetch(new Request("https://hub.test/signin"), env, ctx); const spt = await sp.text();
ok(sp.status === 200 && spt.includes('fetch("/login"') && spt.includes("Key storage") && !spt.includes("${"), "sign-in page served");
ok((await worker.fetch(new Request("https://hub.test/api", {method: "OPTIONS"}), env, ctx)).status === 204, "CORS preflight");
ok((await worker.fetch(new Request("https://hub.test/login", {method: "POST", body: "{}"}), {DB: env.DB}, ctx)).status === 503, "no secret = not set up");

console.log(`${n - bad}/${n} checks passed`);
if (bad) process.exit(1);
