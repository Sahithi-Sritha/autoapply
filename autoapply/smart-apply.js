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

async function recordOutcome(payload, env = process.env) {
  const base = (env.SITE_API_URL || env.SITE_ORIGIN || "https://find-jobs-w2do.onrender.com").replace(/\/+$/, "");
  const key = env.SCRAPE_ADMIN_KEY || "";
  if (!base || !key) return { recorded: false, reason: "unconfigured" };
  try {
    const res = await fetch(`${base}/api/apply/record`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-key": key },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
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
    const assessment = await assessFn(resumeText, {
      job_id: job.id || job.url,
      title: job.title || "",
      html: job.html || "",
    });
    const gate = evaluateEligibility(assessment, minScore);
    matchScore = gate.score;

    if (mode !== "single" && !gate.eligible) {
      await recordFn({
        recordApplication: false,
        url: job.url,
        jobId: job.id,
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

    for (const job of data.candidates || []) {
      if (data.mode !== "single" && (submitted >= data.maxApps || scored >= MAX_SCORE_PER_RUN)) break;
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
        console.log(`[${outcome.action}] ${job.company_name || ""} - ${job.title || job.url} (match=${outcome.matchScore ?? "n/a"})`);
        if (outcome.recorded === false) console.error(`[record FAILED] see the line above — this outcome never reached the dashboard.`);
      } catch (err) {
        console.error(`[error] ${job.url}: ${err.message}`);
      }
    }
    saveSeenSet(seen);
    console.log(`Smart auto-apply finished: ${submitted} submitted, ${scored} evaluated.`);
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
