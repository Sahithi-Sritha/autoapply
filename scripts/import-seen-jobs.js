#!/usr/bin/env node
// Bring the postings the auto-apply button already sent into data/applied.json.
//
//   node scripts/import-seen-jobs.js            # import what is missing
//   node scripts/import-seen-jobs.js --dry-run  # say what it would import
//
// apply-one.py records every posting it touched in autoapply/data/seen_jobs.json (so the
// scheduled hunt never repeats it). That file predates the Applied page, so applications
// made before it are only in there: `manual:<url>` entries. This copies those across,
// with the title and company looked up in data/results.json where the posting is still
// listed.
//
// What it cannot know, it does not invent: the outcome of an old run was never recorded,
// so each imported row is "submitted" with a note saying so, and its date is the seen
// file's own timestamp (the last write, so an upper bound on when it happened). Re-running
// is safe — upsert matches on the posting, so nothing is duplicated or re-dated.
const fs = require("fs");
const path = require("path");
const applied = require("../shared/applied");

const ROOT = path.join(__dirname, "..");
const SEEN = path.join(ROOT, "autoapply", "data", "seen_jobs.json");
const RESULTS = path.join(ROOT, "data", "results.json");
const OUT = path.join(ROOT, "data", "applied.json");
const NOTE = "Imported from the bot's seen list: this run happened before the Applied page existed, so its outcome was not recorded.";

// A posting that has left the scrape has no title or company left to read, but its
// board's own URL still names the company: jobs.ashbyhq.com/Wisdom-AI/<id>. That is the
// employer's spelling of itself, not a guess — the row keeps a note saying where it came
// from, and the title stays empty rather than invented.
function companyFromUrl(url) {
  try {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    const slug = parts[0] || "";
    if (!slug || /^[0-9a-f-]{16,}$/i.test(slug)) return "";
    return slug.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).trim();
  } catch {
    return "";
  }
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}

// Every posting the scrape knows about, keyed the way shared/applied.js keys a record, so
// a URL from seen_jobs.json finds its title and company even with tracking on it.
function jobsByKey() {
  const byKey = new Map();
  const results = readJson(RESULTS, {});
  const lists = [results.directJobs, results.discovery];
  for (const firm of Object.values(results.firms || {})) lists.push(firm.allJobs, firm.jobs);
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const job of list) {
      if (!job || typeof job.url !== "string") continue;
      const key = applied.keyFor(job.url);
      if (!byKey.has(key)) {
        byKey.set(key, {
          url: job.url,
          title: job.title || "",
          company: job.company || job.company_name || "",
          ats: job.ats || undefined,
        });
      }
    }
  }
  return byKey;
}

function main() {
  const dry = process.argv.includes("--dry-run");
  const seen = readJson(SEEN, []);
  const entries = Array.isArray(seen) ? seen : Object.keys(seen || {});
  const urls = entries
    .map((entry) => (typeof entry === "string" ? entry : ""))
    .filter((entry) => entry.startsWith("manual:http"))
    .map((entry) => entry.slice("manual:".length));
  if (!urls.length) {
    console.log("Nothing to import: autoapply/data/seen_jobs.json has no manual postings.");
    return;
  }

  const known = jobsByKey();
  const existing = readJson(OUT, { applications: [] });
  let list = Array.isArray(existing.applications) ? existing.applications : [];
  const before = list.length;
  // The file's own write time: the last manual apply is the last thing that touched it.
  let appliedAt = Date.now();
  try { appliedAt = fs.statSync(SEEN).mtimeMs; } catch { /* keep now */ }

  // Upsert every one of them, not just the unknown ones: the merge fills a blank title or
  // company (a posting that has since left the scrape) without touching what is already
  // there, and never re-dates an application.
  const known_keys = new Set(list.map((item) => item.id));
  let created = 0;
  for (const url of urls) {
    if (!known_keys.has(applied.keyFor(url))) created += 1;
    const job = known.get(applied.keyFor(url)) || {};
    list = applied.upsert(list, {
      url: job.url || url,
      title: job.title || "",
      company: job.company || companyFromUrl(job.url || url),
      ats: job.ats,
      status: "submitted",
      note: NOTE,
      appliedAt: new Date(appliedAt).toISOString(),
    }, appliedAt).list;
  }

  if (!dry) {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify({ applications: applied.sort(list) }, null, 2) + "\n");
  }
  console.log(`${dry ? "Would add" : "Added"} ${created} new posting(s) to data/applied.json; ` +
    `${urls.length - created} were already there (blanks filled, nothing re-dated).`);
  for (const item of applied.sort(list).slice(0, Math.max(created, 3))) {
    console.log(`  ${item.company || "(unknown company)"} — ${item.title || item.url}`);
  }
}

main();
