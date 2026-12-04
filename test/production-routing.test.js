const test = require('node:test');
const assert = require('node:assert/strict');

test('production proxy keeps static description shards on Pages and forwards authenticated writes', async () => {
  const worker = (await import('../deploy/pages-worker.mjs')).default;
  let assetPath, forwarded;
  const env = { ASSETS: { fetch: async request => { assetPath = new URL(request.url).pathname; return new Response('static'); } } };
  const originalFetch = global.fetch;
  global.fetch = async (url, init) => {
    forwarded = { url: String(url), init };
    return new Response(JSON.stringify({ ok: true }), { headers: { 'set-cookie': 'fj_session=token; Secure; HttpOnly', 'cache-control': 'no-store' } });
  };
  try {
    await worker.fetch(new Request('https://jobs.ypatodkar.com/api/desc/abc.json'), env);
    assert.equal(assetPath, '/api/desc/abc.json'); assert.equal(forwarded, undefined);
    const response = await worker.fetch(new Request('https://jobs.ypatodkar.com/api/sync/saved?test=1', {
      method: 'PUT', headers: { cookie: 'fj_session=token', 'content-type': 'application/json' }, body: '{"items":[]}',
    }), env);
    assert.ok(forwarded.url.endsWith('/api/sync/saved?test=1'));
    assert.equal(forwarded.init.method, 'PUT'); assert.equal(forwarded.init.headers.get('cookie'), 'fj_session=token');
    assert.equal(forwarded.init.headers.get('x-forwarded-proto'), 'https');
    assert.equal(await new Response(forwarded.init.body).text(), '{"items":[]}');
    assert.ok(response.headers.get('set-cookie').includes('HttpOnly'));
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const suggestion = new Request('https://jobs.ypatodkar.com/api/company-suggestions', {
      method: 'POST', headers: { 'cloudfront-viewer-country': 'XX' }, body: '{}',
    });
    suggestion.cf = { country: 'IN' };
    await worker.fetch(suggestion, env);
    assert.ok(forwarded.url.endsWith('/api/company-suggestions'));
    assert.equal(forwarded.init.headers.get('cloudfront-viewer-country'), 'IN');
    global.fetch = async () => { throw new Error('upstream unavailable'); };
    assert.equal((await worker.fetch(new Request('https://jobs.ypatodkar.com/api/resumes'), env)).status, 503);
  } finally { global.fetch = originalFetch; }
});

test('the auto-apply button dispatches one posting, gated by the admin key', async () => {
  const worker = (await import('../deploy/pages-worker.mjs')).default;
  const env = {
    ASSETS: { fetch: async () => new Response('static') },
    GH_REPO: 'me/find-jobs', GH_SCRAPE_TOKEN: 'tok', SCRAPE_ADMIN_KEY: 'sekrit',
  };
  const originalFetch = global.fetch;
  let dispatch;
  global.fetch = async (url, init) => {
    dispatch = { url: String(url), body: JSON.parse(init.body) };
    return new Response(null, { status: 204 });
  };
  try {
    // without the key: refused before GitHub is ever touched
    const refused = await worker.fetch(new Request('https://jobs.ypatodkar.com/api/apply', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"url":"https://jobs.ashbyhq.com/acme/1"}',
    }), env);
    assert.equal(refused.status, 401);
    assert.equal(dispatch, undefined);

    const ok = await worker.fetch(new Request('https://jobs.ypatodkar.com/api/apply', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-admin-key': 'sekrit' },
      body: JSON.stringify({ url: 'https://jobs.ashbyhq.com/acme/1', title: 'Software Engineer Intern', company: 'Acme' }),
    }), env);
    assert.equal(ok.status, 202);
    assert.ok(dispatch.url.includes('/workflows/auto-apply.yml/dispatches'));
    assert.equal(dispatch.body.inputs.single_job_url, 'https://jobs.ashbyhq.com/acme/1');
    assert.equal(dispatch.body.inputs.single_job_title, 'Software Engineer Intern');

    // a posting URL is required
    const bad = await worker.fetch(new Request('https://jobs.ypatodkar.com/api/apply', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-key': 'sekrit' }, body: '{"title":"x"}',
    }), env);
    assert.equal(bad.status, 400);
  } finally { global.fetch = originalFetch; }
});

test('saving review answers is refused on the deployed site, and never touches GitHub', async () => {
  const worker = (await import('../deploy/pages-worker.mjs')).default;
  const env = { ASSETS: { fetch: async () => new Response('static') } };
  const originalFetch = global.fetch;
  global.fetch = async () => { throw new Error('the deployed site must not save answers itself'); };
  try {
    const res = await worker.fetch(new Request('https://jobs.ypatodkar.com/api/apply/answers', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: '{"answers":[{"question":"Why us?","answer":"Because."}]}',
    }), env);
    assert.equal(res.status, 501);
    const body = await res.json();
    assert.equal(body.local_only, true);
    assert.match(body.error, /qa\.yaml/);
    // Only a POST: reading the route is not a thing, so it answers 405 rather than
    // falling through to the asset server as a 404 page.
    assert.equal((await worker.fetch(new Request('https://jobs.ypatodkar.com/api/apply/answers'), env)).status, 405);
  } finally { global.fetch = originalFetch; }
});

test('the dashboard status carries the published data summary from the static payload', async () => {
  const worker = (await import('../deploy/pages-worker.mjs')).default;
  const env = {
    ASSETS: { fetch: async (request) => {
      if (new URL(request.url).pathname === '/api/results.json') {
        return Response.json({ scrapedAt: '2026-12-04T00:00:00.000Z', firms: {
          a: { status: 'ok', count: 100, countIn: 10 }, b: { status: 'error', count: 5, countIn: 0 }, c: { status: 'ok', count: 0, countIn: 0 },
        } });
      }
      return new Response('static');
    } },
    GH_REPO: 'me/find-jobs', GH_SCRAPE_TOKEN: 'tok', SCRAPE_ADMIN_KEY: 'sekrit',
  };
  const originalFetch = global.fetch;
  global.fetch = async () => new Response(JSON.stringify({ workflow_runs: [] }), { headers: { 'content-type': 'application/json' } });
  try {
    const res = await worker.fetch(new Request('https://jobs.ypatodkar.com/api/scrape'), env);
    const body = await res.json();
    assert.deepEqual(body.data, { scrapedAt: '2026-12-04T00:00:00.000Z', roles: 110, companies: 1 });
  } finally { global.fetch = originalFetch; }
});
