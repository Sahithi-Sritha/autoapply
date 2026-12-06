// Targeting: the owner's standing rules for what the runner may apply to, and the
// pure pre-score filter that enforces them BEFORE any paid scoring call.
//
// filterPosting(posting, targeting) answers one question — should this posting even
// be scored? — in a fixed order:
//   a) the title matches an enabled exclude rule        -> "excluded-title"
//   b) include rules exist and the title matches none   -> "no-include-match"
//   c) the JD demands more years than experienceMaxYears -> "too-senior"
//   d) a hard gate fails (location/remote/visa/stage/salary) -> the gate's name
// Everything here is pure: no network, no DOM, so the server, the runner and the
// tests all run the same code.
//
// Browser note: shared/applied.js-style global for pages that want the same rules.

const DEFAULT_TARGETING = {
  matchThreshold: 80,
  roleRules: [], // { id, pattern, type: 'include'|'exclude', seniority?, enabled }
  experienceMaxYears: null,
  hardGates: {
    locations: [],
    remoteOnly: false,
    visaRequired: false,
    companyStages: [],
    minSalary: null,
  },
  resumeVariant: "",
  savedAnswers: [], // { id, questionPattern, answer }
};

const JOB_ID_SHAPE = /^[a-z0-9][a-z0-9-]{0,63}_(ashby|greenhouse|lever|vc)_[a-z0-9-]{1,64}$/;

/** Coerce whatever was stored/sent into a complete, type-safe targeting object. */
function normalizeTargeting(input) {
  const t = input && typeof input === "object" ? input : {};
  const threshold = Number(t.matchThreshold);
  const maxYears = t.experienceMaxYears == null ? null : Number(t.experienceMaxYears);
  const gates = t.hardGates && typeof t.hardGates === "object" ? t.hardGates : {};
  const minSalary = gates.minSalary == null ? null : Number(gates.minSalary);
  const strings = (v, limit) => (Array.isArray(v) ? v.map((s) => String(s || "").trim().slice(0, limit)).filter(Boolean) : []);
  return {
    matchThreshold: Number.isFinite(threshold) ? Math.min(100, Math.max(0, Math.round(threshold))) : DEFAULT_TARGETING.matchThreshold,
    roleRules: (Array.isArray(t.roleRules) ? t.roleRules : []).slice(0, 100).map((r, i) => ({
      id: String(r?.id || `rule_${i}`).slice(0, 64),
      pattern: String(r?.pattern || "").slice(0, 200),
      type: r?.type === "exclude" ? "exclude" : "include",
      seniority: r?.seniority ? String(r.seniority).slice(0, 40) : undefined,
      enabled: r?.enabled !== false,
    })).filter((r) => r.pattern),
    experienceMaxYears: maxYears != null && Number.isFinite(maxYears) && maxYears >= 0 ? Math.round(maxYears) : null,
    hardGates: {
      locations: strings(gates.locations, 80).slice(0, 20),
      remoteOnly: !!gates.remoteOnly,
      visaRequired: !!gates.visaRequired,
      companyStages: strings(gates.companyStages, 40).slice(0, 10),
      minSalary: minSalary != null && Number.isFinite(minSalary) && minSalary >= 0 ? Math.round(minSalary) : null,
    },
    resumeVariant: String(t.resumeVariant || "").slice(0, 120),
    savedAnswers: (Array.isArray(t.savedAnswers) ? t.savedAnswers : []).slice(0, 200).map((a, i) => ({
      id: String(a?.id || `ans_${i}`).slice(0, 64),
      questionPattern: String(a?.questionPattern || "").slice(0, 300),
      answer: String(a?.answer || "").slice(0, 2000),
    })).filter((a) => a.questionPattern && a.answer),
  };
}

/** Case-insensitive pattern match; an unparsable regex degrades to substring. */
function patternMatches(pattern, text) {
  const hay = String(text || "");
  try {
    return new RegExp(pattern, "i").test(hay);
  } catch {
    return hay.toLowerCase().includes(String(pattern).toLowerCase());
  }
}

// "5+ years", "5 years", "7-10 years", "seven to ten years" stays out of scope:
// only numerals, because the boards we crawl write them numerically.
const RANGE_YEARS = /(\d+)\s*(?:-|–|—|to)\s*(\d+)\s*\+?\s*years?/gi;
const PLUS_YEARS = /(\d+)\s*\+?\s*years?/gi;

