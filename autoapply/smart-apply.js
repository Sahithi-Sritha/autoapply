#!/usr/bin/env node
/**
 * Smart 15-minute auto-apply orchestrator:
 * 1. Fetches unseen eligible roles + descriptions and extracts resume text.
 * 2. Evaluates resume match against each posting (default >= 80% threshold).
 * 3. Tailors the resume by weaving missing ATS keywords from the job description
 *    into existing lines (shared/tailor.js) and renders a fresh tailored PDF.
 * 4. Runs apply-one.py with the tailored PDF, updates seen_jobs.json, and records
 *    every outcome + notification + mobile push via /api/apply/record.
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const jev = require(path.join(ROOT, "shared", "jev"));
const tailor = require(path.join(ROOT, "shared", "tailor"));
const { toPlainText } = require(path.join(ROOT, "shared", "description"));
const Targeting = require(path.join(ROOT, "shared", "targeting"));
const { renderPdf } = require(path.join(ROOT, "aws", "lambda", "pdf.cjs"));

const SEEN_FILE = path.join(__dirname, "data", "seen_jobs.json");
const MAX_SCORE_PER_RUN = 15;

function loadSeenSet(file = SEEN_FILE) {
  try {
    return new Set(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    return new Set();
  }
}

function saveSeenSet(seen, file = SEEN_FILE) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify([...seen].sort(), null, 2) + "\n");
}

function evaluateEligibility(assessment, minScore = 80) {
  const score = Number(assessment?.score);
  if (!Number.isFinite(score)) return { eligible: false, score: null, reason: "no-score" };
  if (score < minScore) return { eligible: false, score, reason: "below-threshold" };
  return { eligible: true, score, reason: "ok" };
}

function apiBase(env = process.env) {
  return (env.SITE_API_URL || env.SITE_ORIGIN || "https://find-jobs-w2do.onrender.com").replace(/\/+$/, "");
}

async function fetchTargeting(env = process.env) {
  const res = await fetch(`${apiBase(env)}/api/targeting`, {
    headers: { "x-admin-key": env.SCRAPE_ADMIN_KEY || "" },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.json();
  return Targeting.normalizeTargeting(body?.targeting);
}

async function fetchSavedAnswers(env = process.env) {
  const res = await fetch(`${apiBase(env)}/api/apply/answers`, {
    headers: { "x-admin-key": env.SCRAPE_ADMIN_KEY || "" },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.json();
  return body?.answers || [];
}

/** Merge the repo qa.yaml with the site's saved answers via merge-answers.py
 *  (python keeps the YAML handling; the runner has no yaml js package).
 *  Returns the merged file path, or null when there is nothing to add. */
function mergeQa(siteAnswers, env = process.env) {
  if (!siteAnswers.length) return null;
  const inFile = path.join(os.tmpdir(), `site-answers-${process.pid}.json`);
  const outFile = path.join(os.tmpdir(), `qa-merged-${process.pid}.yaml`);
  fs.writeFileSync(inFile, JSON.stringify(siteAnswers));
  try {
    execFileSync(env.APPLY_PYTHON || "python3", [path.join(__dirname, "merge-answers.py"), outFile], {
      cwd: __dirname,
      input: fs.readFileSync(inFile),
      timeout: 30000,
    });
    return fs.existsSync(outFile) ? outFile : null;
  } finally {
    try { fs.unlinkSync(inFile); } catch { /* ignore */ }
  }
}

