// Shared authenticated API for the local dev server and the production Lambda.
const { createStore, poolFromEnv } = require('./match-store.cjs');
const { createAccountStore } = require('./account-store.cjs');
const { createUsageStore, isUnlimited } = require('./usage-store.cjs');
const { verifySupabaseToken } = require('./supabase-id.cjs');
const Targeting = require('../../shared/targeting');
const { createFileStore, readUpload, keyFor } = require('./file-store.cjs');
const { createStore: createApplyStore, poolFromEnv: poolFromEnvApply } = require('./apply-store.cjs');
const tailor = require('../../shared/tailor');
const appliedJobs = require('../../shared/applied');
const { renderPdf } = require('./pdf.cjs');
const { sendPush } = require('./web-push.cjs');
const { toPlainText } = require('../../shared/description');
const jev = require('../../shared/jev');

function createAccountApi({ getDescription, env = process.env, dispatchWorkflow = null }) {
  const jobDescription = getDescription;
  const MAX_BODY = 256 * 1024;
  // A resume upload carries its original file, base64, up to 4 MB (file-store.cjs);
  // the Lambda Function URL itself refuses requests over 6 MB.
  const MAX_UPLOAD_BODY = 5.8 * 1024 * 1024;
  const COOKIE = "fj_session";
  let budget = { hour: -1, used: 0 };
  let pool = null;
  let store = null;
  let accounts = null;
  const db = () => pool || (pool = poolFromEnv(env));
  const matchStore = () => store || (store = createStore(db()));
  const accountStore = () => accounts || (accounts = createAccountStore(db()));
  let usage = null;
  const usageStore = () => usage || (usage = createUsageStore(db(), env));
  let files = null;
  const fileStore = () => (files === null ? (files = createFileStore(env) || false) : files) || null;
  let applies = null;
  const applyStore = () => applies || (applies = createApplyStore(db()));
  const httpError = (status, message) => Object.assign(new Error(message), { status });

  function readBody(req, limit = MAX_BODY) {
    return new Promise((resolve, reject) => {
      if (!/^application\/json\b/i.test(req.headers["content-type"] || "")) {
        reject(httpError(415, "Requests must be JSON."));
        return;
      }
      let size = 0;
      const chunks = [];
      req.on("data", (c) => {
        size += c.length;
        if (size > limit) {
          reject(httpError(413, "That request is too large."));
          req.destroy();
        } else chunks.push(c);
      });
      req.on("end", () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
        catch { reject(httpError(400, "The request was not valid JSON.")); }
      });
      req.on("error", reject);
    });
  }

  function sessionToken(req) {
    const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(req.headers.cookie || "");
    try { return m ? decodeURIComponent(m[1]) : null; }
    catch { return null; }
  }

  function sessionCookie(req, token, maxAge) {
    // Secure only over HTTPS: the dev server is plain http on localhost, where a Secure
    // cookie would never be sent back.
    const secure = req.headers["x-forwarded-proto"] === "https" || req.socket.encrypted ? "; Secure" : "";
    return `${COOKIE}=${token ? encodeURIComponent(token) : ""}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? maxAge : 0}${secure}`;
  }

  async function requireAccount(req) {
    const account = await accountStore().fromSession(sessionToken(req));
    if (!account) throw httpError(401, "Sign in with Google to use resume matching.");
    return account;
  }

  async function handleMatch(account, body) {
    const resumeId = body?.resume_id;
    const jobId = typeof body?.job_id === "string" ? body.job_id : "";
    const title = typeof body?.title === "string" ? body.title.slice(0, 300) : "";
    if (!jobId || jobId.length > 300) throw httpError(400, "No job was given to compare against.");
    const store = matchStore();
    const job = await jobDescription(jobId);

    if (!body.force) {
      const stored = await store.getMatch(account.id, resumeId, jobId, { rubric: jev.RUBRIC_VERSION, descHash: job.hash });
      if (stored && !stored.stale) return stored;
    }
    const resume = await store.body(account.id, resumeId); // also proves the resume is theirs
    if (!jev.apiKeyFor(env)) throw httpError(503, `Resume matching is not configured on this server: AI_PROVIDER is "${jev.PROVIDER}", which needs the ${jev.apiKeyName()} environment variable.`);
    if (toPlainText(job.html).length < 80) throw httpError(422, "This job has no description to compare against.");

    // A ceiling on paid calls per clock hour, so a stuck loop or a busy afternoon cannot
    // run the bill up. Stored scores above do not count against it.
    const hour = Math.floor(Date.now() / 3600000);
    if (budget.hour !== hour) budget = { hour, used: 0 };
    const limit = Number(env.MATCH_HOURLY_BUDGET) || 200;
    if (budget.used >= limit) throw httpError(429, "The hourly limit for resume matching has been reached. Please try again later.");

    // This person's daily allowance (usage-store.cjs): throws 429 "daily_limit" when it
    // is used up, which the page answers with the feedback form. A failed model call
    // gives the check back, so an outage never eats anyone's allowance. Accounts listed
    // in MATCH_UNLIMITED_EMAILS are counted but never refused.
    const allowance = await usageStore().take(account.id, Date.now(), { unlimited: isUnlimited(account, env) });
    budget.used++;
    let assessment;
    try {
      assessment = await jev.assess(resume, { job_id: jobId, title, html: job.html });
    } catch (err) {
      await usageStore().refund(account.id).catch(() => {});
      budget.used = Math.max(0, budget.used - 1);
      throw err;
    }
    const saved = await store.saveMatch(resumeId, jobId, assessment, job.hash);
    return { ...saved, usage: allowance };
  }

  // Returns [status, body, headers?] for every /api/auth, /api/sync, /api/resumes and
  // /api/match request.
  async function handleAccountApi(req, route, query) {
    const m = req.method;

    if (route === "/api/auth/config" && m === "GET") return [200, { supabaseUrl: env.SUPABASE_URL || null, supabaseKey: env.SUPABASE_PUBLISHABLE_KEY || null }];
    if (route === "/api/push/vapid-key" && m === "GET") return [200, { publicKey: env.VAPID_PUBLIC_KEY || null }];
    if (route === "/api/auth/me" && m === "GET") return [200, { account: await accountStore().fromSession(sessionToken(req)) }];
    if (route === "/api/auth/supabase" && m === "POST") {
      const b = await readBody(req);
      const claims = await verifySupabaseToken(b?.token, env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY);
      const r = await accountStore().signIn(claims, b?.visitor, { seen: b?.seen, filters: b?.filters, saved: b?.saved });
      const { token, maxAge, ...out } = r;
      return [200, out, { "set-cookie": sessionCookie(req, token, maxAge) }];
    }
    if (route === "/api/auth/logout" && m === "POST") {
      await readBody(req);
      await accountStore().signOut(sessionToken(req));
      return [200, { ok: true }, { "set-cookie": sessionCookie(req, null) }];
    }

    if (route === "/api/company-suggestions") {
      if (m !== "POST") return [405, { error: "Use POST to send a suggestion." }, { allow: "POST" }];
      const b = await readBody(req, 32 * 1024);
      const field = (key, limit) => {
        const value = b?.[key];
        if (value == null || value === "") return null;
        if (typeof value !== "string" || value.length > limit || value.includes("\0")) {
          throw httpError(400, `Invalid ${key.replaceAll("_", " ")}.`);
        }
        return value.trim() ? value : null;
      };
      const id = field("id", 36), visitor = field("visitor_id", 36);
      const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
      if (!uuid.test(id) || !uuid.test(visitor)) throw httpError(400, "Missing submission or browser ID.");
      const company = field("company_name", 200), url = field("submitted_url", 2048);
      const message = field("message", 4096);
      const notes = message ?? field("notes", 2000);
      if (!company && !url && !message) throw httpError(400, "Enter a company name, a link, or a short suggestion.");
      if (url) {
        let parsed;
        const link = url.trim();
        try { parsed = new URL(/^[\w+.-]+:/.test(link) ? link : "https://" + link); } catch { /* invalid */ }
        if (!parsed || !["http:", "https:"].includes(parsed.protocol) || !parsed.hostname.includes(".") || parsed.username || parsed.password || /\s/.test(link)) {
          throw httpError(400, "Enter a website, careers page, or job posting link.");
        }
      }
      const rawCountry = req.headers["cloudfront-viewer-country"];
      const country = /^[A-Z]{2}$/.test(rawCountry) && rawCountry !== "XX" ? rawCountry : null;
      const account = await accountStore().fromSession(sessionToken(req));
      await db().query(
        `INSERT INTO company_suggestions (id, company_name, submitted_url, notes, visitor_id, visitor_name,
           account_id, country, page, firm, list_view, locale, timezone, user_agent, list_country)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT (id) DO NOTHING`,
        [id, company, url, notes, visitor, field("visitor_name", 80), account?.id || null,
          country, field("page", 128) || "/", field("firm", 160), field("list_view", 20), field("locale", 80),
          field("timezone", 100), req.headers["user-agent"]?.slice(0, 512) || null, ["US", "IN"].includes(b.list_country) ? b.list_country : null]
      );
      return [200, { saved: true }];
    }

    const adminKey = req.headers["x-admin-key"] || "";
    const isAdmin = !!(env.SCRAPE_ADMIN_KEY && adminKey.length === env.SCRAPE_ADMIN_KEY.length &&
      [...adminKey].every((c, i) => c === env.SCRAPE_ADMIN_KEY[i]));

    // Internal/runner recording route: called by the 15-minute auto-apply CI runner or
    // Telegram-triggered job to save outcomes in Postgres + trigger notifications.
    if (route === "/api/apply/record" && m === "POST") {
      if (!env.SCRAPE_ADMIN_KEY || !isAdmin) throw httpError(401, "Admin key required.");
      const b = await readBody(req);
      const targetAccount = (typeof b?.accountId === "string" && b.accountId) || await applyStore().resolveRunnerAccountId();
      let application = null;
      if (b?.url && b?.recordApplication !== false) {
        const savedApp = await applyStore().upsertApplication(targetAccount, {
          url: b.url,
          jobId: b.jobId || b.id,
          source: b.source === "manual-link" ? "manual-link" : "scraped",
          title: b.title,
          company: b.company,
          ats: b.ats,
          status: b.status || "submitted",
          rejectedAtStage: b.rejectedAtStage,
          matchScore: b.matchScore,
          tailoredKeywords: b.tailoredKeywords,
          resume: b.resume,
          filled: b.filled,
          questions: b.questions,
          note: b.note ?? b.detail,
        });
        application = savedApp.record;
      }
      // Pre-score drops: ledger only — no application row, no bell, no push.
      if (b?.status === "filtered" && b?.jobId) {
        await applyStore().addTargetingDrop(targetAccount, b.jobId, b.detail || "unknown").catch(() => {});
        return [200, { ok: true, dropped: true }];
      }
      let notification = null;
      // The scheduled runner records under the synthetic 'owner' account; the ping
      // goes to the real humans behind owner accounts instead, dashboard bell and
      // web push both, so a question never sits unanswered because nobody saw it.
      const pingTargets = targetAccount === "owner" ? await applyStore().listOwnerAccountIds() : [targetAccount];
      if (b?.notification && pingTargets.length) {
        for (const pingAccount of pingTargets) {
          notification = await applyStore().notify(pingAccount, {
            kind: b.notification.kind || "info",
            jobId: b.notification.jobId || b.jobId || null,
            jobUrl: b.notification.jobUrl || b.url || null,
            title: b.notification.title,
            body: b.notification.body,
          }).catch(() => null);
          await dispatchWebPush(pingAccount, {
            title: b.notification.title,
            body: b.notification.body,
            url: "applied.html",
          }).catch(() => {});
        }
      }
      // Complete the manual link this outcome belongs to, if any.
      if (b?.linkId) {
        const linkStatus = b.status === "submitted" ? "applied"
          : b.status === "needs_review" ? "needs-answer"
          : b.status === "error" ? "failed" : null;
        if (linkStatus) {
          await applyStore().updateLink(targetAccount, b.linkId, {
            status: linkStatus,
            resultApplicationId: application ? application.id : null,
          }).catch(() => {});
        }
      }
      return [200, { ok: true, accountId: targetAccount, application, notification }];
    }

    // The dashboard's answer box: questions a form asked, answered by the owner in the
    // browser and stored in the database, so the next scheduled run uses them without
    // a repo commit. The scheduled runner also pulls this list with the admin key.
    if (route === "/api/apply/answers") {
      const sessionAccount = await accountStore().fromSession(sessionToken(req));
      if (!isAdmin && !(sessionAccount && sessionAccount.isAdmin)) {
        throw httpError(401, "Sign in with the owner account to manage answers.");
      }
      if (m === "GET") return [200, { answers: await applyStore().listAnswers() }];
      if (m !== "POST") return [405, { error: "Use GET or POST." }, { allow: "GET, POST" }];
      const b = await readBody(req);
      const saved = await applyStore().putAnswers(b?.answers);
      // An application id means "this answer unblocks that application": mark it
      // ready so the next 15-minute run applies with the new answer.
      if (b?.applicationId) {
        await applyStore().markApplicationReady(sessionAccount ? sessionAccount.id : (await applyStore().listOwnerAccountIds())[0], b.applicationId)
          .catch(() => {});
      }
      return [200, { ok: true, saved: saved.saved, markedReady: !!b?.applicationId }];
    }

    // ---- targeting: the owner's standing rules for the runner (shared/targeting.js) ----
    if (route === "/api/targeting") {
      // The scheduled runner reads the owner's targeting with the admin key; the
      // dashboard reads and writes it with the owner session.
      const sessionAccount = await accountStore().fromSession(sessionToken(req));
      const allowed = isAdmin || (sessionAccount && sessionAccount.isAdmin);
      if (!allowed) throw httpError(401, "Sign in with the owner account to manage targeting.");
      const owners = await applyStore().listOwnerAccountIds();
      const ownerId = (sessionAccount && sessionAccount.isAdmin) ? sessionAccount.id : owners[0];
      if (!ownerId) return [200, { targeting: Targeting.normalizeTargeting(null), owners: [] }];
      if (m === "GET") return [200, { targeting: await applyStore().getTargeting(ownerId), ownerAccountId: ownerId }];
      if (m !== "PUT") return [405, { error: "Use GET or PUT." }, { allow: "GET, PUT" }];
      const b = await readBody(req);
      const saved = await applyStore().putTargeting(ownerId, b?.targeting ?? b);
      return [200, { targeting: saved }];
    }

    if (route === "/api/targeting/stats" && m === "GET") {
      const sessionAccount = await accountStore().fromSession(sessionToken(req));
      if (!isAdmin && !(sessionAccount && sessionAccount.isAdmin)) throw httpError(401, "Sign in with the owner account.");
      const ownerId = (sessionAccount && sessionAccount.isAdmin) ? sessionAccount.id : (await applyStore().listOwnerAccountIds())[0];
      if (!ownerId) return [200, { stats: { filtered7d: 0, callsAvoided: 0, threshold: 80 } }];
      return [200, { stats: await applyStore().getTargetingStats(ownerId) }];
    }

    // ---- manual links: URLs the owner pasted; the runner applies to them directly ----
    if (route === "/api/links/queued" && m === "GET") {
      if (!isAdmin) throw httpError(401, "Admin key required.");
      return [200, { links: await applyStore().listQueuedLinks() }];
    }
    const applyNowMatch = m === "POST" && /^\/api\/links\/([^/]+)\/apply-now$/.exec(route);
    if (applyNowMatch || (route === "/api/links/apply-now" && m === "POST")) {
      const sessionAccount = await accountStore().fromSession(sessionToken(req));
      if (!isAdmin && !(sessionAccount && sessionAccount.isAdmin)) throw httpError(401, "Sign in with the owner account.");
      const b = applyNowMatch ? {} : await readBody(req);
      const linkId = String((applyNowMatch && decodeURIComponent(applyNowMatch[1])) || b?.id || query.get("id") || "");
      const links = await applyStore().listLinks(sessionAccount ? sessionAccount.id : (await applyStore().listOwnerAccountIds())[0]);
      const link = links.find((l) => l.id === linkId);
      if (!link) throw httpError(404, "No such link.");
      if (!dispatchWorkflow) throw httpError(503, "Workflow dispatch is not wired on this deployment.");
      await applyStore().updateLink(link.accountId || sessionAccount.id, link.id, { status: "applying", lastAttemptAt: Date.now() });
      // No per-link input needed: the dispatched run picks up every queued link.
      const err = await dispatchWorkflow("auto-apply.yml", { ref: "main" });
      if (err) {
        await applyStore().updateLink(link.accountId || sessionAccount.id, link.id, { status: "failed" }).catch(() => {});
        return [err[0], err[1], {}];
      }
      return [202, { ok: true, queued: true, link }];
    }
    if (route === "/api/links") {
      const sessionAccount = await accountStore().fromSession(sessionToken(req));
      if (!isAdmin && !(sessionAccount && sessionAccount.isAdmin)) throw httpError(401, "Sign in with the owner account.");
      const accountId = sessionAccount ? sessionAccount.id : (await applyStore().listOwnerAccountIds())[0];
      if (m === "GET") return [200, { links: await applyStore().listLinks(accountId) }];
      if (m === "POST") {
        const b = await readBody(req);
        const link = await applyStore().createLink(accountId, b);
        return [201, { link }];
      }
      if (m === "DELETE") {
        const id = query.get("id");
        if (!id) throw httpError(400, "A link id is required.");
        return [200, await applyStore().deleteLink(accountId, id)];
      }
      return [405, { error: "Use GET, POST or DELETE." }, { allow: "GET, POST, DELETE" }];
    }

    // ---- audit: per-run counts + the pre-score drop log -------------------------
    if (route === "/api/runs" && m === "POST") {
      if (!env.SCRAPE_ADMIN_KEY || !isAdmin) throw httpError(401, "Admin key required.");
      const b = await readBody(req);
      await applyStore().putRunStats(b?.runId || query.get("runId"), b?.counts);
      return [200, { ok: true }];
    }
    if (route === "/api/runs" && m === "GET") {
      const sessionAccount = await accountStore().fromSession(sessionToken(req));
      if (!isAdmin && !(sessionAccount && sessionAccount.isAdmin)) throw httpError(401, "Sign in with the owner account.");
      const ownerId = (sessionAccount && sessionAccount.isAdmin) ? sessionAccount.id : (await applyStore().listOwnerAccountIds())[0];
      const stats = await applyStore().listRunStats();
      // Freshness: last apply straight from the applications, last scored run from
      // the run stats. Last scrape comes with /api/scrape's data summary.
      let lastApplyAt = null;
      let lastScoreAt = null;
      if (ownerId) {
        const list = await applyStore().listApplications(ownerId, { limit: 500 });
        for (const a of list) {
          if (a.appliedAt && (!lastApplyAt || a.appliedAt > lastApplyAt)) lastApplyAt = a.appliedAt;
          if (a.matchScore != null) {
            const t = Date.parse(a.updatedAt);
            if (!lastScoreAt || t > lastScoreAt) lastScoreAt = t;
          }
        }
      }
      const scoredRun = stats.find((r) => (r.counts.scored || 0) > 0);
      return [200, { runs: stats, freshness: { lastApplyAt, lastScoreAt: lastScoreAt ? new Date(lastScoreAt).toISOString() : null, lastScoreRunAt: scoredRun ? new Date(scoredRun.at).toISOString() : null } } ];
    }
    if (route === "/api/targeting/drops" && m === "GET") {
      const sessionAccount = await accountStore().fromSession(sessionToken(req));
      if (!isAdmin && !(sessionAccount && sessionAccount.isAdmin)) throw httpError(401, "Sign in with the owner account.");
      const ownerId = (sessionAccount && sessionAccount.isAdmin) ? sessionAccount.id : (await applyStore().listOwnerAccountIds())[0];
      if (!ownerId) return [200, { drops: [], total: 0 }];
      const body = await applyStore().listDrops(ownerId, {
        reason: query.get("reason") || "",
        offset: Number(query.get("offset")) || 0,
        limit: Number(query.get("limit")) || 20,
      });
      return [200, body];
    }

    // ---- home feed: the triage queue (applications blocked on an answer) --------
    if (route === "/api/queue" && m === "GET") {
      const sessionAccount = await accountStore().fromSession(sessionToken(req));
      if (!isAdmin && !(sessionAccount && sessionAccount.isAdmin)) throw httpError(401, "Sign in with the owner account.");
      const accountId = sessionAccount ? sessionAccount.id : await applyStore().resolveRunnerAccountId();
      const list = await applyStore().listApplications(accountId);
      const queue = list.filter((a) => a.status === "needs_review" && a.questions?.length);
      return [200, { queue }];
    }

    // The runner's re-apply list: answered applications waiting for the next run.
    if (route === "/api/queue/ready" && m === "GET") {
      if (!isAdmin) throw httpError(401, "Admin key required.");
      const list = await applyStore().listApplications(await applyStore().resolveRunnerAccountId());
      const ready = list
        .filter((a) => a.status === "ready")
        .map((a) => ({ id: a.id, url: a.url, jobId: a.jobId, title: a.title, company: a.company, source: a.source }));
      return [200, { ready }];
    }

    // Recent applications, for the home-feed strip. sort=recent is the only order.
    if (route === "/api/applications" && m === "GET") {
      const sessionAccount = await accountStore().fromSession(sessionToken(req));
      if (!sessionAccount) throw httpError(401, "Sign in with Google to view your applications.");
      const limit = Number(query.get("limit")) || 10;
      const list = await applyStore().listApplications(sessionAccount.id, { limit });
      return [200, { applications: list }];
    }

    // Applications tracker: works both with a signed-in Google account and with admin key.
    if (route === "/api/applied") {
      let account = await accountStore().fromSession(sessionToken(req));
      if (!account && isAdmin) account = { id: await applyStore().resolveRunnerAccountId() };
      if (!account) throw httpError(401, "Sign in with Google to view your applications.");
      if (m === "GET") {
        const list = await applyStore().listApplications(account.id);
        return [200, { applications: list, summary: appliedJobs.summary(list) }];
      }
      if (m === "POST") {
        const b = await readBody(req);
        const changed = await applyStore().upsertApplication(account.id, b);
        return [200, { application: changed.record, summary: changed.summary }];
      }
      return [405, { error: "Use GET or POST." }, { allow: "GET, POST" }];
    }

    async function dispatchWebPush(accountId, payload) {
      if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return 0;
      let sent = 0;
      const subs = await applyStore().listPushSubscriptions(accountId).catch(() => []);
      for (const sub of subs) {
        try {
          const res = await sendPush(sub, payload, env);
          if (res.sent) sent++;
          if (res.gone) await applyStore().removePushSubscription(accountId, sub.endpoint).catch(() => {});
        } catch { /* keep going */ }
      }
      return sent;
    }

    const account = await requireAccount(req);

    if (route === "/api/push/subscribe" && m === "POST") {
      const b = await readBody(req);
      return [200, await applyStore().savePushSubscription(account.id, b, req.headers["user-agent"])];
    }
    if (route === "/api/push/subscribe" && m === "DELETE") {
      const b = await readBody(req);
      return [200, await applyStore().removePushSubscription(account.id, b?.endpoint)];
    }
    if (route === "/api/push/test" && m === "POST") {
      const count = await dispatchWebPush(account.id, {
        title: "Find Jobs alerts active",
        body: "Mobile push notifications are working for auto-apply and OA alerts.",
        url: "applied.html",
      });
      return [200, { ok: true, sent: count }];
    }

    if (route === "/api/match/usage" && m === "GET") return [200, { usage: await usageStore().usage(account.id, Date.now(), { unlimited: isUnlimited(account, env) }) }];
    // Feedback that unlocks more checks once today's are used up (usage-store.cjs).
    // Not /api/match/feedback: that is the per-analysis thumbs up/down review.
    if (route === "/api/match/unlock" && m === "POST") {
      const b = await readBody(req);
      return [200, { usage: await usageStore().feedback(account.id, { rating: b?.rating, message: b?.message, jobId: b?.job_id }) }];
    }

    if (route === "/api/sync" && m === "GET") return [200, await accountStore().getSync(account.id)];
    if (route === "/api/sync/seen" && m === "POST") {
      await accountStore().addSeen(account.id, (await readBody(req))?.seen);
      return [200, { ok: true }];
    }
    if (route === "/api/sync/saved" && m === "PUT") {
      await accountStore().putSaved(account.id, (await readBody(req))?.items);
      return [200, { ok: true }];
    }
    if (route === "/api/sync/filters" && m === "PUT") {
      await accountStore().putFilters(account.id, (await readBody(req))?.items);
      return [200, { ok: true }];
    }
    if (route === "/api/resumes" && m === "GET") return [200, { resumes: await matchStore().list(account.id) }];
    // The original file and the text the browser extracted from it arrive together.
    // The file is stored first, under the id the row will have; if the row then cannot
    // be written, the file is removed again, so no file is ever kept without its row.
    if (route === "/api/resumes" && m === "POST") {
      const b = await readBody(req, MAX_UPLOAD_BODY);
      const store = matchStore();
      const upload = b?.file && fileStore() ? readUpload(b.file) : null;
      const id = store.newId();
      const file = upload ? { key: keyFor(account.id, id, upload.ext), type: upload.type, size: upload.size } : null;
      if (file) await fileStore().put(file.key, upload.bytes, file.type);
      try {
        return [200, { resume: await store.add(account.id, b?.visitor, { id, label: b?.label, fileName: b?.fileName, body: b?.text, file }) }];
      } catch (err) {
        if (file) await fileStore().remove(file.key).catch(() => {});
        throw err;
      }
    }
    // The row stays (soft delete); its file is tagged so the bucket erases it in 30 days.
    // A failed tag does not undo the delete the person asked for, but it is logged,
    // since that file would then be kept indefinitely.
    if (route.startsWith("/api/resumes/") && m === "DELETE") {
      const key = await matchStore().remove(account.id, decodeURIComponent(route.slice("/api/resumes/".length)));
      if (key && fileStore()) await fileStore().markDeleted(key).catch((err) => console.error(`Could not mark ${key} deleted: ${err.message}`));
      return [200, { ok: true }];
    }
    if (route === "/api/match" && m === "GET") {
      const jobId = query.get("job") || "";
      const job = await jobDescription(jobId);
      const stored = await matchStore().getMatch(account.id, query.get("resume"), jobId, { rubric: jev.RUBRIC_VERSION, descHash: job.hash });
      return [200, stored && stored.stale ? { match: null, stale: stored } : { match: stored }];
    }
    if (route === "/api/match/feedback" && m === "POST") {
      return [200, { feedback: await matchStore().reviewMatch(account.id, await readBody(req)) }];
    }
    if (route === "/api/match" && m === "POST") return [200, await handleMatch(account, await readBody(req))];

    // ---- auto-apply: profile, tailoring, notifications ---------------------
    if (route === "/api/apply-profile" && m === "GET") return [200, { profile: await applyStore().getProfile(account.id) }];
    if (route === "/api/apply-profile" && m === "PUT") return [200, { profile: await applyStore().putProfile(account.id, await readBody(req)) }];

    if (route === "/api/notifications" && m === "GET") {
      const notifications = await applyStore().listNotifications(account.id, { unreadOnly: query?.get("unread") === "1" });
      return [200, { notifications, unread: notifications.filter((n) => !n.read).length }];
    }
    if (route === "/api/notifications/read" && m === "POST") {
      return [200, await applyStore().markRead(account.id, (await readBody(req))?.ids)];
    }

    // Tailor the account's chosen resume for one job: weave the posting's keywords
    // into the resume's own lines, keep the PDF, and apply the fit gate. A poor fit
    // is stored and notified, never papered over.
    if (route === "/api/tailor" && m === "POST") {
      const b = await readBody(req);
      const jobId = String(b?.job || "");
      const resumeId = String(b?.resume || "");
      const title = typeof b?.title === "string" ? b.title.slice(0, 300) : "";
      const company = typeof b?.company === "string" ? b.company.slice(0, 200) : "";
      const job = await jobDescription(jobId);
      const text = toPlainText(job.html);
      if (text.length < 80) throw httpError(422, "This job has no description to tailor against.");
      const resumeBody = await matchStore().body(account.id, resumeId);
      // The fit verdict comes from the stored assessment; tailoring never runs blind.
      const assessment = await matchStore().getMatch(account.id, resumeId, jobId, { rubric: jev.RUBRIC_VERSION, descHash: job.hash });
      if (!assessment || assessment.stale) throw httpError(409, "Analyze the resume for this job first — the fit decision needs a current score.");
      const profile = await applyStore().getProfile(account.id);
      const minScore = profile?.minScore || 70;
      const decision = tailor.fitDecision(assessment, minScore);
      if (!decision.apply) {
        // No model call for a job the gate already refused — record and tell the person.
        const weak = (assessment.findings || []).filter((f) => f.status !== "shown" && f.kind !== "preferred");
        const changes = (decision.missing || weak.map((f) => f.text)).slice(0, 6).map((t) => `• ${t}`).join("\n");
        await applyStore().putTailored(account.id, { jobId, resumeId, body: resumeBody, keywords: [], score: decision.score, decision: "skipped" });
        await applyStore().notify(account.id, {
          kind: "fit_warning", jobId,
          title: `Skipped: ${title || jobId} — fit ${decision.score ?? "?"}/100`,
          body: `This posting was not auto-applied to. Before applying by hand, address:\n${changes || "the gaps listed in the resume match analysis."}`,
        });
        return [200, { tailored: await applyStore().getTailored(account.id, jobId, resumeId), decision, minScore }];
      }
      const keywords = tailor.keywordsFor(assessment);
      const out = await tailor.tailor(resumeBody, { title, company, text }, keywords);
      let fileKey = null;
      const files2 = fileStore();
      if (files2) {
        fileKey = applyStore().tailoredKey(account.id, jobId, resumeId);
        await files2.put(fileKey, renderPdf(out.body), "application/pdf");
      }
      const verdict = decision.apply ? "pending" : "skipped";
      const savedRow = await applyStore().putTailored(account.id, {
        jobId, resumeId, body: out.body, keywords: out.added.length ? out.added : keywords,
        score: decision.score, decision: verdict, fileKey,
      });
      if (!decision.apply) {
        const weak = (assessment.findings || []).filter((f) => f.status !== "shown" && f.kind !== "preferred");
        const changes = (decision.missing || weak.map((f) => f.text)).slice(0, 6).map((t) => `• ${t}`).join("\n");
        await applyStore().notify(account.id, {
          kind: "fit_warning", jobId,
          title: `Skipped: ${title || jobId} — fit ${decision.score ?? "?"}/100`,
          body: `This posting was not auto-applied to. Before applying by hand, address:\n${changes || "the gaps listed in the resume match analysis."}`,
        });
      }
      return [200, {
        tailored: { ...savedRow, added: out.added, notes: out.notes },
        decision, minScore,
      }];
    }

    // The tailored PDF itself, only to its own account.
    if (route === "/api/tailor/file" && m === "GET") {
      const jobId = query?.get("job") || "";
      const resumeId = query?.get("resume") || "";
      const row = await applyStore().getTailored(account.id, jobId, resumeId);
      if (!row?.fileKey) throw httpError(404, "No tailored resume file for that job yet.");
      const files3 = fileStore();
      if (!files3) throw httpError(503, "File storage is not configured on this server.");
      const bytes = await files3.get(row.fileKey);
      return [200, bytes, { "content-type": "application/pdf", "content-disposition": `inline; filename="tailored-${jobId}.pdf"` }];
    }
    throw httpError(404, "Not found.");
  }

  /** Whether this request's session cookie belongs to an owner account (is_admin):
   *  the operator paths (scrape, auto-apply) accept the signed-in owner instead of
   *  demanding the admin key on every click. */
  async function isOwnerSession(req) {
    try {
      const account = await accountStore().fromSession(sessionToken(req));
      // fromSession returns the mapped account (isAdmin), not the raw row.
      return !!(account && account.isAdmin);
    } catch (err) {
      console.error("isOwnerSession:", err.name, err.message);
      return false;
    }
  }

  return { handle: handleAccountApi, isOwnerSession, migrate: (sql) => db().query(sql), close: () => pool?.end() };
}
module.exports = { createAccountApi };