/** The maximum years of experience the text demands, or null when none is stated. */
function parseExperienceYears(text) {
  const s = String(text || "");
  let max = null;
  for (const m of s.matchAll(RANGE_YEARS)) {
    const hi = Math.max(Number(m[1]), Number(m[2]));
    if (Number.isFinite(hi) && (max == null || hi > max)) max = hi;
  }
  for (const m of s.matchAll(PLUS_YEARS)) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && (max == null || n > max)) max = n;
  }
  return max;
}

// Seniority tokens worth noticing in a title, with their canonical ids.
const SENIORITY_TOKENS = [
  { id: "senior", re: /\bsenior\b/i },
  { id: "sr.", re: /\bsr\.?\b/i },
  { id: "iii", re: /\bIII\b/ },
  { id: "staff", re: /\bstaff\b/i },
  { id: "principal", re: /\bprincipal\b/i },
  { id: "lead", re: /\blead\b/i },
  { id: "new grad", re: /\bnew[\s-]?grad(?:uate)?\b/i },
  { id: "intern", re: /\bintern(?:ship)?\b/i },
];

/** The seniority tokens a title carries: ["Senior", "Sr.", "III", "New Grad", "Intern"]. */
function seniorityOf(title) {
  const s = String(title || "");
  return SENIORITY_TOKENS.filter((t) => t.re.test(s)).map((t) => t.id);
}

/**
 * The pre-score gate. Runs before any Gemini/ATS scoring call.
 * posting: { title, location?, remote?, description?|html?, companyStage?,
 *            visaSponsorship?, salaryMin?, salaryMax?, job_id? }
 * Returns { pass, reason } — reason "" when it passes.
 */
function filterPosting(posting, targeting) {
  const t = normalizeTargeting(targeting);
  const title = String(posting?.title || "");
  const rules = t.roleRules.filter((r) => r.enabled);
  const excludes = rules.filter((r) => r.type === "exclude");
  const includes = rules.filter((r) => r.type === "include");

  // (a) an enabled exclude rule wins over everything.
  for (const r of excludes) {
    if (patternMatches(r.pattern, title)) return { pass: false, reason: "excluded-title" };
  }
  // (b) include rules narrow the field; with none configured, everything qualifies.
  if (includes.length && !includes.some((r) => patternMatches(r.pattern, title))) {
    return { pass: false, reason: "no-include-match" };
  }
  // (c) stated experience above the ceiling, from the JD text itself.
  if (t.experienceMaxYears != null) {
    const years = parseExperienceYears(posting?.description || posting?.html || "");
    if (years != null && years > t.experienceMaxYears) return { pass: false, reason: "too-senior" };
  }
  // (d) the hard gates, each under its own name.
  const g = t.hardGates;
  if (g.locations.length) {
    const loc = String(posting?.location || "").toLowerCase();
    if (!loc || !g.locations.some((l) => loc.includes(l.toLowerCase()))) return { pass: false, reason: "location" };
  }
  if (g.remoteOnly && !posting?.remote) return { pass: false, reason: "remote-only" };
  if (g.visaRequired && posting?.visaSponsorship === false) return { pass: false, reason: "visa" };
  if (g.companyStages.length && posting?.companyStage && !g.companyStages.includes(posting.companyStage)) {
    return { pass: false, reason: "company-stage" };
  }
  if (g.minSalary != null) {
    const salary = posting?.salaryMax ?? posting?.salaryMin;
    if (salary != null && Number(salary) < g.minSalary) return { pass: false, reason: "salary" };
  }
  return { pass: true, reason: "" };
}

/** The seniority values a role rule may carry, for the Targeting page dropdown. */
const SENIORITY_OPTIONS = ["any", "intern", "new-grad", "junior", "mid", "senior", "staff", "principal", "lead", "manager", "director"];

/** Sensible starter rules, offered by the Targeting page on first load. */
const SEED_RULES = [
  ...["engineer", "developer", "SDE", "intern", "new grad", "junior", "associate"].map((pattern) => ({
    id: "seed-include-" + pattern.toLowerCase().replace(/\s+/g, "-"),
    pattern, type: "include", enabled: true,
  })),
  ...["senior", "staff", "principal", "lead", "manager", "director", "head of", "VP", "architect", "III", "Sr."].map((pattern) => ({
    id: "seed-exclude-" + pattern.toLowerCase().replace(/\s+/g, "-"),
    pattern, type: "exclude", enabled: true,
  })),
];

const api = { DEFAULT_TARGETING, normalizeTargeting, patternMatches, filterPosting, parseExperienceYears, seniorityOf, SENIORITY_OPTIONS, SEED_RULES, JOB_ID_SHAPE };
if (typeof module === "object" && module.exports) module.exports = api;
if (typeof self === "object") self.Targeting = api;
