// Local dev server: the API and the job data on :4173.
//
//   node scripts/dev-server.js
//
// `npm run dev --prefix web` serves the pages on :5173 and forwards api/* here. This
// server also serves the last build of the pages (web/dist), so :4173 alone shows the
// site as it will be deployed.
//
// It answers the same `api/*.json` URLs that build.js writes as real files, which is
// why the pages fetch one set of relative paths and work both here and on static
// hosting. The payload builders live in scraper/pipeline.js; this file is transport.

const http = require("http");
const { spawn } = require("child_process");
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { BOARDS } = require("../scraper/boards");
const { resultsPayload, allJobsPayload, firmPayload } = require("../scraper/pipeline");
const { groupByShard, shardOf } = require("../shared/description");
const appliedJobs = require("../shared/applied");

// Per-account apply gate: session -> account, the applicant profile, and the tailored
// resume for the job. Same stores the Lambda uses, so dev and prod behave alike.
const { poolFromEnv } = require("../aws/lambda/match-store.cjs");
const { createAccountStore } = require("../aws/lambda/account-store.cjs");
const { createStore: createApplyStore } = require("../aws/lambda/apply-store.cjs");
const { createFileStore } = require("../aws/lambda/file-store.cjs");
const dbPool = poolFromEnv(process.env);
const accountStore = createAccountStore(dbPool);
const applyStore = createApplyStore(dbPool);
const fileStore = createFileStore(process.env) || null;

const ROOT = path.join(__dirname, "..");

