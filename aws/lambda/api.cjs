const crypto = require('node:crypto');
if (process.env.AWS_LAMBDA_FUNCTION_NAME) require('node:dns').setDefaultResultOrder('ipv6first');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { createAccountApi } = require('./account-api.cjs');
const { shardOf } = require('../../shared/description');
const jev = require('../../shared/jev');

const GH_API = 'https://api.github.com';
const DISPATCH_COOLDOWN_MS = 10 * 60000;
const APPLY_COOLDOWN_MS = 30000;
let lastDispatchAt = 0;
let lastApplyAt = 0;

const ghHeaders = (env = process.env) => {
  const h = { accept: 'application/vnd.github+json', 'user-agent': 'jobs-dashboard' };
  if (env.GH_SCRAPE_TOKEN) h.authorization = `Bearer ${env.GH_SCRAPE_TOKEN}`;
  return h;
};

function checkAdmin(headers, env = process.env) {
  if (!env.GH_REPO || !env.GH_SCRAPE_TOKEN || !env.SCRAPE_ADMIN_KEY) {
    return [503, { error: 'Not configured on this deployment (GH_REPO, GH_SCRAPE_TOKEN, SCRAPE_ADMIN_KEY).' }];
  }
  const key = headers['x-admin-key'] || '';
  if (key.length !== env.SCRAPE_ADMIN_KEY.length || ![...key].every((c, i) => c === env.SCRAPE_ADMIN_KEY[i])) {
    return [401, { error: 'Wrong admin key.' }];
  }
  return null;
}

