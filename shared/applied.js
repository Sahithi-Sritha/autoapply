// Every application the bot sent (or stopped short of sending), and how far it has got.
//
// Loaded by the dev server (Node) and by the Applied page (a plain <script>), so both
// agree on what a status means and what "further along" is. The record itself is one
// JSON file beside the rest of data/ (data/applied.json), written only by the dev
// server: the auto-apply runner posts its outcome there and the page changes it.
//
// A record is one posting:
//   { id, url, title, company, ats, status, note, appliedAt, updatedAt, history }
// `appliedAt` is null until something actually went out (a "needs_review" stop did not
// submit); `history` keeps every status change, newest last, so progress is not lost
// when a status is corrected.
(function (root, factory) {
  const api = factory();
  // The page first: a bundler that sees module.exports below may wrap this file in its
  // own module object, and then the CJS branch would win in a browser and leave
  // self.AppliedJobs unset. In Node there is no window, so the require branch runs.
  if (typeof window !== "undefined") root.AppliedJobs = api;
  else if (typeof module === "object" && module.exports) module.exports = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // The stages, in the order an application moves through them. `step` is the position
  // on the five-step track the page draws; "needs_review" is before the track (nothing
  // was sent) and rejected/withdrawn are off it (with rejectedAtStage preserving which
  // stage the rejection happened at).
  const STATUSES = [
    { id: "needs_review", label: "Needs your review", step: 0, tone: "attention", done: false },
    { id: "ready", label: "Ready — applies next run", step: 0, tone: "open", done: false },
    { id: "error", label: "Couldn't apply", step: 0, tone: "attention", done: false },
    { id: "submitted", label: "Applied", step: 1, tone: "open", done: false },
    { id: "oa", label: "Online assessment", step: 2, tone: "attention", done: false },
    { id: "screening", label: "Screening", step: 3, tone: "open", done: false },
    { id: "interview", label: "Interviewing", step: 4, tone: "open", done: false },
    { id: "offer", label: "Offer", step: 5, tone: "good", done: true },
    { id: "rejected", label: "Rejected", step: 5, tone: "muted", done: true },
    { id: "withdrawn", label: "Withdrawn", step: 5, tone: "muted", done: true },
  ];
  const STEPS = 5;
  const STATUS_IDS = STATUSES.map((s) => s.id);
  const ACTIVE_STAGES = ["submitted", "oa", "screening", "interview"];
  const REJECTION_LEVELS = ["submitted", "oa", "screening", "interview", "needs_review"];

  /** The status record; unknown ids fall back to "submitted" rather than inventing one. */
  function statusInfo(id) {
    return STATUSES.find((s) => s.id === id) || STATUSES[1];
  }
  const isStatus = (id) => STATUS_IDS.includes(id);

  // Tracking parameters differ per click and would create a second record for the same
  // posting; the address without them is the posting. Only known tracking is dropped:
  // a Greenhouse embed or a Lever post can carry a query that is part of which job it
  // is (`token`, `gh_jid`), and the path keeps its case, because some boards do.
  const TRACKING = /^(utm_|gh_src$|ref$|source$|trk$|trackingid$|lever-source$|fbclid$|gclid$|mc_cid$|mc_eid$)/i;
  function cleanUrl(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    try {
      const u = new URL(/^[a-z][\w+.-]*:/i.test(s) ? s : "https://" + s);
      if (u.protocol !== "http:" && u.protocol !== "https:") return "";
      u.hash = "";
      for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
      u.pathname = u.pathname.replace(/\/+$/, "") || "/";
      return u.toString();
    } catch {
      return "";
    }
  }

  /** The record's stable id: the posting's address, case-folded, without its tracking. */
  function keyFor(url) {
    let h = 0x811c9dc5;
    const s = cleanUrl(url).toLowerCase();
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return ((h >>> 0).toString(16)).padStart(8, "0");
  }

  /** The board a posting lives on, read off its address; null when it is not one of the three. */
  function atsFor(url) {
    let host = "";
    try { host = new URL(cleanUrl(url)).hostname; } catch { return null; }
    if (/(^|\.)ashbyhq\.com$/.test(host)) return "ashby";
    if (/(^|\.)greenhouse\.io$/.test(host)) return "greenhouse";
    if (/(^|\.)lever\.co$/.test(host)) return "lever";
    return null;
  }

  const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");

  // What the bot typed, field by field: the form's own wording, the value it put there.
  // Clipped so one long answer cannot make the file unreadable; the last fill is the one
  // worth keeping, so a re-run replaces the list rather than growing it.
  function filledList(input) {
    if (!Array.isArray(input)) return [];
    return input
      .filter((f) => f && typeof f.field === "string" && f.value != null)
      .map((f) => ({ field: text(f.field, 300), value: text(String(f.value), 1000) }))
      .filter((f) => f.field && f.value)
      .slice(0, 60);
  }

  const questionList = (input) =>
    Array.isArray(input) ? input.filter((q) => typeof q === "string" && q.trim()).map((q) => text(q, 300)).slice(0, 40) : [];

  const keywordList = (input) =>
    Array.isArray(input) ? input.filter((k) => typeof k === "string" && k.trim()).map((k) => text(k, 60)).slice(0, 40) : [];

  const cleanScore = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && v !== null && v !== "" ? Math.max(0, Math.min(100, Math.round(n))) : null;
  };

  /**
   * A record from whatever the caller knows. Missing pieces stay empty rather than
   * becoming "undefined" on the page; the id comes from the URL so the same posting
   * updates one record however many times it is seen.
   */
  function normalise(input, now = Date.now()) {
    const url = cleanUrl(input?.url) || text(input?.url, 2048);
    const status = isStatus(input?.status) ? input.status : "submitted";
    const NOT_SENT = new Set(["needs_review", "ready", "error"]);
    const appliedAt = input?.appliedAt
      ? new Date(input.appliedAt).toISOString()
      : NOT_SENT.has(status) ? null : new Date(now).toISOString();
    const rejectedAtStage = status === "rejected" && REJECTION_LEVELS.includes(input?.rejectedAtStage)
      ? input.rejectedAtStage
      : null;
    return {
      id: keyFor(url),
      url,
      // Where the application came from: found by the runner, or a link the owner
      // pasted. Anything unknown reads as scraped rather than inventing a kind.
      source: input?.source === "manual-link" ? "manual-link" : "scraped",
      jobId: /^[a-z0-9][a-z0-9-]{0,63}_(ashby|greenhouse|lever|vc)_[a-z0-9-]{1,64}$/.test(input?.id || "") ? input.id : null,
      title: text(input?.title, 300),
      company: text(input?.company, 200),
      ats: text(input?.ats, 40).toLowerCase() || atsFor(url),
      status,
      rejectedAtStage,
      matchScore: cleanScore(input?.matchScore),
      tailoredKeywords: keywordList(input?.tailoredKeywords),
      note: text(input?.note, 2000),
      resume: text(input?.resume, 200),
      filled: filledList(input?.filled),
      questions: questionList(input?.questions),
      appliedAt,
      updatedAt: new Date(now).toISOString(),
      history: Array.isArray(input?.history) ? input.history.slice(-50) : [],
    };
  }

  /**
   * The list with this record added or updated. A posting already on the list keeps its
   * `appliedAt` (the date that matters) and gains the new status in its history — the
   * bot re-running a posting must not move the date it first went out.
   */
  function upsert(list, input, now = Date.now()) {
    const fresh = normalise(input, now);
    const items = Array.isArray(list) ? list.slice() : [];
    const at = items.findIndex((item) => item.id === fresh.id);
    if (at === -1) {
      fresh.history = [{ status: fresh.status, at: fresh.updatedAt }];
      items.push(fresh);
      return { list: sort(items), created: true, record: fresh };
    }
    const existing = items[at];
    const status = input?.status && isStatus(input.status) ? input.status : existing.status;
    const changed = status !== existing.status;
    let rejectedAtStage = existing.rejectedAtStage || null;
    if (status === "rejected") {
      if (REJECTION_LEVELS.includes(input?.rejectedAtStage)) {
        rejectedAtStage = input.rejectedAtStage;
      } else if (changed && REJECTION_LEVELS.includes(existing.status)) {
        rejectedAtStage = existing.status;
      } else if (!rejectedAtStage) {
        const prev = [...(existing.history || [])].reverse().find((h) => REJECTION_LEVELS.includes(h.status));
        rejectedAtStage = prev ? prev.status : "submitted";
      }
    } else if (changed) {
      rejectedAtStage = null;
    }
    const merged = {
      ...existing,
      // A later run fills in what the first one did not know, but never blanks a field.
      title: fresh.title || existing.title,
      company: fresh.company || existing.company,
      ats: fresh.ats || existing.ats,
      note: input?.note === undefined ? existing.note : fresh.note,
      // The run that just finished is the one that knows what it typed and which file
      // it sent; a status change from the page passes neither and must not blank them.
      resume: fresh.resume || existing.resume,
      matchScore: fresh.matchScore !== null ? fresh.matchScore : (existing.matchScore ?? null),
      tailoredKeywords: fresh.tailoredKeywords.length ? fresh.tailoredKeywords : (existing.tailoredKeywords || []),
      filled: fresh.filled.length ? fresh.filled : existing.filled || [],
      questions: fresh.questions.length ? fresh.questions : existing.questions || [],
      status,
      rejectedAtStage,
      appliedAt: existing.appliedAt || (status === "needs_review" ? null : fresh.appliedAt),
      updatedAt: fresh.updatedAt,
      history: changed ? [...(existing.history || []), { status, at: fresh.updatedAt }].slice(-50) : existing.history || [],
    };
    items[at] = merged;
    return { list: sort(items), created: false, record: merged };
  }

  // Newest activity first: a posting that moved today outranks one that has not moved
  // in a month, whatever stage it reached.
  function sort(list) {
    return (Array.isArray(list) ? list.slice() : []).sort((a, b) => {
      const at = Date.parse(b.updatedAt) || 0;
      const bt = Date.parse(a.updatedAt) || 0;
      if (at !== bt) return at - bt;
      return String(a.company || "").localeCompare(String(b.company || ""));
    });
  }

  /** Counts for the top of the page: one per status, rejection levels, funnel reached, and active count. */
  function summary(list) {
    const counts = Object.fromEntries(STATUS_IDS.map((id) => [id, 0]));
    const rejectedByStage = { submitted: 0, oa: 0, screening: 0, interview: 0, needs_review: 0 };
    const funnel = { applied: 0, oa: 0, screening: 0, interview: 0, offer: 0 };
    for (const item of Array.isArray(list) ? list : []) {
      const id = isStatus(item?.status) ? item.status : "submitted";
      counts[id] += 1;
      const seen = new Set((item?.history || []).map((h) => h.status));
      seen.add(id);
      if (item?.rejectedAtStage) seen.add(item.rejectedAtStage);
      if (id === "rejected") {
        const lvl = REJECTION_LEVELS.includes(item?.rejectedAtStage) ? item.rejectedAtStage : "submitted";
        rejectedByStage[lvl] = (rejectedByStage[lvl] || 0) + 1;
      }
      if (item?.appliedAt || seen.has("submitted") || seen.has("oa") || seen.has("screening") || seen.has("interview") || seen.has("offer")) {
        funnel.applied += 1;
      }
      if (seen.has("oa")) funnel.oa += 1;
      if (seen.has("screening")) funnel.screening += 1;
      if (seen.has("interview")) funnel.interview += 1;
      if (seen.has("offer")) funnel.offer += 1;
    }
    const active = counts.submitted + counts.oa + counts.screening + counts.interview;
    const focus = counts.needs_review + counts.oa + counts.screening + counts.interview;
    return { total: (list || []).length, active, focus, ...counts, rejectedByStage, funnel };
  }

  return { STATUSES, STEPS, STATUS_IDS, ACTIVE_STAGES, REJECTION_LEVELS, statusInfo, isStatus, cleanUrl, atsFor, keyFor, normalise, upsert, sort, summary };
});
