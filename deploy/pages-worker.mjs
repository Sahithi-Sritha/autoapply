// Same-origin API forwarding keeps the account cookie first party. Description
// shards and every other static route remain with Pages' asset server.
const API_ORIGIN = 'https://v7ogkcujy5bcq6hhyygjrs6v5y0xygut.lambda-url.us-east-1.on.aws';

// The scrape dashboard (admin.html) and the per-job Auto-apply button talk to
// GitHub from here, so no token ever reaches a browser. Three Pages environment
// variables drive both:
//
//   GH_REPO            "owner/repo" the workflows run in
//   GH_SCRAPE_TOKEN    a token with `actions:write` on that repo (dispatch only)
//   SCRAPE_ADMIN_KEY   the shared key both buttons must send
//
// Reading run status is public on an open repo, so GET works without a token. POST
// refuses to run at all until both secrets are set: a missing token must look like
// "not configured", not like a button that silently does nothing.
const GH_API = 'https://api.github.com';

// Best-effort throttle, per isolate. A cold start resets it, so it bounds repeated
// clicks from one visitor rather than enforcing a site-wide quota — the twice-daily
// cron and Actions' own queue remain the real limits.
let lastDispatchAt = 0;
const DISPATCH_COOLDOWN_MS = 10 * 60000;
// Applying is per posting, so several can legitimately be queued in a minute; this
// throttle only stops a stuck double-click, not a deliberate queue.
let lastApplyAt = 0;
const APPLY_COOLDOWN_MS = 30000;

const ghHeaders = (env) => {
  const h = { accept: 'application/vnd.github+json', 'user-agent': 'jobs-dashboard' };
  if (env.GH_SCRAPE_TOKEN) h.authorization = `Bearer ${env.GH_SCRAPE_TOKEN}`;
  return h;
};

// Shared gate for both buttons: the scrape dispatch and the auto-apply both act with
// the site owner's identity and money, so they answer to the same admin key.
function checkAdmin(request, env) {
  if (!env.GH_REPO || !env.GH_SCRAPE_TOKEN || !env.SCRAPE_ADMIN_KEY) {
    return Response.json({ error: 'Not configured on this deployment (GH_REPO, GH_SCRAPE_TOKEN, SCRAPE_ADMIN_KEY).' }, { status: 503, headers: { 'cache-control': 'no-store' } });
  }
  const key = request.headers.get('x-admin-key') || '';
  // Constant-time compare: the key gates paid API usage and the owner's identity.
  if (key.length !== env.SCRAPE_ADMIN_KEY.length || ![...key].every((c, i) => c === env.SCRAPE_ADMIN_KEY[i])) {
    return Response.json({ error: 'Wrong admin key.' }, { status: 401, headers: { 'cache-control': 'no-store' } });
  }
  return null;
}

// What the lists currently hold, read from this deployment's own static payload, so
// the dashboard's refresh shows fresh numbers without a round trip to GitHub.
async function dataSummary(env) {
  try {
    const res = await env.ASSETS.fetch(new Request('https://local/api/results.json'));
    if (!res.ok) return null;
    const results = await res.json();
    let roles = 0, companies = 0;
    for (const firm of Object.values(results.firms || {})) {
      if (firm.status !== 'ok') continue;
      roles += (firm.count || 0) + (firm.countIn || 0);
      if ((firm.count || 0) + (firm.countIn || 0) > 0) companies++;
    }
    return { scrapedAt: results.scrapedAt, roles, companies };
  } catch {
    return null;
  }
}

