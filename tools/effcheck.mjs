// Work-stat efficiency check (Dec 22 2026) - user: "Yes run the check on all previously recorded records, even from the
// old prior private security firm records if they still exist". Compares the formula versions below against Torn's own
// working-stats score (effectiveness.working_stats) for every employee in every stored record of the user's companies:
// the 18:05 daily record and the latest staff update of that day. PUBLIC REPOSITORY: prints COUNTS ONLY - no names,
// ids, stats, wages or company figures.
//   cur  : what the script/Hub use now - per stat FLOOR(MIN(45,45*s/r) + MAX(0,5*log2(s/r))), no multiplier
//   user : the user's finding - FLOOR(main P + main S) + FLOOR(bonus P) + FLOOR(bonus S), stats x1.2 (BUS2110)
//   others: the same two roundings with x1, x1.2, x1.225 to tell rounding and multiplier apart
import { execFileSync } from "node:child_process";
const PID = Number(process.env.PID || 974757);
const q = sql => { const out = execFileSync("npx", ["wrangler", "d1", "execute", "tcd-hub", "--remote", "-y", "-c", "wrangler.deploy.toml", "--json", "--command", sql], {encoding: "utf8", maxBuffer: 512 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"]});
  return JSON.parse(out)[0].results || []; };
// position requirements per company type: Torn's company list (cached on the Hub), then the user's own synced overrides
const ref = JSON.parse((q("SELECT v FROM kv WHERE k = 'ref:all'")[0] || {}).v || "{}");
const types = Array.isArray(ref.companies) ? ref.companies : Object.values(ref.companies || {});
const g = (o, ks) => { for (const k of ks) if (o && o[k] != null && !isNaN(Number(o[k]))) return Number(o[k]); return 0; };
const reqOf = p => { const ws = p.working_stats || {}, r = ws.required || p.required || p.requirement || p.requirements || p.stats || {};
  return {man: g(r, ["manual_labor", "man", "manual"]), int: g(r, ["intelligence", "int"]), end: g(r, ["endurance", "end"])}; };
const POS = new Map(); types.forEach(t => { const m = new Map(); (Array.isArray(t.positions) ? t.positions : Object.values(t.positions || {})).forEach(p => { if (p && p.name) m.set(String(p.name).toLowerCase(), reqOf(p)); }); POS.set(Number(t.id), m); });
let overrides = {}; try { const s = q("SELECT data FROM user_settings WHERE pid = " + PID)[0]; const d = s ? JSON.parse(s.data) : {}; overrides = (d && d.positions) || {}; } catch (e) { overrides = {}; }
const ovr = new Map(Object.entries(overrides).map(([k, v]) => [k.toLowerCase(), {man: Number(v.man) || 0, int: Number(v.int) || 0, end: Number(v.end) || 0}]));
// the formulas
const L2 = x => Math.log(x) / Math.log(2);
const parts = (s, r, m) => { if (!r || r <= 0 || !s || s <= 0) return [0, 0]; const x = m * s / r; return [Math.min(45, 45 * x), Math.max(0, 5 * L2(x))]; };
const VAR = {
  "cur: x1, per-stat floor (now)":  (P, S, m = 1) => { const a = parts(P.s, P.r, m), b = S ? parts(S.s, S.r, m) : [0, 0]; return Math.floor(a[0] + a[1]) + (S ? Math.floor(b[0] + b[1]) : 0); },
  "user: x1.2, mains+each bonus":   (P, S) => { const a = parts(P.s, P.r, 1.2), b = S ? parts(S.s, S.r, 1.2) : [0, 0]; return Math.floor(a[0] + b[0]) + Math.floor(a[1]) + Math.floor(b[1]); },
  "x1, mains+each bonus":           (P, S) => { const a = parts(P.s, P.r, 1), b = S ? parts(S.s, S.r, 1) : [0, 0]; return Math.floor(a[0] + b[0]) + Math.floor(a[1]) + Math.floor(b[1]); },
  "x1.2, per-stat floor":           (P, S) => { const a = parts(P.s, P.r, 1.2), b = S ? parts(S.s, S.r, 1.2) : [0, 0]; return Math.floor(a[0] + a[1]) + (S ? Math.floor(b[0] + b[1]) : 0); },
  "x1.225, mains+each bonus":       (P, S) => { const a = parts(P.s, P.r, 1.225), b = S ? parts(S.s, S.r, 1.225) : [0, 0]; return Math.floor(a[0] + b[0]) + Math.floor(a[1]) + Math.floor(b[1]); },
};
// the user's companies' stored records (collected ones - imports hold the Company Console's shape)
const rows = q(`SELECT company_id, day FROM company_day WHERE (by_pid = ${PID} OR company_id IN (SELECT company_id FROM company_day WHERE by_pid = ${PID})) AND (source IS NULL OR source <> 'import') ORDER BY company_id, day`);
const byType = {}, prevPos = new Map(); let skipped = 0, noReq = 0;
for (const r of rows) {
  const x = q(`SELECT data, staff FROM company_day WHERE company_id = ${Number(r.company_id)} AND day = '${String(r.day).replace(/[^0-9-]/g, "")}'`)[0];
  let d = null, st = null; try { d = JSON.parse(x.data); } catch (e) {} try { st = x.staff ? JSON.parse(x.staff) : null; } catch (e) {}
  if (!d) { skipped++; continue; }
  const type = Number((d.company || {}).company_type) || 0, reqs = POS.get(type) || new Map();
  const T = byType[type] || (byType[type] = {records: 0, days: new Set(), samples: 0, changed: 0, v: {}, diffCur: {}, diffUser: {}, kind: {}, split: {disagree: 0, user: 0, perstat: 0, neither: 0}});
  T.records++; T.days.add(r.day);
  const sets = [["daily", d.company_employees], ["staff", st && st.company_employees]];
  for (const [kind, emps] of sets) {
    if (!emps || typeof emps !== "object") continue;
    for (const [id, e] of Object.entries(emps)) {
      const ws = e && e.effectiveness ? Number(e.effectiveness.working_stats) : NaN; if (!Number.isFinite(ws)) continue;
      const pname = String(e.position || "").toLowerCase(), req = ovr.get(pname) || reqs.get(pname); if (!req) { noReq++; continue; }
      const stat = {man: Number(e.manual_labor) || 0, int: Number(e.intelligence) || 0, end: Number(e.endurance) || 0};
      const list = ["man", "int", "end"].filter(k => req[k] > 0).map(k => ({s: stat[k], r: req[k]})).sort((a, b) => b.r - a.r);
      if (!list.length) { noReq++; continue; }
      const key = r.company_id + ":" + id, changed = kind === "daily" && prevPos.has(key) && prevPos.get(key) !== pname;
      if (kind === "daily") prevPos.set(key, pname);
      if (changed) { T.changed++; continue; }   // role changed since the day before: Torn's score may not have caught up
      T.samples++;
      // per reading kind (the 18:05 daily record vs a later staff update), for the user's formula
      const K = T.kind[kind] || (T.kind[kind] = {n: 0, user: 0, perstat: 0}); K.n++;
      const u = VAR["user: x1.2, mains+each bonus"](list[0], list[1]), ps = VAR["x1.2, per-stat floor"](list[0], list[1]);
      if (u === ws) K.user++; if (ps === ws) K.perstat++;
      // where the two roundings give different answers, which one Torn agrees with
      if (u !== ps) { T.split.disagree++; if (u === ws) T.split.user++; else if (ps === ws) T.split.perstat++; else T.split.neither++; }
      for (const [name, f] of Object.entries(VAR)) { const got = f(list[0], list[1]); T.v[name] = (T.v[name] || 0) + (got === ws ? 1 : 0);
        if (name.startsWith("cur")) { const k = Math.max(-3, Math.min(3, got - ws)); T.diffCur[k] = (T.diffCur[k] || 0) + 1; }
        if (name.startsWith("user")) { const k = Math.max(-3, Math.min(3, got - ws)); T.diffUser[k] = (T.diffUser[k] || 0) + 1; } }
    }
  }
}
console.log("EFFCHECK records read: " + rows.length + (skipped ? " (" + skipped + " unreadable)" : "") + " | samples without a known role requirement: " + noReq + " | own requirement overrides: " + ovr.size);
for (const [type, T] of Object.entries(byType)) {
  const name = (types.find(t => Number(t.id) === Number(type)) || {}).name || "type " + type;
  console.log(`\nEFFCHECK ${name}: ${T.records} records over ${T.days.size} days, ${T.samples} employee readings compared (${T.changed} skipped: role changed since the day before)`);
  for (const [v, n] of Object.entries(T.v)) console.log(`  ${v.padEnd(34)} exact ${String(n).padStart(5)} of ${T.samples}  (${T.samples ? (n / T.samples * 100).toFixed(1) : "0"}%)`);
  const fmt = o => Object.keys(o).map(Number).sort((a, b) => a - b).map(k => (k > 0 ? "+" : "") + k + (Math.abs(k) === 3 ? "+" : "") + ": " + o[k]).join(" | ");
  Object.entries(T.kind).forEach(([k, K]) => console.log(`  ${k === "daily" ? "18:05 daily records" : "later staff updates"}: ${K.n} readings - x1.2 mains+each bonus exact ${K.user}, x1.2 per-stat floor exact ${K.perstat}`));
  console.log(`  where the two roundings disagree (${T.split.disagree} readings): Torn matches mains+each bonus ${T.split.user}, per-stat floor ${T.split.perstat}, neither ${T.split.neither}`);
  console.log("  off by (now):  " + fmt(T.diffCur));
  console.log("  off by (user): " + fmt(T.diffUser));
}
