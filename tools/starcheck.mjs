// Star re-rank check (Dec 25 2026) - user: '"Sunday Rerank" should be an estimated star level based on your potential
// weekly income. Brainstorm how this could be achieved relatively accurately.' Tests how Torn's Sunday star changes
// relate to weekly income, from the Hub's midnight snapshots (field_day): the Saturday rating (before) vs the Sunday
// rating (after) and the Sunday weekly income. PUBLIC REPOSITORY: prints aggregate counts/percentiles only.
import { execFileSync } from "node:child_process";
const q = sql => JSON.parse(execFileSync("npx", ["wrangler", "d1", "execute", "tcd-hub", "--remote", "-y", "-c", "wrangler.deploy.toml", "--json", "--command", sql],
  {encoding: "utf8", maxBuffer: 512 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"]}))[0].results || [];
const sundays = q("SELECT DISTINCT day FROM field_day WHERE strftime('%w', day) = '0' ORDER BY day").map(r => r.day);
console.log("STARS Sundays in the snapshots: " + sundays.join(", "));
const add = (k, n) => new Date(Date.parse(k + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const samples = [];   // {sun, type, before, after, p (weekly rank percentile in type, 0 = best), pr (percentile within the same 'before' star)}
for (const sun of sundays) {
  const sat = add(sun, -1);
  const types = q(`SELECT DISTINCT type FROM field_day WHERE day = '${sun}'`).map(r => r.type);
  for (const t of types) {
    const A = new Map(q(`SELECT company_id, rating FROM field_day WHERE day = '${sat}' AND type = ${Number(t)}`).map(r => [r.company_id, r.rating]));
    if (!A.size) continue;
    const B = q(`SELECT company_id, rating, weekly_income w FROM field_day WHERE day = '${sun}' AND type = ${Number(t)}`).filter(r => A.has(r.company_id) && r.w != null);
    B.sort((a, b) => b.w - a.w); const n = B.length;
    B.forEach((r, i) => samples.push({sun, type: t, before: A.get(r.company_id), after: r.rating, w: r.w, p: n > 1 ? i / (n - 1) : 0}));
  }
}
const mv = s => Math.sign(s.after - s.before);
console.log(`STARS samples: ${samples.length} | moves: up ${samples.filter(s => mv(s) > 0).length}, down ${samples.filter(s => mv(s) < 0).length}, same ${samples.filter(s => !mv(s)).length}, 2+ stars ${samples.filter(s => Math.abs(s.after - s.before) > 1).length}`);
// H1: a target star from the company's rank percentile in its type (10 equal bands, top 10% = 10*), move one star toward it
for (const top of [10]) {
  const tgt = p => Math.max(1, Math.min(top, top - Math.floor(p * top)));
  let ok = 0; samples.forEach(s => { const t = tgt(s.p), pred = Math.sign(t - s.before); if (pred === mv(s)) ok++; });
  console.log(`STARS H1 equal percentile bands (move toward the band): ${ok} of ${samples.length} moves right (${(ok / samples.length * 100).toFixed(1)}%)`);
}
// H1b: the company's star = its percentile band directly (no one-step limit)
{ const tgt = p => Math.max(1, 10 - Math.floor(p * 10)); let ok = 0; samples.forEach(s => { if (tgt(s.p) === s.after) ok++; });
  console.log(`STARS H1b star = percentile band: ${ok} of ${samples.length} exact (${(ok / samples.length * 100).toFixed(1)}%)`); }
// H2: per 'before' star, the percentile (in the type) that separates up / stay / down - fitted on all Sundays pooled
for (let r = 0; r <= 10; r++) {
  const S = samples.filter(s => s.before === r); if (S.length < 20) continue;
  const up = S.filter(s => mv(s) > 0), dn = S.filter(s => mv(s) < 0), st = S.filter(s => !mv(s));
  const pct = (a, f) => a.length ? (f(...a.map(s => s.p)) * 100).toFixed(1) : "—";
  // best single cut for "up": up if p <= c
  let bestU = {acc: 0, c: 0}, bestD = {acc: 0, c: 1};
  const cuts = [...new Set(S.map(s => s.p))].sort((a, b) => a - b);
  for (const c of cuts) { const a = S.filter(s => (s.p <= c) === (mv(s) > 0)).length / S.length; if (a > bestU.acc) bestU = {acc: a, c};
                          const d = S.filter(s => (s.p >= c) === (mv(s) < 0)).length / S.length; if (d > bestD.acc) bestD = {acc: d, c}; }
  const both = S.filter(s => { const pr = s.p <= bestU.c ? 1 : s.p >= bestD.c ? -1 : 0; return pr === mv(s); }).length;
  console.log(`STARS ${r}★ before: n ${S.length} (up ${up.length}, same ${st.length}, down ${dn.length}) | percentile in type: up ${pct(up, Math.min)}–${pct(up, Math.max)}%, same ${pct(st, Math.min)}–${pct(st, Math.max)}%, down ${pct(dn, Math.min)}–${pct(dn, Math.max)}% | best cuts: up if top ${(bestU.c * 100).toFixed(1)}%, down if below ${(bestD.c * 100).toFixed(1)}% -> ${(both / S.length * 100).toFixed(1)}% right`);
}
// H2 tested out of sample: cuts fitted on one Sunday, tested on the other (where both exist)
if (sundays.length >= 2) {
  const fit = S => { const out = {}; for (let r = 0; r <= 10; r++) { const R = S.filter(s => s.before === r); if (R.length < 10) continue;
      const cuts = [...new Set(R.map(s => s.p))].sort((a, b) => a - b); let bu = {a: -1}, bd = {a: -1};
      for (const c of cuts) { const a = R.filter(s => (s.p <= c) === (mv(s) > 0)).length; if (a > bu.a) bu = {a, c}; const d = R.filter(s => (s.p >= c) === (mv(s) < 0)).length; if (d > bd.a) bd = {a, c}; }
      out[r] = {u: bu.c, d: bd.c}; } return out; };
  for (const [trainD, testD] of [[sundays[sundays.length - 2], sundays[sundays.length - 1]], [sundays[sundays.length - 1], sundays[sundays.length - 2]]]) {
    const C = fit(samples.filter(s => s.sun === trainD)), T = samples.filter(s => s.sun === testD && C[s.before]);
    const ok = T.filter(s => { const c = C[s.before], pr = s.p <= c.u ? 1 : s.p >= c.d ? -1 : 0; return pr === mv(s); }).length;
    const okStar = T.filter(s => { const c = C[s.before], pr = s.p <= c.u ? 1 : s.p >= c.d ? -1 : 0; return s.before + pr === s.after; }).length;
    console.log(`STARS H2 out of sample: cuts from ${trainD}, tested on ${testD}: ${ok} of ${T.length} moves right (${(ok / T.length * 100).toFixed(1)}%), star exactly right ${(okStar / T.length * 100).toFixed(1)}%`);
  }
}
// H3: does a move depend on the same-star peers? percentile within the 'before' star group
{ const byG = new Map(); samples.forEach(s => { const k = s.sun + ":" + s.type + ":" + s.before; if (!byG.has(k)) byG.set(k, []); byG.get(k).push(s); });
  byG.forEach(G => { G.sort((a, b) => b.w - a.w); G.forEach((s, i) => { s.pg = G.length > 1 ? i / (G.length - 1) : 0; }); });
  const S = samples.filter(s => s.pg != null), up = S.filter(s => mv(s) > 0), dn = S.filter(s => mv(s) < 0);
  const avg = a => a.length ? (a.reduce((t, s) => t + s.pg, 0) / a.length * 100).toFixed(1) : "—";
  console.log(`STARS H3 position within the same-star group (0% = best): up-movers average ${avg(up)}%, down-movers ${avg(dn)}%, stayers ${avg(S.filter(s => !mv(s)))}%`); }
// baseline: predict "no change"
console.log(`STARS baseline "no change": ${(samples.filter(s => !mv(s)).length / samples.length * 100).toFixed(1)}% right`);
