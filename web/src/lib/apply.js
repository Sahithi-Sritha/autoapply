// The auto-apply side of the account API: the applicant profile, the notifications
// box, and per-job resume tailoring. Same-origin under api/, like lib/match.js; the
// shapes are what aws/lambda/account-api.cjs answers.

export async function call(path, init) {
  const res = await fetch("api" + path, { cache: "no-store", ...init });
  let data = null;
  try { data = await res.json(); } catch { /* handled below */ }
  if (res.status === 401) throw Object.assign(new Error((data && data.error) || "Sign in first."), { signedOut: true });
  if (!res.ok || !data) throw new Error((data && data.error) || "Something went wrong. Please try again.");
  return data;
}
export const json = (method, body) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export const getProfile = () => call("/apply-profile").then((r) => r.profile);
export const putProfile = (patch) => call("/apply-profile", json("PUT", patch)).then((r) => r.profile);

export const listNotifications = (unreadOnly = false) =>
  call("/notifications" + (unreadOnly ? "?unread=1" : ""));
export const markRead = (ids) => call("/notifications/read", json("POST", { ids }));

/** Tailor the account's resume for one job. Returns { tailored, decision, minScore }. */
export const tailorResume = ({ job, resume, title, company }) =>
  call("/tailor", json("POST", { job, resume, title, company }));

/** The tailored PDF's same-origin URL, for an <a href> the browser downloads inline. */
export const tailoredFileUrl = (job, resume) => `api/tailor/file?job=${encodeURIComponent(job)}&resume=${encodeURIComponent(resume)}`;