async function dataSummary(env = process.env) {
  try {
    const origin = env.SITE_ORIGIN || 'https://jobs.ypatodkar.com';
    const res = await fetch(`${origin}/api/results.json`, { signal: AbortSignal.timeout(10000) });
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

async function workflowRuns(workflow, env, perPage = 5) {
  const res = await fetch(`${GH_API}/repos/${env.GH_REPO}/actions/workflows/${workflow}/runs?per_page=${perPage}`, {
    headers: ghHeaders(env), signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const body = await res.json();
  return (body.workflow_runs || []).map((r) => ({
    id: r.id, status: r.status, conclusion: r.conclusion, event: r.event,
    createdAt: r.created_at, url: r.html_url,
  }));
}

async function scrapeStatus(env = process.env) {
  if (!env.GH_REPO) return { configured: false, runs: [], applyRuns: [], data: await dataSummary(env) };
  try {
    const [runs, applyRuns] = await Promise.allSettled([
      workflowRuns('deploy.yml', env),
      workflowRuns('auto-apply.yml', env),
    ]);
    return {
      configured: true,
      runs: runs.status === 'fulfilled' ? runs.value : [],
      applyRuns: applyRuns.status === 'fulfilled' ? applyRuns.value : [],
      error: runs.status === 'rejected' ? runs.reason?.message : (applyRuns.status === 'rejected' ? applyRuns.reason?.message : undefined),
      data: await dataSummary(env),
    };
  } catch (err) {
    return { configured: true, error: err.message, runs: [], applyRuns: [], data: await dataSummary(env) };
  }
}

async function dispatchWorkflow(workflow, body, env = process.env) {
  try {
    const res = await fetch(`${GH_API}/repos/${env.GH_REPO}/actions/workflows/${workflow}/dispatches`, {
      method: 'POST',
      headers: { ...ghHeaders(env), 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 204) return null;
    const detail = res.status === 401 || res.status === 403
      ? 'GitHub rejected the token — it needs the actions:write permission on this repo.'
      : `GitHub answered ${res.status}.`;
    return [502, { error: detail }];
  } catch (err) {
    return [502, { error: `Could not reach GitHub (${err.message}).` }];
  }
}

function opsCors(headers) {
  const origin = headers.origin;
  if (!origin) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type, x-admin-key',
    vary: 'Origin',
  };
}

async function sendTelegramReply(chatId, text, env = process.env) {
  const token = env.TELEGRAM_BOT_TOKEN;
  if (!token || !chatId) return;
  try {
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10000),
    });
  } catch { /* non-fatal */ }
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return [...a].every((c, i) => c === b[i]);
}

async function handleTelegramWebhook(method, headers, rawBody, env = process.env) {
  if (method !== 'POST') return [405, { error: 'Method not allowed.' }, { allow: 'POST' }];
  if (env.TELEGRAM_WEBHOOK_SECRET && !safeEqual(headers['x-telegram-bot-api-secret-token'] || '', env.TELEGRAM_WEBHOOK_SECRET)) {
    return [401, { error: 'Invalid Telegram webhook secret.' }];
  }
  let update = null;
  try { update = JSON.parse(rawBody || '{}'); } catch { update = null; }
  const msg = update?.message || update?.edited_message;
  const text = typeof msg?.text === 'string' ? msg.text.trim() : '';
  const chatId = msg?.chat?.id != null ? String(msg.chat.id) : '';
  if (!text || !chatId) return [200, { ok: true }];

  if (env.TELEGRAM_CHAT_ID && chatId !== String(env.TELEGRAM_CHAT_ID).trim()) {
    return [200, { ok: true, ignored: true }];
  }

  if (/^\/(start|help)\b/i.test(text)) {
    await sendTelegramReply(
      chatId,
      'Send any job posting URL (https://...) and I will tailor your resume & auto-apply.\nCommands:\n/refresh — scrape & redeploy site\n/status — latest scrape status',
      env,
    );
    return [200, { ok: true, command: 'help' }];
  }

  if (/^\/refresh\b/i.test(text)) {
    if (!env.GH_REPO || !env.GH_SCRAPE_TOKEN) {
      await sendTelegramReply(chatId, 'GitHub dispatch is not configured on Lambda (GH_REPO / GH_SCRAPE_TOKEN).', env);
      return [200, { ok: true, configured: false }];
    }
    const err = await dispatchWorkflow('deploy.yml', { ref: 'main' }, env);
    await sendTelegramReply(
      chatId,
      err ? `Could not start refresh: ${err[1].error}` : 'Refresh started — scraping listings and redeploying the site.',
      env,
    );
    return [200, { ok: true, command: 'refresh' }];
  }

  if (/^\/status\b/i.test(text)) {
    const st = await scrapeStatus(env);
    const latest = st.runs?.[0];
    const summary = st.data?.roles ? `${st.data.roles} roles across ${st.data.companies || 0} companies` : 'no summary';
    const runLine = latest ? `Latest run: ${latest.status}${latest.conclusion ? ` (${latest.conclusion})` : ''}` : 'No workflow runs found';
    await sendTelegramReply(chatId, `${runLine}\nPublished: ${summary}`, env);
    return [200, { ok: true, command: 'status' }];
  }

  const match = /https?:\/\/[^\s<>()"']+/i.exec(text);
  if (match) {
    const jobUrl = match[0].replace(/[.,;!?]+$/, '');
    if (!env.GH_REPO || !env.GH_SCRAPE_TOKEN) {
      await sendTelegramReply(chatId, 'Auto-apply dispatch is not configured on Lambda (GH_REPO / GH_SCRAPE_TOKEN).', env);
      return [200, { ok: true, configured: false }];
    }
    const err = await dispatchWorkflow('auto-apply.yml', {
      ref: 'main',
      inputs: { single_job_url: jobUrl, single_job_title: '', single_job_company: '' },
    }, env);
    await sendTelegramReply(
      chatId,
      err
        ? `Could not queue auto-apply: ${err[1].error}`
        : `Queued auto-apply for ${jobUrl}\nTailoring resume & filling the form now — I will message you with the result.`,
      env,
    );
    return [200, { ok: true, queued: !err, url: jobUrl }];
  }

  await sendTelegramReply(chatId, 'Send a job posting URL (https://...) to auto-apply, or /refresh to scrape & redeploy.', env);
  return [200, { ok: true }];
}

async function handleOpsRoute(method, rawPath, headers, rawBody, env = process.env) {
  const cors = opsCors(headers);
  if (rawPath === '/api/telegram/webhook') {
    return handleTelegramWebhook(method, headers, rawBody, env);
  }
  if (method === 'OPTIONS' && /^\/api\/(scrape|apply|applied|auth\/config)(\/|$)/.test(rawPath)) {
    return [204, null, cors];
  }
  if (rawPath === '/api/scrape') {
    if (method === 'GET') return [200, await scrapeStatus(env), cors];
    if (method !== 'POST') return [405, { error: 'Method not allowed.' }, { allow: 'GET, POST', ...cors }];
    let denied = checkAdmin(headers, env);
    if (denied && await api.isOwnerSession({ headers })) denied = null;
    if (denied) return [denied[0], denied[1], cors];
    const since = Date.now() - lastDispatchAt;
    if (since < DISPATCH_COOLDOWN_MS) {
      return [429, { error: `A scrape was dispatched less than ten minutes ago. Try again in ${Math.ceil((DISPATCH_COOLDOWN_MS - since) / 60000)} minutes.` }, cors];
    }
    const err = await dispatchWorkflow('deploy.yml', { ref: 'main' }, env);
    if (err) return [err[0], err[1], cors];
    lastDispatchAt = Date.now();
    return [202, { ok: true }, cors];
  }
  if (rawPath === '/api/apply') {
    if (method !== 'POST') return [405, { error: 'Method not allowed.' }, { allow: 'POST', ...cors }];
    let denied = checkAdmin(headers, env);
    if (denied && await api.isOwnerSession({ headers })) denied = null;
    if (denied) return [denied[0], denied[1], cors];
    let body = null;
    try { body = JSON.parse(rawBody || '{}'); } catch { body = null; }
    const url = typeof body?.url === 'string' ? body.url.trim() : '';
    if (!/^https?:\/\//i.test(url)) return [400, { error: 'A posting URL is required.' }, cors];
    const since = Date.now() - lastApplyAt;
    if (since < APPLY_COOLDOWN_MS) return [429, { error: 'An application was just queued — give it a few seconds.' }, cors];
    const err = await dispatchWorkflow('auto-apply.yml', {
      ref: 'main',
      inputs: {
        single_job_url: url,
        single_job_title: typeof body?.title === 'string' ? body.title.slice(0, 300) : '',
        single_job_company: typeof body?.company === 'string' ? body.company.slice(0, 200) : '',
      },
    }, env);
    if (err) return [err[0], err[1], cors];
    lastApplyAt = Date.now();
    return [202, { ok: true, queued: true }, cors];
  }
  if (rawPath === '/api/apply/answers') return null; // handled by the account API, which owns the stores
  return null;
}

// Read the same published, sanitized description shards that the browser reads.
// A short cache bounds network work without retaining removed postings indefinitely.
const shards = new Map();
async function getDescription(jobId) {
  const shard = shardOf(jobId), now = Date.now();
  let entry = shards.get(shard);
  if (!entry || entry.until < now) {
    const origin = process.env.SITE_ORIGIN || 'https://jobs.ypatodkar.com';
    const response = await fetch(`${origin}/api/desc/${shard}.json`, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw Object.assign(new Error('The job description could not be loaded. Please try again shortly.'), { status: 503 });
    entry = { until: now + 120000, data: await response.json() };
    if (shards.size >= 64) shards.delete(shards.keys().next().value);
    shards.set(shard, entry);
  }
  const html = entry.data[jobId] || '';
  return { html, hash: html ? crypto.createHash('sha256').update(html).digest('hex').slice(0, 32) : null };
}
const api = createAccountApi({ getDescription, dispatchWorkflow });

function response(statusCode, body, extra = {}) {
  if (Buffer.isBuffer(body)) {
    const headers = { 'cache-control': 'no-store', ...extra };
    const cookie = headers['set-cookie']; delete headers['set-cookie'];
    return { statusCode, headers, ...(cookie ? { cookies: [cookie] } : {}), isBase64Encoded: true, body: body.toString('base64') };
  }
  if (body === null || body === undefined) {
    const headers = { 'cache-control': 'no-store', ...extra };
    const cookie = headers['set-cookie']; delete headers['set-cookie'];
    return { statusCode, headers, ...(cookie ? { cookies: [cookie] } : {}) };
  }
  const headers = { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra };
  const cookie = headers['set-cookie']; delete headers['set-cookie'];
  return { statusCode, headers, ...(cookie ? { cookies: [cookie] } : {}), body: JSON.stringify(body) };
}
async function handle(event, context) {
  if (context) context.callbackWaitsForEmptyEventLoop = false;
  const headers = Object.fromEntries(Object.entries(event.headers || {}).map(([key, value]) => [key.toLowerCase(), value]));
  if (event.cookies?.length) headers.cookie = event.cookies.join('; ');
  const method = event.requestContext?.http?.method || 'GET';
  const rawPath = (event.rawPath || '/').replace(/\.json$/, '');
  const rawBody = event.body ? Buffer.from(event.body, event.isBase64Encoded ? 'base64' : 'utf8').toString('utf8') : '';
  const ops = await handleOpsRoute(method, rawPath, headers, rawBody);
  if (ops) return response(ops[0], ops[1], ops[2]);

  const req = Readable.from(rawBody ? [Buffer.from(rawBody, 'utf8')] : []);
  req.method = method;
  req.url = rawPath + (event.rawQueryString ? `?${event.rawQueryString}` : '');
  req.headers = headers;
  const query = new URLSearchParams(event.rawQueryString || event.queryStringParameters || {});
  try {
    const [status, body, outHeaders] = await api.handle(req, rawPath, query);
    const cors = rawPath === '/api/auth/config' ? opsCors(headers) : {};
    return response(status, body, { ...cors, ...(outHeaders || {}) });
  } catch (error) {
    // name and code too: a network failure can carry an empty message (an
    // AggregateError of every address tried), which once logged as a blank line.
    if (!error.status) console.error('account API:', error.name, error.code || '', error.message || '', (error.errors || []).map((e) => e.message).join('; '));
    return response(error.status || 500, { error: error.status ? error.message : 'Something went wrong. Please try again.', ...(error.code ? { code: error.code } : {}), ...(error.usage ? { usage: error.usage } : {}) });
  }
}

// These actions require an IAM-authenticated Lambda invocation; Function URL
// requests always have requestContext and cannot call the migration or smoke check.
async function releaseAction(event, context) {
  if (context) context.callbackWaitsForEmptyEventLoop = false;
  if (event.requestContext) throw new Error('Release actions require an internal invocation.');
  if (event.releaseAction === 'migrate') {
    await api.migrate(fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8'));
    return { ok: true, migrated: true };
  }
  if (event.releaseAction === 'export') return exportDatabase(event, context);
  if (event.releaseAction === 'smoke') {
    await api.migrate('SELECT 1');
    // Supabase Auth answers sign-in now; its project URL is the reachability check.
    const auth = process.env.SUPABASE_URL
      ? await fetch(`${process.env.SUPABASE_URL.replace(/\/$/, '')}/auth/v1/health`, { signal: AbortSignal.timeout(10000) })
      : null;
    if (auth && !auth.ok) throw new Error('Supabase Auth reachability failed.');
    // Original resume files: S3 must be reachable from inside the VPC (file-store.cjs).
    const files = process.env.RESUME_BUCKET ? require('./file-store.cjs').createFileStore() : null;
    if (files) await files.ping();
    const model = await fetch('https://api.typesafe.ai/v1/systemone', { signal: AbortSignal.timeout(10000) });
    if (model.status >= 500) throw new Error('Model API connectivity failed.');
    return { ok: true, database: true, supabaseAuth: auth ? true : 'not configured', resumeFiles: files ? true : 'not configured', modelReachable: true, authConfigured: !!(process.env.SUPABASE_URL && process.env.SUPABASE_PUBLISHABLE_KEY), modelConfigured: !!jev.apiKeyFor(process.env) };
  }
  throw new Error('Unknown release action.');
}

// One-off migration to Render Postgres: the RDS is no longer reachable from
// outside AWS, but this function runs next to it, so it does the export. Every
// public table goes to S3 as gzipped JSON-lines under _migration/, and the
// response carries presigned GET URLs (1 h) so the restore side needs no AWS
// credentials. Run again with { releaseAction: 'export', tables: [...] } to
// redo specific tables.
async function exportDatabase(event, context) {
  const { S3Client, PutObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');
  const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
  const zlib = require('node:zlib');
  const bucket = process.env.RESUME_BUCKET;
  if (!bucket) throw new Error('RESUME_BUCKET is not set: nowhere to put the export.');
  // Dual-stack is not optional here: the Lambda reaches the internet over IPv6
  // only (no NAT gateway), and S3's plain regional endpoint has no IPv6 address
  // — the same reason file-store.cjs sets it.
  const s3 = new S3Client({ region: process.env.AWS_REGION || 'us-east-1', useDualstackEndpoint: true, requestHandler: { connectionTimeout: 10000, requestTimeout: 30000 } });

  const names = (await api.migrate(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name"
  )).rows.map((r) => r.name);
  const wanted = Array.isArray(event.tables) && event.tables.length ? event.tables : names;
  const unknown = wanted.filter((t) => !names.includes(t));
  if (unknown.length) throw new Error('Unknown tables: ' + unknown.join(', '));

  const out = [{ database: (await api.migrate(
    "SELECT current_database() AS db, current_user AS usr, inet_server_addr()::text AS server"
  )).rows[0] }, { databases: (await api.migrate(
    "SELECT datname FROM pg_database WHERE NOT datistemplate ORDER BY datname"
  )).rows.map((r) => r.datname) }, { schemas: (await api.migrate(
    "SELECT table_schema, count(*)::int AS tables FROM information_schema.tables WHERE table_type = 'BASE TABLE' GROUP BY 1 ORDER BY 1"
  )).rows }];
  for (const table of wanted) {
    const count = (await api.migrate(`SELECT count(*)::bigint AS n FROM "${table}"`)).rows[0].n;
    if (count === 0) { out.push({ table, rows: 0 }); continue; }

    // Order by the primary key so OFFSET paging is stable for the length of the
    // export (no other writer is expected during the migration).
    const pk = (await api.migrate(
      `SELECT a.attname AS col FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)` +
      ` WHERE i.indrelid = '"${table}"'::regclass AND i.indisprimary ORDER BY a.attnum`
    )).rows.map((r) => `"${r.col}"`);
    if (!pk.length) throw new Error(`Table ${table} has no primary key; add it to the exporter by hand.`);

    const CHUNK = 500;
    const lines = [];
    for (let offset = 0; offset < count; offset += CHUNK) {
      const page = (await api.migrate(
        `SELECT row_to_json(t)::text AS row FROM (SELECT * FROM "${table}" ORDER BY ${pk.join(', ')} LIMIT ${CHUNK} OFFSET ${offset}) t`
      )).rows;
      for (const r of page) lines.push(r.row);
    }

    const body = zlib.gzipSync(Buffer.from(lines.join('\n') + '\n'));
    const key = `_migration/${table}.jsonl.gz`;
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: 'application/gzip' }));
    const url = await getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: key }), { expiresIn: 3600 });
    out.push({ table, rows: count, bytes: body.length, url });
  }
  return { ok: true, exported: out };
}
module.exports = { handle, releaseAction, close: () => api.close() };
