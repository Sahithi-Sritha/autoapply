-- Postgres schema for the AWS move, ported from the D1/SQLite one.
--
-- Deliberately a near-literal port rather than a redesign. The migration is already
-- changing the host, the runtime and the client library; changing the data model at
-- the same time would mean a failed cutover could not be told apart from a bad query.
--
-- Two conventions carried over on purpose:
--
--   * Timestamps stay BIGINT unix-milliseconds rather than becoming timestamptz. Every
--     value the browser sends is Date.now(), every reader does arithmetic on integers,
--     and converting would mean touching the worker, sync-jobs.js, stats.js and the
--     existing rows at the same moment. It is the boring choice and it keeps the export
--     a straight copy.
--   * Booleans stay 0/1 SMALLINT for `remote` and `active`, for the same reason: the
--     scraper emits integers and the SQL compares against integers.
--
-- Worth changing later, separately, once the move is proven.

CREATE TABLE IF NOT EXISTS jobs (
  job_id      TEXT PRIMARY KEY,
  company     TEXT NOT NULL,
  title       TEXT NOT NULL,
  city        TEXT,
  url         TEXT,
  ats         TEXT,              -- ashby | greenhouse | lever | null
  source      TEXT,              -- ats | board | click
  remote      SMALLINT NOT NULL DEFAULT 0,
  posted      TEXT,              -- ISO date as published by the source
  firms       TEXT,              -- JSON array of investor ids
  salary      TEXT,
  salary_min  DOUBLE PRECISION,
  salary_max  DOUBLE PRECISION,
  seniority   TEXT,
  staff_count INTEGER,
  size        TEXT,
  stage       TEXT,
  markets     TEXT,              -- JSON array
  domain      TEXT,
  first_seen  BIGINT NOT NULL,
  last_seen   BIGINT NOT NULL,
  active      SMALLINT NOT NULL DEFAULT 1,
  clicks      INTEGER NOT NULL DEFAULT 0
);

-- Only the indexes something actually queries. D1 carried idx_jobs_seniority and
-- idx_jobs_clicks, and nothing in the worker, the sync or stats.js reads either — but
-- every one of them was still written on all ~12,700 rows of every sync, which is most
-- of why the free-tier write cap kept being hit. An index that is never read is pure
-- write cost, so they do not come across.
CREATE INDEX IF NOT EXISTS idx_jobs_active  ON jobs (active, last_seen);
CREATE INDEX IF NOT EXISTS idx_jobs_company ON jobs (company);

CREATE TABLE IF NOT EXISTS users (
  user_id    TEXT PRIMARY KEY,
  name       TEXT,
  first_seen BIGINT NOT NULL,
  last_seen  BIGINT NOT NULL,
  country    TEXT,
  liked_at   BIGINT
);

CREATE TABLE IF NOT EXISTS clicks (
  id      BIGSERIAL PRIMARY KEY,   -- was INTEGER PRIMARY KEY AUTOINCREMENT
  job_id  TEXT NOT NULL,
  user_id TEXT,
  ts      BIGINT NOT NULL,
  page    TEXT,
  firm    TEXT,
  country TEXT
);
CREATE INDEX IF NOT EXISTS idx_clicks_job  ON clicks (job_id);
CREATE INDEX IF NOT EXISTS idx_clicks_ts   ON clicks (ts);
CREATE INDEX IF NOT EXISTS idx_clicks_user ON clicks (user_id);

CREATE TABLE IF NOT EXISTS filter_events (
  id      BIGSERIAL PRIMARY KEY,
  user_id TEXT,
  ts      BIGINT NOT NULL,
  action  TEXT NOT NULL,          -- save | apply
  name    TEXT,
  filters TEXT,                   -- JSON, capped at 2000 chars by the handler
  page    TEXT,
  firm    TEXT,
  country TEXT
);
CREATE INDEX IF NOT EXISTS idx_filter_events_ts     ON filter_events (ts);
CREATE INDEX IF NOT EXISTS idx_filter_events_action ON filter_events (action);
CREATE INDEX IF NOT EXISTS idx_filter_events_user   ON filter_events (user_id);

CREATE TABLE IF NOT EXISTS feedback (
  id         BIGSERIAL PRIMARY KEY,
  user_id    TEXT,
  name       TEXT,
  topic      TEXT NOT NULL,
  message    TEXT NOT NULL,
  contact    TEXT,
  page       TEXT,
  country    TEXT,
  ts         BIGINT NOT NULL,
  emailed_at BIGINT
);
CREATE INDEX IF NOT EXISTS idx_feedback_ts      ON feedback (ts);
CREATE INDEX IF NOT EXISTS idx_feedback_emailed ON feedback (emailed_at);

