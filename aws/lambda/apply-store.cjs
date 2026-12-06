// Apply profiles, tailored resumes, and notifications, in Postgres (tables in
// aws/schema.sql). Shared by the dev server and the Lambda, like match-store.cjs.
//
// Every read and write is scoped by the account id the session resolved to — knowing
// a job id is not enough to read someone else's tailored resume or notifications.

const crypto = require("crypto");
const { Pool } = require("pg");
const appliedJobs = require("../../shared/applied");
const Targeting = require("../../shared/targeting");

const JOB_ID_RE = /^[\w.:-]{1,300}$/;
const MAX_KEYWORDS = 40;
const MAX_BODY = 60000;
const MAX_NOTIFICATIONS = 100;
const ROLES = ["ai", "robotics", "backend", "infra", "fullstack", "frontend", "data", "security", "mobile", "solutions", "qa", "swe"];
const LEVELS = ["early", "experienced", "any"];

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}
function checkAccount(accountId) {
  if (typeof accountId !== "string" || !accountId) throw fail(401, "Sign in first.");
  return accountId;
}
const checkJob = (id) => {
  if (typeof id !== "string" || !JOB_ID_RE.test(id)) throw fail(400, "A valid job is required.");
  return id;
};

const textOrNull = (v, limit) => (typeof v === "string" && v.trim() ? v.trim().slice(0, limit) : null);
const linkRow = (r) => ({
  id: r.id, url: r.url, company: r.company || "", role: r.role || "", note: r.note || "",
  status: r.status || "queued", addedAt: r.added_at ? new Date(Number(r.added_at)).toISOString() : null,
  lastAttemptAt: r.last_attempt_at ? new Date(Number(r.last_attempt_at)).toISOString() : null,
  resultApplicationId: r.result_application_id || null,
});

function poolFromEnv(env = process.env) {
  return new Pool({
    host: env.PGHOST || "localhost",
    port: Number(env.PGPORT || 5432),
    user: env.PGUSER || undefined,
    password: env.PGPASSWORD || undefined,
    database: env.PGDATABASE || "findjobs_dev",
    ssl: env.PGSSL === "on" ? { rejectUnauthorized: false } : false,
    max: 4,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 5000,
  });
}

