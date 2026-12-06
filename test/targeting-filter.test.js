// The pre-score filter and its parsing, pure and offline. The cases here are the
// contract: "5+ years", "7-10 years", "Senior", "Sr.", "III", "New Grad", "Intern".
const test = require("node:test");
const assert = require("node:assert/strict");
const T = require("../shared/targeting.js");

test("parseExperienceYears reads '5+ years'", () => {
  assert.equal(T.parseExperienceYears("You need 5+ years of experience."), 5);
});

test("parseExperienceYears reads '7-10 years' as the top of the range", () => {
  assert.equal(T.parseExperienceYears("7-10 years of relevant experience."), 10);
  assert.equal(T.parseExperienceYears("7–10 years (en dash)."), 10);
  assert.equal(T.parseExperienceYears("5 to 7 years preferred."), 7);
});

test("parseExperienceYears reads plain '5 years' and finds the max across mentions", () => {
  assert.equal(T.parseExperienceYears("5 years of experience required."), 5);
  assert.equal(T.parseExperienceYears("2+ years required; 8+ years preferred."), 8);
});

test("parseExperienceYears returns null when no experience is stated", () => {
  assert.equal(T.parseExperienceYears("We move fast and ship things."), null);
  assert.equal(T.parseExperienceYears(""), null);
});

test("seniorityOf tags Senior, Sr., III, New Grad and Intern", () => {
  assert.deepEqual(T.seniorityOf("Senior Software Engineer"), ["senior"]);
  assert.deepEqual(T.seniorityOf("Sr. Backend Engineer"), ["sr."]);
  assert.deepEqual(T.seniorityOf("Software Engineer III"), ["iii"]);
  assert.deepEqual(T.seniorityOf("New Grad Software Engineer"), ["new grad"]);
  assert.deepEqual(T.seniorityOf("Engineering Intern"), ["intern"]);
  assert.deepEqual(T.seniorityOf("Sr. Staff Engineer, Platform (Senior II)"), ["senior", "sr.", "staff"]);
  assert.deepEqual(T.seniorityOf("Product Manager"), []);
});

test("filterPosting: an enabled exclude rule fails the posting first", () => {
  const t = T.normalizeTargeting({ roleRules: [
    { id: "r1", pattern: "intern", type: "exclude", enabled: true },
    { id: "r2", pattern: "engineer", type: "include", enabled: true },
  ] });
  const r = T.filterPosting({ title: "Engineering Intern" }, t);
  assert.equal(r.pass, false);
  assert.equal(r.reason, "excluded-title");
});

test("filterPosting: a disabled exclude rule is ignored", () => {
  const t = T.normalizeTargeting({ roleRules: [
    { id: "r1", pattern: "intern", type: "exclude", enabled: false },
  ] });
  assert.equal(T.filterPosting({ title: "Engineering Intern" }, t).pass, true);
});

test("filterPosting: include rules narrow, and no match fails with no-include-match", () => {
  const t = T.normalizeTargeting({ roleRules: [
    { id: "r1", pattern: "backend", type: "include", enabled: true },
  ] });
  const miss = T.filterPosting({ title: "Frontend Engineer" }, t);
  assert.equal(miss.pass, false);
  assert.equal(miss.reason, "no-include-match");
  assert.equal(T.filterPosting({ title: "Backend Engineer" }, t).pass, true);
});

test("filterPosting: with no include rules configured, any title passes", () => {
  const t = T.normalizeTargeting({});
  assert.equal(T.filterPosting({ title: "Dog Walker" }, t).pass, true);
});

test("filterPosting: 'too-senior' when the JD demands more years than the ceiling", () => {
  const t = T.normalizeTargeting({ experienceMaxYears: 4 });
  assert.equal(T.filterPosting({ title: "Engineer", description: "5+ years of experience required." }, t).reason, "too-senior");
  // A range is judged by its top: 7-10 needs 10.
  assert.equal(T.filterPosting({ title: "Engineer", description: "7-10 years of experience." }, t).reason, "too-senior");
  assert.equal(T.filterPosting({ title: "Engineer", description: "3+ years of experience." }, t).pass, true);
  // null ceiling disables the check entirely.
  assert.equal(T.filterPosting({ title: "Engineer", description: "15+ years." }, T.normalizeTargeting({})).pass, true);
});

test("filterPosting: exclude beats include beats experience in that order", () => {
  const t = T.normalizeTargeting({
    experienceMaxYears: 1,
    roleRules: [
      { id: "r1", pattern: "intern", type: "exclude", enabled: true },
      { id: "r2", pattern: "engineer", type: "include", enabled: true },
    ],
  });
  // Not excluded, matches the include rule, over the ceiling: the experience gate fires.
  assert.equal(T.filterPosting({ title: "Senior Engineer", description: "10+ years." }, t).reason, "too-senior");
  // The exclusion wins even when everything else would also fail.
  assert.equal(T.filterPosting({ title: "Intern", description: "10+ years." }, t).reason, "excluded-title");
});

test("filterPosting: hard gates report their own names", () => {
  const t = T.normalizeTargeting({
    hardGates: {
      locations: ["New York", "San Francisco"],
      remoteOnly: false,
      visaRequired: true,
      companyStages: ["Series A", "Series B"],
      minSalary: 150000,
    },
  });
  const base = { title: "Engineer", location: "New York, NY", remote: false, visaSponsorship: true, companyStage: "Series A", salaryMax: 180000 };
  assert.equal(T.filterPosting(base, t).pass, true);
  assert.equal(T.filterPosting({ ...base, location: "Austin, TX" }, t).reason, "location");
  assert.equal(T.filterPosting({ ...base, location: "" }, t).reason, "location");
  assert.equal(T.filterPosting({ ...base, remoteOnlyGate: undefined, visaSponsorship: false }, { ...t }).reason, "visa");
  const tRemote = T.normalizeTargeting({ hardGates: { ...T.DEFAULT_TARGETING.hardGates, remoteOnly: true } });
  assert.equal(T.filterPosting({ title: "Engineer", remote: false }, tRemote).reason, "remote-only");
  assert.equal(T.filterPosting({ title: "Engineer", remote: true }, tRemote).pass, true);
  assert.equal(T.filterPosting({ ...base, companyStage: "Seed" }, t).reason, "company-stage");
  assert.equal(T.filterPosting({ ...base, salaryMax: 120000 }, t).reason, "salary");
  // No salary stated: the gate stays silent rather than guessing.
  assert.equal(T.filterPosting({ ...base, salaryMax: null, salaryMin: null }, t).pass, true);
});

test("normalizeTargeting clamps and fills defaults", () => {
  const t = T.normalizeTargeting({ matchThreshold: 250, experienceMaxYears: -3, roleRules: [{ pattern: "", type: "include" }] });
  assert.equal(t.matchThreshold, 100);
  assert.equal(t.experienceMaxYears, null);
  assert.deepEqual(t.roleRules, []);
  assert.deepEqual(t.hardGates, T.DEFAULT_TARGETING.hardGates);
  assert.equal(t.resumeVariant, "");
});