async function fetchQueuedLinks(env = process.env) {
  const res = await fetch(`${apiBase(env)}/api/links/queued`, {
    headers: { "x-admin-key": env.SCRAPE_ADMIN_KEY || "" },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.json();
  return body?.links || [];
}

async function recordOutcome(payload, env = process.env) {
  const base = apiBase(env);
  const key = env.SCRAPE_ADMIN_KEY || "";
  if (!base || !key) return { recorded: false, reason: "unconfigured" };
  try {
    const res = await fetch(`${base}/api/apply/record`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-key": key },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok && res.status === 401) {
      return { recorded: false, status: 401, reason: "the site rejected the admin key — SCRAPE_ADMIN_KEY must be the same value in the repo secret and on the site" };
    }
    return { recorded: res.ok, status: res.status };
  } catch (err) {
    return { recorded: false, error: err.message };
  }
}

function runApplyOne(job, resumeFile, python = process.env.APPLY_PYTHON || "python3") {
  const out = execFileSync(python, ["apply-one.py"], {
    cwd: __dirname,
    encoding: "utf8",
    env: {
      ...process.env,
      APPLY_JOB_URL: job.url,
      APPLY_JOB_TITLE: String(job.title || "").slice(0, 300),
      APPLY_JOB_COMPANY: String(job.company_name || "").slice(0, 200),
      ...(resumeFile ? { APPLY_RESUME_FILE: resumeFile } : {}),
      ...(process.env.APPLY_QA_PATH ? { APPLY_QA_PATH: process.env.APPLY_QA_PATH } : {}),
    },
    timeout: 180000,
  });
  const line = out.split("\n").reverse().find((l) => l.startsWith("RESULT: "));
  return line ? JSON.parse(line.slice("RESULT: ".length)) : { status: "error", detail: out.slice(-300) };
}

async function processCandidate({
  job,
  mode,
  resumeText,
  minScore,
  source = "scraped",
  linkId = null,
  deps = {},
}) {
  const assessFn = deps.assess || ((r, j) => jev.assess(r, j));
  const tailorFn = deps.tailor || ((r, j, kw) => tailor.tailor(r, j, kw));
  const renderPdfFn = deps.renderPdf || renderPdf;
  const applyFn = deps.apply || runApplyOne;
  const recordFn = deps.record || recordOutcome;

  const hasModel = !!(deps.hasModel ?? jev.apiKeyFor(process.env));
  const plain = toPlainText(job.html || "");
  let matchScore = null;
  let tailoredKeywords = [];
  let tailoredPdfPath = null;

  if (hasModel && resumeText && resumeText.length >= 100 && plain.length >= 80) {
    let assessment;
    try {
      assessment = await assessFn(resumeText, {
        job_id: job.id || job.url,
        title: job.title || "",
        html: job.html || "",
      });
    } catch (err) {
      // Scoring failed (empty description, unparseable JD, provider outage): record
      // it so the pipeline shows the attempt instead of the run just staying green.
      await recordFn({
        recordApplication: true,
        url: job.url,
        jobId: job.id,
        source,
        linkId,
        title: job.title,
        company: job.company_name,
        status: "error",
        detail: err.message,
        notification: {
          kind: "fit_warning",
          jobId: job.id,
          jobUrl: job.url,
          title: `Couldn't apply: ${job.title || job.company_name || job.url}`,
          body: String(err.message || "The resume analysis failed.").slice(0, 300),
        },
      });
      if (mode === "single") process.exitCode = 1;
      return { action: "error", reason: err.message };
    }
    const gate = evaluateEligibility(assessment, minScore);
    matchScore = gate.score;

    if (mode !== "single" && !gate.eligible) {
      await recordFn({
        recordApplication: false,
        url: job.url,
        jobId: job.id,
        source,
        linkId,
        notification: {
          kind: "fit_warning",
          jobId: job.id,
          jobUrl: job.url,
          title: `Skipped (${matchScore ?? "?"}% < ${minScore}%): ${job.title || "Role"}`,
          body: `${job.company_name || "Company"} scored ${matchScore ?? "?"}% against your resume (threshold ${minScore}%).`,
        },
      });
      return { action: "skipped", matchScore, reason: gate.reason };
    }

    try {
      const keywords = tailor.keywordsFor(assessment);
      if (keywords.length && (process.env.GEMINI_API_KEY || deps.forceTailor)) {
        const out = await tailorFn(resumeText, {
          title: job.title || "",
          company: job.company_name || "",
          text: plain,
        }, keywords);
        tailoredKeywords = out.added.length ? out.added : keywords;
        const pdfBytes = renderPdfFn(out.body);
        tailoredPdfPath = path.join(os.tmpdir(), `tailored-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.pdf`);
        fs.writeFileSync(tailoredPdfPath, pdfBytes);
      }
    } catch (err) {
      console.warn(`[warn] tailoring skipped for ${job.title}: ${err.message}`);
    }
  }

  let result;
  try {
    result = applyFn(job, tailoredPdfPath);
  } finally {
    if (tailoredPdfPath) {
      try { fs.unlinkSync(tailoredPdfPath); } catch { /* ignore */ }
    }
  }

  const status = result.status === "submitted" ? "submitted" : "needs_review";
  const recorded = await recordFn({
    recordApplication: result.status === "submitted" || result.status === "needs_review",
    url: job.url,
    source,
    linkId,
    title: result.title || job.title,
    company: result.company || job.company_name,
    ats: job.ats,
    status,
    matchScore,
    tailoredKeywords,
    resume: result.resume || (tailoredPdfPath ? "tailored.pdf" : undefined),
    filled: result.filled,
    questions: result.questions,
    notification: {
      kind: result.status === "submitted" ? "applied" : "needs_review",
      jobId: job.id,
      jobUrl: job.url,
      title: result.status === "submitted"
        ? `Applied${matchScore != null ? ` (${matchScore}% match)` : ""}: ${result.title || job.title}`
        : `Needs review: ${result.title || job.title}`,
      body: result.status === "submitted"
        ? `${result.company || job.company_name}${tailoredKeywords.length ? ` · Tailored keywords: ${tailoredKeywords.slice(0, 6).join(", ")}` : ""}`
        : (result.detail || "The form asked questions that need your answer."),
    },
  });

  if (!recorded.recorded) {
    // A silent recording failure looks exactly like a bot that never ran: the run
    // goes green, the dashboard stays empty. Say it, loudly, and fail the run so
    // the red cross in the Actions tab is the first thing anyone sees.
    console.error(`[record FAILED] ${recorded.reason || recorded.error || "unknown"} — the outcome was NOT saved to the site: ${result.status} for ${job.url}`);
    process.exitCode = 1;
  }
  return { action: result.status, matchScore, tailoredKeywords, result, recorded: recorded.recorded };
}

async function main() {
  const tmpPayload = path.join(os.tmpdir(), `candidates-${process.pid}.json`);
  try {
    execFileSync(process.env.APPLY_PYTHON || "python3", ["prepare-candidates.py", tmpPayload], {
      cwd: __dirname,
      stdio: ["ignore", "inherit", "inherit"],
    });
    const data = JSON.parse(fs.readFileSync(tmpPayload, "utf8"));
    const seen = loadSeenSet();
    let submitted = 0;
    let scored = 0;
    let dropped = 0;
    let needsAnswer = 0;
    const scrapedCount = (data.candidates || []).length;

    // The owner's standing rules, fetched fresh every run so dashboard changes apply
    // to the very next tick.
    let targeting = null;
    try { targeting = await fetchTargeting(); } catch (err) { console.warn(`[warn] targeting unavailable, running unfiltered: ${err.message}`); }

    // The question bank: the repo's qa.yaml plus every answer saved on the site
    // (the Targeting page and the queue write to the same store). apply-one.py
    // reads it through APPLY_QA_PATH, so the bot types what the owner saved.
    try {
      const answers = await fetchSavedAnswers();
      const siteAnswers = [
        ...(targeting?.savedAnswers || []).map((x) => ({ question: x.questionPattern, answer: x.answer })),
        ...answers,
      ];
      const merged = mergeQa(siteAnswers);
      if (merged) {
        process.env.APPLY_QA_PATH = merged;
        console.log("[answers] merged the site's saved answers into the question bank");
      }
    } catch (err) {
      console.warn(`[warn] saved answers unavailable, using repo qa.yaml only: ${err.message}`);
    }

    for (const job of data.candidates || []) {
      if (data.mode !== "single" && (submitted >= data.maxApps || scored >= MAX_SCORE_PER_RUN)) break;
      // The pre-score gate: drops a posting before any paid scoring call.
      if (data.mode !== "single" && targeting) {
        const gate = Targeting.filterPosting({ title: job.title, location: job.location, remote: job.remote, description: job.html || job.description || "" }, targeting);
        if (!gate.pass) {
          dropped++;
          console.log(`[filtered] ${gate.reason} — ${job.id || job.url}`);
          if (job.id) {
            seen.add(job.id);
            // Ledger for the Targeting page's stat strip; no bell — this is routine.
            await recordFn({
              recordApplication: false,
              url: job.url,
              jobId: job.id,
              status: "filtered",
              detail: gate.reason,
            }).catch(() => {});
          }
          continue;
        }
      }
      scored++;
      try {
        const outcome = await processCandidate({
          job,
          mode: data.mode,
          resumeText: data.resumeText,
          minScore: data.minScore || 80,
        });
        if (job.id) seen.add(job.id);
        if (outcome.action === "submitted") submitted++;
        if (outcome.action === "needs_review") needsAnswer++;
        console.log(`[${outcome.action}] ${job.company_name || ""} - ${job.title || job.url} (match=${outcome.matchScore ?? "n/a"})`);
        if (outcome.recorded === false) console.error(`[record FAILED] see the line above — this outcome never reached the dashboard.`);
      } catch (err) {
        console.error(`[error] ${job.url}: ${err.message}`);
        // An apply-stage failure is an outcome too: record it so Pipeline shows the
        // attempt, and in single mode (the owner pressed a button) turn the run red.
        try {
          await recordFn({
            recordApplication: true,
            url: job.url,
            jobId: job.id,
            source,
            linkId,
            title: job.title,
            company: job.company_name,
            status: "error",
            detail: err.message,
          });
        } catch { /* recording itself is broken; the log line above still shows it */ }
        if (data.mode === "single") process.exitCode = 1;
      }
    }
    saveSeenSet(seen);

    // Owner-pasted links: applied directly, no pre-score filter, same tailoring and
    // saved answers. Their outcome completes the link so the dashboard shows it.
    let linksDone = 0;
    if (data.mode !== "single") {
      const links = await fetchQueuedLinks().catch((err) => { console.warn(`[warn] queued links unavailable: ${err.message}`); return []; });
      for (const link of links) {
        if (submitted >= (data.maxApps || 0) + 5) break;
        try {
          const outcome = await processCandidate({
            job: { id: null, url: link.url, title: link.role || "", company_name: link.company || "", html: "" },
            mode: "single",
            source: "manual-link",
            linkId: link.id,
            resumeText: data.resumeText,
            minScore: data.minScore || 80,
          });
          linksDone++;
          if (outcome.action === "submitted") submitted++;
          if (outcome.action === "needs_review") needsAnswer++;
          console.log(`[manual-link:${outcome.action}] ${link.company || ""} - ${link.url}`);
        } catch (err) {
          console.error(`[error] manual link ${link.url}: ${err.message}`);
          await recordOutcome({ recordApplication: false, url: link.url, source: "manual-link", linkId: link.id, status: "error", detail: err.message }).catch(() => {});
        }
      }
    }
    // Applications the owner unblocked since the last run: they carry 'ready' now,
    // so re-apply with the answers in place. One outcome flips the row off 'ready'.
    let retried = 0;
    try {
      const res = await fetch(`${apiBase()}/api/queue/ready`, {
        headers: { "x-admin-key": process.env.SCRAPE_ADMIN_KEY || "" },
        signal: AbortSignal.timeout(15000),
      });
      const ready = res.ok ? (await res.json()).ready || [] : [];
      for (const app of ready) {
        try {
          const outcome = await processCandidate({
            job: { id: app.jobId || null, url: app.url, title: app.title || "", company_name: app.company || "", html: "" },
            mode: "single",
            source: app.source === "manual-link" ? "manual-link" : "scraped",
            resumeText: data.resumeText,
            minScore: data.minScore || 80,
          });
          retried++;
          console.log(`[re-apply:${outcome.action}] ${app.company || ""} - ${app.url}`);
          if (outcome.action === "skipped") {
            // Scoring no longer clears the bar: park it back in the queue rather
            // than retrying every 15 minutes.
            await fetch(`${apiBase()}/api/applied`, {
              method: "POST",
              headers: { "x-admin-key": process.env.SCRAPE_ADMIN_KEY || "", "content-type": "application/json" },
              body: JSON.stringify({ id: app.id, url: app.url, jobId: app.jobId, status: "needs_review" }),
            }).catch(() => {});
          }
        } catch (err) {
          console.error(`[error] re-apply ${app.url}: ${err.message}`);
        }
      }
    } catch (err) {
      console.warn(`[warn] ready queue unavailable: ${err.message}`);
    }
    console.log(`Smart auto-apply finished: ${submitted} submitted, ${scored} evaluated, ${dropped} filtered by targeting, ${linksDone} manual links processed, ${retried} unblocked re-applied.`);

    // Hand the Audit page this run's counts, keyed by the GitHub Actions run id
    // so the run feed can join them onto the workflow runs it already shows.
    try {
      const res = await fetch(`${apiBase()}/api/runs`, {
        method: "POST",
        headers: { "x-admin-key": process.env.SCRAPE_ADMIN_KEY || "", "content-type": "application/json" },
        body: JSON.stringify({
          runId: process.env.GITHUB_RUN_ID || `local-${Date.now()}`,
          counts: { scraped: scrapedCount, filtered: dropped, scored, applied: submitted, needsAnswer, links: linksDone, reapplied: retried },
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) console.error(`[record FAILED] run stats: HTTP ${res.status}`);
    } catch (err) {
      console.error(`[record FAILED] run stats: ${err.message}`);
    }
  } finally {
    try { fs.unlinkSync(tmpPayload); } catch { /* ignore */ }
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { evaluateEligibility, processCandidate, recordOutcome };
