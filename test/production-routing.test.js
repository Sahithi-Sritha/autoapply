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

test('AWS Lambda handles auto-apply, scrape, applied, and CORS preflight for CloudFront and ENDPOINT fallback', async () => {
  const saved = { GH_REPO: process.env.GH_REPO, GH_SCRAPE_TOKEN: process.env.GH_SCRAPE_TOKEN, SCRAPE_ADMIN_KEY: process.env.SCRAPE_ADMIN_KEY };
  process.env.GH_REPO = 'me/find-jobs';
  process.env.GH_SCRAPE_TOKEN = 'tok';
  process.env.SCRAPE_ADMIN_KEY = 'sekrit';
  const originalFetch = global.fetch;
  let dispatch;
  global.fetch = async (url, init) => {
    dispatch = { url: String(url), body: init?.body ? JSON.parse(init.body) : null };
    return new Response(null, { status: 204 });
  };
  try {
    const { handler } = await import('../aws/lambda/index.mjs');
    const preflight = await handler({
      rawPath: '/api/apply',
      requestContext: { http: { method: 'OPTIONS' } },
      headers: { origin: 'https://d123.cloudfront.net' },
    });
    assert.equal(preflight.statusCode, 204);
    assert.equal(preflight.headers['access-control-allow-origin'], 'https://d123.cloudfront.net');
    assert.match(preflight.headers['access-control-allow-headers'], /x-admin-key/);

    const refused = await handler({
      rawPath: '/api/apply',
      requestContext: { http: { method: 'POST' } },
      headers: { 'content-type': 'application/json', origin: 'https://d123.cloudfront.net' },
      body: JSON.stringify({ url: 'https://jobs.ashbyhq.com/acme/1' }),
    });
    assert.equal(refused.statusCode, 401);
    assert.equal(dispatch, undefined);

    const ok = await handler({
      rawPath: '/api/apply',
      requestContext: { http: { method: 'POST' } },
      headers: { 'content-type': 'application/json', 'x-admin-key': 'sekrit', origin: 'https://d123.cloudfront.net' },
      body: JSON.stringify({ url: 'https://jobs.ashbyhq.com/acme/1', title: 'SWE', company: 'Acme' }),
    });
    assert.equal(ok.statusCode, 202);
    assert.equal(ok.headers['access-control-allow-origin'], 'https://d123.cloudfront.net');
    assert.ok(dispatch.url.includes('/workflows/auto-apply.yml/dispatches'));
    assert.equal(dispatch.body.inputs.single_job_url, 'https://jobs.ashbyhq.com/acme/1');

    const answers = await handler({
      rawPath: '/api/apply/answers',
      requestContext: { http: { method: 'POST' } },
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    // Answers belong to the owner: unauthenticated writes are refused, not farmed
    // out to a local checkout any more.
    assert.equal(answers.statusCode, 401);

    const applied = await handler({
      rawPath: '/api/applied',
      requestContext: { http: { method: 'GET' } },
      headers: {},
    });
    assert.equal(applied.statusCode, 401);

    const recordDenied = await handler({
      rawPath: '/api/apply/record',
      requestContext: { http: { method: 'POST' } },
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://jobs.ashbyhq.com/acme/1', status: 'submitted' }),
    });
    assert.equal(recordDenied.statusCode, 401);

    const authConfig = await handler({
      rawPath: '/api/auth/config',
      requestContext: { http: { method: 'GET' } },
      headers: { origin: 'https://d123.cloudfront.net' },
    });
    assert.equal(authConfig.statusCode, 200);
    assert.equal(authConfig.headers['access-control-allow-origin'], 'https://d123.cloudfront.net');
  } finally {
    global.fetch = originalFetch;
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('Telegram webhook validates secret/chat, queues auto-apply for pasted links, and supports /refresh', async () => {
  const saved = {
    GH_REPO: process.env.GH_REPO,
    GH_SCRAPE_TOKEN: process.env.GH_SCRAPE_TOKEN,
    TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
    TELEGRAM_CHAT_ID: process.env.TELEGRAM_CHAT_ID,
    TELEGRAM_WEBHOOK_SECRET: process.env.TELEGRAM_WEBHOOK_SECRET,
  };
  process.env.GH_REPO = 'me/find-jobs';
  process.env.GH_SCRAPE_TOKEN = 'tok';
  process.env.TELEGRAM_BOT_TOKEN = 'bot-tok';
  process.env.TELEGRAM_CHAT_ID = '12345';
  process.env.TELEGRAM_WEBHOOK_SECRET = 'sec-1';
  const calls = [];
  const originalFetch = global.fetch;
  global.fetch = async (url, init) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
    return new Response(null, { status: String(url).includes('api.github.com') ? 204 : 200 });
  };
  try {
    const { handler } = await import('../aws/lambda/index.mjs');
    const badSecret = await handler({
      rawPath: '/api/telegram/webhook',
      requestContext: { http: { method: 'POST' } },
      headers: { 'x-telegram-bot-api-secret-token': 'wrong' },
      body: JSON.stringify({ message: { chat: { id: 12345 }, text: 'https://jobs.ashbyhq.com/acme/1' } }),
    });
    assert.equal(badSecret.statusCode, 401);

    const wrongChat = await handler({
      rawPath: '/api/telegram/webhook',
      requestContext: { http: { method: 'POST' } },
      headers: { 'x-telegram-bot-api-secret-token': 'sec-1' },
      body: JSON.stringify({ message: { chat: { id: 99999 }, text: 'https://jobs.ashbyhq.com/acme/1' } }),
    });
    assert.equal(wrongChat.statusCode, 200);
    assert.equal(JSON.parse(wrongChat.body).ignored, true);
    assert.equal(calls.length, 0);

    const linkRes = await handler({
      rawPath: '/api/telegram/webhook',
      requestContext: { http: { method: 'POST' } },
      headers: { 'x-telegram-bot-api-secret-token': 'sec-1' },
      body: JSON.stringify({ message: { chat: { id: 12345 }, text: 'Apply to https://jobs.ashbyhq.com/acme/1 please!' } }),
    });
    assert.equal(linkRes.statusCode, 200);
    assert.equal(JSON.parse(linkRes.body).queued, true);
    assert.ok(calls[0].url.includes('/workflows/auto-apply.yml/dispatches'));
    assert.equal(calls[0].body.inputs.single_job_url, 'https://jobs.ashbyhq.com/acme/1');
    assert.ok(calls[1].url.includes('api.telegram.org/botbot-tok/sendMessage'));

    const refreshRes = await handler({
      rawPath: '/api/telegram/webhook',
      requestContext: { http: { method: 'POST' } },
      headers: { 'x-telegram-bot-api-secret-token': 'sec-1' },
      body: JSON.stringify({ message: { chat: { id: 12345 }, text: '/refresh' } }),
    });
    assert.equal(refreshRes.statusCode, 200);
    assert.ok(calls[2].url.includes('/workflows/deploy.yml/dispatches'));
  } finally {
    global.fetch = originalFetch;
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