async function scrapeStatus(env) {
  if (!env.GH_REPO) return { configured: false, runs: [], data: await dataSummary(env) };
  try {
    const res = await fetch(`${GH_API}/repos/${env.GH_REPO}/actions/workflows/deploy.yml/runs?per_page=5`, {
      headers: ghHeaders(env), signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return { configured: true, error: `GitHub answered ${res.status}`, runs: [], data: await dataSummary(env) };
    const body = await res.json();
    return {
      configured: true,
      runs: (body.workflow_runs || []).map((r) => ({
        id: r.id, status: r.status, conclusion: r.conclusion, event: r.event,
        createdAt: r.created_at, url: r.html_url,
      })),
      data: await dataSummary(env),
    };
  } catch (err) {
    return { configured: true, error: err.message, runs: [], data: await dataSummary(env) };
  }
}

async function handleScrape(request, env) {
  if (request.method === 'GET') {
    const status = await scrapeStatus(env);
    return Response.json(status, { status: 200, headers: { 'cache-control': 'no-store' } });
  }
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'GET, POST' } });

  const denied = checkAdmin(request, env);
  if (denied) return denied;
  const since = Date.now() - lastDispatchAt;
  if (since < DISPATCH_COOLDOWN_MS) {
    return Response.json({ error: `A scrape was dispatched less than ten minutes ago. Try again in ${Math.ceil((DISPATCH_COOLDOWN_MS - since) / 60000)} minutes.` }, { status: 429, headers: { 'cache-control': 'no-store' } });
  }
  try {
    const res = await fetch(`${GH_API}/repos/${env.GH_REPO}/actions/workflows/deploy.yml/dispatches`, {
      method: 'POST',
      headers: { ...ghHeaders(env), 'content-type': 'application/json' },
      body: JSON.stringify({ ref: 'main' }),
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 204) {
      lastDispatchAt = Date.now();
      return Response.json({ ok: true }, { status: 202, headers: { 'cache-control': 'no-store' } });
    }
    const detail = res.status === 401 || res.status === 403
      ? 'GitHub rejected the token — it needs the actions:write permission on this repo.'
      : `GitHub answered ${res.status}.`;
    return Response.json({ error: detail }, { status: 502, headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return Response.json({ error: `Could not reach GitHub (${err.message}).` }, { status: 502, headers: { 'cache-control': 'no-store' } });
  }
}

// POST /api/apply { url, title, company } — the detail pane's Auto-apply button.
// Dispatches the Auto-apply workflow for just this posting; apply-one.py fills the
// form and Telegram reports the outcome. Admin-key gated: applications go out under
// the site owner's name, so this is not a visitor feature.
async function handleApply(request, env) {
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });
  const denied = checkAdmin(request, env);
  if (denied) return denied;

  let body;
  try { body = await request.json(); } catch { body = null; }
  const url = typeof body?.url === 'string' ? body.url.trim() : '';
  if (!/^https?:\/\//i.test(url)) {
    return Response.json({ error: 'A posting URL is required.' }, { status: 400, headers: { 'cache-control': 'no-store' } });
  }
  const since = Date.now() - lastApplyAt;
  if (since < APPLY_COOLDOWN_MS) {
    return Response.json({ error: 'An application was just queued — give it a few seconds.' }, { status: 429, headers: { 'cache-control': 'no-store' } });
  }
  try {
    const res = await fetch(`${GH_API}/repos/${env.GH_REPO}/actions/workflows/auto-apply.yml/dispatches`, {
      method: 'POST',
      headers: { ...ghHeaders(env), 'content-type': 'application/json' },
      body: JSON.stringify({
        ref: 'main',
        inputs: {
          single_job_url: url,
          single_job_title: typeof body?.title === 'string' ? body.title.slice(0, 300) : '',
          single_job_company: typeof body?.company === 'string' ? body.company.slice(0, 200) : '',
        },
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 204) {
      lastApplyAt = Date.now();
      return Response.json({ ok: true, queued: true }, { status: 202, headers: { 'cache-control': 'no-store' } });
    }
    const detail = res.status === 401 || res.status === 403
      ? 'GitHub rejected the token — it needs the actions:write permission on this repo.'
      : `GitHub answered ${res.status}.`;
    return Response.json({ error: detail }, { status: 502, headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return Response.json({ error: `Could not reach GitHub (${err.message}).` }, { status: 502, headers: { 'cache-control': 'no-store' } });
  }
}

// Where the answers go when a form asks something new: only the machine that runs
// the bot can write autoapply/qa.yaml, so this deployment points at it instead of
// pretending to save. The Auto-apply button's review dialog calls this only after a
// local run reported needs_review, which the deployed workflow reports by Telegram.
function handleSaveAnswers(request) {
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });
  return Response.json({
    error: 'Answers are saved on the machine that runs the bot: run the dev server locally and answer there, which appends to autoapply/qa.yaml in your checkout.',
    local_only: true,
  }, { status: 501, headers: { 'cache-control': 'no-store' } });
}

// The Applied page's list lives beside the bot that fills the forms (data/applied.json
// on the machine running it), so the deployed site cannot answer it. 501 says so
// plainly instead of showing an empty list that would read as "nothing applied yet".
function handleApplied(request) {
  if (request.method !== 'GET' && request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'GET, POST' } });
  return Response.json({
    error: 'The applied list is kept on the machine that runs the auto-apply bot: run the dev server locally and open Applied there.',
    local_only: true,
  }, { status: 501, headers: { 'cache-control': 'no-store' } });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/scrape') return handleScrape(request, env);
    if (url.pathname === '/api/apply') return handleApply(request, env);
    if (url.pathname === '/api/apply/answers') return handleSaveAnswers(request);
    if (url.pathname === '/api/applied') return handleApplied(request);
    if (!/^\/api\/(auth|sync|resumes|match|company-suggestions|apply-profile|notifications|tailor)(\/|$)/.test(url.pathname)) return env.ASSETS.fetch(request);
    const headers = new Headers(request.headers);
    headers.delete('host');
    if (url.pathname === '/api/company-suggestions') {
      headers.delete('cloudfront-viewer-country');
      if (request.cf?.country) headers.set('cloudfront-viewer-country', request.cf.country);
    }
    headers.set('x-forwarded-proto', 'https');
    try {
      const target = new URL(url.pathname + url.search, API_ORIGIN);
      return await fetch(target, { method: request.method, headers, body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body, redirect: 'manual' });
    } catch {
      return Response.json({ error: 'The account service is temporarily unavailable. Please try again.' }, { status: 503, headers: { 'cache-control': 'no-store' } });
    }
  },
};
