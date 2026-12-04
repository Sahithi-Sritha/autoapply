// JSearch (RapidAPI, by OpenWeb Ninja): a search API over the public job boards —
// LinkedIn, Indeed, Glassdoor, ZipRecruiter — which reaches companies no VC portfolio
// or ATS board in this repo lists. Its rows land in `results.directJobs`, so they ride
// the same merge, classification and payload path as every other source and show up on
// the all-jobs lists without any frontend change.
//
//   JSEARCH_API_KEY=... node scraper/scrape.js
//
// Without the key the phase reports `skipped` and the rest of the scrape is unaffected.
// Requests are kept deliberately few: three queries, two pages each, twice a day.

const { jobId } = require("./id");
const { keep, placeRows, isBlockedCompany } = require("./match");

const HOST = "jsearch.p.rapidapi.com";
const TIMEOUT_MS = 20000;

// The site is for early-career computing roles, so the search mirrors the boards'
// own filters: recent postings, at most three years of experience asked, real jobs.
// `countries` is what match.js may bucket a row into — an Indian query can still
// surface a US-listed role, and both lists should see it.
const QUERIES = [
  { query: "software engineer jobs in usa", country: "us", countries: ["US"], numPages: 2 },
  { query: "machine learning engineer jobs in usa", country: "us", countries: ["US"], numPages: 1 },
  { query: "software engineer jobs in india", country: "in", countries: ["US", "IN"], numPages: 1 },
];

const apiKey = () => process.env.JSEARCH_API_KEY || process.env.RAPIDAPI_KEY || null;
const jsearchAvailable = () => !!apiKey();

// JSearch quotes pay against the period it was published in; every list on the site
// reads an annual figure, so the others are converted. Hourly assumes a full year of
// work (2,080 hours) the way US postings conventionally do.
const PERIODS_PER_YEAR = { YEAR: 1, MONTH: 12, WEEK: 52, DAY: 260, HOUR: 2080 };

// Indian rows keep rupee pay only (match.js, inCountry), and the India list renders
// rupees as lakhs per annum — the same convention compactPay reads back.
function payOf(row) {
  const min = Number(row.job_min_salary), max = Number(row.job_max_salary);
  if (!min && !max) return {};
  const currency = String(row.job_salary_currency || "").toUpperCase();
  const factor = PERIODS_PER_YEAR[String(row.job_salary_period || "").toUpperCase()] || null;
  if (currency === "USD" && factor) {
    const lo = Math.round(min * factor), hi = Math.round(max * factor);
    return { salaryMin: lo || null, salaryMax: hi || null };
  }
  if (currency === "INR" && factor) {
    const lpa = (n) => String(Math.round((n * factor) / 1e5 * 10) / 10);
    return { salary: `₹${lpa(min)}–${lpa(max)} LPA` };
  }
  // Any other currency stays as published, annualised only when it already is.
  if (factor === 1) return { salary: `${currency} ${min.toLocaleString()}–${max.toLocaleString()} a year` };
  return {};
}

/** One JSearch row into the shape every other source produces, or null to drop it. */
function mapJob(row, countries) {
  const title = String(row.job_title || "").trim();
  const company = String(row.employer_name || "").trim();
  if (!title || !company || isBlockedCompany({ company })) return null;

  const locations = [row.job_location, row.job_city && row.job_state ? `${row.job_city}, ${row.job_state}` : null, row.job_city]
    .filter(Boolean);
  const hit = keep(title, locations, countries);
  if (!hit) return null;

  // The employer's own apply link beats an aggregator's copy of it.
  const direct = (row.apply_options || []).find((o) => o.is_direct && o.apply_link);
  const url = direct?.apply_link || row.job_apply_link || null;

  const row0 = {
    job_id: jobId({ company, ats: "jsearch", atsId: row.job_id, title, city: hit.city }),
    company,
    title,
    city: hit.city,
    country: hit.country,
    url,
    source: "jsearch",
    ats: "jsearch",
    posted: row.job_posted_at_datetime_utc || null,
    remote: row.job_is_remote === true || /remote/i.test(row.job_location || ""),
    salary: null,
    description: String(row.job_description || "").trim(),
    ...payOf(row),
  };
  return placeRows(row0, hit, (city) => jobId({ company, ats: "jsearch", atsId: `${row.job_id}:${city}`, title, city }));
}

async function getOnce(query, signal, page = 1) {
  const params = new URLSearchParams({
    query, page: String(page), num_pages: "1", date_posted: "week",
    employment_types: "FULLTIME,INTERN", job_requirements: "under_3_years_experience",
  });
  const res = await fetch(`https://${HOST}/search?${params}`, {
    headers: {
      "x-rapidapi-key": apiKey(),
      "x-rapidapi-host": HOST,
      accept: "application/json",
    },
    signal,
  });
  if (res.status === 401 || res.status === 403) throw new Error("JSearch rejected the API key");
  if (res.status === 429) throw new Error("JSearch rate limited");
  if (!res.ok) throw new Error(`JSearch HTTP ${res.status}`);
  const body = await res.json();
  if (body?.status !== "OK") throw new Error(`JSearch status ${body?.status || "unknown"}`);
  // num_pages=1 answers with a bare array; some plans wrap it in { jobs }.
  return Array.isArray(body.data) ? body.data : body.data?.jobs || [];
}

/**
 * Run every query and return { status, reason, jobs } in the site's job shape.
 * One failed query drops that query's rows rather than the whole phase: JSearch is
 * the widest but least curated source here, so a partial answer is still worth having.
 */
async function fetchJsearch({ onEvent = () => {}, queries = QUERIES, fetchFn = getOnce } = {}) {
  if (!jsearchAvailable()) return { status: "skipped", reason: "no JSEARCH_API_KEY", jobs: [] };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  const jobs = [];
  const errors = [];
  try {
    for (const q of queries) {
      onEvent("progress", { phase: "jsearch", query: q.query, state: "scraping" });
      try {
        for (let page = 1; page <= (q.numPages || 1); page++) {
          const rows = await fetchFn(q.query, ctrl.signal, page);
          for (const row of rows || []) {
            const mapped = mapJob(row, q.countries);
            if (mapped) jobs.push(...mapped);
          }
        }
      } catch (err) {
        errors.push(`${q.query}: ${err.message}`);
      }
    }
  } finally {
    clearTimeout(timer);
  }
  onEvent("done-jsearch", { count: jobs.length, errors });

  if (!jobs.length && errors.length) return { status: "error", reason: errors.join("; "), jobs: [] };
  return { status: "ok", reason: errors.length ? errors.join("; ") : null, jobs };
}

module.exports = { fetchJsearch, mapJob, jsearchAvailable, QUERIES };
