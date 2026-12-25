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
// H3b (Dec 25 2026, after the first run): is a move decided by rank WITHIN the same-star group of the type? For each
// group: if k companies moved up, were they exactly its top k by weekly income? (purity = share of up-movers inside
// the top k; same for down-movers and the bottom k). Also the share of each group that moved, per star.
{ const byG = new Map(); samples.forEach(s => { const k = s.sun + ":" + s.type + ":" + s.before; if (!byG.has(k)) byG.set(k, []); byG.get(k).push(s); });
  const per = {}; let upIn = 0, upAll = 0, dnIn = 0, dnAll = 0;
  byG.forEach(G => { G.sort((a, b) => b.w - a.w); const n = G.length, ku = G.filter(s => mv(s) > 0).length, kd = G.filter(s => mv(s) < 0).length;
    G.forEach((s, i) => { if (mv(s) > 0) { upAll++; if (i < ku) upIn++; } if (mv(s) < 0) { dnAll++; if (i >= n - kd) dnIn++; } });
    const P = per[G[0].before] || (per[G[0].before] = {n: 0, up: 0, dn: 0, groups: 0}); P.n += n; P.up += ku; P.dn += kd; P.groups++; });
  console.log(`STARS H3b rank inside the same-star group: up-movers inside its top-k ${upIn} of ${upAll} (${(upIn / upAll * 100).toFixed(1)}%), down-movers inside its bottom-k ${dnIn} of ${dnAll} (${(dnIn / dnAll * 100).toFixed(1)}%)`);
  Object.keys(per).sort((a, b) => a - b).forEach(r => { const P = per[r]; console.log(`STARS H3b ${r}★ groups ${P.groups}: ${P.n} companies, up ${(P.up / P.n * 100).toFixed(1)}%, down ${(P.dn / P.n * 100).toFixed(1)}%`); });
  // a simple rule from it: top U% of each same-star group up, bottom D% down (U/D per star, fitted on one Sunday, tested on another)
  const rule = (G, U, D) => { G.sort((a, b) => b.w - a.w); const n = G.length; return G.map((s, i) => ({s, pr: i < Math.round(n * U) ? 1 : i >= n - Math.round(n * D) ? -1 : 0})); };
  for (const [trainD, testD] of [["2026-12-13", "2026-12-20"], ["2026-12-20", "2026-12-13"]]) {
    const UD = {}; Object.keys(per).forEach(r => { let u = 0, d = 0, n = 0; byG.forEach((G, k) => { if (!k.startsWith(trainD) || String(G[0].before) !== r) return; n += G.length; u += G.filter(s => mv(s) > 0).length; d += G.filter(s => mv(s) < 0).length; }); UD[r] = n ? {U: u / n, D: d / n} : null; });
    let ok = 0, tot = 0, okMov = 0, mvTot = 0;
    byG.forEach((G, k) => { if (!k.startsWith(testD)) return; const ud = UD[G[0].before]; if (!ud) return; rule(G, ud.U, ud.D).forEach(({s, pr}) => { tot++; if (pr === mv(s)) ok++; if (mv(s)) { mvTot++; if (pr === mv(s)) okMov++; } }); });
    console.log(`STARS H3b rule (top U% up / bottom D% down per star, from ${trainD}) on ${testD}: ${ok} of ${tot} right (${(ok / tot * 100).toFixed(1)}%), of the real moves ${okMov} of ${mvTot} caught (${mvTot ? (okMov / mvTot * 100).toFixed(1) : "—"}%)`);
  }
  // excluding 0-star (mostly inactive) companies
  const S1 = samples.filter(s => s.before > 0); console.log(`STARS without 0★: ${S1.length} companies, baseline "no change" ${(S1.filter(s => !mv(s)).length / S1.length * 100).toFixed(1)}%`);
}
// H4 (Dec 25 2026): does moving UP need a weekly income that would hold the next star? For each group (type, star r)
// the "hold line" of star r+1 = the weekly income of the lowest company there that did NOT drop. Test: up-movers vs
// stayers against that line, and the share of each group that moved up / down.
{ const G = new Map(); samples.forEach(s => { const k = s.sun + ":" + s.type + ":" + s.before; if (!G.has(k)) G.set(k, []); G.get(k).push(s); });
  const hold = k => { const g = G.get(k); if (!g) return null; const keep = g.filter(s => mv(s) >= 0).map(s => s.w); return keep.length ? Math.min(...keep) : null; };
  let up_above = 0, up_below = 0, st_above = 0, st_below = 0, noLine = 0;
  G.forEach((g, k) => { const [sun, type, r] = k.split(":"); const line = hold(sun + ":" + type + ":" + (Number(r) + 1));
    g.forEach(s => { if (mv(s) < 0) return; if (line == null) { noLine++; return; } const above = s.w >= line;
      if (mv(s) > 0) above ? up_above++ : up_below++; else above ? st_above++ : st_below++; }); });
  console.log(`STARS H4 vs the next star's hold line: up-movers above it ${up_above}, below it ${up_below} | stayers above it ${st_above}, below it ${st_below} | no line (top star / empty) ${noLine}`);
  // H4b: the same against the next star's MEDIAN weekly
  let a = 0, b = 0, c = 0, d = 0;
  G.forEach((g, k) => { const [sun, type, r] = k.split(":"); const n = G.get(sun + ":" + type + ":" + (Number(r) + 1)); if (!n) return; const ws = n.map(s => s.w).sort((x, y) => x - y), med = ws[Math.floor(ws.length / 2)];
    g.forEach(s => { if (mv(s) < 0) return; const above = s.w >= med; if (mv(s) > 0) above ? a++ : b++; else above ? c++ : d++; }); });
  console.log(`STARS H4b vs the next star's median: up-movers above ${a}, below ${b} | stayers above ${c}, below ${d}`);
  // the bottom-k rule for DOWN, as a cut: the down share per star is the same on both Sundays?
  ["2026-12-13", "2026-12-20"].forEach(sun => { const row = []; for (let r = 1; r <= 10; r++) { let n = 0, dn = 0, up = 0; G.forEach((g, k) => { if (!k.startsWith(sun + ":") || !k.endsWith(":" + r)) return; n += g.length; dn += g.filter(s => mv(s) < 0).length; up += g.filter(s => mv(s) > 0).length; }); if (n) row.push(r + "★ ↓" + (dn / n * 100).toFixed(0) + "% ↑" + (up / n * 100).toFixed(0) + "%"); }
    console.log(`STARS shares on ${sun}: ${row.join(" | ")}`); });
}
// baseline: predict "no change"
console.log(`STARS baseline "no change": ${(samples.filter(s => !mv(s)).length / samples.length * 100).toFixed(1)}% right`);
