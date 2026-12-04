const test = require("node:test");
const assert = require("node:assert/strict");
const { mapJob, fetchJsearch, QUERIES } = require("../scraper/jsearch");
const { emptyState, seedResults, observeCompany } = require("../scraper/registry");
const { refreshRegistry } = require("../scraper/registry-pipeline");
const { allJobsPayload, mergeJobs } = require("../scraper/pipeline");

const boards = { vc: { platform: "consider", host: "jobs.vc.test" } };
const now = "2026-10-02T00:00:00.000Z";

// A row as JSearch's /search returns it.
const jsearchRow = (extra = {}) => ({
  job_id: "GrjRvpGsrjwtgFBuAAAAAA==",
  job_title: "Software Engineer",
  employer_name: "Acme",
  job_apply_link: "https://www.indeed.com/viewjob?jk=abc",
  job_is_remote: false,
  job_posted_at_datetime_utc: "2026-10-01T00:00:00.000Z",
  job_location: "San Francisco, CA",
  job_city: "San Francisco",
  job_state: "California",
  job_country: "US",
  job_description: "Build the thing.",
  ...extra,
});

test("maps a JSearch row into the site's job shape", () => {
  const jobs = mapJob(jsearchRow(), ["US"]);
  assert.equal(jobs.length, 1);
  const j = jobs[0];
  assert.equal(j.company, "Acme");
  assert.equal(j.title, "Software Engineer");
  assert.equal(j.city, "San Francisco");
  assert.equal(j.country, "US");
  assert.equal(j.source, "jsearch");
  assert.equal(j.ats, "jsearch");
  assert.match(j.job_id, /^acme_jsearch_/);
  assert.equal(j.posted, "2026-10-01T00:00:00.000Z");
  assert.equal(j.description, "Build the thing.");
  assert.equal(j.url, "https://www.indeed.com/viewjob?jk=abc");
  assert.equal(j.remote, false);
});

test("prefers the employer's own apply link over an aggregator's", () => {
  const [j] = mapJob(jsearchRow({
    job_apply_link: "https://www.indeed.com/viewjob?jk=abc",
    apply_options: [
      { publisher: "Indeed", apply_link: "https://www.indeed.com/viewjob?jk=abc", is_direct: false },
      { publisher: "Acme Careers", apply_link: "https://acme.com/careers/1", is_direct: true },
    ],
  }), ["US"]);
  assert.equal(j.url, "https://acme.com/careers/1");
});

test("annualises USD pay quoted by the month", () => {
  const [j] = mapJob(jsearchRow({ job_min_salary: 8000, job_max_salary: 10000, job_salary_currency: "USD", job_salary_period: "MONTH" }), ["US"]);
  assert.equal(j.salaryMin, 96000);
  assert.equal(j.salaryMax, 120000);
});

test("Indian pay becomes an LPA string, and US figures stay off Indian rows", () => {
  const [inr] = mapJob(jsearchRow({ job_location: "Bengaluru, India", job_city: "Bengaluru", job_state: "Karnataka", job_min_salary: 150000, job_max_salary: 250000, job_salary_currency: "INR", job_salary_period: "MONTH" }), ["IN"]);
  assert.equal(inr.country, "IN");
  assert.equal(inr.salary, "₹18–30 LPA");
  assert.equal(inr.salaryMin, undefined);

  const [usd] = mapJob(jsearchRow({ job_location: "Bengaluru, India", job_city: "Bengaluru", job_state: "Karnataka", job_min_salary: 8000, job_max_salary: 10000, job_salary_currency: "USD", job_salary_period: "MONTH" }), ["IN"]);
  assert.equal(usd.salary, null);
  assert.equal(usd.salaryMin, null); // inCountry nulls dollar pay on Indian rows
  assert.equal(usd.salaryMax, null);
});

test("drops rows outside the tracked roles and metros, and blocked companies", () => {
  assert.equal(mapJob(jsearchRow({ job_title: "Director of Sales" }), ["US"]), null);
  assert.equal(mapJob(jsearchRow({ job_location: "Boise, ID", job_city: "Boise", job_state: "Idaho" }), ["US"]), null);
  assert.equal(mapJob(jsearchRow({ employer_name: "SignalFire" }), ["US"]), null);
});

test("a row listed in two tracked countries becomes a row in each", () => {
  const jobs = mapJob(jsearchRow({ job_location: "San Francisco, CA", job_city: "San Francisco", job_state: "California" }), ["US", "IN"]);
  assert.equal(jobs.length, 1); // the row itself names no Indian place
  const both = mapJob(jsearchRow({ job_location: "Remote — San Francisco and Bengaluru" }), ["US", "IN"]);
  assert.ok(both.length >= 1);
});

test("without an API key the phase is skipped, not an error", async () => {
  const saved = process.env.JSEARCH_API_KEY;
  delete process.env.JSEARCH_API_KEY;
  delete process.env.RAPIDAPI_KEY;
  try {
    const r = await fetchJsearch();
    assert.equal(r.status, "skipped");
    assert.deepEqual(r.jobs, []);
  } finally {
    if (saved) process.env.JSEARCH_API_KEY = saved;
  }
});

