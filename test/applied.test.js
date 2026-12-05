const test = require("node:test");
const assert = require("node:assert/strict");
const applied = require("../shared/applied");

const JOB = { url: "https://jobs.ashbyhq.com/Acme/0974?utm_source=x#apply", title: "Software Engineer", company: "Acme", ats: "ashby" };

test("the same posting with different tracking is one record", () => {
  assert.equal(applied.cleanUrl(JOB.url), "https://jobs.ashbyhq.com/Acme/0974");
  assert.equal(applied.keyFor(JOB.url), applied.keyFor("https://jobs.ashbyhq.com/acme/0974/"));
  assert.notEqual(applied.keyFor(JOB.url), applied.keyFor("https://jobs.ashbyhq.com/acme/0975"));
});

test("a submitted posting is dated; a needs_review stop is not", () => {
  assert.ok(applied.normalise({ ...JOB, status: "submitted" }).appliedAt);
  assert.equal(applied.normalise({ ...JOB, status: "needs_review" }).appliedAt, null);
});

test("an unknown status is submitted, not a new status", () => {
  assert.equal(applied.normalise({ ...JOB, status: "hired!!" }).status, "submitted");
});

test("re-running a posting keeps the date it first went out and records the move", () => {
  const first = applied.upsert([], { ...JOB, status: "submitted" }, Date.parse("2026-01-01T10:00:00Z"));
  const again = applied.upsert(first.list, { ...JOB, status: "interview" }, Date.parse("2026-01-20T10:00:00Z"));
  assert.equal(again.created, false);
  assert.equal(again.list.length, 1);
  assert.equal(again.record.appliedAt, "2026-01-01T10:00:00.000Z");
  assert.deepEqual(again.record.history.map((h) => h.status), ["submitted", "interview"]);
  assert.equal(again.record.status, "interview");
});

test("a later run fills in what the first one did not know, and never blanks it", () => {
  const first = applied.upsert([], { url: JOB.url, status: "submitted" }, 1);
  const filled = applied.upsert(first.list, { ...JOB, status: "submitted", note: "Referred by Sam" }, 2);
  assert.equal(filled.record.title, "Software Engineer");
  assert.equal(filled.record.company, "Acme");
  assert.equal(filled.record.note, "Referred by Sam");
  const blank = applied.upsert(filled.list, { url: JOB.url, title: "", company: "" }, 3);
  assert.equal(blank.record.title, "Software Engineer");
  assert.equal(blank.record.company, "Acme");
  assert.equal(blank.record.note, "Referred by Sam");
});

test("the summary counts every status, online assessments, rejection levels, and what is still in play", () => {
  let list = [];
  for (const [i, status] of ["submitted", "oa", "screening", "interview", "offer", "rejected", "needs_review", "submitted"].entries()) {
    list = applied.upsert(list, { url: `https://jobs.ashbyhq.com/Acme/${i}`, status }, i + 1).list;
  }
  // Move one OA application to rejected and confirm rejectedAtStage records 'oa'
  list = applied.upsert(list, { url: "https://jobs.ashbyhq.com/Acme/99", status: "oa" }, 10).list;
  list = applied.upsert(list, { url: "https://jobs.ashbyhq.com/Acme/99", status: "rejected" }, 11).list;
  const s = applied.summary(list);
  assert.equal(s.total, 9);
  assert.equal(s.active, 5);
  assert.equal(s.oa, 1);
  assert.equal(s.offer, 1);
  assert.equal(s.needs_review, 1);
  assert.equal(s.rejectedByStage.oa, 1);
  assert.equal(s.rejectedByStage.submitted, 1);
  assert.equal(s.funnel.oa, 2);
});

test("the newest move sorts first", () => {
  let list = applied.upsert([], { ...JOB, status: "submitted" }, Date.parse("2026-01-01T00:00:00Z")).list;
  list = applied.upsert(list, { url: "https://jobs.lever.co/acme/2", status: "submitted" }, Date.parse("2026-02-01T00:00:00Z")).list;
  assert.equal(applied.sort(list)[0].url, "https://jobs.lever.co/acme/2");
});

test("the board is read off the posting's address", () => {
  assert.equal(applied.atsFor("https://jobs.ashbyhq.com/Acme/1?utm=x"), "ashby");
  assert.equal(applied.atsFor("https://boards.greenhouse.io/acme/jobs/1"), "greenhouse");
  assert.equal(applied.atsFor("https://jobs.lever.co/acme/1"), "lever");
  assert.equal(applied.atsFor("https://acme.com/careers/1"), null);
  // An explicit ats from the caller still wins over the guess.
  assert.equal(applied.normalise({ url: "https://acme.com/1", ats: "lever" }).ats, "lever");
});

test("a meaningful query is part of the posting; tracking is not", () => {
  // A Greenhouse embed names its job in the query, so two tokens are two postings.
  const a = "https://boards.greenhouse.io/embed/job_app?for=acme&token=111";
  const b = "https://boards.greenhouse.io/embed/job_app?for=acme&token=222";
  assert.notEqual(applied.keyFor(a), applied.keyFor(b));
  assert.equal(applied.keyFor(a), applied.keyFor(a + "&utm_source=mail"));
  // The stored address keeps what makes the link work.
  const stored = applied.normalise({ url: a + "&utm_campaign=x&gh_src=y", status: "submitted" }).url;
  assert.equal(stored, a);
});

test("a path's case is left alone, but not the id's", () => {
  assert.equal(applied.cleanUrl("https://jobs.lever.co/Acme/AbC123"), "https://jobs.lever.co/Acme/AbC123");
  assert.equal(applied.keyFor("https://jobs.lever.co/Acme/AbC123"), applied.keyFor("https://jobs.lever.co/acme/abc123"));
});
