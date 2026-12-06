// admin.html: the scrape dashboard. An operator page, deliberately outside the public
// navigation: it shows the last runs of the scrape workflow and a "Scrape now" button
// that dispatches the same workflow scripts/refresh.js presses.
//
// Locally the dev server answers /api/scrape by running scraper/scrape.js here; on the
// deployed site the Pages worker dispatches GitHub Actions with a token that never
// reaches the browser. The admin key (SCRAPE_ADMIN_KEY on the worker) is asked for on
// first use and kept in this browser's localStorage only.
import { useEffect, useState } from "react";
import { RefreshCwIcon, RotateCwIcon, ExternalLinkIcon } from "lucide-react";
import { toast } from "sonner";
import { mount } from "./boot.jsx";
import SiteHeader from "./components/SiteHeader.jsx";
import SiteFooter from "./components/SiteFooter.jsx";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CONTAINER } from "./lib/layout.js";
import { ENDPOINT } from "./lib/api.js";

const KEY_STORE = "vc-directory-admin-key";
const relative = (iso) => {
  if (!iso) return null;
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
};

// Actions' own words for a run, coloured the way CI conventionally colours them.
const CONCLUSION = {
  success: { label: "OK", class: "text-emerald-600 dark:text-emerald-400" },
  failure: { label: "Failed", class: "text-red-600 dark:text-red-400" },
  cancelled: { label: "Cancelled", class: "text-muted-foreground" },
  startup_failure: { label: "Failed", class: "text-red-600 dark:text-red-400" },
};

function RunRow({ run }) {
  const c = CONCLUSION[run.conclusion] || {};
  const live = !run.conclusion;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b py-2 last:border-b-0 text-sm">
      <span className={`w-20 shrink-0 font-medium ${live ? "text-amber-600 dark:text-amber-400" : c.class || "text-muted-foreground"}`}>
        {live ? "Running…" : c.label || run.conclusion}
      </span>
      <span className="text-muted-foreground">{run.event === "workflow_dispatch" ? "manual" : run.event === "schedule" ? "cron" : run.event}</span>
      <span className="text-muted-foreground" title={run.createdAt}>{relative(run.createdAt)}</span>
      {run.url && (
        <a className="ml-auto inline-flex items-center gap-1 text-muted-foreground hover:text-foreground" href={run.url} target="_blank" rel="noopener noreferrer">
          log <ExternalLinkIcon className="size-3.5" aria-hidden />
        </a>
      )}
    </li>
  );
}

