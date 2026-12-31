// ==UserScript==
// @name         Torn Company Director
// @namespace    TornCompanyDirector
// @version      0.16.3
// @description  Company director's console backed by the Torn Company Director Hub: roster and effectiveness, training planner, advisor, hiring, finance, rankings and stock. Live from Torn when you refresh, with the Hub's daily records and hourly backups behind it. For directors and the players they share their company with (read-only). Desktop + Torn PDA.
// @author       Chris5295 [974757]
// @downloadURL  https://update.greasyfork.org/scripts/609468/Torn%20Company%20Director.user.js
// @updateURL    https://update.greasyfork.org/scripts/609468/Torn%20Company%20Director.meta.js
// @match        https://www.torn.com/*
// @match        https://torn.com/*
// @connect      tcd-hub.heartbreakers.workers.dev
// @connect      api.torn.com
// @connect      firebaseio.com
// @connect      update.greasyfork.org
// @connect      greasyfork.org
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_xmlhttpRequest
// @run-at       document-idle
// @noframes
// ==/UserScript==

/*
 * Torn Company Director (v0.1.0, Dec 6 2026) - the Hub-backed rebuild of Torn Company Console.
 *
 * WHY (user, Dec 6 2026): "I want to move this script to a HUB-Like environment for easier, more consistent tracking
 * of data. This data should be tracked regardless if the script opens that day or not ... Eventually, this new script
 * will take the place of the Company Console, but for now I want to leave the old script in-tact."
 *
 * Built by forking Torn Company Console v1.90.0 (every tab, its UI overhaul and comments kept) and swapping the data
 * layer. Everything below that says "Console" in a comment describes behaviour inherited from it.
 *
 * DATA: the Hub (https://tcd-hub.heartbreakers.workers.dev, repo S1SEVEN17/TornCompanyDirector) + Torn on refresh.
 *   - Up to 0.12: "Show only the HUB snapshots." (Dec 6 2026) - the script never called api.torn.com.
 *   - 0.13.0 (Dec 25 2026): user, "I want to HUB to serve as a regularly updated backup, while the script provides
 *     real-time updates when refreshed." + answer 1 "A": the director's own script reads Torn itself on refresh (ONE
 *     call, the whole company) and sends the reading to the Hub (op push), which keeps it as the live reading or, when
 *     today's report is processed and not stored yet, as the day's record. The key: Torn PDA's own key on PDA; on a
 *     desktop the key typed at sign-in is kept on THIS device only (GM storage 'tornKey'), never sent anywhere but
 *     api.torn.com and the Hub's sign-in. See LIVE REFRESH. Shared viewers keep reading the Hub only.
 *   - Things the Console read live are now read BY THE HUB with the stored key, cached and rate-limited there:
 *     position requirements (torn/companies, weekly), rival rosters for the Roster benchmark (daily), Hiring player
 *     checks (10 players per request, one request per 10 s), the company field for rankings (daily, 19:00 TCT).
 *   - "A 'Refresh HUB' button could be provided to refresh the hub data manually, but this needs a cooldown to
 *     prevent users spamming cached API requests." -> Refresh Hub, 2-minute cooldown ("2 minutes is fine").
 *   - "Update HUB" (was "Pull Data") asks the Hub to read Torn now (the Hub allows it once a minute since Dec 19 2026;
 *     it was once per 10 minutes - 0.11.1 only changes this wording, the limit itself is the Hub's).
 *   - 0.12.0 (Dec 22 2026): the work-stat equation counts the director's HR Management (BUS2110) 20% bonus once the
 *     Hub has verified it from Torn (ws_bonus in op latest), and it is the backbone for every position decision -
 *     roster, Suggested roster, best position, training, advisor and hiring scores. "Below requirements" checks still
 *     use Torn's base requirements and the reported stats (user: "not the boosted amount") - see belowReq.
 *     The Hub's daily efficiency check runs in the background only (no panel - user, Dec 22 2026: "I dont want the
 *     efficiency check panel, just run an occasional check and determine if the equation remains true").
 *     See effPerStat.
 *   - 0.16.3 (Dec 31 2026): TRAINS TO THE BOOSTED CAP - trains remaining (Training "Meets requirements", Advisor, tab
 *     summaries) count to the point where stat x 1.2 (HR Management bonus, when verified) reaches the requirement,
 *     as TornW3B does. "Below requirements" still uses the base requirement and the reported stat.
 *   - 0.16.2 (Dec 29 2026): HISTORY FROM THE HUB ONLY - History is never saved on the device; each page reads the
 *     Hub's days when a tab needs them. Copies saved by earlier versions are deleted (frees space, mostly on Torn PDA).
 *     The "Don't save History on this device" setting is gone (always on).
 *   - 0.16.1 (Dec 29 2026): FIX - buttons that save a choice (Suggested roster slots / priority / Match current /
 *     Reset, Finance Daily / Weekly / All time, ...) did nothing when the device's storage was full: every save is now
 *     also kept for the page, so they always work; a save that can't be stored is logged in Settings > Debug.
 *   - 0.16.0 (Dec 28 2026): NEW HIRE ESTIMATES - an employee Torn hasn't reported yet (effectiveness 0, no breakdown)
 *     shows an estimate until the next update: working stats from the equation + settled-in + your education + the
 *     estimated management bonus (merits / addiction unknown). Current roster: "~58" with New · est.; Suggested roster
 *     and Best manager use it too (est. tag, ~ totals that say they include estimates). The Hub records each estimate
 *     next to Torn's first real numbers.
 *   - 0.15.0 (Dec 26 2026): MANAGEMENT ESTIMATE - the manager's bonus is worked out (rule fitted on FAFO's stored days,
 *     121 of 123 exact) and counted wherever roles change: Suggested roster tries each employee as the manager and
 *     shows a Mgmt column + "Management bonus now -> after" line; new Roster view "Best manager" (each employee as the
 *     manager, the points they'd add, company total, Estimate check against Torn); better-role suggestions and
 *     Hiring's new "Day one" column include it. The manager role comes from Torn's position abilities (requirements
 *     reload once to pick them up). Role priority now protects higher roles: no seat in a role above the lowest-priority
 *     one ends up weaker than today (total effectiveness); only the lowest role gives ground. Planning options in
 *     Suggested roster and Best manager: "Ignore addiction & inactivity" and "Full settled-in" (both on by default).
 *     Training lists the most important roles first (role priority order).
 *   - 0.14.0 (Dec 25 2026): SIMPLER TABS - one larger UI update the user asked for tab by tab ("I want to make a lot of UI
 *     changes and push as one larger update."). Advisor: layout A (summary line, three tiles, Needs attention without the
 *     "better as" tags, This week as two bars, Sunday re-rank in two lines; Role moves removed). Roster: Current = one
 *     sortable spreadsheet grid with Mgmt always shown; Suggested = Total effectiveness / Role priority toggle, role-slot
 *     cards with - / + applied straight away and "typical" counts, Use typical, tap an employee to force a role. The
 *     benchmark = the top 10 by weekly income per employee at your star and the next, within 2 staff of your size, read
 *     by the Hub with Refresh rankings and kept 7 days (op bench). Stock: Today (Start + Made - Sold = Remaining, storage
 *     with a days-full upgrade check, inline alerts) and History (Daily / Weekly grid); price testing, production rate,
 *     averages and the chart removed. History renamed Finance: Daily / Weekly / All time with arrows, two-colour
 *     comparisons, the company grid, the stock flow and the staff that day; Trends removed; the old Finance tab and the
 *     Wages tab removed. Training: one grid (+eff per N trains, Train as, Meets requirements, tap for stats). Fix:
 *     position requirements reload after a company type change (they kept the old type's roles).
 *   - 0.13.0 (Dec 25 2026): DATA REWORK - the refresh reads Torn live (one call, the whole company) and sends the
 *     reading to the Hub (LIVE REFRESH); 1-minute refresh; a 5-minute freshness check on page load / panel opening and
 *     5-minute reads from 18:05 TCT until the day's record exists; the live reading (employees, details, applications,
 *     news, stars) shows over the day's record, whose own figures stay the day's. Rankings tab simplified like the
 *     Hub's: Refresh rankings (directors, 2 minutes), everyone by rank # ascending / descending with your company in
 *     the middle, last 7 report days, the Sunday re-rank with the estimated star level, last Sunday's stars.
 *   - 0.7.0 (user, Dec 7 2026): the Hub reads from 18:05 TCT every 5 minutes until Torn has processed the day (by
 *     19:00, else a warning + Update HUB), then employees + trains every 15 minutes until 0 trains. The script asks
 *     the Hub only when a new record is due (hubAskDue) and reads trains / stats from Torn's Employees tab
 *     (readEmployeesPage) so trains show at once.
 *   - Device cache: the last Hub answer is kept so the panel opens instantly; when it is shown because the Hub
 *     couldn't be reached, a bar says so and why ("Inform the user if they are viewing cached data with an alert
 *     and why.").
 *   - Collection warning from the Hub shown as a red bar on every tab.
 *   - Who can sign in: was directors only (Dec 6 2026). Now (0.8.1, user Dec 15 2026): "Non-Directors should be able
 *     to login, but no data should be shown unless its shared with them." Their key is only checked, never stored.
 * Settings tab: Logged in as, Hub collection (+ Update HUB), Import Company Console history, the stored days (per-day
 *   delete), Shared data, and "Data and log out": Download my data, Delete my company's data, Logout - Continue
 *   Collection, Logout - Stop Collection, Logout - Stop Collection & Delete Data.
 * Hiring's scout pool stays on this device (user: "Hiring stays on the device").
 * Settings sync (v0.2.0, opt-in, off by default): position requirements, roster plan and wage rules saved on the Hub
 *   so every signed-in device uses the same ones (user, Dec 7 2026: "Yes, make this an opt-in setting.").
 * Storage keys / CSS classes use the tcd / TCD_ prefix so this script and the Console can run side by side.
 *
 * Training projections use Torn's efficiency formula, summed over primary AND secondary required stats:
 *     eff = floor( min(45,(45/req)*stat) + max(0, 5*log2(stat/req)) )   per required stat
 */

(function () {
    'use strict';

    // ---------------------------------------------------------------------
    // Environment / storage
    // ---------------------------------------------------------------------
    const PDA_KEY_TOKEN = '###PDA-APIKEY###';
    const IS_PDA = (typeof PDA_httpGet === 'function') || (PDA_KEY_TOKEN.indexOf('###') === -1);
    const hasGM = {
        get: typeof GM_getValue === 'function', set: typeof GM_setValue === 'function',
        del: typeof GM_deleteValue === 'function', xhr: typeof GM_xmlhttpRequest === 'function',
    };
    function invalidateModelCache(k) {
    }
    // TCD 0.5.1: every GM value is stored under its own 'tcd.' name.
    // WHY (user, Dec 7 2026, Torn PDA screenshot: "Update available — v1.80.0 (you have v0.5.0)" when Greasy Fork
    // had 0.5.0): Tampermonkey keeps each script's GM values separate, but Torn PDA's GM_getValue / GM_setValue
    // share one store between all the scripts it runs. Up to 0.5.0 this script used the plain names it inherited
    // from Torn Company Console ('updState', 'history', 'settings', 'panelPos', ...), so on PDA it read - and could
    // overwrite - the Console's values (here the Console's cached Greasy Fork version). The 'tcd.' names keep the two
    // apart. Desktop: values saved under the old plain names are this script's own, so they are moved to the new
    // names the first time each is read (gmLegacyMove). PDA: the plain names may belong to the Console, so they
    // are never read or deleted there - PDA starts fresh once (sign in to the Hub again; the records are on the Hub).
    const GMK = k => 'tcd.' + k;
    function gmLegacyMove(k) {
        if (IS_PDA || !hasGM.get) return undefined;
        // The cached Greasy Fork check is not carried over: it is re-checked straight away under the new name.
        if (k === 'updState') { try { if (hasGM.del) GM_deleteValue(k); } catch (e) {} return undefined; }
        try {
            const v = GM_getValue(k, undefined);
            if (v === undefined) return undefined;
            if (hasGM.set) GM_setValue(GMK(k), v);
            if (hasGM.del) GM_deleteValue(k);
            return v;
        } catch (e) { return undefined; }
    }
    // ---------------------------------------------------------------------
    // SHARED COMPANY VIEW (TCD 0.8.0; user, Dec 14 2026: "I want to be able to share my business data with a specific
    // player. ... I want them to be able to see all of the HUB data. Maybe even be able to load the data into the
    // script?" - then: all Hub data, no download option; the director's synced settings are shared; a share lasts
    // until revoked; the viewer's key is only used to verify who they are).
    //   HUB_VIEW = the id of a company another director shared with this player; 0 = the player's own company.
    //   While it is set, every Hub request names that company (the Hub answers read-only, as that company), and that
    //   company's saved copies on this device are kept under their own names ('history@<id>', ...), so the player's
    //   own company and each shared company never mix. Per-device choices (tabs, panel size, the Hiring pool) are not.
    // ---------------------------------------------------------------------
    const VIEW_KEYS = new Set(['cache', 'history', 'hubHistMeta', 'hubLastOk', 'hubLastAsk', 'pageStaff', 'hubMe', 'settings',
        'rosterPlan', 'wageRules', 'hubSyncAt', 'rankings', 'compositions', 'rivals', 'trainCount', 'planPool', 'planPoolDay',
        'planPoolSrc', 'salaryPlan', 'stockAlertSeen']);
    let HUB_VIEW = 0;
    const sk = k => (HUB_VIEW && VIEW_KEYS.has(k)) ? k + '@' + HUB_VIEW : k;
    // 0.16.1 PAGE COPY OF EVERY SAVE (Dec 29 2026). User: "Roster tab buttons on the suggested roster page do not work."
    // and "Finance tab for daily/weekly/all time buttons don't work either." Those buttons save a choice and redraw from
    // the saved value; when the device's storage is full (Torn PDA keeps script values in the page's own storage, which
    // Torn shares) the save fails, so the redraw read the old value and nothing seemed to happen. Every save is now
    // also kept for this page (_memSet, as JSON so later edits to the object don't leak in), and store.get reads that
    // first: buttons always work, and a save that can't be stored is logged once (Settings > Debug) instead of silent.
    const _memSet = Object.create(null);
    let _saveFailLogged = false;
    function storeDelName(n) {   // deletes one stored name exactly as given (no company suffix added)
        delete _memSet[n];        try { if (hasGM.del) { GM_deleteValue(GMK(n)); if (!IS_PDA) GM_deleteValue(n); } } catch (e) {}   // plain name: desktop leftovers only (0.5.1)
        try { localStorage.removeItem('TCD_' + n); } catch (e) {}
    }
    const store = {
        get(k, d) {
            const n = sk(k);   // 0.8.0: a shared company's copy has its own name
            if (_memSet[n] !== undefined) { try { return JSON.parse(_memSet[n]); } catch (e) {} }   // 0.16.1: this page's own save
            try {
                if (hasGM.get) {
                    const v = GM_getValue(GMK(n), undefined); if (v !== undefined) return v;
                    if (n === k) { const old = gmLegacyMove(k); if (old !== undefined) return old; }
                }
            } catch (e) {}
            try { const raw = localStorage.getItem('TCD_' + n); return raw === null ? d : JSON.parse(raw); } catch (e) { return d; }
        },
        set(k, v) {
            const n = sk(k);
            // Write to ONE backing store, not both — dual writes doubled the footprint
            // of large keys like history for no benefit.
            let ok = false;
            try { _memSet[n] = v === undefined ? undefined : JSON.stringify(v); } catch (e) { delete _memSet[n]; }   // 0.16.1
            try { if (hasGM.set) { GM_setValue(GMK(n), v); ok = true; } } catch (e) {}
            if (!ok) {
                try { localStorage.setItem('TCD_' + n, JSON.stringify(v)); ok = true;
                    // 0.16.1: the GM save failed but this one worked - drop the old GM copy so the next page reads this one
                    try { if (hasGM.del) GM_deleteValue(GMK(n)); } catch (e2) {} }
                catch (e) { if (e && /quota/i.test(e.name + e.message)) pruneForQuota(k); }
            }
            if (!ok && !_saveFailLogged) { _saveFailLogged = true; try { setTimeout(() => logErr('save', new Error('This device\'s storage is full - choices work on this page but may not be kept after a reload'), k), 0); } catch (e) {} }
            invalidateModelCache(k);
            return ok;   // TCD 0.5.3: callers that must know (the History copy) check this
        },
        del(k) {
            storeDelName(sk(k));
            invalidateModelCache(k);
        }
    };
    HUB_VIEW = Number(store.get('hubView', 0)) || 0;   // 'hubView' itself is per device, never per company

    // ---------------------------------------------------------------------
    // Error log — swallowed failures are recorded here so they can be surfaced in
    // Settings -> Debug instead of vanishing into a silent catch.
    // ---------------------------------------------------------------------
    const ERR_MAX = 40;
    function logErr(where, err, extra) {
        try {
            const list = store.get('errLog', []) || [];
            list.unshift({
                at: Date.now(),
                where: String(where || 'unknown'),
                msg: String((err && (err.message || err.error)) || err || 'unknown'),
                code: (err && err.apiCode) || null,
                extra: extra ? String(extra).slice(0, 200) : null,
            });
            while (list.length > ERR_MAX) list.pop();
            store.set('errLog', list);
        } catch (e) { /* logging must never throw */ }
    }
    function loadErrs() { return store.get('errLog', []) || []; }

    const REFRESH_MIN_MS = 60 * 1000;
    const DEFAULT_CACHE_MS = 5 * 60 * 1000;
    const STAT_FIELD = { man: 'manual_labor', int: 'intelligence', end: 'endurance' };
    const STAT_LABEL = { man: 'Manual', int: 'Intelligence', end: 'Endurance' };
    // Each director train adds +50 to the position's primary work stat and +25 to
    // its secondary, simultaneously.
    const TRAIN_PRIMARY = 50, TRAIN_SECONDARY = 25;

    // Your role mix, pre-seeded. Requirements auto-fill from the API; edit to override.
    const DEFAULT_POSITIONS = {
        'Security Contractor': { man: 0, int: 0, end: 0 },
        'Team Leader':         { man: 0, int: 0, end: 0 },
        'Reconnaissance':      { man: 0, int: 0, end: 0 },
        'Disposal Engineer':   { man: 0, int: 0, end: 0 },
        'Armorer':             { man: 0, int: 0, end: 0 },
        'Medic':               { man: 0, int: 0, end: 0 },
    };

    const settings = Object.assign({
        historyDays: 120,
        positions: JSON.parse(JSON.stringify(DEFAULT_POSITIONS)),
    }, store.get('settings', {}));
    if (!settings.positions || typeof settings.positions !== 'object') settings.positions = JSON.parse(JSON.stringify(DEFAULT_POSITIONS));
    // Fixed internally — no longer user-adjustable.
    settings.cacheMs = DEFAULT_CACHE_MS;
    // TCD: no API key is kept on this device (the Hub holds it, encrypted). settings.apiKey is never written; an old
    // value would only exist if someone copied Console storage, and it is dropped here.
    delete settings.apiKey;
    function saveSettingsLocalOnly() { store.set('settings', settings); }
    function saveSettings() { store.set('settings', settings); hubSyncSchedule(); }
    // The key Torn PDA injects, offered on the sign-in screen so a PDA user doesn't have to paste one. Used only for
    // the one sign-in request to the Hub; never stored here.
    function pdaKey() { return (IS_PDA && PDA_KEY_TOKEN.indexOf('###') === -1) ? PDA_KEY_TOKEN : ''; }

    // ---------------------------------------------------------------------
    // Update-available nudge (suite standard, first used in Faction Chain Watch 4.10.0).
    //
    // Greasy Fork serves a .meta.js alongside every script: just the ==UserScript==
    // header, a few hundred bytes. We read its @version, compare it with the running
    // version, and show an in-panel bar when GF is ahead. Tampermonkey's own update
    // check is silent and can be days behind, which is why this exists.
    //
    // Throttled hard: once every UPDATE_CHECK_MS, result cached. A failed check is
    // swallowed (logged, never shown) — a dead network must not nag the user.
    // Dismissal is remembered per-version, so the bar returns when GF moves again.
    // ---------------------------------------------------------------------
    const GF_SCRIPT_ID   = '609468';
    const GF_META_URL    = `https://update.greasyfork.org/scripts/${GF_SCRIPT_ID}/Torn%20Company%20Director.meta.js`;
    const GF_INSTALL_URL = `https://update.greasyfork.org/scripts/${GF_SCRIPT_ID}/Torn%20Company%20Director.user.js`;
    const UPDATE_CHECK_MS = 12 * 3600 * 1000;    // at most twice a day
    // Running version: GM_info is authoritative (it reflects what's actually installed);
    // the literal is the fallback for PDA and for grants that don't expose GM_info.
    const SCRIPT_VERSION = (() => {
        try { if (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) return String(GM_info.script.version); } catch (e) {}
        return '0.16.3';
    })();
    // "1.10.0" vs "1.9.2" -> 1 / 0 / -1, compared part by part as numbers so 10 > 9.
    function verCmp(a, b) {
        const x = String(a).split(/[.\-]/), y = String(b).split(/[.\-]/);
        for (let i = 0; i < Math.max(x.length, y.length); i++) {
            const p = parseInt(x[i] || '0', 10) || 0, q = parseInt(y[i] || '0', 10) || 0;
            if (p !== q) return p > q ? 1 : -1;
        }
        return 0;
    }
    // Plain-text fetch. The .meta.js is not JSON, so rawGet (which parses) can't be used.
    function rawText(url) {
        return new Promise((resolve, reject) => {
            if (IS_PDA && typeof PDA_httpGet === 'function') {
                PDA_httpGet(url).then(r => resolve(String(r && r.responseText || ''))).catch(reject);
            } else if (hasGM.xhr) {
                GM_xmlhttpRequest({ method: 'GET', url, timeout: 15000,
                    onload: r => resolve(String(r && r.responseText || '')),
                    onerror: () => reject(new Error('Network error')),
                    ontimeout: () => reject(new Error('Request timed out')) });
            } else {
                fetch(url).then(r => r.text()).then(resolve).catch(reject);
            }
        });
    }
    function updState() { return store.get('updState', { at: 0, latest: '' }); }
    async function checkForUpdate(force) {
        const st = updState();
        if (!force && st.at && (Date.now() - st.at) < UPDATE_CHECK_MS) return st;
        try {
            const txt = await rawText(GF_META_URL + '?t=' + Date.now());   // cache-bust: GF edge-caches the meta
            const m = /^\/\/\s*@version\s+(.+)$/m.exec(txt || '');
            const latest = m ? m[1].trim() : '';
            const next = { at: Date.now(), latest };
            store.set('updState', next);
            if (latest && verCmp(latest, SCRIPT_VERSION) > 0 && panelEl) paintUpdateBar();
            return next;
        } catch (e) {
            // Never surface this: an offline browser or a GF hiccup is not the user's problem.
            // Stamp the attempt anyway so a hard-down GF isn't retried on every page load.
            logErr('updateCheck', e);
            store.set('updState', { at: Date.now(), latest: st.latest || '' });
            return updState();
        }
    }
    // Paints (or clears) the bar between the tab strip and the body.
    function paintUpdateBar() {
        if (!panelEl) return;
        const bar = panelEl.querySelector('#tcd-upd');
        if (!bar) return;
        const st = updState();
        const latest = st.latest || '';
        const behind = latest && verCmp(latest, SCRIPT_VERSION) > 0;
        const dismissed = store.get('updDismissed', '');
        if (!behind || dismissed === latest) { bar.innerHTML = ''; bar.style.display = 'none'; return; }
        bar.style.display = 'flex';
        bar.innerHTML = `<span class="tcd-upd-txt">Update available — v${escapeHTML(latest)} (you have v${escapeHTML(SCRIPT_VERSION)})</span>
            <a class="tcd-upd-go" href="${GF_INSTALL_URL}" target="_blank" rel="noopener">Install</a>
            <span class="tcd-upd-x" title="Hide until the next version">×</span>`;
        const x = bar.querySelector('.tcd-upd-x');
        if (x) x.addEventListener('click', () => { store.set('updDismissed', latest); paintUpdateBar(); });
    }

    // ---------------------------------------------------------------------
    // HUB LAYER (replaces the Console's Torn API layer). Requests go to the Torn Company Director Hub (up to 0.12 the
    // only ones - "Show only the HUB snapshots."; 0.13.0 adds the director's live refresh from Torn, see LIVE REFRESH).
    // The Hub session ('hubSession') is a signed pass with the player id and an expiry - nothing secret.
    // POST only, so Torn PDA's PDA_httpPost works the same as GM_xmlhttpRequest on desktop.
    // ---------------------------------------------------------------------
    const HUB_URL = 'https://tcd-hub.heartbreakers.workers.dev';
    const HUB_TIMEOUT_MS = 20000;
    const HUB_REFRESH_COOLDOWN_MS = 60 * 1000;   // Refresh (was 2 minutes, Dec 6 2026; user, Dec 25 2026: "Yes, update both to 1 minute.")
    // A request that never got an answer. `reason` is what the cached-data bar says.
    function hubNetErr(reason) { const e = new Error(reason); e.hubNet = true; return e; }
    function hubPost(path, bodyObj) {
        const url = HUB_URL + path, body = JSON.stringify(bodyObj || {});
        const parse = (status, text) => {
            let d = null; try { d = JSON.parse(text || 'null'); } catch (e) { d = null; }
            if (!d || typeof d !== 'object') throw hubNetErr(status >= 500 ? 'the Hub had an error (' + status + ')' : 'the Hub sent an unreadable answer');
            d.status = status;
            return d;
        };
        const timer = new Promise((_, rej) => setTimeout(() => rej(hubNetErr('timed out after ' + Math.round(HUB_TIMEOUT_MS / 1000) + ' s')), HUB_TIMEOUT_MS + 500));
        let req;
        if (IS_PDA && typeof PDA_httpPost === 'function') {
            req = PDA_httpPost(url, { 'Content-Type': 'application/json' }, body)
                .then(r => parse(Number(r && r.status) || 200, r && r.responseText), () => { throw hubNetErr('no connection'); });
        } else if (hasGM.xhr) {
            req = new Promise((resolve, reject) => {
                GM_xmlhttpRequest({ method: 'POST', url, data: body, timeout: HUB_TIMEOUT_MS, headers: { 'Content-Type': 'application/json' },
                    onload: r => { try { resolve(parse(r.status, r.responseText)); } catch (e) { reject(e); } },
                    onerror: () => reject(hubNetErr('no connection')),
                    ontimeout: () => reject(hubNetErr('timed out after ' + Math.round(HUB_TIMEOUT_MS / 1000) + ' s')) });
            });
        } else {
            req = fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'application/json' } })
                .then(r => r.text().then(t => parse(r.status, t)), () => { throw hubNetErr('no connection'); });
        }
        return Promise.race([req, timer]);
    }
    function hubSession() { return store.get('hubSession', '') || ''; }
    function hubMe() { return store.get('hubMe', null); }        // last `me` answer: who, company, key state, warning
    // Signed out by the Hub (session expired, logged out elsewhere, key removed, no longer a director): forget the
    // session here so the panel shows the sign-in screen with the Hub's reason.
    function hubDropSession(why) {
        store.del('hubSession');
        state.signinMsg = why || '';
    }
    const HUB_LEAVE_OPS = ['signout', 'logout', 'logout_delete', 'forget'];   // about the player, never a shared company
    async function hubApi(op, extra) {
        const s = hubSession();
        if (!s) throw new Error('NO_SESSION');
        const req = Object.assign({ s, op }, extra || {});
        if (HUB_VIEW && !HUB_LEAVE_OPS.includes(op)) req.company = HUB_VIEW;   // 0.8.0: the shared company being read
        const d = await hubPost('/api', req);
        if (d.signin) { hubDropSession(d.error || 'Sign in again.'); const e = new Error('NO_SESSION'); e.hub = d; throw e; }
        // 0.8.0: the director stopped sharing it - back to the player's own company (or the next shared one)
        if (d.not_shared && HUB_VIEW) { hubViewLost(d.error); const e = new Error('NOT_SHARED'); e.hub = d; throw e; }
        return d;
    }
    // ---------------------------------------------------------------------
    // SHARED COMPANY VIEW (0.8.0) - helpers. A director's own company is HUB_VIEW = 0; a player who is not a
    // director is always on a shared company. Switching keeps every company's saved copy on the device.
    // ---------------------------------------------------------------------
    function hubViewing() { return !!HUB_VIEW; }
    function hubOwnCo() { const me = hubSelf(); return !!(me && me.director && me.company); }   // a director has their own to go back to
    function hubShared() { return store.get('hubShared', []) || []; }        // [{company_id, company_name, owner_name, …}]
    function hubSelf() { const m = store.get('hubSelf', null); if (m) return m; const x = hubMe(); return (x && x.me) || null; }   // who is signed in (the `me` part)
    // The company on screen: {id, name, owner} - the player's own, or the shared one.
    function hubCompany() {
        if (HUB_VIEW) {
            const m = hubMe(), v = m && m.viewing;
            const x = v || hubShared().find(c => Number(c.company_id) === HUB_VIEW) || {};
            return { id: HUB_VIEW, name: x.company_name || 'Company ' + HUB_VIEW, owner: x.owner_name || '', shared: true };
        }
        const me = hubSelf(), c = me && me.company;
        return c ? { id: c.id, name: c.name, owner: me.name, shared: false } : null;
    }
    let _viewGen = 0;   // bumped on every switch, so an answer for the previous company is never saved under the new one
    function hubSetView(cid, quiet) {
        cid = Number(cid) || 0;
        HUB_VIEW = cid; _viewGen++;
        if (cid) {
            store.set('hubView', cid);
            const seen = store.get('viewCos', []) || [];   // every shared company with copies here, for sign-out
            if (!seen.includes(cid)) { seen.push(cid); store.set('viewCos', seen); }
        } else store.del('hubView');
        // this page's copies of the previous company go; the new company's saved copies are read from storage
        const keepMsg = state.signinMsg || '';   // why the Hub signed this device out, if it did
        Object.keys(state).forEach(k => delete state[k]);
        Object.assign(state, { data: null, fetchedAt: 0, day: null, loading: false, error: null, cachedWhy: null, signinMsg: keepMsg });
        _histMem = null; _histSyncErr = ''; _histAutoTried = false; _histMetaMem = null; _histSyncing = null;
        _fieldMem = null; _setData = null; _reqAutoTried = false;
        _stockMem = null; _stockErr = '';   // 0.9.0
        _rrMem = null; _rrErr = '';         // 0.10.0
        _rkMem = null; _rkErr = '';         // 0.11.0
        clearTimeout(_syncTimer);
        Object.keys(settings).forEach(k => delete settings[k]);
        Object.assign(settings, { historyDays: 120, positions: JSON.parse(JSON.stringify(DEFAULT_POSITIONS)) }, store.get('settings', {}));
        if (!settings.positions || typeof settings.positions !== 'object') settings.positions = JSON.parse(JSON.stringify(DEFAULT_POSITIONS));
        settings.cacheMs = DEFAULT_CACHE_MS; delete settings.apiKey;
        if (!quiet) { render(); loadData(true).catch(e => logErr('switch company', e)); }
    }
    // The share was revoked: drop this device's copies of that company and go back to the player's own company.
    // A player who isn't a director goes to the next company shared with them (loadData picks it).
    function hubViewLost(why) {
        const gone = HUB_VIEW;
        VIEW_KEYS.forEach(k => storeDelName(k + '@' + gone));
        store.set('viewCos', (store.get('viewCos', []) || []).filter(c => c !== gone));
        store.set('hubShared', hubShared().filter(c => Number(c.company_id) !== gone));
        hubSetView(0, true);
        state.viewMsg = why || 'That company is no longer shared with you.';
    }
    // SIGN IN: the key goes to the Hub once (POST /login). 0.13.0: a director's DESKTOP also keeps it here for the live
    // refresh (store 'tornKey', see LIVE REFRESH); Torn PDA uses its own key; a viewer's key is never kept. On Torn PDA the key PDA injects can
    // be used. The Hub refuses anyone Torn doesn't list as a company director (user: "Signing in while not a director
    // should just give you an error.").
    async function hubSignIn(key) {
        const d = await hubPost('/login', { key: String(key || '').trim() });
        if (!d.ok) return d;
        store.set('hubSession', d.session);
        store.set('hubSelf', d.me);
        store.set('hubShared', d.shared || []);
        // 0.8.0: a player who isn't a director signs in only to read companies shared with them - the first one opens
        if (!d.me.director && d.shared && d.shared.length) hubSetView(d.shared[0].company_id, true);
        else if (HUB_VIEW) hubSetView(0, true);
        store.set('hubMe', { me: d.me, day: d.day, at: Date.now() });
        state.signinMsg = '';
        // 0.13.0: a director's desktop keeps the key for the live refresh (Torn PDA has its own); viewers' keys aren't kept
        if (d.me && d.me.director && !pdaKey()) store.set('tornKey', String(key || '').trim());
        return d;
    }

    // ---------------------------------------------------------------------
    // LIVE REFRESH (0.13.0, Dec 25 2026). User: "I want to HUB to serve as a regularly updated backup, while the script
    // provides real-time updates when refreshed." Answers: 1 "A" (the script calls Torn itself with the key on this
    // device), 3 a reading after the report becomes the day's record when Torn has processed it (the Hub checks the
    // daily sales report in the news), 4 the Hub keeps the latest reading, 6 the refresh waits 1 minute. Timings (the
    // recommendation the user went with before "Build and deploy"): no polling - on a page load / opening the panel,
    // Torn is read only when the newest reading (Hub or this device) is over 5 minutes old; from 18:05 TCT until the
    // day's record exists, one read every 5 minutes while the panel is open; the refresh button any time (1 minute).
    // ONE Torn call: profile, detailed, employees, stock, applications, news ("Combine all the API calls where
    // possible"). Directors' own company only; a shared viewer's refresh re-reads the Hub.
    // ---------------------------------------------------------------------
    const LIVE_SEL = 'profile,detailed,employees,stock,applications,news';
    const LIVE_STALE_MS = 5 * 60 * 1000;
    const LIVE_WINDOW_STEP = 5 * 60 * 1000;
    function liveKey() { return pdaKey() || (IS_PDA ? '' : String(store.get('tornKey', '') || '')); }
    function liveOwn() { const me = hubSelf(); return !!(hubSession() && me && me.director && me.company && !hubViewing()); }
    function tornJSON(url) {
        return new Promise((resolve, reject) => {
            const done = t => { try { resolve(JSON.parse(t)); } catch (e) { reject(new Error('Torn answered with something unreadable.')); } };
            if (IS_PDA && typeof PDA_httpGet === 'function') {
                PDA_httpGet(url).then(r => done(String(r && r.responseText || ''))).catch(() => reject(new Error('No connection to Torn.')));
            } else if (hasGM.xhr) {
                GM_xmlhttpRequest({ method: 'GET', url, timeout: 20000, onload: r => done(String(r && r.responseText || '')),
                    onerror: () => reject(new Error('No connection to Torn.')), ontimeout: () => reject(new Error('Torn took too long to answer.')) });
            } else {
                fetch(url).then(r => r.text()).then(done).catch(() => reject(new Error('No connection to Torn.')));
            }
        });
    }
    let _liveBusy = null, _liveAutoDone = false;
    function liveRefresh(why) {
        if (!liveOwn()) return Promise.resolve(null);
        if (_liveBusy) return _liveBusy;
        const key = liveKey();
        if (!key) { state.liveMsg = 'NO_KEY'; render(); return Promise.resolve(null); }
        store.set('liveTry', Date.now());
        _liveBusy = (async () => {
            state.loading = true; render();
            try {
                // [Torn API call - TornCompanyDirector] the whole company in one call (then sent to the Hub)
                const d = await tornJSON('https://api.torn.com/company/?selections=' + LIVE_SEL + '&comment=TornCompanyDirector&key=' + encodeURIComponent(key));
                if (d && d.error) { state.liveMsg = 'Torn: ' + apiErrorText(Number(d.error.code), d.error.error); return null; }
                // [Hub API call - TornCompanyDirector] the reading -> the Hub (the day's record, or the live reading)
                const lt = await hubApi('push', { data: d });
                if (!lt.ok) { state.liveMsg = lt.retry_in ? '' : (lt.error || 'The Hub refused the reading.'); return null; }
                applyLatest(lt);
                store.set('liveAt', Date.now()); store.set('hubLastOk', Date.now()); state.liveMsg = ''; state.cachedWhy = null;
                if (lt.result === 'day') hubSyncHistory().then(ch => { if (ch) render(); }).catch(err => logErr('history sync', err));
                return lt;
            } catch (e) {
                if (e.message === 'NO_SESSION') { hubClearLocal(); state.error = 'NO_SESSION'; return null; }
                state.liveMsg = 'Live refresh failed: ' + (e.message || 'unknown error');
                return null;
            } finally { state.loading = false; _liveBusy = null; render(); }
        })();
        return _liveBusy;
    }
    // called on a page load / panel opening (once) and every minute: see the timings above
    function liveTick() {
        if (!liveOwn() || !liveKey() || ui.collapsed || !panelEl || _liveBusy || document.hidden) return;
        const now = Date.now(), lastTry = Number(store.get('liveTry', 0)) || 0;
        const newest = Math.max(state.fetchedAt || 0, state.staffAt || 0, Number(store.get('liveAt', 0)) || 0);
        const rd = tornDayKey(now), start = Date.parse(rd + 'T18:05:00Z');
        if ((!state.day || state.day < rd) && now >= start) { if (now - lastTry >= LIVE_WINDOW_STEP) liveRefresh('window'); return; }
        if (!_liveAutoDone && now - newest > LIVE_STALE_MS && now - lastTry > LIVE_STALE_MS) { _liveAutoDone = true; liveRefresh('auto'); }
    }
    function apiErrorText(code, fallback) {
        const map = { 1:'Key is empty.',2:'Incorrect key.',5:'Too many requests — slow down.',6:'Incorrect ID.',
            7:'Wrong key type for this data.',9:'API temporarily disabled by Torn.',10:'Key owner is in federal jail.',
            13:'Key disabled due to owner inactivity.',16:'Key access level too low — needs company access.',18:'API key paused by owner.' };
        return map[code] || fallback || 'Unknown API error.';
    }

    // ---------------------------------------------------------------------
    // SETTINGS SYNC (opt-in; user, Dec 7 2026: "Yes, make this an opt-in setting." - asked whether the per-device
    // settings should be saved on the Hub so they follow them between PC and PDA).
    //   What syncs: position requirements (settings.positions), the roster plan and the wage rules. NOT synced: the
    //   history cap and other per-device choices, the Hiring scout pool (user: "Hiring stays on the device").
    //   Off by default ('hubSyncOn', per device). Turning it on: if the Hub already holds a copy from another device,
    //   the player chooses which copy to keep. Turning it off removes the Hub's copy.
    //   While on: every save is sent to the Hub 3 s later (one request for a burst of edits); on each Hub refresh,
    //   `me` says when the Hub copy last changed and a newer copy is applied here. Newest copy wins.
    // ---------------------------------------------------------------------
    const SYNC_DELAY_MS = 3000;
    let _syncTimer = null, _syncApplying = false;
    function hubSyncOn() { return !!store.get('hubSyncOn', false); }
    function syncPayload() {
        return { positions: settings.positions, rosterPlan: store.get('rosterPlan', null), wageRules: store.get('wageRules', null) };
    }
    function syncApply(d) {
        if (!d || typeof d !== 'object') return;
        _syncApplying = true;
        try {
            if (d.positions && typeof d.positions === 'object') { settings.positions = d.positions; store.set('settings', settings); }
            if (d.rosterPlan) store.set('rosterPlan', d.rosterPlan); else store.del('rosterPlan');
            if (d.wageRules) store.set('wageRules', d.wageRules); else store.del('wageRules');
        } finally { _syncApplying = false; }
    }
    function hubSyncSchedule() {
        if (_syncApplying || !hubSyncOn() || !hubSession() || HUB_VIEW) return;   // 0.8.0: a shared company's settings are the director's
        clearTimeout(_syncTimer);
        _syncTimer = setTimeout(hubSyncPush, SYNC_DELAY_MS);
    }
    async function hubSyncPush() {
        if (!hubSyncOn() || !hubSession() || HUB_VIEW) return;
        const updated = Date.now();
        try {
            // [Hub API call - TornCompanyDirector]
            const r = await hubApi('settings_put', { data: syncPayload(), updated });
            if (r.ok) store.set('hubSyncAt', r.updated);
            else logErr('settings sync', new Error(r.error || 'save failed'));
        } catch (e) { logErr('settings sync', e); }
    }
    // Called after each `me`: a newer Hub copy (saved by another device) replaces this device's.
    // 0.8.0 (user: "3. Shared."): on a shared company the director's synced settings are always used (read-only).
    async function hubSyncPullIfNewer(me) {
        if (!(hubSyncOn() || HUB_VIEW) || !me || !me.settings_updated) return false;
        if (me.settings_updated <= (Number(store.get('hubSyncAt', 0)) || 0)) return false;
        // [Hub API call - TornCompanyDirector]
        const r = await hubApi('settings_get');
        if (!r.ok || !r.data) return false;
        syncApply(r.data); store.set('hubSyncAt', r.updated);
        return true;
    }
    // The Settings switch.
    async function hubSyncSet(on) {
        if (on) {
            // [Hub API call - TornCompanyDirector]
            const r = await hubApi('settings_get');
            if (!r.ok) throw new Error(r.error || 'The Hub refused the request.');
            store.set('hubSyncOn', true);
            if (r.updated && r.data) {
                const when = new Date(r.updated).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' TCT';
                if (confirm('The Hub already has settings saved from another device (' + when + ').\n\nOK = use the Hub\'s settings on this device.\nCancel = replace them with this device\'s settings.')) {
                    syncApply(r.data); store.set('hubSyncAt', r.updated);
                    return 'Sync on. This device now uses the settings saved on the Hub.';
                }
            }
            await hubSyncPush();
            return 'Sync on. This device\'s settings were saved on the Hub.';
        }
        clearTimeout(_syncTimer);
        // [Hub API call - TornCompanyDirector]
        const r = await hubApi('settings_delete');
        if (!r.ok) throw new Error(r.error || 'The Hub refused the request.');
        store.set('hubSyncOn', false); store.del('hubSyncAt');
        return 'Sync off. The Hub\'s copy was removed; this device keeps its own settings.';
    }

    // Pull per-position Man/Int/End requirements from v2 torn/companies, match the
    // director's company type, and write them into settings.positions (overriding).
    const V2_TTL = 7 * 24 * 3600 * 1000; // reference data — cache a week
    let _reqAutoTried = false;

    function _num(v) { const n = Number(v); return isNaN(n) ? 0 : n; }
    function _extractReq(pos) {
        // v2 shape: pos.working_stats.required.{manual_labor,intelligence,endurance}
        const ws = pos.working_stats || {};
        const req = ws.required || pos.required || pos.requirement || pos.requirements || pos.stats || {};
        const g = (o, ...keys) => { for (const k of keys) if (o && o[k] != null && !isNaN(Number(o[k]))) return Number(o[k]); return 0; };
        let man = g(req, 'manual_labor', 'man', 'manual');
        let int = g(req, 'intelligence', 'int');
        let end = g(req, 'endurance', 'end');
        if (!man && !int && !end) { // flat fallbacks, just in case
            man = g(pos, 'man_required', 'manual_required', 'manual_labor_required');
            int = g(pos, 'int_required', 'intelligence_required');
            end = g(pos, 'end_required', 'endurance_required');
        }
        return { man, int, end };
    }
    function _applyV2Requirements(data, typeId, profile) {
        let list = data && (data.companies || data.company);
        if (!list) return { ok: false, count: 0, msg: 'Unexpected response (no companies field).' };
        if (!Array.isArray(list)) list = Object.keys(list).map(k => Object.assign({ id: isNaN(+k) ? k : +k }, list[k]));

        const nameOf = c => (c.name || c.company_name || '').toLowerCase();
        let co = null;
        if (typeId) co = list.find(c => Number(c.id ?? c.company_type ?? c.ID ?? c.type) === typeId);
        if (!co && profile && profile.name) {
            // profile.name is the company's own name, not its type — only a weak fallback
            co = list.find(c => nameOf(c) && nameOf(c) === String(profile.company_name || '').toLowerCase());
        }
        if (!co) return { ok: false, count: 0, msg: `No company type ${typeId || '?'} in the reference data.` };

        let positions = co.positions || co.position || [];
        if (!Array.isArray(positions)) positions = Object.keys(positions).map(k => Object.assign({ name: k }, positions[k]));
        // 0.14.0: the company type's positions REPLACE what was stored (a company that changed type - e.g. Private
        // Security Firm to Mining Corporation - kept its old roles, so the new ones never loaded and every tab treated
        // the staff as meeting requirements they didn't have)
        const fresh = {};
        let count = 0;
        positions.forEach(p => {
            const name = (p.name || p.title || '').trim();
            if (!name) return;
            const r = _extractReq(p);
            fresh[name] = { man: r.man, int: r.int, end: r.end };
            // 0.15.0 (Dec 26 2026): Torn's special ability per position ("Manager", "Secretary", "Cleaner", "Trainer",
            // "Marketer" or "None"). The position with "Manager" is this company type's manager role (Site Manager,
            // Team Leader, Store Manager...) - the management estimate needs it.
            fresh[name].ability = String(p.ability || p.special_ability || 'None').trim();
            count++;
        });
        if (count) { settings.positions = fresh; settings.positionsType = typeId || null; saveSettings(); }
        return { ok: count > 0, count, company: co.name || co.company_name || ('type ' + typeId) };
    }
    async function pullRequirementsFromTorn(force) {
        if (!state.data || !state.data.profile) { await loadData(false); }
        const profile = state.data && state.data.profile;
        if (!profile) return { ok: false, count: 0, msg: 'Load company data first.' };
        const typeId = Number(profile.company_type || profile.company_type_id || 0);
        let ref = store.get('v2companies', null);
        if (force || !ref || !ref.data || (Date.now() - ref.at) > V2_TTL) {
            // Read through the Hub (it caches torn/companies for a week, for everyone).
            const d = await hubApi('reference', force ? { force: true } : {});
            if (!d.ok) return { ok: false, count: 0, msg: d.error || 'The Hub could not read the requirements.' };
            ref = { at: Date.now(), data: d.data }; store.set('v2companies', ref);
        }
        return _applyV2Requirements(ref.data, typeId, profile);
    }

    // Bumped whenever the payload shape changes, so a cache written by an older
    // build is discarded rather than rendering as an empty console.
    // TCD 0.1.0: schema 3 = a Hub snapshot (payload + the report day it belongs to + when the Hub captured it).
    const CACHE_SCHEMA = 3;
    function usablePayload(p) {
        return !!(p && p.employees && typeof p.employees === 'object'
                  && Object.keys(p.employees).length && p.profile);
    }
    function readCache() {
        const c = store.get('cache', null);
        if (!c || c.v !== CACHE_SCHEMA || !usablePayload(c.payload)) return null;
        return c;
    }
    // 0.12.0: + the HR Management multiplier (ws_bonus) from the Hub
    function writeCache(payload, captured, day, staffAt, wsBonus) { store.set('cache', { v: CACHE_SCHEMA, at: captured, day, payload, staffAt: staffAt || null, wsBonus: wsBonus || null }); }
    // state.fetchedAt = when the HUB captured the snapshot on screen (not when this device asked for it).
    // state.cachedWhy = set when the last Hub request failed and the panel is showing the device's saved copy.
    // state.signinMsg = the Hub's reason when it signed this device out.
    // state.wsBonus (0.12.0) = the Hub's HR Management multiplier for the equation (see effPerStat).
    let state = { data: null, fetchedAt: 0, day: null, loading: false, error: null, cachedWhy: null, signinMsg: '', wsBonus: null };

    // Hub record -> the payload every tab reads. The Hub stores Torn's own v1 answer for
    // company/?selections=profile,detailed,employees,stock plus v2 applications and news; this is the same mapping
    // the Console used for its v1 path, so the tabs read it unchanged.
    function payloadFromHub(raw) {
        if (!raw || typeof raw !== 'object' || raw.console) return null;   // imported days have no roster
        const news = Array.isArray(raw.news_v2) ? raw.news_v2.slice().sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0)) : null;
        return {
            profile: raw.company || null,
            employees: raw.company_employees || (raw.company && raw.company.employees) || {},
            detailed: raw.company_detailed || null,
            stock: raw.company_stock || null,
            applications: Array.isArray(raw.applications_v2) ? raw.applications_v2 : [],
            news,
        };
    }

    // HUB_FRESH_MS: (up to 0.6.0) on a page load the Hub was asked again when the last answer was older than this.
    // Replaced in 0.7.0 by hubAskDue() below; kept for the settings-sync code that still reads it.
    const HUB_FRESH_MS = 10 * 60 * 1000;

    // ---------------------------------------------------------------------
    // TCD 0.7.0 WHEN THE SCRIPT ASKS THE HUB (user, Dec 7 2026): "Once a days daily record is pulled from the script,
    // it doesn't need to continue to ask for the same record. Records never change once they are processed." The Hub
    // reads Torn from 18:05 TCT every 5 minutes until Torn has processed the day ("An update should happen by 19:00.
    // If not, add a manual 'Update HUB' button with an alert that it failed to pull todays data.").
    //   - this device has today's record (report day = tornDayKey: 18:00 to 18:00)  -> no request until 18:05 tomorrow
    //   - today's record missing, 18:05-19:02 -> one request per Hub run (40 s after each 5-minute run), until it's here
    //   - still missing after 19:02 -> one request, which brings the Hub's warning + the Update HUB button; then quiet
    //   - Refresh Hub / Update HUB / signing in always ask.
    // Employees and trains change after the record (trains) - those come from the Torn page (readEmployeesPage) and
    // from the Hub's 15-minute staff updates, which arrive with the next request (Refresh Hub, or tomorrow's record).
    // ---------------------------------------------------------------------
    const HUB_WINDOW_START = 5;     // minutes past 18:00 TCT of the first Hub read
    const HUB_WINDOW_STEP = 5 * 60 * 1000;
    const HUB_ASK_LAG = 40 * 1000;  // ask 40 s after a Hub run, so it has finished
    function hubAskDue(now) {
        now = now || Date.now();
        const rd = tornDayKey(now);
        if (state.day && state.day >= rd) return false;
        const start = Date.parse(rd + 'T18:0' + HUB_WINDOW_START + ':00Z');
        const last = Date.parse(rd + 'T19:00:00Z') + 2 * 60 * 1000;
        if (now < start + HUB_ASK_LAG) return false;
        const lastAsk = Number(store.get('hubLastAsk', 0)) || 0;
        if (now <= last) {
            const slot = Math.floor((now - start - HUB_ASK_LAG) / HUB_WINDOW_STEP);
            const lastSlot = lastAsk >= start + HUB_ASK_LAG ? Math.floor((lastAsk - start - HUB_ASK_LAG) / HUB_WINDOW_STEP) : -1;
            return slot > lastSlot;
        }
        return lastAsk < last;
    }

    // ---------------------------------------------------------------------
    // TCD 0.7.0 STAFF OVER THE RECORD (user, Dec 7 2026, trains: option C - the Torn page + the Hub's 15-minute staff
    // updates "until there are no trains remaining"). The day's record (state.base) never changes; on top of it:
    //   1. the Hub's newest staff update (latest.staff: company_employees + trains_available), merged in loadData
    //   2. what this device last read on Torn's employees page (pageStaff), when it is newer than the Hub's
    // state.data = what every tab shows. Wages are NOT taken from the page: pay changes only count from the next
    // day's report (user: "The only things that change are the salaries, which are only taken into account for the
    // next daily update cycle.").
    // ---------------------------------------------------------------------
    // 0.13.0: the live reading is the whole company - its employees, details (funds, popularity, trains…), applications,
    // news and the star rating show over the record. The record's daily figures (income, customers, stock sold) stay the
    // day's own: "information for each daily update ... retained for that day. Changes should reflect the next company
    // update" (user, Dec 25 2026).
    function mergeHubStaff(raw, staff) {
        if (!raw || !staff) return raw;
        const out = Object.assign({}, raw);
        if (staff.company_employees && typeof staff.company_employees === 'object') out.company_employees = staff.company_employees;
        out.company_detailed = Object.assign({}, raw.company_detailed || {}, staff.company_detailed || {}, staff.trains_available != null ? { trains_available: staff.trains_available } : {});
        if (Array.isArray(staff.applications_v2)) out.applications_v2 = staff.applications_v2;
        if (Array.isArray(staff.news_v2)) out.news_v2 = staff.news_v2;
        if (staff.company && staff.company.rating != null && raw.company) out.company = Object.assign({}, raw.company, { rating: staff.company.rating });
        return out;
    }
    const PAGE_EFF_KEYS = { 'working stats': 'working_stats', 'settled in': 'settled_in', 'merits': 'merits', 'director education': 'director_education',
        'management': 'management', 'addiction': 'addiction', 'inactivity': 'inactivity', 'book bonus': 'book_bonus', 'effectiveness': 'total' };
    const PAGE_STAT_KEYS = { 'manual labor': 'manual_labor', 'intelligence': 'intelligence', 'endurance': 'endurance' };
    // Torn's company page (companies.php, Employees tab). Layout from the user's saved page (Dec 7 2026):
    //   trains left           span.trains inside the company stats list ("Trains: <span class="trains">9</span> / 20")
    //   one employee          #employees ul.employee-list > li[data-user="<id>"]
    //   effectiveness parts   .effectiveness[aria-label] = "Name: Working stats: +105; Settled in: +10; ... Effectiveness: 137;"
    //                         (parts that are 0 are left out) + data-effectiveness = the total
    //   work stats            .stats .span-cont[aria-label] label + the exact number in the inner span.t-show
    //   position              select.employee-rank option[selected] (the saved one; the dropdown may show an unsaved pick)
    //   days in company       .days aria-label "Days: 108"
    // Reads only what is on the open page - no requests.
    function readEmployeesPage() {
        const list = document.querySelector('#employees ul.employee-list');
        if (!list) return null;
        const numOf = t => { const m = String(t || '').replace(/,/g, '').match(/-?\d+(\.\d+)?/); return m ? Number(m[0]) : null; };
        const emps = {};
        list.querySelectorAll(':scope > li[data-user]').forEach(li => {
            const id = li.getAttribute('data-user'); if (!id) return;
            const e = {};
            const effEl = li.querySelector('.effectiveness[aria-label]');
            if (effEl) {
                const eff = {};
                const label = effEl.getAttribute('aria-label') || '';
                label.slice(label.indexOf(':') + 1).split(';').forEach(part => {
                    const i = part.indexOf(':'); if (i < 0) return;
                    const k = PAGE_EFF_KEYS[part.slice(0, i).trim().toLowerCase()]; const v = numOf(part.slice(i + 1));
                    if (k && v !== null) eff[k] = v;
                });
                const tot = numOf(effEl.getAttribute('data-effectiveness'));
                if (tot !== null) eff.total = tot;
                if (Object.keys(eff).length) e.effectiveness = eff;
            }
            li.querySelectorAll('.stats .span-cont').forEach(sc => {
                const lab = sc.querySelector('.bold'); const val = sc.querySelector('span.t-show:not(.bold)');
                const k = lab && PAGE_STAT_KEYS[lab.textContent.replace(':', '').trim().toLowerCase()];
                const v = val && numOf(val.textContent);
                if (k && v !== null) e[k] = v;
            });
            const opt = [...li.querySelectorAll('select.employee-rank option')].find(o => o.defaultSelected);
            if (opt && opt.value !== '0') e.position = opt.textContent.trim();
            const days = li.querySelector('.days');
            const dv = days && numOf(days.getAttribute('aria-label') || days.textContent);
            if (dv !== null) e.days_in_company = dv;
            if (Object.keys(e).length) emps[id] = e;
        });
        if (!Object.keys(emps).length) return null;
        const tr = document.querySelector('.company-stats-list span.trains, span.trains');
        return { day: tornDayKey(Date.now()), at: Date.now(), trains: tr ? numOf(tr.textContent) : null, emps };
    }
    // Is the page copy newer than the Hub's staff for the record on screen?
    function pageStaffFor(day, hubAt) {
        const ps = store.get('pageStaff', null);
        if (!ps || !ps.emps || ps.day !== day || !(ps.at > (hubAt || 0))) return null;
        return ps;
    }
    function applyPageStaff(payload, ps) {
        if (!payload || !ps) return payload;
        const out = Object.assign({}, payload);
        out.employees = {};
        Object.keys(payload.employees || {}).forEach(id => {
            const base = payload.employees[id], pe = ps.emps[id];
            if (!pe) { out.employees[id] = base; return; }
            const e = Object.assign({}, base);
            ['manual_labor', 'intelligence', 'endurance', 'position', 'days_in_company'].forEach(k => { if (pe[k] !== undefined) e[k] = pe[k]; });
            if (pe.effectiveness) {
                // the page leaves out parts that are 0, so every known part starts at 0 and the page fills it in
                const eff = {};
                Object.keys(base.effectiveness || {}).forEach(k => { eff[k] = typeof base.effectiveness[k] === 'number' ? 0 : base.effectiveness[k]; });
                Object.values(PAGE_EFF_KEYS).forEach(k => { eff[k] = 0; });
                e.effectiveness = Object.assign(eff, pe.effectiveness);
            }
            out.employees[id] = e;
        });
        if (ps.trains != null) out.detailed = Object.assign({}, payload.detailed || {}, { trains_available: ps.trains });
        out._pageAt = ps.at;
        return out;
    }
    // Set what the tabs show from the record (+ Hub staff) and this device's page copy.
    function showRecord(base) {
        state.base = base;
        state.data = base ? applyPageStaff(base, pageStaffFor(state.day, state.staffAt || state.fetchedAt)) : null;
    }
    // Watch Torn's Employees tab: read it now and after every change (a train updates the trains left and that
    // employee's stats on the page). Debounced; nothing is written when nothing changed.
    function watchEmployeesPage() {
        if (!/\/companies\.php/.test(location.pathname)) return;
        let t = null, lastSig = '';
        const read = () => {
            t = null;
            if (HUB_VIEW) return;   // 0.8.0: the open Employees page is the player's own company, not a shared one
            const ps = readEmployeesPage(); if (!ps) return;
            const sig = JSON.stringify([ps.trains, ps.emps]);
            if (sig === lastSig) return;
            lastSig = sig;
            store.set('pageStaff', ps);
            if (state.base) { showRecord(state.base); if (panelEl) render(); }
        };
        const soon = () => { if (!t) t = setTimeout(read, 400); };
        new MutationObserver(soon).observe(document.body, { childList: true, subtree: true, characterData: true });
        soon();
    }
    // Refresh Hub cooldown, kept in storage so it holds across reloads and tabs (2 minutes, user Dec 6 2026).
    function hubRefreshWait() { const at = Number(store.get('hubRefreshAt', 0)) || 0; return Math.max(0, HUB_REFRESH_COOLDOWN_MS - (Date.now() - at)); }

    // TCD 0.5.2: a load in progress is tracked here, not by state.loading. WHY (user, Dec 7 2026: "Stuck on loading
    // company data after refreshing."): openPanel sets state.loading so the first frame shows the spinner when the
    // device has no saved copy, and loadData then took that flag as "a load is already running" and returned
    // without asking the Hub - so with no saved copy the spinner never went away. state.loading is now only what
    // the screen shows; _loadBusy is the real "a request is in flight" guard.
    let _loadBusy = false;
    async function loadData(force) {
        const cached = readCache();
        // Show the saved copy instantly on every page load so the panel never starts empty.
        if (cached && !state.data) {
            state.fetchedAt = cached.at; state.day = cached.day || null; state.staffAt = cached.staffAt || null; state.error = null;
            state.wsBonus = cached.wsBonus || null;   // 0.12.0
            showRecord(cached.payload);
            render();
        }
        if (!hubSession()) { state.error = 'NO_SESSION'; state.loading = false; render(); return null; }
        // TCD 0.7.0: ask only when a new record is due (hubAskDue), not every 10 minutes
        if (!force && state.data && !hubAskDue()) return state.data;
        if (_loadBusy) return state.data;
        _loadBusy = true;
        store.set('hubLastAsk', Date.now());
        state.loading = true; render();
        let gen = _viewGen;
        try {
            // me: who, key state, collection warning, Update HUB timer.  latest: the newest record the Hub collected.
            // [Hub API call - TornCompanyDirector]
            let me = await hubApi('me');
            if (!me.ok) throw new Error(me.error || 'The Hub refused the request.');
            store.set('hubSelf', me.me); store.set('hubShared', me.shared || []);
            // 0.8.0: a player who isn't a director reads a company shared with them (the first one, until they switch)
            if (!HUB_VIEW && me.me && !me.me.director) {
                const first = (me.shared || [])[0];
                if (!first) { store.set('hubMe', Object.assign({}, me, { at: Date.now() })); state.error = 'NO_SHARE'; state.data = null; return null; }
                hubSetView(first.company_id, true); gen = _viewGen; state.loading = true;
                // [Hub API call - TornCompanyDirector]
                me = await hubApi('me');
                if (!me.ok) throw new Error(me.error || 'The Hub refused the request.');
            }
            if (gen !== _viewGen) return null;   // switched company meanwhile: that load takes over
            store.set('hubMe', Object.assign({}, me, { at: Date.now() }));
            // opt-in settings sync: take a newer copy another device saved
            try { await hubSyncPullIfNewer(me); } catch (e) { logErr('settings sync', e); }
            // [Hub API call - TornCompanyDirector]
            const lt = await hubApi('latest');
            if (!lt.ok) throw new Error(lt.error || 'The Hub refused the request.');
            if (gen !== _viewGen) return null;
            applyLatest(lt);   // 0.13.0: shared with the live refresh
            state.cachedWhy = null;
            store.set('hubLastOk', Date.now());
            // History: bring the device's copy of the Hub's stored days up to date (background, never blocks paint).
            hubSyncHistory().then(ch => { if (ch) render(); }).catch(err => logErr('history sync', err));
            // If no requirements are set yet, fill them from torn/companies (through the Hub) once.
            // 0.14.0 (user, Dec 25 2026: "1. Yes"): also when a current employee's role has no requirements stored, or the
            // stored ones belong to another company type (after a type change)
            const pfT = state.data && state.data.profile ? Number(state.data.profile.company_type) || 0 : 0;
            const roleMissing = empList().some(e => e.position && !reqStatsFor(e.position).length && !/^(director|unassigned|none)$/i.test(e.position));
            // 0.15.0: also once when the stored requirements predate the positions' abilities (the manager role)
            if (!_reqAutoTried && (roleMissing || !Object.values(settings.positions).some(c => c && c.ability) || (pfT && settings.positionsType && settings.positionsType !== pfT) || Object.keys(settings.positions).every(n => {
                const c = settings.positions[n]; return !(c.man || c.int || c.end);
            }))) {
                _reqAutoTried = true;
                pullRequirementsFromTorn(false).then(r => { if (r && r.count) render(); }).catch(() => {});
            }
            return state.data;
        } catch (e) {
            if (e.message === 'NO_SESSION') { hubClearLocal(); state.data = null; state.error = 'NO_SESSION'; return null; }
            if (e.message === 'NOT_SHARED') { setTimeout(() => loadData(true), 0); return null; }   // 0.8.0: share revoked, see hubViewLost
            // Keep showing the saved copy and say why (user: "Inform the user if they are viewing cached data with an
            // alert and why.").
            const why = e.hubNet ? e.message : (e.message || 'unknown error');
            if (state.data) state.cachedWhy = why;
            else state.error = 'The Hub couldn\'t be reached (' + why + ').';
            logErr('loadData', e);
            return null;
        } finally { _loadBusy = false; state.loading = false; render(); }
    }

    // a Hub answer shaped like op latest (latest, push): the day's record with its newest live reading over it
    function applyLatest(lt) {
        // 0.7.0: the Hub's newest staff update (employees + trains) over the day's record; 0.13.0: the live reading
        const payload = lt.data ? payloadFromHub(mergeHubStaff(lt.data, lt.staff)) : null;
        if (payload && usablePayload(payload)) {
            state.fetchedAt = lt.captured; state.day = lt.day; state.staffAt = lt.staff_at || null;
            state.wsBonus = lt.ws_bonus || null;   // 0.12.0 (before showRecord: the tabs use the multiplier)
            showRecord(payload);
            writeCache(payload, lt.captured, lt.day, lt.staff_at, lt.ws_bonus);
            state.error = null;
            return true;
        }
        if (!state.data) state.error = 'NO_DAY';
        return false;
    }
    // Everything this device keeps about the signed-in company, removed when the device is signed out (the scout
    // pool, settings, positions and wage rules stay - they are this device's own).
    function hubClearLocal() {
        // 0.8.0: every shared company's copies go too, and the device is back on "own company"
        (store.get('viewCos', []) || []).forEach(c => VIEW_KEYS.forEach(k => storeDelName(k + '@' + c)));
        if (HUB_VIEW) hubSetView(0, true);
        ['viewCos', 'hubView', 'hubShared', 'hubSelf'].forEach(k => store.del(k));
        ['hubSession', 'hubMe', 'cache', 'history', 'hubHistMeta', 'hubLastOk', 'rankings', 'compositions', 'hubSyncAt'].forEach(k => store.del(k));
        state.data = null; state.base = null; state.staffAt = null; state.fetchedAt = 0; state.day = null; state.cachedWhy = null;
        store.del('pageStaff'); store.del('hubLastAsk');
        ['tornKey', 'liveAt', 'liveTry'].forEach(k => store.del(k)); state.liveMsg = '';   // 0.13.0: the live-refresh key leaves with the sign-out
        _histMem = null; _histSyncErr = ''; _histAutoTried = false; _histMetaMem = null;   // TCD 0.5.3: the page's History copy goes too
    }

    // ---------------------------------------------------------------------
    // HISTORY FROM THE HUB. The History, Employee and Finance tabs read loadHistory(): a map of report day ->
    // Console-style snapshot, plus 'W<sunday>' weekly roll-ups. The Console built it on the device; here it is a copy
    // of the Hub's stored days. 'hubHistMeta' remembers each day's `captured` so only new or changed days are fetched
    // (ops history + days); a day the Hub no longer has is dropped here too.
    //   - Hub-collected day: Torn's raw answer -> payload -> snapshotFromPayload() (the Console's own snapshot code)
    //   - Imported day: already a Console snapshot ({console: …}), used as-is and marked imported:true
    // ---------------------------------------------------------------------
    let _histSyncing = null;
    function hubSyncHistory() {
        if (_histSyncing) return _histSyncing;
        const gen = _viewGen;   // 0.8.0
        _histSyncing = (async () => {
            // [Hub API call - TornCompanyDirector]
            const list = await hubApi('history', { days: 800 });
            if (!list.ok) { _histSyncErr = list.error || 'The Hub refused the request.'; return false; }
            if (gen !== _viewGen) return false;   // switched company meanwhile
            const hubOnly = histHubOnly();
            const meta = hubOnly ? Object.assign({}, _histMetaMem || {}) : (store.get('hubHistMeta', {}) || {});
            const h = Object.assign({}, _histMem || (hubOnly ? {} : store.get('history', {})) || {});
            // "History days kept on this device" (Settings): only the newest N of the Hub's days are copied here.
            const cap = historyMaxDays();
            const keep = cap > 0 ? list.days.slice(0, cap) : list.days;
            const onHub = {};
            keep.forEach(d => { onHub[d.day] = d.captured; });
            Object.keys(meta).forEach(k => { if (!(k in onHub)) delete meta[k]; });
            let changed = false;
            Object.keys(h).forEach(k => {
                if (h[k] && h[k].weekly) return;
                if (!(k in onHub)) { delete h[k]; delete meta[k]; changed = true; }
            });
            const need = keep.filter(d => meta[d.day] !== d.captured || !h[d.day]).map(d => d.day);
            for (let i = 0; i < need.length; i += 31) {
                // [Hub API call - TornCompanyDirector]
                const r = await hubApi('days', { days: need.slice(i, i + 31) });
                if (gen !== _viewGen) return false;   // 0.8.0: switched company meanwhile
                if (!r.ok) { _histSyncErr = r.error || 'The Hub refused the request.'; break; }
                r.days.forEach(d => {
                    let snap = null;
                    if (d.data && d.data.console) { snap = Object.assign({}, d.data.console, { imported: true }); }
                    else { const p = payloadFromHub(d.data); if (p) snap = snapshotFromPayload(p, d.captured, d.day); }
                    if (snap) { snap.hubSource = d.source || null; h[d.day] = deriveSnapshot(snap); meta[d.day] = d.captured; changed = true; }
                });
            }
            if (!changed) {
                // Nothing new, but a page that had no copy (nothing saved on this device) still needs the days on screen.
                if (!_histMem) _histMem = h;
                return false;
            }
            // As the Console did: news detail is dropped from days older than the newest 21 (it is the bulk of each
            // snapshot and rarely reviewed).
            const dk = Object.keys(h).filter(k => !h[k].weekly).sort();
            if (dk.length > 21) dk.slice(0, dk.length - 21).forEach(k => { if (h[k].news) delete h[k].news; });
            // weekly roll-ups rebuilt from scratch (a deleted day changes its week)
            Object.keys(h).forEach(k => { if (h[k] && h[k].weekly) delete h[k]; });
            Object.keys(h).filter(k => !h[k].weekly && weekdayOf(k) === 'Sun').forEach(k => maybeRollWeek(h, k));
            // TCD 0.5.3 (user, Dec 7 2026: "I have history saved on the hub, but the script isn't picking this data up.
            // Settings even shows 100 entries, but none shows up in history."). Up to 0.5.2 a failed save here was
            // silent: History stayed empty and nothing said why. Torn PDA keeps every script's saved values in one
            // small store (and Torn Company Console's own history is in it too), so a large copy can be refused.
            // Now: the full copy is always kept in memory so History shows it on this page; the save is checked by
            // reading it back; if it doesn't fit, a smaller copy is saved instead (news kept only for the newest 7
            // days); if even that doesn't fit, nothing is marked as copied (the next sync fetches the days again)
            // and History says why.
            _histMem = h;
            if (hubOnly) { _histMetaMem = meta; _histSyncErr = ''; return true; }   // 0.6.0: nothing saved on this device
            const fits = copy => { if (!store.set('history', copy)) return false; const back = store.get('history', null); return !!back && Object.keys(back).length === Object.keys(copy).length; };
            let saved = fits(h);
            if (!saved) {
                const slim = {};
                const keepNews = new Set(Object.keys(h).filter(k => !h[k].weekly).sort().slice(-7));
                Object.keys(h).forEach(k => { slim[k] = h[k]; if (!keepNews.has(k) && h[k].news) { slim[k] = Object.assign({}, h[k]); delete slim[k].news; } });
                saved = fits(slim);
            }
            if (saved) { store.set('hubHistMeta', meta); _histSyncErr = ''; }
            else {
                store.del('hubHistMeta');
                _histSyncErr = 'This device\'s storage is full, so the days can\'t be saved here. They are shown for this page only and are fetched from the Hub again on the next visit. Lowering "History days kept on this device" in Settings makes the copy smaller.';
            }
            return true;
        })().catch(e => { _histSyncErr = e && e.hubNet ? 'The Hub couldn\'t be reached (' + e.message + ').' : String((e && e.message) || e); throw e; })
          .finally(() => { if (gen === _viewGen) _histSyncing = null; });   // 0.8.0: a switch already cleared it
        return _histSyncing;
    }

    // ---------------------------------------------------------------------
    // IMPORT COMPANY CONSOLE HISTORY (user, Dec 6 2026: "Add an import button onto the new script.")
    // The Console's cross-device sync is gone from this script (the Hub replaces it). What is kept is the READ of the
    // Console's Firebase cloud copy, for the one-time import. Two sources, chosen in the Import dialog:
    //   - cloud: the Console's sync bucket companies/p<player id>.json (the Console keyed it on the player id). It
    //     holds whatever the Console synced - history only if the Console had sync on with History ticked.
    //   - file:  the JSON from the Console's History tab › Export JSON (the plain day -> snapshot map).
    // The days are checked here first (found / new to the Hub / already on the Hub), then sent to the Hub's import
    // op in batches. The Hub never overwrites a day it already has, so running the import twice is harmless.
    // Neither source holds the API key (the Console never synced it), so no key is ever sent.
    // ---------------------------------------------------------------------
    const CONSOLE_FIREBASE_URL = 'https://torn-company-console-default-rtdb.firebaseio.com';
    function httpGetJson(url) {
        return new Promise((resolve, reject) => {
            const ok = t => { try { resolve(t ? JSON.parse(t) : null); } catch (e) { reject(new Error('The cloud copy could not be read.')); } };
            if (IS_PDA && typeof PDA_httpGet === 'function') { PDA_httpGet(url).then(r => ok(r && r.responseText)).catch(() => reject(new Error('No connection.'))); return; }
            if (hasGM.xhr) {
                GM_xmlhttpRequest({ method: 'GET', url, timeout: 30000, onload: r => ok(r.responseText),
                    onerror: () => reject(new Error('No connection.')), ontimeout: () => reject(new Error('Timed out.')) });
                return;
            }
            fetch(url).then(r => r.text()).then(ok).catch(() => reject(new Error('No connection.')));
        });
    }
    // The Console's sync bucket for the signed-in player. Read-only.
    async function importReadCloud() {
        const m = hubMe(); const pid = m && m.me && m.me.id;
        if (!pid) throw new Error('Sign in first.');
        const d = await httpGetJson(`${CONSOLE_FIREBASE_URL}/companies/p${pid}.json`);
        if (!d || !d.history || typeof d.history !== 'object') throw new Error('No Company Console history was found in its cloud copy. Was sync turned on with History ticked? If not, use an exported file instead.');
        return d.history;
    }
    // A Console History › Export JSON file (the day map itself), or anything wrapping it in {history: …}.
    function importReadFile(text) {
        let d; try { d = JSON.parse(text); } catch (e) { throw new Error('That file is not JSON.'); }
        const map = d && typeof d === 'object' && d.history && typeof d.history === 'object' ? d.history : d;
        if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error('That file has no Company Console history in it.');
        return map;
    }
    // Which days can go to the Hub, against the days the Hub already holds (hubHistMeta, refreshed just before).
    function importPrepare(map, onHub) {
        onHub = onHub || store.get('hubHistMeta', {}) || {};
        const today = tornDayKey(Date.now());
        const days = {}; let found = 0, skipped = 0, invalid = 0; const keys = [];
        Object.keys(map).forEach(k => {
            const v = map[k];
            if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) return;              // weekly roll-ups ('W…') are rebuilt, not imported
            if (!v || typeof v !== 'object' || v.weekly || v.partial || k > today) { invalid++; return; }
            found++; keys.push(k);
            if (k in onHub) { skipped++; return; }
            days[k] = v;
        });
        keys.sort();
        return { days, found, skipped, invalid, add: Object.keys(days).length, first: keys[0] || null, last: keys[keys.length - 1] || null };
    }
    // Send in batches the Hub accepts (60 days / well under its 1 MB request limit).
    // preSkipped: days left out here because the Hub already had them - sent with the first batch so the Hub's
    // "Last import" line counts them too.
    async function importSend(days, onProgress, preSkipped) {
        const keys = Object.keys(days).sort();
        let batch = {}, size = 0, n = 0, first = true, sent = 0;
        const total = { added: 0, skipped: 0, invalid: 0 };
        const flush = async () => {
            if (!n) return;
            // [Hub API call - TornCompanyDirector]
            const r = await hubApi('import', first ? { days: batch, first, pre_skipped: preSkipped || 0 } : { days: batch, first });
            if (!r.ok) throw new Error(r.error || 'The Hub refused the import.');
            total.added += r.added; total.skipped += r.skipped + (first ? (preSkipped || 0) : 0); total.invalid += r.invalid; first = false;
            sent += n; if (onProgress) onProgress(sent, keys.length);
            batch = {}; size = 0; n = 0;
        };
        for (const k of keys) {
            const len = JSON.stringify(days[k]).length;
            if (n && (n >= 60 || size + len > 600000)) await flush();
            batch[k] = days[k]; size += len; n++;
        }
        await flush();
        return total;
    }

    // ---------------------------------------------------------------------
    // Daily history snapshots (local, reviewable later)
    // ---------------------------------------------------------------------
    const HISTORY_MAX_DAYS_DEFAULT = 120;
    function historyMaxDays() {
        const v = Number(settings.historyDays);
        if (isNaN(v) || v < 0) return HISTORY_MAX_DAYS_DEFAULT;
        return v;   // 0 = unlimited
    }
    let HIST_DIAG = null; // why the last snapshot attempt did/didn't record
    // Older snapshots predate some summary fields, but the per-employee `emp` array
    // they already contain can reconstruct them exactly. Filled in on read; if that
    // day is written again the derived values persist, which is harmless because they
    // come from the entry's own captured data rather than a fresh API call.
    function deriveSnapshot(s) {
        if (!s || s.weekly || !Array.isArray(s.emp) || !s.emp.length) return s;
        const emp = s.emp;
        const sum = f => emp.reduce((t, e) => t + (Number(f(e)) || 0), 0);
        if (s.totalEff === undefined || s.totalEff === null) s.totalEff = sum(e => e.total);
        if (s.avgEff === undefined || s.avgEff === null) s.avgEff = Math.round(sum(e => e.total) / emp.length);
        if (s.employees === undefined || s.employees === null) s.employees = emp.length;
        // Debuff and component totals, so historical days can be compared like today's.
        if (s.totalAddiction === undefined) s.totalAddiction = sum(e => e.addiction);
        if (s.totalInactivity === undefined) s.totalInactivity = sum(e => e.inactivity);
        if (s.totalMgmt === undefined) s.totalMgmt = sum(e => e.mgmt);
        if (s.totalWs === undefined) s.totalWs = sum(e => e.ws);
        return s;
    }
    // TCD 0.5.3: the History copy also lives in memory for this page (_histMem), so the Hub's days show even when this
    // device can't save all of them (see hubSyncHistory). _histSyncErr = why the last copy failed, shown on History.
    let _histMem = null, _histSyncErr = '', _histAutoTried = false, _histMetaMem = null;
    // TCD 0.6.0 "History without saving on the device" (user, Dec 7 2026, suggestion 4: "Yes"). A setting on this
    // device ('histHubOnly'): no History copy is saved here; the Hub's days are fetched into memory the first time a
    // page needs them (History, Employee, Finance, Advisor) and kept for that page only.
    // 0.16.2 HUB HISTORY ONLY (Dec 29 2026). User: "Only keep the hub history. Dont hold it locally." History is never
    // saved on any device now (the old "Don't save History on this device" setting is always on and gone from
    // Settings): each page fetches the Hub's days into memory when a tab needs them. Any copy saved by an earlier
    // version is deleted the first time each company's history is read on a page (histDropLocal), freeing that space.
    function histHubOnly() { return true; }
    const _histDropped = Object.create(null);
    function histDropLocal() {
        const n = sk('history'); if (_histDropped[n]) return; _histDropped[n] = true;
        try { store.del('history'); store.del('hubHistMeta'); store.del('histHubOnly'); } catch (e) {}
        // leftovers in this browser's storage under any company's name (desktop builds that saved there)
        try { Object.keys(localStorage).forEach(k => { if (/^TCD_(history|hubHistMeta)(@|$)/.test(k)) localStorage.removeItem(k); }); } catch (e) {}
    }
    function loadHistory() {
        histDropLocal();
        const h = _histMem || (histHubOnly() ? {} : store.get('history', {})) || {};
        // Nothing here yet but signed in: fetch the Hub's days once per page (0.6.0: moved here from the History tab
        // so every tab that reads history gets them), then paint again.
        if (!Object.keys(h).length && !_histAutoTried && !_histSyncing && typeof hubSession === 'function' && hubSession()) {
            _histAutoTried = true;
            setTimeout(() => { hubSyncHistory().catch(err => logErr('history sync', err)).finally(() => render()); }, 0);
        }
        Object.keys(h).forEach(k => deriveSnapshot(h[k]));
        return h;
    }
    function saveHistory(h) { if (_histMem) _histMem = h; if (histHubOnly()) return true; return store.set('history', h); }   // 0.6.0: nothing saved in Hub-only mode

    // One-time cleanup: an earlier build backfilled income-only entries from news.
    // Those aren't full captures, so drop them and rebuild affected weekly rollups.
    (function purgeBackfilled() {
        try {
            if (histHubOnly()) return;   // 0.16.2: no local History copy to clean
            const h = store.get('history', {});
            const partials = Object.keys(h).filter(k => h[k] && h[k].partial);
            if (!partials.length) return;
            partials.forEach(k => delete h[k]);
            // drop weekly rollups so they rebuild from real captures only
            Object.keys(h).filter(k => h[k] && h[k].weekly).forEach(k => delete h[k]);
            store.set('history', h);
        } catch (e) { /* non-fatal */ }
    })();

    // Torn City Time is UTC. Companies process their daily sales report shortly after
    // 18:00 TCT, but the exact minute drifts (18:04, 18:08, …). The report itself is
    // the authoritative signal that the day's sales have processed, so history is
    // keyed and gated on that news entry rather than on a fixed clock boundary.
    const TORN_UPDATE_HOUR = 18;
    function tornDayKey(ts) {
        const d = new Date(ts || Date.now());
        const shifted = new Date(d.getTime() - TORN_UPDATE_HOUR * 3600 * 1000);
        return shifted.getUTCFullYear() + '-' + String(shifted.getUTCMonth() + 1).padStart(2, '0') + '-' + String(shifted.getUTCDate()).padStart(2, '0');
    }
    // Keep the old name working for callers that just want a stable per-day token.
    function dayKey(ts) { return tornDayKey(ts); }

    // Find the most recent daily sales report in company news, e.g.
    // "Thursday report: We had a total of 1 customer and made a gross income of $39,000,000."
    // Classify company news so History can show hires, departures, fund movements,
    // trains and rating changes rather than just the daily sales report.
    function classifyNews(entry) {
        const txt = String(entry.x || entry.news || entry.text || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
        const t = txt.toLowerCase();
        let kind = 'other';
        if (/report:/.test(t) && /gross income/.test(t)) kind = 'report';
        else if (/(hired|has joined|joined the company|accepted)/.test(t)) kind = 'hire';
        else if (/(fired|has left|left the company|quit|resigned)/.test(t)) kind = 'leave';
        else if (/(deposit|withdraw|funds|paid|salary|wage)/.test(t)) kind = 'funds';
        else if (/train/.test(t)) kind = 'train';
        else if (/(rating|star)/.test(t)) kind = 'rating';
        else if (/(upgrade|storage|staff room|advertis)/.test(t)) kind = 'upgrade';
        return { ts: Number(entry.t || entry.timestamp) || 0, text: txt, kind };
    }
    const NEWS_KIND = {
        report:  { label: 'Sales',     color: '#4ade80' },
        hire:    { label: 'Hire',      color: '#7ee0a0' },
        leave:   { label: 'Departure', color: '#f87171' },
        funds:   { label: 'Funds',     color: '#f0c060' },
        train:   { label: 'Training',  color: '#8ab4f8' },
        rating:  { label: 'Rating',    color: '#f0a020' },
        upgrade: { label: 'Upgrade',   color: '#c58af9' },
        other:   { label: 'Other',     color: '#8a8a94' },
    };

    function findLatestDailyReport(news) {
        if (!Array.isArray(news) || !news.length) return null;
        // Match the daily sales report line. Kept loose: wording/pluralisation varies and
        // the money value is often wrapped in markup (stripped before matching).
        const reRep = /report\s*:/i;
        const reCust = /total of\s*([\d,]+)\s*customer/i;
        const reGross = /gross income of\s*\$?\s*([\d,]+)/i;
        let best = null;
        news.forEach(nw => {
            const txt = String(nw.news || nw.text || nw.message || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
            if (!reRep.test(txt) || !reGross.test(txt)) return;
            const ts = Number(nw.timestamp) || 0;
            if (!best || ts > best.timestamp) {
                const mc = txt.match(reCust), mg = txt.match(reGross);
                best = {
                    timestamp: ts,
                    customers: mc ? Number(String(mc[1]).replace(/,/g, '')) || 0 : undefined,
                    gross: mg ? Number(String(mg[1]).replace(/,/g, '')) || 0 : undefined,
                    text: txt.trim(),
                };
            }
        });
        return best;
    }
    const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    function weekdayOf(key) {
        const [y, m, dd] = key.split('-').map(Number);
        return WEEKDAY[new Date(Date.UTC(y, m - 1, dd)).getUTCDay()];
    }
    // Monday-start week that a given day key belongs to; the week is labelled by its
    // Sunday (the final day), since that's when Torn re-ranks on weekly income.
    function weekEndKeyFor(key) {
        const [y, m, dd] = key.split('-').map(Number);
        const d = new Date(Date.UTC(y, m - 1, dd));
        const dow = d.getUTCDay();               // 0=Sun … 6=Sat
        const addToSunday = dow === 0 ? 0 : 7 - dow;
        d.setUTCDate(d.getUTCDate() + addToSunday);
        return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
    }
    function weekStartKeyFor(sundayKey) {
        const [y, m, dd] = sundayKey.split('-').map(Number);
        const d = new Date(Date.UTC(y, m - 1, dd));
        d.setUTCDate(d.getUTCDate() - 6); // Monday
        return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
    }

    // Build/refresh the weekly (Mon–Sun) rollup for the week ending on `sundayKey`.
    function buildWeekly(h, sundayKey) {
        const startKey = weekStartKeyFor(sundayKey);
        const days = Object.keys(h).filter(k => !h[k].weekly && k >= startKey && k <= sundayKey).sort();
        if (!days.length) return null;
        const last = h[days[days.length - 1]];
        const sum = (f) => days.reduce((t, k) => t + (Number(h[k][f]) || 0), 0);
        const avg = (f) => { const v = days.map(k => Number(h[k][f])).filter(n => !isNaN(n)); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : undefined; };
        return {
            weekly: true, ts: last.ts, from: startKey, to: sundayKey, days: days.length,
            weeklyIncome: last.weeklyIncome, weeklyCustomers: last.weeklyCustomers,
            incomeSum: sum('dailyIncome'), profitSum: sum('netProfit'),
            wagesSum: sum('wages'), adSum: sum('adBudget'),
            popularity: avg('popularity'), efficiency: avg('efficiency'), environment: avg('environment'),
            avgEff: avg('avgEff'), rating: last.rating, funds: last.funds, bank: last.bank,
        };
    }

    // Days that should have a snapshot but don't.
    //
    // The console only logs a day when a page is open shortly after that day's sales
    // report lands (~18:04 TCT), and backfilling was deliberately ruled out — an
    // invented entry would poison the trends. So gaps are real and permanent, and the
    // History tab marks them rather than letting the table imply an unbroken run.
    //
    // Range: from the earliest day on record up to tornDayKey(now), which is already
    // the most recent day whose report has landed (it shifts the clock back by
    // TORN_UPDATE_HOUR, so before 18:00 TCT it still names yesterday). Today is
    // therefore never reported as missing before its report is actually due.
    function missingDayKeys(h) {
        const logged = Object.keys(h).filter(k => !h[k].weekly).sort();
        if (!logged.length) return [];
        const first = logged[0];
        const last = tornDayKey(Date.now());
        if (last < first) return [];
        const have = new Set(logged);
        const out = [];
        const [y, m, d] = first.split('-').map(Number);
        const cur = new Date(Date.UTC(y, m - 1, d));
        // Walk day by day in UTC (Torn City Time is UTC), capped so a corrupt key
        // can never spin this loop.
        for (let guard = 0; guard < 4000; guard++) {
            const k = cur.getUTCFullYear() + '-' + String(cur.getUTCMonth() + 1).padStart(2, '0')
                    + '-' + String(cur.getUTCDate()).padStart(2, '0');
            if (k > last) break;
            if (!have.has(k)) out.push(k);
            cur.setUTCDate(cur.getUTCDate() + 1);
        }
        return out;
    }

    // Keep only the news that belongs to this company-day (plus the day's report),
    // instead of the last 25 entries — neighbouring days duplicated almost all of it.
    // News belonging to a day is matched on the entry's own TCT (UTC) calendar date,
    // exactly as Torn's own news page groups it. Report-period anchoring was wrong in
    // practice: trains are typically done a few minutes AFTER the 18:04 sales report,
    // so period-based bucketing pushed a day's trains onto the following day.
    function utcDateKey(ts) {
        const d = new Date((Number(ts) || 0) * 1000);
        return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0')
             + '-' + String(d.getUTCDate()).padStart(2, '0');
    }
    function trimNewsForDay(news, dayKey) {
        if (!Array.isArray(news) || !news.length || !dayKey) return [];
        return news
            .filter(n => utcDateKey(n.timestamp) === dayKey)
            .sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0))
            .slice(0, 80)
            .map(n => ({ t: Number(n.timestamp) || 0, x: String(n.news || n.text || '').replace(/<[^>]*>/g, '').slice(0, 160) }));
    }

    // Every daily sales report present in the news feed, newest first.
    function parseAllReports(news) {
        if (!Array.isArray(news) || !news.length) return [];
        const out = [];
        news.forEach(nw => {
            const txt = String(nw.news || nw.text || nw.x || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
            if (!/report\s*:/i.test(txt) || !/gross income/i.test(txt)) return;
            const ts = Number(nw.timestamp || nw.t) || 0;
            if (!ts) return;
            const mc = txt.match(/total of\s*([\d,]+)\s*customer/i);
            const mg = txt.match(/gross income of\s*\$?\s*([\d,]+)/i);
            out.push({
                timestamp: ts,
                customers: mc ? Number(String(mc[1]).replace(/,/g, '')) || 0 : undefined,
                gross: mg ? Number(String(mg[1]).replace(/,/g, '')) || 0 : undefined,
                text: txt.trim(),
            });
        });
        return out.sort((a, b) => b.timestamp - a.timestamp);
    }

    // The two most recent sales reports, newest first.
    function latestTwoReports(news) {
        const all = parseAllReports(news);
        return { latest: all[0] || null, previous: all[1] || null };
    }

    // Emergency valve: if localStorage refuses a write, shed the heaviest history
    // detail (oldest news first, then oldest days) and let the next write retry.
    function pruneForQuota(key) {
        // 0.16.2: History isn't kept on the device any more, so a full store drops any old copy instead of rewriting it
        if (histHubOnly()) { try { storeDelName(sk('history')); storeDelName(sk('hubHistMeta')); } catch (e) {} return; }
        try {
            const h = store.get('history', {});
            const days = Object.keys(h).filter(k => !h[k].weekly).sort();
            let changed = false;
            for (const k of days) { if (h[k].news && h[k].news.length) { delete h[k].news; changed = true; } }
            if (!changed && days.length > 30) { for (const k of days.slice(0, 10)) delete h[k]; changed = true; }
            if (changed) { try { localStorage.setItem('TCD_' + sk('history'), JSON.stringify(h)); } catch (e) {} }   // 0.8.0: this company's copy
        } catch (e) {}
    }

    // TCD: the Console recorded a snapshot on this device when a page was open after the report. The Hub records the
    // day now, so this builds the SAME snapshot (same fields, same rules) from a Hub record instead. `dayKey` is the
    // Hub's report day (hubDay on the Hub = tornDayKey here: the day starts at 18:00 TCT), so the report found in the
    // news decides only the report fields, not which day it is filed under.
    function snapshotFromPayload(payload, captured, dayKey) {
        const p = payload.profile || {}, det = payload.detailed || {}, stock = payload.stock || {};
        const empsObj = payload.employees || {};
        const emps = Object.keys(empsObj).map(id => Object.assign({ id }, empsObj[id]));
        if (!emps.length && !det.popularity && p.daily_income === undefined) return null; // nothing worth logging
        const newsArr = payload.news;
        // the report for THIS day: the newest report posted on or before the capture
        const reports = parseAllReports(newsArr).filter(r => !captured || r.timestamp * 1000 <= captured);
        const report = reports.find(r => tornDayKey(r.timestamp * 1000) === dayKey) || null;
        const viaFallback = !report;
        const effs = emps.map(e => e.effectiveness?.total ?? 0);
        const avgEff = effs.length ? Math.round(effs.reduce((a, b) => a + b, 0) / effs.length) : 0;
        const wages = emps.reduce((t, e) => t + (Number(e.wage) || 0), 0);
        const stockArr = Object.keys(stock).map(k => {
            const s = stock[k] || {};
            return { name: s.name || k, cost: s.cost, price: s.price ?? s.sell_price, rrp: s.rrp, sold: s.sold_amount ?? s.sold, soldWorth: s.sold_worth, inStock: s.in_stock ?? s.quantity, onOrder: s.on_order };
        });
        const adBudget = Number(det.advertising_budget ?? det.advertising ?? (det.upgrades && det.upgrades.advertising_budget)) || 0;
        // Prefer the report's own gross income for the day it covers — it's the
        // authoritative figure for that update.
        const grossIncome = (report && report.gross) || p.daily_income;
        const netProfit = (grossIncome !== undefined) ? (Number(grossIncome) || 0) - wages - adBudget : undefined;
        return {
            ts: captured || Date.now(), locked: true,
            reportTs: report ? report.timestamp : null, reportText: report ? report.text : null, approx: viaFallback,
            rating: p.rating, popularity: det.popularity, efficiency: det.efficiency, environment: det.environment,
            value: det.value ?? p.value, upgrades: det.upgrades || null,
            funds: det.company_funds, bank: det.company_bank, adBudget: adBudget,
            dailyIncome: grossIncome, weeklyIncome: p.weekly_income,
            dailyCustomers: (report && report.customers != null) ? report.customers : p.daily_customers, weeklyCustomers: p.weekly_customers,
            employees: emps.length, avgEff, totalEff: effs.reduce((a, b) => a + b, 0), wages, netProfit,
            news: trimNewsForDay(newsArr, dayKey),
            stock: stockArr,
            // TCD: the Hub's records also hold each employee's wage and raw working stats; kept here (the Console's
            // snapshot did not have them, so imported days lack them).
            emp: emps.map(e => ({ id: e.id, name: e.name || e.id, position: e.position,
                total: e.effectiveness?.total ?? 0, ws: e.effectiveness?.working_stats ?? 0,
                addiction: e.effectiveness?.addiction ?? 0, inactivity: e.effectiveness?.inactivity ?? 0,
                mgmt: e.effectiveness?.management ?? 0, settle: e.effectiveness?.settled_in ?? 0,
                wage: e.wage, man: e.manual_labor, int: e.intelligence, end: e.endurance })),
        };
    }
    // Kept as a no-op so older call sites stay valid: the Hub records each day (hubSyncHistory fills History).
    function recordSnapshot() { /* TCD: recorded by the Hub */ }

    // After logging a day, (re)build the weekly rollup for its Mon–Sun week. The entry
    // is only finalised once the week's Sunday has been logged.
    function maybeRollWeek(h, dayK) {
        const sundayKey = weekEndKeyFor(dayK);
        if (!h[sundayKey] || h[sundayKey].weekly) {
            if (!h[sundayKey]) return; // Sunday not logged yet — no weekly entry
        }
        const wk = buildWeekly(h, sundayKey);
        if (wk) h['W' + sundayKey] = wk;
    }

    // ---------------------------------------------------------------------
    // Torn's documented work-stat efficiency formula (wiki: Company -> Employee
    // Effectiveness):
    //   efficiency = FLOOR( MIN(45, (45 / required) * stat)
    //                     + MAX(0, 5 * LOG2(stat / required)) )
    // FLOOR is part of the equation and is applied per required stat, so every
    // efficiency value — and therefore every sum of them — is a whole number.
    // Nothing in the script may use an unrounded variant: doing so cancels the
    // fractions the equation is meant to discard and produces different totals.
    //
    // 0.12.0 (Dec 22 2026) — HR MANAGEMENT BONUS. User: "A, with C running as a
    // backup check occasionally. The education for BUS2110 can be checked in the
    // API, correct? If yes, do that. Once it's verified, it's always true."
    // Torn's wiki: BUS2110 Human Resource Management — "Gain a 20% passive bonus
    // to employee working stats in your company". The Hub's check of every stored
    // record (318 readings) matched Torn's own working-stats score with each stat
    // x1.2 inside this same equation (FLOOR per stat) and never without it. The
    // Hub verifies BUS2110 from the director's completed courses (once verified it
    // is never asked again) and sends the multiplier with every 'latest' answer
    // (ws_bonus.m: 1.2 verified, else 1). The equation itself is unchanged: each
    // stat is multiplied by wsBonusM() before it goes in, everywhere effPerStat is
    // used (roster, Suggested roster, training planner, advisor, hiring).
    function wsBonusM() {
        const b = state.wsBonus;
        const m = b && Number(b.m);
        return m > 0 ? m : 1;
    }
    function effPerStat(stat, req) {
        if (!req || req <= 0 || !stat || stat <= 0) return 0;
        const s = stat * wsBonusM();
        const ratio = s / req;
        return Math.floor(Math.min(45, (45 / req) * s) + Math.max(0, 5 * (Math.log(ratio) / Math.log(2))));
    }
    // REQUIREMENTS ARE NOT BOOSTED. User, Dec 22 2026: '"Below requirements" should
    // still use the base requirements and actual reported stats, not the boosted
    // amount.' The HR Management multiplier only goes into the equation's score
    // (effPerStat above, which picks positions). Every "below requirements" check,
    // trains-to-meet count and "short: X/Y" label compares the stat Torn reports with
    // Torn's own requirement, unchanged. (0.12.0 briefly used stat x 1.2 here before
    // release - don't bring that back.)
    function belowReq(stat, req) { return Number(stat || 0) < req; }

    function reqStatsFor(position) {
        const c = settings.positions[position];
        if (!c) return [];
        return ['man', 'int', 'end'].filter(s => Number(c[s]) > 0)
            .map(s => ({ stat: s, req: Number(c[s]) }))
            .sort((a, b) => b.req - a.req); // primary first
    }
    function projectedWorkEff(emp, position, overrides) {
        const reqs = reqStatsFor(position);
        if (!reqs.length) return null;
        let total = 0;
        reqs.forEach(r => {
            let sv = Number(emp[STAT_FIELD[r.stat]] || 0);
            if (overrides && overrides.stat === r.stat) sv += Number(overrides.add || 0);
            total += effPerStat(sv, r.req);
        });
        return total;
    }
    // Working-stats effectiveness after N trains: each train adds +50 to the primary
    // required stat (reqs[0]) and +25 to the secondary (reqs[1]) at the same time.
    function projectedWorkEffTrains(emp, position, trains) {
        const reqs = reqStatsFor(position);
        if (!reqs.length) return null;
        const n = Number(trains) || 0;
        let total = 0;
        reqs.forEach((r, i) => {
            const gain = i === 0 ? TRAIN_PRIMARY : i === 1 ? TRAIN_SECONDARY : 0;
            const sv = Number(emp[STAT_FIELD[r.stat]] || 0) + gain * n;
            total += effPerStat(sv, r.req);
        });
        return total;
    }

    // ---------------------------------------------------------------------
    // Suggested roster — optimal assignment of employees to role slots.
    //
    // Each role is expanded into its configured number of slots, giving a matrix
    // solved exactly with the Hungarian algorithm (O(n^3)) rather than a greedy
    // approximation, so the result is the true maximum-effectiveness arrangement
    // under your constraints.
    // ---------------------------------------------------------------------
    function rosterPlanCfg() {
        const c = store.get('rosterPlan', null) || {};
        return { slots: c.slots || {}, order: Array.isArray(c.order) ? c.order : null, pins: c.pins || {}, excluded: c.excluded || [],
                 usePriority: c.usePriority === true };  // default: pure maximum total effectiveness
    }
    function saveRosterPlan(c) { store.set('rosterPlan', c); hubSyncSchedule(); }

    // Role priority comes from the drag order — highest priority first. Each step down
    // the list reduces that role's weight in the optimiser's objective.
    const PRIORITY_STEP = 0.2;
    function rosterOrder() {
        const cfg = rosterPlanCfg();
        const positions = Object.keys(settings.positions).filter(p => reqStatsFor(p).length);
        const saved = (cfg.order || []).filter(p => positions.includes(p));
        positions.forEach(p => { if (!saved.includes(p)) saved.push(p); });
        return saved;
    }
    function priorityWeight(pos) {
        const order = rosterOrder();
        const i = order.indexOf(pos);
        if (i < 0) return 1;
        return 1 + (order.length - 1 - i) * PRIORITY_STEP;
    }

    // Effectiveness an employee would have in a given position.
    //
    // Anchored to Torn's reported total: only the work-stat DIFFERENCE between the
    // target position and the current one is applied. Staying in the same role
    // therefore yields exactly zero change. Management, settle-in, merits and
    // education are contained in the reported total and pass through untouched —
    // none of them are calculated or simulated here.
    function modelWs(emp, pos) {
        const reqs = reqStatsFor(pos);
        if (!reqs.length) return null;
        return reqs.reduce((t, r) => t + effPerStat(Number(emp[STAT_FIELD[r.stat]] || 0), r.req), 0);
    }
    function effInPosition(emp, pos) {
        const target = modelWs(emp, pos);
        if (target === null) return null;
        const total = emp.effectiveness?.total ?? 0;
        const here = modelWs(emp, emp.position);
        if (here === null) {
            const ws = emp.effectiveness?.working_stats ?? 0;
            return (total - ws) + target;
        }
        return total + (target - here);
    }

    // ---------------------------------------------------------------------
    // 0.15.0 MANAGEMENT ESTIMATE (Dec 26 2026). User: "Enable this equation into the script and HUB as a "Best
    // Manager" selection, along with the amount of estimated management points they would add." and "Can we ensure
    // that management bonuses are determined and accounted for when changing employees roles?" - counted in the
    // Suggested roster, Best manager, the better-role suggestions and Hiring ("Mgmt column + total line"; with 2+
    // manager slots "Best one only"). This replaces the old rule that management was never estimated.
    //
    // The rule (fitted on FAFO Mining Corp's 13 stored days, 14-26 Dec 2026, three different Site Managers: 121 of
    // 123 employee-days exact; project doc claude/manager-bonus-findings.md):
    //   bonus = MIN(30, CEIL(MG_K x M x (MG_T - base)))
    //   base  = working stats + settled in + merits + director education (Torn's whole-number working-stats score)
    //   M     = the manager's own TOTAL effectiveness, his addiction / inactivity included
    // Addiction and inactivity are not part of base (wiki: the manager "cannot mitigate inactivity"); the manager
    // gets no bonus himself; no manager = no bonus. Anchored to Torn: staying in the same role under the same
    // manager returns exactly Torn's total (reported management included); anything Torn adds that isn't modelled
    // ("rest") passes through unchanged. The same constants and steps are in the Hub page (keep the two in step).
    // ---------------------------------------------------------------------
    const MG_T = 125, MG_K = 0.00239, MG_CAP = 30;
    // the company type's manager role: the position Torn marks with the "Manager" ability
    function mgRole() {
        const n = Object.keys(settings.positions || {}).find(p => /^manager$/i.test(String((settings.positions[p] || {}).ability || '')));
        return n && reqStatsFor(n).length ? n : null;
    }
    function mgBonus(base, M) {
        if (!(M > 0) || base === null || base === undefined) return 0;
        return Math.min(MG_CAP, Math.max(0, Math.ceil(MG_K * M * (MG_T - base))));
    }
    const mgEff = e => e.effectiveness || {};
    const mgFixed = e => (Number(mgEff(e).settled_in) || 0) + (Number(mgEff(e).merits) || 0) + (Number(mgEff(e).director_education) || 0);
    const mgDeb = e => (Number(mgEff(e).addiction) || 0) + (Number(mgEff(e).inactivity) || 0);
    // 0.16.0 NEW HIRE ESTIMATES (Dec 28 2026). User: "This user is showing 0 effectiveness, because they are a new
    // employee ... How can we estimate their effectiveness in the currently set role in this case? Include estimated
    // bonuses from management or other factors." then "1. Both 2. Yes, but show that there is an estimated value ...
    // Estimates are only there to fill in the blank data before its actually received." nhU = Torn hasn't reported
    // them yet (total 0, no part of the breakdown above 0). Their base = working stats from the equation (no Torn score
    // to anchor to) + settled-in (0, or full with the planning option) + the company's director education (nhEdu: the
    // most common value among reported employees); merits, addiction and inactivity unknown = 0; management by the rule.
    // Shown as "~58" with an "est." tag; Torn's real numbers replace it at the next update. The Hub records each
    // estimate next to Torn's first real numbers (collection log "New hire estimate"). Same rule on the Hub page.
    const nhU = e => { const f = mgEff(e); return !(Number(f.total) > 0) && !['working_stats', 'settled_in', 'merits', 'director_education', 'management'].some(k => Number(f[k]) > 0); };
    function nhEdu() { const c = {}; empList().forEach(e => { if (!nhU(e) && mgEff(e).director_education != null) { const v = mgEff(e).director_education; c[v] = (c[v] || 0) + 1; } }); return Number(Object.keys(c).sort((a, b) => c[b] - c[a])[0] || 0); }
    const mgRest = e => nhU(e) ? 0 : (Number(mgEff(e).total) || 0) - ((Number(mgEff(e).working_stats) || 0) + mgFixed(e) + (Number(mgEff(e).management) || 0) + mgDeb(e));
    // PLANNING OPTIONS (Dec 27 2026, user: "Include #6, 7, 8." / "Only 6,7,8." with "Both on"): used by Suggested roster
    // and Best manager (never by Current roster, Hiring's Day one or the Estimate check, which stay Torn's own figures).
    //   #6 clean  - ignore addiction and inactivity: they're temporary, and the manager's debuffs would understate the
    //               bonus he gives everyone (PAUL's -15 inactivity on 24 Dec)
    //   #7 settle - count everyone at the full 10 settled-in points (SETTLE_MAX, new hires reach it in 10 days); a
    //               higher base also means a smaller management bonus, so both are worked out
    // Stored as 'planOpts'. "Now" figures in those views use the same options, so the change shown is only the moves.
    // The same options are on the Hub page (localStorage tcd_plan_opts).
    function planOpts() { const o = store.get('planOpts', null) || {}; return { clean: o.clean !== false, settle: o.settle !== false }; }
    function planOptsBar() {
        const o = planOpts();
        return `<div class="tcd-seg" style="margin:0 0 8px;"><button type="button" class="tcd-btn ${o.clean ? '' : 'ghost'} tcd-popt" data-k="clean">${o.clean ? '✓ ' : ''}Ignore addiction &amp; inactivity</button><button type="button" class="tcd-btn ${o.settle ? '' : 'ghost'} tcd-popt" data-k="settle">${o.settle ? '✓ ' : ''}Full settled-in</button></div>`;
    }
    function wirePlanOpts(body) {
        body.querySelectorAll('.tcd-popt').forEach(b => b.addEventListener('click', () => { const o = planOpts(); o[b.dataset.k] = !o[b.dataset.k]; store.set('planOpts', o); render(); }));
    }
    const mgSettled = e => planOpts().settle ? Math.max(Number(mgEff(e).settled_in) || 0, SETTLE_MAX) : (Number(mgEff(e).settled_in) || 0);
    const mgDebP = e => planOpts().clean ? 0 : mgDeb(e);
    // base effectiveness in position pos: Torn's working-stats score plus the equation's difference between pos and the
    // current role; real = Torn's settled-in as it is (Estimate check, Hiring), otherwise the planning options apply
    function mgBaseIn(e, pos, real) {
        const tg = modelWs(e, pos); if (tg === null) return null;
        if (nhU(e)) return tg + (real ? 0 : mgSettled(e)) + nhEdu();   // new hire: the equation + settled-in + education
        const here = modelWs(e, e.position);
        return (here === null ? tg : (Number(mgEff(e).working_stats) || 0) + (tg - here))
            + (real ? (Number(mgEff(e).settled_in) || 0) : mgSettled(e)) + (Number(mgEff(e).merits) || 0) + (Number(mgEff(e).director_education) || 0);
    }
    // the manager who counts today: the employee in the manager role with the highest total ("Best one only").
    // M = his real total (anchor + Estimate check); Mp = his total under the planning options
    function mgNow() {
        const r = mgRole(); if (!r) return { M: 0, Mp: 0, who: null };
        let b = null;
        const tot = e => nhU(e) ? (mgBaseIn(e, r, true) || 0) : (Number(mgEff(e).total) || 0);   // a new manager: his estimate
        empList().forEach(e => { if (e.position === r && (!b || tot(e) > tot(b))) b = e; });
        const M = b ? tot(b) : 0, pr = b ? mgProj(b, r, 0, true, M) : null;
        return { M, Mp: pr ? pr.tot : M, who: b };
    }
    // projected total of employee e in position pos under a manager whose (planning) total is M (isMgr: e is that
    // manager). Torn's own management figure is kept when nothing that sets it changes: same role, M equal to the real
    // manager's real total (Mnow), same settled-in.
    function mgProj(e, pos, M, isMgr, Mnow) {
        const base = mgBaseIn(e, pos); if (base === null) return null;
        const r = mgRole();
        let b;
        if (isMgr || (r && pos === r)) b = 0;
        else if (!nhU(e) && pos === e.position && M === Mnow && mgSettled(e) === (Number(mgEff(e).settled_in) || 0)) b = Number(mgEff(e).management) || 0;
        else b = mgBonus(base, M);
        return { tot: base + b + mgDebP(e) + mgRest(e), base, mg: b };
    }
    // each employee's planning "now": their current role under today's manager, with the planning options
    function mgNowTot(e, n) {
        const pr = mgProj(e, e.position, n.Mp, !!(n.who && String(e.id) === String(n.who.id)), n.M);
        return pr || { tot: Number(mgEff(e).total) || 0, mg: Number(mgEff(e).management) || 0 };
    }
    // today's estimate for the whole staff against Torn's real figures (Best manager's Estimate check tile)
    function mgCheck() {
        const n = mgNow(), r = mgRole(); if (!r || !n.who) return null;
        let est = 0, rep = 0;
        empList().forEach(e => { if (String(e.id) === String(n.who.id) || e.position === r || nhU(e)) return; est += mgBonus(mgBaseIn(e, e.position, true), n.M); rep += Number(mgEff(e).management) || 0; });
        return { est, rep };
    }
    // a new hire's estimate as Torn would show it today (settled-in 0, today's manager): the Current roster's "~58"
    function nhReal(e) {
        const r = mgRole(), n = mgNow(), w = modelWs(e, e.position); if (w === null) return null;
        const edu = nhEdu(), base = w + edu, isM = !!(r && e.position === r), mg = isM ? 0 : mgBonus(base, n.M);
        return { tot: base + mg, ws: w, edu, mg, mgr: n.who ? (n.who.name || n.who.id) : null };
    }

    // Hungarian algorithm (maximisation via negation). cost[i][j] = value of worker i
    // in slot j. Returns array assign[i] = j (or -1).
    function hungarian(cost) {
        const n = cost.length, m = cost[0].length;
        const INF = 1e18;
        const N = Math.max(n, m);
        const a = [];
        for (let i = 0; i < N; i++) {
            a.push([]);
            for (let j = 0; j < N; j++) a[i].push(i < n && j < m ? -cost[i][j] : 0);
        }
        const u = new Array(N + 1).fill(0), v = new Array(N + 1).fill(0);
        const p = new Array(N + 1).fill(0), way = new Array(N + 1).fill(0);
        for (let i = 1; i <= N; i++) {
            p[0] = i; let j0 = 0;
            const minv = new Array(N + 1).fill(INF);
            const used = new Array(N + 1).fill(false);
            do {
                used[j0] = true;
                const i0 = p[j0]; let delta = INF, j1 = 0;
                for (let j = 1; j <= N; j++) if (!used[j]) {
                    const cur = a[i0 - 1][j - 1] - u[i0] - v[j];
                    if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
                    if (minv[j] < delta) { delta = minv[j]; j1 = j; }
                }
                for (let j = 0; j <= N; j++) {
                    if (used[j]) { u[p[j]] += delta; v[j] -= delta; }
                    else minv[j] -= delta;
                }
                j0 = j1;
            } while (p[j0] !== 0);
            do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
        }
        const assign = new Array(n).fill(-1);
        for (let j = 1; j <= N; j++) {
            const i = p[j] - 1;
            if (i >= 0 && i < n && j - 1 < m) assign[i] = j - 1;
        }
        return assign;
    }

    // Build the optimal roster under the current configuration.
    function buildSuggestedRoster() {
        const cfg = rosterPlanCfg();
        const emps = empList().filter(e => !cfg.excluded.includes(String(e.id)));
        const positions = Object.keys(settings.positions).filter(p => reqStatsFor(p).length);
        if (!emps.length || !positions.length) return null;

        // Expand roles into slots. If nothing has been configured yet, mirror the
        // current roster's shape so the first run is immediately meaningful.
        const anyConfigured = positions.some(p => Number(cfg.slots[p]) > 0);
        const slotList = [];
        positions.forEach(p => {
            let n = Number(cfg.slots[p]);
            if (!anyConfigured) n = empList().filter(e => e.position === p).length;
            n = Math.max(0, Math.min(50, n || 0));
            for (let i = 0; i < n; i++) slotList.push(p);
        });
        if (!slotList.length) return { rows: [], slotList: [], totalNow: 0, totalNew: 0, unassigned: [] };

        // Value matrix. Per-role priority weighting shapes the optimiser's objective;
        // displayed numbers remain raw effectiveness.
        // 0.15.0 MANAGEMENT: when the plan has a manager slot, every eligible employee is tried as the manager (their
        // total sets everyone's estimated bonus) and the rest are assigned around them by the Hungarian algorithm; the
        // best overall arrangement wins. Extra manager slots (2+) get no bonus and don't add to it ("Best one only").
        const mRole = mgRole(), mN = mgNow(), Mnow = mN.M, mi = mRole ? slotList.indexOf(mRole) : -1;
        const nowOf = {}; empList().forEach(e => { nowOf[String(e.id)] = mgNowTot(e, mN); });   // planning "now" (options applied)
        const wOf = pos => { const w = cfg.usePriority ? priorityWeight(pos) : 1; return (isNaN(w) || w <= 0) ? 1 : w; };
        const pinAdj = (e, pos, y) => { const pin = cfg.pins[String(e.id)]; return pin ? (pin === pos ? y + 1e6 : y - 1e6) : y; };
        // 0.15.0 ROLE PRIORITY = PROTECT HIGHER ROLES (Dec 27 2026). User: "Secretary is currently supposed to be a
        // higher priority than Mill Operator, however its suggesting that I switch my higher ranked Secretary over to
        // Mill Operator, because of the slight increase of effectiveness" -> chose "Protect higher roles", judged on
        // "Total effectiveness". Weights alone let a big enough gain lower down outweigh a loss higher up, so in
        // priority mode every role except the lowest-priority one in the plan gets a floor per seat: today's totals of
        // its current holders, strongest first (seat 1 = the best holder's total, seat 2 = the next...). A seat filled
        // below its floor is penalised (FLOOR_PEN), so only the lowest role gives ground; a forced role (pin, 1e6)
        // still wins. The weights still order the choices that pass. Same rule on the Hub page.
        const FLOOR_PEN = 1e4, fls = {};
        if (cfg.usePriority) {
            const used = rosterOrder().filter(p => slotList.includes(p)), low = used[used.length - 1];
            used.forEach(p => { if (p !== low) fls[p] = empList().filter(e => e.position === p).map(e => nowOf[String(e.id)].tot).sort((a, b) => b - a); });
        }
        const seatN = {}, slotFl = slotList.map(p => { const k = seatN[p] || 0; seatN[p] = k + 1; return fls[p] && k < fls[p].length ? fls[p][k] : null; });
        const flAdj = (j, tot, y) => (slotFl[j] !== null && tot < slotFl[j]) ? y - FLOOR_PEN : y;
        // without a manager role (or none in the plan): the old projection, management held as Torn reports it
        // (no manager role: M stays 0, so only Torn's own management figure ever counts)
        const projOf = (e, pos, M) => mgProj(e, pos, M, false, Mnow);
        function solve(cand) {
            const M = cand ? mgProj(cand, mRole, 0, true, Mnow).tot : 0;
            const others = cand ? emps.filter(e => e !== cand) : emps;
            const idx = slotList.map((p, k) => k).filter(k => !cand || k !== mi), slots = idx.map(k => slotList[k]);
            const out = { cand, M, score: 0, rows: [] };
            if (cand) { const pr = mgProj(cand, mRole, 0, true, Mnow); out.score += flAdj(mi, pr.tot, pinAdj(cand, mRole, pr.tot * wOf(mRole))); out.rows.push({ e: cand, to: mRole, pr }); }
            if (!others.length || !slots.length) { others.forEach(e => out.rows.push({ e, to: null, pr: null })); return out; }
            const value = [], rawVal = [];
            others.forEach(e => {
                const rowV = [], rowR = [];
                slots.forEach((pos, q) => {
                    let pr = projOf(e, pos, M); if (!pr) pr = { tot: 0, mg: 0 };
                    rowR.push(pr);
                    // With priority off, the objective is raw total effectiveness — the
                    // true optimum. With it on, roles higher up the list are weighted and protected (floors above).
                    rowV.push(flAdj(idx[q], pr.tot, pinAdj(e, pos, pr.tot * wOf(pos))));
                });
                value.push(rowV); rawVal.push(rowR);
            });
            const assign = hungarian(value);
            others.forEach((e, i) => { const j = assign[i];
                if (j >= 0) { out.score += value[i][j]; out.rows.push({ e, to: slots[j], pr: rawVal[i][j] }); }
                else out.rows.push({ e, to: null, pr: null }); });
            return out;
        }
        let best = null;
        if (mi >= 0) {
            const pinned = emps.filter(e => cfg.pins[String(e.id)] === mRole);
            const pool = (pinned.length ? pinned : emps.filter(e => !cfg.pins[String(e.id)])).filter(e => mgBaseIn(e, mRole) !== null);
            pool.forEach(e => { const o = solve(e); if (!best || o.score > best.score) best = o; });
        }
        if (!best) best = solve(null);
        const byId = {}; best.rows.forEach(x => { byId[String(x.e.id)] = x; });
        const rows = emps.map(e => {
            const x = byId[String(e.id)] || { to: null, pr: null };
            const nt = nowOf[String(e.id)], nowEff = nt.tot;
            const newEff = x.pr ? x.pr.tot : null;
            return {
                id: e.id, name: e.name || e.id, from: e.position || '—', to: x.to,
                nowEff, newEff, delta: (newEff === null ? null : newEff - nowEff),
                pinned: !!cfg.pins[String(e.id)],
                mgNow: nt.mg, mgNew: x.pr ? x.pr.mg : null,
            };
        });
        const totalNow = rows.reduce((t, r) => t + (r.nowEff || 0), 0);
        const totalNew = rows.reduce((t, r) => t + (r.newEff === null ? 0 : r.newEff), 0);
        const mgInfo = mRole ? { role: mRole, now: rows.reduce((t, r) => t + r.mgNow, 0), next: rows.reduce((t, r) => t + (r.mgNew || 0), 0),
            who: best.cand ? (best.cand.name || best.cand.id) : null, slots: slotList.filter(p => p === mRole).length } : null;
        return { rows, slotList, totalNow, totalNew, unassigned: rows.filter(r => !r.to).map(r => r.name), mg: mgInfo };
    }

    // Settle-in: employees gain 1 effectiveness point per day in the company, to a
    // maximum of 10 (reached after 10 days). Lets us separate "genuinely weak" from
    // "new hire still ramping up", and project their effectiveness once settled.
    const SETTLE_MAX = 10;
    function settleInfo(emp) {
        const eff = emp.effectiveness || {};
        const reported = Number(eff.settled_in);
        const days = Number(emp.days_in_company);
        const current = !isNaN(reported) ? reported
            : (!isNaN(days) ? Math.max(0, Math.min(SETTLE_MAX, Math.floor(days))) : null);
        if (current === null) return null;
        const pending = Math.max(0, SETTLE_MAX - current);
        return { current, pending, daysLeft: pending, settled: pending === 0,
            projectedTotal: (Number(eff.total) || 0) + pending };
    }

    // Best position for an employee by projected TOTAL effectiveness. The
    // position-independent components (settle, merits, edu, addiction, etc.) are held
    // constant; only the working-stats component is re-evaluated per position.
    // 0.15.0 MANAGEMENT (user: "Better-role suggestions" counted): the projection includes the estimated management
    // bonus under today's manager. Moves into or out of the manager role change everyone's bonus, so they're left to
    // Roster > Best manager: the manager role isn't offered here and the current manager gets no suggestion.
    function bestPositionFor(emp) {
        const eff = emp.effectiveness || {};
        const mR = mgRole(), mN = mR ? mgNow() : null;
        const curTotal = mR ? mgNowTot(emp, mN).tot : (eff.total ?? 0);   // planning "now" (options applied)
        if (mR && emp.position === mR) return null;
        let best = null;
        Object.keys(settings.positions).forEach(pos => {
            const rs = reqStatsFor(pos); if (!rs.length) return;
            if (mR && pos === mR) return;
            // Anchored to Torn's reported total (see effInPosition) so the model's
            // residual error cancels and the current role scores exactly curTotal.
            const pr = mR ? mgProj(emp, pos, mN.Mp, false, mN.M) : null;
            const total = mR ? (pr ? pr.tot : null) : effInPosition(emp, pos);
            if (total === null) return;
            if (!best || total > best.total) best = { pos, total: Math.round(total) };
        });
        return best ? { best, curTotal } : null;
    }

    // Which role should this employee TRAIN in to maximise the working-stats
    // effectiveness they'll have back in their home role? Trained stats are permanent,
    // so we simulate N trains in each candidate role (primary stat +50/train, secondary
    // +25/train), then score the resulting stats against the HOME role's requirements.
    function bestTrainingRole(emp, trains) {
        const home = emp.position;
        const homeReqs = reqStatsFor(home);
        if (!homeReqs.length) return null;
        const n = Number(trains) || 0;
        const baseStats = {
            man: Number(emp.manual_labor) || 0,
            int: Number(emp.intelligence) || 0,
            end: Number(emp.endurance) || 0,
        };
        // Rank on UNROUNDED effectiveness so a fractional advantage isn't floored away
        // (this keeps the pick consistent with the priority list's Training position).
        const effInHome = stats => homeReqs.reduce((t, r) => t + effPerStat(stats[r.stat], r.req), 0);
        const trainInto = reqs => {
            const s = Object.assign({}, baseStats);
            reqs.forEach((r, i) => { s[r.stat] += (i === 0 ? TRAIN_PRIMARY : i === 1 ? TRAIN_SECONDARY : 0) * n; });
            return s;
        };
        const noTrain = effInHome(baseStats);
        const homeTrainEff = effInHome(trainInto(homeReqs));
        const belowReq_ = homeReqs.some(r => belowReq(baseStats[r.stat], r.req));
        const ranking = Object.keys(settings.positions).map(pos => {
            const rs = reqStatsFor(pos); if (!rs.length) return null;
            const t2r = trainsToMeetHomeReqs(emp, home, pos);
            return {
                pos, eff: effInHome(trainInto(rs)),
                trainsToReqs: t2r ? t2r.trains : Infinity,
                primary: rs[0].stat, secondary: rs[1] ? rs[1].stat : null,
                isHome: pos === home,
            };
        }).filter(Boolean).sort((a, b) => {
            // While any home requirement is unmet, the best role is the one that MEETS
            // all requirements in the fewest trains (ties broken by effectiveness).
            // Once everything's met, rank purely by effectiveness.
            if (belowReq_ && a.trainsToReqs !== b.trainsToReqs) return a.trainsToReqs - b.trainsToReqs;
            return b.eff - a.eff;
        });
        return { home, noTrain, homeTrainEff, belowReq: belowReq_, ranking, best: ranking[0] || null };
    }

    // Trains required for an employee to meet their HOME role's stat requirements,
    // if they train in `trainingPos` (which decides which stat gets +50 vs +25). Each
    // train advances both stats at once, so the total is the max across home-required
    // stats. Returns Infinity if the training role can't raise a still-deficient stat.
    // 0.16.3 BOOSTED CAP (Dec 31 2026). User: "Use the boosted cap, like TornW3B when determining trains remaining for
    // the Company Director script and HUB." A required stat counts as reached once stat x wsBonusM() (the 20% HR
    // Management bonus, when verified) is at the requirement - the point where that stat's part of the equation hits
    // its 45 cap. So the target base stat is ceil(req / m): Sales Executive 83,000 Int with x1.2 -> 69,167, and an
    // employee at 69,093 is 2 trains (+50 each) away, as TornW3B shows. The "below requirements" flag itself still
    // uses Torn's base requirement and the reported stat (user, Dec 22) - only the trains-remaining count changed.
    function trainsToMeetHomeReqs(emp, homePos, trainingPos) {
        const homeReqs = reqStatsFor(homePos);
        if (!homeReqs.length) return null;
        const m = wsBonusM(), target = req => Math.ceil(req / m - 1e-9);
        const tReqs = reqStatsFor(trainingPos || homePos);
        const gainOf = stat => (tReqs[0] && stat === tReqs[0].stat) ? TRAIN_PRIMARY
            : (tReqs[1] && stat === tReqs[1].stat) ? TRAIN_SECONDARY : 0;
        let maxTrains = 0, reachable = true;
        const parts = homeReqs.map(r => {
            const sv = Number(emp[STAT_FIELD[r.stat]] || 0);
            const deficit = Math.max(0, target(r.req) - sv);   // 0.16.3: to the boosted cap
            if (deficit === 0) return { stat: r.stat, trains: 0, met: true };
            const g = gainOf(r.stat);
            if (g === 0) { reachable = false; return { stat: r.stat, trains: Infinity, met: false }; }
            const t = Math.ceil(deficit / g);
            if (t > maxTrains) maxTrains = t;
            return { stat: r.stat, trains: t, met: false };
        });
        return { trains: reachable ? maxTrains : Infinity, reachable, parts };
    }

    // ---------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------
    const fmt = n => (n === null || n === undefined || isNaN(n)) ? '—' : Number(n).toLocaleString('en-US');
    const money = n => (n === null || n === undefined || isNaN(n)) ? '—' : '$' + Number(n).toLocaleString('en-US');
    function effColor(t) { return t >= 60 ? '#4ade80' : t >= 40 ? '#fbbf24' : '#f87171'; }
    function ago(ts) {
        if (!ts) return '—';
        const s = Math.floor(Date.now() / 1000) - ts;
        if (s < 60) return s + 's'; if (s < 3600) return Math.floor(s/60)+'m';
        if (s < 86400) return Math.floor(s/3600)+'h'; return Math.floor(s/86400)+'d';
    }
    function empList() {
        const emps = (state.data && state.data.employees) || {};
        return Object.keys(emps).map(id => Object.assign({ id }, emps[id]));
    }
    function escapeHTML(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
    function escapeAttr(s){return escapeHTML(s).replace(/"/g,'&quot;');}

    // ---------------------------------------------------------------------
    // Styles — text colors forced with !important so Torn's site CSS
    // can't override them into unreadable dark-on-dark.
    // ---------------------------------------------------------------------
    const CSS = `
    /* Launcher — suite FAB standard, shared with the other scripts in the suite so the
       Torn Dock strip reads as one set: 52px circle (46px on mobile/coarse pointers),
       vertical gradient body, GRAY glyph at rest (#9aa0a8), amber (#FFB454) + glow only
       on hover. The old build used a 38px rounded square with a permanent amber border,
       which stood out against every other icon on the Dock.
       The hover label is drawn from data-dock-label via ::after, so the Dock label and
       the standalone hover label are a single source of truth. */
    #tcd-launcher{position:fixed;z-index:2147483000;width:52px;height:52px;border-radius:50%;
        display:flex;align-items:center;justify-content:center;box-sizing:border-box;
        background:linear-gradient(180deg,#2a2f38,#1b1e24) !important;border:1px solid #33373f;
        color:#9aa0a8 !important;cursor:pointer;touch-action:none;user-select:none;-webkit-user-select:none;
        -webkit-touch-callout:none;box-shadow:0 3px 10px rgba(0,0,0,.45);transition:box-shadow .15s,color .15s;}
    #tcd-launcher svg{width:26px;height:26px;pointer-events:none;}
    #tcd-launcher:hover{color:#FFB454 !important;box-shadow:0 0 12px rgba(255,180,84,.6);}
    #tcd-launcher::after{content:attr(data-dock-label);position:absolute;right:calc(100% + 8px);top:50%;
        transform:translateY(-50%);white-space:nowrap;padding:3px 7px;border-radius:5px;
        background:#1b1e24;border:1px solid #33373f;color:#eaeaea;font:11px Arial,sans-serif;
        opacity:0;pointer-events:none;transition:opacity .15s;}
    #tcd-launcher:hover::after{opacity:1;}
    @media (max-width:600px), (pointer:coarse){ #tcd-launcher{width:46px;height:46px;} #tcd-launcher svg{width:23px;height:23px;} }

    #tcd-panel,#tcd-panel *{box-sizing:border-box;}
    #tcd-panel{position:fixed;z-index:2147483000;width:820px;max-width:calc(100vw - 16px);
        background:#17171b !important;color:#e8e8ea !important;border:1px solid #34343c;border-radius:12px;
        box-shadow:0 10px 40px rgba(0,0,0,.6);font:13px system-ui,sans-serif !important;overflow:hidden;
        display:flex;flex-direction:column;max-height:calc(100vh - 24px);}
    #tcd-panel *{color:#e8e8ea;}
    #tcd-head{display:flex;align-items:center;gap:8px;padding:9px 11px;background:#0e0e12 !important;
        border-bottom:1px solid #34343c;cursor:grab;touch-action:none;}
    #tcd-head.grabbing{cursor:grabbing;}
    #tcd-head .tcd-title{color:#f0a020 !important;font-weight:700;letter-spacing:.3px;}
    #tcd-head .tcd-sub{color:#9a9aa4 !important;font-size:11px;margin-left:auto;}
    #tcd-head .tcd-x{margin-left:6px;cursor:pointer;color:#c8c8d0 !important;border:1px solid #34343c;border-radius:6px;
        width:26px;height:26px;display:inline-flex;align-items:center;justify-content:center;font-size:16px;flex:none;}
    #tcd-head .tcd-x svg{pointer-events:none;}
    @media (pointer:coarse){#tcd-head .tcd-x{width:34px;height:34px;}}
    #tcd-head .tcd-x:hover{color:#f0a020 !important;border-color:#f0a020;}

    /* v1.88.0: tabs are an even grid of pills (was a ragged wrapping row). auto-fit
       with a 64px minimum gives one row of nine on a desktop-width panel and rows of
       five in Torn PDA. Drag-to-reorder is unchanged. */
    #tcd-tabs{display:grid;grid-template-columns:repeat(auto-fit,minmax(64px,1fr));gap:4px;padding:6px 8px;
        background:#0e0e12 !important;border-bottom:1px solid #2a2a31;}
    #tcd-tabs button{background:#1d1d23 !important;border:none;color:#c8c8d0 !important;padding:0 4px;min-height:30px;
        border-radius:6px;cursor:pointer;font:600 12px system-ui !important;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    #tcd-tabs button:active{cursor:grabbing;}
    #tcd-tabs button:hover{color:#ffffff !important;}
    #tcd-tabs button.active,#tcd-tabs button.active:hover{color:#141418 !important;background:#f0a020 !important;font-weight:700 !important;}
    @media (pointer:coarse){#tcd-tabs button{min-height:34px;font-size:11.5px !important;}}

    /* Update-available bar: sits between the tab strip and the body, so it's visible
       whichever tab is open. Hidden (display:none) whenever there's nothing to say. */
    #tcd-upd{display:none;align-items:center;gap:8px;padding:6px 11px;background:#2a2008 !important;
        border-top:1px solid #4a3a10;border-bottom:1px solid #4a3a10;font-size:11.5px;}
    #tcd-upd .tcd-upd-txt{color:#f0c060 !important;flex:1;}
    #tcd-upd .tcd-upd-go{color:#1b1b1f !important;background:#f0a020;border-radius:5px;padding:2px 9px;
        font-weight:700;text-decoration:none;white-space:nowrap;}
    #tcd-upd .tcd-upd-go:hover{background:#ffb84d;}
    #tcd-upd .tcd-upd-x{color:#9a8a60 !important;cursor:pointer;padding:0 3px;font-size:14px;line-height:1;}
    #tcd-upd .tcd-upd-x:hover{color:#f0c060 !important;}

    /* TCD 0.1.0: Hub bars under the tab strip, on every tab. Red = the Hub's collection warning; amber = this panel is
       showing the device's saved copy because the Hub couldn't be reached (and why). */
    #tcd-hubbar:empty{display:none;}
    .tcd-hb{display:flex;gap:8px;align-items:flex-start;padding:7px 11px;font-size:11.5px;line-height:1.4;}
    .tcd-hb b{display:block;}
    .tcd-hb.red{background:#2a1416 !important;border-bottom:1px solid #f87171;}
    .tcd-hb.red b{color:#f87171 !important;}
    .tcd-hb.amber{background:#2a2210 !important;border-bottom:1px solid #f0c060;}
    .tcd-hb.amber b{color:#f0c060 !important;}
    .tcd-hb.blue{background:#121c2c !important;border-bottom:1px solid #8ab4f8;}
    .tcd-hb.blue b{color:#8ab4f8 !important;}
    .tcd-hb svg{flex:none;margin-top:1px;}
    .tcd-hb{flex-direction:row !important;flex-wrap:nowrap !important;}
    .tcd-hb > div{flex:1 1 auto;}
    .tcd-hb .tcd-btn{margin-left:auto;flex:none;width:auto !important;align-self:center;}
    #tcd-head .tcd-sub{text-align:right;line-height:1.3;}
    #tcd-head .tcd-sub.amber{color:#f0c060 !important;}
    #tcd-head .tcd-x.off{opacity:.45;cursor:default;}
    .tcd-veil{position:absolute;inset:0;background:rgba(0,0,0,.7) !important;display:flex;align-items:flex-start;justify-content:center;
        padding:14px;z-index:5;overflow:auto;}
    .tcd-dlg{width:100%;max-width:440px;background:#17171b !important;border:1px solid #34343c;border-radius:12px;padding:14px;box-sizing:border-box;}
    .tcd-dlg-list{margin:4px 0 6px;padding-left:18px;font-size:12px;line-height:1.45;}
    .tcd-opt{display:flex;gap:10px;align-items:flex-start;padding:9px;border:1px solid #34343c;border-radius:9px;background:#0e0e12 !important;margin-top:6px;cursor:pointer;font-size:12px;}
    .tcd-opt input{margin-top:3px;flex:none;}
    .tcd-kv{background:#0e0e12 !important;border:1px solid #2a2a31;border-radius:9px;margin-bottom:10px;}
    .tcd-kv > div{display:grid;grid-template-columns:110px minmax(0,1fr);gap:10px;padding:7px 10px;font-size:11.5px;line-height:1.4;}
    .tcd-kv > div + div{border-top:1px solid #2a2a31;}
    .tcd-kv > div > span:first-child{color:#a6a6b0 !important;}
    .tcd-tag{font-size:10px;font-weight:700;padding:1px 6px;border-radius:4px;background:#1f2a3a;color:#8ab4f8 !important;margin-left:6px;}

    /* History: a day with no snapshot. Muted and non-interactive — it marks a gap
       rather than offering anything to open. */
    #tcd-body tr.tcd-hist-gap td{color:#6a6a74 !important;font-style:italic;background:#141418 !important;}

    #tcd-body{padding:12px;overflow:auto;color:#e8e8ea !important;}
    #tcd-body::-webkit-scrollbar{width:9px;}
    #tcd-body::-webkit-scrollbar-thumb{background:#34343c;border-radius:6px;}

    .tcd-tbl{width:100%;border-collapse:collapse;font-size:12px;color:#e8e8ea !important;}
    .tcd-tbl th,.tcd-tbl td{padding:5px 7px;text-align:left;border-bottom:1px solid #2a2a31;white-space:nowrap;color:#e8e8ea !important;}
    .tcd-tbl th{color:#a6a6b0 !important;font-weight:600;cursor:pointer;background:#17171b !important;}
    .tcd-tbl th:hover{color:#f0a020 !important;}
    .tcd-tbl td.num,.tcd-tbl th.num{text-align:right;}
    /* Zebra striping — applied to body rows only so sticky headers stay clean.
       Inline row backgrounds (selection, week headers) still win via specificity. */
    .tcd-tbl tbody tr:nth-child(even) td{background:#1c1c22;}
    .tcd-tbl tbody tr:nth-child(odd) td{background:transparent;}
    .tcd-tbl tbody tr:hover td{background:#26262f;}
    .tcd-tbl tbody tr.tcd-sel td{background:#2a2a36 !important;}
    .tcd-tbl tbody tr.tcd-weekhdr td{background:#191922 !important;}
    .tcd-tbl tbody tr.tcd-weekhdr.tcd-sel td{background:#24242f !important;}
    .tcd-tbl tbody tr.tcd-dim td{opacity:.5;}

    .tcd-cards{display:grid;grid-template-columns:1fr 1fr;gap:8px;}
    .tcd-card{background:#0e0e12 !important;border:1px solid #2a2a31;border-radius:9px;padding:10px 12px;}
    .tcd-card .k{color:#a6a6b0 !important;font-size:11px;}
    .tcd-card .v{color:#f4f4f6 !important;font-size:16px;font-weight:700;margin-top:2px;}
    .tcd-card .v.amber{color:#f0a020 !important;}
    .tcd-card .v.good{color:#4ade80 !important;}
    .tcd-card .v.bad{color:#f87171 !important;}

    .tcd-input,.tcd-select{background:#0e0e12 !important;border:1px solid #3a3a44;color:#f4f4f6 !important;
        border-radius:7px;padding:6px 8px;font:12px system-ui !important;width:100%;}
    .tcd-input::placeholder{color:#8a8a94 !important;}
    .tcd-input:focus,.tcd-select:focus{outline:none;border-color:#f0a020;}
    .tcd-select option{background:#17171b !important;color:#f4f4f6 !important;}
    .tcd-btn{background:#f0a020 !important;color:#141418 !important;border:none;border-radius:7px;padding:7px 12px;
        font:700 12px system-ui !important;cursor:pointer;}
    .tcd-btn:hover{filter:brightness(1.08);}
    /* Hiring: the Check button greys out when nobody in the pool is unchecked. */
    #tcd-hire-check:disabled{opacity:.45;cursor:default;filter:none;}
    /* Hiring — Scout pool cards (v1.86.0). One card per player; the grid fits as many
       ~290px columns as the panel is wide, so Torn PDA gets one column and a desktop
       panel two or more. Touch sizes grow under (pointer:coarse). */
    .tcd-hbar{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:6px;}
    .tcd-hbar .tcd-btn{flex:1 1 130px;min-height:32px;}
    .tcd-hbar.tools .tcd-btn{flex:0 0 auto;}
    .tcd-hsort{display:flex;align-items:center;gap:6px;font-size:11.5px;color:#a6a6b0 !important;}
    .tcd-hsort .tcd-select{width:auto;min-height:32px;padding:4px 6px;}
    .tcd-hauto{display:flex;align-items:center;gap:8px;font-size:11.5px;color:#e8e8ea !important;margin:0 0 6px;cursor:pointer;}
    .tcd-hauto input,.tcd-hc-foot input[type=checkbox]{width:16px;height:16px;margin:0;accent-color:#f0a020;flex:none;}
    .tcd-hgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(290px,100%),1fr));gap:8px;align-items:start;}
    .tcd-hcard{background:#0e0e12 !important;border:1px solid #2a2a31;border-radius:9px;padding:9px;display:flex;flex-direction:column;gap:7px;min-width:0;}
    .tcd-hc-top{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}
    .tcd-hc-name{flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .tcd-hc-name a{color:#f4f4f6 !important;font-weight:700;font-size:13.5px;text-decoration:none;}
    .tcd-hc-name a:hover{color:#f0a020 !important;}
    .tcd-hc-id,.tcd-hc-dim{color:#a6a6b0 !important;font-size:10.5px;}
    .tcd-hbadge{font-size:10.5px;font-weight:700;padding:2px 7px;border-radius:5px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-decoration:none;}
    .tcd-hbadge.none{background:#12351f !important;color:#7ee0a0 !important;}
    .tcd-hbadge.city{background:#3a2a10 !important;color:#f0c060 !important;}
    .tcd-hbadge.emp{background:#24242b !important;color:#c8c8d0 !important;}
    .tcd-hbadge.todo{border:1px solid #4a4a56;color:#a6a6b0 !important;}
    .tcd-hbadge.err{background:#3a1414 !important;color:#f89a9a !important;}
    a.tcd-hbadge:hover{color:#f0a020 !important;}
    .tcd-hc3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;}
    .tcd-hcell{background:#17171b !important;border-radius:6px;padding:4px 8px;min-width:0;}
    .tcd-hcell .k{font-size:10px;color:#a6a6b0 !important;}
    .tcd-hcell .v{font-size:12.5px;font-weight:600;color:#e8e8ea !important;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .tcd-hws{display:flex;flex-direction:column;gap:3px;font-size:10px;color:#a6a6b0 !important;min-width:0;}
    .tcd-hws input{height:32px;box-sizing:border-box;text-align:right;padding:0 8px;font-size:12.5px !important;}
    .tcd-hc-best{font-size:11.5px;color:#e8e8ea !important;}
    .tcd-hc-foot{display:flex;align-items:center;gap:6px;border-top:1px solid #2a2a31;padding-top:7px;}
    .tcd-hc-foot.plain{border-top:none;padding-top:0;}
    .tcd-hc-foot .tcd-btn{flex:none;}
    .tcd-hc-foot label{display:flex;align-items:center;gap:7px;font-size:11.5px;color:#e8e8ea !important;cursor:pointer;}
    .tcd-hic{width:30px;height:30px;display:inline-flex;align-items:center;justify-content:center;border:1px solid #34343c;border-radius:6px;
        background:transparent !important;color:#a6a6b0 !important;padding:0;cursor:pointer;flex:none;font-size:11px;}
    .tcd-hic:hover{border-color:#f0a020;color:#f0a020 !important;}
    @media (pointer:coarse){
        .tcd-hbar .tcd-btn,.tcd-hsort .tcd-select{min-height:38px;}
        .tcd-hws input{height:38px;font-size:13px !important;}
        .tcd-hic{width:36px;height:36px;}
        .tcd-hc-foot label,.tcd-hauto{min-height:36px;}
        .tcd-hauto input,.tcd-hc-foot input[type=checkbox]{width:18px;height:18px;}
    }
    /* ---- v1.88.0 UI overhaul: shared pieces for the redesigned tabs (Advisor, Roster) ----
       .tcd-narrow is set on the panel when it is narrower than NARROW_W (see buildPanel).
       Summary tiles: many tabs set a 4-column grid inline, which ran off the right edge
       in Torn PDA. In a narrow panel every tile grid is forced to 2 columns; the
       redesigned tabs opt into 3 with .tcd-t3. A .wide tile takes a full row there. */
    #tcd-panel.tcd-narrow .tcd-cards{grid-template-columns:repeat(2,minmax(0,1fr)) !important;gap:6px;}
    #tcd-panel.tcd-narrow .tcd-cards.tcd-t3{grid-template-columns:repeat(3,minmax(0,1fr)) !important;}
    #tcd-panel.tcd-narrow .tcd-card{padding:6px 9px;min-width:0;}
    #tcd-panel.tcd-narrow .tcd-card .k{font-size:10px;}
    .tcd-adv-tiles{grid-template-columns:repeat(8,minmax(0,1fr)) !important;}
    .tcd-card.wide{grid-column:span 2;}
    /* .wide-n = full row in a narrow panel only (an ordinary tile when wide). */
    #tcd-panel.tcd-narrow .tcd-card.wide,#tcd-panel.tcd-narrow .tcd-card.wide-n{grid-column:1 / -1;display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;}
    #tcd-panel.tcd-narrow .tcd-card.wide .v,#tcd-panel.tcd-narrow .tcd-card.wide-n .v{margin-top:0;}
    #tcd-panel.tcd-narrow .tcd-card.wide .k:last-child,#tcd-panel.tcd-narrow .tcd-card.wide-n .k:last-child{margin-left:auto;margin-top:0 !important;}
    /* Joined two-way switch (Current / Suggested roster, optimisation mode). */
    .tcd-seg{display:inline-grid;grid-auto-flow:column;grid-auto-columns:1fr;border:1px solid #f0a020;border-radius:8px;overflow:hidden;margin-bottom:8px;}
    .tcd-seg .tcd-btn{border-radius:0;border:none !important;min-height:30px;white-space:nowrap;}
    #tcd-panel.tcd-narrow .tcd-seg{display:grid;}
    #tcd-panel.tcd-narrow .tcd-seg .tcd-btn{white-space:normal;padding:4px 6px;font-size:11.5px !important;}
    @media (pointer:coarse){.tcd-seg .tcd-btn{min-height:36px;}}
    /* Two-column split on the Suggested roster; one column when narrow. */
    .tcd-sug-split{display:grid;grid-template-columns:1fr 1fr;gap:14px;align-items:start;}
    #tcd-panel.tcd-narrow .tcd-sug-split,#tcd-panel.tcd-narrow .tcd-adv-split{grid-template-columns:1fr;}
    /* Employee cards reuse the Scout pool card classes (.tcd-hcard, .tcd-hcell, .tcd-hc3). */
    .tcd-hc4{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:5px;}
    .tcd-hc-eff{text-align:right;flex:none;}
    .tcd-hc-eff .k{font-size:9.5px;color:#a6a6b0 !important;}
    .tcd-hc-eff .n{font-size:18px;font-weight:700;line-height:1;}
    .tcd-hsortbar{display:flex;align-items:center;justify-content:flex-end;gap:6px;margin:0 0 6px;}
    .tcd-hlist{background:#0e0e12 !important;border:1px solid #2a2a31;border-radius:9px;}
    .tcd-hrow{display:flex;align-items:center;gap:8px;padding:8px 9px;}
    .tcd-hrow + .tcd-hrow{border-top:1px solid #2a2a31;}
    .tcd-hcard.tot{border-color:#f0a020;}
    .tcd-slot{-moz-appearance:textfield;}
    .tcd-slot::-webkit-outer-spin-button,.tcd-slot::-webkit-inner-spin-button{-webkit-appearance:none;margin:0;}
    #tcd-panel.light .tcd-hlist{background:#f6f6f9 !important;border-color:#e2e2e6;}
    #tcd-panel.light .tcd-hrow + .tcd-hrow{border-color:#e2e2e6;}
    #tcd-panel.light .tcd-hc-eff .k{color:#666 !important;}

    /* ---- v1.89.0: overhaul applied to every tab ----
       Generic table cards (tcdCardTables) and narrow-panel fixes for rows of controls. */
    .tcd-tcards{margin-bottom:8px;}
    .tcd-tc-title{font-size:13px;font-weight:700;color:#f4f4f6 !important;min-width:0;overflow-wrap:anywhere;}
    .tcd-tc-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:5px;}
    .tcd-tc-grid.c4{grid-template-columns:repeat(4,minmax(0,1fr));}
    .tcd-tc-grid.c2{grid-template-columns:repeat(2,minmax(0,1fr));}
    .tcd-tc-grid.c1{grid-template-columns:minmax(0,1fr);}
    .tcd-tc-grid .tcd-hcell.ctl{grid-column:1 / -1;}
    .tcd-tc-v{font-size:12px;font-weight:600;color:#e8e8ea !important;min-width:0;overflow-wrap:anywhere;line-height:1.35;}
    .tcd-tc-v .tcd-input,.tcd-tc-v .tcd-select{max-width:100%;}
    .tcd-hcard.tcd-sel{border-color:#f0a020;}
    .tcd-hcard.tcd-dim{opacity:.5;}
    .tcd-tblscroll{overflow-x:auto;-webkit-overflow-scrolling:touch;max-width:100%;margin-bottom:6px;}
    /* Narrow panel: rows of buttons / inputs wrap instead of pushing the tab sideways,
       and no control may be wider than the panel. */
    #tcd-panel.tcd-narrow #tcd-body{overflow-x:hidden;}
    #tcd-panel.tcd-narrow .tcd-row{flex-wrap:wrap;}
    #tcd-panel.tcd-narrow .tcd-input,#tcd-panel.tcd-narrow .tcd-select{max-width:100%;min-width:0 !important;}
    #tcd-panel.tcd-narrow svg{max-width:100%;}
    @media (pointer:coarse){
        #tcd-panel .tcd-btn{min-height:34px;}
        #tcd-panel .tcd-input,#tcd-panel .tcd-select{min-height:34px;}
    }
    #tcd-panel.light .tcd-tc-title,#tcd-panel.light .tcd-tc-v{color:#1a1a1a !important;}

    /* Hiring — Filters and Message folds (v1.87.0) */
    .tcd-hfold{background:#0e0e12 !important;border:1px solid #2a2a31;border-radius:9px;padding:9px;margin-bottom:6px;display:flex;flex-direction:column;gap:7px;}
    .tcd-hf-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;}
    .tcd-hf-wrap{flex:1 1 0;min-width:0;display:flex;flex-wrap:wrap;gap:6px 10px;}
    .tcd-hf-k{flex:0 0 62px;font-size:11px;font-weight:700;color:#a6a6b0 !important;}
    .tcd-hchip,.tcd-hf-n{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:#e8e8ea !important;cursor:pointer;}
    .tcd-hchip input{width:16px;height:16px;margin:0;accent-color:#f0a020;flex:none;}
    .tcd-hf-n .tcd-input{width:58px;height:30px;box-sizing:border-box;text-align:right;padding:0 6px;}
    .tcd-hf-row .tcd-btn{flex:0 0 auto;}
    #tcd-hf-clear:disabled{opacity:.45;cursor:default;filter:none;}
    .tcd-hf-fld{display:flex;flex-direction:column;gap:3px;font-size:10.5px;color:#a6a6b0 !important;}
    .tcd-hf-fld textarea{resize:vertical;min-height:96px;line-height:1.45;}
    @media (pointer:coarse){
        .tcd-hchip,.tcd-hf-n{min-height:34px;}
        .tcd-hchip input{width:18px;height:18px;}
        .tcd-hf-n .tcd-input{height:36px;}
    }
    #tcd-panel.light .tcd-hfold{background:#f6f6f9 !important;border-color:#e2e2e6;}
    #tcd-panel.light .tcd-hchip,#tcd-panel.light .tcd-hf-n{color:#1a1a1a !important;}
    #tcd-panel.light .tcd-hf-k,#tcd-panel.light .tcd-hf-fld{color:#666 !important;}
    #tcd-panel.light .tcd-hcard{background:#f6f6f9 !important;border-color:#e2e2e6;}
    #tcd-panel.light .tcd-hcell{background:#eaeaf0 !important;}
    #tcd-panel.light .tcd-hc-name a,#tcd-panel.light .tcd-hcell .v,#tcd-panel.light .tcd-hc-best,#tcd-panel.light .tcd-hc-foot label,#tcd-panel.light .tcd-hauto{color:#1a1a1a !important;}
    #tcd-panel.light .tcd-hc-id,#tcd-panel.light .tcd-hc-dim,#tcd-panel.light .tcd-hcell .k,#tcd-panel.light .tcd-hws,#tcd-panel.light .tcd-hsort{color:#666 !important;}
    #tcd-panel.light .tcd-hc-foot{border-color:#e2e2e6;}
    .tcd-btn.ghost{background:transparent !important;color:#f0a020 !important;border:1px solid #f0a020;}
    .tcd-btn.danger{background:transparent !important;color:#f87171 !important;border:1px solid #f87171;}

    .tcd-note{color:#b0b0ba !important;font-size:11px;line-height:1.5;}
    .tcd-tbl a:hover{color:#f0a020 !important;}
    .tcd-note code{color:#f0c060 !important;background:#0e0e12;padding:1px 4px;border-radius:4px;}
    .tcd-row{display:flex;gap:8px;align-items:center;margin-bottom:8px;}
    .tcd-h{font-weight:700;color:#f0a020 !important;margin:14px 0 6px;font-size:12px;}
    .tcd-flag{display:inline-block;padding:1px 6px;border-radius:5px;font-size:10px;font-weight:700;margin-left:6px;}
    /* 0.9.0 Stock tab: chart legend swatches and the alert settings rows */
    .tcd-sw{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:4px;vertical-align:-1px;}
    .tcd-chk{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12.5px;color:#e8e8ea !important;}
    .tcd-chk input[type=checkbox]{width:16px;height:16px;margin:0;accent-color:#f0a020;flex:0 0 auto;}
    .tcd-flag.warn{background:#3a2a10 !important;color:#f0c060 !important;}
    .tcd-flag.bad{background:#3a1414 !important;color:#f89a9a !important;}
    .tcd-flag.ok{background:#12351f !important;color:#7ee0a0 !important;}
    .tcd-empty{color:#b0b0ba !important;text-align:center;padding:24px 0;}
    .tcd-spin{display:inline-block;width:14px;height:14px;border:2px solid #34343c;border-top-color:#f0a020;
        border-radius:50%;animation:tcdspin .7s linear infinite;vertical-align:-2px;margin-right:6px;}
    @keyframes tcdspin{to{transform:rotate(360deg);}}

    #tcd-panel.light{background:#ffffff !important;color:#1a1a1a !important;border-color:#e2e2e6;}
    #tcd-panel.light *{color:#1a1a1a;}
    #tcd-panel.light #tcd-head,#tcd-panel.light #tcd-tabs{background:#f3f3f6 !important;border-color:#e2e2e6;}
    #tcd-panel.light #tcd-head .tcd-title,#tcd-panel.light #tcd-tabs button.active,#tcd-panel.light .tcd-h,#tcd-panel.light .tcd-card .v.amber{color:#b8791a !important;}
    #tcd-panel.light #tcd-tabs button{color:#555 !important;}
    #tcd-panel.light #tcd-tabs button.active{background:#ffffff !important;}
    /* v1.88.0 pill tabs, light theme (after the two rules above so these win) */
    #tcd-panel.light #tcd-tabs button{background:#e6e6ec !important;color:#444 !important;}
    #tcd-panel.light #tcd-tabs button.active,#tcd-panel.light #tcd-tabs button.active:hover{background:#f0a020 !important;color:#141418 !important;}
    #tcd-panel.light .tcd-card,#tcd-panel.light .tcd-input,#tcd-panel.light .tcd-select{background:#f6f6f9 !important;border-color:#e2e2e6;color:#1a1a1a !important;}
    #tcd-panel.light .tcd-card .k,#tcd-panel.light .tcd-note,#tcd-panel.light .tcd-tbl th{color:#666 !important;}
    #tcd-panel.light .tcd-tbl th{background:#ffffff !important;}
    #tcd-panel.light .tcd-tbl tbody tr:nth-child(even) td{background:#f4f4f7;}
    #tcd-panel.light .tcd-tbl tbody tr:nth-child(odd) td{background:transparent;}
    #tcd-panel.light .tcd-tbl tbody tr:hover td{background:#e9e9ef;}
    #tcd-panel.light .tcd-tbl td{color:#1a1a1a !important;}
    #tcd-panel.light .tcd-btn{color:#141418 !important;}

    #tcd-resize{position:absolute;right:0;bottom:0;width:16px;height:16px;cursor:nwse-resize;touch-action:none;z-index:5;}
    #tcd-resize::after{content:'';position:absolute;right:3px;bottom:3px;width:8px;height:8px;
        border-right:2px solid #6a6a76;border-bottom:2px solid #6a6a76;}
    #tcd-resize:hover::after{border-color:#f0a020;}
    /* TCD 0.3.0 readability pass (user, Dec 7 2026: "check the UI of the script, desktop and compact, and make
       adjustments to make it more readable on both ... fix formatting, adjust for minimum width"). The Needs-attention
       table ran 33 px past the panel at 696 px and needed a sideways scroll; tighter padding and wrapping headers
       make all 9 columns fit from the 620 px desktop breakpoint up. */
    .tcd-adv-tbl td,.tcd-adv-tbl th{padding:6px 6px;vertical-align:top;}
    .tcd-adv-tbl th{white-space:normal;}
    .tcd-adv-tbl td.num,.tcd-adv-tbl th.num{padding-right:8px;}
    .tcd-adv-tbl td:nth-child(7),.tcd-adv-tbl th:nth-child(7){padding-left:8px;white-space:normal;min-width:80px;}
    /* last column was flush with the panel edge / scrollbar */
    .tcd-tbl td:last-child,.tcd-tbl th:last-child{padding-right:12px;}
    /* Roster > Suggested: the "To" dropdown cut off its text ("Security Contractor — a") */
    #tcd-panel:not(.tcd-narrow) .tcd-pin{width:auto !important;min-width:200px;max-width:240px;}
    /* Compact header: the title wrapped onto two lines below ~360 px */
    #tcd-panel.tcd-narrow #tcd-head{gap:6px;}
    #tcd-panel.tcd-narrow #tcd-head .tcd-title{white-space:nowrap;font-size:13px;}
    #tcd-panel.tcd-narrow #tcd-head .tcd-sub{font-size:10px;line-height:1.25;}
    /* Wages > Penalty rules: compact grid on both layouts (it spread three inputs across the whole panel on
       desktop and became two tall cards in compact) */
    table.tcd-pen-tbl{width:auto;min-width:0;}
    .tcd-pen-tbl th{white-space:normal;vertical-align:bottom;max-width:120px;}
    .tcd-pen-tbl td,.tcd-pen-tbl th{padding:4px 10px 4px 0;}
    .tcd-pen-tbl td .tcd-input{width:72px !important;}
    #tcd-panel.tcd-narrow .tcd-pen-tbl td .tcd-input{width:60px !important;min-height:36px;}
    #tcd-panel.tcd-narrow .tcd-pen-tbl th{max-width:90px;font-size:10.5px;}
    /* Settings: three tiles in one row (two columns left an orphan tile) */
    #tcd-panel .tcd-cards.tcd-cards3,#tcd-panel.tcd-narrow .tcd-cards.tcd-cards3{grid-template-columns:repeat(3,minmax(0,1fr)) !important;}
    #tcd-panel.tcd-narrow .tcd-cards3 .tcd-card .v{font-size:12px;}
    #tcd-panel.tcd-narrow .tcd-cards3 .tcd-card .k{font-size:9.5px;}
    /* Settings: stored days as compact rows (as a table they became one tall card per day in compact) */
    .tcd-daylist{background:#0e0e12 !important;border:1px solid #2a2a31;border-radius:9px;margin-top:8px;}
    .tcd-daylist .tcd-dl-row{display:flex;align-items:center;gap:8px;padding:7px 10px;}
    .tcd-daylist .tcd-dl-row + .tcd-dl-row{border-top:1px solid #2a2a31;}
    .tcd-daylist .tcd-dl-main{flex:1;min-width:0;}
    .tcd-daylist .tcd-dl-main b{font-size:12px;}
    .tcd-daylist .tcd-dl-sub{font-size:10.5px;color:#a6a6b0 !important;margin-top:1px;}
    .tcd-daylist .tcd-dl-size{font-size:10.5px;color:#a6a6b0 !important;flex:none;}
    .tcd-daylist .set-delday{flex:none;min-width:32px;min-height:32px;padding:0 !important;}
    /* Trend chart hover: dot grows, halo fades in, vertical guide appears. Pure CSS
       so the affordance is visible the instant the pointer enters a day's column. */
    .tcd-pt .tcd-halo{opacity:0;transition:opacity .12s;pointer-events:none;}
    .tcd-pt .tcd-guide{opacity:0;transition:opacity .12s;pointer-events:none;}
    .tcd-pt .tcd-dot{transition:r .12s,stroke-width .12s;pointer-events:none;}
    .tcd-pt .tcd-hit{cursor:crosshair;}
    .tcd-pt:hover .tcd-halo{opacity:.22;}
    .tcd-pt:hover .tcd-guide{opacity:.5;}
    .tcd-pt:hover .tcd-dot{r:4.6;stroke-width:2;}
    #tcd-tip{position:fixed;z-index:2147483100;pointer-events:none;display:none;
        background:#0e0e12;border:1px solid #3a3a44;border-radius:8px;padding:8px 10px;
        box-shadow:0 6px 22px rgba(0,0,0,.6);font:12px system-ui,sans-serif;color:#e8e8ea;min-width:150px;}
    #tcd-tip .tt-h{color:#f0a020;font-weight:700;font-size:12px;margin-bottom:5px;
        border-bottom:1px solid #2a2a31;padding-bottom:4px;white-space:nowrap;}
    #tcd-tip .tt-r{display:flex;justify-content:space-between;gap:14px;line-height:1.55;white-space:nowrap;}
    #tcd-tip .tt-k{color:#9a9aa4;}
    #tcd-tip .tt-v{color:#f4f4f6;font-weight:600;}
    #tcd-tip .tt-r.tt-main .tt-v{color:#4ade80;}
    /* Collapsible section headings */
    .tcd-h-toggle{cursor:pointer;user-select:none;display:flex;align-items:center;gap:6px;}
    .tcd-h-toggle:hover{color:#ffc451 !important;}
    .tcd-chev{display:inline-block;width:12px;color:#8a8a94;font-size:10px;flex:0 0 12px;}
    .tcd-h-toggle:hover .tcd-chev{color:#f0a020;}
    .tcd-sec{}
    .tcd-adv-split{display:grid;grid-template-columns:1fr 1fr;gap:14px;align-items:start;margin-top:4px;}
    @media (max-width:660px){#tcd-panel{width:calc(100vw - 12px);}.tcd-cards{grid-template-columns:1fr;}.tcd-adv-split{grid-template-columns:1fr;}}

    /* =====================================================================================================
       TCD 0.4.0 - SUITE LOOK. User, Dec 7 2026: "Create a new professional, compact, PDA/Desktop friendly UI.
       Utilize collapable areas where necessary, but something that follows closely to the UI of the Suite."
       Taken from Heart Breakers Suite's own stylesheet ("SUITE LOOK (v0.1.0): graphite + amber, chips row, bottom tab
       bar, More grid" and its fold bars / tiles / cards), so both scripts read as one family:
         - graphite surfaces (--bg #111318, --card #181b21, --edge #2b3039), amber #FFB454, link blue #7CC5FF
         - header: amber title, muted version, company name; transparent icon buttons
         - chip row under the header (Hub status + snapshot figures), bottom tab bar (icon over label)
         - section headings are Suite fold bars (amber left edge, chevron, counts on the right)
         - tiles: small uppercase label, bold value; cards 12 px radius; quiet row lines instead of zebra stripes
       Compact (.tcd-narrow) shrinks spacing and type the way the Suite's compact mode does.
       This block comes last in the stylesheet on purpose: it overrides the older Console styles above it, which are
       kept for the parts it doesn't touch.
       ===================================================================================================== */
    #tcd-panel{--bg:#111318;--card:#181b21;--edge:#2b3039;--edge2:#262a32;--well:#0c0e12;--raise:#20242c;--line:#1f232a;
        --acc:#FFB454;--link:#7CC5FF;--txt:#e7e9ec;--mut:#98a1ab;--ok:#5fd38a;--bad:#FF7676;
        --font:system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;}
    #tcd-panel{background:var(--bg) !important;border-color:var(--edge);border-radius:14px;box-shadow:0 12px 36px rgba(0,0,0,.6);
        font:12.5px/1.4 var(--font) !important;}
    #tcd-panel *{color:var(--txt);}
    /* header */
    #tcd-head{background:var(--bg) !important;border-bottom:0;padding:9px 12px 6px;gap:4px;}
    #tcd-head .tcd-hl{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    #tcd-head .tcd-title{color:var(--acc) !important;font-size:13.5px;font-weight:700;letter-spacing:.3px;}
    #tcd-head .tcd-ver{margin-left:6px;font-size:10px;color:var(--mut) !important;}
    #tcd-head .tcd-who{margin-left:6px;font-size:10.5px;color:var(--mut) !important;}
    #tcd-head .tcd-x{border-color:transparent;background:transparent;border-radius:8px;color:var(--txt) !important;width:28px;height:26px;margin-left:0;}
    #tcd-head .tcd-x:hover{background:var(--raise);color:var(--acc) !important;border-color:transparent;}
    /* chip row */
    #tcd-chips{display:flex;gap:5px;overflow-x:auto;padding:0 12px 8px;border-bottom:1px solid var(--edge);scrollbar-width:none;flex:0 0 auto;}
    #tcd-chips::-webkit-scrollbar{display:none;}
    #tcd-chips2{display:contents;}
    #tcd-panel .tcd-chip{flex:0 0 auto;display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:999px;background:var(--card) !important;
        border:1px solid var(--edge);color:var(--txt) !important;font:600 11px var(--font);white-space:nowrap;cursor:pointer;touch-action:manipulation;
        margin:0;text-align:left;line-height:1.3;}
    #tcd-panel .tcd-chip:hover{border-color:var(--acc);}
    #tcd-panel .tcd-chip.amber{color:#f0c060 !important;}
    #tcd-panel .tcd-dot{width:7px;height:7px;border-radius:50%;background:var(--mut);display:inline-block;flex:none;}
    #tcd-panel .tcd-dot.ok{background:var(--ok);box-shadow:0 0 6px var(--ok);}
    #tcd-panel .tcd-dot.warn{background:var(--acc);box-shadow:0 0 6px var(--acc);}
    #tcd-panel .tcd-dot.bad{background:var(--bad);box-shadow:0 0 6px var(--bad);}
    /* bottom tab bar (icon over label) */
    #tcd-tabs{order:9;display:flex;flex-wrap:nowrap;gap:0;grid-template-columns:none;border-bottom:0;border-top:1px solid var(--edge);
        background:var(--bg) !important;padding:2px 4px calc(2px + env(safe-area-inset-bottom));}
    #tcd-tabs button{flex:1 1 0;min-width:0;display:flex;flex-direction:column;align-items:center;gap:1px;padding:6px 2px 5px;min-height:0;
        background:none !important;border:0;border-top:2px solid transparent;border-radius:0;color:var(--mut) !important;font:600 10px var(--font) !important;}
    #tcd-tabs button span{font-size:16px;line-height:18px;color:inherit !important;}
    #tcd-tabs button:hover{color:var(--txt) !important;}
    #tcd-tabs button.active,#tcd-tabs button.active:hover{color:var(--acc) !important;background:none !important;border-top-color:var(--acc);font-weight:700 !important;}
    @media (pointer:coarse){#tcd-tabs button{min-height:48px;font-size:10px !important;}}
    /* More grid (compact) */
    #tcd-panel .tcd-more{display:grid;grid-template-columns:repeat(auto-fill,minmax(88px,1fr));gap:6px;}
    #tcd-panel .tcd-more button{display:flex;flex-direction:column;align-items:center;gap:3px;padding:10px 4px;border-radius:12px;background:var(--card) !important;
        border:1px solid var(--edge);color:var(--txt) !important;font:600 11px var(--font);cursor:pointer;touch-action:manipulation;}
    #tcd-panel .tcd-more button span{font-size:20px;}
    #tcd-panel .tcd-more button:hover,#tcd-panel .tcd-more button.on{border-color:var(--acc);}
    /* TCD 0.6.0 Edit tabs (More › Edit): the tab order as a list with up / down buttons */
    #tcd-panel .tcd-tedit{background:var(--card) !important;border:1px solid var(--edge);border-radius:12px;overflow:hidden;}
    #tcd-panel .tcd-terow{display:flex;align-items:center;gap:8px;padding:6px 8px;border-top:1px solid var(--line);}
    #tcd-panel .tcd-terow:first-child{border-top:0;}
    #tcd-panel .tcd-terow .ic{font-size:18px;width:24px;text-align:center;flex:none;}
    #tcd-panel .tcd-terow .nm{flex:1;min-width:0;font-weight:600;}
    #tcd-panel .tcd-terow .nm small{display:block;font-weight:400;font-size:10px;color:var(--mut) !important;}
    #tcd-panel .tcd-terow .tcd-btn{min-width:38px;min-height:34px;padding:0 8px;touch-action:manipulation;}
    #tcd-panel .tcd-terow.inbar .nm small{color:var(--acc) !important;}
    #tcd-panel .tcd-tediv{padding:5px 10px;font-size:10px;text-transform:uppercase;letter-spacing:.8px;color:var(--mut) !important;background:var(--well) !important;border-top:1px dashed var(--edge);}
    /* body, banners */
    #tcd-body{padding:4px 12px 14px;color:var(--txt) !important;flex:1 1 auto;min-height:0;}
    #tcd-body::-webkit-scrollbar-thumb{background:var(--edge);}
    #tcd-hubbar{padding:6px 12px 0;}
    #tcd-panel .tcd-hb{border-radius:9px;margin-bottom:4px;padding:7px 10px;}
    #tcd-panel .tcd-hb.red{background:#2a1416 !important;border:1px solid #7a2f2f;}
    #tcd-panel .tcd-hb.amber{background:#2a2414 !important;border:1px solid #6b4a18;}
    #tcd-panel .tcd-hb.blue{background:#121c2c !important;border:1px solid #2f4a72;}
    #tcd-upd{background:#2a2414 !important;border:1px solid #6b4a18;border-radius:9px;margin:6px 12px 0;}
    /* section label (Suite .hbs-sec) */
    #tcd-panel .tcd-sh{margin:12px 0 6px;font-size:10.5px;text-transform:uppercase;letter-spacing:1px;color:var(--mut) !important;font-weight:700;}
    /* fold bars (Suite .hbs-fold): every collapsible heading */
    #tcd-panel .tcd-h{color:var(--acc) !important;font-size:12.5px;margin:12px 0 0;}
    #tcd-panel .tcd-h-toggle{display:flex;align-items:center;gap:8px;padding:8px 11px;border-radius:9px;background:#1b1e24 !important;
        border:1px solid #2c313a;border-left:3px solid var(--acc);color:var(--acc) !important;font-weight:700;flex-wrap:wrap;}
    #tcd-panel .tcd-h-toggle:hover{background:#21252d !important;color:var(--acc) !important;}
    #tcd-panel .tcd-h-toggle .tcd-chev{order:99;margin-left:auto;width:auto;flex:none;color:var(--acc) !important;font-size:11px;}
    #tcd-panel .tcd-h-toggle .tcd-note,#tcd-panel .tcd-h-toggle > span:not(.tcd-chev):not(.tcd-flag){font-weight:500;color:var(--mut) !important;font-size:11px;}
    #tcd-panel .tcd-h-toggle .tcd-flag{margin-left:0;}
    #tcd-panel .tcd-h-toggle .tcd-fmeta{margin-left:auto;font-weight:500;font-size:11px;color:var(--mut) !important;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;}
    #tcd-panel .tcd-h-toggle .tcd-fmeta{order:98;}
    #tcd-panel .tcd-h-toggle.has-meta .tcd-chev{margin-left:6px;}
    /* tiles with no column count of their own: as many ~150 px tiles per row as fit (compact keeps 2) */
    #tcd-panel .tcd-cards{grid-template-columns:repeat(auto-fill,minmax(150px,1fr));}
    #tcd-panel .tcd-h-toggle.open{border-radius:9px 9px 0 0;}
    #tcd-panel .tcd-h-toggle.open + .tcd-sec{padding:8px 10px 10px;border:1px solid #2c313a;border-top:0;border-radius:0 0 9px 9px;background:#16191e !important;}
    /* buttons, inputs, flags */
    #tcd-panel .tcd-btn{background:var(--acc) !important;color:#2a1c00 !important;border-radius:8px;padding:6px 11px;font:700 11.5px var(--font) !important;}
    #tcd-panel .tcd-btn.ghost{background:var(--raise) !important;color:var(--txt) !important;border:1px solid var(--edge);}
    #tcd-panel .tcd-btn.ghost:hover{border-color:var(--acc);filter:none;}
    #tcd-panel .tcd-btn.danger{background:#3a1414 !important;color:var(--bad) !important;border:1px solid #7a2f2f;}
    #tcd-panel .tcd-input,#tcd-panel .tcd-select{background:var(--well) !important;border-color:var(--edge);border-radius:6px;font:12px var(--font) !important;}
    #tcd-panel .tcd-input:focus,#tcd-panel .tcd-select:focus{border-color:var(--acc);}
    #tcd-panel .tcd-select option{background:var(--card) !important;}
    #tcd-panel .tcd-flag{border-radius:9px;padding:1px 7px;font-size:10px;}
    #tcd-panel .tcd-flag.warn{background:#3a2d12 !important;color:var(--acc) !important;border:1px solid #6b4a18;}
    #tcd-panel .tcd-flag.n{background:#22222a !important;color:#c8c8d0 !important;border:1px solid #34343c;}   /* 0.14.0 neutral tag */
    #tcd-panel .tcd-flag.bad{background:#3a1414 !important;color:var(--bad) !important;border:1px solid #7a2f2f;}
    #tcd-panel .tcd-flag.ok{background:#143a20 !important;color:#8ee6ae !important;border:1px solid #2f7a4c;}
    #tcd-panel .tcd-note{color:var(--mut) !important;}
    /* two-way switches -> Suite chip toggles */
    #tcd-panel .tcd-seg{border:1px solid var(--edge);border-radius:999px;background:var(--card);padding:2px;gap:2px;}
    #tcd-panel .tcd-seg .tcd-btn{border-radius:999px !important;background:transparent !important;color:var(--mut) !important;min-height:26px;padding:3px 12px;}
    #tcd-panel .tcd-seg .tcd-btn:not(.ghost){background:var(--acc) !important;color:#2a1c00 !important;}
    /* tiles (Suite .hbs-tiles): label above value, centred */
    #tcd-panel .tcd-cards{gap:6px;}
    #tcd-panel .tcd-cards > .tcd-card{background:var(--card) !important;border:1px solid var(--edge);border-radius:10px;padding:7px 8px;text-align:center;min-width:0;}
    #tcd-panel .tcd-cards > .tcd-card > .k:first-child{font-size:9.5px;text-transform:uppercase;letter-spacing:.5px;color:var(--mut) !important;}
    #tcd-panel .tcd-cards > .tcd-card .v{font-size:15px;color:#fff !important;margin-top:1px;font-variant-numeric:tabular-nums;}
    #tcd-panel .tcd-cards > .tcd-card .v.amber{color:var(--acc) !important;}
    #tcd-panel .tcd-cards > .tcd-card .v.good{color:var(--ok) !important;}
    #tcd-panel .tcd-cards > .tcd-card .v.bad{color:var(--bad) !important;}
    #tcd-panel .tcd-cards > .tcd-card > .k:not(:first-child){font-size:10px;color:var(--mut) !important;}
    /* cards (Suite .hbs-card) */
    #tcd-panel .tcd-card{background:var(--card) !important;border-color:var(--edge);border-radius:12px;}
    #tcd-panel .tcd-hcard,#tcd-panel .tcd-hlist,#tcd-panel .tcd-hfold,#tcd-panel .tcd-kv,#tcd-panel .tcd-daylist{background:var(--card) !important;border-color:var(--edge);border-radius:12px;}
    #tcd-panel .tcd-hcell{background:var(--well) !important;border-radius:8px;}
    #tcd-panel .tcd-hcell .k,#tcd-panel .tcd-hc-eff .k{font-size:9.5px;text-transform:uppercase;letter-spacing:.4px;color:var(--mut) !important;}
    #tcd-panel .tcd-tc-title{color:var(--link) !important;}
    #tcd-panel .tcd-hc-name a{color:var(--link) !important;}
    /* tables: quiet rows (Suite .hbs-li lines) */
    #tcd-panel .tcd-tbl{font-size:12px;}
    #tcd-panel .tcd-tbl th{background:transparent !important;color:var(--mut) !important;font-size:10px;text-transform:uppercase;letter-spacing:.4px;font-weight:700;border-bottom:1px solid var(--edge);}
    #tcd-panel .tcd-tbl th:hover{color:var(--acc) !important;}
    #tcd-panel .tcd-tbl td{border-bottom:1px solid var(--line);}
    #tcd-panel .tcd-tbl tbody tr:nth-child(even) td,#tcd-panel .tcd-tbl tbody tr:nth-child(odd) td{background:transparent;}
    #tcd-panel .tcd-tbl tbody tr:hover td{background:#1b1e24;}
    #tcd-panel .tcd-tbl tbody tr.tcd-sel td{background:#2a2414 !important;}
    #tcd-panel .tcd-tbl tbody tr.tcd-weekhdr td{background:#16191e !important;}
    /* dialog */
    #tcd-panel .tcd-dlg{background:var(--bg) !important;border-radius:14px;}
    #tcd-panel .tcd-opt{background:var(--well) !important;border-color:var(--edge);}
    /* ---- compact (narrow panel / Torn PDA): the Suite's compact sizes ---- */
    /* Advisor summary tiles: as many ~104 px tiles per row as fit (Suite tiles), instead of 8 squeezed columns */
    #tcd-panel .tcd-cards.tcd-adv-tiles{grid-template-columns:repeat(auto-fill,minmax(104px,1fr)) !important;}
    #tcd-panel:not(.tcd-narrow) .tcd-cards.tcd-adv-tiles > .tcd-card.wide{grid-column:span 2;}
    /* two-column splits only when each column gets ~340 px (the right column ran off the panel at 696 px) */
    #tcd-panel .tcd-adv-split,#tcd-panel .tcd-sug-split{grid-template-columns:repeat(auto-fit,minmax(340px,1fr));}
    /* TCD 0.5.0 History by week: week picker, week tiles, day rows, day header (layout A, chosen by the user Dec 7 2026) */
    #tcd-panel .tcd-wkpick{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:6px;align-items:center;margin-top:8px;}
    #tcd-panel .tcd-wkpick .tcd-select{font-weight:700 !important;min-height:34px;}
    #tcd-panel .tcd-wkpick .tcd-btn{min-width:36px;min-height:34px;padding:0 8px;}
    #tcd-panel .tcd-wkflags{display:flex;flex-wrap:wrap;gap:4px;align-items:center;}
    #tcd-panel .tcd-wkflags .tcd-flag{margin-left:0;}
    #tcd-panel .tcd-wktiles{margin-top:6px;}
    /* TCD 0.6.0 one-line tab summary */
    #tcd-panel .tcd-tabsum{display:flex;flex-wrap:wrap;align-items:center;gap:2px 6px;margin:0 0 8px;padding:6px 10px;border-radius:10px;
        background:var(--card) !important;border:1px solid var(--edge);font-size:11.5px;font-weight:600;line-height:1.35;}
    #tcd-panel .tcd-tabsum i{font-style:normal;color:var(--mut) !important;font-weight:400;}
    #tcd-panel .tcd-tabsum .warn{color:#f0c060 !important;}
    #tcd-panel .tcd-vs{font-size:10px;font-weight:600;margin-top:2px;color:var(--mut) !important;white-space:nowrap;}
    #tcd-panel.tcd-narrow .tcd-vs{font-size:9px;}
    #tcd-panel.tcd-narrow .tcd-cards.tcd-wktiles{grid-template-columns:repeat(3,minmax(0,1fr)) !important;}
    #tcd-panel.tcd-narrow .tcd-wktiles .tcd-card .v{font-size:12px;}
    #tcd-panel.tcd-narrow .tcd-wktiles .tcd-card > .k:first-child{font-size:8.5px;letter-spacing:.3px;}
    #tcd-panel .good{color:var(--ok) !important;} #tcd-panel .bad{color:var(--bad) !important;} #tcd-panel b.amber{color:var(--acc) !important;}
    #tcd-panel .tcd-dlist{background:var(--card) !important;border:1px solid var(--edge);border-radius:12px;overflow:hidden;}
    /* 0.14.0 SPREADSHEET GRID (Roster, Stock history, Finance, Training): one shared look. Sideways scroll with the
       first column pinned on narrow panels (PDA); the sorted column is tinted amber; zeros greyed, penalties red. */
    #tcd-panel .tcd-sheet-wrap{overflow-x:auto;-webkit-overflow-scrolling:touch;border:1px solid #2a2a31;border-radius:8px;}
    #tcd-panel table.tcd-sheet{border-collapse:separate;border-spacing:0;width:100%;font-size:12px;font-variant-numeric:tabular-nums;}
    #tcd-panel table.tcd-sheet th{background:#1d1d23 !important;color:#c8c8d0 !important;border:1px solid #2a2a31;padding:6px 5px;font-weight:600;white-space:nowrap;text-align:right;position:sticky;top:0;z-index:2;}
    #tcd-panel table.tcd-sheet td{background:#1b1b21 !important;border:1px solid #2a2a31;padding:5px 5px;white-space:nowrap;text-align:right;color:#e8e8ea !important;}
    #tcd-panel table.tcd-sheet tbody tr:nth-child(even) td{background:#17171c !important;}
    #tcd-panel table.tcd-sheet th.l,#tcd-panel table.tcd-sheet td.l{text-align:left;}
    #tcd-panel table.tcd-sheet th.pin,#tcd-panel table.tcd-sheet td.pin{position:sticky;left:0;z-index:1;}
    #tcd-panel table.tcd-sheet th.pin{z-index:3;}
    #tcd-panel table.tcd-sheet th[data-sk]{cursor:pointer;}
    #tcd-panel table.tcd-sheet th.on{background:#33270f !important;color:#ffd28a !important;}
    #tcd-panel table.tcd-sheet tbody tr td.on{background:#221d14 !important;}
    #tcd-panel table.tcd-sheet tr.tot td{background:#22222a !important;font-weight:700;}
    #tcd-panel table.tcd-sheet tr.sel td{background:#2a2414 !important;}
    #tcd-panel table.tcd-sheet tr[data-row]{cursor:pointer;}
    #tcd-panel table.tcd-sheet .z{color:#5a5a64 !important;}
    #tcd-panel table.tcd-sheet .neg{color:#f87171 !important;}
    #tcd-panel table.tcd-sheet .sub{display:block;font-size:10.5px;color:#8a8a94 !important;font-weight:400;}
    #tcd-panel table.tcd-sheet .clip{display:inline-block;max-width:112px;overflow:hidden;text-overflow:ellipsis;vertical-align:bottom;}
    #tcd-panel table.tcd-sheet td.clipc{max-width:104px;overflow:hidden;text-overflow:ellipsis;}
    #tcd-panel table.tcd-sheet td.detail{white-space:normal;text-align:left;background:#221d14 !important;}
    #tcd-panel .tcd-sheet-detail{position:sticky;left:10px;}
    #tcd-panel.tcd-narrow .tcd-sheet-detail{max-width:min(320px, 78vw);}
    #tcd-panel .tcd-drow{display:flex;align-items:center;gap:10px;width:100%;padding:8px 10px;background:none !important;border:0;border-top:1px solid var(--line);
        text-align:left;font:inherit;cursor:pointer;touch-action:manipulation;}
    #tcd-panel .tcd-drow:first-child{border-top:0;}
    #tcd-panel .tcd-drow:hover{background:#1d2128 !important;}
    #tcd-panel .tcd-drow.sel{background:#2a2414 !important;box-shadow:inset 3px 0 0 var(--acc);}
    #tcd-panel .tcd-drow .dd{flex:1;min-width:0;font-size:12.5px;}
    #tcd-panel .tcd-drow .dd b{color:var(--acc) !important;margin-right:4px;}
    #tcd-panel .tcd-drow .ds{font-size:10.5px;color:var(--mut) !important;margin-top:2px;}
    #tcd-panel .tcd-drow .dv{text-align:right;font-variant-numeric:tabular-nums;font-size:12.5px;font-weight:600;}
    #tcd-panel .tcd-drow .dv .good,#tcd-panel .tcd-drow .dv .bad{font-size:11px;}
    #tcd-panel .tcd-drow .cv{color:var(--mut) !important;font-size:16px;flex:none;}
    #tcd-panel .tcd-drow.gap{cursor:default;opacity:.6;}
    #tcd-panel .tcd-drow.gap .ds{font-style:italic;}
    #tcd-panel .tcd-dayhdr{display:flex;align-items:center;gap:6px;margin-top:12px;padding:8px;border-radius:12px;background:#2a2414 !important;border:1px solid #6b4a18;}
    #tcd-panel .tcd-dayhdr .t{flex:1;min-width:0;text-align:center;}
    #tcd-panel .tcd-dayhdr .t b{display:block;color:var(--acc) !important;font-size:13.5px;}
    #tcd-panel .tcd-dayhdr .t span{font-size:10.5px;color:#d9c29a !important;}
    #tcd-panel .tcd-dayhdr .tcd-btn{min-width:34px;min-height:32px;padding:0 8px;}
    #tcd-panel.tcd-narrow{font-size:11.5px !important;}
    #tcd-panel.tcd-narrow #tcd-head{padding:8px 10px 5px;}
    #tcd-panel.tcd-narrow #tcd-head .tcd-title{font-size:13px;}
    #tcd-panel.tcd-narrow #tcd-chips{padding:0 10px 7px;}
    #tcd-panel.tcd-narrow #tcd-body{padding:2px 10px 12px;}
    #tcd-panel.tcd-narrow .tcd-h-toggle{padding:7px 9px;font-size:12px;margin-top:6px;}
    #tcd-panel.tcd-narrow .tcd-h-toggle.open + .tcd-sec{padding:6px 8px 8px;}
    #tcd-panel.tcd-narrow .tcd-cards > .tcd-card{padding:5px 4px;}
    #tcd-panel.tcd-narrow .tcd-cards > .tcd-card .v{font-size:13px;}
    #tcd-panel.tcd-narrow .tcd-cards > .tcd-card > .k:first-child{font-size:9px;}
    #tcd-panel.tcd-narrow .tcd-btn{padding:5px 9px;font-size:11px !important;}
    #tcd-panel.tcd-narrow .tcd-hcard{padding:7px;gap:5px;border-radius:10px;}
    #tcd-panel.tcd-narrow .tcd-tc-title{font-size:12px;}
    `;
    function injectCSS(){ if(document.getElementById('tcd-style'))return; const s=document.createElement('style'); s.id='tcd-style'; s.textContent=CSS; document.head.appendChild(s); }

    // ---------------------------------------------------------------------
    // Dragging (pointer events → mouse + touch/PDA)
    // ---------------------------------------------------------------------
    function makeDraggable(el, handle, storageKey) {
        let sx, sy, ox, oy, dragging = false;
        const onDown = e => {
            dragging = true; const p = e.touches ? e.touches[0] : e; const r = el.getBoundingClientRect();
            sx = p.clientX; sy = p.clientY; ox = r.left; oy = r.top; handle.classList.add('grabbing');
            document.addEventListener('pointermove', onMove); document.addEventListener('pointerup', onUp); e.preventDefault();
        };
        const onMove = e => {
            if (!dragging) return; const p = e.touches ? e.touches[0] : e;
            let nx = ox + (p.clientX - sx), ny = oy + (p.clientY - sy);
            nx = Math.max(0, Math.min(window.innerWidth - el.offsetWidth, nx));
            ny = Math.max(0, Math.min(window.innerHeight - el.offsetHeight, ny));
            el.style.left = nx + 'px'; el.style.top = ny + 'px'; el.style.right = 'auto'; el.style.bottom = 'auto';
        };
        const onUp = () => {
            if (!dragging) return; dragging = false; handle.classList.remove('grabbing');
            document.removeEventListener('pointermove', onMove); document.removeEventListener('pointerup', onUp);
            const r = el.getBoundingClientRect(); store.set(storageKey, { left: r.left, top: r.top });
        };
        handle.addEventListener('pointerdown', onDown);
    }
    // Pointer-based resize (mouse + touch/PDA). Persists size locally.
    function makeResizable(el, handle) {
        if (!handle) return;
        const MIN_W = 320, MIN_H = 240;
        let sx, sy, sw, sh, resizing = false;
        const onDown = e => {
            resizing = true;
            const p = e.touches ? e.touches[0] : e;
            const r = el.getBoundingClientRect();
            sx = p.clientX; sy = p.clientY; sw = r.width; sh = r.height;
            el.style.maxHeight = 'none';
            document.addEventListener('pointermove', onMove);
            document.addEventListener('pointerup', onUp);
            e.preventDefault(); e.stopPropagation();
        };
        const onMove = e => {
            if (!resizing) return;
            const p = e.touches ? e.touches[0] : e;
            const r = el.getBoundingClientRect();
            let w = sw + (p.clientX - sx), h = sh + (p.clientY - sy);
            w = Math.max(MIN_W, Math.min(window.innerWidth - r.left - 4, w));
            h = Math.max(MIN_H, Math.min(window.innerHeight - r.top - 4, h));
            el.style.width = w + 'px'; el.style.height = h + 'px';
        };
        const onUp = () => {
            if (!resizing) return;
            resizing = false;
            document.removeEventListener('pointermove', onMove);
            document.removeEventListener('pointerup', onUp);
            const r = el.getBoundingClientRect();
            store.set('panelSize', { w: Math.round(r.width), h: Math.round(r.height) });
        };
        handle.addEventListener('pointerdown', onDown);
        // double-click/tap the grip to reset to default size
        handle.addEventListener('dblclick', () => {
            el.style.width = '820px'; el.style.height = ''; el.style.maxHeight = 'calc(100vh - 24px)';
            store.del('panelSize');
        });
    }

    function clampSaved(pos, el) {
        if (!pos) return null; const w = el.offsetWidth || 600, h = el.offsetHeight || 300;
        return { left: Math.max(0, Math.min(window.innerWidth - w, pos.left)), top: Math.max(0, Math.min(window.innerHeight - h, pos.top)) };
    }

    // ---------------------------------------------------------------------
    // Launcher (shared .torn-launcher coordination)
    // ---------------------------------------------------------------------
    function nextLauncherSlot() {
        const size = 38, gap = 6, margin = 10;
        const occupied = Array.from(document.querySelectorAll('.torn-launcher')).map(n => n.getBoundingClientRect());
        for (let i = 0; i < 12; i++) {
            const top = window.innerHeight - margin - size - i * (size + gap);
            const left = window.innerWidth - margin - size;
            if (!occupied.some(r => Math.abs(r.top - top) < size && Math.abs(r.left - left) < size)) return { left, top };
        }
        return { left: window.innerWidth - margin - size, top: window.innerHeight - margin - size };
    }
    let panelEl = null, launcherEl = null;
    let ui = { tab: store.get('tab', 'advisor'), collapsed: store.get('collapsed', false), sort: { key: 'total', dir: -1 } };
    if (ui.tab === 'finance' || ui.tab === 'wages') ui.tab = 'history';   // 0.14.0: those tabs are gone; Finance is the old History
    // 0.14.0 (user, Dec 25 2026): History is renamed Finance (its key stays 'history' so saved tab orders keep working);
    // the old Finance tab and the Wages tab are removed ("Wage Breakdown and Wages tabs can be removed.").
    const TAB_LABELS = { advisor: 'Advisor', roster: 'Roster', employee: 'Employee', training: 'Training', applications: 'Hiring', rankings: 'Rankings', stock: 'Stock', history: 'Finance', settings: 'Settings' };
    // 0.9.0: 'stock' added after Finance (a saved tab order gets it at the end - Edit tabs moves it)
    // 0.11.0: 'rankings' after Finance (its ranking section moved there; a saved tab order gets it at the end - Edit tabs moves it)
    const TAB_DEFAULT_ORDER = ['advisor', 'roster', 'employee', 'training', 'applications', 'history', 'rankings', 'stock', 'settings'];
    // TCD 0.4.0 SUITE LOOK (user, Dec 7 2026: "Create a new professional, compact, PDA/Desktop friendly UI. Utilize
    // collapsable areas where necessary, but something that follows closely to the UI of the Suite."). Tabs sit in a
    // bottom bar with an icon over a short label, as in Heart Breakers Suite. A wide panel shows all nine; a compact
    // panel shows the first four of the (drag-reorderable) tab order plus "More", which opens a grid of the rest -
    // the Suite's own pattern.
    const TAB_ICONS = { advisor: '🧭', roster: '👥', employee: '👤', training: '🏋', applications: '🤝', rankings: '🏆', stock: '📦', history: '💰', settings: '⚙', more: '•••' };
    const COMPACT_MAIN_TABS = 4;
    function barTabs() {
        const order = tabOrder();
        if (!ui.narrow) return order;
        const main = order.slice(0, COMPACT_MAIN_TABS);
        // the open tab stays reachable from the bar: if it lives under More, More is lit
        return main.concat(['more']);
    }
    function tabBtnHTML(t) { return `<button type="button" data-tab="${t}" draggable="${t === 'more' ? 'false' : 'true'}"><span>${TAB_ICONS[t]}</span>${t === 'more' ? 'More' : TAB_LABELS[t]}</button>`; }
    function tabOrder() {
        const saved = store.get('tabOrder', null);
        const valid = Array.isArray(saved) ? saved.filter(t => TAB_LABELS[t]) : [];
        // append any tabs missing from a stored order (e.g. after an update adds one)
        TAB_DEFAULT_ORDER.forEach(t => { if (!valid.includes(t)) valid.push(t); });
        return valid.length ? valid : TAB_DEFAULT_ORDER.slice();
    }

    // Launcher glyph: a briefcase (company). Stroked with currentColor so the gray-at-rest
    // / amber-on-hover colour transition in the CSS drives the glyph too. The same markup is
    // handed to the Torn Dock via data-dock-icon: when the Dock has a declared glyph it draws
    // its own FAB chrome around it instead of snapshotting our computed styles, which is what
    // keeps the icon identical on pages where this script isn't running.
    const LAUNCHER_GLYPH = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="7" width="19" height="13" rx="2"/><path d="M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7"/><path d="M2.5 12.5h19"/><path d="M10.5 12.5v2h3v-2"/></svg>`;

    function showLauncher() {
        if (launcherEl) { launcherEl.style.display = 'flex'; return; }
        launcherEl = document.createElement('div');
        launcherEl.id = 'tcd-launcher'; launcherEl.className = 'torn-launcher';
        // Dock contract: data-dock-icon (deterministic glyph) + data-dock-label (strip label).
        launcherEl.dataset.dockIcon = LAUNCHER_GLYPH;
        launcherEl.dataset.dockLabel = 'Company Director';
        launcherEl.setAttribute('title', 'Company Director');
        launcherEl.setAttribute('aria-label', 'Company Director');
        launcherEl.innerHTML = LAUNCHER_GLYPH;
        document.body.appendChild(launcherEl);
        const saved = clampSaved(store.get('launcherPos', null), launcherEl);
        const pos = saved || nextLauncherSlot();
        launcherEl.style.left = pos.left + 'px'; launcherEl.style.top = pos.top + 'px';
        let moved = false;
        launcherEl.addEventListener('pointerdown', () => { moved = false; });
        launcherEl.addEventListener('pointermove', () => { moved = true; });
        launcherEl.addEventListener('click', () => { if (!moved) openPanel(); });
        makeDraggable(launcherEl, launcherEl, 'launcherPos');
    }
    function hideLauncher() { if (launcherEl) launcherEl.style.display = 'none'; }
    function openPanel() {
        ui.collapsed = false; store.set('collapsed', false); hideLauncher();
        // If there's nothing cached to paint, show the loading state from the very
        // first frame rather than an empty "no data" view.
        if (!state.data && !readCache()) state.loading = true;
        buildPanel();
        _liveAutoDone = false;   // 0.13.0: one stale-check live read per opening
        loadData(false).then(() => liveTick()).catch(() => {});
    }
    function collapsePanel() {
        hideTip(); ui.collapsed = true; store.set('collapsed', true); if (panelEl) { panelEl.remove(); panelEl = null; } showLauncher(); }

    // ---------------------------------------------------------------------
    // Panel shell
    // ---------------------------------------------------------------------
    function buildPanel() {
        if (panelEl) panelEl.remove();
        panelEl = document.createElement('div');
        panelEl.id = 'tcd-panel';
        if (settings.theme === 'light') panelEl.classList.add('light');
        panelEl.innerHTML = `
            <div id="tcd-head">
                <span class="tcd-hl"><span class="tcd-title">Company Director</span><span class="tcd-ver">v${escapeHTML(SCRIPT_VERSION)}</span><span class="tcd-who" id="tcd-who"></span></span>
                <span class="tcd-x" id="tcd-hrefresh" role="button" tabindex="0" title="Refresh Hub" aria-label="Refresh Hub"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-3-6.7"></path><path d="M21 4v5h-5"></path></svg></span>
                <span class="tcd-x" id="tcd-min" title="Minimize">–</span>
            </div>
            <!-- TCD 0.4.0: status chips under the header (Suite chip bar). The first is the Hub snapshot / Refresh Hub
                 cooldown (#tcd-sub, painted by paintHubHeader); the rest come from the snapshot and open their tab. -->
            <div id="tcd-chips"><span class="tcd-chip" id="tcd-sub" data-go="settings"></span><span id="tcd-chips2"></span></div>
            <div id="tcd-tabs"></div>
            <div id="tcd-upd"></div>
            <div id="tcd-hubbar"></div>
            <div id="tcd-body"></div>
            <div id="tcd-resize" title="Drag to resize"></div>`;
        document.body.appendChild(panelEl);
        // Restore saved size (pointer-drag resize, works with mouse and touch/PDA)
        const savedSize = store.get('panelSize', null);
        if (savedSize && savedSize.w && savedSize.h) {
            panelEl.style.width = Math.min(savedSize.w, window.innerWidth - 16) + 'px';
            panelEl.style.height = Math.min(savedSize.h, window.innerHeight - 24) + 'px';
            panelEl.style.maxHeight = 'none';
        }
        makeResizable(panelEl, panelEl.querySelector('#tcd-resize'));        const saved = clampSaved(store.get('panelPos', null), panelEl);
        if (saved) { panelEl.style.left = saved.left + 'px'; panelEl.style.top = saved.top + 'px'; panelEl.style.right = 'auto'; }
        else { panelEl.style.right = '14px'; panelEl.style.top = '70px'; }
        // v1.88.0 UI overhaul ("Keep this concept. Push update." after the Advisor and
        // Roster mockups): NARROW LAYOUT FLAG. The redesigned tabs draw one card per
        // employee when the PANEL is narrower than NARROW_W, and keep their sortable
        // tables when it is wider. It follows the panel's width, not the screen's (the
        // panel is resizable), so it is measured here and re-measured by a
        // ResizeObserver; the body is redrawn only when the flag actually flips.
        // ui.narrow is what the render functions read; the tcd-narrow class is what
        // the CSS reads.
        tcdSetNarrow();
        try {
            if (typeof ResizeObserver === 'function') {
                const el = panelEl;
                new ResizeObserver(() => { if (panelEl === el && tcdSetNarrow()) render(); }).observe(el);
            }
        } catch (e) { logErr('narrow observer', e); }
        // v1.89.0: some tabs paint parts of themselves after render() returns (rankings,
        // rival compositions, sync status…). Watch the body and run the table-to-cards
        // pass on whatever arrives; it skips tables it has already handled, so its own
        // DOM changes do not loop. Also re-run when a collapsed section is opened, since
        // a hidden table cannot be measured.
        try {
            if (typeof MutationObserver === 'function') {
                const bodyEl = panelEl.querySelector('#tcd-body');
                let t = null;
                new MutationObserver(() => {
                    if (!ui.narrow || t) return;
                    t = setTimeout(() => { t = null; if (panelEl && panelEl.contains(bodyEl)) tcdCardTables(bodyEl); }, 60);
                }).observe(bodyEl, { childList: true, subtree: true });
            }
        } catch (e) { logErr('card observer', e); }
        panelEl.addEventListener('click', e => {
            if (ui.narrow && e.target && e.target.closest && e.target.closest('.tcd-h')) {
                setTimeout(() => { if (panelEl) tcdCardTables(panelEl.querySelector('#tcd-body')); }, 0);
            }
        });
        panelEl.querySelector('#tcd-min').addEventListener('click', collapsePanel);
        // v1.88.0: Refresh lives in the header, reachable from every tab without
        // scrolling. Same action as the per-tab Refresh buttons (loadData(true)); the
        // "loading" spinner in the header is the feedback.
        // TCD: this is REFRESH HUB - it re-reads the Hub's stored snapshot (never Torn), with a 2-minute cooldown
        // kept in storage so reloading the page or opening another tab doesn't get round it.
        panelEl.querySelector('#tcd-hrefresh').addEventListener('click', hubRefresh);
        // Delegated refresh: every tab renders its own #tcd-refresh button, and some
        // render paths replace the DOM after wiring, so handle it at the panel level.
        // Recovery path: if Torn's requirement data failed to load, any tab can offer
        // a retry (the manual editor was removed, so this is the only way back).
        // Hire-simulator inputs: delegated so they work regardless of which
        // Applications render path ran (the empty-list branch returns early).
        panelEl.addEventListener('change', e => {
            const t = e.target;
            if (!t || !t.classList) return;
            if (t.classList.contains('sim-in')) {
                const g = id => Number((panelEl.querySelector('#' + id) || {}).value) || 0;
                saveSimCfg({ man: g('sim-man'), int: g('sim-int'), end: g('sim-end'), merits: g('sim-merits') });
                render();
            }
        });
        panelEl.addEventListener('click', e => {
            const c = e.target && e.target.closest && e.target.closest('#sim-clear');
            if (c) { store.del('hireSim'); render(); }
        });
        // Chart tooltips: delegated so they work across every chart and re-render.
        panelEl.addEventListener('mousemove', e => {
            const g = e.target && e.target.closest && e.target.closest('.tcd-pt');
            if (g) showTip(g.getAttribute('data-tip'), e.clientX, e.clientY);
            else hideTip();
        });
        panelEl.addEventListener('mouseleave', hideTip);
        panelEl.addEventListener('click', async e => {
            const rb = e.target && e.target.closest && e.target.closest('#tcd-req-retry');
            if (rb) {
                rb.textContent = 'Loading…'; rb.disabled = true;
                try { const r = await pullRequirementsFromTorn(true);
                      if (!r || !r.count) alert(r && r.msg ? r.msg : 'Torn returned no requirement data. Try Refresh first.');
                } catch (err) { alert('Could not load requirements: ' + (err.apiCode ? apiErrorText(err.apiCode, err.message) : err.message)); }
                render(); return;
            }
            const btn = e.target && e.target.closest && e.target.closest('#tcd-refresh');
            if (!btn) return;
            await hubRefresh();
        });
        wireTabs();
        // TCD 0.4.0: a status chip opens the tab that explains it
        panelEl.querySelector('#tcd-chips').addEventListener('click', e => {
            const c = e.target && e.target.closest && e.target.closest('[data-go]');
            if (!c) return;
            ui.more = false; ui.tab = c.dataset.go; store.set('tab', ui.tab); render();
        });
        makeDraggable(panelEl, panelEl.querySelector('#tcd-head'), 'panelPos');
        render();
    }

    // v1.88.0: see the NARROW LAYOUT FLAG note in buildPanel. Returns true when the
    // flag changed (the caller then redraws).
    const NARROW_W = 620;
    function tcdSetNarrow() {
        if (!panelEl) return false;
        const n = panelEl.getBoundingClientRect().width < NARROW_W;
        panelEl.classList.toggle('tcd-narrow', n);
        if (n === ui.narrow) return false;
        ui.narrow = n;
        return true;
    }

    // ---------------------------------------------------------------------
    // v1.89.0 — UI overhaul applied to ALL tabs (user: "Apply the changes to all tabs.")
    // TABLES BECOME CARDS IN A NARROW PANEL, generically.
    // Advisor and Roster draw their own cards (v1.88.0). Every other table in the
    // script goes through this one function instead of twenty hand-written card
    // layouts: after a tab has rendered (and wired its handlers), any table.tcd-tbl
    // that is wider than the space it has is replaced by one card per row —
    //   first column  -> the card's title
    //   other columns -> labelled cells (label = the column header)
    //   <tfoot> rows  -> an amber-outlined card at the end
    //   sortable headers (th with a data-* key) -> a "Sort by" menu + reverse button
    //                    that click the real header, so the tab's own sort code runs.
    // The cells' REAL child nodes are MOVED into the card, not copied, so every input,
    // select, button and link keeps the listeners its tab attached, and nothing shown in
    // the table is dropped. A click on a card is forwarded to the original (now hidden)
    // row, for tables whose rows are clickable (rankings, history days).
    // Left as tables, inside a sideways-scrolling box so only the table scrolls and not
    // the whole tab: tables with merged cells (History's week / gap rows), draggable
    // rows (role priority), more than one header row, or fewer than three columns.
    // A wide panel is never touched. To exempt a table, give it data-nocards="1".
    // ---------------------------------------------------------------------
    function tcdCardTables(root) {
        if (!ui.narrow || !root) return;
        const tables = Array.prototype.slice.call(root.querySelectorAll('table.tcd-tbl'));
        tables.forEach(tbl => {
            try {
                if (tbl.dataset.carded || tbl.dataset.nocards || (tbl.parentElement && tbl.parentElement.classList.contains('tcd-tblscroll'))) return;
                const head = tbl.tHead && tbl.tHead.rows.length === 1 ? tbl.tHead.rows[0] : null;
                const cols = head ? head.cells.length : 0;
                const simple = !!head && tbl.tBodies.length === 1 && tbl.id !== 'tcd-prio-tbl'
                    && !tbl.querySelector('[colspan]:not([colspan="1"]),[rowspan]:not([rowspan="1"]),tr[draggable="true"]');
                // Hidden (inside a collapsed section) = cannot be measured: go by column count.
                const visible = tbl.offsetParent !== null;
                const over = visible ? tbl.offsetWidth > tbl.parentElement.clientWidth + 1 : cols >= 5;
                if (!over) return;
                if (!simple || cols < 3) {
                    const box = document.createElement('div');
                    box.className = 'tcd-tblscroll';
                    tbl.parentNode.insertBefore(box, tbl);
                    box.appendChild(tbl);
                    return;
                }
                const ths = Array.prototype.slice.call(head.cells);
                const labels = ths.map(th => (th.textContent || '').replace(/[▲▼]/g, '').replace(/\s+/g, ' ').trim());
                const wrap = document.createElement('div');
                wrap.className = 'tcd-tcards';

                // Sort menu, when the table has sortable headers.
                const sortable = ths.filter((th, i) => labels[i] && Object.keys(th.dataset).length);
                if (sortable.length) {
                    const cur = ths.find(th => /[▲▼]/.test(th.textContent || ''));
                    const bar = document.createElement('div');
                    bar.className = 'tcd-hsortbar';
                    const lab = document.createElement('label'); lab.className = 'tcd-hsort'; lab.textContent = 'Sort by ';
                    const sel = document.createElement('select'); sel.className = 'tcd-select';
                    if (!cur || sortable.indexOf(cur) < 0) { const o = document.createElement('option'); o.value = ''; o.textContent = '—'; sel.appendChild(o); }
                    sortable.forEach(th => {
                        const o = document.createElement('option');
                        o.value = String(ths.indexOf(th)); o.textContent = labels[ths.indexOf(th)];
                        if (th === cur) o.selected = true;
                        sel.appendChild(o);
                    });
                    sel.addEventListener('change', () => { const th = ths[Number(sel.value)]; if (sel.value !== '' && th) th.click(); });
                    lab.appendChild(sel); bar.appendChild(lab);
                    if (cur) {
                        const b = document.createElement('button');
                        b.type = 'button'; b.className = 'tcd-hic'; b.title = 'Reverse the order'; b.setAttribute('aria-label', 'Reverse the order');
                        b.textContent = /▲/.test(cur.textContent) ? '▲' : '▼';
                        b.addEventListener('click', () => cur.click());
                        bar.appendChild(b);
                    }
                    wrap.appendChild(bar);
                }

                const grid = document.createElement('div');
                grid.className = 'tcd-hgrid';
                const move = (from, to) => { while (from.firstChild) to.appendChild(from.firstChild); };
                const addRow = (tr, foot) => {
                    const cells = Array.prototype.slice.call(tr.cells);
                    const card = document.createElement('div');
                    card.className = 'tcd-hcard' + (foot ? ' tot' : '');
                    ['tcd-sel', 'tcd-dim'].forEach(c => { if (tr.classList.contains(c)) card.classList.add(c); });
                    if (cells.length !== cols) {
                        // A row that doesn't line up with the header (an inline note):
                        // keep its content whole.
                        const d = document.createElement('div'); d.className = 'tcd-tc-v';
                        cells.forEach(td => move(td, d));
                        card.appendChild(d);
                    } else {
                        const title = document.createElement('div');
                        title.className = 'tcd-tc-title';
                        move(cells[0], title);
                        if (title.childNodes.length) card.appendChild(title);
                        const g = document.createElement('div');
                        const n = cells.length - 1;
                        g.className = 'tcd-tc-grid' + (n >= 8 ? ' c4' : n === 2 ? ' c2' : n === 1 ? ' c1' : '');
                        for (let i = 1; i < cells.length; i++) {
                            const td = cells[i];
                            if (!td.childNodes.length || (!td.children.length && !(td.textContent || '').trim())) continue;   // empty cell
                            const cell = document.createElement('div');
                            cell.className = 'tcd-hcell' + (td.querySelector('input,select,textarea,button') ? ' ctl' : '');
                            if (labels[i]) { const k = document.createElement('div'); k.className = 'k'; k.textContent = labels[i]; cell.appendChild(k); }
                            const v = document.createElement('div'); v.className = 'tcd-tc-v';
                            if (td.style.color) v.style.setProperty('color', td.style.color, td.style.getPropertyPriority('color'));
                            if (td.style.fontWeight) v.style.fontWeight = td.style.fontWeight;
                            move(td, v);
                            cell.appendChild(v); g.appendChild(cell);
                        }
                        if (g.childNodes.length) card.appendChild(g);
                    }
                    if (tr.style.cursor === 'pointer') card.style.cursor = 'pointer';
                    // Forward the click to the original row, keeping the element that was
                    // actually clicked as the event's target: some row handlers look at
                    // e.target (History's week rows open the weekly summary when the
                    // "detail" link inside them is clicked, and fold the week otherwise).
                    card.addEventListener('click', e => {
                        if (e.target.closest && e.target.closest('button,input,select,textarea,a,label')) return;
                        let ev;
                        try {
                            ev = new MouseEvent('click', { bubbles: false, cancelable: true });
                            Object.defineProperty(ev, 'target', { value: e.target });
                        } catch (x) { ev = null; }
                        if (ev) tr.dispatchEvent(ev); else tr.click();
                    });
                    grid.appendChild(card);
                };
                Array.prototype.slice.call(tbl.tBodies[0].rows).forEach(tr => addRow(tr, false));
                if (tbl.tFoot) Array.prototype.slice.call(tbl.tFoot.rows).forEach(tr => addRow(tr, true));
                wrap.appendChild(grid);
                tbl.dataset.carded = '1';
                tbl.style.display = 'none';
                tbl.parentNode.insertBefore(wrap, tbl);
            } catch (err) { logErr('card tables', err); }
        });
    }

    // Tab clicks + drag-to-reorder. Rebuilds the bar in place after a reorder.
    function wireTabs() {
        const bar = panelEl.querySelector('#tcd-tabs');
        if (!bar) return;
        let dragKey = null;
        bar.querySelectorAll('button').forEach(b => {
            b.addEventListener('click', () => {
                if (b._wasDragged) { b._wasDragged = false; return; }
                // "More" is not a stored tab: it opens the grid of the other tabs (ui.more)
                if (b.dataset.tab === 'more') { ui.more = !ui.more; ui.tabEdit = false; render(); return; }
                ui.more = false; ui.tabEdit = false; ui.tab = b.dataset.tab; store.set('tab', ui.tab); render();
            });
            b.addEventListener('dragstart', e => { dragKey = b.dataset.tab; b.style.opacity = '0.4'; try { e.dataTransfer.effectAllowed = 'move'; } catch (x) {} });
            b.addEventListener('dragend', () => { b.style.opacity = ''; dragKey = null; });
            b.addEventListener('dragover', e => { e.preventDefault(); });
            b.addEventListener('drop', e => {
                e.preventDefault();
                const targetKey = b.dataset.tab;
                if (!dragKey || dragKey === targetKey || targetKey === 'more') return;
                const order = tabOrder().filter(t => t !== dragKey);
                const idx = order.indexOf(targetKey);
                order.splice(idx, 0, dragKey);
                store.set('tabOrder', order);
                rebuildTabs();
            });
        });
    }
    function rebuildTabs() {
        paintTabs(true);
        render();
    }
    // Draws the bottom tab bar when it is missing or the wide/compact set changed (TCD 0.4.0).
    let _tabsKey = '';
    function paintTabs(force) {
        const bar = panelEl && panelEl.querySelector('#tcd-tabs');
        if (!bar) return;
        const list = barTabs(), key = list.join(',');
        if (force || key !== _tabsKey || !bar.children.length) {
            _tabsKey = key;
            bar.innerHTML = list.map(tabBtnHTML).join('');
            wireTabs();
        }
        const inMore = ui.narrow && !list.includes(ui.tab);
        bar.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.tab === ui.tab || (inMore && b.dataset.tab === 'more')));
    }

    // ---------------------------------------------------------------------
    // Render
    // ---------------------------------------------------------------------
    function render() {
        if (!panelEl) return;
        if (ui.more && !ui.narrow) ui.more = false;
        paintTabs();
        if (ui.more) panelEl.querySelectorAll('#tcd-tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === 'more'));
        paintHubHeader();
        paintChips();
        paintUpdateBar();
        paintHubBars();
        const body = panelEl.querySelector('#tcd-body'); if (!body) return;
        // MORE (compact): the tabs that don't fit the bar, as the Suite's grid of tiles
        if (ui.more) {
            // TCD 0.6.0 EDIT TABS (user, Dec 7 2026: "Dragging and reordering tabs doesn't work on PDA. Need an alternative
            // method of doing it. History and later tabs also need a way of being reordered to the front." - chose
            // Option 1: an Edit list in More). Dragging uses the browser's mouse drag-and-drop, which touch screens
            // don't send, so More › Edit lists every tab with ▲ ▼ buttons. The first four are the bar's tabs (a divider
            // marks the line); moving a tab above it puts it in the bar. Same stored order ('tabOrder') the desktop
            // drag uses, so both stay in step.
            if (ui.tabEdit) {
                const order = tabOrder();
                const rows = order.map((t, i) => (i === COMPACT_MAIN_TABS ? `<div class="tcd-tediv">Under More</div>` : '') +
                    `<div class="tcd-terow${i < COMPACT_MAIN_TABS ? ' inbar' : ''}"><span class="ic">${TAB_ICONS[t]}</span>
                        <div class="nm">${TAB_LABELS[t]}<small>${i < COMPACT_MAIN_TABS ? 'In the bar · ' + (i + 1) : 'More'}</small></div>
                        <button type="button" class="tcd-btn ghost" data-tmove="${t}" data-dir="-1" aria-label="Move ${TAB_LABELS[t]} up" ${i === 0 ? 'disabled' : ''}>▲</button>
                        <button type="button" class="tcd-btn ghost" data-tmove="${t}" data-dir="1" aria-label="Move ${TAB_LABELS[t]} down" ${i === order.length - 1 ? 'disabled' : ''}>▼</button>
                    </div>`).join('');
                body.innerHTML = `<div class="tcd-sh">Edit tabs</div>
                    <div class="tcd-note" style="margin-bottom:6px;">The first ${COMPACT_MAIN_TABS} sit in the bar; the rest are under More. On a wide panel all tabs show in this order.</div>
                    <div class="tcd-tedit">${rows}</div>
                    <div class="tcd-row" style="margin-top:10px;gap:8px;justify-content:space-between;">
                        <button type="button" class="tcd-btn ghost" id="tcd-tedit-reset">Reset order</button>
                        <button type="button" class="tcd-btn" id="tcd-tedit-done">Done</button>
                    </div>`;
                body.querySelectorAll('[data-tmove]').forEach(b => b.addEventListener('click', () => {
                    const o = tabOrder(), i = o.indexOf(b.dataset.tmove), j = i + Number(b.dataset.dir);
                    if (i < 0 || j < 0 || j >= o.length) return;
                    [o[i], o[j]] = [o[j], o[i]];
                    store.set('tabOrder', o);
                    paintTabs(true); render();
                }));
                body.querySelector('#tcd-tedit-reset').addEventListener('click', () => { store.del('tabOrder'); paintTabs(true); render(); });
                body.querySelector('#tcd-tedit-done').addEventListener('click', () => { ui.tabEdit = false; render(); });
                return;
            }
            const rest = tabOrder().slice(COMPACT_MAIN_TABS);
            body.innerHTML = `<div class="tcd-sh">More</div><div class="tcd-more">${rest.map(t => `<button type="button" data-tab="${t}" class="${t === ui.tab ? 'on' : ''}"><span>${TAB_ICONS[t]}</span>${TAB_LABELS[t]}</button>`).join('')}</div>
                <div style="text-align:center;margin-top:10px;"><button type="button" class="tcd-btn ghost" id="tcd-tedit">✎ Edit tabs</button></div>
                <div class="tcd-note" style="text-align:center;margin-top:6px;">Choose the order, and which ${COMPACT_MAIN_TABS} tabs stay in the bar.</div>`;
            body.querySelectorAll('.tcd-more button').forEach(b => b.addEventListener('click', () => { ui.more = false; ui.tab = b.dataset.tab; store.set('tab', ui.tab); render(); }));
            body.querySelector('#tcd-tedit').addEventListener('click', () => { ui.tabEdit = true; render(); });
            return;
        }

        // TCD: signed out -> the sign-in screen on every tab (Settings keeps this device's own settings below it).
        if (!hubSession() && ui.tab !== 'settings') { body.innerHTML = signInHTML(); wireSignIn(body); return; }
        // 0.8.0/0.8.1: signed in, not a director, and nothing is shared with this player (yet, or any more)
        if (state.error === 'NO_SHARE' && ui.tab !== 'settings') {
            body.innerHTML = `<div class="tcd-empty">No company is shared with you.<br>
                <div class="tcd-note" style="max-width:420px;margin:8px auto;">${state.viewMsg ? escapeHTML(state.viewMsg) + ' ' : ''}A company's director can share it with you from the Hub (Account › Sharing). Log out from Settings.</div>
                <button class="tcd-btn ghost" id="tcd-retry">Check again</button></div>`;
            // one `me` request; not tied to the refresh cooldown, so the button always does something
            body.querySelector('#tcd-retry').addEventListener('click', e => { e.currentTarget.disabled = true; loadData(true).catch(err => logErr('check shares', err)); }); return;
        }
        if (state.error === 'NO_DAY' && !state.data && ui.tab !== 'settings') {
            const sh = hubViewing();   // 0.8.0 wording for a shared company; 0.8.2: Update HUB allowed there too
            body.innerHTML = `<div class="tcd-empty">The Hub has no record for ${sh ? escapeHTML(hubCompany().name) : 'your company'} yet.<br>
                <div class="tcd-note" style="max-width:420px;margin:8px auto;">${sh ? 'The director\'s first record is collected right after they sign in, then every day from 18:05 TCT.' : 'The first one is collected right after sign-in, then every day from 18:05 TCT.'}</div>
                <button class="tcd-btn ghost" id="tcd-pull2">Update HUB</button></div>`;
            const p2 = body.querySelector('#tcd-pull2'); if (p2) p2.addEventListener('click', e => hubPullData(e.currentTarget)); return;
        }
        if (state.error && state.error !== 'NO_SESSION' && state.error !== 'NO_DAY' && state.error !== 'NO_SHARE' && ui.tab !== 'settings') {
            body.innerHTML = `<div class="tcd-empty">⚠ ${escapeHTML(state.error)}<br><br><button class="tcd-btn ghost" id="tcd-retry">Retry</button></div>`;
            body.querySelector('#tcd-retry').addEventListener('click', hubRefresh); return;
        }
        // A bug in one tab must never leave the whole console stuck. Render inside a
        // guard and surface the error instead of dying mid-paint.
        try {
        if (ui.tab === 'roster') renderRoster(body);
        else if (ui.tab === 'training') renderTraining(body);
        else if (ui.tab === 'advisor') renderAdvisor(body);
        else if (ui.tab === 'employee') renderEmployee(body);
        else if (ui.tab === 'applications') renderHiring(body);
        else if (ui.tab === 'history') renderHistory(body);
        else if (ui.tab === 'rankings') renderRankings(body);   // 0.11.0
        else if (ui.tab === 'stock') renderStock(body);
        else if (ui.tab === 'settings') renderSettings(body);
        paintTabSummary(body);       // TCD 0.6.0 one-line summary at the top of the tab
        applyCollapsibleSections(body);
        tcdCardTables(body);          // v1.89.0: narrow panel — wide tables become cards
        } catch (err) {
            try {
                body.innerHTML = `<div class="tcd-empty">⚠ This tab hit an error and couldn't render.<br>
                    <div class="tcd-note" style="max-width:420px;margin:8px auto;">${escapeHTML(String(err && err.message || err))}</div>
                    <div style="margin-top:10px;"><button class="tcd-btn ghost" id="tcd-refresh">Refresh</button></div></div>`;
            } catch (e2) { /* nothing more we can do */ }
            logErr('render: ' + ui.tab, err);
            try { console.error('[Company Director] render error in tab "' + ui.tab + '":', err); } catch (e3) {}
        }
    }
    // ---------------------------------------------------------------------
    // TCD 0.6.0 ONE-LINE TAB SUMMARIES (user, Dec 7 2026, suggestion 6: "Yes"). A short status line at the top of each
    // tab, built from the same Hub record and History copy the tab reads - nothing extra is fetched. Parts that have
    // no data are left out; a tab with nothing to say gets no line.
    // ---------------------------------------------------------------------
    function tabSummaryParts(tab) {
        const p = (state.data && state.data.profile) || {}, det = (state.data && state.data.detailed) || {};
        const emps = state.data ? empList() : [];
        const effs = emps.map(e => Number(e.effectiveness && e.effectiveness.total)).filter(n => !isNaN(n));
        const avgEff = effs.length ? Math.round(effs.reduce((a, b) => a + b, 0) / effs.length) : null;
        const below = emps.filter(e => reqStatsFor(e.position).some(r => belowReq(e[STAT_FIELD[r.stat]], r.req)));
        const trains = Number(det.trains_available);
        const out = [];
        const add = (txt, cls) => { if (txt) out.push({ txt, cls }); };
        if (tab === 'advisor') {
            const o = starOutlook();
            const pct = o.cmpDays && o.cmpPrev > 0 ? Math.round((o.cmpCur / o.cmpPrev - 1) * 100) : null;
            if (o.days) add('This week ' + moneyShort(o.soFar) + ' so far');
            if (pct !== null) add((pct >= 0 ? '+' : '') + pct + '% vs last week', pct >= 0 ? 'good' : 'bad');
            const ms = o.rerank - Date.now(); add('re-rank in ' + (Math.floor(ms / 864e5) ? Math.floor(ms / 864e5) + 'd ' : '') + Math.floor((ms % 864e5) / 36e5) + 'h');
        } else if (tab === 'roster') {
            if (p.employees_hired != null) add(p.employees_hired + '/' + (p.employees_capacity ?? '?') + ' staff');
            if (avgEff !== null) add('avg eff ' + avgEff);
            if (emps.length) add(below.length ? below.length + ' below requirements' : 'all requirements met', below.length ? 'warn' : 'good');
        } else if (tab === 'employee') {
            const sorted = emps.filter(e => e.effectiveness).sort((a, b) => (a.effectiveness.total || 0) - (b.effectiveness.total || 0));
            if (sorted.length) {
                add(sorted.length + ' employees');
                add('lowest ' + (sorted[0].name || sorted[0].id) + ' ' + (sorted[0].effectiveness.total ?? '—'), 'warn');
                const top = sorted[sorted.length - 1]; add('highest ' + (top.name || top.id) + ' ' + (top.effectiveness.total ?? '—'), 'good');
            }
        } else if (tab === 'training') {
            if (!isNaN(trains)) add(fmt(trains) + ' trains available');
            let need = 0, unreach = 0;
            below.forEach(e => { const t = trainsToMeetHomeReqs(e, e.position, e.position); if (t && t.trains === Infinity) unreach++; else if (t && t.trains) need += t.trains; });
            if (emps.length) add(need ? fmt(need) + ' trains to all requirements' : (unreach ? '' : 'all requirements met'), need ? 'warn' : 'good');
            if (unreach) add(unreach + ' unreachable in-role', 'bad');
        } else if (tab === 'wages') {
            const w = emps.reduce((t, e) => t + (Number(e.wage) || 0), 0);
            if (emps.length) add('Wages ' + moneyShort(w) + '/day');
            const inc = Number(p.daily_income);
            if (emps.length && inc > 0) add(Math.round(w / inc * 100) + '% of daily income');
        } else if (tab === 'applications') {
            const apps = (state.data && state.data.applications) || [];
            const open = apps.filter(a => !a.status || a.status === 'active');
            add(open.length ? open.length + ' application' + (open.length === 1 ? '' : 's') + ' waiting' : 'No applications waiting', open.length ? 'warn' : '');
        } else if (tab === 'finance') {
            const bank = det.company_bank ?? det.company_funds;
            if (bank != null) add('Bank ' + moneyShort(bank));
            const h = loadHistory(); const last = Object.keys(h).filter(k => !h[k].weekly).sort().pop();
            if (last && h[last].netProfit != null) add(histDM(last) + ' profit ' + moneyShort(h[last].netProfit), h[last].netProfit >= 0 ? 'good' : 'bad');
            if (p.daily_income != null) add('income ' + moneyShort(p.daily_income) + '/day');
        } else if (tab === 'stock') {
            // 0.9.1 (user, Dec 15 2026: "This needs to be a daily amount."): made / sold are the LATEST day's amounts, not
            // the 7-day averages (those stay on the Made / day tile, which says so)
            const S = stockData(), N = S && S.now, D0 = S && S.days && S.days[0];
            if (N) { add(qty(N.used) + ' in stock'); if (N.fill != null) add('storage ' + pctOf(N.fill), N.fill >= stockAlertCfg().level ? 'bad' : ''); }
            if (D0) {
                const tot = f => { let t = 0, any = false; Object.keys(D0.items || {}).forEach(n => { const v = D0.items[n][f]; if (v != null) { t += v; any = true; } }); return any ? t : null; };
                const made = Object.keys(D0.items || {}).some(n => D0.items[n].made == null) ? null : tot('made'), sold = tot('sold');
                add(histDM(D0.day) + ': ' + ML().toLowerCase() + ' ' + (made == null ? '—' : qty(made)) + ' · sold ' + (sold == null ? '—' : qty(sold)));
            }
        } else if (tab === 'history') {
            // 0.14.0: Finance (the old History tab) - the bank, the latest day's profit and this week's so far
            const h = loadHistory(); const last = Object.keys(h).filter(k => !h[k].weekly).sort().pop();
            const bank = det.company_bank ?? det.company_funds;
            if (bank != null) add('Bank ' + moneyShort(bank));
            if (last && h[last].netProfit != null) add(histDM(last) + ' profit ' + moneyShort(h[last].netProfit), h[last].netProfit >= 0 ? 'good' : 'bad');
            const wk = weekEndKeyFor(tornDayKey(Date.now())), W = buildWeekly(h, wk);
            if (W) add('this week ' + moneyShort(W.profitSum) + ' so far', W.profitSum >= 0 ? 'good' : 'bad');
        } else if (tab === 'settings') {
            // (who is signed in is the first section right below, so the line is about this device instead)
            if (histHubOnly()) add('History read from the Hub');
            else { const h = loadHistory(); const n = Object.keys(h).filter(k => !h[k].weekly).length; add('History: ' + n + ' day' + (n === 1 ? '' : 's') + ' saved on this device'); }
            add(hubViewing() ? 'Director\'s settings' : 'Settings sync ' + (hubSyncOn() ? 'on' : 'off'));   // 0.8.0
        }
        // TCD 0.7.0: where the staff numbers come from, when they are newer than the day's record
        if (['roster', 'employee', 'training', 'advisor', 'wages'].includes(tab) && state.data) {
            if (state.data._pageAt) add('stats from Torn page ' + TCT(state.data._pageAt), 'warn');
            else if (state.staffAt) add('staff updated ' + TCT(state.staffAt));
        }
        return out;
    }
    function paintTabSummary(body) {
        try {
            if (!hubSession() || ui.more) return;
            if (ui.tab !== 'settings' && !state.data) return;
            const parts = tabSummaryParts(ui.tab);
            if (!parts.length) return;
            body.insertAdjacentHTML('afterbegin', `<div class="tcd-tabsum">${parts.map(x => `<span${x.cls ? ` class="${x.cls}"` : ''}>${escapeHTML(x.txt)}</span>`).join('<i>·</i>')}</div>`);
        } catch (err) { logErr('tab summary', err); }
    }

    // ---------------------------------------------------------------------
    // Collapsible sections.
    //
    // Rather than rewriting every tab's markup, this runs after a tab renders: each
    // `.tcd-h` heading becomes a toggle, and everything between it and the next
    // heading (within the same parent) is wrapped in a collapsible body. Moving the
    // nodes with appendChild preserves any event listeners already attached.
    // State is keyed on tab + heading label so it persists across renders/reloads.
    // ---------------------------------------------------------------------
    function secState() { return store.get('secCollapsed', {}) || {}; }
    function secKey(tab, label) { return tab + '|' + label; }
    // Heading text without counts/flags, so a changing badge can't orphan the state.
    function secLabel(h) {
        const clone = h.cloneNode(true);
        clone.querySelectorAll('.tcd-flag, .tcd-note, button, input, select').forEach(n => n.remove());
        return (clone.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    }
    function applyCollapsibleSections(body) {
        if (!body) return;
        const state = secState();
        const heads = Array.prototype.slice.call(body.querySelectorAll('.tcd-h'));
        heads.forEach(h => {
            if (h.dataset.secWired) return;
            const label = secLabel(h);
            if (!label) return;
            const key = secKey(ui.tab, label);

            // Collect following siblings up to the next heading.
            const wrap = document.createElement('div');
            wrap.className = 'tcd-sec';
            let n = h.nextSibling;
            while (n) {
                if (n.nodeType === 1) {
                    // Stop at the next heading, and also at any container that HOLDS a
                    // heading (e.g. the two-column split on Advisor/Roster). Swallowing
                    // such a container would collapse the sections nested inside it.
                    const isHead = n.classList && n.classList.contains('tcd-h');
                    const holdsHead = n.querySelector && n.querySelector('.tcd-h');
                    // v1.84.1: an element marked tcd-sec-stop ends the section too. A section
                    // otherwise runs to the next heading, so content that has no heading of
                    // its own (the History date table, which follows the Trends charts) was
                    // swallowed by the heading above it and vanished when that was collapsed.
                    const isStop = n.classList && n.classList.contains('tcd-sec-stop');
                    if (isHead || holdsHead || isStop) break;
                }
                const next = n.nextSibling;
                wrap.appendChild(n);
                n = next;
            }
            if (!wrap.childNodes.length) return;   // nothing to collapse
            if (h.nextSibling) h.parentNode.insertBefore(wrap, h.nextSibling);
            else h.parentNode.appendChild(wrap);

            // TCD 0.4.0: in a compact panel sections start folded except the first on the tab, so a tab opens as a
            // short list of fold bars (Suite compact pattern); a section the player opened/closed keeps that choice.
            const firstOnTab = !heads.some((x, i) => i < heads.indexOf(h) && x.dataset.secWired);
            const collapsed = key in state ? state[key] === true : (ui.narrow && !firstOnTab);
            wrap.style.display = collapsed ? 'none' : '';
            h.classList.toggle('open', !collapsed);
            h.classList.add('tcd-h-toggle');
            h.dataset.secWired = '1';
            h.dataset.secKey = key;
            // TCD 0.4.0: a one-line summary on the right of the fold bar (Suite fold "meta"), from data-meta
            if (h.dataset.meta && !h.querySelector('.tcd-fmeta')) {
                const mt = document.createElement('span'); mt.className = 'tcd-fmeta'; mt.textContent = h.dataset.meta; h.appendChild(mt);
                h.classList.add('has-meta');
            }
            const chev = document.createElement('span');
            chev.className = 'tcd-chev';
            chev.textContent = collapsed ? '▸' : '▾';
            h.insertBefore(chev, h.firstChild);

            h.addEventListener('click', e => {
                // Don't hijack clicks on controls placed inside a heading.
                if (e.target.closest && e.target.closest('button, input, select, a')) return;
                const st = secState();
                const nowCollapsed = wrap.style.display !== 'none';
                st[key] = nowCollapsed;
                store.set('secCollapsed', st);
                wrap.style.display = nowCollapsed ? 'none' : '';
                chev.textContent = nowCollapsed ? '▸' : '▾';
                h.classList.toggle('open', !nowCollapsed);
            });
        });
    }

    // ---------------------------------------------------------------------
    // HEADER + HUB BARS + SIGN-IN (TCD 0.1.0; examples approved on the "Torn Company Director Screens" canvas:
    // Header states 1-4, Signed out).
    // ---------------------------------------------------------------------
    const TCT = ms => { const d = new Date(ms); return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0') + ' TCT'; };
    function dayWord(ms) {
        const k = new Date(ms).toISOString().slice(0, 10), now = new Date().toISOString().slice(0, 10);
        const y = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
        return k === now ? 'today' : k === y ? 'yesterday' : new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
    }
    // STATUS CHIPS (TCD 0.4.0, Suite chip bar): company, rating, staff, today's income - from the snapshot on screen.
    // Each opens the tab that explains it. Nothing here is new data; it is the same snapshot the tabs read.
    function paintChips() {
        if (!panelEl) return;
        const box = panelEl.querySelector('#tcd-chips2'), who = panelEl.querySelector('#tcd-who');
        const c = hubSession() ? hubCompany() : null;   // 0.8.0: the shared company when one is open
        if (who) who.textContent = c && c.name ? c.name : '';
        if (!box) return;
        const p = state.data && state.data.profile;
        let html = '';
        if (p && hubSession()) {
            const hired = Number(p.employees_hired), cap = Number(p.employees_capacity);
            if (p.rating != null) html += `<span class="tcd-chip" data-go="finance" title="Company rating">★ ${escapeHTML(String(p.rating))}</span>`;
            if (hired) html += `<span class="tcd-chip" data-go="roster" title="Employees hired / capacity"><i class="tcd-dot ${cap && hired >= cap ? 'ok' : 'warn'}"></i>${fmt(hired)}${cap ? ' / ' + fmt(cap) : ''} staff</span>`;
            if (p.daily_income != null) html += `<span class="tcd-chip" data-go="finance" title="Daily income on the snapshot">${escapeHTML(moneyShort(p.daily_income))} / day</span>`;
            if (p.weekly_income != null) html += `<span class="tcd-chip" data-go="history" title="Weekly income on the snapshot">${escapeHTML(moneyShort(p.weekly_income))} / wk</span>`;
        }
        if (box.innerHTML !== html) box.innerHTML = html;
    }
    function moneyShort(n) {
        n = Number(n) || 0; const a = Math.abs(n), sg = n < 0 ? '-' : '';
        return sg + '$' + (a >= 1e9 ? (a / 1e9).toFixed(2).replace(/\.?0+$/, '') + 'b' : a >= 1e6 ? (a / 1e6).toFixed(1).replace(/\.0$/, '') + 'm' : a >= 1e3 ? Math.round(a / 1e3) + 'k' : String(Math.round(a)));
    }
    let _cdTimer = null;
    function paintHubHeader() {
        if (!panelEl) return;
        const sub = panelEl.querySelector('#tcd-sub'), btn = panelEl.querySelector('#tcd-hrefresh');
        const wait = hubRefreshWait();
        if (btn) { btn.classList.toggle('off', wait > 0 || state.loading); btn.setAttribute('aria-label', wait > 0 ? 'Refresh, available again in ' + Math.ceil(wait / 1000) + ' seconds' : 'Refresh'); btn.title = wait > 0 ? 'Refresh (cooldown)' : (liveOwn() ? 'Refresh from Torn' : 'Refresh from the Hub'); }
        if (!sub) return;
        sub.classList.toggle('amber', !!state.cachedWhy);
        // TCD 0.4.0: the Hub status is the first chip (dot: green = Hub snapshot, amber = saved copy, grey = none)
        const m = hubMe(), warn = hubSession() && m && m.warning;
        const dot = `<i class="tcd-dot ${warn ? 'bad' : state.cachedWhy ? 'warn' : state.fetchedAt ? 'ok' : ''}"></i>`;
        // 0.13.0: the time of the newest reading - "Live" when a live reading (script refresh / Hub backup) is newer
        // than the day's record
        const nt = Math.max(state.fetchedAt || 0, state.staffAt || 0), live = (state.staffAt || 0) > (state.fetchedAt || 0);
        if (state.loading) sub.innerHTML = '<span class="tcd-spin"></span>Loading';
        else if (wait > 0) {
            const sec = Math.ceil(wait / 1000);
            sub.innerHTML = dot + (nt ? escapeHTML(dayWord(nt) + ' ' + TCT(nt)) + ' · ' : '') + '↻ ' + Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
        } else if (nt) sub.innerHTML = dot + (state.cachedWhy ? 'Saved copy · ' : live ? 'Live · ' : 'Hub · ') + escapeHTML(dayWord(nt) + ' ' + TCT(nt));
        else sub.innerHTML = dot + (hubSession() ? 'Hub' : 'Not signed in');
        // tick the countdown once a second while it runs (only the header is repainted)
        if (wait > 0 && !_cdTimer) _cdTimer = setInterval(() => { if (!panelEl || hubRefreshWait() <= 0) { clearInterval(_cdTimer); _cdTimer = null; } paintHubHeader(); }, 1000);
    }
    const ICON_WARN = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#f87171" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l10 18H2z"></path><path d="M12 10v5M12 18h.01"></path></svg>';
    const ICON_SHARE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#8ab4f8" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"></circle><circle cx="6" cy="12" r="3"></circle><circle cx="18" cy="19" r="3"></circle><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"></path></svg>';
    const ICON_CLOCK = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#f0c060" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="M12 7v5l3 2"></path></svg>';
    function paintHubBars() {
        if (!panelEl) return;
        const box = panelEl.querySelector('#tcd-hubbar'); if (!box) return;
        let html = '';
        const m = hubMe();
        // Collection warning (from the Hub's `me`): shown on every tab until it clears.
        // 0.8.0: a shared company - whose it is and that it is read-only (shown on every tab)
        if (hubSession() && hubViewing()) {
            const c = hubCompany();
            html += `<div class="tcd-hb blue" role="status">${ICON_SHARE}<div style="min-width:0"><b>Shared with you · read-only</b>${escapeHTML(c.name)}${c.owner ? ' · shared by ' + escapeHTML(c.owner) : ''}</div>
                ${hubShared().length + (hubOwnCo() ? 1 : 0) > 1 ? '<button class="tcd-btn ghost" id="tcd-bar-switch">Switch</button>' : ''}</div>`;
        }
        if (state.viewMsg && !hubViewing() && state.error !== 'NO_SHARE') {
            html += `<div class="tcd-hb amber" role="status">${ICON_CLOCK}<div style="min-width:0"><b>Sharing ended</b>${escapeHTML(state.viewMsg)}</div>
                <button class="tcd-btn ghost" id="tcd-bar-ok">OK</button></div>`;
        }
        // 0.9.0 D: stock alerts from the latest record (storage over the chosen level, a sell-out), until OK for that record
        const sa = hubSession() && state.data ? stockAlertsLocal() : [];
        const saSig = (state.day || '') + '|' + sa.map(a => a.kind).join(',');
        // (not on the Stock tab itself, which lists the same alerts at its top)
        if (sa.length && store.get('stockAlertSeen', '') !== saSig && !(ui.tab === 'stock' && !ui.more)) {
            html += `<div class="tcd-hb amber" role="alert">${ICON_WARN}<div style="min-width:0"><b>${sa.length > 1 ? 'Stock alerts' : sa[0].kind === 'storage' ? 'Storage alert' : 'Sold out'}</b>${sa.map(a => escapeHTML(a.text)).join('<br>')}</div>
                <button class="tcd-btn ghost" id="tcd-bar-stock">OK</button></div>`;
        }
        const w = hubSession() && m && m.warning;
        if (w) {
            const keyBad = w.kind === 'key' || w.kind === 'level';
            // 0.8.0/0.8.2: on a shared company a key problem is the director's to fix (no button); a missing day can be
            // retried with Update HUB like the director can
            html += `<div class="tcd-hb red" role="alert">${ICON_WARN}<div style="min-width:0"><b>Collection problem</b>${escapeHTML(w.text)}</div>
                ${hubViewing() && keyBad ? '' : `<button class="tcd-btn ghost" id="${keyBad ? 'tcd-bar-signin' : 'tcd-bar-pull'}">${keyBad ? 'Sign in again' : 'Update HUB'}</button>`}</div>`;
        }
        // 0.13.0: the live refresh - no key on this desktop yet, or what went wrong
        if (state.liveMsg && liveOwn()) {
            html += state.liveMsg === 'NO_KEY'
                ? `<div class="tcd-hb amber" role="status">${ICON_CLOCK}<div style="min-width:0"><b>Live refresh needs your API key</b>Add it once in Settings; it stays on this device and is only sent to Torn. Until then the refresh shows the Hub's latest reading.</div><button class="tcd-btn ghost" id="tcd-bar-key">Add key</button></div>`
                : `<div class="tcd-hb amber" role="status">${ICON_CLOCK}<div style="min-width:0"><b>Live refresh</b>${escapeHTML(state.liveMsg)}</div><button class="tcd-btn ghost" id="tcd-bar-liveok">OK</button></div>`;
        }
        // Viewing the saved copy, and why.
        if (state.cachedWhy && state.data) {
            html += `<div class="tcd-hb amber" role="status">${ICON_CLOCK}<div style="min-width:0"><b>Showing saved data</b>The Hub didn't answer (${escapeHTML(state.cachedWhy)}), so this is the copy saved on this device from ${escapeHTML(dayWord(state.fetchedAt) + ' ' + TCT(state.fetchedAt))}. Tap refresh to try again.</div></div>`;
        }
        if (box.innerHTML === html) return;
        box.innerHTML = html;
        const pb = box.querySelector('#tcd-bar-pull'); if (pb) pb.addEventListener('click', () => hubPullData(pb));
        const sb = box.querySelector('#tcd-bar-signin'); if (sb) sb.addEventListener('click', () => { hubClearLocal(); state.error = 'NO_SESSION'; render(); });
        const sw = box.querySelector('#tcd-bar-switch'); if (sw) sw.addEventListener('click', () => { ui.more = false; ui.tab = 'settings'; store.set('tab', ui.tab); render(); });
        const okb = box.querySelector('#tcd-bar-ok'); if (okb) okb.addEventListener('click', () => { state.viewMsg = ''; paintHubBars(); });
        const stb = box.querySelector('#tcd-bar-stock'); if (stb) stb.addEventListener('click', () => { store.set('stockAlertSeen', saSig); paintHubBars(); });
        const kb = box.querySelector('#tcd-bar-key'); if (kb) kb.addEventListener('click', () => { ui.more = false; ui.tab = 'settings'; store.set('tab', ui.tab); render(); });
        const lo = box.querySelector('#tcd-bar-liveok'); if (lo) lo.addEventListener('click', () => { state.liveMsg = ''; paintHubBars(); });
    }
    async function hubRefresh() {
        if (state.loading || hubRefreshWait() > 0) { paintHubHeader(); return; }
        store.set('hubRefreshAt', Date.now());
        // 0.13.0: the director's own company -> live from Torn (sent to the Hub); a shared company -> the Hub again
        if (liveOwn() && liveKey()) { await liveRefresh('button'); if (state.liveMsg) store.del('hubRefreshAt'); paintHubHeader(); return; }
        if (liveOwn()) state.liveMsg = 'NO_KEY';
        try { await loadData(true); } catch (err) { /* surfaced by render */ }
        // A refresh that didn't reach the Hub doesn't start the cooldown, so "Tap refresh to try again" works at once.
        if (state.cachedWhy || (state.error && !state.data)) { store.del('hubRefreshAt'); paintHubHeader(); }
    }
    // UPDATE HUB (was "Pull Data", user Dec 6 2026; renamed Dec 7 2026: "If not [by 19:00], add a manual 'Update HUB'
    // button with an alert that it failed to pull todays data."). Asks the Hub to read Torn now (once every 10
    // minutes): today's record missing -> the daily read (the Hub refuses figures Torn hasn't processed yet); today's
    // record stored -> an update of employees and trains (a stored day's figures never change). Then re-reads the Hub.
    async function hubPullData(btn) {
        // 0.8.2 (user, Dec 15 2026: "Allow actions that are restricted to directors to shared members. None of these actions actually change anything related to the business"): a shared company's Update HUB runs on the Hub with the director's stored key and shares their
        // 10-minute wait. (0.8.0 had blocked it.)
        if (btn) { btn.disabled = true; btn.textContent = 'Updating…'; }
        let msg = '';
        try {
            // [Hub API call - TornCompanyDirector]
            const r = await hubApi('pull', {});
            if (r.ok) {
                const c = (r.result && r.result.company) || '', st = (r.result && r.result.staff) || '';
                msg = c === 'done' || st === 'day' ? 'Today\'s record is stored.'
                    : st === 'done' ? 'The Hub read the company from Torn.'
                    : c === 'notyet' ? 'Torn is still showing yesterday\'s figures. Try again in a few minutes.'
                    : (c.indexOf('fail') === 0 || st.indexOf('fail') === 0) ? 'Torn didn\'t answer: ' + (c.indexOf('fail') === 0 ? c : st).slice(6)
                    : 'Nothing new.';
                store.del('hubLastOk');
                await loadData(true);
            } else msg = r.retry_in ? 'Update HUB can be used again in ' + Math.max(1, Math.ceil(r.retry_in / 1000)) + ' s.' /* 0.11.1: the Hub's wait is at most a minute now, so seconds */ : (r.error || 'Could not update.');
        } catch (e) { msg = e.message === 'NO_SESSION' ? 'Signed out of the Hub.' : 'The Hub couldn\'t be reached (' + e.message + ').'; }
        state.pullMsg = msg;
        render();
    }

    // SIGNED OUT: sign in to the Hub with a Torn API key. The key is sent to the Hub; 0.13.0: a director's desktop keeps it
    // on this device for the live refresh.
    function signInHTML() {
        const pda = !!pdaKey();
        return `<div style="padding:4px 2px;max-width:520px;margin:0 auto;">
            <div style="color:#f0a020;font-weight:700;font-size:15px;">Sign in to the Hub</div>
            <div class="tcd-note" style="margin:4px 0 10px;font-size:12px;">The Hub records your company once a day from 18:05 Torn time, whether or not you have Torn open. Sign in with your Torn API key to see your company's records.</div>
            ${state.signinMsg ? `<div class="tcd-hb red" style="border:1px solid #f87171;border-radius:8px;margin-bottom:10px;">${ICON_WARN}<div>${escapeHTML(state.signinMsg)}</div></div>` : ''}
            <div class="tcd-kv">
                <div><span>Data storage</span><span>Your API key, encrypted. Your company's daily record. The public list of companies of your type.</span></div>
                <div><span>Data sharing</span><span>Your company's record: only your company's director, and players they share it with. The public company list: signed-in directors with the same company type.</span></div>
                <div><span>Purpose of use</span><span>Daily company history and star-rating tracking.</span></div>
                <div><span>Key storage</span><span>Stored encrypted on the Hub, used only by the Hub. Remove it at any time from Settings.</span></div>
                <div><span>Key access level</span><span>Limited Access. A director's company data needs it.</span></div>
                <div><span>Who can sign in</span><span>Any player. Directors' companies are recorded; other players see only companies a director has shared with them (read-only), and their key is only checked, not stored.</span></div>
            </div>
            ${pda ? `<button class="tcd-btn" id="tcd-si-pda" style="width:100%;min-height:44px;">Sign in with Torn PDA's key</button>
                <div class="tcd-note" style="margin:8px 0 4px;">Or use another key:</div>` : ''}
            <div class="tcd-row" style="margin-bottom:4px;">
                <input class="tcd-input" id="tcd-key-in" type="password" placeholder="Torn API key (16 characters)" maxlength="16" autocomplete="off" spellcheck="false" style="flex:1;min-height:40px;">
                <button class="tcd-btn" id="tcd-key-save" style="min-height:40px;">Sign in</button>
            </div>
            <div class="tcd-note" id="tcd-key-msg" style="min-height:14px;"></div>
            <div class="tcd-note" style="margin-top:6px;">Nothing is collected until you sign in. Signing in on a second device uses the same account; it does not create a second copy of your data.</div>
        </div>`;
    }
    function wireSignIn(root) {
        const btn = root.querySelector('#tcd-key-save'), inp = root.querySelector('#tcd-key-in'), msg = root.querySelector('#tcd-key-msg');
        const pdaBtn = root.querySelector('#tcd-si-pda');
        if (!btn || !inp) return;
        const say = (t, ok) => { if (msg) msg.innerHTML = `<span style="color:${ok ? '#4ade80' : '#f87171'};">${escapeHTML(t)}</span>`; };
        const go = async key => {
            key = String(key || '').trim();
            if (!/^[A-Za-z0-9]{16}$/.test(key)) { say('Torn API keys are exactly 16 letters and numbers.', false); return; }
            btn.disabled = true; if (pdaBtn) pdaBtn.disabled = true; say('Signing in…', true);
            try {
                // [Hub API call - TornCompanyDirector] POST /login (the key is checked by the Hub and stored there, encrypted)
                const d = await hubSignIn(key);
                inp.value = '';
                if (!d.ok) { say(d.error || 'Sign-in failed.', false); btn.disabled = false; if (pdaBtn) pdaBtn.disabled = false; return; }
                say(d.me.director ? 'Signed in as ' + d.me.name + ' [' + d.me.id + '], director of ' + (d.me.company ? d.me.company.name : '?') + '.'
                    : 'Signed in as ' + d.me.name + ' [' + d.me.id + ']. ' + (d.shared && d.shared[0] ? 'Viewing ' + d.shared[0].company_name + ' (read-only).' : 'No company is shared with you yet.') + ' Your key was not stored.', true);   // 0.8.0/0.8.1
                state.error = null; store.del('hubLastOk');
                setTimeout(() => loadData(true), 1500);     // the Hub collects today's record right after sign-in
            } catch (e) { say('The Hub couldn\'t be reached (' + e.message + ').', false); btn.disabled = false; if (pdaBtn) pdaBtn.disabled = false; }
        };
        btn.addEventListener('click', () => go(inp.value));
        inp.addEventListener('keydown', e => { if (e.key === 'Enter') go(inp.value); });
        if (pdaBtn) pdaBtn.addEventListener('click', () => go(pdaKey()));
    }
    function emptyOrLoad() {
        return (state.loading || (!state.data && !state.error))
            ? `<div class="tcd-empty"><span class="tcd-spin"></span>Loading company data…</div>`
            : `<div class="tcd-empty">No employees found.<br><br><button class="tcd-btn ghost" id="tcd-refresh">Refresh</button></div>`;
    }

    // ---------- 0.14.0 spreadsheet grid helpers ----------
    // sheetHTML({cols: [{k, label, left, pin}], rows: [{cells: [html], attrs, cls, detail}], total: [html] | null,
    //            sortKey, dir, sortable}) -> the shared grid (see the .tcd-sheet styles). Clicking a heading with
    // data-sk sorts; wireSheetSort(body, state, render) toggles the direction on a second click.
    function sheetHTML(o) {
        const cols = o.cols, on = k => o.sortable && o.sortKey === k;
        const th = cols.map((c, i) => `<th class="${[c.left ? 'l' : '', i === 0 ? 'pin' : '', on(c.k) ? 'on' : ''].join(' ')}"${o.sortable && c.k ? ` data-sk="${escapeAttr(c.k)}"` : ''}>${c.label}${on(c.k) ? (o.dir === 1 ? ' ▲' : ' ▼') : ''}</th>`).join('');
        const tr = (r, tot) => `<tr${tot ? ' class="tot"' : r.cls ? ` class="${r.cls}"` : ''}${r.attrs || ''}>` + r.cells.map((v, i) =>
            `<td class="${[cols[i] && cols[i].left ? 'l' : '', cols[i] && cols[i].clip ? 'clipc' : '', i === 0 ? 'pin' : '', !tot && cols[i] && on(cols[i].k) ? 'on' : ''].join(' ')}">${v}</td>`).join('') + '</tr>'
            + (r.detail ? `<tr class="dt"><td class="detail" colspan="${cols.length}"><div class="tcd-sheet-detail">${r.detail}</div></td></tr>` : '');
        return `<div class="tcd-sheet-wrap"${o.id ? ` id="${o.id}"` : ''}><table class="tcd-sheet"><thead><tr>${th}</tr></thead><tbody>`
            + o.rows.map(r => tr(r, false)).join('') + (o.total ? tr({cells: o.total}, true) : '') + '</tbody></table></div>';
    }
    // a number cell: zero greyed, negative red, positive with a + sign when `plus`
    function sheetNum(v, plus) {
        if (v === null || v === undefined || isNaN(Number(v))) return '<span class="z">—</span>';
        const n = Number(v);
        if (n === 0) return '<span class="z">0</span>';
        if (n < 0) return `<span class="neg">−${fmt(-n)}</span>`;
        return (plus ? '+' : '') + fmt(n);
    }
    function wireSheetSort(body, st, defaults) {
        body.querySelectorAll('table.tcd-sheet th[data-sk]').forEach(th => th.addEventListener('click', () => {
            const k = th.dataset.sk;
            if (st.key === k) st.dir *= -1; else { st.key = k; st.dir = (defaults && defaults[k]) || -1; }
            render();
        }));
    }

    // ---------- Roster ----------
    const ROSTER_ACCESSORS = {
        name:    e => (e.name || e.id || '').toLowerCase(),
        position:e => (e.position || '').toLowerCase(),
        total:   e => e._new ? e._new.tot : (e.effectiveness?.total ?? 0),   // 0.16.0: a new hire sorts by the estimate
        ws:      e => e._new ? e._new.ws : (e.effectiveness?.working_stats ?? 0),
        settle:  e => e.effectiveness?.settled_in ?? 0,
        merit:   e => e.effectiveness?.merits ?? 0,
        edu:     e => e.effectiveness?.director_education ?? 0,
        mgmt:    e => e.effectiveness?.management ?? 0,
        addict:  e => e.effectiveness?.addiction ?? 0,
        inact:   e => e.effectiveness?.inactivity ?? 0,
        last:    e => (e.last_action && e.last_action.timestamp) || 0,
    };
    function renderRoster(body) {
        const emps = empList();
        if (!emps.length) { body.innerHTML = emptyOrLoad();  return; }
        if (!ui.rosterView) ui.rosterView = store.get('rosterView', 'current');
        // v1.88.0: the two view buttons are one joined switch (.tcd-seg).
        const tabs = `<div class="tcd-seg">
            <button class="tcd-btn ${ui.rosterView==='current'?'':'ghost'}" id="tcd-rv-cur">Current roster</button>
            <button class="tcd-btn ${ui.rosterView==='suggested'?'':'ghost'}" id="tcd-rv-sug">Suggested roster</button>
            ${mgRole() ? `<button class="tcd-btn ${ui.rosterView==='manager'?'':'ghost'}" id="tcd-rv-mgr">Best manager</button>` : ''}
        </div>`;
        const wireViews = () => {
            body.querySelector('#tcd-rv-cur').addEventListener('click', () => { ui.rosterView='current'; store.set('rosterView','current'); render(); });
            body.querySelector('#tcd-rv-sug').addEventListener('click', () => { ui.rosterView='suggested'; store.set('rosterView','suggested'); render(); });
            const bm = body.querySelector('#tcd-rv-mgr');
            if (bm) bm.addEventListener('click', () => { ui.rosterView='manager'; store.set('rosterView','manager'); render(); });
        };
        if (ui.rosterView === 'suggested') { renderSuggestedRoster(body, tabs); wireViews(); return; }
        if (ui.rosterView === 'manager' && mgRole()) { renderBestManager(body, tabs); wireViews(); return; }
        renderCurrentRoster(body, tabs); wireViews();
    }

    // 0.15.0 BEST MANAGER (Dec 26 2026). User: "Enable this equation into the script and HUB as a "Best Manager"
    // selection, along with the amount of estimated management points they would add. Show examples of this." -
    // approved layout: a third Roster view; tiles (manager now, best manager, Estimate check - "Keep it"); one row per
    // employee tried as the manager - they swap roles with the current manager, everyone else keeps their role; columns
    // As manager (their own total in the manager role), Mgmt pts (the estimated bonus they'd give everyone else),
    // Company eff, vs now; sorted by company total ("Company total"); click a heading to sort; tap a row for who gains
    // what. On a narrow panel (PDA) role and "as manager" move under the name. Uses the MANAGEMENT ESTIMATE; no API calls.
    function bmScenario(c, cur, Mnow) {
        const r = mgRole(); if (mgBaseIn(c, r) === null) return null;
        const isC = e => String(e.id) === String(c.id), isCur = e => cur && String(e.id) === String(cur.id);
        const M = mgProj(c, r, 0, true, Mnow).tot;
        let tot = 0, mg = 0; const per = [];
        empList().forEach(e => {
            const pos = isC(e) ? r : (isCur(e) && !isC(cur)) ? c.position : e.position;
            let pr = isC(e) ? mgProj(c, r, 0, true, Mnow) : mgProj(e, pos, M, false, Mnow);
            if (!pr) pr = { tot: Number(mgEff(e).total) || 0, mg: Number(mgEff(e).management) || 0 };
            tot += pr.tot; if (!isC(e)) mg += pr.mg;
            per.push({ e, pos, tot: pr.tot, mg: pr.mg });
        });
        return { c, M, tot, mg, per, swapTo: cur && !isC(cur) ? c.position : null };
    }
    function renderBestManager(body, tabs) {
        const r = mgRole(), n = mgNow(), cur = n.who, emps = empList();
        const base = emps.reduce((t, e) => t + mgNowTot(e, n).tot, 0);   // planning "now" (options applied)
        const sg = v => v > 0 ? '+' + v : v < 0 ? '−' + (-v) : '0';
        const sc = emps.map(e => bmScenario(e, cur, n.M)).filter(Boolean);
        if (!sc.length) { body.innerHTML = tabs + '<div class="tcd-note">No employee data to compare yet.</div>'; return; }
        const byTot = sc.slice().sort((a, b) => b.tot - a.tot), best = byTot[0], next = byTot[1] || null;
        const isCur = x => cur && String(x.c.id) === String(cur.id), now = sc.find(isCur) || null, chk = mgCheck();
        const nm = x => escapeHTML(x.c.name || x.c.id);
        const tile = (k, v, cls, sub) => `<div class="tcd-card"><div class="k">${k}</div><div class="v ${cls || ''}">${v}</div>${sub ? `<div class="k" style="margin-top:2px;text-transform:none;letter-spacing:0;">${sub}</div>` : ''}</div>`;
        const tiles = `<div class="tcd-cards" style="grid-template-columns:repeat(3,1fr);">
            ${tile(escapeHTML(r) + ' now', cur ? escapeHTML(cur.name || cur.id) : 'None', '', cur ? 'adds ' + (now ? now.mg : 0) + ' mgmt points' : 'no management bonus today')}
            ${tile('Best manager', nm(best), 'good', best === now ? (next ? 'keep · next best ' + nm(next) + ' ' + sg(next.tot - base) : 'keep') : sg(best.tot - base) + ' company eff')}
            ${(chk ? tile('Estimate check', chk.est + (chk.est === chk.rep ? ' = ' : ' vs ') + 'Torn ' + chk.rep, chk.est === chk.rep ? '' : 'amber', chk.est === chk.rep ? "today's bonuses match" : 'off by ' + Math.abs(chk.est - chk.rep) + ' today')
                : tile('Estimate check', '—', '', 'needs a current ' + escapeHTML(r))).replace('class="tcd-card"', 'class="tcd-card wide-n"')}
        </div>`;
        const ACC = { name: x => String(x.c.name || x.c.id).toLowerCase(), role: x => String(x.c.position || '').toLowerCase(), M: x => x.M, mg: x => x.mg, tot: x => x.tot, d: x => x.tot - base };
        if (!ui.bmSort || !ACC[ui.bmSort.key]) ui.bmSort = { key: 'tot', dir: -1 };
        const acc = ACC[ui.bmSort.key];
        sc.sort((a, b) => { const x = acc(a), y = acc(b); return x < y ? -ui.bmSort.dir : x > y ? ui.bmSort.dir : 0; });
        const narrow = ui.narrow;
        const cols = narrow
            ? [{ k: 'name', label: 'Candidate', left: 1 }, { k: 'mg', label: 'Mgmt' }, { k: 'tot', label: 'Total' }, { k: 'd', label: '±' }]
            : [{ k: 'name', label: 'Candidate', left: 1 }, { k: 'role', label: 'Role now', left: 1, clip: 1 }, { k: 'M', label: 'As manager' }, { k: 'mg', label: 'Mgmt pts' }, { k: 'tot', label: 'Company eff' }, { k: 'd', label: 'vs now' }];
        const short = p => ({ 'Production Foreman': 'Prod. Foreman', 'Sales Executive': 'Sales Exec' }[p] || p);
        const rows = sc.map(x => {
            const d = x.tot - base, id = String(x.c.id), open = ui.bmOpen === id;
            const tags = (nhU(x.c) ? ' <span class="tcd-flag warn" title="estimated until Torn reports this new employee">est.</span>' : '') + (isCur(x) ? ' <span class="tcd-flag n">now</span>' : '') + (x === best ? ' <span class="tcd-flag ok">best</span>' : '');
            const dc = d === 0 ? '<span class="z">—</span>' : d < 0 ? `<span class="neg">${sg(d)}</span>` : sg(d);
            const cells = narrow
                ? [`<b>${nm(x)}</b>${tags}<span class="sub">${escapeHTML(short(x.c.position || '—'))} · ${x.M} as mgr</span>`, '+' + x.mg, `<b>${fmt(x.tot)}</b>`, dc]
                : [`<b>${nm(x)}</b>${tags}`, `<span title="${escapeAttr(x.c.position || '')}">${escapeHTML(short(x.c.position || '—'))}</span>`, String(x.M), '+' + x.mg, `<b>${fmt(x.tot)}</b>`, dc];
            let detail = '';
            if (open) {
                const cp = cur ? x.per.find(q => String(q.e.id) === String(cur.id)) : null;
                const gets = x.per.filter(q => String(q.e.id) !== id).sort((a, b) => b.mg - a.mg)
                    .map(q => `<span>${escapeHTML(q.e.name || q.e.id)} <b style="float:right;color:${q.mg ? '#f0c060' : '#5a5a64'} !important;">${q.mg ? '+' + q.mg : '0'}</b></span>`).join('');
                detail = (x.swapTo ? `<div style="margin-bottom:6px;">${escapeHTML(cur.name || cur.id)} would move to <b>${escapeHTML(x.swapTo)}</b> (${cp ? cp.tot : '—'} eff).</div>` : '')
                    + `<div style="margin-bottom:4px;color:#a6a6b0 !important;">Estimated management points each employee gets:</div>`
                    + `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(132px,1fr));gap:2px 12px;">${gets}</div>`;
            }
            return { cells, attrs: ` data-row="1" data-bm="${escapeAttr(id)}"`, cls: open ? 'sel' : '', detail };
        });
        body.innerHTML = tabs + planOptsBar() + tiles
            + `<div class="tcd-note" style="margin:8px 0 4px;">${cur ? 'Each candidate swaps roles with ' + escapeHTML(cur.name || cur.id) + '; everyone else keeps their role.' : 'No ' + escapeHTML(r) + ' today: each candidate moves into the role; everyone else stays.'} Tap a row for who gains what.${emps.some(nhU) ? ' Includes estimates (est.) for new employees Torn hasn\'t reported yet.' : ''}</div>`
            + sheetHTML({ cols, rows, sortKey: ui.bmSort.key, dir: ui.bmSort.dir, sortable: true })
            + `<div class="tcd-note" style="margin-top:6px;">Estimate · As manager = their effectiveness in the ${escapeHTML(r)} role · Mgmt pts = the management bonus they'd give everyone else (each employee max 30). Rule fitted on FAFO Mining Corp's stored days: 121 of 123 exact; the Estimate check shows whether it still matches Torn for this company.</div>`;
        wireSheetSort(body, ui.bmSort, { name: 1, role: 1 }); wirePlanOpts(body);
        body.querySelectorAll('tr[data-bm]').forEach(tr => tr.addEventListener('click', () => { ui.bmOpen = ui.bmOpen === tr.dataset.bm ? null : tr.dataset.bm; render(); }));
    }

    // 0.14.0 CURRENT ROSTER (user, Dec 25 2026): "Current Roster data needs to be spreadsheet like.", "Current Roster
    // needs to be sortable by each column also." and, for Management, "Always show." (Torn leaves `management` out of the
    // breakdown when it is zero, so a missing value shows as 0). Three tiles, then one grid: Name, Position, Eff and every
    // part that makes it up, and Seen. Click a heading to sort, again to reverse. On a narrow panel (PDA) the grid
    // swipes sideways with the Name column pinned. ▲ = below the position's base requirements (reported stats).
    function renderCurrentRoster(body, tabs) {
        const emps = empList();
        // 0.16.0: a new hire Torn hasn't reported yet shows the estimate (nhReal) - "~58" and New · est. - and it
        // counts toward the tiles and totals, which then say they include estimates
        emps.forEach(e => {
            const eff = e.effectiveness || {};
            e._new = nhU(e) ? (nhReal(e) || { tot: 0, ws: 0, edu: 0, mg: 0 }) : null;
            e._total = e._new ? e._new.tot : (eff.total ?? 0); e._last = (e.last_action && e.last_action.timestamp) || 0;
            e._addiction = eff.addiction ?? 0; e._inact = eff.inactivity ?? 0;
            e._below = reqStatsFor(e.position).some(r => belowReq(e[STAT_FIELD[r.stat]], r.req));
        });
        if (!ui.sort || !ROSTER_ACCESSORS[ui.sort.key]) ui.sort = { key: 'total', dir: -1 };
        const acc = ROSTER_ACCESSORS[ui.sort.key];
        emps.sort((a, b) => { const av = acc(a), bv = acc(b); return av < bv ? -ui.sort.dir : av > bv ? ui.sort.dir : 0; });
        const sumOf = f => emps.reduce((t, e) => t + (Number(f(e)) || 0), 0);
        const eOf = e => e.effectiveness || {};
        const tAddict = sumOf(e => e._addiction), tInact = sumOf(e => e._inact), tTotal = sumOf(e => e._total);
        const avg = Math.round(tTotal / emps.length), avgClean = Math.round((tTotal - tAddict - tInact) / emps.length);
        const pf = (state.data && state.data.profile) || {};
        const cap = Number(pf.employees_capacity) || null;
        const below = emps.filter(e => e._below).map(e => e.name || String(e.id));
        const nNew = emps.filter(e => e._new).length, estS = nNew ? 'incl. ' + nNew + ' estimate' + (nNew === 1 ? '' : 's') : '';
        const EST = v => `<i style="color:#f0c060 !important;">${v}</i>`;
        const tile = (k, v, cls, sub) => `<div class="tcd-card"><div class="k">${k}</div><div class="v ${cls || ''}">${v}</div>${sub ? `<div class="k" style="margin-top:2px;text-transform:none;letter-spacing:0;">${sub}</div>` : ''}</div>`;
        const tiles = `<div class="tcd-cards" style="grid-template-columns:repeat(3,1fr);">
            ${tile('Employees', cap ? emps.length + ' of ' + cap : String(emps.length), '', cap ? (cap - emps.length > 0 ? (cap - emps.length) + ' place' + (cap - emps.length === 1 ? '' : 's') + ' free' : 'full') : '')}
            ${tile('Avg effectiveness', (nNew ? '~' : '') + avg, 'amber', (avgClean !== avg ? avgClean + ' without penalties' : 'no penalties') + (nNew ? ' · ' + estS : ''))}
            ${tile('Below requirements', below.length, below.length ? '' : 'good', below.length ? escapeHTML(below.slice(0, 3).join(', ') + (below.length > 3 ? ' +' + (below.length - 3) : '')) : 'everyone meets them')}
        </div>`;
        const cols = [
            { k: 'name', label: 'Name', left: 1 }, { k: 'position', label: 'Position', left: 1, clip: 1 }, { k: 'total', label: 'Eff' },
            { k: 'ws', label: 'Stats' }, { k: 'settle', label: 'Settled' }, { k: 'merit', label: 'Merits' }, { k: 'edu', label: 'Edu' },
            { k: 'mgmt', label: 'Mgmt' }, { k: 'addict', label: 'Addict' }, { k: 'inact', label: 'Inactive' }, { k: 'last', label: 'Seen' },
        ];
        const rows = emps.map(e => { const eff = eOf(e);
            if (e._new) { const x = e._new;   // new hire: estimated cells (~), unknown ones 0?
                return { cells: [
                    `<b>${escapeHTML(e.name || e.id)}</b> <span class="tcd-flag warn" title="Torn hasn't reported this employee's effectiveness yet - estimated until the next update">New · est.</span>`,
                    `<span title="${escapeAttr(e.position || '')}">${escapeHTML(e.position || '—')}</span>`,
                    `<b>${EST('~' + fmt(x.tot))}</b>`, EST('~' + x.ws), sheetNum(0, true), EST('0?'), sheetNum(x.edu, true), EST('~' + x.mg), EST('0?'), sheetNum(0),
                    e._last ? ago(e._last) : '—',
                ] }; }
            return { cells: [
                `<b>${escapeHTML(e.name || e.id)}</b>${e._below ? ' <span style="color:#f0a020 !important;" title="below requirements">▲</span>' : ''}`,
                `<span title="${escapeAttr(e.position || '')}">${escapeHTML(e.position || '—')}</span>`,
                `<b>${fmt(e._total)}</b>`,
                sheetNum(eff.working_stats ?? 0, true), sheetNum(eff.settled_in ?? 0, true), sheetNum(eff.merits ?? 0, true),
                sheetNum(eff.director_education ?? 0, true), sheetNum(eff.management ?? 0, true),
                sheetNum(e._addiction), sheetNum(e._inact),
                e._last ? ago(e._last) : '—',
            ] }; });
        const total = ['Totals', '', (nNew ? '~' : '') + fmt(tTotal), sheetNum(sumOf(e => eOf(e).working_stats), true), sheetNum(sumOf(e => eOf(e).settled_in), true),
            sheetNum(sumOf(e => eOf(e).merits), true), sheetNum(sumOf(e => eOf(e).director_education), true), sheetNum(sumOf(e => eOf(e).management), true),
            sheetNum(tAddict), sheetNum(tInact), ''];
        body.innerHTML = tabs + tiles
            + `<div class="tcd-note" style="margin:8px 0 4px;">Click a column heading to sort, again to reverse.${ui.narrow ? ' Swipe sideways for more columns.' : ''}</div>`
            + sheetHTML({ cols, rows, total, sortKey: ui.sort.key, dir: ui.sort.dir, sortable: true })
            + `<div class="tcd-note" style="margin-top:6px;"><span style="color:#f0a020 !important;">▲</span> below requirements · penalties in red · Eff = Stats + Settled + Merits + Edu + Mgmt, minus Addict and Inactive.${nNew ? ' New · est. = Torn hasn\'t reported that employee yet: working stats from the equation + your education + the estimated management bonus (settled-in 0; merits and addiction not known yet, 0?). Torn\'s numbers replace it at the next update; totals marked ~ include it.' : ''}</div>`;
        wireSheetSort(body, ui.sort, { name: 1, position: 1 });
    }

    // ---------------------------------------------------------------------
    // Rival composition benchmarking.
    //
    // company/<id>/employees returns another company's roster. Work stats and
    // effectiveness are hidden unless that company shows them, but the POSITION of
    // each employee is always present — which is all we need to compare role mixes.
    // Compositions are normalised per-headcount so a 14-employee company can be
    // compared fairly against a 15-employee one.
    // ---------------------------------------------------------------------
    const RIVALCOMP_TTL = 24 * 3600 * 1000;

    // TCD: rival rosters are read BY THE HUB (op compositions: Torn v2 company/<id>/employees with your stored key,
    // each company cached a day on the Hub, at most 8 per request) and come back already counted per position.
    // Pull compositions for the companies we already rank above us.
    async function fetchCompositions(force, onProgress) {
        const cached = store.get('compositions', null);
        if (!force && cached && (Date.now() - cached.at) < RIVALCOMP_TTL) return cached;
        // 0.11.0: the companies above you come from the Hub's company list (the midnight snapshot, latest full report
        // day) - loaded here on demand now that Finance's "Load rankings" button has moved to the Rankings tab
        let rec = store.get('rankings', null);
        if (!rec || !rec.above || !rec.above.length || (Date.now() - (rec.at || 0)) > RIVALCOMP_TTL) {
            try { await fetchRankings(true); } catch (e) { /* fall through to the message below */ }
            rec = store.get('rankings', null);
        }
        if (!rec || !rec.above || !rec.above.length) {
            throw new Error('The Hub has no companies ranked above you yet.');
        }
        // Closest above us first; a handful is plenty to find the common pattern.
        const targets = rec.above.slice(0, 8);
        const rosters = [];
        if (onProgress) onProgress(targets.length, targets.length);
        // [Hub API call - TornCompanyDirector]
        const res = await hubApi('compositions', { ids: targets.map(t => t.id) });
        if (!res.ok) throw new Error(res.error || 'The Hub could not read the rival rosters.');
        targets.forEach(t => {
            const r = res.rosters && res.rosters[t.id];
            if (r && r.count) rosters.push(Object.assign({ id: t.id, name: t.name, rating: t.rating, weekly: t.weekly }, r));
        });
        if (!rosters.length) throw new Error('No rival rosters could be read.');
        // Snapshot the benchmark BEFORE replacing the data, so we can tell the user
        // whether this fetch actually changed anything.
        const before = compositionBenchmark();
        const prevTargets = {};
        if (before) before.rows.forEach(r => { prevTargets[r.pos] = r.target; });
        const prevAt = cached ? cached.at : null;

        const out = { at: Date.now(), rosters, prevTargets, prevAt, sampled: rosters.length };
        store.set('compositions', out);

        // Diff the new benchmark against the snapshot.
        const after = compositionBenchmark();
        const changes = [];
        if (after && before) {
            after.rows.forEach(r => {
                const was = prevTargets[r.pos];
                if (was === undefined && r.target > 0) changes.push({ pos: r.pos, from: 0, to: r.target });
                else if (was !== undefined && was !== r.target) changes.push({ pos: r.pos, from: was, to: r.target });
            });
            Object.keys(prevTargets).forEach(pos => {
                if (!after.rows.some(r => r.pos === pos) && prevTargets[pos] > 0) {
                    changes.push({ pos, from: prevTargets[pos], to: 0 });
                }
            });
        }
        out.changes = changes;
        out.firstRun = !before;
        store.set('compositions', out);
        return out;
    }

    // Build the benchmark: for each position, the typical share of headcount used by
    // the companies above us, scaled to OUR headcount.
    function compositionBenchmark() {
        const rec = store.get('compositions', null);
        if (!rec || !rec.rosters || !rec.rosters.length) return null;
        const mine = {};
        const emps = empList();
        emps.forEach(e => { const p = e.position || '—'; mine[p] = (mine[p] || 0) + 1; });
        const myCount = emps.length;

        // Average each position's SHARE of headcount across rivals, then scale to ours.
        const shareTotals = {}, positions = {};
        rec.rosters.forEach(r => {
            Object.keys(r.comp).forEach(pos => {
                positions[pos] = true;
                shareTotals[pos] = (shareTotals[pos] || 0) + (r.comp[pos] / r.count);
            });
        });
        Object.keys(mine).forEach(p => { positions[p] = true; });
        const n = rec.rosters.length;
        const rows = Object.keys(positions).map(pos => {
            const share = (shareTotals[pos] || 0) / n;
            const targetRaw = share * myCount;
            return { pos, mine: mine[pos] || 0, share, targetRaw, target: Math.round(targetRaw) };
        });
        // Make the rounded targets add up to our actual headcount.
        let diff = myCount - rows.reduce((t, r) => t + r.target, 0);
        const order = rows.slice().sort((a, b) => (b.targetRaw - b.target) - (a.targetRaw - a.target));
        let gi = 0;
        while (diff !== 0 && order.length) {
            const r = order[gi % order.length];
            if (diff > 0) { r.target++; diff--; } 
            else if (r.target > 0) { r.target--; diff++; }
            gi++;
            if (gi > 400) break;
        }
        rows.forEach(r => { r.delta = r.target - r.mine; });
        rows.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || b.target - a.target);
        return { rows, rosters: rec.rosters, myCount, at: rec.at,
            changes: rec.changes || null, firstRun: !!rec.firstRun, prevAt: rec.prevAt || null };
    }

    // ---------- Suggested roster ----------
    // 0.14.0 SUGGESTED ROSTER (user, Dec 25 2026): "Optimization mode can just be a simple toggle button between Total
    // Effectiveness and Role Priority", "Benchmark vs higher-rated companies can be simplified", "Role Slots can be updated
    // to take up less room", "Descriptive text in screenshots can be removed", and from the suggestion list "2. Yes" (tap
    // an employee to force a role, instead of a dropdown on every row) and "3. Yes" (the − / + slot controls apply
    // straight away - no Apply button). Role slots and the benchmark are one list of small cards: "now N · typical T".
    // The tiles and the Assignment table are unchanged otherwise.
    let _benchMem = null, _benchBusy = null, _benchErr = '';
    function loadBench(force) {
        if (_benchBusy) return _benchBusy;
        if (!force && _benchMem && _benchMem.view === HUB_VIEW && Date.now() - _benchMem.at < 10 * 60000) return Promise.resolve(_benchMem);
        const gen = _viewGen;
        // [Hub API call - TornCompanyDirector] op bench: the benchmark companies and their saved staff lists (no Torn calls)
        _benchBusy = hubApi('bench').then(d => {
            if (gen !== _viewGen) return null;
            if (!d || !d.ok) throw new Error((d && d.error) || 'The Hub refused the request.');
            const rosters = (d.targets || []).filter(t => t.roster && t.roster.count).map(t => ({ id: t.id, name: t.name, rating: t.rating, weekly: t.weekly, count: t.roster.count, comp: t.roster.comp }));
            _benchMem = { view: HUB_VIEW, at: Date.now(), rosters, total: d.total || 0, oldest: d.oldest || null };
            // compositionBenchmark() reads this shape (rosters with count + comp)
            store.set('compositions', { at: d.oldest || Date.now(), rosters, total: d.total || 0, src: 'bench' });
            _benchErr = ''; return _benchMem;
        }).catch(e => { _benchErr = e.message || String(e); return null; }).finally(() => { _benchBusy = null; });
        return _benchBusy;
    }
    function renderSuggestedRoster(body, tabs) {
        const cfg = rosterPlanCfg();
        const positions = rosterOrder();
        if (!positions.length) {
            body.innerHTML = tabs + `<div class="tcd-note">Stat requirements haven't loaded yet. <button class="tcd-btn ghost" id="tcd-req-retry">Load requirements</button></div>`;
            return;
        }
        if (!_benchMem && !_benchBusy && !_benchErr) loadBench().then(() => { if (ui.tab === 'roster' && ui.rosterView === 'suggested') render(); });
        const plan = buildSuggestedRoster();
        const emps = empList();
        const curCount = {};
        emps.forEach(e => { curCount[e.position] = (curCount[e.position] || 0) + 1; });
        const bench = _benchMem && _benchMem.rosters.length ? compositionBenchmark() : null;
        const typical = {}; if (bench) bench.rows.forEach(r => { typical[r.pos] = r.target; });
        const slotVal = p => { const v = cfg.slots[p]; return (v === undefined || v === '') ? (curCount[p] || 0) : Number(v) || 0; };

        let resultHTML = '';
        if (plan && plan.rows.length) {
            const moves = plan.rows.filter(r => r.to && r.to !== r.from);
            const totalSlots = plan.slotList.length;
            const pick = ui.sugPick || null;
            const pinSel = (id, r) => `<select class="tcd-select tcd-pin" data-id="${escapeAttr(id)}" style="width:100%;max-width:220px;">
                    <option value="">${r.to ? escapeHTML(r.to) : 'unassigned'} — auto</option>
                    ${positions.map(p => `<option value="${escapeAttr(p)}" ${cfg.pins[id] === p ? 'selected' : ''}>force: ${escapeHTML(p)}</option>`).join('')}
                </select>`;
            const toTxt = (id, r) => `<span style="${r.to && r.to !== r.from ? 'color:#f0a020 !important;font-weight:700;' : ''}">${r.to ? escapeHTML(r.to) : 'unassigned'}</span>${cfg.pins[id] ? '<span class="tcd-flag ok">forced</span>' : ''}`;
            const dCol = r => (r.delta ?? 0) > 0 ? '#4ade80' : (r.delta ?? 0) < 0 ? '#f87171' : '#a6a6b0';
            // 0.15.0: the estimated management bonus, now → after (user: "Mgmt column + total line")
            const mgTxt = r => r.mgNew === null ? '—' : r.mgNew === r.mgNow ? String(r.mgNow) : r.mgNow + ' → ' + r.mgNew;
            const mgCol = r => r.mgNew === null || r.mgNew === r.mgNow ? '#a6a6b0' : r.mgNew > r.mgNow ? '#4ade80' : '#f87171';
            const sorted = plan.rows.slice().sort((a, b) => (b.delta ?? -1e9) - (a.delta ?? -1e9));
            // 0.16.0: new hires Torn hasn't reported yet - est. tag, "~" figures (their "now" is the estimate)
            const newIds = new Set(emps.filter(nhU).map(e => String(e.id))), nNew = newIds.size;
            const estTag = id => newIds.has(id) ? ' <span class="tcd-flag warn" title="estimated until Torn reports this new employee">est.</span>' : '';
            const ev = (id, v) => newIds.has(id) && v !== '—' ? `<i style="color:#f0c060 !important;">~${v}</i>` : v;
            const rows = sorted.map(r => { const id = String(r.id), on = pick === id;
                return `<tr data-pick="${escapeAttr(id)}" style="cursor:pointer;${on ? 'background:#2a2414;' : ''}">
                    <td>${escapeHTML(r.name)}${estTag(id)}</td><td>${escapeHTML(r.from)}</td>
                    <td>${on ? pinSel(id, r) : toTxt(id, r)}</td>
                    <td class="num">${ev(id, fmt(r.nowEff))}</td>${plan.mg ? `<td class="num" style="color:${mgCol(r)} !important;">${mgTxt(r)}</td>` : ''}<td class="num">${ev(id, r.newEff === null ? '—' : fmt(r.newEff))}</td>
                    <td class="num" style="color:${dCol(r)} !important;">${r.delta === null ? '—' : (r.delta > 0 ? '+' : '') + fmt(r.delta)}</td></tr>`; }).join('');
            const sugCards = !ui.narrow ? '' : sorted.map(r => {
                const id = String(r.id), on = pick === id, moved = r.to && r.to !== r.from;
                const c = (k, v, style) => `<div class="tcd-hcell"><div class="k">${k}</div><div class="v"${style ? ` style="${style}"` : ''}>${v}</div></div>`;
                return `<div class="tcd-hcard" data-pick="${escapeAttr(id)}" style="cursor:pointer;${moved || on ? 'border-color:#f0a020;' : ''}">
                    <div style="display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;"><b style="font-size:13.5px;">${escapeHTML(r.name)}</b>${estTag(id)}
                        <span class="tcd-hc-dim">from ${escapeHTML(r.from)}${plan.mg && r.mgNew !== null && (r.mgNow || r.mgNew) ? ` · mgmt <span style="color:${mgCol(r)} !important;">${mgTxt(r)}</span>` : ''}</span></div>
                    <div class="tcd-hc-dim" style="margin:2px 0 4px;">To ${on ? pinSel(id, r) : toTxt(id, r)}</div>
                    <div class="tcd-hc3">${c('Eff now', ev(id, fmt(r.nowEff)))}${c('Eff after', ev(id, r.newEff === null ? '—' : fmt(r.newEff)))}${c('Change', r.delta === null ? '—' : (r.delta > 0 ? '+' : '') + fmt(r.delta), 'color:' + dCol(r) + ' !important;')}</div>
                </div>`; }).join('');
            const gain = plan.totalNew - plan.totalNow;
            resultHTML = `
                <div class="tcd-cards" style="grid-template-columns:repeat(4,1fr);margin:10px 0;">
                    <div class="tcd-card"><div class="k">Slots configured</div><div class="v amber">${totalSlots}</div></div>
                    <div class="tcd-card"><div class="k">Total eff now</div><div class="v">${nNew ? '~' : ''}${plan.totalNow.toFixed(0)}</div>${nNew ? `<div class="k" style="margin-top:2px;text-transform:none;letter-spacing:0;">incl. ${nNew} estimate${nNew === 1 ? '' : 's'}</div>` : ''}</div>
                    <div class="tcd-card"><div class="k">Total eff suggested</div><div class="v good">${nNew ? '~' : ''}${plan.totalNew.toFixed(0)}</div>${nNew ? `<div class="k" style="margin-top:2px;text-transform:none;letter-spacing:0;">incl. ${nNew} estimate${nNew === 1 ? '' : 's'}</div>` : ''}</div>
                    <div class="tcd-card"><div class="k">Change</div><div class="v ${gain>=0?'good':'bad'}">${gain>=0?'+':''}${fmt(gain)}</div></div>
                </div>
                ${plan.mg ? `<div class="tcd-note" style="margin:0 0 8px;"><span class="tcd-flag warn">Estimate</span> Management bonus ${plan.mg.now} → <b style="color:${plan.mg.next > plan.mg.now ? '#4ade80' : plan.mg.next < plan.mg.now ? '#f87171' : '#e8e8ea'} !important;">${plan.mg.next}</b>${plan.mg.who ? ` · ${escapeHTML(plan.mg.role)}: ${escapeHTML(plan.mg.who)}${plan.mg.slots > 1 ? ' (only the best manager is counted)' : ''}` : ` · no ${escapeHTML(plan.mg.role)} in this plan, so no bonus`}</div>` : ''}
                <div class="tcd-h" style="margin-top:0;">Assignment ${moves.length ? `<span class="tcd-flag warn">${moves.length} move${moves.length===1?'':'s'}</span>` : '<span class="tcd-flag ok">already optimal</span>'}</div>
                <div class="tcd-note" style="margin-bottom:4px;">Tap an employee to force a role.</div>
                ${ui.narrow ? `<div class="tcd-hgrid">${sugCards}</div>` : `<table class="tcd-tbl" data-nocards="1"><thead><tr><th>Employee</th><th>From</th><th>To</th><th class="num">Eff now</th>${plan.mg ? '<th class="num">Mgmt</th>' : ''}<th class="num">Eff after</th><th class="num">Δ</th></tr></thead>
                <tbody>${rows}</tbody></table>`}
                ${plan.unassigned.length ? `<div class="tcd-note" style="margin-top:6px;color:#f89a9a;">Unassigned (more employees than slots): ${escapeHTML(plan.unassigned.join(', '))}</div>` : ''}`;
        } else {
            resultHTML = `<div class="tcd-note" style="margin-top:10px;">Set the role slots below to get a suggested roster.</div>`;
        }

        // Role slots + benchmark: one small card per role. Role priority mode adds the rank and ▲ ▼ to reorder
        // (buttons rather than dragging, so it works the same by touch on Torn PDA).
        const prio = cfg.usePriority;
        const typ = p => {
            if (!bench || typical[p] === undefined) return '';
            const t = typical[p], n = curCount[p] || 0;
            return ` · <span style="color:${t > n ? '#4ade80' : t < n ? '#f87171' : '#a6a6b0'} !important;">typical ${t}</span>`;
        };
        const cards = positions.map((p, i) => `<div class="tcd-slotcard" style="display:flex;align-items:center;gap:8px;padding:6px 8px;background:#1b1b21;border:1px solid #2a2a31;border-radius:8px;min-width:0;">
                ${prio ? `<span style="display:flex;flex-direction:column;gap:2px;"><button type="button" class="tcd-btn ghost tcd-prio-mv" data-pos="${escapeAttr(p)}" data-d="-1" style="min-height:18px;padding:0 6px;font-size:10px;" ${i === 0 ? 'disabled' : ''} aria-label="Higher priority">▲</button><button type="button" class="tcd-btn ghost tcd-prio-mv" data-pos="${escapeAttr(p)}" data-d="1" style="min-height:18px;padding:0 6px;font-size:10px;" ${i === positions.length - 1 ? 'disabled' : ''} aria-label="Lower priority">▼</button></span>
                    <span class="tcd-flag ${i === 0 ? 'ok' : 'warn'}" style="margin:0;">#${i + 1}</span>` : ''}
                <div style="flex:1;min-width:0;"><div style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:12.5px;">${escapeHTML(p)}</div>
                    <div class="tcd-note" style="font-size:11px;">now ${curCount[p] || 0}${typ(p)}</div></div>
                <span style="display:inline-flex;align-items:center;border:1px solid #34343c;border-radius:7px;overflow:hidden;flex:none;">
                    <button type="button" class="tcd-btn ghost tcd-slot-step" data-pos="${escapeAttr(p)}" data-d="-1" style="min-width:32px;padding:2px 0;border-radius:0;" aria-label="One fewer ${escapeAttr(p)}">−</button>
                    <b style="min-width:26px;text-align:center;">${slotVal(p)}</b>
                    <button type="button" class="tcd-btn ghost tcd-slot-step" data-pos="${escapeAttr(p)}" data-d="1" style="min-width:32px;padding:2px 0;border-radius:0;" aria-label="One more ${escapeAttr(p)}">+</button>
                </span></div>`).join('');
        const benchLine = bench
            ? `Typical = ${bench.rosters.length}${_benchMem.total > bench.rosters.length ? ' of ' + _benchMem.total : ''} top companies by income per employee at your star and the next · ${ago(Math.floor((_benchMem.oldest || _benchMem.at) / 1000))} ago`
            : _benchBusy ? '<span class="tcd-spin"></span>Loading the benchmark…'
            : _benchErr ? 'Benchmark: ' + escapeHTML(_benchErr)
            : (_benchMem && _benchMem.total ? 'Typical counts appear once Refresh rankings has read the benchmark companies (Rankings tab).' : 'Typical counts appear after Refresh rankings on the Rankings tab.');
        body.innerHTML = tabs + planOptsBar() + resultHTML + `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-top:12px;">
                <div style="font-weight:700;color:#f0a020 !important;font-size:13.5px;">Role slots</div>
                <div class="tcd-seg" style="margin:0;"><button class="tcd-btn ${prio ? 'ghost' : ''}" id="tcd-mode-max" style="padding:3px 10px;">Total effectiveness</button><button class="tcd-btn ${prio ? '' : 'ghost'}" id="tcd-mode-prio" style="padding:3px 10px;">Role priority</button></div>
            </div>
            <div style="display:grid;grid-template-columns:${ui.narrow ? '1fr' : '1fr 1fr'};gap:6px;margin-top:8px;">${cards}</div>
            <div class="tcd-row" style="margin-top:8px;gap:6px;flex-wrap:wrap;">
                <button class="tcd-btn ghost" id="tcd-plan-mirror">Match current</button>
                ${bench ? '<button class="tcd-btn ghost" id="tcd-plan-typical">Use typical</button>' : ''}
                <button class="tcd-btn danger" id="tcd-plan-reset">Reset</button>
            </div>
            <div class="tcd-note" style="margin-top:8px;">${benchLine}</div>`;

        // tap an employee: show the force-a-role menu on that row (tap again to close)
        body.querySelectorAll('[data-pick]').forEach(el => el.addEventListener('click', e => {
            if (e.target && e.target.closest && e.target.closest('select')) return;
            const id = el.dataset.pick; ui.sugPick = ui.sugPick === id ? null : id; render();
        }));
        body.querySelectorAll('.tcd-pin').forEach(sel => sel.addEventListener('change', () => {
            const c = rosterPlanCfg();
            if (sel.value) c.pins[sel.dataset.id] = sel.value; else delete c.pins[sel.dataset.id];
            ui.sugPick = null; saveRosterPlan(c); render();
        }));
        // − / + apply straight away; the first change saves every slot as shown (so the plan starts from what you see)
        body.querySelectorAll('.tcd-slot-step').forEach(b => b.addEventListener('click', () => {
            const c = rosterPlanCfg();
            positions.forEach(p => { if (c.slots[p] === undefined || c.slots[p] === '') c.slots[p] = curCount[p] || 0; });
            c.slots[b.dataset.pos] = Math.max(0, Math.min(50, (Number(c.slots[b.dataset.pos]) || 0) + Number(b.dataset.d)));
            saveRosterPlan(c); render();
        }));
        body.querySelectorAll('.tcd-prio-mv').forEach(b => b.addEventListener('click', () => {
            const c = rosterPlanCfg(), order = rosterOrder().slice(), i = order.indexOf(b.dataset.pos), j = i + Number(b.dataset.d);
            if (i < 0 || j < 0 || j >= order.length) return;
            [order[i], order[j]] = [order[j], order[i]]; c.order = order; saveRosterPlan(c); render();
        }));
        wirePlanOpts(body);
        body.querySelector('#tcd-mode-max').addEventListener('click', () => { const c = rosterPlanCfg(); c.usePriority = false; saveRosterPlan(c); render(); });
        body.querySelector('#tcd-mode-prio').addEventListener('click', () => { const c = rosterPlanCfg(); c.usePriority = true; saveRosterPlan(c); render(); });
        body.querySelector('#tcd-plan-reset').addEventListener('click', () => {
            if (!confirm('Reset the roster plan (slots, priority order, forced roles)?')) return;
            store.del('rosterPlan'); render();
        });
        body.querySelector('#tcd-plan-mirror').addEventListener('click', () => {
            const c = rosterPlanCfg(); c.slots = {}; positions.forEach(p => { c.slots[p] = curCount[p] || 0; }); saveRosterPlan(c); render();
        });
        const ut = body.querySelector('#tcd-plan-typical');
        if (ut) ut.addEventListener('click', () => {
            const c = rosterPlanCfg(); c.slots = {}; positions.forEach(p => { c.slots[p] = typical[p] !== undefined ? typical[p] : 0; }); saveRosterPlan(c); render();
        });
    }

    // Training priority ranking, shared by the priority table and by the per-employee
    // projection so its default selection matches the top pick.
    function trainingPriority(emps, refN) {
        return emps.map(e => {
            const homeReqs = reqStatsFor(e.position); if (!homeReqs.length) return null;
            const sw = bestTrainingRole(e, refN); if (!sw || !sw.best) return null;
            const baseStats = { man: Number(e.manual_labor)||0, int: Number(e.intelligence)||0, end: Number(e.endurance)||0 };
            const bestRs = reqStatsFor(sw.best.pos);
            const st = Object.assign({}, baseStats);
            bestRs.forEach((r, i) => { st[r.stat] += (i === 0 ? TRAIN_PRIMARY : i === 1 ? TRAIN_SECONDARY : 0) * refN; });
            const parts = homeReqs.map(r => {
                const g = effPerStat(st[r.stat], r.req) - effPerStat(baseStats[r.stat], r.req);
                return `${STAT_LABEL[r.stat].slice(0, 3)} +${fmt(g)}`;
            }).join(' · ');
            const gain = homeReqs.reduce((t, r) => t + effPerStat(st[r.stat], r.req), 0)
                       - homeReqs.reduce((t, r) => t + effPerStat(baseStats[r.stat], r.req), 0);
            const belowP = belowReq(baseStats[homeReqs[0].stat], homeReqs[0].req);
            const belowCount = homeReqs.filter(r => belowReq(baseStats[r.stat], r.req)).length;
            return { id: e.id, name: e.name || e.id, suggested: sw.best.pos,
                     isHome: sw.best.pos === e.position, gain, parts,
                     below: belowP, belowCount, reqCount: homeReqs.length };
        }).filter(Boolean).sort((a, b) => b.gain - a.gain);
    }

    // ---------- Training ----------
    const MAX_DAILY_TRAINS = 20;   // Torn caps daily trains at 20
    let trainSel = { empId: '', trains: null };   // null -> use today's actual pool
    // 0.14.0 TRAINING (user, Dec 25 2026): one grid in place of the employee dropdown, the projection cards and the
    // priority table. Decisions: requirements reload when a role has none stored ("1. Yes"); "Trains ONLY give +50/+25
    // primary/secondary stat. This never changes." (TRAIN_PRIMARY / TRAIN_SECONDARY); keep the current ranking - most
    // effectiveness gained over N trains first ("3. No" to ranking by trains to the next point); keep "Train as" a
    // different role when it gains more ("4. Yes"). The gain is UNROUNDED working-stats effectiveness over N trains
    // (shown to two decimals so small gains don't read +0); "Train as" is the role whose +50 / +25 raises the home
    // role's effectiveness most (a tie stays in the own role); "Meets requirements" = trains in the own role to the
    // BOOSTED cap (0.16.3: stat x wsBonusM() reaching Torn's requirement, as TornW3B counts it; the "short" flag still
    // compares the reported stat with Torn's base requirement). User, Dec 31 2026: "Always use this boosted method for
    // all effectiveness estimates." - every estimate goes through effPerStat / effPerStatRaw, which apply wsBonusM(). Tap a name for their stats against each
    // requirement. N = today's trains (max 20) when there are any, else the saved count (10 by default).
    const TRAIN_ABBR = { man: 'MAN', int: 'INT', end: 'END' };
    function effPerStatRaw(stat, req) {
        if (!req || req <= 0 || !stat || stat <= 0) return 0;
        const sx = stat * wsBonusM(), ratio = sx / req;
        return Math.min(45, (45 / req) * sx) + Math.max(0, 5 * (Math.log(ratio) / Math.log(2)));
    }
    function trainPlanFor(e, n) {
        const home = e.position, homeReqs = reqStatsFor(home);
        if (!homeReqs.length) return null;
        const base = { man: Number(e.manual_labor) || 0, int: Number(e.intelligence) || 0, end: Number(e.endurance) || 0 };
        const effHome = st => homeReqs.reduce((t, r) => t + effPerStatRaw(st[r.stat], r.req), 0);
        const after = pos => { const rs = reqStatsFor(pos), st = Object.assign({}, base);
            rs.forEach((r, i) => { st[r.stat] += (i === 0 ? TRAIN_PRIMARY : i === 1 ? TRAIN_SECONDARY : 0) * n; }); return st; };
        const now = effHome(base), homeGain = effHome(after(home)) - now;
        let best = { pos: home, gain: homeGain };
        Object.keys(settings.positions).forEach(pos => {
            if (pos === home || !reqStatsFor(pos).length) return;
            const g = effHome(after(pos)) - now;
            if (g > best.gain + 1e-9) best = { pos, gain: g };
        });
        const short = homeReqs.filter(r => belowReq(base[r.stat], r.req));
        const t2r = short.length ? trainsToMeetHomeReqs(e, home, home) : null;
        return { e, home, homeReqs, base, homeGain, best, short, trainsToReq: t2r ? t2r.trains : 0, after: after(best.pos) };
    }
    function renderTraining(body) {
        const emps = empList();
        if (!emps.length || !state.data) { body.innerHTML = emptyOrLoad(); return; }
        const det = state.data.detailed || {};
        const trains = det.trains_available;
        const today = Math.min(MAX_DAILY_TRAINS, Number(trains) || 0);
        if (trainSel.trains === null) trainSel.trains = today > 0 ? today : Math.min(MAX_DAILY_TRAINS, Number(store.get('trainCount', 10)) || 10);
        const n = Math.max(1, Number(trainSel.trains) || 10);
        const plans = emps.map(e => trainPlanFor(e, n));
        if (plans.every(x => !x)) {
            body.innerHTML = `<div class="tcd-note" style="margin-top:10px;">Stat requirements for your positions haven't loaded yet - they come from Torn's company reference data. <button class="tcd-btn ghost" id="tcd-req-retry">Load requirements</button></div>`;
            return;
        }
        // 0.15.0 (Dec 27 2026, user: "Include #6, 7, 8." - #8 "Training goes to key roles first"): employees in the
        // most important roles come first, in the Suggested roster's role priority order (Roster > Suggested roster,
        // ▲ ▼ in Role priority mode); within a role, most effectiveness gained first. Trained stats are permanent, so
        // this strengthens the important seats for good. "Meets requirements" shows the trains each still needs.
        const prioOrder = rosterOrder(), rankOf = pos => { const i = prioOrder.indexOf(pos); return i < 0 ? 999 : i; };
        const list = plans.filter(Boolean).sort((a, b) => (rankOf(a.home) - rankOf(b.home)) || (b.best.gain - a.best.gain));
        const belowN = list.filter(x => x.short.length).length;
        const tile = (k, v, cls) => `<div class="tcd-card"><div class="k">${k}</div><div class="v ${cls || ''}">${v}</div></div>`;
        const open = ui.trainOpen || null;
        const detail = x => {
            const own = x.best.pos === x.home;
            const tr = reqStatsFor(x.best.pos), hr = x.homeReqs;
            const gainTxt = rs => rs.slice(0, 2).map((r, i) => '+' + (i === 0 ? TRAIN_PRIMARY : TRAIN_SECONDARY) + ' ' + TRAIN_ABBR[r.stat]).join(', ');
            const bar = r => { const now = x.base[r.stat], add = x.after[r.stat] - now, p = Math.min(100, now / r.req * 100), pa = Math.min(100 - p, add / r.req * 100);
                return `<div style="margin:6px 0;"><div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:12px;"><span><b>${TRAIN_ABBR[r.stat]}</b> ${fmt(now)} <span style="color:#8a8a94 !important;">of ${fmt(r.req)} required</span></span>${add ? `<span style="color:#4ade80 !important;">+${fmt(add)} after ${n} trains</span>` : ''}</div>
                    <div style="display:flex;height:8px;background:#24242b;border-radius:4px;overflow:hidden;margin-top:3px;"><div style="width:${p}%;background:#3f9be0;"></div>${add ? `<div style="width:${Math.max(pa, 0.8)}%;background:#4ade80;"></div>` : ''}</div></div>`; };
            return (own ? `<div style="font-size:12px;">Training as <b>${escapeHTML(x.home)}</b> (their own role) gives <b>${gainTxt(tr)}</b> a train: ${n} trains add <b>+${x.homeGain.toFixed(2)}</b> effectiveness.</div>`
                    : `<div style="font-size:12px;">Training as <b style="color:#f0a020 !important;">${escapeHTML(x.best.pos)}</b> gives <b>${gainTxt(tr)}</b> a train, so ${n} trains add <b>+${x.best.gain.toFixed(2)}</b> effectiveness, against +${x.homeGain.toFixed(2)} training as ${escapeHTML(x.home)} (${gainTxt(hr)}).</div>`)
                + hr.map(bar).join('')
                + (own ? '' : `<div class="tcd-note">Move them back to ${escapeHTML(x.home)} after training.</div>`);
        };
        const cols = [{ k: 'name', label: 'Name', left: 1 }, { k: 'ws', label: 'Stats eff' }, { k: 'gain', label: '+eff per ' + n + ' trains' }, { k: 'as', label: 'Train as', left: 1 }, { k: 'req', label: 'Meets requirements' }];
        const rows = list.map(x => { const id = String(x.e.id), on = open === id, own = x.best.pos === x.home;
            return { attrs: ` data-row="${escapeAttr(id)}"`, cls: on ? 'sel' : '', detail: on ? detail(x) : null, cells: [
                `<b>${escapeHTML(x.e.name || id)}</b><span class="sub">${rankOf(x.home) < 999 ? '#' + (rankOf(x.home) + 1) + ' · ' : ''}${escapeHTML(x.home)}</span>`,
                fmt((x.e.effectiveness || {}).working_stats ?? 0),
                `<b style="color:#4ade80 !important;">+${x.best.gain.toFixed(2)}</b>`,
                own ? '<span class="z">own role</span>' : `<span style="color:#f0a020 !important;">${escapeHTML(x.best.pos)}</span>`,
                !x.short.length ? '<span style="color:#4ade80 !important;">✓ met</span>'
                    : x.trainsToReq === 0 ? '<span style="color:#f0c060 !important;">at the boosted cap</span>' + `<span class="sub">short ${x.short.map(r => TRAIN_ABBR[r.stat]).join(', ')} before the 20% HR bonus</span>`   // 0.16.3
                    : (x.trainsToReq === Infinity ? 'not by training' : fmt(x.trainsToReq) + ' trains') + `<span class="sub" style="color:#f87171 !important;">short ${x.short.map(r => TRAIN_ABBR[r.stat]).join(', ')}</span>`,
            ] }; });
        body.innerHTML = `<div class="tcd-cards" style="grid-template-columns:1fr 1fr;">${tile('Trains left today', trains !== undefined ? fmt(trains) : '—', 'amber')}${tile('Below requirements', belowN + ' of ' + list.length)}</div>
            <div class="tcd-row" style="align-items:center;gap:8px;flex-wrap:wrap;margin:10px 0 4px;">
                <span class="tcd-note">Plan for</span>
                <span style="display:inline-flex;align-items:center;border:1px solid #34343c;border-radius:7px;overflow:hidden;">
                    <button type="button" class="tcd-btn ghost" id="tcd-tr-dn" style="min-width:32px;padding:2px 0;border-radius:0;" aria-label="Fewer trains">−</button>
                    <b style="min-width:30px;text-align:center;">${n}</b>
                    <button type="button" class="tcd-btn ghost" id="tcd-tr-up" style="min-width:32px;padding:2px 0;border-radius:0;" aria-label="More trains">+</button></span>
                <span class="tcd-note">trains · key roles first (#1 = top of your role priority), then most effectiveness gained · tap a name for their stats</span>
                ${today > 0 && n !== today ? `<button class="tcd-btn ghost" id="tcd-tr-today" style="padding:2px 9px;">Today's ${today}</button>` : ''}
            </div>`
            + sheetHTML({ cols, rows, total: null, sortable: false })
            + `<div class="tcd-note" style="margin-top:6px;">Stats eff = effectiveness from working stats. Each train adds +${TRAIN_PRIMARY} to the role's primary stat and +${TRAIN_SECONDARY} to its secondary.</div>`;
        body.querySelectorAll('tr[data-row]').forEach(tr => tr.addEventListener('click', () => { const id = tr.dataset.row; ui.trainOpen = ui.trainOpen === id ? null : id; render(); }));
        const step = d => { trainSel.trains = Math.max(1, Math.min(MAX_DAILY_TRAINS, n + d)); store.set('trainCount', trainSel.trains); render(); };
        body.querySelector('#tcd-tr-dn').addEventListener('click', () => step(-1));
        body.querySelector('#tcd-tr-up').addEventListener('click', () => step(1));
        const td = body.querySelector('#tcd-tr-today'); if (td) td.addEventListener('click', () => { trainSel.trains = today; store.set('trainCount', today); render(); });
    }

    // ---------- Advisor ----------
    // ---------------------------------------------------------------------
    // TCD 0.6.0 ADVISOR ADDITIONS (user, Dec 7 2026, from the suggestion list: "1. Yes." star outlook, "3. Yes, merge
    // with advisor tab." effectiveness watch). Both read the History copy (loadHistory); nothing extra is asked of
    // the Hub or Torn.
    // ---------------------------------------------------------------------
    // EFFECTIVENESS WATCH: an employee is flagged when, over the last EFF_WATCH_STEPS day-to-day steps on record
    // (so EFF_WATCH_STEPS + 1 logged days, each with that employee in its snapshot):
    //   - total effectiveness fell on every step                     -> 'eff down N days' (bad)
    //   - the addiction penalty never improved and ended lower       -> 'addiction rising' (bad)
    //   - the inactivity penalty never improved and ended lower      -> 'inactivity rising' (warn)
    // Penalties are negative numbers in Torn's effectiveness breakdown, so "rising" = getting more negative.
    // An employee missing from any of those days (new hire, gap) is not judged.
    const EFF_WATCH_STEPS = 3;
    function effWatchFlags() {
        const out = {};
        try {
            const h = loadHistory();
            const days = Object.keys(h).filter(k => !h[k].weekly && Array.isArray(h[k].emp) && h[k].emp.length).sort().slice(-(EFF_WATCH_STEPS + 1));
            if (days.length < EFF_WATCH_STEPS + 1) return out;
            const last = h[days[days.length - 1]].emp;
            last.forEach(e => {
                const id = String(e.id);
                const series = days.map(k => h[k].emp.find(x => String(x.id) === id));
                if (series.some(x => !x)) return;
                const num = f => series.map(x => Number(x[f]) || 0);
                const steps = (arr, test) => arr.slice(1).every((v, i) => test(v, arr[i]));
                const flags = [];
                const tot = num('total');
                if (steps(tot, (v, p) => v < p)) flags.push({ t: 'eff down ' + EFF_WATCH_STEPS + ' days', c: 'bad', why: tot[0] + ' → ' + tot[tot.length - 1] });
                const add = num('addiction');
                if (steps(add, (v, p) => v <= p) && add[add.length - 1] < add[0]) flags.push({ t: 'addiction rising', c: 'bad', why: add[0] + ' → ' + add[add.length - 1] });
                const ina = num('inactivity');
                if (steps(ina, (v, p) => v <= p) && ina[ina.length - 1] < ina[0]) flags.push({ t: 'inactivity rising', c: 'warn', why: ina[0] + ' → ' + ina[ina.length - 1] });
                if (flags.length) out[id] = flags;
            });
        } catch (err) { logErr('effectiveness watch', err); }
        return out;
    }
    // STAR RATING OUTLOOK: this week's income so far (Monday to the latest day on record) against the same weekdays of
    // last week, last week's total, Torn's rolling 7-day weekly income from the latest record, and the time left to
    // Sunday's re-rank (18:00 TCT, as noted on History). User, Dec 6 2026: "Weekly income always rolls over for 7
    // days total. However, that weekly income is checked on Sundays and the star ranking goes up or down based on it
    // compared to other companies weekly income." Days without a record on both sides are left out of the compare.
    function nextRerankMs(now) {
        const d = new Date(now);
        const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + ((7 - d.getUTCDay()) % 7), 18, 0, 0));
        if (t.getTime() <= now) t.setUTCDate(t.getUTCDate() + 7);
        return t.getTime();
    }
    function starOutlook() {
        const h = loadHistory();
        const daily = k => h[k] && !h[k].weekly;
        const latest = Object.keys(h).filter(daily).sort().pop();
        // The week being ranked next: the one ending on the Sunday of the next re-rank. (On Monday before the
        // first report of the week, that week has no days yet - last week was already ranked on Sunday.)
        const rerank = nextRerankMs(Date.now());
        const wk = new Date(rerank).toISOString().slice(0, 10), start = weekStartKeyFor(wk);
        const cur = Object.keys(h).filter(k => daily(k) && k >= start && k <= wk).sort();
        const pairs = cur.filter(k => daily(histAddDays(k, -7)));
        const sum = (keys, shift) => keys.reduce((t, k) => t + (Number(h[histAddDays(k, shift)].dailyIncome) || 0), 0);
        const prevWk = histAddDays(wk, -7);
        const prevFull = h['W' + prevWk] || buildWeekly(h, prevWk);
        const pf = (state.data && state.data.profile) || {};
        return {
            days: cur.length, soFar: sum(cur, 0),
            cmpDays: pairs.length, cmpCur: sum(pairs, 0), cmpPrev: sum(pairs, -7),
            prevTotal: prevFull ? prevFull.incomeSum : null, prevDays: prevFull ? prevFull.days : 0,
            rolling: pf.weekly_income != null ? Number(pf.weekly_income) : (latest ? h[latest].weeklyIncome : null),
            rating: pf.rating != null ? pf.rating : (latest ? h[latest].rating : null),
            rerank, start, wk,
        };
    }
    // RE-RANK FORECAST (TCD 0.10.0; user, Dec 15 2026, suggestion 1 "Yes"): every company of your type projected to
    // Sunday's re-rank by the Hub (op rerank) from its daily company list - the days of this week already reported plus
    // the days to come at each company's own pace (weekly income / 7). One Hub request per new daily record; no Torn calls.
    // Torn doesn't publish how stars move, so this shows where you'll stand, not your next stars.
    let _rrMem = null, _rrBusy = null, _rrErr = '';
    function rerankKey() { return HUB_VIEW + '|' + (state.day || ''); }
    function rerankData() { return _rrMem && _rrMem.key === rerankKey() ? _rrMem.d : null; }
    function loadRerank() {
        if (rerankData() || _rrBusy) return _rrBusy;
        const gen = _viewGen, key = rerankKey();
        // [Hub API call - TornCompanyDirector]
        _rrBusy = hubApi('rerank').then(d => {
            if (gen !== _viewGen) return null;
            if (!d || !d.ok) throw new Error((d && d.error) || 'The Hub refused the request.');
            _rrMem = { key, d }; _rrErr = ''; return d;
        }).catch(e => { _rrErr = e.message || String(e); return null; }).finally(() => { _rrBusy = null; });
        return _rrBusy;
    }
    const rankPct = (place, total) => { const top = Math.round(place / total * 1000) / 10; return top <= 50 ? 'top ' + top + '%' : 'bottom ' + Math.round((100 - top + 100 / total) * 10) / 10 + '%'; };
    function rerankHTML() {
        const R = rerankData();
        if (!R) {
            if (!_rrBusy && !_rrErr) loadRerank().then(() => { if (ui.tab === 'advisor' || ui.tab === 'rankings') render(); });
            return `<div class="tcd-h">Re-rank forecast</div><div class="tcd-note">${_rrErr ? escapeHTML(_rrErr) : '<span class="tcd-spin"></span>Loading…'}</div>`;
        }
        if (!R.ready || !R.me) return `<div class="tcd-h">Re-rank forecast</div><div class="tcd-note">${escapeHTML(R.note || 'Your company isn\'t in the Hub\'s company list yet.')}</div>`;
        const M = R.me, B = R.band;
        const bandTxt = B.size < 2 ? 'the only one at your rating' : B.place === 1 ? 'highest at your rating' : B.place === B.size ? 'lowest at your rating' : rankPct(B.place, B.size) + ' at your rating';
        const rows = R.near.map(x => `<tr${x.mine ? ' style="background:#1c1a12;"' : ''}><td class="num"${x.mine ? ' style="color:#f0a020 !important;"' : ''}>${x.place}</td><td${x.mine ? ' style="color:#f0a020 !important;font-weight:700;"' : ''}>${escapeHTML(x.name || '#' + x.id)}</td><td class="num">${x.rating}★</td><td class="num">${moneyShort(x.projected)}</td></tr>`).join('');
        return `<div class="tcd-h" data-meta="${escapeAttr('place ' + M.place + ' of ' + R.total)}">Re-rank forecast</div>
            <div class="tcd-cards tcd-adv-tiles tcd-t3">
                <div class="tcd-card"><div class="k">Projected weekly</div><div class="v amber">${moneyShort(M.projected)}</div><div class="k" style="margin-top:2px;">at Sun ${histDM(R.week)} re-rank</div></div>
                <div class="tcd-card"><div class="k">Place</div><div class="v">${M.place} of ${R.total}</div><div class="k" style="margin-top:2px;">${rankPct(M.place, R.total)} of your type</div></div>
                <div class="tcd-card"><div class="k">Among ${B.rating}★</div><div class="v">${B.place} of ${B.size}</div><div class="k" style="margin-top:2px;">${bandTxt}</div></div>
            </div>
            ${R.gap ? `<div class="tcd-note" style="margin-top:6px;color:#e8e8ea !important;">To pass ${escapeHTML(R.gap.name || 'the next company')}: ${moneyShort(R.gap.amount)} more by Sunday${R.gap.perDay != null ? ', about ' + moneyShort(R.gap.perDay) + ' a day' : ''}.</div>` : ''}
            <table class="tcd-tbl" style="margin-top:6px;"><thead><tr><th class="num">Place</th><th>Company</th><th class="num">Stars</th><th class="num">Projected</th></tr></thead><tbody>${rows}</tbody></table>
            <div class="tcd-note" style="margin-top:4px;">${R.knownDays} of 7 days reported this week; the other ${R.leftDays} at each company's own pace (weekly income ÷ 7). Torn doesn't publish how stars move, and companies at the same rating overlap widely, so this shows where you'll stand, not your next stars.</div>`;
    }
    function starOutlookHTML() {
        const o = starOutlook();
        const ms = o.rerank - Date.now(), dd = Math.floor(ms / 864e5), hh = Math.floor((ms % 864e5) / 36e5);
        const left = (dd ? dd + 'd ' : '') + hh + 'h';
        const pct = o.cmpDays && o.cmpPrev > 0 ? Math.round((o.cmpCur / o.cmpPrev - 1) * 100) : null;
        const pctTxt = pct === null ? '' : `<span style="color:${pct >= 0 ? '#4ade80' : '#f87171'} !important;">${pct >= 0 ? '+' : ''}${pct}%</span>`;
        const meta = (pct === null ? '' : (pct >= 0 ? '+' : '') + pct + '% vs last week · ') + 're-rank in ' + left;
        return `<div class="tcd-h" data-meta="${escapeAttr(meta)}">Star rating outlook</div>
            <div class="tcd-cards tcd-adv-tiles tcd-t3">
                <div class="tcd-card"><div class="k">This week so far</div><div class="v amber">${o.days ? money(o.soFar) : '—'}</div>
                    <div class="k" style="margin-top:2px;">${o.days ? 'from ' + histMD(o.start) + ' · ' + o.days + ' day' + (o.days === 1 ? '' : 's') : 'no days yet (week starts ' + histMD(o.start) + ')'}</div></div>
                <div class="tcd-card"><div class="k">Same days last week</div><div class="v">${o.cmpDays ? money(o.cmpPrev) : '—'}</div>
                    <div class="k" style="margin-top:2px;">${o.cmpDays ? pctTxt + ' this week (' + o.cmpDays + ' day' + (o.cmpDays === 1 ? '' : 's') + ')' : 'needs last week\'s days'}</div></div>
                <div class="tcd-card"><div class="k">Last week's income</div><div class="v">${o.prevTotal != null ? money(o.prevTotal) : '—'}</div>
                    <div class="k" style="margin-top:2px;">${o.prevTotal != null ? o.prevDays + '/7 days on record' : ''}</div></div>
                <div class="tcd-card"><div class="k">Weekly income (Torn)</div><div class="v">${o.rolling != null ? money(o.rolling) : '—'}</div>
                    <div class="k" style="margin-top:2px;">rolling 7 days</div></div>
                <div class="tcd-card"><div class="k">Next re-rank</div><div class="v">${left}</div>
                    <div class="k" style="margin-top:2px;">Sun 18:00 TCT${o.rating != null ? ' · now ' + o.rating + '★' : ''}</div></div>
            </div>
            <div class="tcd-note" style="margin-top:4px;">Torn re-ranks stars each Sunday on weekly income against other companies of your type. "This week" runs Monday to the latest day the Hub recorded.</div>`;
    }

    function renderAdvisor(body) {
        const emps = empList();
        const watch = effWatchFlags();   // TCD 0.6.0 effectiveness watch (merged into the per-employee flags below)
        if (!emps.length) { body.innerHTML = emptyOrLoad();  return; }
        const now = Math.floor(Date.now()/1000);
        const p = (state.data && state.data.profile) || {};
        const det = (state.data && state.data.detailed) || {};
        const anyReqs = Object.keys(settings.positions).some(pos => reqStatsFor(pos).length);

        // Build one consolidated per-employee picture instead of separate row lists.
        const rows = emps.map(e => {
            const eff = e.effectiveness || {};
            const total = eff.total ?? 0;
            const last = e.last_action?.timestamp || 0;
            const idleDays = last ? Math.floor((now - last) / 86400) : null;
            const rs = reqStatsFor(e.position);
            const short = rs.filter(r => belowReq(e[STAT_FIELD[r.stat]], r.req));
            const t2r = short.length ? trainsToMeetHomeReqs(e, e.position, e.position) : null;
            const st = settleInfo(e);
            const issues = [];
            // A new hire's low score is ramp-up, not underperformance — flag it as
            // "settling" rather than "low eff" so it isn't mistaken for a problem.
            if (total < 40) issues.push(st && !st.settled ? { t: 'settling', c: 'warn' } : { t: 'low eff', c: 'bad' });
            else if (st && !st.settled) issues.push({ t: 'settling', c: 'warn' });
            if ((eff.addiction ?? 0) <= -5) issues.push({ t: 'addicted', c: 'bad' });
            if (idleDays !== null && idleDays >= 1) issues.push({ t: idleDays + 'd idle', c: 'warn' });
            if (short.length) issues.push({ t: 'below req', c: 'warn' });
            (watch[String(e.id)] || []).forEach(f => issues.push({ t: f.t, c: f.c, why: f.why }));
            return { e, name: e.name || e.id, pos: e.position || '—', total, settle: st,
                ws: eff.working_stats ?? 0, addiction: eff.addiction ?? 0, inactivity: eff.inactivity ?? 0,
                idleDays, last, short, trainsToReq: t2r ? t2r.trains : null, issues };
        });
        const attention = rows.filter(r => r.issues.length);
        const avgEff = Math.round(rows.reduce((t, r) => t + r.total, 0) / rows.length);

        // Sort state for the attention table (persists within the session).
        if (!ui.advSort) ui.advSort = { key: 'issues', dir: -1 };
        const ADV_ACC = {
            name: r => r.name.toLowerCase(),
            pos: r => r.pos.toLowerCase(),
            total: r => r.total,
            idle: r => (r.idleDays === null ? -1 : r.idleDays),
            addict: r => r.addiction,
            inact: r => r.inactivity,
            need: r => (r.short.length ? r.short.length : 0),
            treq: r => (r.trainsToReq === null ? -1 : (r.trainsToReq === Infinity ? Number.MAX_SAFE_INTEGER : r.trainsToReq)),
            settle: r => (r.settle ? r.settle.pending : -1),
            issues: r => r.issues.length,
        };
        const accA = ADV_ACC[ui.advSort.key] || ADV_ACC.issues;
        attention.sort((a, b) => {
            const av = accA(a), bv = accA(b);
            if (av < bv) return -ui.advSort.dir;
            if (av > bv) return ui.advSort.dir;
            return a.total - b.total;
        });

        // Compact stat formatting, e.g. 45.2k / 1.3m
        const shortNum = n => {
            n = Number(n) || 0;
            if (n >= 1e9) return (n/1e9).toFixed(2).replace(/\.?0+$/,'') + 'b';
            if (n >= 1e6) return (n/1e6).toFixed(2).replace(/\.?0+$/,'') + 'm';
            if (n >= 1e3) return (n/1e3).toFixed(1).replace(/\.?0+$/,'') + 'k';
            return String(n);
        };
        const STAT_ABBR = { man: 'M', int: 'I', end: 'E' };

        // Better-suited roles: only when another position beats the current one.
        const suggestions = emps.map(e => {
            const r = bestPositionFor(e); if (!r) return null;
            if (r.best.pos === e.position) return null;
            const gain = r.best.total - r.curTotal;
            if (gain <= 0) return null;
            return { name: e.name||e.id, from: e.position||'—', to: r.best.pos, cur: r.curTotal, proj: r.best.total, gain };
        }).filter(Boolean).sort((a,b)=>b.gain-a.gain);

        // Roster-wide trains needed to bring everyone up to their requirements, and
        // how many days of the current pool that represents.
        const totalTrainsToReq = rows.reduce((t, r) =>
            t + (r.trainsToReq && r.trainsToReq !== Infinity ? r.trainsToReq : 0), 0);
        const unreachable = rows.filter(r => r.trainsToReq === Infinity).length;
        const poolToday = Number(det.trains_available);
        const daysToClear = (poolToday > 0 && totalTrainsToReq > 0) ? Math.ceil(totalTrainsToReq / poolToday) : null;

        // Effectiveness trend vs the closest logged day ~7 days back (falls back to the
        // oldest entry available if history is younger than a week).
        let trend = null;
        try {
            const h = loadHistory();
            const dailyKeys = Object.keys(h).filter(k => !h[k].weekly).sort();
            if (dailyKeys.length) {
                const targetTs = Date.now() - 7 * 86400 * 1000;
                let pick = dailyKeys[0];
                dailyKeys.forEach(k => { if (h[k].ts <= targetTs) pick = k; });
                const past = h[pick];
                if (past && typeof past.avgEff === 'number') {
                    const daysAgo = Math.max(1, Math.round((Date.now() - past.ts) / 86400000));
                    trend = { from: past.avgEff, delta: avgEff - past.avgEff, daysAgo };
                }
            }
        } catch (err) { /* history optional */ }
        const trendCard = trend
            ? `<div class="tcd-card"><div class="k">Eff trend (${trend.daysAgo}d)</div>
                <div class="v" style="color:${trend.delta>0?'#4ade80':trend.delta<0?'#f87171':'#e8e8ea'} !important;">
                ${trend.delta>0?'+':''}${trend.delta}<span style="font-size:11px;color:#a6a6b0;"> from ${trend.from}</span></div></div>`
            : `<div class="tcd-card"><div class="k">Eff trend</div><div class="v" style="font-size:13px;">needs history</div></div>`;

        // =========================================================================================================
        // 0.14.0 ADVISOR, LAYOUT A (user, Dec 25 2026): "A. Remove Role Moves." and "Yes remove those tags also" (the
        // "better as X +N" tags). One summary line, three tiles, the Needs attention checklist, This week as two bars,
        // and the Sunday re-rank in two lines. Better-suited roles, Position coverage, the 5-tile star outlook, the
        // re-rank table and the explanation paragraph are gone (the rankings detail lives on the Rankings tab).
        // =========================================================================================================
        const o = starOutlook();
        const msL = o.rerank - Date.now(), ddL = Math.floor(msL / 864e5), hhL = Math.floor((msL % 864e5) / 36e5);
        const leftTxt = (ddL ? ddL + 'd ' : '') + hhL + 'h';
        const pctW = o.cmpDays && o.cmpPrev > 0 ? Math.round((o.cmpCur / o.cmpPrev - 1) * 100) : null;
        const headLine = `<div class="tcd-note" style="margin-bottom:8px;color:#e8e8ea !important;font-size:12.5px;">
            <b>This week ${o.days ? moneyShort(o.soFar) + ' so far' : '- no days yet'}</b>${pctW === null ? '' : ` · <span style="color:${pctW >= 0 ? '#4ade80' : '#f87171'} !important;">${pctW >= 0 ? '▲' : '▼'} ${Math.abs(pctW)}%</span> vs the same days last week`} · re-rank in ${leftTxt}</div>`;
        const advTile = (k, v, cls, sub) => `<div class="tcd-card"><div class="k">${k}</div><div class="v ${cls || ''}">${v}</div>${sub ? `<div class="k" style="margin-top:2px;">${sub}</div>` : ''}</div>`;
        const trendSub = trend ? (trend.delta === 0 ? 'steady over ' + trend.daysAgo + ' days' : (trend.delta > 0 ? '+' : '') + trend.delta + ' over ' + trend.daysAgo + ' days') : '';
        const tilesA = `<div class="tcd-cards tcd-adv-tiles tcd-t3">
            ${advTile('Avg effectiveness', avgEff, 'amber', trendSub)}
            ${advTile('Need attention', attention.length, attention.length ? '' : 'good', 'of ' + rows.length + ' employees')}
            ${advTile('Trains to requirements', totalTrainsToReq ? fmt(totalTrainsToReq) : 'all met', totalTrainsToReq ? '' : 'good', totalTrainsToReq ? 'all employees' + (unreachable ? ' · ' + unreachable + ' unreachable in-role' : '') : '')}
        </div>`;
        // Needs attention: one line per flagged employee, plain-language tags (no "better as" tags)
        const chipA = (k, t, why) => `<span class="tcd-flag ${k}" style="margin:3px 4px 0 0;"${why ? ` title="${escapeAttr(why)}"` : ''}>${escapeHTML(t)}</span>`;
        const tagsOf = r => {
            const out = [];
            r.issues.forEach(i => {
                if (i.t === 'settling' && r.settle) out.push(chipA('n', 'settling in ' + r.settle.current + '/10 · +' + r.settle.pending + ' in ' + r.settle.daysLeft + 'd'));
                else if (i.t === 'low eff') out.push(chipA('bad', 'low effectiveness'));
                else if (i.t === 'addicted') out.push(chipA('bad', 'addiction ' + r.addiction));
                else if (/d idle$/.test(i.t)) out.push(chipA('warn', r.idleDays + ' day' + (r.idleDays === 1 ? '' : 's') + ' idle') + (r.inactivity < 0 ? chipA('n', 'inactivity ' + r.inactivity) : ''));
                else if (i.t === 'below req') out.push(chipA('warn', 'below requirements' + (r.trainsToReq && r.trainsToReq !== Infinity ? ' · ' + fmt(r.trainsToReq) + ' trains' : '')));
                else out.push(chipA(i.c || 'n', i.t + (i.why ? ' ' + i.why : ''), i.why));
            });
            return out.join('');
        };
        const attnA = attention.slice().sort((a, b) => b.issues.length - a.issues.length || a.total - b.total);
        const needsA = attnA.length ? attnA.map(r => `<div style="padding:7px 0;border-bottom:1px solid #24242b;">
                <div style="display:flex;justify-content:space-between;gap:8px;font-size:13px;"><span style="min-width:0;"><b>${escapeHTML(r.name)}</b> <span class="tcd-note">${escapeHTML(r.pos)}</span></span><b style="color:${effColor(r.total)} !important;white-space:nowrap;">${r.total} eff</b></div>
                <div>${tagsOf(r)}</div></div>`).join('')
            : `<div class="tcd-card"><div class="v good" style="font-size:14px;">All clear - nobody flagged</div></div>`;
        // This week: this week so far against the same days last week, on one scale
        const barA = (k, val, col) => `<div style="display:grid;grid-template-columns:minmax(110px,140px) 1fr auto;gap:8px;align-items:center;font-size:12.5px;padding:3px 0;">
            <span>${k}</span><div style="height:10px;border-radius:5px;background:#1d1d23;"><div style="width:${val > 0 && mxW > 0 ? Math.max(2, val / mxW * 100) : 0}%;height:10px;border-radius:5px;background:${col};"></div></div><b style="text-align:right;">${moneyShort(val)}</b></div>`;
        const mxW = Math.max(o.cmpCur || 0, o.cmpPrev || 0, o.soFar || 0);
        const weekA = o.days ? (o.cmpDays
                ? barA('This week (' + o.cmpDays + ' day' + (o.cmpDays === 1 ? '' : 's') + ')', o.cmpCur, '#cf8612') + barA('Same days last week', o.cmpPrev, '#5a5a66')
                : barA('This week (' + o.days + ' day' + (o.days === 1 ? '' : 's') + ')', o.soFar, '#cf8612'))
              + `<div class="tcd-note" style="margin-top:2px;">${o.prevTotal != null ? 'Last full week ' + moneyShort(o.prevTotal) + (o.prevDays < 7 ? ' (' + o.prevDays + '/7 days)' : '') : ''}${o.rolling != null ? (o.prevTotal != null ? ' · ' : '') + 'Torn\'s rolling 7 days ' + moneyShort(o.rolling) : ''}</div>`
            : `<div class="tcd-note">No days recorded yet this week (it starts ${histMD(o.start)}).</div>`;
        // Sunday re-rank: the estimated stars and where you'd stand, in two lines (details on Rankings)
        const sundayA = (() => {
            const R = rerankData();
            if (!R) {
                if (!_rrBusy && !_rrErr) loadRerank().then(() => { if (ui.tab === 'advisor') render(); });
                return `<div class="tcd-note">${_rrErr ? escapeHTML(_rrErr) : '<span class="tcd-spin"></span>Loading…'}</div>`;
            }
            if (!R.ready || !R.me) return `<div class="tcd-note">${escapeHTML(R.note || 'Your company isn\'t in the Hub\'s company list yet.')}</div>`;
            const M = R.me, B = R.band, E = R.estimate;
            const col = E && E.ready ? (E.call === 'up' ? '#4ade80' : E.call === 'down' ? '#f87171' : '#f0a020') : '#f0a020';
            const call = E && E.ready ? (E.call === 'up' ? 'likely up one' : E.call === 'down' ? 'likely down one' : 'likely stays') : '';
            return `<div style="display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;"><span class="tcd-note">Sunday ${histDM(R.week)}</span>
                ${E && E.ready ? `<b style="font-size:20px;color:${col} !important;">${E.est}★</b>` : ''}
                <span style="font-size:12.5px;">${call ? call + ' · ' : ''}projected ${moneyShort(M.projected)}, ${M.place} of ${fmt(R.total)}${B ? ' (' + B.place + ' of ' + B.size + ' at ' + B.rating + '★)' : ''}</span></div>
                <div class="tcd-note" style="margin-top:4px;">${R.gap ? moneyShort(R.gap.amount) + ' more by Sunday passes ' + escapeHTML(R.gap.name || 'the next company') + ' · ' : ''}details on Rankings</div>`;
        })();
        // (the tab's one-line summary above already reads "This week $X so far · ±N% vs last week · re-rank in …", so
        //  headLine isn't drawn a second time)
        void headLine;
        body.innerHTML = tilesA
            + `<div class="tcd-h">Needs attention ${attention.length ? `<span class="tcd-note">${attention.length}</span>` : ''}</div>${needsA}`
            + `<div class="tcd-h">This week</div>${weekA}`
            + `<div class="tcd-h">Sunday re-rank</div>${sundayA}`;
        // (0.14.0: the Needs attention table's sort menu and sortable headers went with the table; ui.advSort is unused)
    }

    // ---------- Company ranking ----------
    // Torn ranks companies on total weekly income (re-ranked Sundays 18:00 TCT).
    // company/search returns other companies with their income, so we can place
    // ourselves in the field of our own company type.
    const RANK_TTL = 6 * 3600 * 1000;
    const RANK_PAGE = 100;      // per-request limit
    const RANK_MAX_PAGES = 20;  // safety cap (2,000 companies)

    // TCD: the Console asked Torn's company/search here. The Hub already captures the WHOLE field of your company
    // type every day at 19:00 TCT (op field), so the same filter strings are applied to that list on this device and
    // fetchRankings below runs unchanged. Supported filters: type / rating / weeklyIncome with Torn's conditions.
    // The list comes back sorted by weekly income, low to high, and is not cut to `limit` below a full page (the
    // whole field is already here, so the closest companies are never left out).
    let _fieldMem = null;   // { at, rows } - one Hub read serves the several searches a ranking makes
    async function hubFieldRows() {
        if (_fieldMem && Date.now() - _fieldMem.at < 60000) return _fieldMem.rows;
        // [Hub API call - TornCompanyDirector]
        const d = await hubApi('field');
        if (!d.ok) throw new Error(d.error || 'The Hub has no company list yet.');
        const rows = (d.companies || []).map(c => ({ id: c.id, name: c.name, rating: c.rating,
            income: { weekly: c.weekly_income, daily: c.daily_income }, customers: { weekly: c.weekly_customers, daily: c.daily_customers },
            employees: { hired: c.hired, capacity: c.capacity } }));
        _fieldMem = { at: Date.now(), rows, day: d.day };
        return rows;
    }
    async function searchCompanies(filters, limit, offset) {
        const rows = await hubFieldRows();
        const tests = String(filters).split(',').map(f => f.split(':')).filter(x => x.length === 3);
        const val = (c, f) => f === 'rating' ? Number(c.rating) : f === 'weeklyIncome' ? Number(c.income.weekly) || 0 : null;
        const cmp = (a, cond, b) => cond === 'Greater' ? a > b : cond === 'GreaterOrEqual' ? a >= b : cond === 'Equal' ? a === b
            : cond === 'LessOrEqual' ? a <= b : cond === 'Less' ? a < b : cond === 'NotEqual' ? a !== b : true;
        const hit = rows.filter(c => tests.every(([f, cond, v]) => f === 'type' ? true : (val(c, f) === null ? true : cmp(val(c, f), cond, Number(v)))))
            .sort((a, b) => (Number(a.income.weekly) || 0) - (Number(b.income.weekly) || 0));
        return limit >= RANK_PAGE ? hit.slice(offset, offset + limit) : hit;
    }
    const mapCo = c => ({
        id: c.id, name: c.name, rating: c.rating,
        weekly: (c.income && c.income.weekly) || 0,
        daily: (c.income && c.income.daily) || 0,
        customers: (c.customers && c.customers.weekly) || 0,
        hired: c.employees && c.employees.hired,
        capacity: c.employees && c.employees.capacity,
    });

    // Per-company daily cache, kept for 7 days, so comparisons can show movement
    // rather than just a single snapshot.
    const RIVAL_DAYS = 7;
    function loadRivals() { return store.get('rivals', {}); }
    function recordRivals(list) {
        if (!Array.isArray(list) || !list.length) return;
        const r = loadRivals();
        const key = tornDayKey(Date.now());
        list.forEach(c => {
            if (!c || !c.id) return;
            const id = String(c.id);
            const rec = r[id] || (r[id] = { name: c.name, days: {} });
            rec.name = c.name || rec.name;
            rec.days[key] = { weekly: c.weekly, daily: c.daily, customers: c.customers,
                rating: c.rating, hired: c.hired, capacity: c.capacity };
            const ks = Object.keys(rec.days).sort();
            while (ks.length > RIVAL_DAYS) delete rec.days[ks.shift()];
        });
        // drop companies not seen for a week
        const cutoff = tornDayKey(Date.now() - RIVAL_DAYS * 86400000);
        Object.keys(r).forEach(id => {
            const ks = Object.keys(r[id].days || {});
            if (!ks.length || ks.every(k => k < cutoff)) delete r[id];
        });
        store.set('rivals', r);
    }
    function rivalTrend(id) {
        const rec = loadRivals()[String(id)];
        if (!rec) return null;
        const ks = Object.keys(rec.days).sort();
        if (ks.length < 2) return { days: ks.length, first: null, last: rec.days[ks[ks.length-1]] };
        return { days: ks.length, firstKey: ks[0], lastKey: ks[ks.length-1],
            first: rec.days[ks[0]], last: rec.days[ks[ks.length-1]] };
    }

    // Ranking compares against the companies you're actually chasing: those rated
    // ABOVE you. At 10 stars there is nothing higher, so it compares against 10-star
    // companies and below. Within that band, position is by weekly income.
    function ratingFilterFor(myRating) {
        const r = Number(myRating) || 0;
        return r >= 10 ? `rating:LessOrEqual:${r}` : `rating:Greater:${r}`;
    }
    // ---- ranking filters ----
    // API-native filters are sent in the query (cheap). Client-side ones are applied
    // to the returned list. TRUE RANK is always computed unfiltered within your rating
    // band, so shaping the comparison list can never flatter your actual position.
    const RANK_COND = ['Greater', 'GreaterOrEqual', 'Equal', 'LessOrEqual', 'Less', 'NotEqual'];
    function rankFilterCfg() {
        const c = store.get('rankFilters', null) || {};
        return {
            ratingOn: !!c.ratingOn,
            ratingCond: c.ratingCond || 'GreaterOrEqual',
            ratingValue: c.ratingValue === undefined ? '' : c.ratingValue,
            hideDormant: c.hideDormant !== false,
        };
    }
    function saveRankFilters(c) { store.set('rankFilters', c); }
    function isDormant(c) {
        return !(Number(c.weekly) > 0) && !(Number(c.daily) > 0) && !(Number(c.customers) > 0);
    }

    async function fetchRankings(force, onProgress) {
        const cached = store.get('rankings', null);
        if (!force && cached && (Date.now() - cached.at) < RANK_TTL) return cached;
        const pf = state.data && state.data.profile;
        const typeId = pf && Number(pf.company_type);
        const myWeekly = Number(pf && pf.weekly_income) || 0;
        const myRating = Number(pf && pf.rating) || 0;
        if (!typeId) throw new Error('Company type unknown — refresh company data first.');
        const cfg = rankFilterCfg();

        // TRUE RANK: always the unfiltered count within your rating band.
        const trueBase = `type:Equal:${typeId},${ratingFilterFor(myRating)}`;
        const above = [];
        let truncated = false;
        for (let page = 0; page < RANK_MAX_PAGES; page++) {
            if (onProgress) onProgress(above.length);
            const batch = await searchCompanies(
                `${trueBase},weeklyIncome:Greater:${myWeekly}`, RANK_PAGE, page * RANK_PAGE);
            batch.forEach(c => above.push(mapCo(c)));
            if (batch.length < RANK_PAGE) break;
            if (page === RANK_MAX_PAGES - 1) truncated = true;
        }
        const trueAboveCount = above.length;

        // COMPARISON LIST: the user's filters, optionally still within the band.
        const ratingPart = (cfg.ratingOn && cfg.ratingValue !== '' && !isNaN(Number(cfg.ratingValue)))
            ? `rating:${cfg.ratingCond}:${Math.round(Number(cfg.ratingValue))}`
            : ratingFilterFor(myRating);
        const compParts = [`type:Equal:${typeId}`, ratingPart];
        const compAboveFilter = compParts.concat([`weeklyIncome:Greater:${myWeekly}`]).join(',');
        const compBelowFilter = compParts.concat([`weeklyIncome:Less:${myWeekly}`]).join(',');
        let compAbove = [], compBelow = [];
        try { compAbove = (await searchCompanies(compAboveFilter, 40, 0)).map(mapCo); } catch (e) { logErr('ranking: above', e); }
        try { compBelow = (await searchCompanies(compBelowFilter, 40, 0)).map(mapCo); } catch (e) { logErr('ranking: below', e); }
        if (cfg.hideDormant) {
            compAbove = compAbove.filter(c => !isDormant(c));
            compBelow = compBelow.filter(c => !isDormant(c));
        }

        const rec = { at: Date.now(), typeId, myWeekly, myRating, truncated,
            band: myRating >= 10 ? `${myRating}★ and below` : `above ${myRating}★`,
            aboveCount: trueAboveCount,
            filtered: !!cfg.ratingOn,
            above: compAbove.sort((a, b) => a.weekly - b.weekly).slice(0, 6),
            below: compBelow.sort((a, b) => b.weekly - a.weekly).slice(0, 4) };
        store.set('rankings', rec);
        recordRivals(rec.above.concat(rec.below));
        return rec;
    }

    function rankingView() {
        const rec = store.get('rankings', null);
        if (!rec || rec.aboveCount === undefined) return null;
        const pf = (state.data && state.data.profile) || {};
        const me = { id: (state.data && state.data.detailed && state.data.detailed.ID) || null,
            name: pf.name || 'Your company', rating: pf.rating,
            weekly: Number(pf.weekly_income) || 0, hired: pf.employees_hired,
            capacity: pf.employees_capacity, _me: true };
        const rank = rec.aboveCount + 1;
        const nextUp = rec.above.length ? rec.above[0] : null;
        const nextDown = rec.below.length ? rec.below[0] : null;
        const rows = rec.above.slice(0, 5).sort((a, b) => b.weekly - a.weekly)
            .map((c, i) => ({ c, rank: rank - (Math.min(5, rec.above.length) - i) }))
            .concat([{ c: me, rank }])
            .concat(rec.below.slice(0, 3).map((c, i) => ({ c, rank: rank + 1 + i })));
        return { rows, rank, nextUp, nextDown, me, at: rec.at, truncated: rec.truncated,
            aboveCount: rec.aboveCount, band: rec.band, myRating: rec.myRating };
    }

    // ---------- Employee performance ----------
    // Per-employee trends, drawn from the daily history snapshots (each stores an
    // `emp` array with every employee's effectiveness breakdown for that day).
    // Reuses the same sparkline renderer as the History tab.
    const EMP_SERIES = {
        total:      { label: 'Total effectiveness', color: '#7ee0a0', money: false },
        ws:         { label: 'Working stats',       color: '#8ab4f8', money: false },
        mgmt:       { label: 'Management bonus',    color: '#f0c060', money: false },
        // Penalties are stored negative. `invert` plots their magnitude instead, so
        // more inactivity reads as a spike rather than a dip, with 0 as the baseline.
        addiction:  { label: 'Addiction penalty',   color: '#f87171', money: false, invert: true, zeroBase: true },
        inactivity: { label: 'Inactivity penalty',  color: '#f0a020', money: false, invert: true, zeroBase: true },
    };
    // Raw stored value -> charted value (penalties become positive magnitudes).
    // Value for a series, flipped to a positive magnitude for penalty series.
    function empVal(rec, k) {
        if (!rec || rec[k] === undefined || rec[k] === null) return null;
        const v = Number(rec[k]);
        if (isNaN(v)) return null;
        return EMP_SERIES[k] && EMP_SERIES[k].invert ? Math.abs(v) : v;
    }

    // Every employee seen in history or on the current roster, newest name wins.
    function employeeIndex() {
        const map = {};
        empList().forEach(e => { map[String(e.id)] = { id: String(e.id), name: e.name || e.id, pos: e.position || '—', current: true }; });
        const h = loadHistory();
        Object.keys(h).forEach(k => {
            const day = h[k];
            if (!day || day.weekly || !Array.isArray(day.emp)) return;
            day.emp.forEach(e => {
                const id = String(e.id);
                if (!map[id]) map[id] = { id, name: e.name || id, pos: e.position || '—', current: false };
            });
        });
        return Object.keys(map).map(k => map[k])
            .sort((a, b) => (b.current - a.current) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    }

    // Day-by-day series for one employee across the trend window.
    function employeeSeries(id, days) {
        const h = loadHistory();
        const keys = Object.keys(h).filter(k => !h[k].weekly && Array.isArray(h[k].emp)).sort().slice(-days);
        return keys.map(key => {
            const rec = (h[key].emp || []).find(e => String(e.id) === String(id)) || null;
            return { key, rec };
        });
    }

    function renderEmployee(body) {
        const people = employeeIndex();
        if (!people.length) { body.innerHTML = emptyOrLoad(); return; }
        if (!ui.empSel || !people.some(p => p.id === ui.empSel)) ui.empSel = people[0].id;
        const days = trendWindow();
        const series = employeeSeries(ui.empSel, days);
        const who = people.find(p => p.id === ui.empSel);
        const present = series.filter(s => s.rec);

        const winBtns = [7, 14, 30, 60, 90].map(d =>
            `<button class="tcd-btn ${d === days ? '' : 'ghost'} trend-win" data-d="${d}" style="padding:4px 9px;">${d}d</button>`).join('');

        if (!present.length) {
            body.innerHTML = `
                <div class="tcd-row" style="gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:8px;">
                    <select class="tcd-select" id="emp-sel" style="flex:2;min-width:200px;">
                        ${people.map(p => `<option value="${escapeAttr(p.id)}" ${p.id===ui.empSel?'selected':''}>${escapeHTML(p.name)} — ${escapeHTML(p.pos)}${p.current?'':' (former)'}</option>`).join('')}
                    </select>
                </div>
                <div class="tcd-note">No history recorded for this employee yet. Daily snapshots build up one per Torn day — come back after a day or two.</div>`;
            return;
        }

        const latest = present[present.length - 1].rec;
        const first = present[0].rec;
        const card = (k) => {
            const cfg = EMP_SERIES[k];
            const now = empVal(latest, k) || 0, was = empVal(first, k) || 0;
            const d = now - was;
            // For penalties, rising is bad; for everything else, rising is good.
            const good = cfg.invert ? d < 0 : d > 0;
            const bad = cfg.invert ? d > 0 : d < 0;
            return `<div class="tcd-card"><div class="k">${cfg.label}</div>
                <div class="v" style="color:${cfg.color} !important;">${now}</div>
                <div class="k" style="margin-top:2px;color:${good?'#4ade80':bad?'#f87171':'#8a8a94'};">
                    ${d>0?'▲ +':d<0?'▼ ':'■ '}${d===0?'no change':Math.abs(d)} over ${present.length}d</div></div>`;
        };

        const charts = Object.keys(EMP_SERIES).map(k => {
            const cfg = EMP_SERIES[k];
            const pts = series.map(s => {
                const v = empVal(s.rec, k);
                const extra = [];
                if (s.rec) {
                    if (s.rec.position) extra.push('Position\u0001' + s.rec.position);
                    Object.keys(EMP_SERIES).forEach(o => {
                        if (o !== k && s.rec[o] !== undefined) extra.push(EMP_SERIES[o].label + '\u0001' + empVal(s.rec, o));
                    });
                }
                return { key: s.key, extra, v };
            });
            return `<div class="tcd-card"><div class="k">${cfg.label}</div>
                ${sparkline(pts, cfg.color, cfg.money, cfg.label, !!cfg.invert)}</div>`;
        }).join('');

        // Position changes are worth calling out — they explain sudden jumps.
        const moves = [];
        let lastPos = null;
        series.forEach(s => {
            if (!s.rec || !s.rec.position) return;
            if (lastPos && s.rec.position !== lastPos) moves.push({ key: s.key, from: lastPos, to: s.rec.position });
            lastPos = s.rec.position;
        });

        body.innerHTML = `
            <div class="tcd-row" style="gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:8px;">
                <select class="tcd-select" id="emp-sel" style="flex:2;min-width:200px;">
                    ${people.map(p => `<option value="${escapeAttr(p.id)}" ${p.id===ui.empSel?'selected':''}>${escapeHTML(p.name)} — ${escapeHTML(p.pos)}${p.current?'':' (former)'}</option>`).join('')}
                </select>
                ${winBtns}
            </div>
            <div class="tcd-note" style="margin-bottom:8px;">${escapeHTML(who.name)} — ${present.length} day${present.length===1?'':'s'} of history${who.current?'':' · no longer on the roster'}.</div>
            <div class="tcd-h" style="margin-top:0;">Current breakdown</div>
            <div class="tcd-cards" style="grid-template-columns:repeat(3,1fr);">
                ${Object.keys(EMP_SERIES).map(card).join('')}
            </div>
            ${moves.length ? `<div class="tcd-h">Position changes</div>
                <table class="tcd-tbl"><thead><tr><th>Date</th><th>From</th><th>To</th></tr></thead>
                <tbody>${moves.map(m => `<tr><td>${weekdayOf(m.key)} ${m.key}</td><td>${escapeHTML(m.from)}</td>
                    <td style="color:#f0a020;">${escapeHTML(m.to)}</td></tr>`).join('')}</tbody></table>` : ''}
            <div class="tcd-h">Daily trends</div>
            <div class="tcd-cards" style="grid-template-columns:repeat(2,1fr);">${charts}</div>`;

        const sel = body.querySelector('#emp-sel');
        if (sel) sel.addEventListener('change', () => { ui.empSel = sel.value; render(); });
        body.querySelectorAll('.trend-win').forEach(b => b.addEventListener('click', () => {
            store.set('trendDays', Number(b.dataset.d) || 30); render();
        }));
    }

    // ---------- Wages ----------
    // Debuff-based salary penalties. Points are the absolute value of the negative
    // addiction / inactivity effectiveness components. Each debuff type has its own
    // percentage-per-point rate, a minimum number of points before any penalty is
    // applied, and an overall cap on the total reduction.
    const EMPLOYEES_URL = 'https://www.torn.com/companies.php?step=your&type=1#/option=employees';
    const WAGE_DEFAULTS = { addictPct: 2, addictMin: 3, inactPct: 3, inactMin: 2, maxCut: 50 };
    function wageCfg() { return Object.assign({}, WAGE_DEFAULTS, store.get('wageRules', {}) || {}); }
    function saveWageCfg(c) { store.set('wageRules', c); hubSyncSchedule(); }

    // Penalty for one employee under the current rules.
    function wagePenalty(emp, cfg) {
        const eff = emp.effectiveness || {};
        const addictPts = Math.max(0, -(Number(eff.addiction) || 0));
        const inactPts  = Math.max(0, -(Number(eff.inactivity) || 0));
        // A debuff only counts once it reaches its own minimum-point threshold.
        const addictCounted = addictPts >= Number(cfg.addictMin) ? addictPts : 0;
        const inactCounted  = inactPts  >= Number(cfg.inactMin)  ? inactPts  : 0;
        const rawPct = addictCounted * Number(cfg.addictPct) + inactCounted * Number(cfg.inactPct);
        const pct = Math.min(Number(cfg.maxCut), rawPct);
        const wage = Number(emp.wage) || 0;
        const newWage = Math.round(wage * (1 - pct / 100));
        return { addictPts, inactPts, addictCounted, inactCounted, rawPct, pct,
                 capped: rawPct > Number(cfg.maxCut), wage, newWage, cut: wage - newWage };
    }

    function onEmployeesPage() {
        try {
            return location.pathname.indexOf('/companies.php') >= 0
                && /option=employees/.test(location.hash + location.search);
        } catch (e) { return false; }
    }

    // Writes a value into Torn's native salary input for one employee. Mirrors the
    // approach used by the Employee Salary Helper: locate the employee's <li> by
    // data-user/data-id, set `.pay input`, then fire input/change/blur so Torn's own
    // handlers register the change. The user still presses Save on Torn's page.
    function setNativeSalary(id, value) {
        const raw = String(value).replace(/[^0-9]/g, '');
        const li = document.querySelector(`li[data-user="${id}"]`) || document.querySelector(`li[data-id="${id}"]`);
        const input = li ? li.querySelector('.pay input') : null;
        if (!input) return false;
        input.focus();
        input.value = raw;
        ['input', 'change', 'blur'].forEach(t => input.dispatchEvent(new Event(t, { bubbles: true })));
        return true;
    }

    function renderWages(body) {
        const emps = empList();
        if (!emps.length) { body.innerHTML = emptyOrLoad(); return; }
        const cfg = wageCfg();
        const rows = emps.map(e => Object.assign({ e, name: e.name || e.id, id: e.id, pos: e.position || '—' },
                                                 wagePenalty(e, cfg)))
                         .sort((a, b) => b.cut - a.cut);
        const affected = rows.filter(r => r.pct > 0);
        const totalCut = rows.reduce((t, r) => t + r.cut, 0);
        const totalWage = rows.reduce((t, r) => t + r.wage, 0);
        const onPage = onEmployeesPage();

        const num = (id, val, min, max, suffix) => `<input class="tcd-input wage-cfg" id="${id}" type="number" min="${min}" max="${max}" step="0.5" value="${val}" style="width:80px;">${suffix ? `<span class="tcd-note">${suffix}</span>` : ''}`;

        body.innerHTML = `
            <div class="tcd-h" style="margin-top:0;">Penalty rules</div>
            <table class="tcd-tbl tcd-pen-tbl" data-nocards="1" style="margin-bottom:8px;"><thead><tr>
                <th>Debuff</th><th>% per point</th><th>Min points before penalty</th>
            </tr></thead><tbody>
                <tr><td>Addiction</td><td style="white-space:nowrap;">${num('wr-apct', cfg.addictPct, 0, 100, '%')}</td>
                    <td>${num('wr-amin', cfg.addictMin, 0, 50, '')}</td></tr>
                <tr><td>Inactivity</td><td style="white-space:nowrap;">${num('wr-ipct', cfg.inactPct, 0, 100, '%')}</td>
                    <td>${num('wr-imin', cfg.inactMin, 0, 50, '')}</td></tr>
            </tbody></table>
            <div class="tcd-row" style="gap:10px;align-items:center;">
                <label class="tcd-note" style="color:#e8e8ea;">Maximum reduction cap</label>
                ${num('wr-cap', cfg.maxCut, 0, 100, '% of wage')}
            </div>

            <div class="tcd-cards" style="grid-template-columns:repeat(3,1fr);margin:10px 0;">
                <div class="tcd-card"><div class="k">Employees penalised</div><div class="v ${affected.length ? 'amber' : 'good'}">${affected.length}<span style="font-size:11px;color:#a6a6b0;"> of ${rows.length}</span></div></div>
                <div class="tcd-card"><div class="k">Daily saving</div><div class="v good">${money(totalCut)}</div></div>
                <div class="tcd-card"><div class="k">New daily wage bill</div><div class="v">${money(totalWage - totalCut)}<div class="k" style="margin-top:2px;">from ${money(totalWage)}</div></div></div>
            </div>

            <table class="tcd-tbl"><thead><tr>
                <th>Employee</th><th>Position</th><th class="num">Addict</th><th class="num">Inact</th>
                <th class="num">Penalty</th><th class="num">Current</th><th class="num">New wage</th><th class="num">Change</th>
            </tr></thead><tbody>${rows.map(r => `<tr>
                <td>${escapeHTML(r.name)}</td>
                <td>${escapeHTML(r.pos)}</td>
                <td class="num" style="color:${r.addictCounted ? '#f87171' : '#8a8a94'} !important;">${r.addictPts ? '-' + r.addictPts : '0'}${r.addictPts && !r.addictCounted ? '<div style="font-size:10px;color:#8a8a94;">under min</div>' : ''}</td>
                <td class="num" style="color:${r.inactCounted ? '#f87171' : '#8a8a94'} !important;">${r.inactPts ? '-' + r.inactPts : '0'}${r.inactPts && !r.inactCounted ? '<div style="font-size:10px;color:#8a8a94;">under min</div>' : ''}</td>
                <td class="num" style="color:${r.pct ? '#f0c060' : '#8a8a94'} !important;font-weight:${r.pct ? '700' : '400'};">${r.pct.toFixed(1)}%${r.capped ? '<div style="font-size:10px;color:#f87171;">capped</div>' : ''}</td>
                <td class="num">${money(r.wage)}</td>
                <td class="num" style="color:${r.cut ? '#4ade80' : '#e8e8ea'} !important;font-weight:700;">${money(r.newWage)}</td>
                <td class="num" style="color:${r.cut ? '#f87171' : '#8a8a94'} !important;">${r.cut ? '-' + money(r.cut) : '—'}</td>
            </tr>`).join('')}</tbody></table>

            <div class="tcd-row" style="margin-top:10px;gap:8px;flex-wrap:wrap;">
                ${onPage
                    ? `<button class="tcd-btn" id="wg-apply">Fill in new wages (${affected.length})</button>`
                    : `<button class="tcd-btn" id="wg-goto">Go to employees page</button>`}
                <button class="tcd-btn ghost" id="wg-reset">Reset rules</button>
            </div>
            <div class="tcd-note" style="margin-top:8px;">${onPage
                ? 'Fills Torn\'s own salary boxes with the new figures. <b>You still have to press Save on Torn\'s page</b> — nothing is submitted for you.'
                : 'Wages can only be filled in on Torn\'s employees page. Use the button above to go there, then return to this tab.'}</div>
            <div id="wg-result" class="tcd-note" style="margin-top:6px;"></div>`;

        body.querySelectorAll('.wage-cfg').forEach(i => i.addEventListener('change', () => {
            const c = wageCfg();
            c.addictPct = Number(body.querySelector('#wr-apct').value) || 0;
            c.addictMin = Number(body.querySelector('#wr-amin').value) || 0;
            c.inactPct  = Number(body.querySelector('#wr-ipct').value) || 0;
            c.inactMin  = Number(body.querySelector('#wr-imin').value) || 0;
            c.maxCut    = Number(body.querySelector('#wr-cap').value) || 0;
            saveWageCfg(c); render();
        }));
        const rst = body.querySelector('#wg-reset');
        if (rst) rst.addEventListener('click', () => { store.del('wageRules'); render(); });
        const goto = body.querySelector('#wg-goto');
        if (goto) goto.addEventListener('click', () => { location.href = EMPLOYEES_URL; });
        const apply = body.querySelector('#wg-apply');
        if (apply) apply.addEventListener('click', () => {
            let done = 0, missed = [];
            rows.forEach(r => {
                if (!r.cut) return;
                if (setNativeSalary(r.id, r.newWage)) done++; else missed.push(r.name);
            });
            const out = body.querySelector('#wg-result');
            out.innerHTML = done
                ? `Filled <b style="color:#4ade80;">${done}</b> salary field${done === 1 ? '' : 's'}. Now press <b>Save</b> on Torn's page.${missed.length ? ` Couldn't find: ${escapeHTML(missed.join(', '))} — scroll the employee list so every row is loaded, then try again.` : ''}`
                : `No salary fields found. Make sure the employee list is visible on the page, then try again.`;
        });
    }

    // ---------- Applications ----------
    // Scores each applicant against every position using the same working-stats model
    // as the roster, so you can see their best fit before hiring.
    // Hire simulator: score a hypothetical employee's stats against every position and
    // compare their projected effectiveness with the current roster.
    function simCfg() {
        return Object.assign({ man: 0, int: 0, end: 0, merits: 0 }, store.get('hireSim', {}) || {});
    }
    function saveSimCfg(c) { store.set('hireSim', c); }

    // Director education is a company-wide component, so take it from the roster.
    function directorEduValue() {
        const vals = empList().map(e => Number((e.effectiveness || {}).director_education))
                              .filter(v => !isNaN(v));
        return vals.length ? Math.max.apply(null, vals) : 0;
    }

    // Best position and projected effectiveness for a set of raw stats.
    function simulateHire(stats, merits) {
        const positions = Object.keys(settings.positions).filter(p => reqStatsFor(p).length);
        if (!positions.length) return null;
        const fake = { manual_labor: stats.man, intelligence: stats.int, endurance: stats.end,
                       effectiveness: {} };
        const scored = positions.map(pos => {
            const reqs = reqStatsFor(pos);
            const ws = reqs.reduce((t, r) => t + effPerStat(stats[r.stat], r.req), 0);
            const short = reqs.filter(r => belowReq(stats[r.stat], r.req));
            // Management applies only while short of a requirement.
            return { pos, ws, short, reqs };
        }).sort((a, b) => b.ws - a.ws);
        const edu = directorEduValue();
        return scored.map(x => Object.assign({}, x, {
            atHire:  Math.floor(x.ws + Number(merits || 0) + edu),          // settle-in not yet earned
            settled: Math.floor(x.ws + Number(merits || 0) + edu + SETTLE_MAX),
        }));
    }

    // =====================================================================
    // HIRING TAB (v1.85.0)
    //
    // The old "Applications" tab became "Hiring" with two views:
    //   Applicants  — the previous Applications tab, unchanged.
    //   Scout pool  — a list of players the director has scanned off Torn pages, to
    //                 find people worth approaching for a job.
    //
    // User's decisions (Dec 2 2026):
    //  - The pool is the Console's OWN database. It is deliberately NOT shared with the
    //    Heart Breakers Suite / Hub recruit pool.
    //  - "Contacted" tracking is separate from the faction's.
    //  - Working stats are private in Torn (visible only to the player and their
    //    director), so the API cannot supply them for strangers. They are entered by
    //    hand per player, once the player has told the director what they are.
    //  - v1.87.0: filters and Mail / Chat contact are built — see the FILTERS and
    //    CONTACT blocks below for exactly what the user chose (and what was declined).
    //    The next three lines describe v1.85.0 and are kept for history:
    //  - FILTERS ARE NOT DESIGNED YET ("brainstorm filters later"). This build stores
    //    what a check returns and lets the table be sorted; do not add filters or a
    //    score without that brainstorm.
    //  - v1.86.0: Scout pool drawn as cards (user chose option B), names cleaned of
    //    other scripts' overlay text, and an optional background collector like the
    //    Suite's. See hireCollect / hireAuto* / renderScout.
    //  - Sharing the pool between directors is NOT built yet (open design question).
    //    The pool is device-local and is not part of the Firebase sync payload.
    //
    // Torn rules: "Scan this page" only reads the page already open in the browser —
    // no request is made to any Torn page. Checks go through the API only.
    //
    // API cost: scanning is free. A check is ONE call per player (v1 user profile),
    // only when the director presses Check.
    // TCD: checks are made BY THE HUB with the director's stored key (op check): 10 players per request, one request
    // per 10 seconds = at most 60 reads a minute, leaving room under Torn's 100/minute for the Hub's own reads and
    // the user's other scripts. The device never calls Torn.
    // =====================================================================
    const HIRE_POOL_MAX = 5000;          // players kept in the pool
    const HIRE_CHECK_BATCH = 10;         // players per Hub check request (the Hub's limit)
    const HIRE_CHECK_GAP_MS = 10000;     // pause between Hub check requests (the Hub's limit)
    const HIRE_PAGE = 100;               // rows rendered at a time ("Show more" adds another page)
    const HIRE_CITY_JOBS = ['army', 'grocer', 'casino', 'medical', 'education', 'law'];
    // Key errors that mean no further call can succeed — stop the run instead of
    // burning one failed request per player.
    const HIRE_FATAL_CODES = [1, 2, 10, 13, 16, 18];

    // Pool row: { name, added, checked, level, age, last, jobType, jobName, jobPos,
    //             compId, state, ws:[man,int,end], contacted, err }   (times in seconds)
    // Held in memory after the first read; every change is written straight back.
    // v1.90.0 FIX (user: "Contacted box is not being saved as checked."):
    // The pool used to be read from storage ONCE per page and kept in memory. Every
    // open Torn tab runs this script, so each tab held its own copy, and whichever tab
    // saved last wrote its whole (older) copy over the others' changes. With the
    // background collector on that happens constantly: the Mail button opens a
    // compose tab, that tab (or any other Torn tab) collects a player a few seconds
    // later and saves, and a contacted mark made elsewhere in the meantime is gone.
    // Now every save bumps a small revision key ('hirePoolRev'); hirePool() compares it
    // (one tiny read) and reloads the pool whenever another tab has saved since. All
    // changes are made as "hirePool()[id].x = …; saveHirePool()" in one synchronous
    // step, so they are always applied to the latest stored pool. The check queue,
    // which works across awaits, re-reads the row after each await and saves after
    // every player for the same reason.
    // Second cause closed at the same time: store.set() swallows a failed write, so in
    // Torn PDA (no GM storage, ~5 MB shared with Torn) a full localStorage silently
    // dropped the save. saveHirePool() now reports that in the Scout status line.
    let _hirePool = null, _hireRev = null;
    function hirePool() {
        const rev = store.get('hirePoolRev', 0) || 0;
        if (!_hirePool || rev !== _hireRev) { _hirePool = store.get('hirePool', {}) || {}; _hireRev = rev; }
        return _hirePool;
    }
    function saveHirePool() {
        const pool = _hirePool || (_hirePool = {});
        let ok = false;
        try { if (hasGM.set) { GM_setValue(GMK('hirePool'), pool); ok = true; } } catch (e) {}   // 'tcd.' name (0.5.1)
        if (!ok) {
            try { localStorage.setItem('TCD_hirePool', JSON.stringify(pool)); ok = true; }
            catch (e) { logErr('hire pool save', e); }
        }
        if (ok) { _hireRev = Date.now() + Math.random(); store.set('hirePoolRev', _hireRev); }
        else hireRun.msg = 'Could not save the scout pool: the browser storage Torn shares with scripts is full. Remove players from the pool, or lower "History days retained" in Settings.';
        return ok;
    }
    const hireSleep = ms => new Promise(r => setTimeout(r, ms));

    // v1.86.0: names. Other userscripts draw their own text inside Torn's player links
    // (stat estimates and the like), so the link's full text is not a safe name — the
    // v1.85.0 pool picked up strings such as "Name estimated total stats 3". A name is
    // now taken from the cleanest source available and must look like a Torn name
    // (letters, digits, _ and -); anything else is stored blank and filled in by the
    // check. Names already stored in the polluted form are shown as "Player" until then.
    const HIRE_NAME_RE = /^[A-Za-z0-9_\-]{1,20}$/;
    function hireCleanName(s) {
        s = String(s || '').replace(/\s+/g, ' ').replace(/\s*\[\d+\]\s*$/, '').trim();
        return HIRE_NAME_RE.test(s) ? s : '';
    }
    function hireLinkName(a) {
        // 1. Torn's own attributes ("Name [123]"), incl. the honor-bar image's alt text.
        const img = a.querySelector('img');
        const attrs = [a.getAttribute('title'), a.getAttribute('aria-label'),
                       img && img.getAttribute('alt'), img && img.getAttribute('title')];
        for (let i = 0; i < attrs.length; i++) { const n = hireCleanName(attrs[i]); if (n) return n; }
        // 2. The honor-bar text Torn draws over the image.
        const h = a.querySelector('.honor-text:not(.honor-text-svg)');
        if (h) { const n = hireCleanName(h.textContent); if (n) return n; }
        // 3. The link's own text, leaving out anything inside child elements (where
        //    other scripts put their overlays).
        let own = '';
        a.childNodes.forEach(n => { if (n.nodeType === 3) own += n.textContent; });
        const n3 = hireCleanName(own);
        if (n3) return n3;
        // 4. The whole text, only if it is a plain name by itself.
        return hireCleanName(a.textContent);
    }
    function hireShowName(r) { return hireCleanName(r && r.name) || 'Player'; }

    // Collect every player linked from the page that is open right now -> { id: name }.
    // Reads the DOM only. Limited to Torn's main content area so the sidebar and chat
    // don't add the director's own contacts; the Console's panel and suite launchers are
    // skipped, and so are the director and current employees.
    // passive = the background collector (v1.86.0): chat windows are left out explicitly
    // as well, the same as the Heart Breakers Suite's collector.
    function hireCollect(passive) {
        const root = document.querySelector('#mainContainer .content-wrapper')
                  || document.querySelector('.content-wrapper') || document.body;
        const skip = new Set(empList().map(e => String(e.id)));
        const dir = state.data && state.data.detailed && state.data.detailed.director;
        if (dir) skip.add(String(dir));
        const me = store.get('syncPlayer', null);
        if (me && me.id) skip.add(String(me.id));

        const found = {};
        root.querySelectorAll('a[href*="profiles.php?XID="]').forEach(a => {
            if (a.closest && a.closest('#tcd-panel, .torn-launcher')) return;
            if (passive && a.closest && a.closest('#chatRoot, [id*="chat" i], [class*="chat" i]')) return;
            const m = /[?&]XID=(\d+)/.exec(a.getAttribute('href') || '');
            if (!m) return;
            const id = m[1];
            if (skip.has(id)) return;
            // A blank name is fine — the check fills it in.
            const name = hireLinkName(a);
            if (!(id in found) || (!found[id] && name)) found[id] = name;
        });
        return found;
    }
    // Add collected players to the pool. Returns the counts for the status line.
    function hirePoolAdd(found) {
        const pool = hirePool();
        let count = Object.keys(pool).length, added = 0, known = 0, full = 0, fixed = 0;
        const nowS = Math.floor(Date.now() / 1000);
        Object.keys(found).forEach(id => {
            if (pool[id]) {
                known++;
                // Fill a blank name, or replace one stored in the polluted v1.85.0 form.
                if (found[id] && !hireCleanName(pool[id].name)) { pool[id].name = found[id]; fixed++; }
                return;
            }
            if (count >= HIRE_POOL_MAX) { full++; return; }
            pool[id] = { name: found[id] || '', added: nowS, checked: 0 };
            count++; added++;
        });
        if (added || fixed) saveHirePool();
        return { found: Object.keys(found).length, added, known, full };
    }
    function hireScanPage() { return hirePoolAdd(hireCollect(false)); }

    // ---------------------------------------------------------------------
    // BACKGROUND COLLECTOR (v1.86.0) — user: "Add the same option as the Suite for
    // scanning pages automatically." Modelled on the Heart Breakers Suite's collector
    // (its rsPass* functions), with the Console's own pool:
    //  - a switch in the Scout pool, OFF by default, stored on this device ('hireAuto');
    //  - reads ONLY the page that is open, and ONLY while the Torn tab is focused and
    //    visible (Torn rule) — no Torn request, nothing clicked, no API calls;
    //  - chat windows, the director and current employees are skipped;
    //  - new players go into the pool at once, unchecked. Checks stay manual.
    // The Suite also skips faction pages and players showing a faction icon; that is a
    // faction-recruiting rule and is deliberately NOT copied — faction membership has
    // no bearing on hiring.
    // Torn redraws parts of its pages constantly and swaps list pages in place without
    // a reload (rows rewritten, address changed by pushState), so, as in the Suite: the
    // observer also watches href / text changes, the address is compared every 2 s and
    // a 5 s backstop re-reads the page. A signature of the ids found skips the work
    // when the page has not changed. It runs with the panel minimised too.
    // ---------------------------------------------------------------------
    let _hireAuto = null, hireAutoT = null, hireAutoN = 0, hireAutoUrl = '', hireAutoSig = '', hireAutoWatching = false;
    function hireAutoOn() { if (_hireAuto === null) _hireAuto = !!store.get('hireAuto', false); return _hireAuto; }
    const hirePageReadAllowed = () => !document.hidden && (typeof document.hasFocus === 'function' ? document.hasFocus() : true);
    function hireAutoRun() {
        hireAutoT = null;
        if (!hireAutoOn() || !hirePageReadAllowed()) return;
        const found = hireCollect(true);
        const sig = Object.keys(found).join(',');
        if (sig === hireAutoSig) return;               // same players as the last read
        hireAutoSig = sig;
        const r = hirePoolAdd(found);
        if (r.added) { hireAutoN += r.added; hirePaintProgress(true); }
    }
    function hireAutoSoon() { if (!hireAutoT) hireAutoT = setTimeout(hireAutoRun, 1500); }
    function hireAutoWatch() {
        if (hireAutoWatching) return; hireAutoWatching = true;
        try {
            new MutationObserver(() => { if (hireAutoOn()) hireAutoSoon(); })
                .observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['href'] });
        } catch (e) { logErr('hire auto observer', e); }
        ['hashchange', 'popstate', 'focus', 'visibilitychange'].forEach(ev => window.addEventListener(ev, () => { if (hireAutoOn()) hireAutoSoon(); }));
        setInterval(() => { if (!hireAutoOn()) return; if (location.href !== hireAutoUrl) { hireAutoUrl = location.href; hireAutoSoon(); } }, 2000);
        setInterval(() => { if (hireAutoOn()) hireAutoSoon(); }, 5000);          // backstop
        hireAutoSoon();
    }
    function hireAutoSet(on) {
        _hireAuto = !!on; store.set('hireAuto', _hireAuto);
        if (_hireAuto) { hireAutoSig = ''; hireAutoWatch(); hireAutoSoon(); }
    }

    // Turn the profile's job block into one of: none / city / employee / director.
    // Anything worded unexpectedly becomes 'other' and is displayed as Torn sent it, so
    // a wrong guess is visible in the table rather than silently filed as "no job".
    function hireParseJob(job) {
        job = job || {};
        const cid = Number(job.company_id) || 0;
        const j = String(job.job || '').trim();
        const pos = String(job.position || '').trim();
        const cname = String(job.company_name || '').trim();
        let type;
        if (cid > 0) type = (/^director$/i.test(j) || /^director$/i.test(pos)) ? 'director' : 'employee';
        else if (HIRE_CITY_JOBS.indexOf(j.toLowerCase()) >= 0) type = 'city';
        else if (!j || /^none$/i.test(j)) type = 'none';
        else type = 'other';
        return { type, cid,
            name: (type === 'employee' || type === 'director') ? cname : (type === 'none' ? '' : j),
            pos: /^none$/i.test(pos) ? '' : pos };
    }

    // One player's public profile (as the Hub returns it) written into their pool row.
    function hireApplyCheck(id, d) {
        const row = hirePool()[id];
        if (!row) return;                              // removed while the read was in flight
        if (d && d.error) {
            if (d.error === 6) row.err = 'not found'; else row.err = 'read failed';
            row.checked = Math.floor(Date.now() / 1000);
            return;
        }
        const job = hireParseJob(d && d.job);
        row.name = (d && d.name) || row.name || '';
        row.level = Number(d && d.level) || 0;
        row.age = Number(d && d.age) || 0;
        row.last = Number(d && d.last_action && d.last_action.timestamp) || 0;
        row.jobType = job.type; row.jobName = job.name; row.jobPos = job.pos; row.compId = job.cid;
        row.state = (d && d.status && d.status.state) || '';
        row.checked = Math.floor(Date.now() / 1000);
        delete row.err;
    }

    // The check queue. One run at a time; it keeps going if the director switches tab
    // (state lives here, not in the DOM) and every finished batch is saved, so a page
    // reload only loses the batch being read at that moment.
    const hireRun = { on: false, stop: false, done: 0, total: 0, msg: '' };
    function hireScoutVisible() { return !!panelEl && ui.tab === 'applications' && ui.hireView === 'scout'; }
    function hirePaintProgress(redraw) {
        if (!hireScoutVisible()) return;
        // Never redraw the table while a stats box has focus — that would throw away
        // what is being typed. The status line alone is updated instead.
        const ae = document.activeElement;
        const typing = ae && panelEl.contains(ae) && ((ae.tagName === 'INPUT' && ae.type !== 'checkbox') || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT');   // v1.87.0: + the message template / filter boxes
        if (redraw && !typing) { render(); return; }
        const st = panelEl.querySelector('#tcd-hire-status');
        if (st) st.textContent = hireRun.on ? `Checking… ${hireRun.done} / ${hireRun.total}` : hireRun.msg;
    }
    async function hireRunChecks(ids) {
        if (hireRun.on || !ids.length) return;
        // 0.8.2 (user, Dec 15 2026: "Allow actions that are restricted to directors to shared members. None of these actions actually change anything related to the business"): on a shared company the Hub reads the checks with the director's stored key (shared cooldown).
        Object.assign(hireRun, { on: true, stop: false, done: 0, total: ids.length, msg: '' });
        hirePaintProgress(true);
        let fails = 0;
        for (let i = 0; i < ids.length; i += HIRE_CHECK_BATCH) {
            if (hireRun.stop) { hireRun.msg = `Stopped at ${hireRun.done} of ${hireRun.total}.`; break; }
            const batch = ids.slice(i, i + HIRE_CHECK_BATCH).filter(id => hirePool()[id]);
            if (batch.length) {
                let r = null;
                try {
                    // [Hub API call - TornCompanyDirector]
                    r = await hubApi('check', { ids: batch });
                    if (r.status === 429 && r.retry_in) {           // another tab checked a moment ago: wait, then once more
                        await hireSleep(r.retry_in + 250);
                        // [Hub API call - TornCompanyDirector]
                        r = await hubApi('check', { ids: batch });
                    }
                } catch (e) {
                    hireRun.msg = e.message === 'NO_SESSION' ? 'Stopped: signed out of the Hub.' : 'Stopped: the Hub couldn\'t be reached (' + e.message + ').';
                    break;
                }
                if (!r.ok) {
                    if (r.signin) { hireRun.msg = 'Stopped: Torn refused the key stored on the Hub. Sign in again.'; break; }
                    if (++fails >= 3) { hireRun.msg = 'Stopped after three failed requests in a row.'; break; }
                    logErr('hire check', new Error(r.error || 'check failed'));
                } else {
                    fails = 0;
                    Object.keys(r.players || {}).forEach(id => hireApplyCheck(id, r.players[id]));
                    if (r.stopped) { hireRun.done += Object.keys(r.players || {}).length; saveHirePool(); hireRun.msg = 'Stopped: Torn reported too many requests. Wait a minute, then check again.'; break; }
                }
            }
            hireRun.done += ids.slice(i, i + HIRE_CHECK_BATCH).length;
            saveHirePool();                                   // v1.90.0: save after every batch, see hirePool()
            hirePaintProgress(true);
            if (hireRun.done < hireRun.total) await hireSleep(HIRE_CHECK_GAP_MS);
        }
        saveHirePool();
        if (!hireRun.msg) hireRun.msg = `Checked ${hireRun.done} player${hireRun.done === 1 ? '' : 's'}.`;
        hireRun.on = false;
        hirePaintProgress(true);
    }

    // Best position for a set of hand-entered working stats — the same scoring the
    // Applicants view uses: Torn's equation (effPerStat) summed over each position's
    // required stats. Returns null until at least one stat is entered.
    function hireBest(ws) {
        if (!ws || !(Number(ws[0]) || Number(ws[1]) || Number(ws[2]))) return null;
        const positions = Object.keys(settings.positions).filter(p => reqStatsFor(p).length);
        if (!positions.length) return null;
        const stats = { man: Number(ws[0]) || 0, int: Number(ws[1]) || 0, end: Number(ws[2]) || 0 };
        return positions.map(pos => {
            const reqs = reqStatsFor(pos);
            return { pos, ws: reqs.reduce((t, r) => t + effPerStat(stats[r.stat], r.req), 0),
                     short: reqs.filter(r => belowReq(stats[r.stat], r.req)) };
        }).sort((x, y) => y.ws - x.ws)[0];
    }
    // v1.86.0: one line for the card ("Best fit <position> <eff> · requirements").
    function hireBestLine(row) {
        const b = hireBest(row.ws);
        if (!b) {
            // Stats entered but nothing to score them against = the company's position
            // requirements are not loaded yet (same condition the Applicants view reports).
            const has = row.ws && (Number(row.ws[0]) || Number(row.ws[1]) || Number(row.ws[2]));
            return `<span class="tcd-hc-dim">${has ? 'Position requirements have not loaded yet' : 'Enter stats to see their best position'}</span>`;
        }
        return `Best fit <b style="color:#f0a020 !important;">${escapeHTML(b.pos)}</b> <b style="color:${effColor(b.ws)} !important;">${fmt(b.ws)}</b> ` +
            (b.short.length
                ? `<span style="color:#f0c060 !important;font-size:10.5px;">· short on ${b.short.map(x => STAT_LABEL[x.stat]).join(', ')}</span>`
                : `<span style="color:#7ee0a0 !important;font-size:10.5px;">· meets all requirements</span>`);
    }
    function hireContactedLabel(ts) {
        if (!ts) return '';
        const d = new Date(ts * 1000);
        return d.getUTCDate() + ' ' + ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getUTCMonth()];
    }
    const HIRE_JOB_ORDER = { none: 0, city: 1, other: 2, employee: 3, director: 4 };
    // Sort value per column. null sorts last in either direction (unchecked players,
    // players with no stats entered).
    const HIRE_SORT = {
        name:  r => hireCleanName(r.name).toLowerCase() || null,
        level: r => r.checked && !r.err ? r.level : null,
        age:   r => r.checked && !r.err ? r.age : null,
        last:  r => r.checked && !r.err ? r.last : null,
        job:   r => r.checked && !r.err ? HIRE_JOB_ORDER[r.jobType] : null,
        // v1.90.0: man / int / end / best removed with the manual working-stat boxes. A
        // saved sort on one of them falls back to "Last action" (renderScout checks).
        contacted: r => r.contacted || null,
    };

    // ---------------------------------------------------------------------
    // FILTERS (v1.87.0) — user picked these from the brainstorm ("A 1-6, None of B. No
    // to C."; failing players are HIDDEN, not dimmed):
    //   1 job status   2 active within X days   3 age min/max   4 level min/max
    //   5 contacted (all / hide / only)          6 hide unchecked, hide failed reads
    // All of it uses what a check already stores — no extra API calls. NOT built, by
    // the user's choice: fit / efficiency filter, employer company type, online state,
    // faction, personal-stats activity, employer star rating, pre-filtering before a
    // check, auto-remove, saved presets. Ask before adding any of them.
    // A player who has not been checked has no job / activity / age / level yet, so
    // filters 1-4 cannot judge them: they stay visible unless "Hide unchecked" is on.
    // A job worded in a way hireParseJob did not recognise ('other') is never hidden by
    // the job filter. 0 / blank in a number box = no limit.
    // Stored on this device ('hireFilters'); not part of the Firebase sync payload.
    // ---------------------------------------------------------------------
    const HIRE_FILT0 = { none: true, city: true, employee: true, director: true, activeDays: 0,
        ageMin: 0, ageMax: 0, lvlMin: 0, lvlMax: 0, contacted: 'all', hideUnchecked: false, hideErr: false };
    let _hireFilt = null;
    function hireFilt() { if (!_hireFilt) _hireFilt = Object.assign({}, HIRE_FILT0, store.get('hireFilters', {}) || {}); return _hireFilt; }
    function hireFiltSave() { store.set('hireFilters', hireFilt()); }
    // How many filters differ from "show everyone" (the job boxes count as one).
    function hireFiltCount() {
        const f = hireFilt();
        return (f.none && f.city && f.employee && f.director ? 0 : 1) + (f.activeDays ? 1 : 0) + (f.ageMin || f.ageMax ? 1 : 0)
            + (f.lvlMin || f.lvlMax ? 1 : 0) + (f.contacted !== 'all' ? 1 : 0) + (f.hideUnchecked ? 1 : 0) + (f.hideErr ? 1 : 0);
    }
    function hirePass(r, f, nowS) {
        if (f.contacted === 'hide' && r.contacted) return false;
        if (f.contacted === 'only' && !r.contacted) return false;
        if (r.err) return !f.hideErr;
        if (!r.checked) return !f.hideUnchecked;
        if (r.jobType in HIRE_FILT0 && !f[r.jobType]) return false;      // none / city / employee / director
        if (f.activeDays && !(r.last && nowS - r.last <= f.activeDays * 86400)) return false;
        if (f.ageMin && r.age < f.ageMin) return false;
        if (f.ageMax && r.age > f.ageMax) return false;
        if (f.lvlMin && r.level < f.lvlMin) return false;
        if (f.lvlMax && r.level > f.lvlMax) return false;
        return true;
    }

    // ---------------------------------------------------------------------
    // CONTACT (v1.87.0) — user: "I also want a Contact option for Mail/Messages, like
    // the Suite" / "A button that opens chat as well as a torn mail option" / "Contact
    // script should work the same as the Suite when pasting Subjects/Content of mail
    // messages." Ported from the Heart Breakers Suite (rsMsg / rsMailFill / ocChatFill):
    //  - ONE template for everyone, editable by the director: a mail subject, a mail
    //    message and a much shorter chat line (user: "Much shorter text" for chat).
    //    Fill-ins {name} {level} {id} {company}. A blank field = the built-in wording.
    //  - Mail: the contacted mark is saved FIRST, the pending fill is stored
    //    ('hireMailFill', used once, 10 min) and Torn's compose page for that player is
    //    opened. When this script loads on that compose page it types the subject and
    //    message into Torn's own fields.
    //  - Chat: same, with 'hireChatFill' (3 min) and the player's profile; when the
    //    director opens the chat there, the new chat box gets the line typed in.
    //  - TORN RULE: nothing is ever sent for the user — no Send click, no Enter. The
    //    text is also copied to the clipboard as the fallback when a field isn't found.
    // The Suite uses its own storage keys, so with both scripts installed each one only
    // fills its own pending message.
    // ---------------------------------------------------------------------
    const HIRE_TPL0 = {
        subject: 'Job offer at {company}',
        mail: "Hi {name},\n\nI'm the director of {company} and we have an open position. If you're looking for a job, or a better one, I'd be glad to talk through the pay and what the role involves.\n\nReply here any time.",
        chat: 'Hi {name}! {company} is hiring. Interested in a job?',
    };
    function hireTpl() { const t = store.get('hireTpl', {}) || {}; return { subject: t.subject || HIRE_TPL0.subject, mail: t.mail || HIRE_TPL0.mail, chat: t.chat || HIRE_TPL0.chat }; }
    function hireTplFill(t, id, r) {
        const co = (state.data && state.data.profile && state.data.profile.name) || 'my company';
        return String(t).replace(/\{name\}/g, hireCleanName(r.name) || 'there').replace(/\{level\}/g, r.checked && !r.err && r.level ? r.level : '')
            .replace(/\{id\}/g, id).replace(/\{company\}/g, co);
    }
    async function hireCopyText(text) {
        try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); return true; } } catch (e) { /* fall through */ }
        try {
            const ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
            document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, text.length); const ok = document.execCommand('copy'); ta.remove(); return ok;
        } catch (e) { return false; }
    }
    // Rich copy (line breaks + clickable links survive a paste into Torn's mail editor).
    async function hireCopyRich(html, text) {
        try {
            if (navigator.clipboard && window.ClipboardItem) {
                await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]);
                return true;
            }
        } catch (e) { /* fall through */ }
        return hireCopyText(text);
    }
    // A short notice on the Torn page itself (the compose / profile tab, where the
    // Console's panel may be minimised). Removes itself.
    function hireToast(msg) {
        try {
            const old = document.getElementById('tcd-hire-toast'); if (old) old.remove();
            const t = document.createElement('div'); t.id = 'tcd-hire-toast'; t.textContent = msg;
            t.style.cssText = 'position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:2147483600;max-width:min(92vw,420px);'
                + 'background:#17171b;color:#e8e8ea;border:1px solid #f0a020;border-radius:9px;padding:9px 12px;font:12px system-ui,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.5);';
            document.body.appendChild(t);
            setTimeout(() => { t.remove(); }, 7000);
        } catch (e) { /* notice only */ }
    }
    function hireContact(id, how) {
        const r = hirePool()[id]; if (!r) return;
        const tpl = hireTpl(), chat = how === 'chat';
        // Marked and written to storage straight away, BEFORE the tab opens, so the
        // Console in the new tab already shows the player as contacted.
        r.contacted = Math.floor(Date.now() / 1000); saveHirePool();
        const who = hireShowName(r);
        let url;
        if (chat) {
            const text = hireTplFill(tpl.chat, id, r).replace(/\s*\n+\s*/g, ' ');
            store.set('hireChatFill', { pid: Number(id), text, at: Date.now() });
            hireCopyText(text);
            hireRun.msg = `On ${who}'s profile, open Chat: the message is typed in for you. Press Enter to send. (Also copied.)`;
            url = `https://www.torn.com/profiles.php?XID=${encodeURIComponent(id)}`;
        } else {
            const text = hireTplFill(tpl.mail, id, r), subject = hireTplFill(tpl.subject, id, r).replace(/\s*\n+\s*/g, ' ');
            const html = text.replace(/\r\n?/g, '\n').split('\n').map(l => escapeHTML(l).replace(/https?:\/\/[^\s<]+/g, u => {
                const tail = (u.match(/[).,!?;:]+$/) || [''])[0], link = tail ? u.slice(0, -tail.length) : u;
                return `<a href="${link}">${link}</a>${tail}`; })).join('<br>');
            store.set('hireMailFill', { pid: Number(id), subject, html, text, at: Date.now() });
            hireCopyRich(html, text);
            hireRun.msg = `Opening the mail to ${who}: subject and message are filled in for you. Check it and press Send. (Also copied.)`;
            url = `https://www.torn.com/messages.php#/p=compose&XID=${encodeURIComponent(id)}`;
        }
        render();
        const w = window.open(url, '_blank'); if (!w) location.href = url;      // PDA / popup blocked: same tab
    }
    function hireSetInput(el, v) {
        try { const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
              Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v); } catch (e) { el.value = v; }
        ['input', 'keyup', 'change'].forEach(t => { try { el.dispatchEvent(new Event(t, { bubbles: true })); } catch (e) { /* */ } });
    }
    // Runs on messages.php#/p=compose&XID=<pid> when a fill for that player is pending.
    // Waits (up to ~20 s, only while the tab is visible) for the compose form. Torn's
    // compose markup isn't documented, so fields are found by meaning:
    //   subject - a visible text input whose name / id / placeholder / label says "subject"
    //   message - an editor iframe body, a contenteditable editor, or a textarea
    function hireMailFill() {
        const P = store.get('hireMailFill', null);
        if (!P || Date.now() - Number(P.at) > 600000) return;
        if (!/messages\.php/.test(location.href) || !/compose/i.test(location.hash) || !new RegExp('XID=' + P.pid + '(\\D|$)').test(location.hash)) return;
        let tries = 0, gotS = false, gotB = false;
        const vis = e => !!(e && e.getClientRects().length);
        const run = () => {
            if (document.hidden) { setTimeout(run, 800); return; }
            const subj = [...document.querySelectorAll('input[type="text"], input:not([type])')].find(i => vis(i) && !i.closest('#tcd-panel')
                && /subject/i.test((i.name || '') + ' ' + (i.id || '') + ' ' + (i.placeholder || '') + ' ' + (i.getAttribute('aria-label') || '')));
            if (subj && !gotS) { hireSetInput(subj, P.subject); gotS = true; }
            if (!gotB) {
                const ifr = [...document.querySelectorAll('iframe')].find(f => { try { return vis(f) && f.contentDocument && f.contentDocument.body && f.contentDocument.body.isContentEditable; } catch (e) { return false; } });
                const ce = [...document.querySelectorAll('[contenteditable="true"]')].find(e => vis(e) && !e.closest('#tcd-panel') && !e.closest('[class*="chat"]'));
                const ta = [...document.querySelectorAll('textarea')].find(t => vis(t) && !t.closest('#tcd-panel') && !t.closest('[class*="chat"]'));
                if (ifr) { const b = ifr.contentDocument.body; b.innerHTML = P.html; b.dispatchEvent(new Event('input', { bubbles: true })); gotB = true; }
                else if (ce) { ce.focus(); ce.innerHTML = P.html; ce.dispatchEvent(new Event('input', { bubbles: true })); gotB = true; }
                else if (ta) { hireSetInput(ta, P.text); gotB = true; }
            }
            if ((gotS && gotB) || ++tries > 25) {
                store.del('hireMailFill');
                hireToast(gotS || gotB ? `${gotS && gotB ? 'Subject and message' : gotS ? 'Subject' : 'Message'} filled in. Check it and press Send.${gotS && gotB ? '' : ' Paste the rest (it was copied).'}`
                    : 'Could not find the mail form. Paste the copied message.');
                return;
            }
            setTimeout(run, 800);
        };
        setTimeout(run, 600);
    }
    // Runs on profiles.php?XID=<pid> when a chat line for that player is pending: the
    // first NEW, empty, visible textarea that appears (the chat box the director opens)
    // gets the line. Watches for 3 minutes.
    function hireChatFill() {
        const P = store.get('hireChatFill', null);
        if (!P || Date.now() - Number(P.at) > 180000) return;
        if (!/profiles\.php/.test(location.href) || !new RegExp('XID=' + P.pid + '(\\D|$)').test(location.href)) return;
        const vis = e => !!(e && e.getClientRects().length);
        const before = new Set([...document.querySelectorAll('textarea')]);
        let n = 0;
        const t = setInterval(() => {
            if (++n > 240) { clearInterval(t); return; }
            if (document.hidden) return;
            const ta = [...document.querySelectorAll('textarea')].find(x => !before.has(x) && vis(x) && !x.closest('#tcd-panel') && !x.value);
            if (!ta) return;
            clearInterval(t); store.del('hireChatFill');
            hireSetInput(ta, P.text); try { ta.focus(); } catch (e) { /* */ }
            hireToast('Message typed in for you. Check it and press Enter to send.');
        }, 750);
    }

    // v1.86.0 layout (user picked "B, Cards" from the Scout Pool Layouts examples after
    // "Formatting is horrible and not PDA friendly"): one card per player instead of the
    // wide table. The grid fills as many ~290px columns as the panel has room for, so
    // it is one column in Torn PDA and two or more on a desktop-width panel — it follows
    // the PANEL's width (the panel is resizable), not the screen's.
    // Everything the table showed is still on the card. A player who has not been
    // checked and has no stats / contacted mark gets a short card with a Check button.
    const HIRE_SORT_LABELS = [['last','Last action'], ['job','Job'], ['level','Level'], ['age','Age'], ['contacted','Contacted'], ['name','Name']];
    const HIRE_IC_RE = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-3-6.7"></path><path d="M21 4v5h-5"></path></svg>';
    const HIRE_IC_RM = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>';
    const HIRE_IC_MAIL = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"></rect><path d="M3 7l9 6 9-6"></path></svg>';
    const HIRE_IC_CHAT = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"></path></svg>';
    function renderScout(body) {
        const pool = hirePool();
        const ids = Object.keys(pool);
        const unchecked = ids.filter(id => !pool[id].checked);
        if (!ui.hireSort) ui.hireSort = store.get('hireSort', { key: 'last', dir: -1 });
        if (!ui.hireShow) ui.hireShow = HIRE_PAGE;

        const sk = HIRE_SORT[ui.hireSort.key] ? ui.hireSort.key : 'last';
        const val = HIRE_SORT[sk], dir = ui.hireSort.dir;
        // v1.87.0: filters. Players who fail are left out of the list (and of "Show
        // more"); "Check unchecked" and the pool count still cover the whole pool.
        const filt = hireFilt(), nFilt = hireFiltCount(), nowS = Math.floor(Date.now() / 1000);
        const passing = nFilt ? ids.filter(id => hirePass(pool[id], filt, nowS)) : ids;
        const nHidden = ids.length - passing.length;
        const sorted = passing.slice().sort((a, b) => {
            const x = val(pool[a]), y = val(pool[b]);
            if (x === null && y === null) return (pool[b].added || 0) - (pool[a].added || 0);
            if (x === null) return 1;
            if (y === null) return -1;
            return x < y ? -dir : x > y ? dir : 0;
        });
        const shown = sorted.slice(0, ui.hireShow);

        // Job as a coloured badge. An employee's / director's badge links to the company.
        const badge = r => {
            if (r.err) return `<span class="tcd-hbadge err">${escapeHTML(r.err)}</span>`;
            if (!r.checked) return '<span class="tcd-hbadge todo">Not checked</span>';
            if (r.jobType === 'none') return '<span class="tcd-hbadge none">No job</span>';
            if (r.jobType === 'city') return `<span class="tcd-hbadge city">City job${r.jobName ? ' · ' + escapeHTML(r.jobName) : ''}${r.jobPos ? ' · ' + escapeHTML(r.jobPos) : ''}</span>`;
            if (r.jobType === 'employee' || r.jobType === 'director') {
                const txt = (r.jobType === 'director' ? 'Director' : 'Employee') + (r.jobName ? ' · ' + escapeHTML(r.jobName) : '');
                return r.compId
                    ? `<a class="tcd-hbadge emp" href="https://www.torn.com/joblist.php#/p=corpinfo&ID=${encodeURIComponent(r.compId)}" target="_blank" rel="noopener" title="Open this company">${txt}</a>`
                    : `<span class="tcd-hbadge emp">${txt}</span>`;
            }
            return `<span class="tcd-hbadge emp">${escapeHTML(r.jobName || 'unknown')}</span>`;
        };
        // v1.90.0 (user: "Remove the manual entries for working stats."): the three stat
        // boxes, the "Best fit" line, their sort options and their change handler are
        // gone from the Scout pool. Stats entered before this version stay in storage
        // (row.ws) but are no longer shown or used; hireBest() / hireBestLine() are kept
        // above, unused, in case the feature is asked for again.
        const cell = (k, v) => `<div class="tcd-hcell"><div class="k">${k}</div><div class="v">${v}</div></div>`;
        const card = id => {
            const r = pool[id], ok = r.checked && !r.err, aid = escapeAttr(id), nm = escapeHTML(hireShowName(r));
            const top = `<div class="tcd-hc-top">
                    <div class="tcd-hc-name"><a href="https://www.torn.com/profiles.php?XID=${encodeURIComponent(id)}" target="_blank" rel="noopener">${nm}</a>
                        <span class="tcd-hc-id">[${escapeHTML(id)}]</span></div>${badge(r)}</div>`;
            const rm = `<button type="button" class="tcd-hic hire-rm" data-id="${aid}" title="Remove from the pool" aria-label="Remove ${nm} from the pool">${HIRE_IC_RM}</button>`;
            if (!ok && !r.contacted) {
                return `<div class="tcd-hcard" data-hrow="${aid}">${top}
                    <div class="tcd-hc-foot plain">
                        <span class="tcd-hc-dim" style="flex:1 1 auto;">${r.err === 'not found' ? 'Torn has no player with this ID.' : r.err ? 'The last read failed.' : 'Level, age, activity and job appear after a check.'}</span>
                        <button type="button" class="tcd-btn ghost hire-re" data-id="${aid}" title="1 Torn read">${r.err ? 'Retry' : 'Check'}</button>${rm}
                    </div></div>`;
            }
            return `<div class="tcd-hcard" data-hrow="${aid}">${top}
                <div class="tcd-hc3">${cell('Level', ok ? fmt(r.level) : '—')}${cell('Age', ok ? fmt(r.age) + 'd' : '—')}${cell('Last action', ok && r.last ? ago(r.last) + ' ago' : '—')}</div>
                <div class="tcd-hc-foot">
                    <label><input type="checkbox" class="hire-ct" data-id="${aid}" ${r.contacted ? 'checked' : ''}>Contacted
                        <span class="tcd-hc-dim" data-hct="${aid}">${hireContactedLabel(r.contacted)}</span></label>
                    <span style="margin-left:auto;display:flex;gap:5px;">
                        <button type="button" class="tcd-hic hire-mail" data-id="${aid}" title="Mail: opens Torn's compose page with your subject and message filled in. You press Send." aria-label="Mail ${nm}">${HIRE_IC_MAIL}</button>
                        <button type="button" class="tcd-hic hire-chat" data-id="${aid}" title="Chat: opens the profile; your chat line is typed in when you open Chat. You press Enter." aria-label="Chat with ${nm}">${HIRE_IC_CHAT}</button>
                        <button type="button" class="tcd-hic hire-re" data-id="${aid}" title="Check this player again (1 Torn read)" aria-label="Check ${nm} again">${HIRE_IC_RE}</button>${rm}</span>
                </div></div>`;
        };

        const autoOn = hireAutoOn();
        body.innerHTML = `
            <div class="tcd-hbar">
                <button class="tcd-btn" id="tcd-hire-scan">Scan this page</button>
                ${hireRun.on
                    ? `<button class="tcd-btn danger" id="tcd-hire-stop">Stop</button>`
                    : `<button class="tcd-btn ghost" id="tcd-hire-check" ${unchecked.length ? '' : 'disabled'}>Check unchecked (${fmt(unchecked.length)})</button>`}
            </div>
            <label class="tcd-hauto"><input type="checkbox" id="tcd-hire-auto" ${autoOn ? 'checked' : ''}>Collect players from pages I visit${
                autoOn ? ` <span class="tcd-hc-dim">· ${fmt(hireAutoN)} this session</span>` : ''}</label>
            ${ids.length ? `<label class="tcd-hauto"><input type="checkbox" id="tcd-hire-hidect" ${filt.contacted === 'hide' ? 'checked' : ''}>Hide contacted players${
                (() => { const n = ids.filter(id => pool[id].contacted).length; return n ? ` <span class="tcd-hc-dim">· ${fmt(n)} contacted</span>` : ''; })()}</label>` : ''}
            ${ids.length ? `<div class="tcd-hbar tools">
                <label class="tcd-hsort">Sort by
                    <select class="tcd-select" id="tcd-hire-sort">${HIRE_SORT_LABELS.map(([k, l]) => `<option value="${k}" ${k === sk ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
                <button type="button" class="tcd-hic" id="tcd-hire-dir" title="Reverse the order" aria-label="Reverse the order">${dir === 1 ? '▲' : '▼'}</button>
                <button class="tcd-btn ${ui.hireFold === 'filters' || nFilt ? '' : 'ghost'}" id="tcd-hire-filt" aria-expanded="${ui.hireFold === 'filters'}">Filters${nFilt ? ' (' + nFilt + ')' : ''}</button>
                <button class="tcd-btn ${ui.hireFold === 'tpl' ? '' : 'ghost'}" id="tcd-hire-tpl" aria-expanded="${ui.hireFold === 'tpl'}">Message</button>
                <span class="tcd-hc-dim" style="margin-left:auto;">${fmt(ids.length)} of ${fmt(HIRE_POOL_MAX)}${nHidden ? ' · ' + fmt(nHidden) + ' hidden' : ''}</span>
                <button class="tcd-btn danger" id="tcd-hire-clear">Clear pool</button>
            </div>` : ''}
            ${ids.length && ui.hireFold === 'filters' ? `<div class="tcd-hfold">
                <div class="tcd-hf-row"><span class="tcd-hf-k">Job</span>
                    <span class="tcd-hf-wrap">${[['none','No job'], ['city','City job'], ['employee','Employee'], ['director','Director']].map(([k, l]) =>
                        `<label class="tcd-hchip"><input type="checkbox" id="tcd-hf-${k}" data-hfb="${k}" ${filt[k] ? 'checked' : ''}>${l}</label>`).join('')}</span></div>
                <div class="tcd-hf-row"><span class="tcd-hf-k">Active</span>
                    <label class="tcd-hf-n">within <input class="tcd-input" id="tcd-hf-active" data-hfn="activeDays" type="text" inputmode="numeric" autocomplete="off" value="${filt.activeDays || ''}"> days</label></div>
                <div class="tcd-hf-row"><span class="tcd-hf-k">Age</span>
                    <label class="tcd-hf-n">min <input class="tcd-input" id="tcd-hf-agemin" data-hfn="ageMin" type="text" inputmode="numeric" autocomplete="off" value="${filt.ageMin || ''}"></label>
                    <label class="tcd-hf-n">max <input class="tcd-input" id="tcd-hf-agemax" data-hfn="ageMax" type="text" inputmode="numeric" autocomplete="off" value="${filt.ageMax || ''}"> days</label></div>
                <div class="tcd-hf-row"><span class="tcd-hf-k">Level</span>
                    <label class="tcd-hf-n">min <input class="tcd-input" id="tcd-hf-lvlmin" data-hfn="lvlMin" type="text" inputmode="numeric" autocomplete="off" value="${filt.lvlMin || ''}"></label>
                    <label class="tcd-hf-n">max <input class="tcd-input" id="tcd-hf-lvlmax" data-hfn="lvlMax" type="text" inputmode="numeric" autocomplete="off" value="${filt.lvlMax || ''}"></label></div>
                <div class="tcd-hf-row"><span class="tcd-hf-k">Contacted</span>
                    <select class="tcd-select" id="tcd-hf-ct" style="width:auto;">${[['all','Show all'], ['hide','Hide contacted'], ['only','Only contacted']].map(([k, l]) =>
                        `<option value="${k}" ${filt.contacted === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
                <div class="tcd-hf-row"><span class="tcd-hf-k">Checks</span>
                    <label class="tcd-hchip"><input type="checkbox" id="tcd-hf-unc" data-hfb="hideUnchecked" ${filt.hideUnchecked ? 'checked' : ''}>Hide unchecked</label>
                    <label class="tcd-hchip"><input type="checkbox" id="tcd-hf-err" data-hfb="hideErr" ${filt.hideErr ? 'checked' : ''}>Hide failed reads</label></div>
                <div class="tcd-hf-row"><span class="tcd-hc-dim" style="flex:1 1 160px;">Blank = no limit. Unchecked players have no job, activity, age or level yet, so only the last two rows can hide them.</span>
                    <button class="tcd-btn ghost" id="tcd-hf-clear" ${nFilt ? '' : 'disabled'}>Clear filters</button></div>
            </div>` : ''}
            ${ids.length && ui.hireFold === 'tpl' ? (() => { const t = store.get('hireTpl', {}) || {}; return `<div class="tcd-hfold">
                <label class="tcd-hf-fld">Mail subject<input class="tcd-input" id="tcd-ht-subject" data-ht="subject" type="text" maxlength="80" autocomplete="off" value="${escapeAttr(t.subject || HIRE_TPL0.subject)}"></label>
                <label class="tcd-hf-fld">Mail message<textarea class="tcd-input" id="tcd-ht-mail" data-ht="mail" rows="6">${escapeHTML(t.mail || HIRE_TPL0.mail)}</textarea></label>
                <label class="tcd-hf-fld">Chat line<input class="tcd-input" id="tcd-ht-chat" data-ht="chat" type="text" maxlength="250" autocomplete="off" value="${escapeAttr(t.chat || HIRE_TPL0.chat)}"></label>
                <div class="tcd-hc-dim">One message for everyone. Fill-ins: {name} {level} {id} {company}. Clear a box to get the built-in wording back.
                    Mail and Chat on a card fill the text in for you and mark the player contacted; you always send it yourself.</div>
            </div>`; })() : ''}
            <div class="tcd-note" id="tcd-hire-status" style="min-height:16px;margin-bottom:6px;">${hireRun.on ? `Checking… ${hireRun.done} / ${hireRun.total}` : escapeHTML(hireRun.msg || '')}</div>
            ${!ids.length
                ? `<div class="tcd-empty">The scout pool is empty.<br><br>
                    <div class="tcd-note" style="max-width:420px;margin:0 auto;">Open a Torn page that lists players, such as Advanced Search results, then press <b>Scan this page</b> — or switch on <b>Collect players from pages I visit</b>.
                    Both read only the page you have open and use no API calls.</div></div>`
                : `${!sorted.length ? `<div class="tcd-empty">No players match the filters. ${fmt(nHidden)} hidden.</div>` : ''}<div class="tcd-hgrid">${shown.map(card).join('')}</div>
                   ${sorted.length > shown.length ? `<div class="tcd-row" style="margin-top:8px;"><button class="tcd-btn ghost" id="tcd-hire-more">Show ${Math.min(HIRE_PAGE, sorted.length - shown.length)} more</button>
                        <span class="tcd-note">${fmt(shown.length)} of ${fmt(sorted.length)} shown</span></div>` : ''}
                   <div class="tcd-note" style="margin-top:8px;">A check is one Torn read per player.
                        Collecting reads only the page you have open, while Torn is the focused tab, and uses no API calls.</div>`}`;

        const say = msg => { hireRun.msg = msg; const st = body.querySelector('#tcd-hire-status'); if (st) st.textContent = msg; };
        const scan = body.querySelector('#tcd-hire-scan');
        if (scan) scan.addEventListener('click', () => {
            const r = hireScanPage();
            hireRun.msg = !r.found ? 'No players found on this page.'
                : `${r.added} added` + (r.known ? `, ${r.known} already in the pool` : '') + (r.full ? `, ${r.full} skipped (pool full)` : '') + '.';
            render();
        });
        const chk = body.querySelector('#tcd-hire-check');
        if (chk) chk.addEventListener('click', () => { hireRunChecks(Object.keys(hirePool()).filter(id => !hirePool()[id].checked)); });
        const stop = body.querySelector('#tcd-hire-stop');
        if (stop) stop.addEventListener('click', () => { hireRun.stop = true; say('Stopping…'); });
        const auto = body.querySelector('#tcd-hire-auto');
        if (auto) auto.addEventListener('change', () => {
            hireAutoSet(auto.checked);
            hireRun.msg = auto.checked ? 'Collecting players from the pages you visit.' : 'Collecting switched off.';
            render();
        });
        // v1.90.0 (user: "There should also be a filter to remove contacted people."):
        // the filter existed only as a menu inside the Filters fold, so it now also has
        // its own always-visible switch. Both drive the same setting (filters.contacted).
        const hideCt = body.querySelector('#tcd-hire-hidect');
        if (hideCt) hideCt.addEventListener('change', () => {
            hireFilt().contacted = hideCt.checked ? 'hide' : 'all';
            hireFiltSave(); ui.hireShow = HIRE_PAGE; render();
        });
        const clr = body.querySelector('#tcd-hire-clear');
        if (clr) clr.addEventListener('click', () => {
            if (hireRun.on) { say('Stop the check before clearing the pool.'); return; }
            if (!confirm('Remove every player from the scout pool, including the working stats and contacted marks you entered?')) return;
            // The collector's page signature is cleared too, so the page that is open
            // can be collected again after a clear.
            _hirePool = {}; saveHirePool(); ui.hireShow = HIRE_PAGE; hireAutoSig = ''; hireRun.msg = 'Pool cleared.'; render();
        });
        const more = body.querySelector('#tcd-hire-more');
        if (more) more.addEventListener('click', () => { ui.hireShow += HIRE_PAGE; render(); });

        // v1.87.0: the Filters / Message folds (one open at a time, not remembered).
        const fold = (sel, name) => { const b = body.querySelector(sel); if (b) b.addEventListener('click', () => { ui.hireFold = ui.hireFold === name ? '' : name; render(); }); };
        fold('#tcd-hire-filt', 'filters'); fold('#tcd-hire-tpl', 'tpl');
        // A filter change redraws the list. The redraw is deferred one tick and focus is
        // put back on whichever filter box the director moved to, so tabbing from "min"
        // to "max" is not interrupted.
        const filtChanged = () => {
            hireFiltSave(); ui.hireShow = HIRE_PAGE;
            setTimeout(() => {
                const ae = document.activeElement, fid = ae && ae.id && /^tcd-hf-/.test(ae.id) ? ae.id : '';
                render();
                if (fid && panelEl) { const el = panelEl.querySelector('#' + fid); if (el) { try { el.focus(); } catch (e) { /* */ } } }
            }, 0);
        };
        body.querySelectorAll('[data-hfb]').forEach(cb => cb.addEventListener('change', () => { hireFilt()[cb.dataset.hfb] = cb.checked; filtChanged(); }));
        body.querySelectorAll('[data-hfn]').forEach(inp => inp.addEventListener('change', () => {
            hireFilt()[inp.dataset.hfn] = Math.max(0, Math.floor(Number(String(inp.value).replace(/[^\d]/g, '')) || 0)); filtChanged(); }));
        const fct = body.querySelector('#tcd-hf-ct');
        if (fct) fct.addEventListener('change', () => { hireFilt().contacted = fct.value; filtChanged(); });
        const fclr = body.querySelector('#tcd-hf-clear');
        if (fclr) fclr.addEventListener('click', () => { _hireFilt = Object.assign({}, HIRE_FILT0); filtChanged(); });
        // Message template: saved when a box is left; nothing needs redrawing. A box
        // left blank, or left at the built-in wording, is stored as '' (= built-in).
        body.querySelectorAll('[data-ht]').forEach(el => el.addEventListener('change', () => {
            const t = store.get('hireTpl', {}) || {}, k = el.dataset.ht, v = String(el.value).trim();
            t[k] = v === HIRE_TPL0[k] ? '' : v;
            store.set('hireTpl', t);
            if (!v) el.value = HIRE_TPL0[k];
            say('Message saved.');
        }));
        body.querySelectorAll('.hire-mail').forEach(el => el.addEventListener('click', () => hireContact(el.dataset.id, 'mail')));
        body.querySelectorAll('.hire-chat').forEach(el => el.addEventListener('click', () => hireContact(el.dataset.id, 'chat')));

        // Sorting: the select picks the column (name and job start A–Z / best first,
        // everything else highest first); the arrow button reverses it.
        const sortSel = body.querySelector('#tcd-hire-sort');
        if (sortSel) sortSel.addEventListener('change', () => {
            const k = sortSel.value;
            ui.hireSort = { key: k, dir: k === 'name' || k === 'job' ? 1 : -1 };
            store.set('hireSort', ui.hireSort); render();
        });
        const dirBtn = body.querySelector('#tcd-hire-dir');
        if (dirBtn) dirBtn.addEventListener('click', () => {
            ui.hireSort = { key: sk, dir: -dir };
            store.set('hireSort', ui.hireSort); render();
        });
        body.querySelectorAll('.hire-ct').forEach(cb => cb.addEventListener('change', () => {
            const row = hirePool()[cb.dataset.id]; if (!row) return;
            if (cb.checked) row.contacted = Math.floor(Date.now() / 1000); else delete row.contacted;
            if (!saveHirePool()) say(hireRun.msg);            // v1.90.0: say so when the save failed
            const l = body.querySelector(`[data-hct="${cb.dataset.id}"]`);
            if (l) l.textContent = hireContactedLabel(row.contacted);
            // v1.90.0: when a contacted filter is on, the list has to change straight away.
            if (hireFilt().contacted !== 'all') render();
        }));
        body.querySelectorAll('.hire-re').forEach(el => el.addEventListener('click', () => {
            if (hireRun.on) { say('A check is already running.'); return; }
            hireRunChecks([el.dataset.id]);
        }));
        body.querySelectorAll('.hire-rm').forEach(el => el.addEventListener('click', () => {
            delete hirePool()[el.dataset.id]; saveHirePool(); render();
        }));
    }

    // The Hiring tab shell: two views behind the same buttons-as-tabs pattern the
    // Roster tab uses. The tab's storage key stays 'applications' so saved tab order
    // and collapsed-section state from earlier versions keep working.
    function renderHiring(body) {
        if (!ui.hireView) ui.hireView = store.get('hireView', 'applicants');
        const nApps = ((state.data && state.data.applications) || []).length;
        const nPool = Object.keys(hirePool()).length;
        body.innerHTML = `<div class="tcd-seg">
                <button class="tcd-btn ${ui.hireView === 'applicants' ? '' : 'ghost'}" id="tcd-hv-app">Applicants (${fmt(nApps)})</button>
                <button class="tcd-btn ${ui.hireView === 'scout' ? '' : 'ghost'}" id="tcd-hv-scout">Scout pool (${fmt(nPool)})</button>
            </div>
            <div id="tcd-hire-body"></div>`;
        const inner = body.querySelector('#tcd-hire-body');
        if (ui.hireView === 'scout') renderScout(inner); else renderApplications(inner);
        body.querySelector('#tcd-hv-app').addEventListener('click', () => { ui.hireView = 'applicants'; store.set('hireView', 'applicants'); render(); });
        body.querySelector('#tcd-hv-scout').addEventListener('click', () => { ui.hireView = 'scout'; store.set('hireView', 'scout'); render(); });
    }

    function renderApplications(body) {
        const apps = (state.data && state.data.applications) || [];
        const positions = Object.keys(settings.positions).filter(p => reqStatsFor(p).length);
        if (!positions.length) {
            body.innerHTML = `<div class="tcd-note">Stat requirements haven't loaded yet. <button class="tcd-btn ghost" id="tcd-req-retry">Load requirements</button></div>`;
            return;
        }
        const pf = (state.data && state.data.profile) || {};
        const hired = pf.employees_hired, cap = pf.employees_capacity;
        const allowed = pf.applications_allowed;
        // TCD: the Console's hire simulator is CUT from this script (user decision for the rebuild: "hire simulator and
        // salary optimiser are cut from the new script"). Its helpers (simCfg / simulateHire) are left in place, unused.
        const simHTML = '';

        const staffCards = `
            <div class="tcd-cards" style="grid-template-columns:repeat(2,1fr);margin-bottom:10px;">
                <div class="tcd-card"><div class="k">Employees hired</div>
                    <div class="v ${(hired!==undefined&&cap!==undefined&&hired>=cap)?'amber':'good'}">${hired!==undefined?fmt(hired):'—'}${cap!==undefined?` / ${fmt(cap)}`:''}</div>
                    <div class="k" style="margin-top:2px;">${(hired!==undefined&&cap!==undefined)?(hired>=cap?'at capacity — free a slot before hiring':`${cap-hired} slot${cap-hired===1?'':'s'} open`):''}</div></div>
                <!-- TCD 0.4.0: "Applications" open/closed tile removed (user, Dec 7 2026: "3. Remove." - the Hub's read
                     doesn't carry that setting, so it always showed "—"). -->
                <div class="tcd-card"><div class="k">Pending</div><div class="v amber">${apps.length}</div></div>
            </div>`;
        if (!apps.length) {
            body.innerHTML = staffCards + simHTML + `<div class="tcd-empty">No pending applications.<br><br>
                <div class="tcd-note" style="max-width:360px;margin:0 auto;">Applicants appear here with their best-fit position, scored against your company's stat requirements.</div>
                <div style="margin-top:14px;"><button class="tcd-btn ghost" id="tcd-refresh">Refresh</button></div></div>`;
            return;
        }
        const now = Math.floor(Date.now() / 1000);
        const rows = apps.map(a => {
            const pl = a.player || a;
            const st = pl.stats || { manual_labor: pl.manual_labor, intelligence: pl.intelligence, endurance: pl.endurance };
            const stats = { man: Number(st.manual_labor) || 0, int: Number(st.intelligence) || 0, end: Number(st.endurance) || 0 };
            // Working-stats effectiveness for each position this applicant could fill.
            const scored = positions.map(pos => {
                const reqs = reqStatsFor(pos);
                const ws = reqs.reduce((t, r) => t + effPerStat(stats[r.stat], r.req), 0);
                const short = reqs.filter(r => belowReq(stats[r.stat], r.req));
                return { pos, ws, short, reqs };
            }).sort((x, y) => y.ws - x.ws);
            const best = scored[0];
            const runnerUp = scored[1] || null;
            const expires = Number(a.expires_at) || 0;
            const hrsLeft = expires ? Math.max(0, Math.round((expires - now) / 3600)) : null;
            return { name: pl.name || ('ID ' + (pl.id || '?')), id: pl.id, level: pl.level,
                stats, best, runnerUp, scored, message: a.message || '', status: a.status || '',
                hrsLeft, expires };
        }).sort((x, y) => y.best.ws - x.best.ws);

        const shortNum = n => {
            n = Number(n) || 0;
            if (n >= 1e6) return (n/1e6).toFixed(2).replace(/\.?0+$/,'') + 'm';
            if (n >= 1e3) return (n/1e3).toFixed(1).replace(/\.?0+$/,'') + 'k';
            return String(n);
        };
        const STAT_ABBR = { man: 'M', int: 'I', end: 'E' };
        // 0.15.0 MANAGEMENT (user: "Hiring" counted): day-one estimate = working stats in the best position + the
        // director's education (the same for every employee) + the estimated management bonus under today's manager
        // (base = working stats + education; settled in and merits start at 0). Placed in the manager role = no bonus.
        const mR = mgRole(), mN = mR ? mgNow() : { M: 0 };
        const dEdu = (() => { const e = empList().find(x => (x.effectiveness || {}).director_education !== undefined); return e ? Number(e.effectiveness.director_education) || 0 : 0; })();
        rows.forEach(r => { const base = r.best.ws + dEdu; r.mg = (mR && r.best.pos !== mR) ? mgBonus(base, mN.M) : 0; r.est = base + r.mg; });
        const openSlots = {};
        positions.forEach(p => { openSlots[p] = 0; });
        empList().forEach(e => { if (openSlots[e.position] !== undefined) openSlots[e.position]++; });

        const trHTML = rows.map(r => `<tr>
            <td>${escapeHTML(r.name)}${r.level?`<div style="color:#8a8a94;font-size:10px;">level ${fmt(r.level)}</div>`:''}</td>
            <td class="num">${shortNum(r.stats.man)}</td>
            <td class="num">${shortNum(r.stats.int)}</td>
            <td class="num">${shortNum(r.stats.end)}</td>
            <td><b style="color:#f0a020;">${escapeHTML(r.best.pos)}</b>
                <div style="color:#8a8a94;font-size:10px;">${r.best.short.length
                    ? `short: ${r.best.short.map(x=>`${STAT_ABBR[x.stat]} ${shortNum(stats0(r,x.stat))}/${shortNum(x.req)}`).join(' · ')}`
                    : '<span style="color:#4ade80;">meets all requirements</span>'}</div></td>
            <td class="num" style="color:${effColor(r.best.ws)} !important;font-weight:700;">${fmt(r.best.ws)}</td>
            <td class="num">${fmt(r.est)}${r.mg ? `<div style="color:#8a8a94;font-size:10px;">incl. +${r.mg} mgmt</div>` : ''}</td>
            <td>${r.runnerUp ? `${escapeHTML(r.runnerUp.pos)}<div style="color:#8a8a94;font-size:10px;">${fmt(r.runnerUp.ws)} eff</div>` : '—'}</td>
            <td class="num">${r.hrsLeft === null ? '—' : (r.hrsLeft > 24 ? Math.round(r.hrsLeft/24)+'d' : r.hrsLeft+'h')}
                ${r.status?`<div style="color:#8a8a94;font-size:10px;">${escapeHTML(r.status)}</div>`:''}</td>
        </tr>`).join('');

        const msgs = rows.filter(r => r.message).map(r => `
            <div class="tcd-card" style="margin-bottom:6px;">
                <div class="k">${escapeHTML(r.name)}</div>
                <div style="font-size:12px;margin-top:4px;line-height:1.5;">${escapeHTML(r.message)}</div>
            </div>`).join('');

        body.innerHTML = staffCards + simHTML + `
            <div class="tcd-cards" style="grid-template-columns:repeat(2,1fr);margin-bottom:10px;">
                <div class="tcd-card"><div class="k">Meet all requirements</div><div class="v ${rows.filter(r=>!r.best.short.length).length?'good':'bad'}">${rows.filter(r=>!r.best.short.length).length}</div></div>
                <div class="tcd-card"><div class="k">Best applicant</div><div class="v">${rows.length?escapeHTML(rows[0].name):'—'}<div class="k" style="margin-top:2px;">${rows.length?fmt(rows[0].best.ws)+' ws eff as '+escapeHTML(rows[0].best.pos):''}</div></div></div>
            </div>
            <table class="tcd-tbl"><thead><tr>
                <th>Applicant</th><th class="num">Manual</th><th class="num">Int</th><th class="num">End</th>
                <th>Best position</th><th class="num">WS eff</th><th class="num">Day one</th><th>Next best</th><th class="num">Expires</th>
            </tr></thead><tbody>${trHTML}</tbody></table>
            <div class="tcd-note" style="margin-top:6px;">Best position is scored on working-stats effectiveness against your company's stat requirements. Day one = that plus your education bonus${mR && mN.M ? ' and the estimated management bonus from today\'s ' + escapeHTML(mR) : ''}; settle-in and merits start at 0. Accepting or rejecting is done on Torn.</div>
            ${msgs ? `<div class="tcd-h">Messages</div>${msgs}` : ''}`;   // v1.89.0: Refresh moved to the panel header
    }
    // helper: applicant's raw value for a stat key
    function stats0(row, statKey) { return row.stats[statKey]; }

    // ---------------------------------------------------------------------
    // Salary optimiser — suggests base pay from a total budget.
    //
    // Score = working-stats effectiveness + merits (the parts an employee's own
    // stats and achievements drive; settle-in, director education and the management
    // top-up are excluded because they aren't earned by the individual).
    //
    // Shares use score^k, so k is a compression dial: k=1 is pure proportional and
    // higher values widen the gap between best and worst paid. Effectiveness is
    // logarithmic above a role's requirement, so k=1 is flatter than most expect.
    //
    // Floor/cap are hard clamps applied after the split. By design the excess from a
    // clamp is NOT redistributed, so the payroll total can land under or over budget;
    // the UI reports the actual total against the budget.
    // ---------------------------------------------------------------------
    const SALARY_DEFAULTS = { budget: 25000000, floor: 500000, cap: 5000000, k: 1 };
    const SALARY_ROUND = 50000;
    function salaryCfg() { return Object.assign({}, SALARY_DEFAULTS, store.get('salaryPlan', {}) || {}); }
    function saveSalaryCfg(c) { store.set('salaryPlan', c); }

    function salaryPlan() {
        const cfg = salaryCfg();
        const emps = empList();
        if (!emps.length) return null;
        const k = Math.max(1, Math.min(3, Number(cfg.k) || 1));
        const budget = Math.max(0, Number(cfg.budget) || 0);
        const floor = Math.max(0, Number(cfg.floor) || 0);
        const cap = Math.max(0, Number(cfg.cap) || 0);

        const rows = emps.map(e => {
            const ef = e.effectiveness || {};
            const ws = Number(ef.working_stats) || 0;
            const merits = Number(ef.merits) || 0;
            const score = ws + merits;
            return { name: e.name || e.id, pos: e.position || '—', ws, merits, score,
                     current: Number(e.wage) || 0 };
        });
        const weights = rows.map(r => Math.pow(Math.max(0, r.score), k));
        const totalW = weights.reduce((a, b) => a + b, 0);
        rows.forEach((r, i) => {
            const raw = totalW > 0 ? budget * (weights[i] / totalW) : 0;
            let pay = raw;
            r.clamped = null;
            if (floor > 0 && pay < floor) { pay = floor; r.clamped = 'floor'; }
            if (cap > 0 && pay > cap) { pay = cap; r.clamped = 'cap'; }
            r.raw = raw;
            r.pay = Math.round(pay / SALARY_ROUND) * SALARY_ROUND;
            r.change = r.pay - r.current;
            r.share = totalW > 0 ? weights[i] / totalW : 0;
        });
        rows.sort((a, b) => b.pay - a.pay || b.score - a.score);
        const total = rows.reduce((t, r) => t + r.pay, 0);
        const minPayroll = floor * rows.length;        // everyone on the floor
        const maxPayroll = cap > 0 ? cap * rows.length : Infinity;
        return { rows, cfg: { budget, floor, cap, k }, total, diff: total - budget,
                 currentTotal: rows.reduce((t, r) => t + r.current, 0),
                 minPayroll, maxPayroll,
                 floorBinds: budget < minPayroll,     // budget can't even cover the floors
                 capBinds: cap > 0 && budget > maxPayroll,
                 allFloored: rows.length > 0 && rows.every(r => r.clamped === 'floor') };
    }

    // ---------- Finance ----------
    function renderFinance(body) {
        // No company data yet (first load, failed fetch, cleared cache) — show the
        // shared loading/empty state rather than rendering against nulls.
        if (!state.data) { body.innerHTML = emptyOrLoad(); return; }
        const p = (state.data && state.data.profile) || {};
        const d = (state.data && state.data.detailed) || {};
        const emps = empList();
        const wages = emps.reduce((t,e)=>t+(Number(e.wage)||0),0);
        const funds = d.company_funds, bank = d.company_bank;
        const daily = p.daily_income, weekly = p.weekly_income;
        const adBudget = d.advertising_budget ?? d.advertising ?? (d.upgrades && d.upgrades.advertising_budget);
        const netDaily = (daily !== undefined) ? daily - wages - (Number(adBudget)||0) : undefined;
        // Wage efficiency: employees are typically paid a rate per their highest
        // working stat, so $/stat exposes who is over- or under-paid for what they bring.
        // $/efficiency basis: work-stats only, or total effectiveness (which folds in
        // merits, education, settle-in and the management top-up).
        const effBasis = store.get('wageEffBasis', 'ws');   // 'ws' | 'total'
        const wageData = emps.map(e => {
            const stats = { man: Number(e.manual_labor)||0, int: Number(e.intelligence)||0, end: Number(e.endurance)||0 };
            let topKey = 'man';
            ['int','end'].forEach(k => { if (stats[k] > stats[topKey]) topKey = k; });
            const top = stats[topKey];
            const wage = Number(e.wage)||0;
            const ef = e.effectiveness || {};
            const effVal = effBasis === 'total' ? (Number(ef.total) || 0)
                                                : (Number(ef.working_stats) || 0);
            return { name: e.name||e.id, pos: e.position||'—', wage, top, topKey, effVal,
                rate: top > 0 ? wage / top : null,
                effRate: effVal > 0 ? wage / effVal : null };
        });
        const rated = wageData.filter(w => w.rate !== null);
        const totalWage = rated.reduce((t,w)=>t+w.wage,0);
        const totalStat = rated.reduce((t,w)=>t+w.top,0);
        const avgRate = totalStat > 0 ? totalWage/totalStat : null;   // company blended rate
        const ratedEff = wageData.filter(w => w.effRate !== null);
        const totalEffPts = ratedEff.reduce((t,w)=>t+w.effVal,0);
        const totalEffWage = ratedEff.reduce((t,w)=>t+w.wage,0);
        const avgEffRate = totalEffPts > 0 ? totalEffWage/totalEffPts : null;
        const meanRate = rated.length ? rated.reduce((t,w)=>t+w.rate,0)/rated.length : null;
        const rateStr = v => v===null||!isFinite(v) ? '—' : '$' + v.toFixed(2);
        // Sortable wage table. Defaults to $/efficiency descending (worst value first).
        if (!ui.wageSort) ui.wageSort = { key: 'effRate', dir: -1 };
        const WAGE_ACC = {
            name:    w => w.name.toLowerCase(),
            pos:     w => w.pos.toLowerCase(),
            wage:    w => w.wage,
            top:     w => w.top,
            rate:    w => (w.rate === null ? -1 : w.rate),
            effRate: w => (w.effRate === null ? -1 : w.effRate),
        };
        const wacc = WAGE_ACC[ui.wageSort.key] || WAGE_ACC.effRate;
        const wageRows = wageData.slice().sort((a, b) => {
            const av = wacc(a), bv = wacc(b);
            if (av < bv) return -ui.wageSort.dir;
            if (av > bv) return ui.wageSort.dir;
            return 0;
        }).map(w => {
            const vs = (avgRate && w.rate!==null) ? (w.rate/avgRate - 1) : null;   // vs company blended
            const col = vs===null ? '#e8e8ea' : vs > 0.15 ? '#f87171' : vs < -0.15 ? '#4ade80' : '#e8e8ea';
            const evs = (avgEffRate && w.effRate!==null) ? (w.effRate/avgEffRate - 1) : null;
            const ecol = evs===null ? '#e8e8ea' : evs > 0.15 ? '#f87171' : evs < -0.15 ? '#4ade80' : '#e8e8ea';
            return `<tr>
                <td>${escapeHTML(w.name)}</td>
                <td>${escapeHTML(w.pos)}</td>
                <td class="num">${money(w.wage)}</td>
                <td class="num">${fmt(w.top)}<div style="color:#8a8a94;font-size:10px;">${STAT_LABEL[w.topKey]}</div></td>
                <td class="num" style="color:${col} !important;font-weight:700;">${rateStr(w.rate)}
                    <div style="color:#8a8a94;font-size:10px;">${vs===null?'':(vs>0?'+':'')+(vs*100).toFixed(0)+'% vs avg'}</div></td>
                <td class="num" style="color:${ecol} !important;font-weight:700;">${w.effRate===null?'—':money(Math.round(w.effRate))}
                    <div style="color:#8a8a94;font-size:10px;">${w.effVal||0} eff${evs===null?'':' · '+(evs>0?'+':'')+(evs*100).toFixed(0)+'%'}</div></td>
            </tr>`;
        }).join('');
        body.innerHTML = `
            <div class="tcd-cards">
                <div class="tcd-card"><div class="k">Company funds</div><div class="v amber">${money(funds)}</div></div>
                <div class="tcd-card"><div class="k">Company bank</div><div class="v">${money(bank)}</div></div>
                <div class="tcd-card"><div class="k">Daily income</div><div class="v good">${money(daily)}</div></div>
                <div class="tcd-card"><div class="k">Weekly income</div><div class="v">${money(weekly)}</div></div>
                <div class="tcd-card"><div class="k">Daily wages</div><div class="v bad">${money(wages)}</div></div>
                <div class="tcd-card"><div class="k">Advertising budget / day</div><div class="v bad">${money(adBudget)}</div></div>
                <div class="tcd-card" style="grid-column:1 / -1;"><div class="k">Net daily (income − wages − advertising)</div>
                    <div class="v ${netDaily>=0?'good':'bad'}">${money(netDaily)}</div></div>
            </div>
            <!-- TCD: Salary optimiser cut (user decision for the rebuild); salaryPlan() is left in place, unused. -->

            <div class="tcd-h">Wage breakdown <span class="tcd-note">— cost per stat point and per efficiency point</span></div>
            <div class="tcd-cards" style="grid-template-columns:repeat(3,1fr);margin-bottom:8px;">
                <div class="tcd-card"><div class="k">Blended rate (total wages ÷ total stats)</div><div class="v amber">${rateStr(avgRate)}<span style="font-size:11px;color:#a6a6b0;"> / stat</span></div></div>
                <div class="tcd-card"><div class="k">Average employee rate</div><div class="v">${rateStr(meanRate)}<span style="font-size:11px;color:#a6a6b0;"> / stat</span></div></div>
                <div class="tcd-card"><div class="k">Blended $ / efficiency</div><div class="v amber">${avgEffRate===null?'—':money(Math.round(avgEffRate))}<span style="font-size:11px;color:#a6a6b0;"> / eff pt</span></div>
                    <div class="k" style="margin-top:2px;">basis: ${effBasis==='total'?'total effectiveness':'work stats only'}</div></div>
                <div class="tcd-card"><div class="k">Highest / lowest rate</div>
                    <div class="v" style="font-size:14px;">${rated.length?`${rateStr(Math.max(...rated.map(w=>w.rate)))} / ${rateStr(Math.min(...rated.map(w=>w.rate)))}`:'—'}</div></div>
            </div>
            <table class="tcd-tbl"><thead><tr>${[
                ['name','Employee',''], ['pos','Position',''], ['wage','Wage/day','num'],
                ['top','Top stat','num'], ['rate','$ / stat','num'], ['effRate','$ / efficiency','num'],
            ].map(([k,lbl,cls]) => {
                const arrow = ui.wageSort.key === k ? (ui.wageSort.dir === 1 ? ' ▲' : ' ▼') : '';
                return `<th class="${cls}" data-wage="${k}">${lbl}${arrow}</th>`;
            }).join('')}</tr></thead>
            <tbody>${wageRows}</tbody></table>
            <div class="tcd-row" style="margin-top:8px;gap:8px;align-items:center;flex-wrap:wrap;">
                <label class="tcd-note" style="color:#e8e8ea;">$ / efficiency basis</label>
                <button class="tcd-btn ${effBasis==='ws'?'':'ghost'}" id="wg-basis-ws">Work stats only</button>
                <button class="tcd-btn ${effBasis==='total'?'':'ghost'}" id="wg-basis-total">Include bonuses</button>
            </div>
            <div class="tcd-note" style="margin-top:6px;">Sorted by <b>$ / efficiency</b> — the better value measure, since efficiency rises only logarithmically above a role's requirement while pay tends to track raw stats. Rate = daily wage ÷ their highest working stat. Sorted most expensive first; <span style="color:#f87171;">red</span> is more than 15% above the company blended rate, <span style="color:#4ade80;">green</span> more than 15% below.</div>
            <div class="tcd-note" style="margin-top:8px;">Advertising is Torn's configured daily ad spend from the company API; it's subtracted from net alongside wages.</div>
            <!-- TCD 0.11.0 (Dec 19 2026): the company ranking moved to its own Rankings tab, fed by the Hub (user: "Rebuild the Rankings on its own tab. instead of within Finance.") -->
            `;



        (function renderSalary(){
            const box = body.querySelector('#tcd-salary-out'); if (!box) return;
            const plan = salaryPlan();
            if (!plan) { box.innerHTML = '<div class="tcd-note">No employees loaded.</div>'; return; }
            const c = plan.cfg;
            const num = (id, val, step) => `<input class="tcd-input sal-cfg" id="${id}" type="number" min="0" step="${step}" value="${val}" style="width:120px;">`;
            const clamped = plan.rows.filter(r => r.clamped);
            // Explain the common dead end: a budget too small to cover the floors, which
            // clamps everyone to the same number and looks like the optimiser is broken.
            let warn = '';
            if (plan.floorBinds) {
                warn = `<div class="tcd-card" style="margin-bottom:8px;border-color:#6b3a20;background:#241410 !important;">
                    <div class="k" style="color:#f0a020;">⚠ Budget is below the minimum the floor allows</div>
                    <div style="font-size:12px;margin-top:4px;line-height:1.7;">
                        ${plan.rows.length} employees x ${money(c.floor)} floor = <b>${money(plan.minPayroll)}</b> minimum payroll,
                        but the budget is <b>${money(c.budget)}</b>.
                        Every share works out to about ${money(Math.round(c.budget / plan.rows.length))}, which is under the floor,
                        so everyone is lifted to ${money(c.floor)} and the ranking has no effect.
                        <div style="margin-top:4px;color:#9a9aa4;">Raise the budget above ${money(plan.minPayroll)}, or lower the floor.</div>
                    </div>
                    <div class="tcd-row" style="margin-top:6px;gap:8px;flex-wrap:wrap;">
                        <button class="tcd-btn ghost" id="sal-fix-budget">Set budget to ${money(plan.minPayroll)}</button>
                        <button class="tcd-btn ghost" id="sal-fix-current">Match current payroll (${money(plan.currentTotal)})</button>
                    </div></div>`;
            } else if (plan.capBinds) {
                warn = `<div class="tcd-card" style="margin-bottom:8px;border-color:#6b5320;background:#231d10 !important;">
                    <div class="k" style="color:#f0c060;">⚠ Budget exceeds what the cap allows</div>
                    <div style="font-size:12px;margin-top:4px;">${plan.rows.length} employees x ${money(c.cap)} cap = ${money(plan.maxPayroll)} maximum payroll.
                        The surplus is not redistributed, so the payroll will fall short of the budget.</div></div>`;
            }
            box.innerHTML = warn + `
                <div class="tcd-row" style="gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:8px;">
                    <label class="tcd-note" style="color:#e8e8ea;">Total budget / day</label>${num('sal-budget', c.budget, 100000)}
                    <label class="tcd-note" style="color:#e8e8ea;">Floor</label>${num('sal-floor', c.floor, 50000)}
                    <label class="tcd-note" style="color:#e8e8ea;">Cap</label>${num('sal-cap', c.cap, 50000)}
                </div>
                <div class="tcd-row" style="gap:10px;align-items:center;margin-bottom:8px;">
                    <label class="tcd-note" style="color:#e8e8ea;white-space:nowrap;">Compression k = <b style="color:#f0a020;">${c.k}</b></label>
                    <input type="range" id="sal-k" min="1" max="3" step="0.1" value="${c.k}" style="flex:1;max-width:260px;accent-color:#f0a020;">
                    <span class="tcd-note">1 = proportional · 3 = steep</span>
                </div>
                <div class="tcd-cards" style="grid-template-columns:repeat(3,1fr);margin-bottom:8px;">
                    <div class="tcd-card"><div class="k">Suggested payroll</div>
                        <div class="v ${Math.abs(plan.diff) < SALARY_ROUND ? 'good' : 'amber'}">${money(plan.total)}</div>
                        <div class="k" style="margin-top:2px;">${plan.diff === 0 ? 'exactly on budget' : (plan.diff > 0 ? '+' : '') + money(plan.diff) + ' vs budget'}</div></div>
                    <div class="tcd-card"><div class="k">Current payroll</div><div class="v">${money(plan.currentTotal)}</div>
                        <div class="k" style="margin-top:2px;">${plan.total - plan.currentTotal >= 0 ? '+' : ''}${money(plan.total - plan.currentTotal)} change</div></div>
                    <div class="tcd-card"><div class="k">Clamped by floor/cap</div>
                        <div class="v ${plan.allFloored ? 'bad' : clamped.length ? 'amber' : 'good'}">${clamped.length || 'none'}</div>
                        <div class="k" style="margin-top:2px;">${plan.allFloored
                            ? 'everyone on the floor — budget too low to differentiate'
                            : clamped.length ? 'excess is not redistributed' : 'all within floor and cap'}</div></div>
                </div>
                <table class="tcd-tbl"><thead><tr>
                    <th>Employee</th><th>Position</th><th class="num">WS</th><th class="num">Merits</th>
                    <th class="num">Score</th><th class="num">Share</th><th class="num">Suggested</th><th class="num">Change</th>
                </tr></thead><tbody>${plan.rows.map(r => `<tr>
                    <td>${escapeHTML(r.name)}${r.clamped ? `<span class="tcd-flag warn">${r.clamped}</span>` : ''}</td>
                    <td>${escapeHTML(r.pos)}</td>
                    <td class="num">${r.ws}</td>
                    <td class="num">${r.merits}</td>
                    <td class="num" style="font-weight:700;">${r.score}</td>
                    <td class="num" style="color:#8a8a94;">${(r.share * 100).toFixed(1)}%</td>
                    <td class="num" style="color:#4ade80 !important;font-weight:700;">${money(r.pay)}</td>
                    <td class="num" style="color:${r.change > 0 ? '#f0c060' : r.change < 0 ? '#8ab4f8' : '#8a8a94'} !important;">${r.change === 0 ? '—' : (r.change > 0 ? '+' : '') + money(r.change)}</td>
                </tr>`).join('')}</tbody></table>
                <div class="tcd-note" style="margin-top:6px;">Score = working-stats effectiveness + merits. Shares use score<sup>k</sup>, rounded to ${money(SALARY_ROUND)}.
                    Floor and cap are hard limits — any excess from clamping is <b>not</b> redistributed, so the payroll total can differ from the budget.</div>`;
        })();
        const fixB = body.querySelector('#sal-fix-budget');
        if (fixB) fixB.addEventListener('click', () => {
            const cc = salaryCfg(); const pl = salaryPlan();
            cc.budget = pl ? pl.minPayroll : cc.budget; saveSalaryCfg(cc); render();
        });
        const fixC = body.querySelector('#sal-fix-current');
        if (fixC) fixC.addEventListener('click', () => {
            const cc = salaryCfg(); const pl = salaryPlan();
            cc.budget = pl ? Math.round(pl.currentTotal / SALARY_ROUND) * SALARY_ROUND : cc.budget;
            saveSalaryCfg(cc); render();
        });
        body.querySelectorAll('.sal-cfg').forEach(i => i.addEventListener('change', () => {
            const c = salaryCfg();
            c.budget = Math.max(0, Number(body.querySelector('#sal-budget').value) || 0);
            c.floor = Math.max(0, Number(body.querySelector('#sal-floor').value) || 0);
            c.cap = Math.max(0, Number(body.querySelector('#sal-cap').value) || 0);
            saveSalaryCfg(c); render();
        }));
        const kSlider = body.querySelector('#sal-k');
        if (kSlider) kSlider.addEventListener('change', () => {
            const c = salaryCfg();
            c.k = Math.max(1, Math.min(3, Number(kSlider.value) || 1));
            saveSalaryCfg(c); render();
        });

        body.querySelectorAll('th[data-wage]').forEach(th => th.addEventListener('click', () => {
            const k = th.dataset.wage;
            if (ui.wageSort.key === k) ui.wageSort.dir *= -1;
            else ui.wageSort = { key: k, dir: (k === 'name' || k === 'pos') ? 1 : -1 };
            render();
        }));
        const bws = body.querySelector('#wg-basis-ws');
        if (bws) bws.addEventListener('click', () => { store.set('wageEffBasis', 'ws'); render(); });
        const btot = body.querySelector('#wg-basis-total');
        if (btot) btot.addEventListener('click', () => { store.set('wageEffBasis', 'total'); render(); });
    }

    // ---------- Stock (TCD 0.9.0) ----------
    // User, Dec 15 2026 (moved from a Private Security Firm to a Mining Corporation, which makes and sells salt):
    // "A. Stock tab, build it into the HUB and Script. B. Yes. C. Yes. D. Yes."
    //   A  Stock tab: stock and storage now, made vs sold per day, when storage fills / stock runs out
    //   B  Stock trends in History (the selected week's days, with the week against the one before)
    //   C  Price testing: days grouped by price - amount sold and money from sales per day at each price
    //   D  Alerts: storage over a chosen level, and a product selling out (a bar on every tab, from the latest record)
    //   + customers (user, Dec 15 2026: "Add customers into the tracking."): per day, per week, per price and the
    //     7-day average, next to the stock figures
    // All of it comes from the daily record the Hub already reads (no extra Torn calls). The Hub does the arithmetic
    // (op stock) so the Hub page and the script always agree; "made" = stock now - stock at the previous day's read +
    // sold today (Torn doesn't report production), so it needs the day before on record.
    // The alert settings are this device's own ('stockAlert'); they are sent with the request.
    function stockAlertCfg() {
        const c = store.get('stockAlert', null) || {};
        const lv = Number(c.level);
        return { level: lv >= 1 && lv <= 100 ? lv : 90, storage: c.storage !== false, soldOut: c.soldOut !== false };
    }
    function hasStock() { const st = state.data && state.data.stock; return !!(st && typeof st === 'object' && Object.keys(st).length); }
    // =================================================================================================
    // RANKINGS TAB (0.11.0, Dec 19 2026). The user: "Rebuild the Rankings on its own tab. instead of within Finance." and
    // "Yes" to: the script's Rankings tab shows the Hub's rankings READ-ONLY. Everything comes from the Hub (op rankings +
    // op stars + op rerank): the midnight company snapshot for every company of your type, and the Hub's own 18:00
    // band reads, which only the Hub can switch on ("This should require a HUB API key, not available solely through
    // the script, to ensure data is pulled every day and on time"). Only the same report day is ever compared; today's
    // band read is shown on its own. No Torn calls from the device.
    // =================================================================================================
    let _rkMem = null, _rkBusy = null, _rkErr = '';
    function rkKey() { return HUB_VIEW + '|' + (state.day || ''); }
    function rkData() { return _rkMem && _rkMem.key === rkKey() && (Date.now() - _rkMem.at) < 10 * 60 * 1000 ? _rkMem : null; }
    function loadRankings() {
        if (_rkBusy) return _rkBusy;
        const gen = _viewGen, key = rkKey();
        _rkBusy = (async () => {
            // [Hub API call - TornCompanyDirector] the Hub's rankings (snapshot + 18:00 band read)
            const r = await hubApi('rankings', {});
            // [Hub API call - TornCompanyDirector] star thresholds per Sunday report
            const st = r && r.ok ? await hubApi('stars', { weeks: 2 }) : null;   // 0.13.0: always (rankings have no on/off any more)
            if (gen !== _viewGen) return null;
            if (!r || !r.ok) throw new Error((r && r.error) || 'The Hub refused the request.');
            _rkMem = { key, at: Date.now(), r, st: st && st.ok ? st : null }; _rkErr = '';
            return _rkMem;
        })().catch(e => { _rkErr = e.message || String(e); return null; }).finally(() => { _rkBusy = null; });
        return _rkBusy;
    }
    function rkArrow(now, was) {
        if (now == null || was == null) return '';
        if (now === was) return ' <span style="color:#a6a6b0;">–</span>';
        const up = now < was;
        return ` <span style="color:${up ? '#4ade80' : '#f87171'};">${up ? '▲' : '▼'}${Math.abs(now - was)}</span>`;
    }
    // 0.13.0 (Dec 25 2026) RANKINGS REWORK - the same simplified layout as the Hub's Rankings tab (user: "2. Yes" to the
    // script getting it). User: "I want the rankings tab to be easier to read. Some data is repeating its self in charts
    // and not necessary, some data is confusing to read." / "Standings filters should be removed. Simply show all
    // standings." / "Rankings should sort by the rank #, basically resetting it to normal with the option of
    // ascending/descending." / "Your Company should always remain centered." Refresh: "Require a manual refresh to
    // update the rankings information" - 2-minute cooldown, directors only (op rank_refresh on the Hub, with the stored
    // key). The star estimate sits under the Sunday re-rank (op rerank: estimate). Role composition: Roster › Suggested
    // roster (unchanged in the script) - on the Hub it moved to Employees. Removed: Today so far, the 18:00 settings
    // line, rival history, the Last Sunday tile, the week-before column, the re-rank's company table.
    let _rkRefMsg = '';
    async function rkRefresh(btn) {
        if (btn) { btn.disabled = true; btn.textContent = 'Refreshing…'; }
        try {
            // [Hub API call - TornCompanyDirector] Refresh rankings: the Hub reads your type from Torn with the stored key
            const r = await hubApi('rank_refresh', {});
            _rkRefMsg = r.ok ? 'Rankings refreshed: ' + fmt(r.result && r.result.updated) + ' of ' + fmt(r.result && r.result.total) + ' companies have today\'s report.'
                : r.retry_in ? 'Rankings can be refreshed again in ' + Math.ceil(r.retry_in / 1000) + ' s.' : (r.error || 'Couldn\'t refresh the rankings.');
        } catch (e) { _rkRefMsg = 'The Hub couldn\'t be reached (' + e.message + ').'; }
        _rkMem = null; _rrMem = null; render();
    }
    function rkSundayHTML() {
        const R = rerankData();
        if (!R) {
            if (!_rrBusy && !_rrErr) loadRerank().then(() => { if (ui.tab === 'advisor' || ui.tab === 'rankings') render(); });
            return `<div class="tcd-note">${_rrErr ? escapeHTML(_rrErr) : '<span class="tcd-spin"></span>Loading…'}</div>`;
        }
        if (!R.ready || !R.me) return `<div class="tcd-note">${escapeHTML(R.note || 'Your company isn\'t in the Hub\'s company list yet.')}</div>`;
        const M = R.me, B = R.band, E = R.estimate;
        let est = '';
        if (E && E.ready) {
            const col = E.call === 'up' ? '#4ade80' : E.call === 'down' ? '#f87171' : '#f0a020';
            const ln = [];
            if (E.aboveDrop != null) ln.push(moneyShort(E.aboveDrop) + ' above the drop line (the bottom ' + E.dropShare + '% of ' + E.rating + '★ usually drops)');
            if (E.belowHold != null) ln.push(moneyShort(E.belowHold) + ' short of the lowest ' + E.rating + '★ company that keeps its star');
            if (E.toUp != null && E.toUp > 0) ln.push(moneyShort(E.toUp) + ' more to reach the up line' + (E.perDay != null ? ', about ' + moneyShort(E.perDay) + ' a day' : ''));
            else if (E.call === 'up') ln.push('Above the up line: top ' + E.upShare + '% of ' + E.rating + '★ and above the lowest ' + (E.rating + 1) + '★ that holds');
            const rec = E.record || [];
            est = `<div style="border-top:1px solid #2a2a31;margin-top:8px;padding-top:8px;">
                <div style="display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;"><span class="tcd-note">Estimated stars</span><b style="font-size:20px;color:${col} !important;">${E.est}★</b><span style="color:${col} !important;font-size:12px;">${E.call === 'up' ? 'likely up one' : E.call === 'down' ? 'likely down one' : 'likely stays'}</span></div>
                ${ln.map(x => `<div style="font-size:12.5px;margin-top:3px;">${escapeHTML(x)}</div>`).join('')}
                <div class="tcd-note" style="margin-top:4px;">Based on how stars moved on ${E.sundays} Sunday${E.sundays === 1 ? '' : 's'} across every company type. Stars move at most one a week; going up is the less certain call.${rec.length ? ' This estimate: right ' + rec.filter(x => x.right).length + ' of the last ' + rec.length + ' Sunday' + (rec.length === 1 ? '' : 's') + '.' : ''}</div></div>`;
        }
        return `<div class="tcd-cards" style="grid-template-columns:repeat(2,1fr);">
                <div class="tcd-card"><div class="k">Projected weekly</div><div class="v">${moneyShort(M.projected)}</div></div>
                <div class="tcd-card"><div class="k">Projected place</div><div class="v amber">${M.place} of ${fmt(R.total)}</div><div class="k" style="margin-top:2px;">${B ? B.place + ' of ' + B.size + ' at ' + B.rating + '★' : ''}</div></div>
            </div>${est}
            ${R.gap ? `<div style="font-size:12.5px;margin-top:6px;">To pass ${escapeHTML(R.gap.name || 'the next company')} (${M.place - 1}): ${moneyShort(R.gap.amount)} more by Sunday${R.gap.perDay != null ? ', about ' + moneyShort(R.gap.perDay) + ' a day' : ''}.</div>` : ''}
            <div class="tcd-note" style="margin-top:4px;">${R.knownDays} of 7 days reported; the other ${R.leftDays} at each company's own pace.</div>`;
    }
    function renderRankings(body) {
        const D = rkData();
        if (!D) {
            if (_rkErr && !_rkBusy) {
                body.innerHTML = `<div class="tcd-empty">⚠ ${escapeHTML(_rkErr)}<br><br><button class="tcd-btn ghost" id="rk-retry">Try again</button></div>`;
                body.querySelector('#rk-retry').addEventListener('click', () => { _rkErr = ''; render(); }); return;
            }
            body.innerHTML = '<div class="tcd-empty"><span class="tcd-spin"></span>Loading rankings…</div>';
            loadRankings().then(() => { if (ui.tab === 'rankings') render(); });
            return;
        }
        const R = D.r, C = R.cost;
        // a refresh's read is used when it is for a newer report day than the snapshot (only the same day is compared)
        const Bd = R.band && R.band.rows && R.band.rows.length && R.band.me && R.band.day > (R.day || '') ? R.band : null;
        const lv = C && C.levels && C.levels.length ? C.levels[0] + '–' + C.levels[C.levels.length - 1] + '★' : '';
        const top = `<div class="tcd-note" style="margin-bottom:6px;"><span class="tcd-flag warn" style="margin-left:0;">${Bd ? histDM(Bd.day) : R.day ? histDM(R.day) : 'No'} report</span> `
            + (Bd ? 'Refreshed ' + TCT(Bd.last) + ' · ' + fmt(Bd.updated) + ' of ' + fmt(Bd.total) + ' companies have it' : 'Midnight snapshot · next one ~00:00 TCT') + '</div>'
            + (R.canRefresh && C && C.stars != null ? `<div class="tcd-row" style="gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:4px;">
                <div class="tcd-seg" style="margin-bottom:0;"><button class="tcd-btn ${R.mode === 'all' ? '' : 'ghost'}" id="rk-m-all">All · ${fmt(C.all.companies)}</button><button class="tcd-btn ${R.mode === 'range' ? '' : 'ghost'}" id="rk-m-range">Within your range · ${lv}</button></div>
                <button class="tcd-btn" id="rk-refresh">Refresh rankings</button></div>
                <div class="tcd-note" style="margin-bottom:6px;">${escapeHTML(_rkRefMsg || ('Refresh reads today\'s figures from Torn: about ' + C.all.calls + ' calls (All) or ' + C.range.calls + ' (your range) · once every 2 minutes · directors only.'))}</div>` : '');
        if (!R.day || !R.me) { body.innerHTML = top + `<div class="tcd-empty">${R.day ? 'This company isn\'t in the ' + histDM(R.day) + ' report yet - it appears after the next midnight snapshot.' : 'The Hub has no company list for your type yet.'}</div>`; wireRk(body); return; }
        const M = R.me, BM = Bd ? Bd.me : null;
        const tiles = `<div class="tcd-cards tcd-cards3">
            <div class="tcd-card"><div class="k">Your place</div><div class="v amber">${Bd ? Bd.mePlace + ' of ' + fmt(Bd.size) : M.place + ' of ' + fmt(R.total)}</div><div class="k" style="margin-top:2px;">${Bd ? 'among those with today\'s report' : M.prevPlace != null ? rkArrow(M.place, M.prevPlace) + ' since ' + histDM(M.prevDay) : ''}</div></div>
            <div class="tcd-card"><div class="k">Among ${BM ? BM.rating : M.rating}★ companies</div><div class="v">${BM ? BM.starPlace + ' of ' + BM.starSize : M.starPlace + ' of ' + M.starSize}</div><div class="k" style="margin-top:2px;">${!Bd && M.sunStarPlace != null ? rkArrow(M.starPlace, M.sunStarPlace) + ' since Sun ' + histDM(M.sunDay) : ''}</div></div>
            <div class="tcd-card"><div class="k">Weekly income</div><div class="v">${moneyShort(BM ? BM.weekly : M.weekly)}</div><div class="k" style="margin-top:2px;">daily ${moneyShort(BM ? BM.daily : M.daily)}</div></div>
        </div>`;
        const me = ' style="background:#1c1a12;color:#f0a020 !important;"';
        // everyone, by rank #, your company in the middle; ascending or descending
        const all = Bd ? Bd.rows : (R.near || []);
        let rows = all.slice(); const mi = rows.findIndex(r => r.mine);
        if (mi >= 0) { const k = Math.min(mi, rows.length - 1 - mi); rows = rows.slice(mi - k, mi + k + 1); }
        const desc = store.get('rkDesc', false) === true; if (desc) rows.reverse();
        const ab = all[mi - 1], be = all[mi + 1], mw = all[mi] ? all[mi].weekly : null;
        const standing = `<div class="tcd-h">Standing <span class="tcd-note">companies around you</span></div>
            <div class="tcd-seg"><button class="tcd-btn ${desc ? 'ghost' : ''}" id="rk-asc"># ascending</button><button class="tcd-btn ${desc ? '' : 'ghost'}" id="rk-desc"># descending</button></div>
            <table class="tcd-tbl"><thead><tr><th class="num">#</th><th>Company</th><th class="num">★</th><th class="num">Weekly</th><th class="num">Daily</th><th class="num">Staff</th></tr></thead><tbody>
            ${rows.map(r => `<tr${r.mine ? me : ''}><td class="num">${r.place}</td><td>${escapeHTML(r.name)}${r.mine ? ' (you)' : ''}</td><td class="num">${r.rating}</td><td class="num">${moneyShort(r.weekly)}</td><td class="num">${moneyShort(r.daily)}</td><td class="num">${r.hired == null ? '—' : r.hired + '/' + r.capacity}</td></tr>`).join('')}
            </tbody></table>
            <div class="tcd-note" style="margin-top:4px;">${ab ? moneyShort(ab.weekly - mw) + ' behind the company above' : 'Top of the list'}${be ? ' · ' + moneyShort(mw - be.weekly) + ' ahead of the one below' : ''}.</div>`;
        const MV = R.movement || [];
        const move = `<div class="tcd-h">${ui.rkAll ? 'The last month' : 'Last 7 report days'}</div>
            <table class="tcd-tbl"><thead><tr><th>Day</th><th class="num">Place</th><th class="num">Weekly</th><th class="num">To the one above</th></tr></thead><tbody>
            ${MV.slice(0, ui.rkAll ? MV.length : 7).map((m, i) => `<tr><td>${weekdayOf(m.day)} ${histDM(m.day)}</td><td class="num">${m.place}${MV[i + 1] ? rkArrow(m.place, MV[i + 1].place) : ''}</td><td class="num">${moneyShort(m.weekly)}</td><td class="num">${m.above == null ? '—' : moneyShort(m.above)}</td></tr>`).join('')}
            </tbody></table>${MV.length > 7 ? `<button class="tcd-btn ghost" id="rk-all" style="margin-top:6px;">${ui.rkAll ? 'Show the last 7 days' : 'Show the month'}</button>` : ''}`;
        const RR = rerankData();
        const sunday = `<div class="tcd-h">Sunday re-rank${RR && RR.week ? ' <span class="tcd-note">' + histDM(RR.week) + '</span>' : ''}</div>` + rkSundayHTML();
        // last Sunday's stars: your level and the two above it (all on request)
        const W = D.st && D.st.weeks ? D.st.weeks.filter(Boolean) : [], w0 = W[0], mine = w0 && w0.mine ? w0.mine.rating : null;
        const rs = w0 ? (ui.rkStarsAll || mine == null ? w0.ratings : w0.ratings.filter(r => r.rating >= mine && r.rating <= mine + 2)) : [];
        const S0 = (R.sundays || [])[0], ord = n => n + (n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th');
        const stars = `<div class="tcd-h">Last Sunday's stars${w0 ? ' <span class="tcd-note">Sun ' + histDM(w0.day) + ' report</span>' : ''}</div>`
            + (w0 ? `<table class="tcd-tbl"><thead><tr><th>Stars</th><th class="num">Lowest weekly</th><th class="num">Highest weekly</th></tr></thead><tbody>
            ${rs.map(r => `<tr${r.rating === mine ? me : ''}><td>${r.rating}★${r.rating === mine ? ' (you)' : ''}</td><td class="num">${moneyShort(r.low)}</td><td class="num">${moneyShort(r.high)}</td></tr>`).join('')}
            </tbody></table>
            ${S0 && S0.day === w0.day && S0.place != null ? `<div class="tcd-note" style="margin-top:4px;">You finished ${ord(S0.place)} at ${S0.rating}★ · ${fmt(S0.up)} companies went up a star, ${fmt(S0.down)} went down. Ranges overlap, so a weekly figure alone doesn't decide a star.</div>` : ''}
            ${mine != null && (w0.ratings.length > rs.length || ui.rkStarsAll) ? `<button class="tcd-btn ghost" id="rk-stars" style="margin-top:6px;">${ui.rkStarsAll ? 'Show fewer' : 'Show all star levels'}</button>` : ''}` : '<div class="tcd-note">No Sunday report stored yet.</div>');
        body.innerHTML = top + tiles + standing + move + sunday + stars;
        wireRk(body);
    }
    function wireRk(body) {
        const on = (id, f) => { const b = body.querySelector('#' + id); if (b) b.addEventListener('click', f); };
        on('rk-all', () => { ui.rkAll = !ui.rkAll; render(); });
        on('rk-stars', () => { ui.rkStarsAll = !ui.rkStarsAll; render(); });
        on('rk-asc', () => { store.set('rkDesc', false); render(); });
        on('rk-desc', () => { store.set('rkDesc', true); render(); });
        const rb = body.querySelector('#rk-refresh'); if (rb) rb.addEventListener('click', () => rkRefresh(rb));
        const setMode = async (mode, b) => {
            b.disabled = true;
            // [Hub API call - TornCompanyDirector] "All" / "Within your range" for the refresh (the director's own setting)
            try { const r = await hubApi('rank_set', { mode }); if (!r.ok) _rkRefMsg = r.error || 'Couldn\'t change it.'; } catch (e) { _rkRefMsg = 'The Hub couldn\'t be reached (' + e.message + ').'; }
            _rkMem = null; render();
        };
        const ma = body.querySelector('#rk-m-all'), mr = body.querySelector('#rk-m-range');
        if (ma) ma.addEventListener('click', () => setMode('all', ma));
        if (mr) mr.addEventListener('click', () => setMode('range', mr));
    }

    let _stockMem = null, _stockBusy = null, _stockErr = '';   // { key, at, d } - one answer per company, record day and alert settings
    function stockKey() { const c = stockAlertCfg(); return HUB_VIEW + '|' + (state.day || '') + '|' + c.level + c.storage + c.soldOut; }
    function stockData() { return _stockMem && _stockMem.key === stockKey() ? _stockMem.d : null; }
    async function loadStock() {
        if (stockData()) return stockData();
        if (_stockBusy) return _stockBusy;
        const gen = _viewGen, key = stockKey(), c = stockAlertCfg();
        _stockBusy = (async () => {
            let d = null, n = 0;
            // the first time, the Hub adds stock to older days' summaries a few at a time (`more` = still to do)
            do {
                // [Hub API call - TornCompanyDirector]
                d = await hubApi('stock', { days: 120, level: c.level, storageAlert: c.storage, soldOutAlert: c.soldOut });
                n++;
            } while (d && d.ok && d.more > 0 && n < 30);
            if (gen !== _viewGen) return null;   // switched company meanwhile
            if (!d || !d.ok) throw new Error((d && d.error) || 'The Hub refused the request.');
            _stockMem = { key, at: Date.now(), d }; _stockErr = '';
            return d;
        })().catch(e => { _stockErr = e.message || String(e); return null; }).finally(() => { _stockBusy = null; });
        return _stockBusy;
    }
    // D: alerts from the latest record alone (no request needed), worded like the Hub's
    function stockAlertsLocal() {
        if (!hasStock()) return [];
        const c = stockAlertCfg(), st = state.data.stock, up = ((state.data.detailed || {}).upgrades) || {};
        const items = Object.keys(st).map(k => Object.assign({ name: (st[k] || {}).name || k }, st[k]));
        const used = items.reduce((t, i) => t + (Number(i.in_stock) || 0) + (Number(i.on_order) || 0), 0);
        const space = Number(up.storage_space) || 0, fill = space > 0 ? Math.round(used / space * 1000) / 10 : null;
        const out = [], S = stockData();
        if (c.storage && fill !== null && fill >= c.level) {
            const dtf = S && S.now && S.now.daysToFull;
            out.push({ kind: 'storage', text: 'Storage is ' + fill + '% full' + (fill >= 99 ? (items.every(i => !(Number(i.cost) > 0)) ? ' - anything made past the cap is held back until sales free up space.' : ' - new stock won\'t fit until sales free up space.')
                : dtf != null ? ' - full in about ' + dtf + ' day' + (dtf === 1 ? '' : 's') + ' at this week\'s pace.' : '.') });
        }
        const so = items.filter(i => Number(i.in_stock) === 0 && Number(i.sold_amount) > 0).map(i => i.name);
        if (c.soldOut && so.length) out.push({ kind: 'soldout', text: so.join(', ') + ' sold out at the ' + (state.day ? histDM(state.day) : 'latest') + ' read - more could have sold at this price.' });
        return out;
    }
    // 0.9.2 (user, Dec 15 2026: "Entries need to be made dynamic for all company types."): amounts carry the unit the
    // Hub takes from the product's name ("Salt (ton)" -> t; none -> plain numbers; products that differ -> plain), and
    // stock coming in is "Made" (no buy cost), "Received" (bought stock) or "Made / received" (both), from the Hub.
    const qty = (v, u) => { if (v === null || v === undefined) return '—'; const S = stockData(), un = u === undefined ? ((S && S.unit) || '') : u; return fmt(Math.round(v)) + (un ? ' ' + un : ''); };
    const ML = () => { const S = stockData(); return (S && S.madeLabel) || 'Made'; };
    const pctOf = v => v === null || v === undefined ? '—' : (Math.round(v * 10) / 10) + '%';
    const stTile = (k, v, cls, sub) => `<div class="tcd-card"><div class="k">${escapeHTML(k)}</div><div class="v ${cls || ''}">${escapeHTML(v)}</div>${sub ? `<div class="k">${escapeHTML(sub)}</div>` : ''}</div>`;
    function stockAlertCardsHTML(list) {
        return list.map(a => `<div class="tcd-card" role="alert" style="border-color:${a.kind === 'storage' ? '#f0a020' : '#f87171'} !important;margin-bottom:8px;">
            <div class="k" style="color:${a.kind === 'storage' ? '#f0c060' : '#f89a9a'} !important;font-weight:700;">${a.kind === 'storage' ? 'Storage alert' : 'Sold out'}</div>
            <div style="font-size:12.5px;">${escapeHTML(a.text)}</div></div>`).join('');
    }
    // 30 days: made (amber) and sold (green; red on a sold-out day) in tons, storage used as a blue line (0-100%)
    function stockChartHTML(S) {
        const ds = S.days.slice(0, 30).reverse(), names = S.products.map(p => p.name);
        const sum = (d, f) => { let t = 0, any = false; names.forEach(n => { const it = d.items[n]; if (it && it[f] != null) { t += it[f]; any = true; } }); return any ? t : null; };
        const W = ui.narrow ? 380 : 640, H = ui.narrow ? 190 : 200, pl = 50, pr = 34, pb = 22, top = 10;   // a narrow panel draws a narrower chart, so its text stays readable
        const mx = Math.max(1, ...ds.map(d => Math.max(sum(d, 'made') || 0, sum(d, 'sold') || 0)));
        const y = v => (H - pb) - v / mx * (H - pb - top), yp = v => (H - pb) - Math.min(100, v) / 100 * (H - pb - top), bw = (W - pl - pr) / Math.max(1, ds.length);
        let g = '', line = '';
        [0, mx / 2, mx].forEach(v => { g += `<line x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}" stroke="#2a2a31"/><text x="${pl - 6}" y="${y(v) + 4}" fill="#a6a6b0" font-size="11" text-anchor="end">${qty(v)}</text>`; });
        [0, 50, 100].forEach(v => { g += `<text x="${W - pr + 4}" y="${yp(v) + 4}" fill="#8ab4f8" font-size="11">${v}%</text>`; });
        ds.forEach((d, i) => {
            const x = pl + i * bw + 1, w = Math.max(2, bw - 3), m = sum(d, 'made'), so = sum(d, 'sold');
            if (m != null) g += `<rect x="${x}" y="${y(m)}" width="${w / 2}" height="${Math.max(0, y(0) - y(m))}" rx="1.5" fill="#f0a020"><title>${histDM(d.day)}: ${ML().toLowerCase()} ${qty(m)}</title></rect>`;
            if (so != null) g += `<rect x="${x + w / 2}" y="${y(so)}" width="${w / 2}" height="${Math.max(0, y(0) - y(so))}" rx="1.5" fill="${d.out.length ? '#f87171' : '#4ade80'}"><title>${histDM(d.day)}: sold ${qty(so)}${d.out.length ? ' (sold out)' : ''}</title></rect>`;
            if (d.fill != null) line += (line ? ' L' : 'M') + (x + w / 2) + ' ' + yp(d.fill);
            if (i % (ui.narrow ? 10 : 7) === 0) g += `<text x="${x + w / 2}" y="${H - 6}" fill="#a6a6b0" font-size="11" text-anchor="middle">${histDM(d.day)}</text>`;
        });
        if (line) g += `<path d="${line}" fill="none" stroke="#8ab4f8" stroke-width="2"/>`;
        const anyMade = ds.some(d => sum(d, 'made') != null);
        return `<div class="tcd-card" style="padding:8px;"><svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Amount ${ML().toLowerCase()} and sold per day, and storage used, last ${ds.length} recorded days">${g}</svg>
            <div class="tcd-note" style="display:flex;gap:10px;flex-wrap:wrap;margin-top:4px;"><span><i class="tcd-sw" style="background:#f0a020"></i>${ML()}</span><span><i class="tcd-sw" style="background:#4ade80"></i>Sold</span><span><i class="tcd-sw" style="background:#f87171"></i>Sold out</span><span><i class="tcd-sw" style="background:#8ab4f8"></i>Storage used</span></div>
            ${anyMade ? '' : '<div class="tcd-note" style="margin-top:4px;">' + ML() + ' needs two days in a row on record: stock now, minus stock the day before, plus what sold.</div>'}</div>`;
    }
    // 0.10.0 (user, Dec 15 2026, suggestion 3 "Yes"): the Hub's suggested price per product, with how sure it is, or a
    // short test plan when there isn't enough to go on yet
    function suggestHTML(S) {
        return S.products.map(p => { const g = p.suggest; if (!g) return '';
            const conf = g.confidence ? `<span class="tcd-flag ${g.confidence === 'high' ? 'ok' : 'warn'}">${g.confidence} confidence</span>` : '';
            const t = g.test ? `<div style="margin-top:4px;">${g.kind === 'fit' ? 'To firm it up: ' : ''}try <b>${money(g.test.price)}</b> for ${g.test.days} days.</div><div class="tcd-note">${escapeHTML(g.test.why)}</div>` : '';
            return `<div class="tcd-card" style="padding:10px;margin-bottom:8px;"><div><b style="color:#f0a020 !important;">${g.kind === 'fit' ? 'Suggested price ' + money(g.price) : 'Test a new price'}</b>${S.products.length > 1 ? ' <span class="tcd-note">' + escapeHTML(p.name) + '</span>' : ''}${conf}</div>
                ${g.kind === 'fit' ? `<div style="margin-top:4px;">${qty(g.sold, p.unit)} a day, ${moneyShort(g.worth)} in sales${g.profit != null ? ' (' + moneyShort(g.profit) + ' after cost)' : ''}${g.current != null && g.current !== g.price ? ' · now ' + money(g.current) : ' · the current price'}</div><div class="tcd-note">${escapeHTML(g.why)}</div>` : ''}${t}</div>`; }).join('');
    }
    // 0.10.0 (user, Dec 15 2026, suggestion 2): "Track this as a measurement, but don't make decisions based off it as
    // "fact" yet." Output per 100 points of staff effectiveness - shown, never used by anything else in the script.
    function productionHTML(S) {
        const P = S.production;
        if (!P.n) return `<div class="tcd-note">Needs days with both ${ML().toLowerCase()} figures and the staff's effectiveness on record.</div>`;
        const link = P.r == null ? 'needs 5+ days' : Math.abs(P.r) >= 0.7 ? 'strong so far' : Math.abs(P.r) >= 0.4 ? 'some link so far' : 'weak link so far';
        return `<div class="tcd-cards tcd-cards3">${stTile('Per 100 effectiveness', qty(P.avg), 'amber', 'average of ' + P.n + ' day' + (P.n === 1 ? '' : 's'))}${stTile('Range', qty(P.min) + ' – ' + qty(P.max))}${stTile('Moves together', P.r == null ? '—' : String(P.r), '', link)}</div>
            <table class="tcd-tbl" style="margin-top:6px;"><thead><tr><th>Day</th><th class="num">${ML()}</th><th class="num">Staff effectiveness</th><th class="num">Per 100</th></tr></thead><tbody>
            ${P.days.slice(0, 7).map(d => `<tr><td>${weekdayOf(d.day)} ${histDM(d.day)}</td><td class="num" style="color:#f0a020 !important;">${qty(d.made)}</td><td class="num">${fmt(d.eff)}</td><td class="num">${qty(d.per100)}</td></tr>`).join('')}</tbody></table>
            <div class="tcd-note" style="margin-top:4px;">A measurement only, not a proven rule: ${ML().toLowerCase()} per day divided by the staff's total effectiveness. Nothing in the script uses it to decide anything.</div>`;
    }
    // 0.10.0 (user, Dec 15 2026, suggestion 6 "Yes"): the next storage size, its price, and how fast it would pay back
    function storageHTML(S) {
        const T = S.storage;
        return `<div class="tcd-cards tcd-cards3">${stTile('Storage', T.size || '—', '', T.next ? 'next: ' + T.next : '')}${stTile('Next upgrade', T.cost != null ? moneyShort(T.cost) : '—', 'amber', T.degree ? 'needs a Bachelor of Commerce' : T.next ? 'from Torn\'s start-up cost' : '')}${stTile('Pays back in', T.payback != null ? fmt(T.payback) + ' days' : '—', T.payback != null && T.payback <= 60 ? 'good' : '', T.fullDays + ' full of the last ' + T.window + ' days')}</div>
            <div class="tcd-note" style="margin-top:4px;">${escapeHTML(T.note)}</div>`;
    }
    // =================================================================================================
    // 0.14.0 STOCK TAB (user, Dec 25 2026): "Important figures: Starting Stock, Stock Made, Stock Sold, Remaining
    // Stock", "Remove Price testing.", "Simplified History sub-tab ... daily/weekly logs for all stock records. Merge the
    // 'Every Day' and 'Weeks' tab into this history.", "Alerts do not need their own dropdown.", "Do not use averages for
    // stocks. Always use real data.", "1. Remove production rates.", "2. Yes" (the storage upgrade check judged by the
    // days storage was full, no payback estimate) and "3. None" (no chart). Today = the latest report; History = a
    // Daily / Weekly grid. Start = the stock at the previous day's read (blank when that day isn't on record), so
    // Start + Made − Sold = Remaining on every row. Weekly rows are real totals of the days on record.
    // =================================================================================================
    const m1 = v => { const n = Number(v) || 0, a = Math.abs(n), sg = n < 0 ? '−' : ''; return sg + '$' + (a >= 1e9 ? (a / 1e9).toFixed(2) + 'b' : a >= 1e6 ? (a / 1e6).toFixed(1) + 'm' : a >= 1e3 ? Math.round(a / 1e3) + 'k' : String(Math.round(a))); };
    // Start + Made − Sold = Remaining as four tiles (shared with the Finance tab). a..d are display strings.
    function stockFlowHTML(title, extra, a, b, c, d) {
        const cell = (k, v, col, sign) => `<div style="background:#1b1b21;border:1px solid #2a2a31;border-radius:10px;padding:8px 10px;text-align:center;min-width:0;"><div class="tcd-note" style="font-size:10.5px;text-transform:uppercase;letter-spacing:.06em;">${k}</div><div style="font-size:15px;font-weight:700;color:${col} !important;">${ui.narrow ? sign : ''}${v}</div></div>`;
        const op = t => ui.narrow ? '' : `<div style="color:#8a8a94;font-size:16px;text-align:center;">${t}</div>`;
        return `<div class="tcd-h" style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;">${title}${extra ? `<span class="tcd-note" style="font-weight:400;">${extra}</span>` : ''}</div>
            <div style="display:grid;grid-template-columns:${ui.narrow ? '1fr 1fr' : '1fr auto 1fr auto 1fr auto 1fr'};gap:6px;align-items:center;">
            ${cell('Start', a, '#e8e8ea', '')}${op('+')}${cell('Made', b, '#f0a020', '+')}${op('−')}${cell('Sold', c, '#4ade80', '−')}${op('=')}${cell('Remaining', d, '#f0a020', '')}</div>`;
    }
    // per product, oldest first: [{day, start, made, sold, left, price, worth, customers, out, full}]
    function stockDayRows(S, name) {
        const ds = S.days.slice().reverse(), out = [];
        ds.forEach((d, i) => { const it = d.items[name]; if (!it) return;
            const pd = ds[i - 1], pit = pd && pd.items[name];
            const consecutive = pd && histAddDays(pd.day, 1) === d.day;
            out.push({ day: d.day, start: consecutive && pit && pit.in != null ? pit.in : null, made: it.made, sold: it.sold, left: it.in, price: it.price,
                worth: it.worth, customers: d.customers, out: !!it.out, full: !!d.full }); });
        return out;
    }
    function stockWeekRows(rows) {
        const wk = {};
        rows.forEach(r => { const k = weekEndKeyFor(r.day), w = wk[k] || (wk[k] = { week: k, days: 0, rows: [] }); w.days++; w.rows.push(r); });
        return Object.values(wk).sort((a, b) => a.week < b.week ? 1 : -1).map(w => {
            const r = w.rows, first = r[0], last = r[r.length - 1];
            const madeRows = r.filter(x => x.made != null);
            return { week: w.week, days: w.days, start: first.start, made: madeRows.reduce((t, x) => t + x.made, 0), madeFrom: madeRows.length < r.length && madeRows.length ? madeRows[0].day : null,
                madeAny: madeRows.length > 0, sold: r.reduce((t, x) => t + (x.sold || 0), 0), left: last.left, worth: r.reduce((t, x) => t + (x.worth || 0), 0),
                customers: r.reduce((t, x) => t + (x.customers || 0), 0), outDays: r.filter(x => x.out).length, fullDays: r.filter(x => x.full).length };
        });
    }
    function renderStock(body) {
        const S = stockData();
        if (!S) {
            if (!hasStock()) { body.innerHTML = '<div class="tcd-empty">This company has no stock in its latest record.<div class="tcd-note" style="max-width:420px;margin:8px auto;">A company that sells products shows its stock here from the next daily read.</div></div>'; return; }
            if (_stockErr && !_stockBusy) {
                body.innerHTML = `<div class="tcd-empty">⚠ ${escapeHTML(_stockErr)}<br><br><button class="tcd-btn ghost" id="st-retry">Try again</button></div>`;
                body.querySelector('#st-retry').addEventListener('click', () => { _stockErr = ''; render(); }); return;
            }
            body.innerHTML = '<div class="tcd-empty"><span class="tcd-spin"></span>Loading stock…</div>';
            loadStock().then(() => { if (ui.tab === 'stock') render(); });
            return;
        }
        if (!S.has) { body.innerHTML = '<div class="tcd-empty">No stock in the stored days yet.</div>'; return; }
        const view = store.get('stockView', 'today') === 'history' ? 'history' : 'today';
        const N = S.now || {}, c = stockAlertCfg(), names = S.products.map(p => p.name);
        const un = S.unit || '', q = v => v == null ? '—' : fmt(Math.round(v)) + (un ? ' ' + un : '');
        let H = stockAlertCardsHTML(S.alerts || []) + `<div class="tcd-seg"><button class="tcd-btn ${view === 'today' ? '' : 'ghost'}" id="st-v-today">Today</button><button class="tcd-btn ${view === 'history' ? '' : 'ghost'}" id="st-v-hist">History</button></div>`;
        if (view === 'today') {
            const day = S.days[0] && S.days[0].day;
            H += `<div class="tcd-note" style="margin:2px 0 6px;">${day ? histDM(day) + ' report' : 'Latest report'}</div>`;
            S.products.forEach(p => {
                const r = stockDayRows(S, p.name).pop();
                if (!r) return;
                H += stockFlowHTML(escapeHTML(p.name), r.out ? '<span style="color:#f87171 !important;">sold out</span>' : '', q(r.start), q(r.made), q(r.sold), q(r.left));
                H += `<div class="tcd-card" style="text-align:left;padding:10px 12px;margin-top:8px;font-size:12.5px;line-height:1.7;">Price <b>${money(r.price)}</b>${p.rrp ? ` <span class="tcd-note">${p.rrpPct}% of RRP ${money(p.rrp)}</span>` : ''} · <b>${fmt(r.customers)}</b> customer${r.customers === 1 ? '' : 's'} · sales <b>${m1(r.worth)}</b>${p.producer === false ? ` · cost ${money(p.cost)}` : ''}</div>`;
            });
            // storage + the upgrade check: how many recorded days storage was full (99%+), never an estimate
            const T = S.storage || {}, fill = N.fill != null ? N.fill : null;
            const lvPct = Math.max(0, Math.min(100, c.level));
            const check = !T.size ? '' : !T.next ? '<span class="tcd-flag ok" style="margin-left:0;">Largest size</span> storage can\'t be upgraded further'
                : !T.fullDays ? `<span class="tcd-flag ok" style="margin-left:0;">No upgrade needed</span> never full in the ${T.window} day${T.window === 1 ? '' : 's'} on record · next size ${escapeHTML(T.next)}${T.cost != null ? ', ' + moneyShort(T.cost) : ''}`
                : `<span class="tcd-flag warn" style="margin-left:0;">Full on ${T.fullDays} of the last ${T.window} days</span> next size ${escapeHTML(T.next)}${T.cost != null ? ', ' + moneyShort(T.cost) : ''}${T.degree ? ' (needs a Bachelor of Commerce)' : ''}`;
            if (N.space || T.size) H += `<div class="tcd-h">Storage</div><div class="tcd-card" style="text-align:left;padding:10px 12px;">
                <div style="display:flex;justify-content:space-between;gap:8px;font-size:12.5px;"><span><b>${q(N.used)}</b>${N.space ? ' of ' + q(N.space) : ''}${N.size ? ' · ' + escapeHTML(N.size) : ''}</span><b>${pctOf(fill)}</b></div>
                <div style="position:relative;height:8px;background:#24242b;border-radius:4px;margin:6px 0;overflow:hidden;"><div style="width:${fill != null ? Math.min(100, fill) : 0}%;height:100%;background:${fill != null && fill >= c.level ? '#f87171' : '#3f9be0'};"></div>
                    <div title="alert level" style="position:absolute;left:${lvPct}%;top:0;width:2px;height:8px;background:#f0a020;"></div></div>
                <div style="font-size:12.5px;">${check}</div></div>`;
            H += `<div class="tcd-row" style="margin-top:10px;gap:8px;flex-wrap:wrap;align-items:center;font-size:12.5px;"><span class="tcd-note">Alerts</span>
                <label class="tcd-chk" style="margin:0;"><input type="checkbox" id="st-a1" ${c.storage ? 'checked' : ''}> Storage at <input type="number" class="tcd-input" id="st-lv" min="1" max="100" value="${c.level}" style="width:60px;min-height:28px;margin:0 3px;" aria-label="Storage alert level, percent">%</label>
                <label class="tcd-chk" style="margin:0;"><input type="checkbox" id="st-a2" ${c.soldOut ? 'checked' : ''}> Sold out</label></div>`;
        } else {
            const wkMode = store.get('stockHist', 'daily') === 'weekly';
            H += `<div class="tcd-row" style="gap:8px;align-items:center;margin-bottom:8px;"><div class="tcd-seg" style="margin:0;"><button class="tcd-btn ${wkMode ? 'ghost' : ''}" id="st-h-d" style="padding:3px 12px;">Daily</button><button class="tcd-btn ${wkMode ? '' : 'ghost'}" id="st-h-w" style="padding:3px 12px;">Weekly</button></div>${un ? `<span class="tcd-note">amounts in ${un === 't' ? 'tons' : escapeHTML(un)}</span>` : ''}</div>`;
            S.products.forEach(p => {
                const rows = stockDayRows(S, p.name);
                if (names.length > 1) H += `<div class="tcd-h">${escapeHTML(p.name)}</div>`;
                const mk = v => v == null ? '<span class="z">—</span>' : `<span style="color:#f0a020 !important;">+${fmt(v)}</span>`;
                const sd = (v, out) => !v ? '<span class="z">0</span>' : `<span style="color:${out ? '#f87171' : '#4ade80'} !important;">−${fmt(v)}</span>`;
                if (!wkMode) {
                    const cols = [{ label: 'Day', left: 1 }, { label: 'Start' }, { label: 'Made' }, { label: 'Sold' }, { label: 'Remaining' }, { label: 'Price' }, { label: 'Sales' }, { label: 'Customers' }];
                    H += sheetHTML({ cols, rows: rows.slice().reverse().map(r => ({ cells: [
                        `<b>${weekdayOf(r.day)} ${histDM(r.day)}</b>${r.out ? '<span class="sub" style="color:#f87171 !important;">sold out</span>' : ''}${r.full ? '<span class="sub" style="color:#f0a020 !important;">storage full</span>' : ''}`,
                        r.start == null ? '<span class="z">—</span>' : fmt(r.start), mk(r.made), sd(r.sold, r.out), `<b>${fmt(r.left)}</b>`, money(r.price), m1(r.worth), fmt(r.customers)] })) });
                } else {
                    const W = stockWeekRows(rows);
                    const cols = [{ label: 'Week', left: 1 }, { label: 'Start' }, { label: 'Made' }, { label: 'Sold' }, { label: 'Remaining' }, { label: 'Sales' }, { label: 'Customers' }];
                    const curWk = weekEndKeyFor(S.days[0].day);
                    H += sheetHTML({ cols, rows: W.map(w => { const notes = [];
                        if (w.week === curWk && w.days < 7) notes.push(w.days + ' days so far'); else if (w.days < 7) notes.push(w.days + ' of 7 days');
                        if (w.outDays) notes.push(w.outDays + ' sold out'); if (w.fullDays) notes.push(w.fullDays + ' full'); if (w.madeFrom) notes.push('made from ' + histDM(w.madeFrom));
                        return { cells: [`<b>${histDM(histAddDays(w.week, -6))} – ${histDM(w.week)}</b>${notes.length ? `<span class="sub">${notes.join(' · ')}</span>` : ''}`,
                            w.start == null ? '<span class="z">—</span>' : fmt(w.start), w.madeAny ? mk(w.made) : '<span class="z">—</span>', sd(w.sold, false), `<b>${fmt(w.left)}</b>`, m1(w.worth), fmt(w.customers)] }; }) });
                }
            });
            H += `<div class="tcd-note" style="margin-top:6px;">Start + Made − Sold = Remaining, all from the daily reports.${ui.narrow ? ' Swipe sideways for more columns.' : ''}</div>`;
        }
        body.innerHTML = H;
        const on = (id, f) => { const e = body.querySelector('#' + id); if (e) e.addEventListener('click', f); };
        on('st-v-today', () => { store.set('stockView', 'today'); render(); });
        on('st-v-hist', () => { store.set('stockView', 'history'); render(); });
        on('st-h-d', () => { store.set('stockHist', 'daily'); render(); });
        on('st-h-w', () => { store.set('stockHist', 'weekly'); render(); });
        const save = () => {
            const lv = Math.max(1, Math.min(100, Number(body.querySelector('#st-lv').value) || 90));
            store.set('stockAlert', { level: lv, storage: body.querySelector('#st-a1').checked, soldOut: body.querySelector('#st-a2').checked });
            render(); paintHubBars();
        };
        ['#st-a1', '#st-a2', '#st-lv'].forEach(sel => { const e = body.querySelector(sel); if (e) e.addEventListener('change', save); });
    }
    // B: the selected History week's stock, day by day, with the week against the one before
    function histStockHTML(days) {
        if (!hasStock()) return '';
        const S = stockData();
        if (!S) {
            if (!_stockBusy && !_stockErr) loadStock().then(() => { if (ui.tab === 'history') render(); });
            return `<div class="tcd-sh">Stock</div><div class="tcd-note">${_stockErr ? escapeHTML(_stockErr) : '<span class="tcd-spin"></span>Loading stock…'}</div>`;
        }
        const names = S.products.map(p => p.name), by = {}; S.days.forEach(d => { by[d.day] = d; });
        const rows = days.slice().reverse().filter(k => by[k]).map(k => { const d = by[k];
            return names.map(n => { const it = d.items[n]; if (!it) return '';
                return `<tr><td><b>${weekdayOf(k)}</b> ${histDM(k)}${names.length > 1 ? ' <span class="tcd-note">' + escapeHTML(n) + '</span>' : ''}${it.out ? '<span class="tcd-flag bad">sold out</span>' : ''}${d.full ? '<span class="tcd-flag warn">full</span>' : ''}</td>
                    <td class="num">${money(it.price)}</td><td class="num" style="color:#f0a020 !important;">${it.made == null ? '—' : fmt(it.made)}</td><td class="num" style="color:${it.out ? '#f87171' : '#4ade80'} !important;">${fmt(it.sold)}</td><td class="num">${fmt(it.in)}</td><td class="num">${fmt(d.customers)}</td><td class="num">${pctOf(d.fill)}</td></tr>`; }).join(''); }).join('');
        if (!rows) return '';
        const wk = weekEndKeyFor(days[0]), W = S.weeks.find(x => x.week === wk), P = S.weeks.find(x => x.week === histAddDays(wk, -7));
        const vs = (a, b) => a == null || !b ? '' : ` <span style="color:${a >= b ? '#4ade80' : '#f87171'} !important;">${a >= b ? '▲' : '▼'} ${Math.abs(Math.round((a / b - 1) * 100))}%</span>`;
        const sum = W ? `<div class="tcd-note" style="margin:4px 0 6px;">This week: ${ML().toLowerCase()} ${W.madeDays ? qty(W.made) : '—'} · sold ${qty(W.sold)}${P && P.days === W.days ? vs(W.sold, P.sold) : ''} · sales ${moneyShort(W.worth)}${W.custDays ? ' · ' + fmt(W.customers) + ' customers' : ''}${W.outDays ? ' · ' + W.outDays + ' sold-out day' + (W.outDays === 1 ? '' : 's') : ''}${W.fullDays ? ' · ' + W.fullDays + ' full' : ''}${P && P.days !== W.days ? ' (last week had ' + P.days + ' days on record)' : ''}</div>` : '';
        return `<div class="tcd-sh">Stock</div>${sum}<table class="tcd-tbl"><thead><tr><th>Day</th><th class="num">Price</th><th class="num">${ML()}</th><th class="num">Sold</th><th class="num">In stock</th><th class="num">Customers</th><th class="num">Storage</th></tr></thead><tbody>${rows}</tbody></table>`;
    }

    // ---------- History ----------
    function metricArrow(cur, prev, goodUp) {
        if (prev === undefined || prev === null || cur === undefined || cur === null || cur === prev) return '';
        const up = cur > prev;
        const good = goodUp ? up : !up;
        const color = good ? '#4ade80' : '#f87171';
        return ` <span style="color:${color};font-size:10px;">${up ? '▲' : '▼'}</span>`;
    }
    // ---------------------------------------------------------------------
    // History trend charts — inline SVG sparklines over the most recent N days.
    // No external libraries; scales to the data and renders in the house palette.
    // ---------------------------------------------------------------------
    const TREND_SERIES = {
        dailyIncome: { label: 'Daily income', color: '#4ade80', money: true },
        netProfit:   { label: 'Net profit',   color: '#f0a020', money: true },
        avgEff:      { label: 'Avg effectiveness', color: '#8ab4f8', money: false },
        totalEff:    { label: 'Total effectiveness', color: '#7ee0a0', money: false },
        popularity:  { label: 'Popularity',   color: '#c58af9', money: false },
        dailyCustomers: { label: 'Daily customers', color: '#f0c060', money: false },
    };
    function trendWindow() { return Number(store.get('trendDays', 30)) || 30; }

    // Build one trend chart. `pts` is [{key, v}] oldest-first; nulls create gaps.
    // Uses a real aspect ratio (not stretched) so gridlines, labels and per-day dots
    // stay undistorted, making the level of each day readable against its neighbours.
    // Build one trend chart. `pts` is [{key, v, extra}] oldest-first; nulls create gaps.
    // Real aspect ratio (not stretched) so gridlines, labels and per-day markers stay
    // undistorted. Each day gets a hover target covering its full column height, so the
    // tooltip is easy to hit rather than requiring a 2px dot to be pinpointed.
    function sparkline(pts, color, isMoney, seriesLabel, zeroBase) {
        const W = 320, H = 108;
        const L = 50, R = 8, T = 10, B = 24;
        const vals = pts.map(p => p.v).filter(v => v !== null && v !== undefined && !isNaN(v));
        if (vals.length < 2) return '<div class="tcd-note">Not enough days yet.</div>';
        let min = Math.min(...vals), max = Math.max(...vals);
        if (min === max) { min -= 1; max += 1; }
        const pad = (max - min) * 0.12;
        min -= pad; max += pad;
        // zeroBase pins the axis at 0 so magnitudes read as spikes from a flat floor
        // (used for penalty series, where "none" should sit on the baseline).
        if (zeroBase) {
            min = 0;
            max = Math.max(...vals, 1) * 1.15;
        }
        const span = max - min;
        const x = i => L + (i / (pts.length - 1)) * (W - L - R);
        const y = v => T + (1 - (v - min) / span) * (H - T - B);
        const axisLbl = v => {
            if (!isMoney) return String(Math.round(v));
            const a = Math.abs(v);
            if (a >= 1e9) return '$' + (v/1e9).toFixed(2) + 'b';
            if (a >= 1e6) return '$' + (v/1e6).toFixed(1) + 'm';
            if (a >= 1e3) return '$' + Math.round(v/1e3) + 'k';
            return '$' + Math.round(v);
        };
        const fullV = v => isMoney ? money(Math.round(v)) : fmt(Math.round(v));

        // Gridlines with value labels.
        const LINES = 4;
        let grid = '';
        for (let g = 0; g < LINES; g++) {
            const v = min + (span * g) / (LINES - 1);
            const gy = y(v);
            grid += `<line x1="${L}" y1="${gy.toFixed(1)}" x2="${W - R}" y2="${gy.toFixed(1)}"
                        stroke="#2a2a31" stroke-width="0.8" stroke-dasharray="3 3"/>
                     <text x="${L - 6}" y="${(gy + 3).toFixed(1)}" text-anchor="end"
                        font-size="9" fill="#9a9aa4">${axisLbl(v)}</text>`;
        }

        // Weekend bands make the weekly rhythm obvious at a glance.
        let bands = '';
        const stepW = (W - L - R) / Math.max(1, pts.length - 1);
        pts.forEach((p, i) => {
            const dow = weekdayIndex(p.key);
            if (dow === 0 || dow === 6) {
                const bx = x(i) - stepW / 2;
                bands += `<rect x="${Math.max(L, bx).toFixed(2)}" y="${T}" width="${Math.min(stepW, W - R - Math.max(L, bx)).toFixed(2)}"
                    height="${(H - T - B).toFixed(1)}" fill="#ffffff" opacity="0.035"/>`;
            }
        });

        let d = '', started = false;
        pts.forEach((p, i) => {
            if (p.v === null || p.v === undefined || isNaN(p.v)) { started = false; return; }
            d += (started ? 'L' : 'M') + x(i).toFixed(2) + ' ' + y(p.v).toFixed(2) + ' ';
            started = true;
        });
        const firstI = pts.findIndex(p => p.v !== null && p.v !== undefined && !isNaN(p.v));
        const lastI = pts.length - 1 - [...pts].reverse().findIndex(p => p.v !== null && p.v !== undefined && !isNaN(p.v));
        const area = d ? `${d}L${x(lastI).toFixed(2)} ${H - B} L${x(firstI).toFixed(2)} ${H - B} Z` : '';

        const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
        const meanY = y(avg);
        const meanLine = `<line x1="${L}" y1="${meanY.toFixed(1)}" x2="${W - R}" y2="${meanY.toFixed(1)}"
            stroke="${color}" stroke-width="0.9" stroke-dasharray="5 4" opacity="0.5"/>
            <text x="${W - R}" y="${(meanY - 3).toFixed(1)}" text-anchor="end" font-size="8.5"
                fill="${color}" opacity="0.75">avg ${axisLbl(avg)}</text>`;

        // Per-day markers plus a full-height hover column with a rich tooltip.
        const marks = pts.map((p, i) => {
            if (p.v === null || p.v === undefined || isNaN(p.v)) return '';
            const isLast = i === lastI;
            const above = p.v >= avg;
            const diff = p.v - avg;
            // Tooltip payload: title line, then label|value pairs, pipe-separated.
            const tip = [
                `${weekdayOf(p.key)} ${p.key}`,
                `${seriesLabel}\u0001${fullV(p.v)}`,
                `vs average\u0001${diff >= 0 ? '+' : '-'}${fullV(Math.abs(diff))}`,
            ].concat((p.extra || []).map(e => e)).join('\u0002');
            const cx = x(i), cy = y(p.v), colX = Math.max(L, cx - stepW / 2);
            const colW = Math.max(2, Math.min(stepW, W - R - colX));
            return `<g class="tcd-pt" data-tip="${escapeAttr(tip)}">
                <rect class="tcd-hit" x="${colX.toFixed(2)}" y="${T}" width="${colW.toFixed(2)}"
                    height="${(H - T - B).toFixed(1)}" fill="transparent"/>
                <line class="tcd-guide" x1="${cx.toFixed(2)}" y1="${T}" x2="${cx.toFixed(2)}" y2="${(H - B).toFixed(1)}"
                    stroke="${color}" stroke-width="1" stroke-dasharray="2 3"/>
                <circle class="tcd-halo" cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="6" fill="${color}"/>
                <circle class="tcd-dot" cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="${isLast ? 3.2 : 2.4}"
                    fill="${isLast || above ? color : '#17171b'}" stroke="${color}" stroke-width="1.2"/>
            </g>`;
        }).join('');

        // Sparse date ticks along the bottom so the span is readable.
        const tickEvery = Math.max(1, Math.ceil(pts.length / 6));
        let ticks = '';
        pts.forEach((p, i) => {
            if (i % tickEvery !== 0 && i !== pts.length - 1) return;
            ticks += `<text x="${x(i).toFixed(2)}" y="${H - 6}" text-anchor="middle"
                font-size="8.5" fill="#8a8a94">${escapeHTML(shortDay(p.key))}</text>`;
        });

        const delta = vals[vals.length - 1] - vals[0];
        return `
            <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet"
                 style="width:100%;height:112px;display:block;">
                ${bands}${grid}
                <path d="${area}" fill="${color}" opacity="0.10"/>
                <path d="${d.trim()}" fill="none" stroke="${color}" stroke-width="1.7"
                      stroke-linejoin="round" stroke-linecap="round"/>
                ${meanLine}${ticks}${marks}
            </svg>
            <div style="display:flex;justify-content:space-between;font-size:10px;color:#8a8a94;margin-top:3px;">
                <span>low ${axisLbl(Math.min(...vals))}</span>
                <span style="color:${delta>0?'#4ade80':delta<0?'#f87171':'#8a8a94'};">${delta>0?'▲':delta<0?'▼':'■'} ${fullV(Math.abs(delta))} over ${vals.length}d</span>
                <span>high ${axisLbl(Math.max(...vals))}</span>
            </div>`;
    }

    // 0 = Sunday … 6 = Saturday, from a YYYY-MM-DD history key.
    function weekdayIndex(key) {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
        if (!m) return -1;
        return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay();
    }
    function shortDay(key) {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
        if (!m) return String(key || '');
        return WEEKDAY[weekdayIndex(key)] + ' ' + m[3] + '/' + m[2];
    }

    // Single floating tooltip shared by every chart. Delegated from the panel so it
    // survives re-renders, and clamped to the viewport so it never runs off-screen.
    let _tipEl = null;
    function tipEl() {
        if (_tipEl && document.body.contains(_tipEl)) return _tipEl;
        _tipEl = document.createElement('div');
        _tipEl.id = 'tcd-tip';
        document.body.appendChild(_tipEl);
        return _tipEl;
    }
    function showTip(raw, cx, cy) {
        const el = tipEl();
        const parts = String(raw || '').split('\u0002');
        const head = parts.shift() || '';
        const rows = parts.map((line, i) => {
            const bits = line.split('\u0001');
            if (bits.length < 2) return `<div class="tt-r"><span class="tt-k">${escapeHTML(bits[0])}</span></div>`;
            return `<div class="tt-r${i === 0 ? ' tt-main' : ''}"><span class="tt-k">${escapeHTML(bits[0])}</span><span class="tt-v">${escapeHTML(bits[1])}</span></div>`;
        }).join('');
        el.innerHTML = `<div class="tt-h">${escapeHTML(head)}</div>${rows}`;
        el.style.display = 'block';
        const r = el.getBoundingClientRect();
        let left = cx + 14, top = cy - r.height - 12;
        if (left + r.width > window.innerWidth - 8) left = cx - r.width - 14;
        if (left < 8) left = 8;
        if (top < 8) top = cy + 18;
        el.style.left = left + 'px';
        el.style.top = top + 'px';
    }
    function hideTip() { if (_tipEl) _tipEl.style.display = 'none'; }

    function trendChartsHTML(h, dailyKeysAsc) {
        const n = trendWindow();
        const keys = dailyKeysAsc.slice(-n);
        if (keys.length < 2) {
            return `<div class="tcd-h">Trends</div><div class="tcd-note">Charts appear once at least two days are logged (${keys.length} so far).</div>`;
        }
        const cards = Object.keys(TREND_SERIES).map(k => {
            const cfg = TREND_SERIES[k];
            const pts = keys.map(key => {
                const day = h[key];
                const v = day ? day[k] : null;
                // Context lines shown in the hover tooltip alongside the series value.
                const extra = [];
                // Each context line is "label\u0001value" so the tooltip lays them out
                // as aligned key/value rows rather than a wall of text.
                const KV = (label, value) => extra.push(label + '\u0001' + value);
                if (day) {
                    if (day.dailyIncome !== undefined && k !== 'dailyIncome') KV('Income', money(day.dailyIncome));
                    if (day.netProfit !== undefined && k !== 'netProfit') KV('Profit', money(day.netProfit));
                    if (day.dailyCustomers !== undefined && k !== 'dailyCustomers') KV('Customers', fmt(day.dailyCustomers));
                    if (day.popularity !== undefined && k !== 'popularity') KV('Popularity', String(day.popularity));
                    if (day.avgEff !== undefined && k !== 'avgEff') KV('Avg effectiveness', String(day.avgEff));
                    if (day.totalEff !== undefined && k !== 'totalEff') KV('Total effectiveness', fmt(day.totalEff));
                    if (day.employees !== undefined) KV('Employees', String(day.employees));
                }
                return { key, extra, v: (v === undefined || v === null || isNaN(Number(v))) ? null : Number(v) };
            });
            const latest = [...pts].reverse().find(p => p.v !== null);
            return `<div class="tcd-card">
                <div class="k">${cfg.label}</div>
                <div class="v" style="color:${cfg.color} !important;font-size:15px;">${latest ? (cfg.money ? money(latest.v) : fmt(latest.v)) : '—'}</div>
                ${sparkline(pts, cfg.color, cfg.money, cfg.label)}
            </div>`;
        }).join('');
        const opts = [7, 14, 30, 60, 90].map(d =>
            `<button class="tcd-btn ${d === n ? '' : 'ghost'} trend-win" data-d="${d}" style="padding:4px 9px;">${d}d</button>`).join('');
        return `<div class="tcd-h">Trends <span class="tcd-note">— last ${keys.length} logged day${keys.length===1?'':'s'}</span></div>
            <div class="tcd-row" style="gap:6px;flex-wrap:wrap;">${opts}</div>
            <div class="tcd-cards" style="grid-template-columns:repeat(2,1fr);margin-bottom:10px;">${cards}</div>`;
    }

    function renderHistory(body) {
        const h = loadHistory();
        const keys = Object.keys(h).sort().reverse(); // newest first
        if (!keys.length) {
            // TCD 0.5.3: with nothing on this device, fetch the Hub's days when History opens (once per page) rather
            // than waiting for the next Hub refresh, and say what is happening.
            // (the fetch itself is started by loadHistory - TCD 0.6.0)
            if (_histSyncing || (hubSession() && _histAutoTried && !_histMem && !_histSyncErr)) {
                body.innerHTML = `<div class="tcd-empty"><span class="tcd-spin"></span>Copying your days from the Hub…</div>`;
                return;
            }
            const syncNote = _histSyncErr
                ? `<div class="tcd-note" style="margin-top:10px;color:#f0c060;">The Hub's days couldn't be copied: ${escapeHTML(_histSyncErr)}</div>`
                : '';
            const diag = HIST_DIAG
                ? `<div class="tcd-note" style="margin-top:10px;color:#f0c060;">Status: ${escapeHTML(HIST_DIAG.reason)} · news entries fetched: ${HIST_DIAG.news}</div>`
                : '';
            body.innerHTML = `<div class="tcd-empty">No history yet.<br><br>
                <div class="tcd-note" style="max-width:360px;margin:0 auto;">The Hub records one entry per Torn day, read from 18:05 TCT once Torn has processed the company report. Past days from Torn Company Console can be added from Settings › Import.</div>
                ${syncNote}${diag}
                <div style="margin-top:14px;"><button class="tcd-btn ghost" id="tcd-refresh">Refresh now</button></div></div>`;
            
            return;
        }
        // TCD 0.5.0: the History tab is one week at a time (week dropdown + that week's days, layout A).
        // The old layout - every week as a collapsible block in one long table - was removed (user, Dec 7 2026:
        // "History tab is very hard to read with the different weekly entries").
        renderFinanceTab(body, h);   // 0.14.0 (renderHistoryWeeks below is the pre-0.14.0 layout, no longer called)
        if (_histSyncErr) body.insertAdjacentHTML('afterbegin', `<div class="tcd-note" style="margin-bottom:6px;color:#f0c060;">${escapeHTML(_histSyncErr)}</div>`);
    }

    // =================================================================================================
    // 0.14.0 FINANCE TAB = the old History tab, renamed (user, Dec 25 2026: "Would it make sense to just rename History to
    // Finance?" ... "Yes, make these changes. Wage Breakdown and Wages tabs can be removed."). Buttons for Daily / Weekly
    // / All time ("Provide buttons for Daily/Weekly/All Time history. On daily and weekly, provide the navigation arrows
    // for switching between entries."). Decisions: Trends charts removed; "Staff that day" = Names, Total
    // Effectiveness and Salary; Daily compares with BOTH the day before (blue) and the same day last week (pink) on all
    // four money tiles ("Add the same comparisons to Wages and Advertising"); Weekly compares with the same days of
    // last week ("vs last week"); company funds = company bank, so only the bank is shown. Every figure is a stored
    // day's own number (or a real sum of them), never an average.
    // =================================================================================================
    function finPill(v, txt, kind) {
        const c = kind === 'wk' ? ['#2a1724', '#f0a6c8', '#5a2a45'] : ['#132232', '#9cc8f2', '#22415f'];
        const amt = v === 0 ? 'no change' : (v > 0 ? '▲ +' : '▼ −') + m1(Math.abs(v));
        return `<div style="display:inline-block;max-width:100%;box-sizing:border-box;margin-top:3px;padding:1px 7px;border-radius:9px;font-size:11px;line-height:1.45;text-align:center;background:${c[0]} !important;border:1px solid ${c[2]};color:${c[1]} !important;">${amt} <span style="opacity:.8;white-space:nowrap;">${escapeHTML(txt)}</span></div>`;
    }
    function finTile(k, v, cls, cmp) {
        return `<div class="tcd-card"><div class="k">${k}</div><div class="v ${cls || ''}">${v}</div>${cmp ? `<div style="display:flex;flex-direction:column;align-items:center;">${cmp}</div>` : ''}</div>`;
    }
    function finStats(list) {
        return `<div style="display:grid;grid-template-columns:repeat(${ui.narrow ? 2 : 4},1fr);gap:1px;background:#2a2a31;border:1px solid #2a2a31;border-radius:10px;overflow:hidden;margin-top:8px;">`
            + list.map(x => `<div style="background:#1b1b21;padding:8px 10px;min-width:0;"><div class="tcd-note" style="font-size:10.5px;text-transform:uppercase;letter-spacing:.06em;">${x[0]}</div><div style="font-size:14px;font-weight:700;margin-top:2px;">${x[1]}</div></div>`).join('') + '</div>';
    }
    function finNav(title, sub, prev, next) {
        return `<div style="display:flex;align-items:center;gap:8px;margin:4px 0 10px;">
            <button type="button" class="tcd-btn ghost" data-fgo="${prev || ''}" style="min-width:40px;" ${prev ? '' : 'disabled'} aria-label="Previous">◀</button>
            <div style="flex:1;text-align:center;"><b style="font-size:14.5px;">${title}</b><div class="tcd-note">${sub}</div></div>
            <button type="button" class="tcd-btn ghost" data-fgo="${next || ''}" style="min-width:40px;" ${next ? '' : 'disabled'} aria-label="Next">▶</button></div>`;
    }
    const finExp = s => (Number(s.wages) || 0) + (Number(s.adBudget) || 0);
    const finProfit = v => `<span style="color:${v >= 0 ? '#4ade80' : '#f87171'} !important;">${m1(v)}</span>`;
    // the stock flow for one day or a week, from the Hub's stock answer (Made needs the day before on record)
    function finStockHTML(dayKeys) {
        if (!hasStock()) return '';
        const S = stockData();
        if (!S) { if (!_stockBusy && !_stockErr) loadStock().then(() => { if (ui.tab === 'history') render(); }); return `<div class="tcd-h">Stock</div><div class="tcd-note">${_stockErr ? escapeHTML(_stockErr) : '<span class="tcd-spin"></span>Loading stock…'}</div>`; }
        const un = S.unit || '', q = v => v == null ? '—' : fmt(Math.round(v)) + (un ? ' ' + un : '');
        return S.products.map(p => {
            const rows = stockDayRows(S, p.name).filter(r => dayKeys.includes(r.day));
            if (!rows.length) return '';
            const first = rows[0], last = rows[rows.length - 1], made = rows.filter(r => r.made != null);
            const outN = rows.filter(r => r.out).length;
            const extra = rows.length === 1 ? (first.out ? '<span style="color:#f87171 !important;">sold out</span> · ' : '') + 'price ' + money(first.price) : (outN ? outN + ' sold-out day' + (outN === 1 ? '' : 's') : '');
            return stockFlowHTML('Stock · ' + escapeHTML(p.name.replace(/\s*\([^)]*\)\s*$/, '')), extra, q(first.start), made.length ? q(made.reduce((t, r) => t + r.made, 0)) : '—', q(rows.reduce((t, r) => t + (r.sold || 0), 0)), q(last.left));
        }).join('');
    }
    function renderFinanceTab(body, h) {
        const days = Object.keys(h).filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k) && !h[k].weekly).sort();   // oldest first
        if (!days.length) { body.innerHTML = '<div class="tcd-empty">No days recorded yet.</div>'; return; }
        const view = ['daily', 'weekly', 'all'].includes(store.get('finView', 'daily')) ? store.get('finView', 'daily') : 'daily';
        const seg = `<div class="tcd-seg">${[['daily', 'Daily'], ['weekly', 'Weekly'], ['all', 'All time']].map(([k, l]) => `<button class="tcd-btn ${k === view ? '' : 'ghost'}" data-fview="${k}">${l}</button>`).join('')}</div>`;
        let H = seg;
        const latest = days[days.length - 1];
        if (view === 'daily') {
            const k = ui.histDay && h[ui.histDay] && days.includes(ui.histDay) ? ui.histDay : latest, s = h[k], i = days.indexOf(k);
            const pk = histAddDays(k, -1), wk = histAddDays(k, -7), P = h[pk] && !h[pk].weekly ? h[pk] : null, W = h[wk] && !h[wk].weekly ? h[wk] : null;
            const cmp = f => (P ? finPill(f(s) - f(P), weekdayOf(pk), 'd') : '') + (W ? finPill(f(s) - f(W), weekdayOf(wk) + ' ' + histDM(wk).replace(/ \w+$/, ''), 'wk') : '');
            H += finNav(`${weekdayOf(k)} ${histDM(k)} ${k.slice(0, 4)}`, s.reportTs ? 'report ' + TCT(s.reportTs * 1000) : s.imported ? 'imported from Company Console' : 'recorded ' + TCT(s.ts), days[i - 1], days[i + 1]);
            H += `<div class="tcd-note" style="display:flex;gap:12px;flex-wrap:wrap;justify-content:center;margin:-4px 0 6px;"><span><i style="display:inline-block;width:9px;height:9px;border-radius:50%;background:#3f9be0;margin-right:4px;"></i>vs the day before</span><span><i style="display:inline-block;width:9px;height:9px;border-radius:50%;background:#d9609a;margin-right:4px;"></i>vs the same day last week</span></div>`;
            H += `<div class="tcd-cards" style="grid-template-columns:repeat(4,1fr);">
                ${finTile('Income', m1(s.dailyIncome), '', cmp(x => Number(x.dailyIncome) || 0))}${finTile('Wages', m1(s.wages), '', cmp(x => Number(x.wages) || 0))}
                ${finTile('Advertising', m1(s.adBudget), '', cmp(x => Number(x.adBudget) || 0))}${finTile('Net profit', m1(s.netProfit), (Number(s.netProfit) || 0) >= 0 ? 'good' : 'bad', cmp(x => Number(x.netProfit) || 0))}</div>`;
            H += finStats([['Customers', fmt(s.dailyCustomers)], ['Popularity', s.popularity ?? '—'], ['Efficiency', s.efficiency ?? '—'], ['Environment', s.environment ?? '—'],
                ['Rating', (s.rating ?? '—') + '★'], ['Avg effectiveness', s.avgEff ?? '—'], ['Company bank', m1(s.bank)], ['Company value', m1(s.value)]]);
            H += finStockHTML([k]);
            const emp = Array.isArray(s.emp) ? s.emp.slice().sort((a, b) => (b.total || 0) - (a.total || 0)) : [];
            if (emp.length) {
                const openS = ui.finStaff === true;
                H += `<div class="tcd-row" style="margin-top:10px;"><button class="tcd-btn ${openS ? '' : 'ghost'}" id="fin-staff">Staff that day (${emp.length}) ${openS ? '▴' : '▾'}</button></div>`;
                if (openS) H += '<div style="margin-top:6px;">' + sheetHTML({ cols: [{ label: 'Name', left: 1 }, { label: 'Effectiveness' }, { label: 'Salary' }],
                    rows: emp.map(e => ({ cells: [`<b>${escapeHTML(e.name || e.id)}</b>`, fmt(e.total), e.wage != null ? money(e.wage) : '—'] })),
                    total: ['Total', fmt(emp.reduce((t, e) => t + (Number(e.total) || 0), 0)), emp.some(e => e.wage != null) ? money(emp.reduce((t, e) => t + (Number(e.wage) || 0), 0)) : '—'] }) + '</div>';
            }
        } else if (view === 'weekly') {
            const weeks = [...new Set(days.map(weekEndKeyFor))].sort();
            const wk = ui.histWeek && weeks.includes(ui.histWeek) ? ui.histWeek : weeks[weeks.length - 1], wi = weeks.indexOf(wk);
            const wd = days.filter(k => weekEndKeyFor(k) === wk);
            const pairs = wd.filter(k => h[histAddDays(k, -7)] && !h[histAddDays(k, -7)].weekly);
            const sum = (keys, f, sh) => keys.reduce((t, k) => t + (Number(f(h[histAddDays(k, sh || 0)])) || 0), 0);
            const cmp = f => pairs.length ? finPill(sum(pairs, f) - sum(pairs, f, -7), 'vs last week', 'wk') : '';
            const isCur = wk === weekEndKeyFor(tornDayKey(Date.now()));
            H += finNav(`${histDM(histAddDays(wk, -6))} – ${histDM(wk)}`, (isCur ? 'this week · ' : '') + wd.length + ' of 7 days' + (isCur && wd.length < 7 ? ' so far' : ''), weeks[wi - 1], weeks[wi + 1]);
            H += `<div class="tcd-cards" style="grid-template-columns:repeat(4,1fr);">
                ${finTile('Income', m1(sum(wd, x => x.dailyIncome)), '', cmp(x => x.dailyIncome))}${finTile('Wages', m1(sum(wd, x => x.wages)), '', cmp(x => x.wages))}
                ${finTile('Advertising', m1(sum(wd, x => x.adBudget)), '', cmp(x => x.adBudget))}${finTile('Net profit', m1(sum(wd, x => x.netProfit)), sum(wd, x => x.netProfit) >= 0 ? 'good' : 'bad', cmp(x => x.netProfit))}</div>`;
            H += `<div class="tcd-note" style="margin:8px 0 4px;">Tap a day to open it.</div>` + sheetHTML({ cols: [{ label: 'Day', left: 1 }, { label: 'Income' }, { label: 'Expenses' }, { label: 'Net profit' }, { label: 'Customers' }, { label: 'Avg eff' }],
                rows: wd.slice().reverse().map(k => { const x = h[k]; return { attrs: ` data-fday="${k}"`, cells: [`<b>${weekdayOf(k)} ${histDM(k)}</b>`, m1(x.dailyIncome), m1(finExp(x)), finProfit(Number(x.netProfit) || 0), fmt(x.dailyCustomers), x.avgEff ?? '—'] }; }),
                total: [isCur && wd.length < 7 ? 'Week so far' : 'Week', m1(sum(wd, x => x.dailyIncome)), m1(sum(wd, finExp)), finProfit(sum(wd, x => x.netProfit)), fmt(sum(wd, x => x.dailyCustomers)), ''] });
            H += finStockHTML(wd);
        } else {
            const weeks = [...new Set(days.map(weekEndKeyFor))].sort().reverse();
            const tot = f => days.reduce((t, k) => t + (Number(f(h[k])) || 0), 0);
            const best = days.reduce((b, k) => (Number(h[k].netProfit) || -Infinity) > (b ? Number(h[b].netProfit) || -Infinity : -Infinity) ? k : b, null);
            H += `<div class="tcd-note" style="margin:2px 0 8px;">${days.length} day${days.length === 1 ? '' : 's'} on record · ${histDM(days[0])} – ${histDM(latest)} ${latest.slice(0, 4)}</div>`;
            H += `<div class="tcd-cards" style="grid-template-columns:repeat(4,1fr);">${finTile('Income', m1(tot(x => x.dailyIncome)))}${finTile('Expenses', m1(tot(finExp)), '', '<div class="k" style="text-transform:none;letter-spacing:0;">wages + advertising</div>')}
                ${finTile('Net profit', m1(tot(x => x.netProfit)), tot(x => x.netProfit) >= 0 ? 'good' : 'bad')}${finTile('Best day', best ? m1(h[best].netProfit) : '—', '', best ? `<div class="k" style="text-transform:none;letter-spacing:0;">${weekdayOf(best)} ${histDM(best)}</div>` : '')}</div>`;
            const curW = weekEndKeyFor(tornDayKey(Date.now()));
            H += `<div class="tcd-h">Weeks</div><div class="tcd-note" style="margin:-2px 0 4px;">Tap a week to open it.</div>` + sheetHTML({ cols: [{ label: 'Week', left: 1 }, { label: 'Days' }, { label: 'Income' }, { label: 'Expenses' }, { label: 'Net profit' }, { label: 'Customers' }],
                rows: weeks.map(w => { const wd = days.filter(k => weekEndKeyFor(k) === w), sm = f => wd.reduce((t, k) => t + (Number(f(h[k])) || 0), 0);
                    return { attrs: ` data-fweek="${w}"`, cells: [`<b>${histDM(histAddDays(w, -6))} – ${histDM(w)}</b>${w === curW && wd.length < 7 ? '<span class="sub">in progress</span>' : ''}`, wd.length, m1(sm(x => x.dailyIncome)), m1(sm(finExp)), finProfit(sm(x => x.netProfit)), fmt(sm(x => x.dailyCustomers))] }; }),
                total: ['All time', days.length, m1(tot(x => x.dailyIncome)), m1(tot(finExp)), finProfit(tot(x => x.netProfit)), fmt(tot(x => x.dailyCustomers))] });
            H += `<div class="tcd-row" style="margin-top:10px;"><button class="tcd-btn ghost" id="tcd-hist-export">Export JSON</button></div>`;
        }
        body.innerHTML = H;
        body.querySelectorAll('[data-fview]').forEach(b => b.addEventListener('click', () => { store.set('finView', b.dataset.fview); render(); }));
        body.querySelectorAll('[data-fgo]').forEach(b => b.addEventListener('click', () => { const t = b.dataset.fgo; if (!t) return; if (view === 'daily') ui.histDay = t; else ui.histWeek = t; render(); }));
        body.querySelectorAll('[data-fday]').forEach(r => r.addEventListener('click', () => { ui.histDay = r.dataset.fday; store.set('finView', 'daily'); render(); }));
        body.querySelectorAll('[data-fweek]').forEach(r => r.addEventListener('click', () => { ui.histWeek = r.dataset.fweek; store.set('finView', 'weekly'); render(); }));
        const fs = body.querySelector('#fin-staff'); if (fs) fs.addEventListener('click', () => { ui.finStaff = !ui.finStaff; render(); });
        wireHistoryButqty(body);
    }

    // TCD 0.5.0: the day detail as its own builder (moved out of renderHistory unchanged, `k` in place of
    // ui.histDay) so every History layout shows the same detail for a day.
    function histDayDetailHTML(h, dailyOnly, k) {
        const s = h[k];
        const idx = dailyOnly.indexOf(k);
        const prev = h[dailyOnly[idx + 1]];
        const d = new Date(s.ts);
        const cards = [
            ['Popularity', s.popularity ?? '—', 'popularity', true],
            ['Efficiency', s.efficiency ?? '—', 'efficiency', true],
            ['Environment', s.environment ?? '—', 'environment', true],
            ['Rating', (s.rating ?? '—') + '★', 'rating', true],
            ['Daily customers', fmt(s.dailyCustomers), 'dailyCustomers', true],
            ['Avg effectiveness', s.avgEff ?? '—', 'avgEff', true],
            ['Total effectiveness', s.totalEff ?? '—', 'totalEff', true],
            ['Company bank', money(s.bank), 'bank', true],
            ['Company value', money(s.value), 'value', true],
        ].map(([label, val, key, goodUp]) =>
            `<div class="tcd-card"><div class="k">${label}</div><div class="v">${val}${metricArrow(s[key], prev?.[key], goodUp)}</div></div>`
        ).join('');

        // Income, expenses (wages + advertising), and net profit.
        const financeCards = `
            <div class="tcd-card"><div class="k">Daily income</div><div class="v good">${money(s.dailyIncome)}${metricArrow(s.dailyIncome, prev?.dailyIncome, true)}</div></div>
            <div class="tcd-card"><div class="k">Employee wages</div><div class="v bad">${money(s.wages)}${metricArrow(s.wages, prev?.wages, false)}</div></div>
            <div class="tcd-card"><div class="k">Advertising budget</div><div class="v bad">${money(s.adBudget)}${metricArrow(s.adBudget, prev?.adBudget, false)}</div></div>
            <div class="tcd-card"><div class="k">Total expenses</div><div class="v bad">${money((Number(s.wages)||0) + (Number(s.adBudget)||0))}</div></div>
            <div class="tcd-card" style="grid-column:1 / -1;"><div class="k">Net profit (income − wages − advertising)</div>
                <div class="v ${s.netProfit>=0?'good':'bad'}">${money(s.netProfit)}${metricArrow(s.netProfit, prev?.netProfit, true)}</div></div>`;

        const soldOut = (s.stock || []).filter(it => Number(it.inStock) === 0 && Number(it.sold) > 0);
        const stockRows = (s.stock && s.stock.length) ? s.stock.map(it => {
            const cost = Number(it.cost), price = Number(it.price);
            const margin = (!isNaN(cost) && !isNaN(price)) ? price - cost : null;
            const marginPct = (margin !== null && price > 0) ? (margin / price) * 100 : null;
            const rrpPct = (it.rrp > 0 && price > 0) ? (price / it.rrp - 1) * 100 : null;
            const out = Number(it.inStock) === 0;
            return `<tr>
                <td>${escapeHTML(it.name||'—')}${out ? '<span class="tcd-flag bad">sold out</span>' : ''}</td>
                <td class="num">${money(it.price)}${rrpPct===null?'':`<div style="color:#8a8a94;font-size:10px;">${rrpPct>0?'+':''}${rrpPct.toFixed(0)}% vs RRP</div>`}</td>
                <td class="num">${it.cost!==undefined?money(it.cost):'—'}</td>
                <td class="num" style="color:${margin===null?'#e8e8ea':margin>0?'#4ade80':'#f87171'} !important;">${margin===null?'—':money(margin)}${marginPct===null?'':`<div style="color:#8a8a94;font-size:10px;">${marginPct.toFixed(0)}% margin</div>`}</td>
                <td class="num">${fmt(it.sold)}</td>
                <td class="num">${it.soldWorth!==undefined?money(it.soldWorth):'—'}</td>
                <td class="num" style="color:${out?'#f87171':'#e8e8ea'} !important;font-weight:${out?'700':'400'};">${fmt(it.inStock)}${it.onOrder?`<div style="color:#8a8a94;font-size:10px;">${fmt(it.onOrder)} on order</div>`:''}</td>
            </tr>`;
        }).join('') : '';
        const stockTable = stockRows ? `
            <div class="tcd-h">Stock &amp; sell-outs ${soldOut.length ? `<span class="tcd-flag bad">${soldOut.length} sold out</span>` : '<span class="tcd-flag ok">none sold out</span>'}</div>
            ${soldOut.length ? `<div class="tcd-note" style="margin-bottom:6px;color:#f89a9a;">Ran dry: ${escapeHTML(soldOut.map(i=>i.name).join(', '))} — any further demand that day was lost.</div>` : ''}
            <table class="tcd-tbl"><thead><tr><th>Item</th><th class="num">Sell price</th><th class="num">Cost</th><th class="num">Margin</th><th class="num">Sold</th><th class="num">Sold worth</th><th class="num">In stock</th></tr></thead>
            <tbody>${stockRows}</tbody></table>` : `<div class="tcd-note" style="margin-top:8px;">No stock data captured this day.</div>`;

        const empRows = (s.emp && s.emp.length) ? s.emp.slice().sort((a,b)=>b.total-a.total).map(e => {
            // find same employee in previous day for eff delta
            const pe = prev && prev.emp ? prev.emp.find(x => x.id === e.id) : null;
            return `<tr>
                <td>${escapeHTML(e.name)}</td>
                <td>${escapeHTML(e.position||'—')}</td>
                <td class="num" style="color:${effColor(e.total)} !important;">${e.total}${pe?metricArrow(e.total, pe.total, true):''}</td>
                <td class="num">${e.ws}${pe?metricArrow(e.ws, pe.ws, true):''}</td>
                <td class="num" style="color:${(e.mgmt||0)>0?'#f0c060':'#e8e8ea'} !important;">${e.mgmt||0}${pe&&pe.mgmt!==undefined?metricArrow(e.mgmt||0, pe.mgmt||0, true):''}</td>
                <td class="num">${e.settle===undefined?'—':`${e.settle}/10`}</td>
                <td class="num" style="color:${e.addiction<0?'#f87171':'#e8e8ea'} !important;">${e.addiction||0}</td>
                <td class="num" style="color:${e.inactivity<0?'#f87171':'#e8e8ea'} !important;">${e.inactivity||0}</td></tr>`;
        }).join('') : '';
        const empTable = empRows ? `
            <div class="tcd-h">Employee effectiveness snapshot</div>
            <table class="tcd-tbl"><thead><tr><th>Name</th><th>Position</th><th class="num">Eff</th><th class="num">WS</th><th class="num">Mgmt</th><th class="num">Settle</th><th class="num">Addict</th><th class="num">Inact</th></tr></thead>
            <tbody>${empRows}</tbody>
            <tfoot>${(() => {
                const list = s.emp || [];
                if (!list.length) return '';
                const sum = f => list.reduce((t, e) => t + (Number(f(e)) || 0), 0);
                const avg = f => list.length ? Math.round(sum(f) / list.length) : 0;
                return `<tr style="border-top:2px solid #34343c;">
                    <td style="font-weight:700;color:#f0a020;">Totals</td>
                    <td style="color:#8a8a94;">${list.length} employees</td>
                    <td class="num" style="font-weight:700;color:${effColor(avg(e=>e.total))} !important;">${fmt(sum(e=>e.total))}<div style="color:#8a8a94;font-size:10px;">avg ${avg(e=>e.total)}</div></td>
                    <td class="num">${fmt(sum(e=>e.ws))}<div style="color:#8a8a94;font-size:10px;">avg ${avg(e=>e.ws)}</div></td>
                    <td class="num" style="color:${sum(e=>e.mgmt)>0?'#f0c060':'#e8e8ea'} !important;">${fmt(sum(e=>e.mgmt))}</td>
                    <td class="num">${fmt(sum(e=>e.settle))}</td>
                    <td class="num" style="color:${sum(e=>e.addiction)<0?'#f87171':'#e8e8ea'} !important;font-weight:700;">${fmt(sum(e=>e.addiction))}</td>
                    <td class="num" style="color:${sum(e=>e.inactivity)<0?'#f87171':'#e8e8ea'} !important;font-weight:700;">${fmt(sum(e=>e.inactivity))}</td>
                </tr>`;
            })()}</tfoot></table>
            <div class="tcd-note" style="margin-top:4px;"><b>Mgmt</b> is the manager top-up, which only applies while an employee is short of a stat requirement — it shrinks as they train up and disappears once they qualify, so a falling value here is usually progress, not a loss.</div>` : '';

        // Group news by category, each as its own collapsible section so a busy day
        // can be scanned by type rather than as one long list.
        const newsItems = (s.news && s.news.length) ? s.news.map(classifyNews).sort((a,b)=>b.ts-a.ts) : [];
        const newsByKind = {};
        newsItems.forEach(n => { (newsByKind[n.kind] = newsByKind[n.kind] || []).push(n); });
        const KIND_ORDER = ['report', 'train', 'hire', 'leave', 'funds', 'rating', 'upgrade', 'other'];
        const newsLine = n => {
            const k = NEWS_KIND[n.kind] || NEWS_KIND.other;
            return `<div style="font-size:11px;line-height:1.6;border-bottom:1px solid #24242a;padding:4px 0;">
                <span style="color:#8a8a94;">${escapeHTML(n.ts ? new Date(n.ts*1000).toLocaleTimeString() : '')}</span>
                <span style="color:${k.color};margin-left:6px;">${escapeHTML(n.text)}</span></div>`;
        };
        const newsBlock = newsItems.length ? KIND_ORDER.filter(k => newsByKind[k] && newsByKind[k].length).map(k => {
            const cfg = NEWS_KIND[k] || NEWS_KIND.other;
            const list = newsByKind[k];
            return `<div class="tcd-h"><span style="color:${cfg.color};">${cfg.label}</span>
                        <span class="tcd-flag warn">${list.length}</span></div>
                    <div>${list.slice(0, 40).map(newsLine).join('')}</div>`;
        }).join('') : '';

        return `
                <div class="tcd-cards" style="grid-template-columns:1fr 1fr 1fr 1fr;">${cards}</div>
                <div class="tcd-h">Income &amp; expenses</div>
                <div class="tcd-cards" style="grid-template-columns:1fr 1fr;">${financeCards}</div>
                ${(() => {
                    const u = s.upgrades;
                    if (!u || typeof u !== 'object') return '';
                    const keys = Object.keys(u);
                    if (!keys.length) return '';
                    return `<div class="tcd-h">Upgrades</div>
                        <table class="tcd-tbl"><thead><tr><th>Upgrade</th><th>State</th></tr></thead><tbody>${
                        keys.map(k => `<tr><td>${escapeHTML(k.replace(/_/g,' '))}</td><td>${escapeHTML(String(u[k]))}</td></tr>`).join('')
                    }</tbody></table>`;
                })()}
                ${stockTable}
                ${empTable}
                ${newsBlock}
`;
    }

    // ---------------------------------------------------------------------
    // HISTORY BY WEEK (TCD 0.5.0). User, Dec 7 2026: "History tab is very hard to read with the different weekly
    // entries. Show a dropdown, with each week being an option, shown as "[Aug 1 - Aug 8] - $Weekly Profit".
    // From there, the daily entries also need to be displayed better ... Show examples of different designs for
    // each." One week at a time, picked from a dropdown (◀ ▶ step to the older / newer week); its seven days below;
    // tapping a day opens that day's full record (histDayDetailHTML - the same detail as before). Weeks run Monday
    // to Sunday; the profit in each option is the week's summed net profit ("so far" while the week is running).
    // Three layouts were shown as examples (A tiles + day rows, B week card + day calendar, C tiles + metrics grid);
    // the user chose A ("A would probably be best"), so B and C were removed.
    // ---------------------------------------------------------------------
    const histAddDays = (k, n) => new Date(Date.parse(k + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
    const histMD = k => new Date(k + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const histDM = k => new Date(k + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
    function histWeekLabel(h, wk) {
        const W = h['W' + wk] || buildWeekly(h, wk);
        const range = '[' + histMD(weekStartKeyFor(wk)) + ' - ' + histMD(wk) + ']';
        if (!W) return range + ' - no records';
        return range + ' - ' + money(W.profitSum) + (h['W' + wk] ? '' : ' (so far)');
    }
    function renderHistoryWeeks(body, h) {
        const dailyOnly = Object.keys(h).filter(k => !h[k].weekly).sort().reverse();
        const missing = missingDayKeys(h), missingSet = new Set(missing);
        // Weeks with a logged or missing day, plus any week that only has a stored weekly summary ('W<sunday>').
        const rollupWeeks = Object.keys(h).filter(k => k[0] === 'W' && h[k].weekly).map(k => k.slice(1));
        const weekKeys = [...new Set(dailyOnly.concat(missing).map(weekEndKeyFor).concat(rollupWeeks))].sort().reverse();
        if (!ui.histWeek || !weekKeys.includes(ui.histWeek)) ui.histWeek = weekKeys[0];
        const wk = ui.histWeek, startK = weekStartKeyFor(wk), wi = weekKeys.indexOf(wk);
        const days = [0, 1, 2, 3, 4, 5, 6].map(i => histAddDays(startK, i));
        const today = tornDayKey(Date.now());
        const present = days.filter(k => h[k] && !h[k].weekly);
        const W = h['W' + wk] || buildWeekly(h, wk) || {};
        const closed = !!h['W' + wk];
        if (ui.histDay && !days.includes(ui.histDay)) ui.histDay = null;
        const gaps = days.filter(k => missingSet.has(k)).length;
        const status = `<span class="tcd-flag ${closed ? 'ok' : 'warn'}">${closed ? 'complete' : 'in progress'}</span>
            <span class="tcd-flag ${present.length === 7 ? 'ok' : 'warn'}">${present.length}/7 days</span>${gaps ? `<span class="tcd-flag bad">${gaps} missing</span>` : ''}`;
        const picker = `<div class="tcd-wkpick">
                <button type="button" class="tcd-btn ghost" id="hw-prev" aria-label="Older week" ${wi < weekKeys.length - 1 ? '' : 'disabled'}>◀</button>
                <select class="tcd-select" id="hw-sel" aria-label="Week">${weekKeys.map(k => `<option value="${k}" ${k === wk ? 'selected' : ''}>${escapeHTML(histWeekLabel(h, k))}</option>`).join('')}</select>
                <button type="button" class="tcd-btn ghost" id="hw-next" aria-label="Newer week" ${wi > 0 ? '' : 'disabled'}>▶</button>
            </div>`;
        // TCD 0.6.0 WEEK vs LAST WEEK (user, Dec 7 2026, suggestion 2: "Yes"): profit, income, customers and
        // effectiveness tiles show the change against the previous week. Only weekdays recorded in BOTH weeks are
        // compared (both sides rebuilt from those days with buildWeekly), so a week in progress or a week with a
        // missing day is measured like for like. Money and customers as %, averages as points.
        const cmpKeys = present.filter(k => h[histAddDays(k, -7)] && !h[histAddDays(k, -7)].weekly);
        let cmpA = null, cmpB = null;
        if (cmpKeys.length) {
            const pick = keys => { const o = {}; keys.forEach(k => { o[k] = h[k]; }); return o; };
            cmpA = buildWeekly(pick(cmpKeys), wk);
            cmpB = buildWeekly(pick(cmpKeys.map(k => histAddDays(k, -7))), histAddDays(wk, -7));
        }
        const vsLast = (f, mode) => {
            if (!cmpA || !cmpB) return '';
            const a = Number(cmpA[f]), b = Number(cmpB[f]);
            if (isNaN(a) || isNaN(b) || a === b) return isNaN(a) || isNaN(b) ? '' : `<div class="tcd-vs">= last week</div>`;
            const up = a > b, col = up ? 'var(--ok)' : 'var(--bad)';
            const txt = mode === 'pts' ? Math.abs(a - b) + (Math.abs(a - b) === 1 ? ' pt' : ' pts') : (b !== 0 ? Math.abs(Math.round((a / b - 1) * 100)) + '%' : '');
            return `<div class="tcd-vs" style="color:${col} !important;">${up ? '▲' : '▼'} ${txt} vs last week</div>`;
        };
        const tiles = `<div class="tcd-cards tcd-wktiles">
                <div class="tcd-card"><div class="k">Net profit</div><div class="v ${(W.profitSum || 0) >= 0 ? 'good' : 'bad'}">${money(W.profitSum)}</div>${vsLast('profitSum')}</div>
                <div class="tcd-card"><div class="k">Weekly income (Torn)</div><div class="v amber">${money(W.weeklyIncome)}</div>${vsLast('weeklyIncome')}</div>
                <div class="tcd-card"><div class="k">Income summed</div><div class="v">${money(W.incomeSum)}</div>${vsLast('incomeSum')}</div>
                <div class="tcd-card"><div class="k">Wages</div><div class="v bad">${money(W.wagesSum)}</div></div>
                <div class="tcd-card"><div class="k">Advertising</div><div class="v bad">${money(W.adSum)}</div></div>
                <div class="tcd-card"><div class="k">Weekly customers</div><div class="v">${fmt(W.weeklyCustomers)}</div>${vsLast('weeklyCustomers')}</div>
                <div class="tcd-card"><div class="k">Avg popularity</div><div class="v">${W.popularity ?? '—'}</div></div>
                <div class="tcd-card"><div class="k">Avg efficiency</div><div class="v">${W.efficiency ?? '—'}</div></div>
                <div class="tcd-card"><div class="k">Avg effectiveness</div><div class="v" style="color:${effColor(W.avgEff)} !important;">${W.avgEff ?? '—'}</div>${vsLast('avgEff', 'pts')}</div>
            </div>${cmpA && cmpKeys.length < 7 ? `<div class="tcd-note" style="margin-top:4px;">Changes compare the ${cmpKeys.length} weekday${cmpKeys.length === 1 ? '' : 's'} recorded in both this week and last week.</div>` : ''}`;
        const prevOf = k => { const i = dailyOnly.indexOf(k); return i >= 0 ? h[dailyOnly[i + 1]] : null; };
        const ms = n => n === undefined || n === null || n === '' ? '—' : moneyShort(n);
        const dayState = k => h[k] && !h[k].weekly ? 'ok' : k > today ? 'future' : 'gap';

        // Week totals as tiles + one row per day (income and profit on the right, customers / pop / eff underneath)
        const top = picker + `<div class="tcd-wkflags" style="margin:6px 0 2px;">${status}</div>` + tiles;
        const list = `<div class="tcd-sh">Days <span style="text-transform:none;letter-spacing:0;font-weight:500;">· tap a day for its full record</span></div><div class="tcd-dlist">${days.slice().reverse().map(k => {
                const st = dayState(k), d = h[k], sel = k === ui.histDay ? ' sel' : '';
                if (st === 'future') return '';
                if (st === 'gap') return `<div class="tcd-drow gap"><div class="dd"><b>${weekdayOf(k)}</b> ${histDM(k)}</div><div class="ds">no record for this day</div></div>`;
                const pv = prevOf(k);
                return `<button type="button" class="tcd-drow${sel}" data-day="${k}">
                    <div class="dd"><b>${weekdayOf(k)}</b> ${histDM(k)}<div class="ds">${fmt(d.dailyCustomers)} customers · pop ${d.popularity ?? '—'} · eff <span style="color:${effColor(d.avgEff)} !important;">${d.avgEff ?? '—'}</span></div></div>
                    <div class="dv"><div>${money(d.dailyIncome)}${metricArrow(d.dailyIncome, pv && pv.dailyIncome, true)}</div>
                        <div class="${(d.netProfit || 0) >= 0 ? 'good' : 'bad'}">${(d.netProfit || 0) >= 0 ? '+' : ''}${money(d.netProfit)} profit</div></div>
                    <span class="cv">›</span></button>`;
            }).join('')}</div>`;
        // the selected day's full record
        let detail = '';
        if (ui.histDay && h[ui.histDay]) {
            const k = ui.histDay, s = h[k], i = dailyOnly.indexOf(k);
            const older = dailyOnly[i + 1], newer = dailyOnly[i - 1];
            detail = `<div class="tcd-dayhdr">
                    <button type="button" class="tcd-btn ghost" data-dgo="${older || ''}" ${older ? '' : 'disabled'} aria-label="Previous day">◀</button>
                    <div class="t"><b>${weekdayOf(k)} ${histDM(k)} ${k.slice(0, 4)}</b><span>${s.imported ? 'imported from Company Console · ' : ''}${s.reportTs ? 'report ' + TCT(s.reportTs * 1000) : 'recorded ' + TCT(s.ts)}</span></div>
                    <button type="button" class="tcd-btn ghost" data-dgo="${newer || ''}" ${newer ? '' : 'disabled'} aria-label="Next day">▶</button>
                    <button type="button" class="tcd-btn ghost" data-dgo="close" aria-label="Close the day">✕</button>
                </div>${histDayDetailHTML(h, dailyOnly, k)}`;
        }
        body.innerHTML = top + list + detail
            + histStockHTML(days)      // 0.9.0 B: the week's stock
            + trendChartsHTML(h, dailyOnly.slice().reverse())
            + `<div class="tcd-note" style="margin-top:10px;">${dailyOnly.length} day${dailyOnly.length === 1 ? '' : 's'} on record. The Hub records one entry per Torn day (read from 18:05 TCT); weeks run Monday → Sunday and Torn re-ranks companies on weekly income each Sunday.${missing.length ? ` ${missing.length} day${missing.length === 1 ? '' : 's'} have no record.` : ''}</div>
            <div class="tcd-row" style="margin-top:8px;"><button class="tcd-btn ghost" id="tcd-hist-export">Export JSON</button></div>`;
        const go = k => { ui.histWeek = k; ui.histDay = null; render(); };
        const sel = body.querySelector('#hw-sel'); if (sel) sel.addEventListener('change', () => go(sel.value));
        const pv = body.querySelector('#hw-prev'); if (pv) pv.addEventListener('click', () => { if (weekKeys[wi + 1]) go(weekKeys[wi + 1]); });
        const nx = body.querySelector('#hw-next'); if (nx) nx.addEventListener('click', () => { if (wi > 0) go(weekKeys[wi - 1]); });
        body.querySelectorAll('[data-day]').forEach(el => { if (el.dataset.day) el.addEventListener('click', () => { ui.histDay = ui.histDay === el.dataset.day ? null : el.dataset.day; render(); }); });
        body.querySelectorAll('[data-dgo]').forEach(b => b.addEventListener('click', () => {
            const t = b.dataset.dgo;
            if (t === 'close') ui.histDay = null; else if (t) { ui.histDay = t; ui.histWeek = weekEndKeyFor(t); }
            render();
        }));
        wireHistoryWeeks(body);
        wireHistoryButqty(body);
    }

    function wireHistoryWeeks(body) {
        // Trends window buttons (the old week-table collapse / Expand all / Collapse all wiring was removed with
        // that layout in 0.5.0).
        body.querySelectorAll('.trend-win').forEach(btn => btn.addEventListener('click', () => {
            store.set('trendDays', Number(btn.dataset.d) || 30); render();
        }));
    }

    function wireHistoryButqty(body) {
        const ex = body.querySelector('#tcd-hist-export');
        if (ex) ex.addEventListener('click', () => {
            try {
                const blob = new Blob([JSON.stringify(loadHistory(), null, 2)], { type: 'application/json' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a'); a.href = url; a.download = 'company-console-history.json';
                document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
            } catch (e) { alert('Export failed: ' + e.message); }
        });
        // TCD 0.4.0: "Clear history" removed (user, Dec 7 2026 - it only cleared this device's copy of the Hub's days,
        // which came straight back on the next refresh). Deleting stored days is in Settings.
    }

    // ---------- Settings ----------
    // A small dialog drawn inside the panel (works the same on desktop and Torn PDA; no browser pop-up).
    function panelDialog(html, borderColor) {
        const veil = document.createElement('div');
        veil.className = 'tcd-veil';
        veil.setAttribute('role', 'dialog'); veil.setAttribute('aria-modal', 'true');
        veil.innerHTML = `<div class="tcd-dlg" style="border-color:${borderColor || '#34343c'};">${html}</div>`;
        panelEl.appendChild(veil);
        const close = () => veil.remove();
        veil.addEventListener('click', e => { if (e.target === veil) close(); });
        return { el: veil.querySelector('.tcd-dlg'), close };
    }

    function wireSettingsAccount(body, c) {
        const cname = c ? c.name : 'your company';
        const after = async (msg) => { if (msg) setMsg(msg); _setData = null; await settingsLoadHubData(true).catch(() => {}); hubSyncHistory().catch(() => {}); render(); };
        const leave = () => { hubClearLocal(); state.error = 'NO_SESSION'; _setData = null; render(); };
        const pb = body.querySelector('#set-pull'); if (pb) pb.addEventListener('click', () => hubPullData(pb));
        wireLiveKey(body);   // 0.13.0
        // 0.8.0: switch between the player's own company and the companies shared with them
        const cs = body.querySelector('#set-company');
        if (cs) cs.addEventListener('change', () => { _setShowAll = false; hubSetView(Number(cs.value) || 0); });
        // 0.8.0: a shared viewer's log out - nothing of theirs is stored, so this just ends every session
        const ov = body.querySelector('#set-outv');
        if (ov) ov.addEventListener('click', async () => {
            ov.disabled = true;
            try { await hubApi('logout'); } catch (e) { /* signed out here either way */ }   // [Hub API call - TornCompanyDirector]
            leave(); state.signinMsg = 'Logged out.'; render();
        });
        const sa = body.querySelector('#set-showall'); if (sa) sa.addEventListener('click', () => { _setShowAll = !_setShowAll; render(); });
        body.querySelectorAll('.set-delday').forEach(b => b.addEventListener('click', async () => {
            const day = b.dataset.day;
            if (!confirm('Delete the stored record for ' + fmtDay(day) + '? This cannot be undone.')) return;
            b.disabled = true;
            try { const r = await hubApi('delete_day', { day }); await after(r.ok ? 'Deleted ' + fmtDay(day) + '.' : (r.error || 'Could not delete.')); }   // [Hub API call - TornCompanyDirector]
            catch (e) { b.disabled = false; alert('The Hub couldn\'t be reached (' + e.message + ').'); }
        }));
        const imp = body.querySelector('#set-import'); if (imp) imp.addEventListener('click', openImportDialog);
        const sy = body.querySelector('#set-sync');
        if (sy) sy.addEventListener('change', async () => {
            const want = sy.checked; sy.disabled = true;
            try { setMsg(await hubSyncSet(want)); }
            catch (e) { sy.checked = !want; setMsg(e.message === 'NO_SESSION' ? 'Signed out of the Hub.' : 'Sync couldn\'t be changed (' + e.message + ').'); }
            render();
        });
        const dl = body.querySelector('#set-download');
        if (dl) dl.addEventListener('click', async () => {
            dl.disabled = true; dl.textContent = 'Preparing…';
            try {
                // [Hub API call - TornCompanyDirector]
                const r = await hubApi('export');
                if (!r.ok) { alert(r.error || 'Could not download.'); return; }
                const a = document.createElement('a');
                a.href = URL.createObjectURL(new Blob([JSON.stringify(r, null, 1)], { type: 'application/json' }));
                a.download = 'torn-company-director-' + (c ? c.id : 'company') + '-' + new Date().toISOString().slice(0, 10) + '.json';
                document.body.appendChild(a); a.click(); a.remove();
                setTimeout(() => URL.revokeObjectURL(a.href), 5000);
            } catch (e) { alert('The Hub couldn\'t be reached (' + e.message + ').'); }
            finally { dl.disabled = false; dl.textContent = 'Download my data'; }
        });
        const da = body.querySelector('#set-delall');
        if (da) da.addEventListener('click', async () => {
            const n = _setData && _setData.d ? _setData.d.days.length : 0;
            if (!confirm('Delete all ' + n + ' stored days for ' + cname + '? This cannot be undone. You stay signed in and collection continues from the next run.')) return;
            da.disabled = true;
            try { const r = await hubApi('delete_data'); await after(r.ok ? 'All stored days deleted.' : (r.error || 'Could not delete.')); }   // [Hub API call - TornCompanyDirector]
            catch (e) { da.disabled = false; alert('The Hub couldn\'t be reached (' + e.message + ').'); }
        });
        // Logout - Continue Collection: only this device signs out; the key and the timer stay.
        const o1 = body.querySelector('#set-out1');
        if (o1) o1.addEventListener('click', async () => {
            o1.disabled = true;
            try { await hubApi('signout'); } catch (e) { /* signed out here either way */ }   // [Hub API call - TornCompanyDirector]
            leave(); state.signinMsg = 'Logged out of this device. Your key is still on the Hub and daily collection continues.'; render();
        });
        // Logout - Stop Collection: the Hub removes the key (collection stops, every device signed out); days kept.
        const o2 = body.querySelector('#set-out2');
        if (o2) o2.addEventListener('click', async () => {
            if (!confirm('Log out and stop collection? Your stored key is removed and the Hub stops recording your company. Your stored days are kept.')) return;
            o2.disabled = true;
            try {
                // [Hub API call - TornCompanyDirector]
                const r = await hubApi('logout');
                if (!r.ok) { o2.disabled = false; alert(r.error || 'Could not log out.'); return; }
                leave(); state.signinMsg = 'Logged out. Your stored key was removed and daily collection has stopped. Your stored days are kept.'; render();
            } catch (e) { o2.disabled = false; if (e.message === 'NO_SESSION') leave(); else alert('The Hub couldn\'t be reached (' + e.message + ').'); }
        });
        // Logout - Stop Collection & Delete Data: type DELETE first (same as the Hub page).
        const o3 = body.querySelector('#set-out3');
        if (o3) o3.addEventListener('click', () => {
            const n = _setData && _setData.d ? _setData.d.days.length : 0;
            const imported = _setData && _setData.d ? _setData.d.imported : 0;
            const dlg = panelDialog(`
                <div style="font-size:16px;font-weight:700;">Logout - Stop Collection &amp; Delete Data?</div>
                <div class="tcd-note" style="font-weight:700;color:#f89a9a !important;margin-top:10px;">Removed from the Hub</div>
                <ul class="tcd-dlg-list"><li>Your stored Torn API key</li>
                    <li>${n ? 'All ' + n + ' stored day' + (n === 1 ? '' : 's') : 'Any stored days'} for ${escapeHTML(cname)}${imported ? ', including the ' + imported + ' imported day' + (imported === 1 ? '' : 's') : ''}</li>
                    ${hubSyncOn() ? '<li>Your synced settings (position requirements, roster plan, wage rules)</li>' : ''}
                    <li>Daily collection for your company stops, and you are signed out on every device</li></ul>
                <div class="tcd-note" style="font-weight:700;margin-top:6px;">Not removed</div>
                <ul class="tcd-dlg-list"><li>The shared public list of companies of your type, which isn't tied to you</li>
                    <li>Your Company Console history and its cloud copy, so you could import again later</li></ul>
                <div class="tcd-note" style="color:#f0c060 !important;margin-top:6px;">This cannot be undone. Signing in again later starts a new history from that day.</div>
                <label class="tcd-note" style="display:block;margin-top:10px;">Type DELETE to confirm
                    <input class="tcd-input" id="dlg-del" autocomplete="off" style="width:100%;box-sizing:border-box;min-height:40px;margin-top:4px;"></label>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px;">
                    <button class="tcd-btn ghost" id="dlg-no" style="min-height:40px;">Cancel</button>
                    <button class="tcd-btn danger" id="dlg-yes" style="min-height:40px;background:#f87171 !important;color:#141418 !important;" disabled>Delete and log out</button>
                </div>`, '#f87171');
            const inp = dlg.el.querySelector('#dlg-del'), yes = dlg.el.querySelector('#dlg-yes');
            inp.addEventListener('input', () => { yes.disabled = inp.value.trim() !== 'DELETE'; });
            dlg.el.querySelector('#dlg-no').addEventListener('click', dlg.close);
            yes.addEventListener('click', async () => {
                yes.disabled = true;
                try {
                    // [Hub API call - TornCompanyDirector]
                    const r = await hubApi('logout_delete', { confirm: 'DELETE' });
                    if (!r.ok) { yes.disabled = false; alert(r.error || 'Could not delete.'); return; }
                    store.set('hubSyncOn', false);   // the Hub's copy of the synced settings went with the data
                    dlg.close(); leave(); state.signinMsg = 'Logged out. Your stored key and your company\'s stored days were deleted.'; render();
                } catch (e) { yes.disabled = false; if (e.message === 'NO_SESSION') { dlg.close(); leave(); } else alert('The Hub couldn\'t be reached (' + e.message + ').'); }
            });
            inp.focus();
        });
    }

    // IMPORT DIALOG (example approved on the canvas: "Import… — check before importing"). Step 1 picks the source,
    // step 2 shows what was found and what carries over, then sends it.
    function openImportDialog() {
        const dlg = panelDialog(`
            <div style="font-size:16px;font-weight:700;">Import Company Console history</div>
            <div class="tcd-note" style="font-weight:700;margin-top:10px;">1. Where is your history?</div>
            <label class="tcd-opt"><input type="radio" name="imp-src" value="cloud" checked><span><b>My Console cloud sync</b><br><span class="tcd-note">Reads the cloud copy the Console saved for your player ID. Works on any device, as long as the Console had sync turned on with History ticked.</span></span></label>
            <label class="tcd-opt"><input type="radio" name="imp-src" value="file"><span><b>An exported file</b><br><span class="tcd-note">Pick the JSON file from Console › History › Export JSON. Use this if sync was off.</span></span></label>
            <input type="file" id="imp-file" accept=".json,application/json" style="display:none;margin:6px 0;">
            <button class="tcd-btn" id="imp-check" style="width:100%;min-height:40px;margin-top:8px;">Check</button>
            <div id="imp-out"></div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px;">
                <button class="tcd-btn ghost" id="imp-cancel" style="min-height:40px;">Cancel</button>
                <button class="tcd-btn" id="imp-go" style="min-height:40px;background:#8ab4f8 !important;color:#141418 !important;" disabled>Import</button>
            </div>`, '#3a4a66');
        const el = dlg.el, out = el.querySelector('#imp-out'), go = el.querySelector('#imp-go'), file = el.querySelector('#imp-file');
        let prep = null;
        el.querySelectorAll('input[name="imp-src"]').forEach(r => r.addEventListener('change', () => { file.style.display = r.value === 'file' && r.checked ? 'block' : 'none'; prep = null; go.disabled = true; out.innerHTML = ''; }));
        el.querySelector('#imp-cancel').addEventListener('click', dlg.close);
        const ok = t => `<li>${t}</li>`;
        el.querySelector('#imp-check').addEventListener('click', async () => {
            out.innerHTML = '<div class="tcd-note" style="margin-top:8px;"><span class="tcd-spin"></span>Reading…</div>'; go.disabled = true;
            try {
                const src = el.querySelector('input[name="imp-src"]:checked').value;
                let map;
                if (src === 'cloud') map = await importReadCloud();
                else {
                    const f = file.files && file.files[0];
                    if (!f) throw new Error('Choose the exported file first.');
                    map = importReadFile(await f.text());
                }
                // what the Hub already holds (fresh list, not limited by this device's history cap)
                // [Hub API call - TornCompanyDirector]
                const list = await hubApi('history', { days: 800 });
                const onHub = {}; (list.days || []).forEach(x => { onHub[x.day] = 1; });
                prep = importPrepare(map, onHub);
                if (!prep.found) throw new Error('No daily records were found in it.');
                const range = prep.first ? fmtDate(Date.parse(prep.first + 'T12:00:00Z')).replace(/ \d{4}$/, '') + ' – ' + fmtDate(Date.parse(prep.last + 'T12:00:00Z')).replace(/ \d{4}$/, '') : '';
                out.innerHTML = `
                    <div class="tcd-note" style="font-weight:700;margin-top:10px;">2. Check before importing</div>
                    <div class="tcd-cards">
                        <div class="tcd-card"><div class="k">Found</div><div class="v">${prep.found} day${prep.found === 1 ? '' : 's'}</div><div class="k">${escapeHTML(range)}</div></div>
                        <div class="tcd-card"><div class="k">New to the Hub</div><div class="v good">${prep.add}</div></div>
                        <div class="tcd-card"><div class="k">Skipped</div><div class="v">${prep.skipped}</div><div class="k">already on Hub</div></div>
                    </div>
                    <div class="tcd-note" style="font-weight:700;color:#7ee0a0 !important;margin-top:8px;">Carried over for each day</div>
                    <ul class="tcd-dlg-list">${ok('Rating, daily and weekly income and customers, sales report')}${ok('Funds, popularity, efficiency, environment, advertising budget, total wages')}${ok('Each employee\'s position and effectiveness breakdown')}${ok('Stock, prices and amounts sold; company news (where the Console still had it)')}</ul>
                    <div class="tcd-note" style="font-weight:700;margin-top:4px;">Not in the Console's history</div>
                    <ul class="tcd-dlg-list">${ok('Each employee\'s wage and raw working stats (MAN / INT / END)')}${ok('Other companies\' figures, so past weeks don\'t count toward star thresholds')}</ul>
                    <div class="tcd-note" style="margin-top:4px;">Days the Hub already recorded are never overwritten. Imported days are tagged and can be deleted one by one. No API key is part of the Console's history, so none is sent.</div>`;
                go.textContent = prep.add ? 'Import ' + prep.add + ' day' + (prep.add === 1 ? '' : 's') : 'Nothing new to import';
                go.disabled = !prep.add;
            } catch (e) {
                out.innerHTML = `<div class="tcd-note" style="color:#f87171 !important;margin-top:8px;">${escapeHTML(e.message === 'NO_SESSION' ? 'Signed out of the Hub.' : e.message)}</div>`;
            }
        });
        go.addEventListener('click', async () => {
            if (!prep || !prep.add) return;
            go.disabled = true;
            try {
                const t = await importSend(prep.days, (n, total) => { go.textContent = 'Importing… ' + n + ' / ' + total; }, prep.skipped);
                dlg.close();
                setMsg('Imported ' + t.added + ' day' + (t.added === 1 ? '' : 's') + (t.skipped ? ', ' + t.skipped + ' skipped (already on the Hub)' : '') + '.');
                _setData = null; store.del('hubLastOk');
                await loadData(true);
                await settingsLoadHubData(true).catch(() => {});
                render();
            } catch (e) { go.disabled = false; go.textContent = 'Try again'; out.insertAdjacentHTML('beforeend', `<div class="tcd-note" style="color:#f87171 !important;margin-top:6px;">${escapeHTML(e.message)}</div>`); }
        });
    }

    // ---------------------------------------------------------------------
    // SETTINGS (TCD 0.1.0). Top: the Hub account (user, Dec 6 2026: "There needs to be a 'Logged in as' section that
    // shows your companies data that has been collected on the hub. This information needs to be able to be deleted,
    // as well as a logout button, and a 'logout and delete my data'."; the log-out options then became three, stacked
    // at the bottom with "Delete my company's data" - the same as the Hub's own page). Then this device's own
    // settings (debug log, storage). Bottom: "Data and log out".
    // ---------------------------------------------------------------------
    let _setData = null;      // the Hub's `data` answer for this Settings view: { at, d }
    // A short result line at the top of Settings (import done, day deleted…), shown for 20 seconds.
    function setMsg(t) { state.setMsg = { t, at: Date.now() }; }
    let _setShowAll = false;
    async function settingsLoadHubData(force) {
        if (!force && _setData && Date.now() - _setData.at < 120000) return _setData.d;
        // [Hub API call - TornCompanyDirector]
        const d = await hubApi('data');
        if (d.ok) _setData = { at: Date.now(), d };
        return d;
    }
    const fmtDay = k => new Date(k + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    const fmtDate = ms => ms ? new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—';
    const fmtSize = b => b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : b >= 1024 ? Math.round(b / 1024) + ' KB' : (b || 0) + ' bytes';
    const SRC_LABEL = { signin: 'first sign-in', timer: 'timer', retry: 'retry', pull: 'Update HUB', import: 'imported from Company Console' };
    // the next daily read: 18:05 TCT (0.7.0; it repeats every 5 minutes until Torn has processed the day)
    function nextRunInfo() {
        const n = new Date(), t = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate(), 18, 5, 0));
        if (t <= n) t.setUTCDate(t.getUTCDate() + 1);
        const m = Math.round((t - n) / 60000);
        return { inText: Math.floor(m / 60) + 'h ' + (m % 60) + 'm', at: fmtDate(t.getTime()).replace(/ \d{4}$/, '') + ', 18:05' };
    }

    // 0.13.0: the live refresh's key on this device (desktop; Torn PDA uses its own key)
    function liveKeyHTML() {
        if (pdaKey()) return '<div class="tcd-note" style="margin-top:6px;">Live refresh: Torn PDA\'s own key reads Torn on this device.</div>';
        const has = !!store.get('tornKey', '');
        return `<div style="margin-top:8px;border-top:1px solid #2a2a31;padding-top:8px;">
            <div style="font-weight:700;font-size:12.5px;margin-bottom:4px;">Live refresh key ${has ? '<span class="tcd-flag" style="background:#16301f;color:#6ee7a0 !important;">On this device</span>' : '<span class="tcd-flag" style="background:#33270f;color:#f0a020 !important;">Not set</span>'}</div>
            <div class="tcd-note" style="margin-bottom:6px;">The refresh button reads your company from Torn with this key (one call) and sends the reading to the Hub. The key stays on this device and is only sent to Torn.</div>
            ${has ? '<button class="tcd-btn ghost" id="tcd-lk-del">Remove the key from this device</button>'
                  : '<div class="tcd-row"><input class="tcd-input" id="tcd-lk-in" type="password" placeholder="Torn API key (16 characters)" maxlength="16" autocomplete="off" spellcheck="false" style="flex:1;min-height:38px;"><button class="tcd-btn" id="tcd-lk-save" style="min-height:38px;">Save</button></div><div class="tcd-note" id="tcd-lk-msg" style="min-height:14px;"></div>'}
        </div>`;
    }
    function wireLiveKey(body) {
        const del = body.querySelector('#tcd-lk-del'); if (del) del.addEventListener('click', () => { store.del('tornKey'); render(); });
        const sv = body.querySelector('#tcd-lk-save'), inp = body.querySelector('#tcd-lk-in'), msg = body.querySelector('#tcd-lk-msg');
        if (!sv || !inp) return;
        const go = () => { const k = String(inp.value || '').trim();
            if (!/^[A-Za-z0-9]{16}$/.test(k)) { if (msg) msg.innerHTML = '<span style="color:#f87171;">Torn API keys are exactly 16 letters and numbers.</span>'; return; }
            store.set('tornKey', k); inp.value = ''; state.liveMsg = ''; render(); };
        sv.addEventListener('click', go); inp.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
    }
    function renderSettings(body) {
        const signed = !!hubSession();
        const m = hubMe();
        const me = (m && m.me) || hubSelf();
        const V = hubViewing();   // 0.8.0: a shared company is open (read-only)
        const vc = V ? hubCompany() : null;
        const c = V ? { id: vc.id, name: vc.name } : me && me.company;
        const d = _setData && _setData.d;
        const tile = (k, v, cls, sub) => `<div class="tcd-card"><div class="k">${escapeHTML(k)}</div><div class="v ${cls || ''}">${escapeHTML(v)}</div>${sub ? `<div class="k">${escapeHTML(sub)}</div>` : ''}</div>`;
        let acct = '';
        if (!signed) {
            acct = signInHTML();
        } else {
            const keyTxt = !me ? '—' : me.key.state === 'ok' ? 'Working' : me.key.state === 'bad' ? 'Rejected by Torn' : 'Removed';
            const lvl = me ? ({ 1: 'Public', 2: 'Minimal', 3: 'Limited', 4: 'Full' })[me.key.level] || 'Unknown' : '—';
            const isDir = !!(me && me.director);   // 0.8.0: a shared viewer is not a director and has no stored key
            const nr = nextRunInfo(), on = V ? !(m && m.warning && (m.warning.kind === 'key' || m.warning.kind === 'level')) : me && me.key.state === 'ok';
            // 0.8.0: the companies this player can open - their own (directors) and every one shared with them
            const sharedList = hubShared();
            const coPick = sharedList.length ? `
            <div class="tcd-h" data-meta="${escapeAttr(sharedList.length + ' shared with you')}">Company</div>
            <div class="tcd-card" style="padding:10px;">
                <select class="tcd-select" id="set-company" style="width:100%;min-height:40px;" aria-label="Company to show">
                    ${hubOwnCo() ? `<option value="0" ${V ? '' : 'selected'}>${escapeHTML(me.company.name)} (yours)</option>` : ''}
                    ${sharedList.map(x => `<option value="${escapeAttr(x.company_id)}" ${V && Number(x.company_id) === HUB_VIEW ? 'selected' : ''}>${escapeHTML(x.company_name)} (shared by ${escapeHTML(x.owner_name || '?')})</option>`).join('')}
                </select>
                <div class="tcd-note" style="margin-top:6px;">A shared company is read-only: every tab shows its Hub data, nothing can be changed or downloaded. It stays shared until its director stops sharing it.</div>
            </div>` : '';
            const days = d && d.days ? d.days : null;
            const shown = days ? (_setShowAll ? days : days.slice(0, 5)) : [];
            const li = me && me.last_import;
            acct = `
            <div class="tcd-h" style="margin-top:0;" data-meta="${escapeAttr(me ? me.name : '')}">Logged in as</div>
            <div class="tcd-card" style="padding:10px;">
                <div style="display:flex;align-items:center;gap:8px;">
                    <div style="flex:1;min-width:0;"><div style="font-size:15px;font-weight:700;">${escapeHTML(me ? me.name : '—')} <span class="tcd-note">[${escapeHTML(me ? me.id : '')}]</span></div>
                    <div class="tcd-note" style="color:#c8c8d0 !important;">${escapeHTML(isDir && me.company ? me.company.name : 'Shared companies only')}</div></div>
                    ${isDir ? '<span class="tcd-flag" style="background:#3a2a10;color:#f0c060 !important;">Director</span>' : '<span class="tcd-flag" style="background:#16233a;color:#8ab4f8 !important;">Viewer</span>'}
                </div>
                ${isDir ? `<div class="tcd-cards tcd-cards3" style="margin-top:8px;">
                    ${tile('Signed in since', fmtDate(me && me.since))}
                    ${tile('Stored key', keyTxt, me && me.key.state === 'ok' ? 'good' : 'bad')}
                    ${tile('Key access', lvl)}
                </div>
                <div class="tcd-note" style="margin-top:6px;">Your key is stored encrypted on the Hub for its daily records and hourly backups. Log-out options are at the bottom of this tab.</div>
                ${liveKeyHTML()}` : `<div class="tcd-cards" style="margin-top:8px;">
                    ${tile('Signed in since', fmtDate(me && me.since))}
                    ${tile('Stored key', 'None', 'good', 'not stored')}
                </div>
                <div class="tcd-note" style="margin-top:6px;">Your key was used only to check who you are. It is not stored, and nothing is collected with it.</div>`}
            </div>
            ${coPick}

            <div class="tcd-h" data-meta="${escapeAttr(m && m.today_captured ? 'Collected ' + TCT(m.today_captured) : on ? 'Next run ' + nr.inText : 'Paused')}">Hub collection</div>
            <div class="tcd-note" style="margin-bottom:6px;">${V ? 'The Hub reads ' + escapeHTML(c.name) + ' with its director\'s key' : 'The Hub reads your company'} from 18:05 TCT every 5 minutes until Torn has processed the day (by 19:00), then keeps an hourly backup of ${V ? 'the' : 'your'} company (skipped when ${V ? 'the director\'s' : 'your'} script has sent a newer reading). A day's record stays as it was; changes show in the next one.${m && m.today_trains_left != null ? ' Trains left at the last reading: ' + m.today_trains_left + (m.today_staff_at ? ' (' + TCT(m.today_staff_at) + ')' : '') + '.' : ''}</div>
            <div class="tcd-cards tcd-cards3">
                ${tile("Today's record", m && m.today_captured ? 'Collected' : 'Not yet', m && m.today_captured ? 'good' : 'warn', m && m.today_captured ? TCT(m.today_captured) + (m.today_source && SRC_LABEL[m.today_source] ? ' · ' + SRC_LABEL[m.today_source] : '') : 'report day ' + (m ? m.day : ''))}
                ${tile('Last timed run', m && m.last_run ? (m.last_run.ok ? 'OK' : 'Had a problem') : 'None yet', m && m.last_run ? (m.last_run.ok ? 'good' : 'bad') : '', m && m.last_run ? fmtDate(m.last_run.at) + ', ' + TCT(m.last_run.at) : 'first run at 18:05 TCT')}
                ${tile('Next run', on ? nr.inText : 'Paused', on ? '' : 'bad', on ? nr.at : 'no usable key')}
            </div>
            <div class="tcd-row" style="margin-top:8px;gap:10px;align-items:center;flex-wrap:wrap;">
                <button class="tcd-btn ghost" id="set-pull" ${on ? '' : 'disabled'}>Update HUB</button>
                <div class="tcd-note" style="flex:1;min-width:180px;">${escapeHTML(state.pullMsg || (m && m.today_captured ? 'Today\'s record is stored; this has the Hub read ' + (V ? 'the' : 'your') + ' company from Torn now. Once a minute.' : 'Asks the Hub to read today\'s report from Torn now. Once a minute.') + (V ? ' Uses the director\'s stored key on the Hub.' : ''))}</div>
            </div>

            <div class="tcd-h" data-meta="${escapeAttr(d ? d.days.length + ' day' + (d.days.length === 1 ? '' : 's') + ' · ' + fmtSize(d.bytes) : '')}">${V ? escapeHTML(c.name) + '\'s data on the Hub' : 'Your company\'s data on the Hub'}</div>
            ${!d ? '<div class="tcd-note"><span class="tcd-spin"></span>Loading…</div>' : `
            <div class="tcd-cards">
                ${tile('Days recorded', String(days.length), 'accent', d.imported ? (days.length - d.imported) + ' collected · ' + d.imported + ' imported' : '')}
                ${tile('Stored size', fmtSize(d.bytes))}
                ${tile('First day', days.length ? fmtDate(Date.parse(days[days.length - 1].day + 'T12:00:00Z')) : '—')}
                ${tile('Latest day', days.length ? fmtDate(Date.parse(days[0].day + 'T12:00:00Z')) : '—')}
            </div>
            ${V ? '' : `<div class="tcd-card" style="margin-top:8px;padding:10px;border-color:#3a4a66;">
                <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#8ab4f8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:none"><path d="M12 3v12M7 10l5 5 5-5M4 19h16"></path></svg>
                    <div style="flex:1;min-width:160px;"><div style="font-weight:700;">Import Company Console history</div>
                    <div class="tcd-note">Copies the daily history you recorded with Torn Company Console onto the Hub, so History, Finance and Employee start with your past days.</div></div>
                    <button class="tcd-btn ghost" id="set-import" style="border-color:#8ab4f8;color:#8ab4f8 !important;">Import…</button>
                </div>
                ${li ? `<div class="tcd-note" style="margin-top:6px;">Last import: ${escapeHTML(fmtDate(li.at))}, ${escapeHTML(TCT(li.at))} · ${li.added} day${li.added === 1 ? '' : 's'} added, ${li.skipped} skipped (already on the Hub)${li.invalid ? ', ' + li.invalid + ' not usable' : ''}.</div>` : ''}
            </div>`}
            <div class="tcd-card" style="margin-top:8px;padding:10px;">
                <div style="font-weight:700;">Each day's record holds</div>
                <div class="tcd-note" style="color:#c8c8d0 !important;margin-top:4px;">Rating, daily and weekly income and customers · company funds, popularity, efficiency, environment and advertising budget · every employee's position, working stats, effectiveness and wage · stock, prices and amounts sold · applications and company news.</div>
                <div class="tcd-note" style="margin-top:4px;">${d.imported ? 'Imported days hold what the Company Console recorded: no per-employee wages or raw working stats. ' : ''}${V ? 'Read-only here: shared with you by ' + escapeHTML(vc.owner || 'its director') + '.' : 'Readable only by the director of ' + escapeHTML(c ? c.name : 'your company') + ' and the players they share it with (Hub › Account › Sharing).'}</div>
            </div>
            ${days.length ? `<div class="tcd-daylist" id="set-days">
                ${shown.map(x => `<div class="tcd-dl-row">
                    <div class="tcd-dl-main"><b>${escapeHTML(fmtDay(x.day))}</b>${x.source === 'import' ? '<span class="tcd-tag">Imported</span>' : ''}
                        <div class="tcd-dl-sub">${x.source === 'import' ? 'Company Console · ' + escapeHTML(TCT(x.captured)) : escapeHTML(fmtDate(x.captured) + ', ' + TCT(x.captured)) + (x.source && SRC_LABEL[x.source] ? ' · ' + escapeHTML(SRC_LABEL[x.source]) : '')}</div></div>
                    <span class="tcd-dl-size">${escapeHTML(fmtSize(x.bytes))}</span>
                    ${V ? '' : `<button class="tcd-btn ghost set-delday" data-day="${escapeAttr(x.day)}" aria-label="Delete the record for ${escapeAttr(fmtDay(x.day))}" title="Delete this day">✕</button>`}</div>`).join('')}
            </div>
            ${days.length > 5 ? `<div style="text-align:center;margin-top:6px;"><button class="tcd-btn ghost" id="set-showall">${_setShowAll ? 'Show fewer' : 'Show all ' + days.length + ' days'}</button></div>` : ''}` : '<div class="tcd-note" style="margin-top:8px;">Nothing stored yet.</div>'}

            <div class="tcd-h" data-meta="${escapeAttr(d && d.field && d.field.companies != null ? d.field.companies + ' companies' : '')}">Shared data</div>
            <div class="tcd-cards">
                ${tile('Companies of your type', d.field && d.field.companies !== null ? String(d.field.companies) : '—')}
                ${tile('Days captured', String(d.field ? d.field.days : 0))}
            </div>
            <div class="tcd-note" style="margin-top:6px;">The daily list of companies of your type is public Torn data. It is shared with other signed-in directors of the same company type and isn't tied to you, so it is not removed when you delete your data or log out.</div>`}

            <div class="tcd-h" data-meta="${V ? 'Shared' : hubSyncOn() ? 'On' : 'Off'}">Settings sync</div>
            ${V ? `<div class="tcd-card" style="padding:10px;"><div class="tcd-note">${escapeHTML(c.name)} uses ${escapeHTML(vc.owner || 'its director')}'s position requirements, roster plan and wage rules when they sync them to the Hub${store.get('hubSyncAt', 0) ? ' (last copied ' + escapeHTML(fmtDate(store.get('hubSyncAt', 0)) + ', ' + TCT(store.get('hubSyncAt', 0))) + ')' : ''}. Changes made here stay on this device and are replaced when they save new ones.</div></div>` : `<div class="tcd-card" style="padding:10px;">
                <label style="display:flex;gap:10px;align-items:flex-start;cursor:pointer;">
                    <input type="checkbox" id="set-sync" ${hubSyncOn() ? 'checked' : ''} style="margin-top:2px;flex:none;width:18px;height:18px;">
                    <span><b>Sync settings between devices</b><br>
                    <span class="tcd-note">Saves your position requirements, roster plan and wage rules on the Hub, so your other signed-in devices use the same ones. Turning it off removes the Hub's copy; each device keeps its own.</span></span>
                </label>
                ${hubSyncOn() ? `<div class="tcd-note" style="margin-top:6px;">On${store.get('hubSyncAt', 0) ? ' · last saved ' + escapeHTML(fmtDate(store.get('hubSyncAt', 0)) + ', ' + TCT(store.get('hubSyncAt', 0))) : ''}.</div>` : ''}
            </div>`}`;
        }

        const sm = state.setMsg && Date.now() - state.setMsg.at < 20000 ? `<div class="tcd-note" role="status" style="color:#4ade80 !important;margin-bottom:8px;">${escapeHTML(state.setMsg.t)}</div>` : '';
        body.innerHTML = sm + acct + `
            <div class="tcd-h">Debug</div>
            <div id="tcd-debug-out"></div>

            <div class="tcd-h">Storage on this device</div>
            <div class="tcd-note" style="margin-bottom:8px;">History isn't saved on this device: the Hub keeps every day, and each page reads them from the Hub when a tab needs them.</div>
            <div class="tcd-row" style="align-items:center;">
                <label class="tcd-note" style="flex:1;">History days read from the Hub<div style="color:#8a8a94;font-size:10px;">The newest days each page loads from the Hub. 0 = all. Default 120.</div></label>
                <input class="tcd-input" id="tcd-histdays" type="number" min="0" max="3650" value="${Number(settings.historyDays) >= 0 ? Number(settings.historyDays) : 120}" style="flex:0 0 90px;">
                <button class="tcd-btn ghost" id="tcd-histdays-save">Apply</button>
            </div>
            <div id="tcd-storage-out"></div>

            <div class="tcd-row" style="margin-top:14px;gap:8px;flex-wrap:wrap;">
                <button class="tcd-btn" id="tcd-set-save">Save settings</button>
                <button class="tcd-btn ghost" id="tcd-set-clearcache">Clear saved copy</button>
                <button class="tcd-btn danger" id="tcd-set-reset">Reset this device</button>
            </div>
            <div class="tcd-note" style="margin-top:10px;">Company Director v${escapeHTML(SCRIPT_VERSION)} · data from the Torn Company Director Hub.</div>
            ${signed && (V || !(me && me.director)) ? `
            <div class="tcd-h" style="margin-top:18px;">Log out</div>
            <div class="tcd-card" style="padding:10px;display:flex;flex-direction:column;gap:4px;" id="set-group">
                ${me && me.director ? `<button class="tcd-btn ghost set-act" id="set-out1">Logout - Continue Collection</button>
                <div class="tcd-note">Signs this device out. Your key stays on the Hub and your company's collection continues. Pick your own company above for the download, delete and other log-out options.</div>`
                : `<button class="tcd-btn ghost set-act" id="set-outv">Log out</button>
                <div class="tcd-note">Signs you out of the Hub on every device. No key or data of yours is stored, so there is nothing else to remove.</div>`}
            </div>` : signed ? `
            <div class="tcd-h" style="margin-top:18px;">Data and log out</div>
            <div class="tcd-card" style="padding:10px;display:flex;flex-direction:column;gap:4px;" id="set-group">
                <button class="tcd-btn ghost set-act" id="set-download" ${d && d.days.length ? '' : 'disabled'}>Download my data</button>
                <div class="tcd-note">Saves every stored day for ${escapeHTML(c ? c.name : 'your company')} as one JSON file on this device.${IS_PDA ? ' If Torn PDA doesn\'t save the file, download it from the Hub page in a browser: ' + escapeHTML(HUB_URL) : ''}</div>
                <button class="tcd-btn danger set-act" id="set-delall" style="margin-top:8px;" ${d && d.days.length ? '' : 'disabled'}>Delete my company's data</button>
                <div class="tcd-note">Deletes every stored day for ${escapeHTML(c ? c.name : 'your company')}, including imported days. You stay signed in and collection continues from the next run.</div>
                <button class="tcd-btn ghost set-act" id="set-out1" style="margin-top:8px;">Logout - Continue Collection</button>
                <div class="tcd-note">Signs this device out. Your key stays on the Hub and daily collection continues.</div>
                <button class="tcd-btn ghost set-act" id="set-out2" style="margin-top:8px;border-color:#f0a020;color:#f0a020 !important;">Logout - Stop Collection</button>
                <div class="tcd-note">Removes your stored key and signs you out everywhere, so daily collection stops. Your stored days are kept for when you sign in again.</div>
                <button class="tcd-btn danger set-act" id="set-out3" style="margin-top:8px;background:#f87171 !important;color:#141418 !important;">Logout - Stop Collection &amp; Delete Data</button>
                <div class="tcd-note">Removes your stored key, every stored day for ${escapeHTML(c ? c.name : 'your company')} and any synced settings, and signs you out everywhere. This cannot be undone.</div>
            </div>` : ''}`;

        if (!signed) wireSignIn(body);
        else {
            if (!d) settingsLoadHubData(false).then(() => { if (ui.tab === 'settings') render(); }).catch(e => logErr('settings data', e));
            wireSettingsAccount(body, c);
        }

        // debug / error log
        (function(){
            const box = body.querySelector('#tcd-debug-out'); if (!box) return;
            const errs = loadErrs();
            const hist = (typeof HIST_DIAG !== 'undefined' && HIST_DIAG) ? HIST_DIAG : null;
            const rows = errs.slice(0, 15).map(e => `<tr>
                <td style="white-space:nowrap;">${escapeHTML(new Date(e.at).toLocaleString())}</td>
                <td>${escapeHTML(e.where)}</td>
                <td style="white-space:normal;">${escapeHTML(e.msg)}${e.code?` <span class="tcd-flag warn">code ${e.code}</span>`:''}</td>
            </tr>`).join('');
            box.innerHTML = `
                <div class="tcd-note" style="margin-bottom:6px;">
                    Failures that would otherwise be silent are recorded here.
                    ${hist ? `History: ${hist.news} news entries, report ${hist.report ? 'found' : 'not found'} — ${escapeHTML(hist.reason || '')}.` : ''}
                </div>
                ${errs.length
                    ? `<table class="tcd-tbl"><thead><tr><th>When</th><th>Where</th><th>Error</th></tr></thead><tbody>${rows}</tbody></table>
                       <div class="tcd-note" style="margin-top:4px;">Showing the ${Math.min(15, errs.length)} most recent of ${errs.length}.</div>`
                    : '<div class="tcd-note" style="color:#4ade80;">No errors recorded.</div>'}
                <div class="tcd-row" style="margin-top:6px;gap:8px;">
                    <button class="tcd-btn ghost" id="dbg-copy">Copy log</button>
                    <button class="tcd-btn danger" id="dbg-clear">Clear log</button>
                </div>`;
            const c = box.querySelector('#dbg-copy');
            if (c) c.addEventListener('click', () => {
                const txt = errs.map(e => `${new Date(e.at).toISOString()} [${e.where}] ${e.msg}${e.code?' (code '+e.code+')':''}`).join('\n');
                try { navigator.clipboard.writeText(txt); c.textContent = 'Copied'; setTimeout(()=>{c.textContent='Copy log';}, 1500); }
                catch (err) { alert(txt || 'No errors.'); }
            });
            const cl = box.querySelector('#dbg-clear');
            if (cl) cl.addEventListener('click', () => { store.del('errLog'); render(); });
        })();

        // storage usage readout
        (function(){
            const box = body.querySelector('#tcd-storage-out'); if (!box) return;
            const keys = ['history','cache','v2companies','settings','rosterPlan','calib'];
            let total = 0; const parts = [];
            keys.forEach(k => {
                let bytes = 0;
                try { const v = store.get(k, null); if (v !== null) bytes = JSON.stringify(v).length; } catch (e) {}
                if (bytes) { total += bytes; parts.push({ k, bytes }); }
            });
            parts.sort((a,b)=>b.bytes-a.bytes);
            const kb = b => b >= 1048576 ? (b/1048576).toFixed(2)+' MB' : (b/1024).toFixed(1)+' KB';
            const h = store.get('history', {});
            const dayCount = Object.keys(h).filter(k => !h[k].weekly).length;
            box.innerHTML = `
                <div class="tcd-note" style="margin-bottom:6px;">Using <b>${kb(total)}</b> total${dayCount?` · ${dayCount} history day${dayCount===1?'':'s'} retained (cap ${historyMaxDays()===0?"unlimited":historyMaxDays()})`:''}. Stored in ${hasGM.set ? 'the userscript manager' : 'browser localStorage (~5 MB shared with Torn)'}.</div>
                <table class="tcd-tbl"><thead><tr><th>Key</th><th class="num">Size</th></tr></thead>
                <tbody>${parts.map(p=>`<tr><td>${escapeHTML(p.k)}</td><td class="num">${kb(p.bytes)}</td></tr>`).join('')}</tbody></table>
                <div class="tcd-note" style="margin-top:4px;">News detail is dropped from history entries older than 21 days, and days are capped at ${historyMaxDays()===0?'unlimited (no cap)':historyMaxDays()}.</div>`;
        })();

        // TCD 0.6.0: History without saving on this device
        const hho = body.querySelector('#tcd-histhub');
        if (hho) hho.addEventListener('change', () => {
            store.set('histHubOnly', hho.checked);
            if (hho.checked) {
                store.del('history'); store.del('hubHistMeta');      // the page keeps its in-memory copy (_histMem)
                setMsg('History is no longer saved on this device. It is fetched from the Hub when needed.');
                render();
            } else {
                _histMetaMem = null;
                setMsg('History will be saved on this device again.');
                hubSyncHistory().catch(err => logErr('history sync', err)).finally(() => render());
            }
        });
        const hd = body.querySelector('#tcd-histdays-save');
        if (hd) hd.addEventListener('click', () => {
            const v = Math.max(0, Math.min(3650, Number(body.querySelector('#tcd-histdays').value) || 0));
            settings.historyDays = v; saveSettings();
            // Apply the new cap immediately so the size readout reflects it.
            try {
                const h = loadHistory();
                const days = Object.keys(h).filter(k => !h[k].weekly).sort();
                if (v > 0) { while (days.length > v) delete h[days.shift()]; saveHistory(h); }
            } catch (e) {}
            render();
        });
        body.querySelector('#tcd-set-save').addEventListener('click', () => {
            saveSettings();
            render();
        });
        body.querySelector('#tcd-set-clearcache').addEventListener('click', () => { ['cache', 'history', 'hubHistMeta', 'hubLastOk'].forEach(k => store.del(k)); _histMem = null; _histAutoTried = false; state.data=null; state.fetchedAt=0; loadData(true); });
        body.querySelector('#tcd-set-reset').addEventListener('click', () => {
            // TCD: this device only - the Hub and its stored days are untouched (that is "Data and log out").
            if (!confirm('Reset Company Director on this device? This signs this device out and removes its settings, saved copy, positions and scout pool. Nothing on the Hub is changed.')) return;
            ['settings','cache','v2companies','history','trainCount','planPool','planPoolDay','planPoolSrc','histCollapsed','wageEffBasis','errLog','trendDays','hirePool','hirePoolRev','hireView','hireSort','hireAuto','hireFilters','hireTpl','hireMailFill','hireChatFill','secCollapsed','updState','updDismissed','hubSession','hubMe','hubHistMeta','hubLastOk','hubRefreshAt','rankings','rivals','compositions','rankFilters','wageRules','salaryPlan','hireSim','rosterPlan','rosterView','tabOrder','tab','collapsed','panelPos','panelSize','launcherPos'].forEach(store.del); location.reload();
        });
    }

    // reclamp on resize
    window.addEventListener('resize', () => {
        // v1.88.0: fallback for the narrow-layout flag where ResizeObserver is missing.
        if (typeof ResizeObserver !== 'function' && tcdSetNarrow()) render();
        [['panelPos', panelEl], ['launcherPos', launcherEl]].forEach(([key, el]) => {
            if (!el) return;
            const r = el.getBoundingClientRect();
            const c = clampSaved({ left: r.left, top: r.top }, el);
            if (c) { el.style.left = c.left + 'px'; el.style.top = c.top + 'px'; el.style.right = 'auto'; }
        });
    });

    function boot() {
        injectCSS();
        if (ui.collapsed) showLauncher(); else openPanel();
        try { watchEmployeesPage(); } catch (e) { logErr("employees page", e); }   // TCD 0.7.0 trains / stats from Torn's Employees tab
        setInterval(() => { try { liveTick(); } catch (e) { logErr('live tick', e); } }, 60 * 1000);   // 0.13.0: the 18:05 window reads (see LIVE REFRESH)
        // Deferred so it never competes with the first paint or the Torn API call.
        setTimeout(() => { checkForUpdate(false); }, 8000);
        // v1.86.0: the Hiring background collector — does nothing unless switched on.
        if (hireAutoOn()) hireAutoWatch();
        // v1.87.0: Hiring contact — fill a pending mail / chat message on Torn's compose
        // page or the player's profile (does nothing unless Mail / Chat was just pressed).
        hireMailFill(); hireChatFill();
        window.addEventListener('hashchange', hireMailFill);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
