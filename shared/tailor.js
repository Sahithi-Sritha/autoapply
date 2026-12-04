// Tailoring a resume for one job: weave the posting's keywords into the resume's
// existing lines — nothing else changes.
//
// Server-side only (needs GEMINI_API_KEY). Inputs are things the site already has:
// the resume text the account uploaded (resumes.body), the job's stored description,
// and — when an assessment exists — the exact requirements the resume only partially
// demonstrated, which are the words worth adding. The model is told to never invent
// experience, never touch structure, headings, contact details, or anything it has
// no keyword for, and to report every change it made so the page can show it.
//
// The gate lives with the caller (apply flow): a poor fit is reported, not papered
// over — tailoring adds words, it cannot conjure missing years or skills.

const fs = require("fs");

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";
const MODEL = process.env.GEMINI_TAILOR_MODEL || process.env.GEMINI_MODEL || "gemini-2.5-flash-lite";
const MAX_RESUME = 16000;   // characters sent; resumes are capped at 60k, matching reads 16k
const MAX_JOB = 8000;       // characters of posting text sent

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

function apiKey() {
  const key = (process.env.GEMINI_API_KEY || "").trim();
  if (!key) throw fail(503, "Resume tailoring is not configured on this server.");
  return key;
}

/**
 * The keywords worth weaving in: the words of the requirements this resume does not
 * yet clearly demonstrate (status partial or unclear), heaviest first. Without an
 * assessment (no analysis yet), fall back to the requirement items themselves.
 */
function keywordsFor(assessment, requirements) {
  const stop = new Set(["and", "the", "with", "for", "you", "your", "our", "will", "are", "have", "this", "that", "from", "their", "they", "role", "work", "team", "years", "experience", "including", "using"]);
  const count = new Map();
  const add = (text, weight) => {
    for (const raw of String(text || "").split(/[^A-Za-z0-9+#./-]+/)) {
      const w = raw.trim();
      if (w.length < 3 || w.length > 40 || stop.has(w.toLowerCase()) || /^\d+$/.test(w)) continue;
      count.set(w.toLowerCase(), { word: w, weight: (count.get(w.toLowerCase())?.weight || 0) + weight });
    }
  };
  const findings = Array.isArray(assessment?.findings) ? assessment.findings : [];
  const items = Array.isArray(requirements?.items) ? requirements.items : [];
  if (findings.length) {
    for (const f of findings) if (f.status === "partial" || f.status === "unclear") add(f.text, f.kind === "required" ? 3 : f.kind === "duty" ? 2 : 1);
  } else {
    for (const it of items) add(it.text, it.kind === "required" ? 3 : it.kind === "duty" ? 2 : 1);
  }
  return [...count.values()]
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 25)
    .map((k) => k.word);
}

const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    resume: { type: "STRING" },
    added: { type: "ARRAY", items: { type: "STRING" } },
    notes: { type: "STRING" },
  },
  required: ["resume", "added"],
};

const RULES = `You tailor a resume for one specific job posting by WEAVING THE JOB'S KEYWORDS into the resume's own existing lines. Absolute rules:
- Change nothing else. Keep every heading, section, order, contact line, date, number and bullet exactly as written except where you weave a keyword in.
- Never invent experience, employers, dates, degrees, tools the person does not already hint at, or achievements.
- Weave a keyword into an existing line only where it is truthful given that line. If a keyword does not truthfully fit anywhere, leave it out and say so in notes.
- Do not add new sections, summaries, or bullets. Do not reorder. Do not remove anything.
- Return the complete tailored resume as plain text, same overall length as the original (within 15%).`;

/**
 * Tailor `resumeBody` for one job. `job` is { title, company, text } (plain text of
 * the posting). `keywords` is the precomputed list from keywordsFor(); pass it to
 * keep the two steps consistent.
 * Returns { body, added, notes, model }.
 */
async function tailor(resumeBody, job, keywords) {
  const key = apiKey();
  if (typeof resumeBody !== "string" || resumeBody.trim().length < 100) throw fail(400, "The resume text is too short to tailor.");
  if (!Array.isArray(keywords) || !keywords.length) throw fail(422, "No keywords could be drawn from this posting.");
  const body = {
    contents: [{ parts: [{ text:
      `${RULES}\n\nJOB: ${String(job?.title || "").slice(0, 200)} at ${String(job?.company || "").slice(0, 120)}\n` +
      `KEYWORDS TO WEAVE IN (in priority order): ${keywords.join(", ")}\n\n` +
      `JOB POSTING (for context only — do not copy its sentences):\n${String(job?.text || "").slice(0, MAX_JOB)}\n\n` +
      `RESUME (the only thing you may edit):\n${resumeBody.slice(0, MAX_RESUME)}`
    }] }],
    generationConfig: { temperature: 0.2, responseMimeType: "application/json", responseSchema: RESPONSE_SCHEMA },
  };
  const res = await fetch(`${ENDPOINT}/${encodeURIComponent(MODEL)}:generateContent?key=${encodeURIComponent(key)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw fail(502, `The tailoring service failed (${res.status}). ${String(detail).slice(0, 200)}`);
  }
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
  let out;
  try { out = JSON.parse(text); } catch { throw fail(502, "The tailoring service returned an unreadable answer."); }
  const tailored = String(out.resume || "").trim();
  if (tailored.length < resumeBody.length * 0.5 || tailored.length > resumeBody.length * 2.5) {
    throw fail(502, "The tailored resume came back a different size than the original, so it was not kept.");
  }
  return {
    body: tailored,
    added: (Array.isArray(out.added) ? out.added : []).map((w) => String(w).slice(0, 60)).slice(0, 40),
    notes: String(out.notes || "").slice(0, 1000),
    model: MODEL,
  };
}

/** Fit verdict for the apply gate. Returns { apply, reason }. */
function fitDecision(assessment, minScore) {
  const score = Number(assessment?.score);
  if (!Number.isFinite(score)) return { apply: false, reason: "no-analysis", score: null };
  if (score < minScore) return { apply: false, reason: "score-below-minimum", score };
  // A required requirement with no evidence at all is a hard stop even at a good score:
  // tailoring can add words, not credentials.
  const missingRequired = (assessment.findings || []).filter((f) => f.kind === "required" && f.status === "unclear");
  if (missingRequired.length > 2) return { apply: false, reason: "missing-required", score, missing: missingRequired.map((f) => f.text) };
  return { apply: true, reason: "fit", score };
}

module.exports = { tailor, keywordsFor, fitDecision, MODEL };
