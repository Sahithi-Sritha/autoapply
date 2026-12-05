const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { evaluateEligibility, processCandidate } = require("../autoapply/smart-apply");

const SAMPLE_RESUME = "Sahithi Nagandla\nSoftware Engineer with experience in TypeScript, Node.js, Python, Postgres, AWS, and React.\nBuilt distributed APIs and backend services.";
const SAMPLE_JOB = {
  id: "ashby:acme:1",
  title: "Software Engineer",
  company_name: "Acme",
  ats: "ashby",
  url: "https://jobs.ashbyhq.com/acme/1",
  html: "<p>We are looking for a Software Engineer with experience in TypeScript, Kubernetes, GraphQL, and distributed backend systems at scale.</p>",
};

test("evaluateEligibility enforces the 80% match threshold", () => {
  assert.equal(evaluateEligibility({ score: 79 }, 80).eligible, false);
  assert.equal(evaluateEligibility({ score: 80 }, 80).eligible, true);
  assert.equal(evaluateEligibility({ score: 92 }, 80).eligible, true);
  assert.equal(evaluateEligibility({}, 80).eligible, false);
});

test("processCandidate skips <80% jobs on cron runs and sends a fit_warning notification", async () => {
  let appliedCalled = false;
  const recorded = [];
  const res = await processCandidate({
    job: SAMPLE_JOB,
    mode: "cron",
    resumeText: SAMPLE_RESUME,
    minScore: 80,
    deps: {
      hasModel: true,
      assess: async () => ({ score: 72, findings: [{ kind: "required", status: "unclear", text: "Kubernetes" }] }),
      apply: () => { appliedCalled = true; return { status: "submitted" }; },
      record: async (payload) => { recorded.push(payload); return { recorded: true }; },
    },
  });
  assert.equal(res.action, "skipped");
  assert.equal(res.matchScore, 72);
  assert.equal(appliedCalled, false);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].recordApplication, false);
  assert.equal(recorded[0].notification.kind, "fit_warning");
});

test("processCandidate tailors resume keywords, renders PDF, applies, and records >=80% matches", async () => {
  let receivedResumePath = null;
  let pdfFileExistedDuringApply = false;
  const recorded = [];
  const res = await processCandidate({
    job: SAMPLE_JOB,
    mode: "cron",
    resumeText: SAMPLE_RESUME,
    minScore: 80,
    deps: {
      hasModel: true,
      forceTailor: true,
      assess: async () => ({
        score: 86,
        findings: [
          { kind: "required", status: "shown", text: "TypeScript and backend systems" },
          { kind: "required", status: "partial", text: "Kubernetes and GraphQL APIs" },
        ],
      }),
      tailor: async (body, job, keywords) => {
        assert.ok(keywords.some((k) => /kubernetes|graphql/i.test(k)));
        return { body: body + "\nWorked with Kubernetes and GraphQL.", added: ["Kubernetes", "GraphQL"], notes: "" };
      },
      apply: (job, pdfPath) => {
        receivedResumePath = pdfPath;
        pdfFileExistedDuringApply = !!(pdfPath && fs.existsSync(pdfPath) && fs.readFileSync(pdfPath).slice(0, 4).toString() === "%PDF");
        return { status: "submitted", detail: "ok", filled: [{ field: "Email", value: "a@b.com" }], questions: [], resume: "tailored.pdf" };
      },
      record: async (payload) => { recorded.push(payload); return { recorded: true }; },
    },
  });
  assert.equal(res.action, "submitted");
  assert.equal(res.matchScore, 86);
  assert.deepEqual(res.tailoredKeywords, ["Kubernetes", "GraphQL"]);
  assert.ok(receivedResumePath && pdfFileExistedDuringApply);
  assert.equal(fs.existsSync(receivedResumePath), false, "temporary tailored PDF is cleaned up after apply");
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].recordApplication, true);
  assert.equal(recorded[0].matchScore, 86);
  assert.equal(recorded[0].notification.kind, "applied");
});
