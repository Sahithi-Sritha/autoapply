const test = require("node:test");
const assert = require("node:assert/strict");

// The provider is read once at module load, so this file pins it to gemini before
// requiring anything, and runs as its own process (node --test runs files apart).
process.env.AI_PROVIDER = "gemini";
process.env.GEMINI_MODEL = "gemini-test-model";

const gemini = require("../shared/gemini");
const jev = require("../shared/jev");
const { requestFor, parseAssessment, MODEL, PROVIDER, PROVIDER_TAG } = jev;

const resume = "Senior engineer.\nBuilt distributed services in Go handling 50k requests per second.\nLed a Kubernetes migration that cut deploys to ten minutes.\nWrote Terraform modules for AWS networking.";
const job = {
  job_id: "x",
  title: "Backend Engineer",
  html: "<p><strong>Requirements</strong></p><ul><li>Experience building distributed services in Go</li><li>Hands-on Kubernetes experience in production</li></ul>" +
    "<p><strong>Benefits</strong></p><ul><li>Health insurance for you and your family</li></ul>",
};

// A fetch double speaking Gemini's REST shape: it records the request and answers
// every question correctly, choosing `pick` where a fragment matches.
function geminiFetch(request, { pick = {}, conf = 0.9 } = {}) {
  return async (model, key, body) => {
    request.calls.push({ model, key, body });
    const answers = Object.entries(body.questions).map(([id, q]) => {
      const frag = Object.keys(pick).find((f) => q.instructions.includes(f));
      const choice = frag ? pick[frag] : (id.startsWith("e_") ? "none" : "unclear");
      const options = Object.keys(q.criteria);
      const probs = options.map((o) => ({ option: o, probability: o === choice ? conf : (1 - conf) / (options.length - 1) }));
      return { id, choice, confidence: conf, probabilities: probs };
    });
    return {
      candidates: [{ content: { parts: [{ text: JSON.stringify({ answers }) }] } }],
      usageMetadata: { promptTokenCount: 1234, candidatesTokenCount: 567 },
    };
  };
}

test("the provider switch selects Gemini end to end", () => {
  assert.equal(PROVIDER, "gemini");
  assert.equal(MODEL, "gemini-test-model");
  assert.equal(PROVIDER_TAG, "+gemini");
  assert.equal(jev.RUBRIC_VERSION, "resume-fit-v4+gemini");
  assert.equal(jev.apiKeyFor({ GEMINI_API_KEY: "g" }), "g");
  assert.equal(jev.apiKeyFor({ TYPESAFE_API_KEY: "t" }), undefined);
});

test("assess() sends the request through Gemini and parses the assessment", async () => {
  const seen = { calls: [] };
  const out = await jev.assess(resume, job, { fetch: geminiFetch(seen), apiKey: "test-key" });
  const call = seen.calls[0];
  assert.equal(call.model, "gemini-test-model");
  assert.equal(call.body.model, "gemini-test-model"); // rewritten in place, honestly stored
  assert.ok(call.body.questions["c_q0"] && call.body.questions["e_q0"]);
  assert.match(call.body.state.resume, /Kubernetes/);
  assert.equal(out.model, "gemini-test-model");
  assert.ok(out.score > 0 && out.score <= 100);
  assert.equal(out.rubricVersion, "resume-fit-v4+gemini");
  const go = out.findings.find((f) => f.text.includes("in Go"));
  assert.ok(go, "the Go requirement was judged");
});

test("the answer shapes match what jev's own parsing demands", async () => {
  const seen = { calls: [] };
  const request = requestFor(resume, job);
  const result = await gemini.post(request.body, { fetch: geminiFetch(seen) });
  for (const id of Object.keys(request.body.questions)) {
    const a = result.answers[id];
    assert.equal(a.type, "choice");
    assert.ok(Object.keys(a.probabilities).every((k) => Object.keys(request.body.questions[id].criteria).includes(k)));
    assert.ok(Math.abs(Object.values(a.probabilities).reduce((x, y) => x + y, 0) - 1) < 0.02);
  }
  assert.deepEqual(result.usage, { input_tokens: 1234, output_tokens: 567 });
});