export default function Admin() {
  const [status, setStatus] = useState(null); // { configured, runs, error?, local?, running?, lastScrapedAt?, roles?, log?, data? }
  const [key, setKey] = useState(() => { try { return localStorage.getItem(KEY_STORE) || ""; } catch { return ""; } });
  const [owner, setOwner] = useState(false); // signed in as the owner account: no key needed
  const [dispatching, setDispatching] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    // The signed-in owner runs everything without the admin key.
    fetch("api/auth/me", { cache: "no-store" }).then((r) => r.json()).then((d) => setOwner(!!d?.account?.isAdmin)).catch(() => {});
  }, []);

  const load = async () => {
    try {
      let r = await fetch("api/scrape", { cache: "no-store" });
      let data = await r.json().catch(() => null);
      if ((!r.ok || !data) && (r.status === 403 || r.status === 404 || r.status === 405 || !data) && ENDPOINT) {
        r = await fetch(`${ENDPOINT}/api/scrape`, { cache: "no-store" });
        data = await r.json().catch(() => null);
      }
      if (!data) throw new Error("Invalid response");
      setStatus(data);
    } catch {
      setStatus({ configured: false, error: "Could not reach the scrape API.", runs: [] });
    }
  };
  useEffect(() => { load(); }, []);

  // "Refresh": re-fetch the current data — the latest published counts and the run
  // list — without dispatching anything. Scrape now is for new jobs; this is for
  // seeing what's already there.
  const refresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  // While a run is live, keep asking: the run list moves and the local runner ends.
  useEffect(() => {
    if (!status?.runs?.some((r) => !r.conclusion) && !status?.running) return;
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [status]);

  const scrapeNow = async () => {
    if (!key && !owner) { toast.error("Sign in with the owner account, or enter the admin key."); return; }
    setDispatching(true);
    try {
      const headers = key ? { "x-admin-key": key } : {};
      let r = await fetch("api/scrape", { method: "POST", headers });
      let body = await r.json().catch(() => null);
      if (!r.ok && (r.status === 403 || r.status === 404 || r.status === 405) && !body?.error && ENDPOINT) {
        r = await fetch(`${ENDPOINT}/api/scrape`, { method: "POST", headers });
        body = await r.json().catch(() => null);
      }
      body = body || {};
      if (r.ok) {
        try { localStorage.setItem(KEY_STORE, key); } catch { /* private mode */ }
        toast.success(body.local ? "Scrape started on this machine." : "Scrape dispatched — GitHub Actions is picking it up.");
      } else {
        toast.error(body.error || `The scrape could not be started (${r.status}).`);
      }
      load();
    } catch {
      toast.error("Could not reach the scrape API.");
    } finally {
      setDispatching(false);
    }
  };

  const runs = status?.runs || [];

  return (
    <>
      <SiteHeader active={null} country={null} account={false} counter={false} />
      <div className={CONTAINER}>
        <div className="mx-auto max-w-2xl pt-6 pb-4 sm:pt-10 md:pt-14">
          <h1 id="content" tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none sm:text-3xl">Scrape dashboard</h1>
          <p className="mt-3 text-base text-muted-foreground sm:text-lg">
            The listings are scraped twice daily on GitHub Actions. This page can also start a run right now, and shows how the recent ones went.
          </p>
          <p className="mt-2 text-sm">
            <a href="audit" className="inline-flex items-center gap-1 font-medium underline underline-offset-4">
              Open Audit<ExternalLinkIcon className="size-3.5" aria-hidden="true" />
            </a>
            <span className="text-muted-foreground"> for the run feed with per-run counts and data freshness.</span>
          </p>

          <section className="mt-8 flex flex-wrap items-end gap-3">
            <div className="min-w-0 flex-1 basis-56">
              <label htmlFor="admin-key" className="mb-1.5 block text-sm font-medium">Admin key</label>
              <Input id="admin-key" type="password" value={key} onChange={(e) => setKey(e.target.value)}
                placeholder={status?.local ? "optional locally" : "SCRAPE_ADMIN_KEY"} autoComplete="off" />
            </div>
            <Button variant="outline" onClick={refresh} disabled={refreshing} className="gap-2">
              <RotateCwIcon className={`size-4 ${refreshing ? "animate-spin" : ""}`} aria-hidden />
              Refresh
            </Button>
            <Button onClick={scrapeNow} disabled={dispatching || status?.running} className="gap-2">
              <RefreshCwIcon className={`size-4 ${dispatching || status?.running ? "animate-spin" : ""}`} aria-hidden />
              {dispatching ? "Dispatching…" : status?.running ? "Scraping…" : "Scrape now"}
            </Button>
          </section>

          {status?.data?.roles != null && (
            <p className="mt-4 text-sm text-muted-foreground">
              Published data: <span className="font-medium text-foreground">{status.data.roles.toLocaleString()} roles</span>
              {status.data.companies ? <> at <span className="font-medium text-foreground">{status.data.companies.toLocaleString()} companies</span></> : null}.
              {/* Data freshness (last scrape / score / apply) lives on the Audit page. */}
            </p>
          )}

          {status?.error && <p className="mt-4 text-sm text-red-600 dark:text-red-400">{status.error}</p>}
          {!status?.configured && !status?.error && (
            <p className="mt-4 text-sm text-muted-foreground">
              Dispatch is not configured on this deployment. The worker needs GH_REPO, GH_SCRAPE_TOKEN and SCRAPE_ADMIN_KEY set; locally, the dev server runs the scraper itself.
            </p>
          )}
          {status?.local && status.lastScrapedAt && (
            <p className="mt-4 text-sm text-muted-foreground">Local data last scraped {relative(status.lastScrapedAt)}.</p>
          )}

          <section className="mt-8">
            <h2 className="mb-2 text-sm font-medium">Recent runs</h2>
            {runs.length
              ? <ul className="rounded-lg border">{runs.map((r) => <RunRow key={r.id} run={r} />)}</ul>
              : <p className="text-sm text-muted-foreground">{status?.configured ? "No runs found." : "—"}</p>}
          </section>

          {status?.local && status.log && (
            <section className="mt-8">
              <h2 className="mb-2 text-sm font-medium">Local scrape log</h2>
              <pre className="max-h-72 overflow-auto rounded-lg border bg-muted/40 p-3 text-xs leading-5 whitespace-pre-wrap">{status.log}</pre>
            </section>
          )}
        </div>
      </div>
      <SiteFooter />
    </>
  );
}

mount(Admin);
