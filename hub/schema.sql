-- Torn Company Director Hub - D1 schema. Applied on every deploy (IF NOT EXISTS, so it never drops data).
-- Columns are only ever ADDED: a new column goes in alter.sql as an "ALTER TABLE ... ADD COLUMN" line, which the
-- deploy runs one at a time and tolerates failing when the column already exists. Columns added that way so far:
--   company_day.source   where the day came from: signin | timer | retry | pull | import
--   users.pull_err, users.pull_err_at   the last failed company read (cleared by the next good one) - warning banner
--   users.last_import    JSON {at, added, skipped, invalid} of the last Company Console import
--   users.last_check     last Hiring check request (ms) - rate limit

-- One row per player who signed in. key_sealed = their Torn API key, AES-256-GCM encrypted with a key derived
-- from the TCD_SECRET worker secret (base64url of iv + ciphertext). The plain key is never stored or logged.
-- key_state: 'ok' | 'bad' (Torn refused it - the player has to sign in again) | 'none' (the player removed it).
CREATE TABLE IF NOT EXISTS users (
  pid          INTEGER PRIMARY KEY,
  name         TEXT,
  key_sealed   TEXT,
  key_state    TEXT NOT NULL DEFAULT 'ok',
  key_err      TEXT,
  key_level    INTEGER,            -- Torn access level at sign-in (1 public, 2 minimal, 3 limited, 4 full)
  company_id   INTEGER,
  company_name TEXT,
  company_type INTEGER,
  director     INTEGER NOT NULL DEFAULT 0,
  created      INTEGER,
  last_login   INTEGER,
  last_pull    INTEGER,            -- last successful own-company read (ms)
  last_manual  INTEGER             -- last "pull now" asked from the script (ms) - rate limit
);

-- A director's own company, one row per Torn report day (see hubDay() in worker.js). `data` is Torn's whole
-- answer for company/?selections=profile,detailed,employees,stock (JSON). The summary columns are copies, so
-- history lists and charts never have to open the JSON. PRIVATE: only players of that company can read it.
CREATE TABLE IF NOT EXISTS company_day (
  company_id       INTEGER NOT NULL,
  day              TEXT NOT NULL,          -- YYYY-MM-DD, the Torn report day
  captured         INTEGER NOT NULL,       -- ms
  by_pid           INTEGER,
  rating           INTEGER,
  weekly_income    INTEGER,
  daily_income     INTEGER,
  weekly_customers INTEGER,
  daily_customers  INTEGER,
  employees        INTEGER,
  data             TEXT,
  source           TEXT,                   -- see SOURCES in worker.js
  staff            TEXT,                   -- latest staff update: {at, trains_left, employees, trains} (see runStaff)
  staff_at         INTEGER,                -- ms of that update
  trains_left      INTEGER,                -- trains available at the capture / latest staff update
  summary          TEXT,                   -- the day's headline figures (worker.js summarize)
  PRIMARY KEY (company_id, day)
);

-- The whole field of one company type on one report day: every company Torn's company search returns for that
-- type (public data). SHARED: any signed-in player may read the field of their own company type.
CREATE TABLE IF NOT EXISTS field_day (
  type             INTEGER NOT NULL,
  day              TEXT NOT NULL,
  company_id       INTEGER NOT NULL,
  name             TEXT,
  rating           INTEGER,
  weekly_income    INTEGER,
  daily_income     INTEGER,
  weekly_customers INTEGER,
  daily_customers  INTEGER,
  hired            INTEGER,
  capacity         INTEGER,
  PRIMARY KEY (type, day, company_id)
);
CREATE INDEX IF NOT EXISTS field_day_rating ON field_day (type, day, rating);

-- One row per (type, day) capture: complete = 1 once every page was read. An incomplete capture is redone.
CREATE TABLE IF NOT EXISTS field_run (
  type      INTEGER NOT NULL,
  day       TEXT NOT NULL,
  captured  INTEGER,
  companies INTEGER,
  complete  INTEGER NOT NULL DEFAULT 0,
  by_pid    INTEGER,
  PRIMARY KEY (type, day)
);

-- What each timed run did (kept 60 days) - for "is the Hub collecting?" checks from the script.
CREATE TABLE IF NOT EXISTS run_log (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,
  at   INTEGER NOT NULL,
  kind TEXT NOT NULL,
  ok   INTEGER NOT NULL,
  note TEXT
);