// The matching settings, read from .env when it exists. Only these: .env also carries
// a PORT for other tooling, and loading the whole file would move this server.
const MATCH_ENV = ["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "TYPESAFE_API_KEY", "MATCH_HOURLY_BUDGET", "MATCH_DAILY_LIMIT", "MATCH_FEEDBACK_BONUS", "MATCH_FEEDBACK_UNLOCKS", "PGHOST", "PGPORT", "PGUSER", "PGPASSWORD", "PGDATABASE", "PGSSL", "AI_PROVIDER", "GEMINI_API_KEY", "GEMINI_MODEL"];
try {
  for (const line of fs.readFileSync(path.join(ROOT, ".env"), "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && MATCH_ENV.includes(m[1]) && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
} catch { /* no .env: matching answers 503 and everything else works */ }

const PORT = process.env.PORT || 4173;
const RESULTS_FILE = path.join(ROOT, "data", "results.json");
const DESCRIPTIONS_FILE = path.join(ROOT, "data", "descriptions.json");
const SCRAPE_LOG = path.join(ROOT, "data", "scrape-dev.log");
const APPLIED_FILE = path.join(ROOT, "data", "applied.json");
let scrapeProc = null;
let applyProc = null;
const SITE = path.join(ROOT, "web", "dist");

// Sharded once per change of descriptions.json rather than per request: grouping
// 12,000 entries on every click would be the slowest thing this server does.
let descCache = { mtime: 0, shards: {}, ids: new Set() };
async function loadDescriptions() {
  try {
    const { mtimeMs } = await fsp.stat(DESCRIPTIONS_FILE);
    if (mtimeMs !== descCache.mtime) {
      const all = JSON.parse(await fsp.readFile(DESCRIPTIONS_FILE, "utf8"));
      descCache = { mtime: mtimeMs, shards: groupByShard(all), ids: new Set(Object.keys(all)) };
    }
  } catch { /* no descriptions.json yet: nothing is described */ }
  return descCache;
}
async function readShard(k) {
  return (await loadDescriptions()).shards[k] || null;
}
const describedIds = async () => (await loadDescriptions()).ids;

// ---- the applications this machine has sent (data/applied.json) --------------------
// One JSON file, written atomically, read on demand. The dev server is the only writer:
// the auto-apply endpoint records each outcome, and the Applied page posts status
// changes. shared/applied.js owns what a record is and how a status change is merged.
async function readApplied() {
  try {
    const parsed = JSON.parse(await fsp.readFile(APPLIED_FILE, "utf8"));
    return Array.isArray(parsed?.applications) ? parsed.applications : [];
  } catch {
    return []; // no file yet: nothing has been applied to on this machine
  }
}

// Written to a temp file and renamed, so a crash mid-write leaves the old list, not a
// truncated one. Serialised through one promise chain so two buttons pressed at once
// cannot read-modify-write over each other.
let appliedQueue = Promise.resolve();
function updateApplied(mutate) {
  const run = appliedQueue.then(async () => {
    const list = await readApplied();
    const result = mutate(list);
    await fsp.mkdir(path.dirname(APPLIED_FILE), { recursive: true });
    const tmp = `${APPLIED_FILE}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify({ applications: result.list }, null, 2) + "\n");
    await fsp.rename(tmp, APPLIED_FILE);
    return result;
  });
  appliedQueue = run.catch(() => {});
  return run;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
};

async function readResults() {
  try {
    return JSON.parse(await fsp.readFile(RESULTS_FILE, "utf8"));
  } catch {
    return { scrapedAt: null, firms: {} };
  }
}

function sendJson(res, code, body) {
  const s = JSON.stringify(body);
  res.writeHead(code, { "content-type": MIME[".json"], "content-length": Buffer.byteLength(s) });
  res.end(s);
}

// Only files inside the page build (web/dist). The rest of the project holds .env,
// the data and the server code, none of which a browser should be able to fetch.
function serveStatic(req, res) {
  let urlPath;
  try {
    urlPath = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  } catch {
    res.writeHead(400).end("Bad request");
    return;
  }
  // Friendly routes and retired paths, matching aws/server.mjs.
  const PAGE_ROUTES = { "/home-feed": "home-feed.html", "/pipeline": "applied.html", "/audit": "auto-applied.html", "/targeting": "targeting.html", "/admin": "admin.html" };
  const PAGE_REDIRECTS = { "/dashboard": "/home-feed", "/applied": "/pipeline", "/auto-applied": "/audit", "/in.html": "/?location=India" };
  if (PAGE_REDIRECTS[urlPath]) { res.writeHead(302, { location: PAGE_REDIRECTS[urlPath] }).end(); return; }
  const routed = PAGE_ROUTES[urlPath];
  const full = path.join(SITE, routed || (urlPath === "/" ? "index.html" : urlPath));
  if (!full.startsWith(SITE + path.sep)) {
    res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
    return;
  }
  fs.readFile(full, (err, buf) => {
    if (err) {
      const hint = fs.existsSync(SITE) ? "Not found" : "Not found. Build the pages first: npm run build --prefix web (or use npm run dev --prefix web).";
      res.writeHead(404, { "content-type": "text/plain" }).end(hint);
      return;
    }
    // No caching: this is a dev server, and a stale script silently hides new UI.
    res.writeHead(200, {
      "content-type": MIME[path.extname(full)] || "application/octet-stream",
      "cache-control": "no-store, must-revalidate",
    });
    res.end(buf);
  });
}

// `/api/all-jobs` and `/api/all-jobs.json` are the same route; the pages use the
// `.json` form because that is what exists on disk after a build.
const trimJson = (p) => p.replace(/\.json$/, "");

// ---- accounts, sync, resumes and matching ------------------------------------------
//   GET    /api/auth/config                     { clientId } — null when sign-in is off
//   GET    /api/auth/me                         { account } — null when signed out
//   POST   /api/auth/supabase { token, visitor, seen, filters }
//   POST   /api/auth/logout
//   GET    /api/sync                            { seen, filters } for the account
//   POST   /api/sync/seen { seen: { job_id: ts } }
//   PUT    /api/sync/filters { items }
//   PUT    /api/sync/saved { items }
//   GET    /api/resumes                         the account's resumes (no text)
//   POST   /api/resumes { visitor, label, fileName, text, file }  file: the original, base64
//   DELETE /api/resumes/<resume id>
//   GET    /api/match?resume=&job=              the stored score, or { match: null }
//   POST   /api/match { resume_id, job_id, title, force }
//   POST   /api/match/feedback { resume_id, job_id, checked_at, rating }
//   GET    /api/match/usage                     today's résumé checks: used, limit, remaining
//   POST   /api/match/unlock { rating, message, job_id }   feedback that unlocks more today
//   GET    /api/scrape                          { running, lastScrapedAt, log } — the dashboard
//   POST   /api/scrape                          run the scraper here, in the background
//   POST   /api/apply { url, title, company }   fill and submit one posting here
//   POST   /api/apply/answers { answers }       remember what a form asked (qa.yaml)
//   GET    /api/applied                         { applications, summary } — the Applied page
//   POST   /api/applied { url, status, note? }  move one application along
//
// Everything after sign-in is scoped by the session cookie, never by an id the page
// sends. The cookie is HttpOnly (page scripts cannot read it) and SameSite=Lax (other
// sites cannot make the browser send it with a POST); state-changing requests must
// also be JSON, which a cross-site form cannot produce.
//
// Resumes and scores live in Postgres (aws/lambda/*.cjs; the local database is
// findjobs_dev unless PG* variables say otherwise). A stored score is returned as is;
// only a resume and job never scored, or "Check again" (force), call the model.
//
// The description is looked up here by job_id rather than taken from the request, so
// this endpoint only ever scores resumes against jobs on this site — it cannot be used
// as a free proxy to the paid model with arbitrary text.

// The job's stored description and a hash of it: a score is only current while the
// description it was made against is unchanged.
async function jobDescription(jobId) {
  const html = ((await readShard(shardOf(jobId))) || {})[jobId] || "";
  return { html, hash: html ? crypto.createHash("sha256").update(html).digest("hex").slice(0, 32) : null };
}

const { createAccountApi } = require('../aws/lambda/account-api.cjs');
const { handle: handleAccountApi } = createAccountApi({ getDescription: jobDescription });

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
  const route = trimJson(pathname);

  if (route === "/api/results") {
    return sendJson(res, 200, resultsPayload(await readResults()));
  }

  // The admin dashboard's button, answered locally by running the real scraper here
  // rather than dispatching GitHub Actions (scripts/refresh.js does that on a machine
  // with `gh`). POST starts `node scraper/scrape.js --jobs-only` in the background and
  // returns at once; GET reports whether a run is going, when results.json was last
  // written, and the log's tail. When SCRAPE_ADMIN_KEY is set the POST must carry it
  // in x-admin-key, matching the deployed worker's behaviour.
  if (route === "/api/scrape") {
    if (req.method === "GET") {
      let lastScrapedAt = null, roles = 0;
      try {
        const results = await readResults();
        lastScrapedAt = results.scrapedAt;
        for (const firm of Object.values(results.firms || {})) if (firm.status === "ok") roles += (firm.count || 0) + (firm.countIn || 0);
      } catch { /* nothing scraped yet */ }
      let log = "";
      try { log = (await fsp.readFile(SCRAPE_LOG, "utf8")).slice(-4000); } catch { /* no run yet */ }
      return sendJson(res, 200, { configured: true, local: true, running: !!scrapeProc, lastScrapedAt, roles, log });
    }
    if (req.method !== "POST") { res.writeHead(405, { allow: "GET, POST" }); return res.end(); }
    if (process.env.SCRAPE_ADMIN_KEY && req.headers["x-admin-key"] !== process.env.SCRAPE_ADMIN_KEY) {
      return sendJson(res, 401, { error: "Wrong admin key." });
    }
    if (scrapeProc) return sendJson(res, 409, { error: "A scrape is already running." });
    await fsp.mkdir(path.dirname(SCRAPE_LOG), { recursive: true });
    const out = await fsp.open(SCRAPE_LOG, "w");
    scrapeProc = spawn(process.execPath, [path.join(ROOT, "scraper/scrape.js"), "--jobs-only"], { cwd: ROOT, stdio: ["ignore", out.fd, out.fd] });
    await out.close();
    scrapeProc.on("exit", () => { scrapeProc = null; });
    console.log("Scrape started in the background; log at data/scrape-dev.log");
    return sendJson(res, 202, { ok: true, running: true });
  }

  // The detail pane's Auto-apply button, answered locally by running the real form
  // filler on this machine (Playwright, installed via autoapply/alpha-hunt). Takes a
  // few minutes, so the request stays open until it finishes and the browser gets
  // the outcome directly. One at a time; APPLY_DRY_RUN=1 makes it stop before the
  // submit click, which is how a new form should be tried first.
  if (route === "/api/apply") {
    if (req.method !== "POST") { res.writeHead(405, { allow: "POST" }); return res.end(); }
    let body = "";
    for await (const chunk of req) body += chunk;
    let job;
    try { job = JSON.parse(body || "{}"); } catch { job = null; }
    const url = typeof job?.url === "string" ? job.url.trim() : "";
    if (!/^https?:\/\//i.test(url)) return sendJson(res, 400, { error: "A posting URL is required." });
    if (applyProc) return sendJson(res, 409, { error: "An application is already running." });

    // The per-person gate: signed in, applicant details on file, and a tailored
    // resume for this exact job that the fit gate did not skip. The tailored PDF
    // goes to the form filler in place of the static resume.pdf.
    let resumeFile = null;
    const cookie = /(?:^|;\s*)fj_session=([^;]+)/.exec(req.headers.cookie || "");
    const account = cookie ? await accountStore.fromSession(decodeURIComponent(cookie[1])) : null;
    if (account) {
      const profile = await applyStore.getProfile(account.id);
      if (!profile || !profile.firstName || !profile.email) {
        return sendJson(res, 400, { error: "Fill in your applicant details in the dashboard before auto-applying." });
      }
      const jobId = typeof job?.id === "string" ? job.id : "";
      const resumeId = typeof job?.resume === "string" ? job.resume : "";
      if (!jobId || !resumeId) return sendJson(res, 400, { error: "Open the job and tailor your resume for it first." });
      const tailored = await applyStore.getTailored(account.id, jobId, resumeId);
      if (!tailored) return sendJson(res, 409, { error: "No tailored resume for this job yet - use Tailor resume first." });
      if (tailored.decision === "skipped") {
        return sendJson(res, 409, { error: "The fit gate skipped this job - check the notification for what to change first." });
      }
      if (fileStore && tailored.fileKey) {
        const bytes = await fileStore.get(tailored.fileKey);
        resumeFile = path.join(os.tmpdir(), `tailored-${account.id.replace(/\W/g, "")}-${jobId.replace(/\W/g, "")}.pdf`);
        fs.writeFileSync(resumeFile, bytes);
      }
    }
    applyProc = spawn(process.env.APPLY_PYTHON || "python3", ["apply-one.py"], {
      cwd: path.join(ROOT, "autoapply"),
      env: { ...process.env, APPLY_JOB_URL: url, APPLY_JOB_TITLE: String(job?.title || "").slice(0, 300), APPLY_JOB_COMPANY: String(job?.company || "").slice(0, 200), ...(resumeFile ? { APPLY_RESUME_FILE: resumeFile } : {}) },
    });
    let out = "";
    applyProc.stdout.on("data", (d) => { out += d; });
    applyProc.stderr.on("data", (d) => { out += d; });
    const code = await new Promise((done) => applyProc.on("exit", done).on("error", () => done(1)));
    applyProc = null;
    const resultLine = out.split("\n").reverse().find((l) => l.startsWith("RESULT: "));
    if (code !== 0 && !resultLine) {
      console.error("apply failed:", out.slice(-500));
      return sendJson(res, 503, { error: "The auto-apply runner failed — is Playwright installed? (pip install -r autoapply/alpha-hunt/requirements.txt && playwright install chromium)" });
    }
    const result = resultLine ? JSON.parse(resultLine.slice("RESULT: ".length)) : { status: "error", detail: out.slice(-300) };
    // The tracker records what went out, and what stopped for an answer, so the Applied
    // page has the posting without anyone typing it in. A dry run and a failure are not
    // applications, so they are not recorded.
    if (result.status === "submitted" || result.status === "needs_review") {
      try {
        await updateApplied((list) => appliedJobs.upsert(list, {
          url,
          title: result.title || job?.title,
          company: result.company || job?.company,
          status: result.status,
          matchScore: job?.matchScore,
          tailoredKeywords: job?.tailoredKeywords,
          // What went into the form, which file was uploaded, and what the bot would not
          // answer — the record the Applied page draws, so it never has to guess.
          resume: result.resume || undefined,
          filled: result.filled,
          questions: result.questions,
        }));
      } catch (err) {
        console.error("applied: could not record", err.message);
      }
      if (account) {
        await applyStore.notify(account.id, {
          kind: result.status === "submitted" ? "applied" : "needs_review",
          jobId: typeof job?.id === "string" ? job.id : null,
          jobUrl: url,
          title: result.status === "submitted"
            ? `Applied: ${result.title || job?.title || url}`
            : `Needs review: ${result.title || job?.title || url}`,
          body: result.status === "submitted"
            ? `${result.company || job?.company || ""} — ${result.detail || "Application submitted."}`
            : (result.detail || "Form needs manual review."),
        }).catch(() => {});
      }
    }
    return sendJson(res, 200, result);
  }

  // The Applied page (applied.html): every posting this machine has sent or stopped on,
  // newest activity first. GET reads the list; POST moves one along — the status is the
  // whole request, because that is what the page changes. /api/apply records the first
  // entry itself, so nothing has to be added by hand.
  if (route === "/api/applied") {
    if (req.method === "GET") {
      const list = appliedJobs.sort(await readApplied());
      return sendJson(res, 200, { applications: list, summary: appliedJobs.summary(list) });
    }
    if (req.method !== "POST") { res.writeHead(405, { allow: "GET, POST" }); return res.end(); }
    let body = "";
    for await (const chunk of req) body += chunk;
    let input;
    try { input = JSON.parse(body || "{}"); } catch { input = null; }
    const url = typeof input?.url === "string" ? input.url.trim() : "";
    if (!/^https?:\/\//i.test(url)) return sendJson(res, 400, { error: "A posting URL is required." });
    if (!appliedJobs.isStatus(input?.status)) {
      return sendJson(res, 400, { error: `Send one of: ${appliedJobs.STATUS_IDS.join(", ")}.` });
    }
    const existing = (await readApplied()).find((item) => item.id === appliedJobs.keyFor(url));
    const changed = await updateApplied((list) => appliedJobs.upsert(list, {
      url,
      status: input.status,
      rejectedAtStage: typeof input.rejectedAtStage === "string" ? input.rejectedAtStage : undefined,
      matchScore: input.matchScore,
      tailoredKeywords: input.tailoredKeywords,
      note: typeof input.note === "string" ? input.note : undefined,
      title: existing?.title || input.title,
      company: existing?.company || input.company,
      ats: existing?.ats || input.ats,
      appliedAt: existing?.appliedAt,
    }));
    return sendJson(res, 200, { application: changed.record, summary: appliedJobs.summary(changed.list) });
  }

  // The review dialog's Save: what the form asked, answered once. Appends it to
  // autoapply/qa.yaml with save-answers.py, so the next run — this button or the
  // scheduled hunt — fills those questions in instead of asking again. Local by
  // design: on the deployed site qa.yaml lives in the repo and the workflow reads it
  // from there, so deploy/pages-worker.mjs answers this route with a pointer to it.
  if (route === "/api/apply/answers") {
    if (req.method !== "POST") { res.writeHead(405, { allow: "POST" }); return res.end(); }
    let body = "";
    for await (const chunk of req) body += chunk;
    let answers;
    try { answers = JSON.parse(body || "{}").answers; } catch { answers = null; }
    if (!Array.isArray(answers) || answers.length === 0) return sendJson(res, 400, { error: "answers must be a non-empty list" });
    if (answers.length > 40) return sendJson(res, 400, { error: "too many answers at once" });
    const clean = answers
      .filter((a) => a && typeof a.question === "string" && typeof a.answer === "string")
      .map((a) => ({ question: a.question.slice(0, 300), answer: a.answer.slice(0, 2000) }))
      .filter((a) => a.question.trim() && a.answer.trim());
    if (!clean.length) return sendJson(res, 400, { error: "Each answer needs a question and an answer." });
    const saveProc = spawn(process.env.APPLY_PYTHON || "python3", ["save-answers.py"], { cwd: path.join(ROOT, "autoapply") });
    let out = "", err = "";
    saveProc.stdout.on("data", (d) => { out += d; });
    saveProc.stderr.on("data", (d) => { err += d; });
    saveProc.stdin.end(JSON.stringify({ answers: clean }));
    await new Promise((done) => saveProc.on("exit", done).on("error", () => done(1)));
    const resultLine = out.split("\n").reverse().find((l) => l.startsWith("RESULT: "));
    if (!resultLine) {
      console.error("save-answers failed:", (err || out).slice(-500));
      return sendJson(res, 503, { error: "Could not write autoapply/qa.yaml — is PyYAML installed? (pip install -r autoapply/alpha-hunt/requirements.txt)" });
    }
    const result = JSON.parse(resultLine.slice("RESULT: ".length));
    return sendJson(res, result.error ? 400 : 200, result);
  }

  if (route === "/api/all-jobs") {
    return sendJson(res, 200, allJobsPayload(await readResults(), await describedIds()));
  }

  // The India list (in.html).
  if (route === "/api/in/all-jobs") {
    return sendJson(res, 200, allJobsPayload(await readResults(), await describedIds(), "IN"));
  }

  // /api/desc/<shard>.json — the same files build.js writes.
  const desc = /^\/api\/desc\/([0-9a-f]{3})$/.exec(route);
  if (desc) {
    const shard = await readShard(desc[1]);
    return shard ? sendJson(res, 200, shard) : sendJson(res, 404, { error: "No descriptions in that shard" });
  }

  if (/^\/api\/(auth|sync|resumes|match|company-suggestions|apply-profile|notifications|tailor|push)(\/|$)/.test(route)) {
    try {
      const [status, body, headers] = await handleAccountApi(req, route, new URL(req.url, "http://localhost").searchParams);
      if (Buffer.isBuffer(body)) {
        res.writeHead(status, { "content-length": body.length, "cache-control": "no-store", ...(headers || {}) });
        return res.end(body);
      }
      const s = JSON.stringify(body);
      res.writeHead(status, { "content-type": MIME[".json"], "content-length": Buffer.byteLength(s), "cache-control": "no-store", ...(headers || {}) });
      return res.end(s);
    } catch (err) {
      if (!err.status) console.error("api:", err);
      return sendJson(res, err.status || 500, { error: err.status ? err.message : "Something went wrong. Please try again.", ...(err.code ? { code: err.code } : {}), ...(err.usage ? { usage: err.usage } : {}) });
    }
  }

  // /api/firm/<id>.json, plus the older /api/firm?id=<id> form.
  if (route === "/api/firm" || route.startsWith("/api/firm/")) {
    const id = route.startsWith("/api/firm/")
      ? decodeURIComponent(route.slice("/api/firm/".length))
      : new URL(req.url, "http://localhost").searchParams.get("id");
    const payload = firmPayload(await readResults(), id, await describedIds());
    if (!payload) return sendJson(res, 404, { error: "No scraped data for that firm yet" });
    return sendJson(res, 200, payload);
  }

  return serveStatic(req, res);
});

// This machine only. Bound to every interface, anyone on the same network could use
// the paid matching endpoint and the database behind it. HOST=0.0.0.0 opts back in,
// e.g. to test from a phone on the same Wi-Fi.
const HOST = process.env.HOST || "127.0.0.1";
server.listen(PORT, HOST, () => {
  console.log(`Find Jobs API and data at http://localhost:${PORT}`);
  console.log(`Scrapeable boards: ${Object.values(BOARDS).filter((b) => b.platform).length}`);
});