-- Résumés uploaded for matching, and the scores they got.
--
-- A résumé belongs to the visitor id the browser already carries (visitor.js); there
-- are no accounts, so that id is the only key, and every query is scoped by it. The
-- text is stored so a résumé uploaded once can be scored against any job later
-- without the browser sending it again — it never goes back to the browser.
CREATE TABLE IF NOT EXISTS resumes (
  id         TEXT PRIMARY KEY,          -- random, issued by the server
  visitor_id TEXT NOT NULL,
  label      TEXT NOT NULL,             -- what the visitor calls it; the file name at first
  file_name  TEXT,
  body       TEXT NOT NULL,             -- extracted text, capped by the handler
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_resumes_visitor ON resumes (visitor_id, created_at);

-- One stored assessment per résumé and job, so reopening a job shows the score it
-- already got instead of paying for it again. "Check again" overwrites it. Removing
-- a resume in the app marks it inactive; a physical database deletion cascades here.
CREATE TABLE IF NOT EXISTS resume_matches (
  resume_id  TEXT NOT NULL REFERENCES resumes (id) ON DELETE CASCADE,
  job_id     TEXT NOT NULL,
  score      SMALLINT NOT NULL,
  model      TEXT NOT NULL,
  rubric     TEXT NOT NULL,
  result     JSONB NOT NULL,            -- the full assessment from jev.js
  checked_at BIGINT NOT NULL,
  PRIMARY KEY (resume_id, job_id)
);

-- Google sign-in.
--
-- An account is one Google identity (its stable `sub`, never the email, which can
-- change). Everything the site recorded before sign-in is keyed by the browser's
-- visitor id; account_visitors links each browser an account has signed in from, so
-- clicks, filter events, feedback and the name in `users` belong to the account by
-- that join, without rewriting the rows. Résumés move to the account outright.
CREATE TABLE IF NOT EXISTS accounts (
  id            TEXT PRIMARY KEY,         -- random, issued by the server
  google_sub    TEXT NOT NULL UNIQUE,     -- the identity provider's stable user id (Supabase Auth)
  email         TEXT NOT NULL,
  name          TEXT,
  picture       TEXT,
  is_admin      BOOLEAN NOT NULL DEFAULT false, -- the first account is the site's owner: runs scrapes and auto-apply without the admin key
  created_at    BIGINT NOT NULL,
  last_login_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS account_visitors (
  visitor_id TEXT PRIMARY KEY,            -- a browser belongs to at most one account
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  linked_at  BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_account_visitors_account ON account_visitors (account_id);

-- Only a hash of the session token is stored, so a copy of this table cannot be used
-- to sign in as anyone.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_account ON sessions (account_id);

-- Résumés belong to an account once one exists; visitor_id records the browser they
-- were uploaded from.
ALTER TABLE resumes ADD COLUMN IF NOT EXISTS account_id TEXT REFERENCES accounts (id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_resumes_account ON resumes (account_id, created_at);

-- What used to live only in one browser, kept on the account so it follows the person
-- to any device: the jobs they opened (the "clicked" stamps) and their saved filters.
CREATE TABLE IF NOT EXISTS account_seen (
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  job_id     TEXT NOT NULL,
  ts         BIGINT NOT NULL,             -- when it was first opened
  PRIMARY KEY (account_id, job_id)
);

CREATE TABLE IF NOT EXISTS account_filters (
  account_id TEXT PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
  items      JSONB NOT NULL,              -- the saved-filter list, as presets.js keeps it
  updated_at BIGINT NOT NULL
);

-- A stored score is only current while the job description and the rubric it was made
-- with are unchanged; desc_hash records which description that was.
ALTER TABLE resume_matches ADD COLUMN IF NOT EXISTS desc_hash TEXT;

-- Saved jobs, as saved.js keeps them: [{ id, at, job: { title, company, city, url, posted } }].
-- The copy of each job lets a saved role that has since left the boards still show.
CREATE TABLE IF NOT EXISTS account_saved (
  account_id TEXT PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
  items      JSONB NOT NULL,
  updated_at BIGINT NOT NULL
);

-- One review per account and analysis version. A reanalysis starts unrated;
-- previous reviews retain the exact result they evaluated, without duplicating the full uploaded resume.
CREATE TABLE IF NOT EXISTS resume_match_feedback (
  account_id          TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  resume_id           TEXT NOT NULL REFERENCES resumes (id) ON DELETE CASCADE,
  job_id              TEXT NOT NULL,
  analysis_checked_at BIGINT NOT NULL,
  rating              TEXT NOT NULL CHECK (rating IN ('up', 'down')),
  result              JSONB NOT NULL,
  score               SMALLINT NOT NULL,
  model               TEXT NOT NULL,
  rubric              TEXT NOT NULL,
  desc_hash           TEXT,
  created_at          BIGINT NOT NULL,
  updated_at          BIGINT NOT NULL,
  PRIMARY KEY (account_id, resume_id, job_id, analysis_checked_at)
);

-- Paid résumé checks per account per day (UTC), and the feedback that unlocks more.
-- `used` counts only checks that called the model; stored scores are free. `bonus` is
-- the extra allowance granted for the day by giving feedback (see usage-store.cjs).
CREATE TABLE IF NOT EXISTS match_usage (
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  day        TEXT NOT NULL,             -- YYYY-MM-DD, UTC
  used       INTEGER NOT NULL DEFAULT 0,
  bonus      INTEGER NOT NULL DEFAULT 0,
  unlocks    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, day)
);

CREATE TABLE IF NOT EXISTS match_feedback (
  id         BIGSERIAL PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  rating     SMALLINT NOT NULL,         -- 1–5: how useful résumé matching has been
  message    TEXT NOT NULL,
  job_id     TEXT,                      -- the job open when it was given
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_match_feedback_ts ON match_feedback (created_at);

-- Deleting a résumé keeps the row: it is marked inactive and its label prefixed
-- "delete_", and every read in match-store.cjs skips it. Its scores and reviews stay
-- with it instead of being cascaded away. 0/1 like jobs.active.
ALTER TABLE resumes ADD COLUMN IF NOT EXISTS active SMALLINT NOT NULL DEFAULT 1;
ALTER TABLE resumes ADD COLUMN IF NOT EXISTS deleted_at BIGINT;

-- The original file each résumé was extracted from, as uploaded (file-store.cjs):
-- where it is kept, its type and its size. body stays the extracted text that matching
-- reads. Résumés uploaded before this have no file and leave these NULL.
ALTER TABLE resumes ADD COLUMN IF NOT EXISTS file_key TEXT;
ALTER TABLE resumes ADD COLUMN IF NOT EXISTS file_type TEXT;
ALTER TABLE resumes ADD COLUMN IF NOT EXISTS file_size INTEGER;

-- A visitor's original suggestion and the context at the time they submitted it.
CREATE TABLE IF NOT EXISTS company_suggestions (
  id UUID PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  company_name TEXT,
  submitted_url TEXT,
  notes TEXT,
  visitor_id TEXT NOT NULL,
  visitor_name TEXT,
  account_id TEXT REFERENCES accounts (id) ON DELETE SET NULL,
  country TEXT,
  page TEXT NOT NULL,
  firm TEXT,
  list_country TEXT,
  list_view TEXT,
  locale TEXT,
  timezone TEXT,
  user_agent TEXT
);
-- The original form required a name or a URL. The single-field form stores its
-- verbatim message in notes, alongside submissions made with the older form.
ALTER TABLE company_suggestions
  DROP CONSTRAINT IF EXISTS company_suggestions_check,
  ADD CONSTRAINT company_suggestions_check CHECK (
    company_name IS NOT NULL OR submitted_url IS NOT NULL OR NULLIF(btrim(notes), '') IS NOT NULL
  );
CREATE INDEX IF NOT EXISTS idx_company_suggestions_created ON company_suggestions (created_at DESC);

-- ============================================================
-- Auto-apply: per-job tailored resumes, applicant profiles, notifications.
-- ============================================================

-- What the person told the site about themselves, so the form filler can apply as
-- them without the details living in the repo (profile.yaml was single-user). One
-- row per account; auto_apply gates the scheduled runner, min_score gates each job.
CREATE TABLE IF NOT EXISTS apply_profiles (
  account_id    TEXT PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
  first_name    TEXT,
  last_name     TEXT,
  email         TEXT,
  phone         TEXT,
  linkedin_url  TEXT,
  portfolio_url TEXT,
  roles         JSONB NOT NULL DEFAULT '[]',   -- eligible role buckets, as profile.yaml keeps them
  level         TEXT,                          -- early | experienced | any
  auto_apply    BOOLEAN NOT NULL DEFAULT FALSE,
  min_score     SMALLINT NOT NULL DEFAULT 70,  -- apply at/above this fit score, notify below it
  updated_at    BIGINT NOT NULL
);

-- One tailored resume per (account, job, base resume): the account's own uploaded
-- resume with the posting's keywords woven into its existing lines — nothing else
-- changed. file_key points at the rendered PDF in the same private store the
-- original resumes use (file-store.cjs); body is the tailored text the model wrote.
CREATE TABLE IF NOT EXISTS tailored_resumes (
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  job_id     TEXT NOT NULL,
  resume_id  TEXT NOT NULL REFERENCES resumes (id) ON DELETE CASCADE,
  file_key   TEXT,
  body       TEXT NOT NULL,
  keywords   JSONB NOT NULL DEFAULT '[]',      -- every keyword that was woven in
  score      SMALLINT,                         -- the fit score the decision used
  decision   TEXT NOT NULL DEFAULT 'pending',  -- pending | applied | skipped | needs_review
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (account_id, job_id, resume_id)
);
CREATE INDEX IF NOT EXISTS idx_tailored_job ON tailored_resumes (job_id);

-- Anything the automation wants to tell the person about: a job skipped for fit (with
-- what to change), an application sent, a form that needs their answer. Read in the
-- dashboard; read_at marks it seen.
CREATE TABLE IF NOT EXISTS notifications (
  id         TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,                    -- fit_warning | applied | needs_review | info
  job_id     TEXT,
  job_url    TEXT,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  read_at    BIGINT,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notifications_account ON notifications (account_id, created_at DESC);

-- Tracked applications (both per-account and automated runner outcomes), including
-- stage progression (submitted -> oa -> screening -> interview -> offer / rejected),
-- rejection stage, match score, and tailored ATS keywords.
CREATE TABLE IF NOT EXISTS applications (
  account_id        TEXT NOT NULL,
  id                TEXT NOT NULL,
  job_id            TEXT,                   -- the site's job id, when the apply came from a posting on the site
  source            TEXT NOT NULL DEFAULT 'scraped', -- 'scraped' (found by the runner) or 'manual-link' (owner pasted a URL)
  url               TEXT NOT NULL,
  title             TEXT,
  company           TEXT,
  ats               TEXT,
  status            TEXT NOT NULL DEFAULT 'submitted',
  rejected_at_stage TEXT,
  match_score       SMALLINT,
  tailored_keywords JSONB NOT NULL DEFAULT '[]',
  note              TEXT,
  resume            TEXT,
  filled            JSONB NOT NULL DEFAULT '[]',
  questions         JSONB NOT NULL DEFAULT '[]',
  applied_at        BIGINT,
  updated_at        BIGINT NOT NULL,
  history           JSONB NOT NULL DEFAULT '[]',
  PRIMARY KEY (account_id, id)
);
CREATE INDEX IF NOT EXISTS idx_applications_updated ON applications (account_id, updated_at DESC);

-- Answers the owner typed in the dashboard for questions a form asked. The bot's
-- scheduled run merges these into its qa knowledge before it fills anything, so an
-- answer given in the browser is used by the next run without a repo commit.
CREATE TABLE IF NOT EXISTS apply_answers (
  question   TEXT PRIMARY KEY,
  answer     TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

-- The owner's standing rules for the runner: score threshold, role include/exclude
-- patterns, the experience ceiling, hard gates and the saved answers. One row per
-- owner account; the config is a single JSON document (shared/targeting.js shapes it).
CREATE TABLE IF NOT EXISTS targeting (
  account_id TEXT PRIMARY KEY,
  config     JSONB NOT NULL,
  updated_at BIGINT NOT NULL
);

-- Links the owner pasted by hand: the runner applies to these directly each cycle,
-- skipping the pre-score filter but still tailoring and using the saved answers.
-- Per-run outcome counts, written by the runner at the end of each 15-minute
-- cycle so the Audit page can show scraped / filtered / scored / applied per run
-- without parsing GitHub Actions logs.
CREATE TABLE IF NOT EXISTS run_stats (
  run_id  TEXT PRIMARY KEY,
  counts  JSONB NOT NULL,
  at      BIGINT NOT NULL
);

-- One row per distinct posting the pre-score filter dropped, so the Targeting
-- page can show "filtered before scoring (7d)" without reading runner logs.
CREATE TABLE IF NOT EXISTS targeting_drops (
  account_id TEXT NOT NULL,
  job_id     TEXT NOT NULL,
  reason     TEXT NOT NULL,
  at         BIGINT NOT NULL,
  PRIMARY KEY (account_id, job_id)
);

CREATE TABLE IF NOT EXISTS manual_links (
  account_id            TEXT NOT NULL,
  id                    TEXT NOT NULL,
  url                   TEXT NOT NULL,
  company               TEXT,
  role                  TEXT,
  note                  TEXT,
  status                TEXT NOT NULL DEFAULT 'queued', -- queued|applying|applied|needs-answer|failed
  added_at              BIGINT NOT NULL,
  last_attempt_at       BIGINT,
  result_application_id TEXT,
  PRIMARY KEY (account_id, id)
);

-- Web Push subscriptions for PWA mobile/desktop notifications.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint   TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  user_agent TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_push_account ON push_subscriptions (account_id);