function createStore(pool) {
  async function q(sql, params) {
    try {
      return await pool.query(sql, params);
    } catch (err) {
      if (err.status) throw err;
      throw fail(503, "Storage is unavailable right now. Please try again shortly.");
    }
  }
  const newId = (prefix) => prefix + crypto.randomBytes(12).toString("base64url");

  return {
    newId,

    // ---- apply profile ----------------------------------------------------
    async getProfile(accountId) {
      const { rows } = await q("SELECT * FROM apply_profiles WHERE account_id = $1", [checkAccount(accountId)]);
      if (!rows.length) return null;
      const r = rows[0];
      return {
        firstName: r.first_name, lastName: r.last_name, email: r.email, phone: r.phone,
        linkedinUrl: r.linkedin_url, portfolioUrl: r.portfolio_url,
        roles: Array.isArray(r.roles) ? r.roles : [], level: r.level,
        autoApply: !!r.auto_apply, minScore: Number(r.min_score) || 80,
        updatedAt: Number(r.updated_at),
      };
    },

    /** Validate and save. Fields not sent are left as they are (partial updates). */
    async putProfile(accountId, b) {
      const a = checkAccount(accountId);
      const prev = (await this.getProfile(a)) || {};
      const str = (v, n, prevValue) => {
        if (v === undefined) return prevValue || null;
        if (v === null || v === "") return null;
        if (typeof v !== "string") throw fail(400, "Profile fields must be text.");
        const t = v.trim();
        return t ? t.slice(0, n) : null;
      };
      const url = (v, prevValue) => {
        if (v === undefined) return prevValue || null;
        if (v === null || v === "") return null;
        if (typeof v !== "string") throw fail(400, "Profile links must be text.");
        const t = v.trim();
        if (!t) return null;
        if (!/^https?:\/\/\S+\.\S+/.test(t) || t.length > 300) throw fail(400, "Profile links must be http(s) URLs.");
        return t;
      };
      let roles = prev.roles || [];
      if (b?.roles !== undefined) {
        if (!Array.isArray(b.roles)) throw fail(400, "Roles must be a list.");
        roles = [...new Set(b.roles.map((r) => String(r).toLowerCase().trim()))].filter((r) => ROLES.includes(r));
      }
      let level = prev.level || null;
      if (b?.level !== undefined) {
        const lv = b.level === null ? null : String(b.level).toLowerCase().trim();
        if (lv && !LEVELS.includes(lv)) throw fail(400, `Level must be one of: ${LEVELS.join(", ")}.`);
        level = lv;
      }
      let autoApply = prev.autoApply || false;
      if (b?.auto_apply !== undefined) autoApply = !!b.auto_apply;
      let minScore = prev.minScore || 80;
      if (b?.min_score !== undefined) {
        const n = Number(b.min_score);
        if (!Number.isInteger(n) || n < 40 || n > 95) throw fail(400, "The minimum fit score must be between 40 and 95.");
        minScore = n;
      }
      const row = {
        first_name: str(b?.first_name, 80, prev.firstName),
        last_name: str(b?.last_name, 80, prev.lastName),
        email: str(b?.email, 200, prev.email),
        phone: str(b?.phone, 40, prev.phone),
        linkedin_url: url(b?.linkedin_url, prev.linkedinUrl),
        portfolio_url: url(b?.portfolio_url, prev.portfolioUrl),
        roles: JSON.stringify(roles),
        level,
        auto_apply: autoApply,
        min_score: minScore,
      };
      if (row.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email)) throw fail(400, "That email address does not look right.");
      await q(
        `INSERT INTO apply_profiles (account_id, first_name, last_name, email, phone, linkedin_url, portfolio_url, roles, level, auto_apply, min_score, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (account_id) DO UPDATE SET first_name=$2, last_name=$3, email=$4, phone=$5,
           linkedin_url=$6, portfolio_url=$7, roles=$8, level=$9, auto_apply=$10, min_score=$11, updated_at=$12`,
        [a, row.first_name, row.last_name, row.email, row.phone, row.linkedin_url, row.portfolio_url,
         row.roles, row.level, row.auto_apply, row.min_score, Date.now()]
      );
      return this.getProfile(a);
    },

    // ---- tailored resumes -------------------------------------------------
    async getTailored(accountId, jobId, resumeId) {
      const { rows } = await q(
        "SELECT * FROM tailored_resumes WHERE account_id = $1 AND job_id = $2 AND resume_id = $3",
        [checkAccount(accountId), checkJob(jobId), String(resumeId)]
      );
      if (!rows.length) return null;
      const r = rows[0];
      return {
        jobId: r.job_id, resumeId: r.resume_id, fileKey: r.file_key,
        body: r.body, keywords: Array.isArray(r.keywords) ? r.keywords : [],
        score: r.score == null ? null : Number(r.score), decision: r.decision,
        createdAt: Number(r.created_at), updatedAt: Number(r.updated_at),
      };
    },

    async putTailored(accountId, { jobId, resumeId, body, keywords, score, decision, fileKey }) {
      const a = checkAccount(accountId);
      checkJob(jobId);
      if (typeof body !== "string" || body.trim().length < 100) throw fail(400, "The tailored resume text is too short to keep.");
      const kw = (Array.isArray(keywords) ? keywords : []).map((w) => String(w).slice(0, 60)).slice(0, MAX_KEYWORDS);
      const now = Date.now();
      await q(
        `INSERT INTO tailored_resumes (account_id, job_id, resume_id, file_key, body, keywords, score, decision, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)
         ON CONFLICT (account_id, job_id, resume_id) DO UPDATE SET
           file_key=EXCLUDED.file_key, body=EXCLUDED.body, keywords=EXCLUDED.keywords,
           score=EXCLUDED.score, decision=EXCLUDED.decision, updated_at=EXCLUDED.updated_at`,
        [a, jobId, String(resumeId), fileKey || null, body.trim().slice(0, MAX_BODY), JSON.stringify(kw),
         Number.isFinite(Number(score)) ? Math.round(Number(score)) : null,
         ["pending", "applied", "skipped", "needs_review"].includes(decision) ? decision : "pending", now]
      );
      return this.getTailored(a, jobId, resumeId);
    },

    async setDecision(accountId, jobId, resumeId, decision) {
      if (!["pending", "applied", "skipped", "needs_review"].includes(decision)) throw fail(400, "Unknown decision.");
      const { rows } = await q(
        "UPDATE tailored_resumes SET decision = $4, updated_at = $5 WHERE account_id = $1 AND job_id = $2 AND resume_id = $3 RETURNING id",
        [checkAccount(accountId), checkJob(jobId), String(resumeId), decision, Date.now()]
      );
      if (!rows.length) throw fail(404, "No tailored resume for that job yet.");
      return { ok: true };
    },

    /** The file-store key for a tailored PDF, so the caller can read or delete it. */
    tailoredKey: (accountId, jobId, resumeId) => `resumes/${checkAccount(accountId)}/tailored/${checkJob(jobId)}-${String(resumeId)}.pdf`,

    // ---- notifications ----------------------------------------------------
    async notify(accountId, { kind, jobId, jobUrl, title, body }) {
      const a = checkAccount(accountId);
      if (!["fit_warning", "applied", "needs_review", "info"].includes(kind)) throw fail(400, "Unknown notification kind.");
      if (typeof title !== "string" || !title.trim()) throw fail(400, "A notification needs a title.");
      if (typeof body !== "string" || !body.trim()) throw fail(400, "A notification needs a body.");
      const id = newId("n_");
      await q(
        `INSERT INTO notifications (id, account_id, kind, job_id, job_url, title, body, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [id, a, kind, jobId ? checkJob(jobId) : null,
         typeof jobUrl === "string" && /^https?:\/\//.test(jobUrl) ? jobUrl.slice(0, 2048) : null,
         title.trim().slice(0, 300), body.trim().slice(0, 4000), Date.now()]
      );
      // Keep the box small: drop the oldest read rows past the cap.
      await q(
        `DELETE FROM notifications WHERE account_id = $1 AND id NOT IN (
           SELECT id FROM notifications WHERE account_id = $1 ORDER BY created_at DESC LIMIT $2)`,
        [a, MAX_NOTIFICATIONS]
      );
      return { id };
    },

    async listNotifications(accountId, { unreadOnly } = {}) {
      const { rows } = await q(
        `SELECT id, kind, job_id, job_url, title, body, read_at, created_at FROM notifications
          WHERE account_id = $1 ${unreadOnly ? "AND read_at IS NULL" : ""}
          ORDER BY created_at DESC LIMIT 100`,
        [checkAccount(accountId)]
      );
      return rows.map((r) => ({
        id: r.id, kind: r.kind, jobId: r.job_id, jobUrl: r.job_url,
        title: r.title, body: r.body, read: r.read_at != null,
        createdAt: Number(r.created_at),
      }));
    },

    async markRead(accountId, ids) {
      const a = checkAccount(accountId);
      const list = (Array.isArray(ids) ? ids : []).filter((id) => typeof id === "string" && id.length <= 40).slice(0, 100);
      if (!list.length) return { ok: true, marked: 0 };
      const { rowCount } = await q(
        `UPDATE notifications SET read_at = $3 WHERE account_id = $1 AND read_at IS NULL AND id = ANY($2)`,
        [a, list, Date.now()]
      );
      return { ok: true, marked: rowCount };
    },

    // ---- tracked applications ---------------------------------------------
    async resolveRunnerAccountId() {
      const prof = await q(
        `SELECT account_id FROM apply_profiles ORDER BY auto_apply DESC, updated_at DESC LIMIT 1`
      );
      if (prof.rows[0]?.account_id) return prof.rows[0].account_id;
      const acc = await q(`SELECT id FROM accounts ORDER BY last_login_at DESC LIMIT 1`);
      return acc.rows[0]?.id || "owner";
    },

    async listApplications(accountId, { limit = 500 } = {}) {
      const a = checkAccount(accountId);
      const { rows } = await q(
        `SELECT * FROM applications WHERE account_id = $1 OR account_id = 'owner' ORDER BY updated_at DESC LIMIT ${Math.max(1, Math.min(500, Number(limit) || 500))}`,
        [a]
      );
      const mapped = rows.map((r) => ({
        id: r.id,
        url: r.url,
        jobId: r.job_id || null,
        source: r.source === "manual-link" ? "manual-link" : "scraped",
        title: r.title || "",
        company: r.company || "",
        ats: r.ats || null,
        status: r.status || "submitted",
        rejectedAtStage: r.rejected_at_stage || null,
        matchScore: r.match_score == null ? null : Number(r.match_score),
        tailoredKeywords: Array.isArray(r.tailored_keywords) ? r.tailored_keywords : [],
        note: r.note || "",
        resume: r.resume || "",
        filled: Array.isArray(r.filled) ? r.filled : [],
        questions: Array.isArray(r.questions) ? r.questions : [],
        appliedAt: r.applied_at ? new Date(Number(r.applied_at)).toISOString() : null,
        updatedAt: new Date(Number(r.updated_at)).toISOString(),
        history: Array.isArray(r.history) ? r.history : [],
      }));
      // Deduplicate by id, preferring the account's own row over 'owner' fallback.
      const byId = new Map();
      for (let i = 0; i < rows.length; i++) {
        const id = mapped[i].id;
        if (!byId.has(id) || rows[i].account_id === a) byId.set(id, mapped[i]);
      }
      return appliedJobs.sort([...byId.values()]);
    },

    async upsertApplication(accountId, input) {
      const a = checkAccount(accountId);
      const url = appliedJobs.cleanUrl(input?.url) || String(input?.url || "").trim();
      if (!/^https?:\/\//i.test(url)) throw fail(400, "A posting URL is required.");
      const current = await this.listApplications(a);
      const res = appliedJobs.upsert(current, { ...input, url }, Date.now());
      const rec = res.record;
      await q(
        `INSERT INTO applications (
           account_id, id, job_id, source, url, title, company, ats, status, rejected_at_stage,
           match_score, tailored_keywords, note, resume, filled, questions,
           applied_at, updated_at, history
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
         ON CONFLICT (account_id, id) DO UPDATE SET
           url=EXCLUDED.url, job_id=COALESCE(EXCLUDED.job_id, applications.job_id),
           source=EXCLUDED.source,
           title=EXCLUDED.title, company=EXCLUDED.company, ats=EXCLUDED.ats,
           status=EXCLUDED.status, rejected_at_stage=EXCLUDED.rejected_at_stage,
           match_score=EXCLUDED.match_score, tailored_keywords=EXCLUDED.tailored_keywords,
           note=EXCLUDED.note, resume=EXCLUDED.resume, filled=EXCLUDED.filled,
           questions=EXCLUDED.questions, applied_at=EXCLUDED.applied_at,
           updated_at=EXCLUDED.updated_at, history=EXCLUDED.history`,
        [
          a, rec.id, rec.jobId || null, rec.source || "scraped", rec.url, rec.title || null, rec.company || null, rec.ats || null,
          rec.status, rec.rejectedAtStage || null, rec.matchScore, JSON.stringify(rec.tailoredKeywords || []),
          rec.note || null, rec.resume || null, JSON.stringify(rec.filled || []),
          JSON.stringify(rec.questions || []),
          rec.appliedAt ? Date.parse(rec.appliedAt) : null,
          Date.parse(rec.updatedAt) || Date.now(),
          JSON.stringify(rec.history || []),
        ]
      );
      const nextList = await this.listApplications(a);
      return { record: rec, list: nextList, summary: appliedJobs.summary(nextList) };
    },

    // ---- dashboard answers -------------------------------------------------
    // What the owner typed in the dashboard for questions a form asked. The table is
    // global on purpose: the bot runs under one identity, and the scheduled workflow
    // merges these into its qa knowledge at the start of every run.
    async putAnswers(list) {
      const entries = (Array.isArray(list) ? list : [])
        .map((a) => ({ question: String(a?.question || "").trim(), answer: String(a?.answer || "").trim() }))
        .filter((a) => a.question && a.answer)
        .slice(0, 50);
      if (!entries.length) throw fail(400, "An answer needs its question.");
      let saved = 0;
      for (const { question, answer } of entries) {
        const existing = await q("SELECT answer FROM apply_answers WHERE question = $1", [question]);
        if (existing.rows.length && existing.rows[0].answer === answer) continue;
        await q(
          `INSERT INTO apply_answers (question, answer, created_at, updated_at) VALUES ($1,$2,$3,$3)
           ON CONFLICT (question) DO UPDATE SET answer = EXCLUDED.answer, updated_at = EXCLUDED.updated_at`,
          [question, answer, Date.now()],
        );
        saved++;
      }
      return { saved };
    },

    async listAnswers() {
      const { rows } = await q("SELECT question, answer FROM apply_answers ORDER BY updated_at DESC LIMIT 500");
      return rows.map((r) => ({ question: r.question, answer: r.answer }));
    },

    /** Accounts allowed to act for the owner without the admin key. */
    async listOwnerAccountIds() {
      const { rows } = await q("SELECT id FROM accounts WHERE is_admin");
      return rows.map((r) => r.id);
    },

    // ---- targeting (the owner's standing rules; shared/targeting.js shapes it) ----
    async getTargeting(accountId) {
      const a = checkAccount(accountId);
      const { rows } = await q("SELECT config FROM targeting WHERE account_id = $1", [a]);
      return Targeting.normalizeTargeting(rows.length ? rows[0].config : null);
    },

    async putTargeting(accountId, config) {
      const a = checkAccount(accountId);
      const clean = Targeting.normalizeTargeting(config);
      await q(
        "INSERT INTO targeting (account_id, config, updated_at) VALUES ($1,$2,$3)\n         ON CONFLICT (account_id) DO UPDATE SET config = EXCLUDED.config, updated_at = EXCLUDED.updated_at",
        [a, JSON.stringify(clean), Date.now()],
      );
      return clean;
    },

    // ---- manual links (owner-pasted URLs the runner applies to directly) -----------
    async listLinks(accountId) {
      const a = checkAccount(accountId);
      const { rows } = await q(
        "SELECT id, url, company, role, note, status, added_at, last_attempt_at, result_application_id\n         FROM manual_links WHERE account_id = $1 ORDER BY added_at DESC LIMIT 200", [a]);
      return rows.map(linkRow);
    },

    async createLink(accountId, input) {
      const a = checkAccount(accountId);
      const url = appliedJobs.cleanUrl(input?.url) || String(input?.url || "").trim();
      if (!/^https?:\/\//i.test(url)) throw fail(400, "A posting URL is required.");
      const id = newId("l_");
      await q(
        "INSERT INTO manual_links (account_id, id, url, company, role, note, status, added_at)\n         VALUES ($1,$2,$3,$4,$5,$6,'queued',$7)",
        [a, id, url, textOrNull(input?.company, 200), textOrNull(input?.role, 300), textOrNull(input?.note, 2000), Date.now()],
      );
      return (await this.listLinks(a)).find((l) => l.id === id);
    },

    async deleteLink(accountId, id) {
      const a = checkAccount(accountId);
      const { rowCount } = await q("DELETE FROM manual_links WHERE account_id = $1 AND id = $2", [a, String(id || "")]);
      if (!rowCount) throw fail(404, "No such link.");
      return { ok: true };
    },

    /** Every owner link still waiting for the runner, across all owner accounts. */
    async listQueuedLinks() {
      const { rows } = await q(
        "SELECT l.id, l.account_id, l.url, l.company, l.role, l.note FROM manual_links l\n         JOIN accounts acc ON acc.id = l.account_id AND acc.is_admin\n         WHERE l.status = 'queued' ORDER BY l.added_at ASC LIMIT 20");
      return rows.map((r) => ({ id: r.id, accountId: r.account_id, url: r.url, company: r.company, role: r.role, note: r.note }));
    },

    /** An answered application leaves the queue and applies on the next run. */
    async markApplicationReady(accountId, id) {
      const a = checkAccount(accountId);
      const { rows } = await q(
        `UPDATE applications SET status = 'ready', updated_at = $3
         WHERE id = $2 AND (account_id = $1 OR account_id = 'owner')
         RETURNING id`,
        [a, String(id || ""), Date.now()],
      );
      if (!rows.length) throw fail(404, "No such application.");
      return { ok: true };
    },

    /** Per-run counts for the Audit page; one row per GitHub Actions run. */
    async putRunStats(runId, counts) {
      const id = String(runId || "").trim();
      if (!id) throw fail(400, "A run id is required.");
      const clean = {};
      for (const k of ["scraped", "filtered", "scored", "applied", "needsAnswer", "links", "reapplied"]) {
        const v = Number(counts?.[k]);
        if (Number.isFinite(v) && v >= 0) clean[k] = Math.min(100000, Math.round(v));
      }
      await q(
        "INSERT INTO run_stats (run_id, counts, at) VALUES ($1,$2,$3)\n         ON CONFLICT (run_id) DO UPDATE SET counts = EXCLUDED.counts, at = EXCLUDED.at",
        [id.slice(0, 60), JSON.stringify(clean), Date.now()],
      );
      return { ok: true };
    },

    async listRunStats(limit = 50) {
      const { rows } = await q("SELECT run_id, counts, at FROM run_stats ORDER BY at DESC LIMIT $1", [Math.max(1, Math.min(200, Number(limit) || 50))]);
      return rows.map((r) => ({ runId: r.run_id, counts: r.counts || {}, at: Number(r.at) }));
    },

    /** The pre-score drop ledger, paginated, optionally by reason. */
    async listDrops(accountId, { reason = "", offset = 0, limit = 20 } = {}) {
      const a = checkAccount(accountId);
      const lim = Math.max(1, Math.min(100, Number(limit) || 20));
      const off = Math.max(0, Number(offset) || 0);
      const { rows } = reason
        ? await q("SELECT job_id, reason, at FROM targeting_drops WHERE account_id = $1 AND reason = $2 ORDER BY at DESC LIMIT $3 OFFSET $4", [a, String(reason).slice(0, 60), lim, off])
        : await q("SELECT job_id, reason, at FROM targeting_drops WHERE account_id = $1 ORDER BY at DESC LIMIT $2 OFFSET $3", [a, lim, off]);
      const totalRes = reason
        ? await q("SELECT count(*)::int AS n FROM targeting_drops WHERE account_id = $1 AND reason = $2", [a, String(reason).slice(0, 60)])
        : await q("SELECT count(*)::int AS n FROM targeting_drops WHERE account_id = $1", [a]);
      return {
        drops: rows.map((r) => ({ jobId: r.job_id, reason: r.reason, at: Number(r.at) })),
        total: totalRes.rows[0]?.n || 0,
      };
    },

    /** One row per distinct dropped posting; repeats are free. */
    async addTargetingDrop(accountId, jobId, reason) {
      const a = checkAccount(accountId);
      const id = String(jobId || "").slice(0, 200);
      if (!id) return { ok: false };
      await q(
        "INSERT INTO targeting_drops (account_id, job_id, reason, at) VALUES ($1,$2,$3,$4)\n         ON CONFLICT (account_id, job_id) DO UPDATE SET reason = EXCLUDED.reason, at = EXCLUDED.at",
        [a, id, String(reason || "unknown").slice(0, 60), Date.now()],
      );
      return { ok: true };
    },

    /** What the rules saved this week: drops, scoring calls avoided, threshold. */
    async getTargetingStats(accountId) {
      const a = checkAccount(accountId);
      const since = Date.now() - 7 * 86400 * 1000;
      const { rows } = await q("SELECT count(*)::int AS n FROM targeting_drops WHERE account_id = $1 AND at >= $2", [a, since]);
      const t = await this.getTargeting(a);
      return { filtered7d: rows[0]?.n || 0, callsAvoided: rows[0]?.n || 0, threshold: t.matchThreshold };
    },

    async updateLink(accountId, id, patch) {
      const a = checkAccount(accountId);
      const status = ["queued", "applying", "applied", "needs-answer", "failed"].includes(patch?.status) ? patch.status : null;
      if (!status) throw fail(400, "Unknown link status.");
      const { rowCount } = await q(
        "UPDATE manual_links SET status = $3, last_attempt_at = $4,\n           result_application_id = COALESCE($5, result_application_id)\n         WHERE account_id = $1 AND id = $2",
        [a, String(id || ""), status, Date.now(), patch.resultApplicationId || null],
      );
      if (!rowCount) throw fail(404, "No such link.");
      return (await this.listLinks(a)).find((l) => l.id === String(id));
    },

    // ---- web push subscriptions -------------------------------------------
    async savePushSubscription(accountId, sub, userAgent) {
      const a = checkAccount(accountId);
      const endpoint = typeof sub?.endpoint === "string" ? sub.endpoint.trim() : "";
      const p256dh = typeof sub?.keys?.p256dh === "string" ? sub.keys.p256dh.trim() : "";
      const auth = typeof sub?.keys?.auth === "string" ? sub.keys.auth.trim() : "";
      if (!/^https:\/\//i.test(endpoint) || endpoint.length > 2048 || !p256dh || !auth) {
        throw fail(400, "Invalid push subscription.");
      }
      const now = Date.now();
      await q(
        `INSERT INTO push_subscriptions (endpoint, account_id, p256dh, auth, user_agent, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$6)
         ON CONFLICT (endpoint) DO UPDATE SET
           account_id=EXCLUDED.account_id, p256dh=EXCLUDED.p256dh, auth=EXCLUDED.auth,
           user_agent=EXCLUDED.user_agent, updated_at=EXCLUDED.updated_at`,
        [endpoint, a, p256dh, auth, userAgent ? String(userAgent).slice(0, 300) : null, now]
      );
      return { ok: true };
    },

    async removePushSubscription(accountId, endpoint) {
      const a = checkAccount(accountId);
      if (typeof endpoint !== "string" || !endpoint) return { ok: true };
      await q(`DELETE FROM push_subscriptions WHERE account_id = $1 AND endpoint = $2`, [a, endpoint]);
      return { ok: true };
    },

    async listPushSubscriptions(accountId) {
      const a = checkAccount(accountId);
      const { rows } = await q(
        `SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE account_id = $1`,
        [a]
      );
      return rows;
    },
  };
}

module.exports = { createStore, poolFromEnv, ROLES, LEVELS };