-- Small cache of Torn reads made for the script on request (added Dec 6 2026): k = "ref:<type>" (torn/companies
-- reference for a company type, weekly) or "comp:<company id>" (a rival's position counts, daily). Public data only.
CREATE TABLE IF NOT EXISTS kv (
  k  TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  v  TEXT
);

-- Opt-in settings sync (added Dec 7 2026; user: "Yes, make this an opt-in setting."): one row per player who turned
-- "Sync settings between devices" on in the script - position requirements, roster plan and wage rules, as JSON.
-- Removed when they turn it off, and by "Logout - Stop Collection & Delete Data".
CREATE TABLE IF NOT EXISTS user_settings (
  pid     INTEGER PRIMARY KEY,
  updated INTEGER NOT NULL,     -- ms, set by the device that saved it (newest wins)
  data    TEXT NOT NULL
);

-- What each Hub read did for one company (the Hub page's Collection log); newest 120 kept per company.
CREATE TABLE IF NOT EXISTS collect_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id  INTEGER NOT NULL,
  at          INTEGER NOT NULL,
  kind        TEXT NOT NULL,                 -- daily | staff
  ok          INTEGER NOT NULL,
  note        TEXT
);
CREATE INDEX IF NOT EXISTS collect_log_company ON collect_log (company_id, id);

-- Dec 14 2026: a company shared with a player by its director (read-only, until revoked).
CREATE TABLE IF NOT EXISTS shares (
  company_id   INTEGER NOT NULL,
  viewer_pid   INTEGER NOT NULL,
  viewer_name  TEXT,
  owner_pid    INTEGER NOT NULL,
  created      INTEGER NOT NULL,
  last_view    INTEGER,
  PRIMARY KEY (company_id, viewer_pid)
);
CREATE INDEX IF NOT EXISTS shares_viewer ON shares (viewer_pid);

-- Dec 18 2026: EMPLOYEE VALUE WATCH (user: "when a secretary is eventually selected, I will select a single employee to
-- change roles. I want to measure what that change does to our overall production/sales/efficiency/etc." - then:
-- automatic once a secretary is in place, always ongoing, no fixed windows, other factors flagged not excluded, every
-- measurement, Hub only for now). Torn v2 company/employees (director, Limited key) gives each employee's `value`
-- (null without a secretary) with stats and the effectiveness breakdown.
-- emp_reading: one row per employee per reading, written only when something in it changed since that employee's last row.
CREATE TABLE IF NOT EXISTS emp_reading (
  company_id   INTEGER NOT NULL,
  emp_id       INTEGER NOT NULL,
  at           INTEGER NOT NULL,           -- ms, when the Hub read it
  name         TEXT,
  position     TEXT,
  value        INTEGER,                    -- the secretary's figure; NULL without a secretary
  wage         INTEGER,
  st_man       INTEGER, st_int INTEGER, st_end INTEGER,
  eff_total    INTEGER, eff_ws INTEGER, eff_settled INTEGER, eff_merits INTEGER, eff_mgmt INTEGER,
  eff_addict   INTEGER, eff_inact INTEGER, eff_book INTEGER, eff_edu INTEGER, eff_gender INTEGER,
  PRIMARY KEY (company_id, emp_id, at)
);
CREATE INDEX IF NOT EXISTS emp_reading_at ON emp_reading (company_id, at);
-- emp_event: what changed between two readings - move (position change), join, leave, secretary_on, secretary_off.
CREATE TABLE IF NOT EXISTS emp_event (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id  INTEGER NOT NULL,
  at          INTEGER NOT NULL,            -- the reading that showed it
  prev_at     INTEGER,                     -- the reading before it (the change happened between the two)
  kind        TEXT NOT NULL,
  emp_id      INTEGER,
  name        TEXT,
  from_pos    TEXT,
  to_pos      TEXT
);
CREATE INDEX IF NOT EXISTS emp_event_co ON emp_event (company_id, at);

-- Dec 19 2026: RANKINGS 18:00 BAND READS (user: "For companies within your band, (+/- 1star) I want the normal API
-- checks to pull the daily data at 18:00 TCT", then a toggle "Within Your Range" / "All" (all of your company type),
-- on/off per company on the Hub, Hub API key only, "Midnight snapshot can cover any data that was not pulled").
-- One row per company per report day read by the 18:xx company search; the midnight snapshot then verifies it
-- (snap_diff 0 = same as the snapshot, 1 = the snapshot differed and wins). Kept apart from field_day so a part-read
-- day can never be mixed into a full report day.
CREATE TABLE IF NOT EXISTS band_day (
  type        INTEGER NOT NULL,
  day         TEXT NOT NULL,
  company_id  INTEGER NOT NULL,
  name        TEXT,
  rating      INTEGER,
  weekly_income INTEGER, daily_income INTEGER, weekly_customers INTEGER, daily_customers INTEGER,
  hired       INTEGER, capacity INTEGER,
  read_at     INTEGER,                     -- ms, the read that showed it updated (or the 19:00 last try)
  status      TEXT,                        -- 'updated' | 'unconfirmed' (still the day before's figures at 19:00)
  snap_diff   INTEGER,                     -- NULL until the midnight snapshot for the day is saved
  PRIMARY KEY (type, day, company_id)
);

-- Dec 27 2026: RECRUITMENT (user: "For recruitment, there is an API call for the snapshot of all active users. Lets use
-- this for building lists of possible applicants." / "Filters: Unemployed/Employed, Level Range, Account Age Range.
-- Track contacted recruits. Hub only for now. Paid workers plan.").
-- recruit_pool: Torn's daily v2 user/snapshot (every active player), one row per player, updated by each new file.
-- day = the newest file the player was in (the list shows only players in the newest file); a player missing from
-- the files for RECRUIT_KEEP_DAYS is deleted. Players in federal jail are left out (they can't apply).
-- Dec 27 2026 (user: "Add filters: Checkboxes - Donator, Faction, Married." and "Recently Left a Company. This should
-- be anyone who's recently left their company within the past 7 days and is still unemployed (if selected)"):
-- spouse (married), and left_day / left_company - set when a new file shows the player out of the company they were
-- in on the file before (unemployed or at another company); the day is the file's day.
CREATE TABLE IF NOT EXISTS recruit_pool (
  id          INTEGER PRIMARY KEY,         -- Torn player id
  name        TEXT,
  level       INTEGER,
  signed_up   INTEGER,                     -- unix seconds (account age)
  company     INTEGER,                     -- employer company id; 0 / NULL = not in a company
  faction     INTEGER,                     -- faction id; 0 / NULL = none
  awards      INTEGER,
  donator     INTEGER,
  spouse      INTEGER,                     -- spouse's player id; 0 / NULL = not married
  left_day    TEXT,                        -- UTC day of the first file that showed them out of left_company
  left_company INTEGER,                    -- the company they left
  day         TEXT NOT NULL                -- the UTC day of the newest snapshot file the player was in
);
CREATE INDEX IF NOT EXISTS recruit_pool_level ON recruit_pool (level);
CREATE INDEX IF NOT EXISTS recruit_pool_signed ON recruit_pool (signed_up);
CREATE INDEX IF NOT EXISTS recruit_pool_company ON recruit_pool (company);
CREATE INDEX IF NOT EXISTS recruit_pool_day ON recruit_pool (day);
-- the Recruitment list shows each employed player's company (name, type, stars) from the newest company snapshot row
CREATE INDEX IF NOT EXISTS field_day_co ON field_day (company_id, day);
-- recruit_contact: players a company's director marked as contacted (kept when they leave the pool)
CREATE TABLE IF NOT EXISTS recruit_contact (
  company_id  INTEGER NOT NULL,
  player_id   INTEGER NOT NULL,
  name        TEXT,
  at          INTEGER NOT NULL,            -- ms
  by_pid      INTEGER,
  PRIMARY KEY (company_id, player_id)
);
-- faction_name (Dec 28 2026): faction id -> name from Torn's daily faction snapshot, for the Recruitment list; replaced by each new file
CREATE TABLE IF NOT EXISTS faction_name (
  id    INTEGER PRIMARY KEY,
  name  TEXT NOT NULL,
  day   TEXT NOT NULL                      -- the UTC day of the file it came from
);
-- recruit_check (Dec 28 2026): each company's last Recruitment "Check now" result per player (JSON), kept 14 days
CREATE TABLE IF NOT EXISTS recruit_check (
  company_id  INTEGER NOT NULL,
  player_id   INTEGER NOT NULL,
  at          INTEGER NOT NULL,            -- ms
  data        TEXT NOT NULL,
  PRIMARY KEY (company_id, player_id)
);
-- recruit_hide (Dec 28 2026): each signed-in player's own Recruitment hide list (independent per director), kept for good
CREATE TABLE IF NOT EXISTS recruit_hide (
  pid        INTEGER NOT NULL,             -- the director who hid them
  player_id  INTEGER NOT NULL,
  name       TEXT,
  at         INTEGER NOT NULL,
  PRIMARY KEY (pid, player_id)
);