test("probabilities are renormalized over the question's own options", async () => {
  const request = requestFor(resume, job);
  const target = "c_" + request.items[0].id; // items carry ids like q0
  const fetchFn = async (model, key, body) => ({
    candidates: [{ content: { parts: [{ text: JSON.stringify({ answers: Object.entries(body.questions).map(([qid, q]) => {
      const options = Object.keys(q.criteria);
      if (qid !== target) return { id: qid, choice: options[0], confidence: 0.9, probabilities: [{ option: options[0], probability: 1 }] };
      // names an option that does not exist and omits two that do
      return { id: qid, choice: "shown", confidence: 0.8, probabilities: [{ option: "shown", probability: 0.6 }, { option: "nonsense", probability: 0.4 }] };
    }) }) }] } }],
  });
  const result = await gemini.post(request.body, { fetch: fetchFn });
  const p = result.answers[target].probabilities;
  assert.ok(Math.abs(Object.values(p).reduce((x, y) => x + y, 0) - 1) < 0.02);
  assert.equal(p.nonsense, undefined);
  assert.ok(p.shown > 0.99);
});

test("an option outside the criteria, or a missing answer, fails the request", async () => {
  const request = requestFor(resume, job);
  const badChoice = async () => ({
    candidates: [{ content: { parts: [{ text: JSON.stringify({ answers: Object.entries(request.body.questions).map(([qid, q]) => (
      { id: qid, choice: qid === "c_q0" ? "maybe" : Object.keys(q.criteria)[0], confidence: 0.9, probabilities: [{ option: Object.keys(q.criteria)[0], probability: 1 }] }
    )) }) }] } }],
  });
  await assert.rejects(gemini.post(request.body, { fetch: badChoice }), (err) => err.status === 502);

  const partial = async () => ({
    candidates: [{ content: { parts: [{ text: JSON.stringify({ answers: [] }) }] } }],
  });
  await assert.rejects(gemini.post(request.body, { fetch: partial }), (err) => err.status === 502);
});

test("a blocked or empty Gemini response fails with the service's own wording", async () => {
  const request = requestFor(resume, job);
  const blocked = async () => ({ promptFeedback: { blockReason: "SAFETY" }, candidates: [] });
  await assert.rejects(gemini.post(request.body, { fetch: blocked }), (err) => err.status === 502 && /SAFETY/.test(err.message));
  const unparseable = async () => ({ candidates: [{ content: { parts: [{ text: "not json" }] } }] });
  await assert.rejects(gemini.post(request.body, { fetch: unparseable }), (err) => err.status === 502);
});

test("a rate limit is retried once, then the typed error surfaces", async () => {
  const request = requestFor(resume, job);
  let calls = 0;
  const limited = async () => { calls++; const e = new Error("rate limited"); e.status = 429; throw e; };
  await assert.rejects(gemini.post(request.body, { fetch: limited }), (err) => err.status === 429);
  assert.equal(calls, 2);
});

test("a missing or misnamed probability table is rebuilt from the stated choice", async () => {
  const request = requestFor(resume, job);
  // The 3.5 flash-lite answers sometimes carry no usable probabilities at all —
  // only a choice and a confidence. The distribution is rebuilt from that pair
  // instead of failing the posting.
  const noProbs = async (model, key, body) => ({
    candidates: [{ content: { parts: [{ text: JSON.stringify({ answers: Object.entries(body.questions).map(([qid, q]) => (
      { id: qid, choice: qid.startsWith("e_") ? "none" : "shown", confidence: 0.9 }
    )) }) }] } }],
    usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
  });
  const result = await gemini.post(request.body, { fetch: noProbs });
  const target = Object.keys(request.body.questions).find((id) => id.startsWith("c_"));
  const p = result.answers[target].probabilities;
  assert.ok(Math.abs(Object.values(p).reduce((x, y) => x + y, 0) - 1) < 0.001);
  assert.ok(p.shown > 0.5);

  // A differently-cased or padded option name still matches its criterion.
  const sloppy = async (model, key, body) => ({
    candidates: [{ content: { parts: [{ text: JSON.stringify({ answers: Object.entries(body.questions).map(([qid, q]) => {
      const choice = qid.startsWith("e_") ? " NONE " : " Shown ";
      const options = Object.keys(q.criteria);
      return { id: qid, choice, confidence: 0.9, probabilities: options.map((o, i) => ({ option: i === 0 ? choice : o, probability: i === 0 ? 0.9 : 0.1 })) };
    }) }) }] } }],
    usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
  });
  const sloppyResult = await gemini.post(request.body, { fetch: sloppy });
  assert.equal(sloppyResult.answers[target].choice, "shown");
});

test("a choice outside the criteria still fails even with a confidence", async () => {
  const request = requestFor(resume, job);
  const badChoice = async (model, key, body) => ({
    candidates: [{ content: { parts: [{ text: JSON.stringify({ answers: Object.entries(body.questions).map(([qid, q]) => (
      { id: qid, choice: qid === "c_q0" ? "maybe" : Object.keys(q.criteria)[0], confidence: 0.9 }
    )) }) }] } }],
  });
  await assert.rejects(gemini.post(request.body, { fetch: badChoice }), (err) => err.status === 502);
});