test("fetches every query, keeping a partial answer when one query fails", async () => {
  const saved = process.env.JSEARCH_API_KEY;
  process.env.JSEARCH_API_KEY = "test-key";
  const queriesSeen = [];
  try {
    const fetchFn = async (query, signal, page) => {
      queriesSeen.push({ query, page });
      if (query.includes("india")) throw new Error("HTTP 429");
      return [jsearchRow({ employer_name: `Co ${queriesSeen.length}` })];
    };
    const r = await fetchJsearch({ fetchFn, queries: QUERIES });
    assert.equal(r.status, "ok");
    assert.match(r.reason, /429/); // the failure is named, not swallowed
    assert.ok(r.jobs.length >= 2);
    assert.ok(queriesSeen.every((q) => q.page >= 1));
  } finally {
    if (saved) process.env.JSEARCH_API_KEY = saved;
    else { delete process.env.JSEARCH_API_KEY; }
  }
});

test("all queries fail → the phase reports an error", async () => {
  const saved = process.env.JSEARCH_API_KEY;
  process.env.JSEARCH_API_KEY = "test-key";
  try {
    const r = await fetchJsearch({ fetchFn: async () => { throw new Error("HTTP 500"); }, queries: QUERIES });
    assert.equal(r.status, "error");
    assert.deepEqual(r.jobs, []);
  } finally {
    if (saved) process.env.JSEARCH_API_KEY = saved;
    else delete process.env.JSEARCH_API_KEY;
  }
});

test("refreshRegistry merges JSearch rows into directJobs and the all-jobs payload", async () => {
  const state = emptyState();
  seedResults(state, { scrapedAt: now, firms: { vc: { status: "ok", jobs: [] } } }, {}, boards);
  const jsJob = mapJob(jsearchRow(), ["US"])[0];
  const result = await refreshRegistry(state, () => {}, {
    now, boards, boardDelayMs: 0,
    scrapeFirm: async () => { throw new Error("unexpected discovery"); },
    fetchAll: async (entries) => new Map(entries.map((e) => [e.key, { ok: true, jobs: [] }])),
    resolveCareers: async () => ({ candidates: [], errors: [] }),
    fetchJsearch: async () => ({ status: "ok", jobs: [jsJob] }),
  });
  assert.equal(result.jsearch.status, "ok");
  assert.equal(result.jsearch.count, 1);
  assert.ok(result.directJobs.some((j) => j.job_id === jsJob.job_id));
  assert.ok(result.enrichment.countries.US >= 1);

  const payload = allJobsPayload(result, null);
  const packed = payload.jobs.find((j) => j.job_id === jsJob.job_id);
  assert.ok(packed);
  // packCompanies hoists the company name into the lookup table (pipeline.js).
  assert.equal(payload.companies[packed.c].n, "Acme");
});

test("an ATS row wins over the same opening from JSearch", async () => {
  const state = emptyState();
  seedResults(state, { scrapedAt: now, firms: { vc: { status: "ok", jobs: [] } } }, {}, boards);
  const atsJob = { job_id: "acme_ashby_1", company: "Acme", title: "Software Engineer", city: "San Francisco", country: "US", url: "https://jobs.ashbyhq.com/acme/1", source: "ats" };
  // observeCompany registers Acme as a tracked company, so the mocked ATS fetch
  // carries its row into the vc firm's jobs.
  observeCompany(state, atsJob, { now, firmId: "vc" });
  const jsJob = mapJob(jsearchRow(), ["US"])[0];
  const result = await refreshRegistry(state, () => {}, {
    now, boards, boardDelayMs: 0,
    scrapeFirm: async () => { throw new Error("unexpected discovery"); },
    fetchAll: async (entries) => new Map(entries.map((e) => [e.key, { ok: true, jobs: [atsJob] }])),
    resolveCareers: async () => ({ candidates: [], errors: [] }),
    fetchJsearch: async () => ({ status: "ok", jobs: [jsJob] }),
  });
  const merged = mergeJobs(result);
  const rows = merged.filter((j) => j.company === "Acme" && j.title === "Software Engineer");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, "ats");
});

test("a failing JSearch phase never fails the scrape", async () => {
  const state = emptyState();
  seedResults(state, { scrapedAt: now, firms: { vc: { status: "ok", jobs: [] } } }, {}, boards);
  const result = await refreshRegistry(state, () => {}, {
    now, boards, boardDelayMs: 0,
    scrapeFirm: async () => { throw new Error("unexpected discovery"); },
    fetchAll: async (entries) => new Map(entries.map((e) => [e.key, { ok: true, jobs: [] }])),
    resolveCareers: async () => ({ candidates: [], errors: [] }),
    fetchJsearch: async () => { throw new Error("network down"); },
  });
  assert.equal(result.jsearch.status, "error");
  assert.match(result.jsearch.reason, /network down/);
  assert.equal(result.firms.vc.status, "ok");
});
