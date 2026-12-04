// applied.html: every posting the auto-apply bot sent, or stopped on, and how far each
// has got. The list itself is data/applied.json on the machine running the bot, written
// by scripts/dev-server.js when /api/apply finishes and updated here with a status
// change; shared/applied.js owns the statuses and the merge, so the page and the server
// agree on what "submitted" means and what "further along" is.
//
// Deployed, the file does not exist and the worker answers 501 with a pointer to the
// dev server; the page shows that sentence rather than an empty list that would read as
// "nothing applied yet". A "needs_review" entry is a form the bot stopped on: nothing
// has gone out, and the row says so instead of drawing progress that has not happened.
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowUpRight, CheckCircle2Icon, CircleAlertIcon, FileCheck2Icon } from "lucide-react";
import { toast } from "sonner";
import SiteHeader from "../components/SiteHeader.jsx";
import SiteFooter from "../components/SiteFooter.jsx";
import SelectMenu from "../components/SelectMenu.jsx";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { CONTAINER } from "../lib/layout.js";
import { relativeDate } from "../lib/jobs.js";
// A plain <script>, as shared/description.js is on the job pages: the file sets the
// global so the dev server (require) and this page (self) run the same vocabulary.
import "../../../shared/applied.js";

const { STATUSES, STEPS, statusInfo, cleanUrl, keyFor } = self.AppliedJobs;
const STATUS_OPTIONS = STATUSES.map((s) => ({ value: s.id, label: s.label }));
const TONE = {
  attention: "border-amber-500/40 text-amber-700 dark:text-amber-400",
  open: "border-border text-foreground",
  good: "border-emerald-500/40 text-emerald-700 dark:text-emerald-400",
  muted: "text-muted-foreground",
};

/** Every posting as a row: what it is, how far it got, and the status to move it to. */
function ApplicationRow({ item, disabled, onStatus }) {
  const info = statusInfo(item.status);
  const sent = !!item.appliedAt;
  const host = (() => {
    try { return new URL(item.url).hostname.replace(/^www\./, ""); } catch { return cleanUrl(item.url); }
  })();

  return (
    <li className="grid gap-3 border-b py-4 last:border-b-0 md:grid-cols-[minmax(0,1fr)_auto] md:items-start md:gap-6">
      <div className="min-w-0">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <a href={item.url} target="_blank" rel="noopener noreferrer"
            className="rounded-sm font-medium outline-none hover:underline hover:underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring">
            {item.title || item.company || host}
            <ArrowUpRight data-icon="inline-end" className="size-3.5" aria-hidden="true" />
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
          <Badge variant="outline" className={TONE[info.tone]}>{info.label}</Badge>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          {[item.company, item.ats ? item.ats.charAt(0).toUpperCase() + item.ats.slice(1) : null, host].filter(Boolean).join(" · ")}
        </p>

        {sent ? (
          <div className="mt-2 flex items-center gap-2">
            {/* Four dots: how many of the stages the application has reached. Decorative;
                the label beside them is what a screen reader reads. */}
            <span className="inline-flex gap-1" aria-hidden="true">
              {Array.from({ length: STEPS }, (_, i) => (
                <i key={i} className={`block h-1.5 w-6 rounded-full ${i < info.step ? "bg-foreground" : "bg-border"}`} />
              ))}
            </span>
            <span className="text-xs text-muted-foreground">
              Step {info.step} of {STEPS} · applied {relativeDate(item.appliedAt)}
            </span>
          </div>
        ) : (
          <p className="mt-2 flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400">
            <CircleAlertIcon className="size-3.5" aria-hidden="true" />
            Nothing sent yet — the form asked questions the bot would not guess.
          </p>
        )}

        {item.resume ? (
          <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
            <FileCheck2Icon className="size-3.5" aria-hidden="true" />
            résumé <span className="font-medium text-foreground">{item.resume}</span>
          </p>
        ) : null}

        {item.questions?.length ? (
          <div className="mt-2 text-xs">
            <p className="font-medium text-amber-700 dark:text-amber-400">Waiting on your answer:</p>
            <ul className="mt-1 ml-4 list-disc space-y-1 text-muted-foreground">
              {item.questions.map((q, i) => <li key={i}>{q}</li>)}
            </ul>
          </div>
        ) : null}

        {item.filled?.length ? (
          <details className="group mt-2">
            <summary className="cursor-pointer rounded-sm text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring">
              What the bot filled — {item.filled.length} field{item.filled.length === 1 ? "" : "s"}
            </summary>
            <dl className="mt-2 grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
              {item.filled.map((f, i) => (
                <div key={i} className="contents">
                  <dt className="text-muted-foreground">{f.field}</dt>
                  <dd className="break-words">{f.value}</dd>
                </div>
              ))}
            </dl>
          </details>
        ) : null}

        {item.note ? <p className="mt-2 text-sm text-muted-foreground">{item.note}</p> : null}
      </div>

      <div className="flex items-center justify-between gap-3 md:flex-col md:items-end">
        <SelectMenu id={`status-${item.id}`} label={`Status for ${item.title || host}`} options={STATUS_OPTIONS}
          value={item.status} onChange={(v) => onStatus(item, v)} disabled={disabled} />
        <span className="text-xs text-muted-foreground whitespace-nowrap" title={new Date(item.updatedAt).toLocaleString()}>
          updated {relativeDate(item.updatedAt) || "just now"}
        </span>
      </div>
    </li>
  );
}

function Stat({ icon: Icon, count, label, tone }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border px-3 py-1.5">
      <Icon className={`size-3.5 ${tone || "text-muted-foreground"}`} aria-hidden="true" />
      <span className="text-sm font-medium tabular-nums">{count}</span>
      <span className="text-sm text-muted-foreground">{label}</span>
    </div>
  );
}

export default function Applied() {
  const [state, setState] = useState({ status: "loading", applications: [], summary: null, error: null });
  const [busy, setBusy] = useState(null); // the id whose status is being saved

  const load = useCallback(async () => {
    try {
      const r = await fetch("api/applied", { cache: "no-store" });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) {
        // 501 is the deployed site: the list is kept where the bot runs.
        setState({ status: "unavailable", applications: [], summary: null, error: body.error || `The applied list is unavailable (${r.status}).` });
        return;
      }
      setState({ status: "ready", applications: body.applications || [], summary: body.summary || null, error: null });
    } catch {
      setState({ status: "unavailable", applications: [], summary: null, error: "Could not reach the applied list." });
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const onStatus = async (item, status) => {
    if (status === item.status) return;
    setBusy(item.id);
    // Shown at once: a status change that fails puts the old one back below.
    setState((prev) => ({
      ...prev,
      applications: prev.applications.map((a) => (a.id === item.id ? { ...a, status } : a)),
    }));
    try {
      const r = await fetch("api/applied", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: item.url, status }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) {
        toast.error(body.error || `That status could not be saved (${r.status}).`);
        load();
        return;
      }
      setState((prev) => ({
        ...prev,
        applications: prev.applications.map((a) => (a.id === item.id ? body.application : a)),
        summary: body.summary || prev.summary,
      }));
      toast.success(`${item.title || item.company || "That posting"} is now ${statusInfo(status).label.toLowerCase()}.`);
    } catch {
      toast.error("Could not reach the applied list.");
      load();
    } finally {
      setBusy(null);
    }
  };

  const s = state.summary;
  const rows = useMemo(() => state.applications, [state.applications]);

  return (
    <>
      <SiteHeader active="applied" country={null} counter={false} />
      <div className={CONTAINER}>
        <div className="mx-auto max-w-3xl pt-10 pb-4 md:pt-14">
          <header>
            <h1 id="content" tabIndex={-1} className="text-3xl font-semibold tracking-tight outline-none">Applied</h1>
            <p className="mt-3 text-lg text-muted-foreground">
              Every posting the auto-apply bot sent, or stopped on, and how far each one has got.
              Kept in <code>data/applied.json</code> on this machine — the bot adds a row when it runs, and the
              status here is what you know that it cannot.
            </p>
          </header>

          {state.status === "loading" && (
            <div className="mt-8 space-y-3" aria-busy="true" aria-label="Loading the applied list">
              <Skeleton className="h-8 w-64" />
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-20 w-full" />
            </div>
          )}

          {state.status === "unavailable" && (
            <div className="mt-8 rounded-lg border border-dashed px-4 py-6">
              <p className="flex items-start gap-2 text-sm">
                <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                <span>{state.error}</span>
              </p>
              <p className="mt-3 text-sm text-muted-foreground">
                <code>node scripts/dev-server.js</code> serves this page with the list; the scheduled hunt reports
                its outcomes on Telegram instead.
              </p>
            </div>
          )}

          {state.status === "ready" && (
            <>
              {s && s.total > 0 && (
                <div className="mt-6 flex flex-wrap gap-2">
                  <Stat icon={FileCheck2Icon} count={s.total} label={s.total === 1 ? "application" : "applications"} />
                  <Stat icon={FileCheck2Icon} count={s.active} label="in play" />
                  <Stat icon={CircleAlertIcon} count={s.needs_review} label="need you" tone="text-amber-600 dark:text-amber-400" />
                  <Stat icon={CheckCircle2Icon} count={s.offer} label={s.offer === 1 ? "offer" : "offers"} tone="text-emerald-600 dark:text-emerald-400" />
                </div>
              )}

              {rows.length ? (
                <ul className="mt-4 border-t">
                  {rows.map((item) => (
                    <ApplicationRow key={keyFor(item.url) + item.updatedAt} item={item} disabled={busy === item.id} onStatus={onStatus} />
                  ))}
                </ul>
              ) : (
                <div className="mt-8">
                  <Empty>
                    <EmptyHeader>
                      <EmptyMedia variant="icon"><FileCheck2Icon aria-hidden="true" /></EmptyMedia>
                      <EmptyTitle>Nothing applied to yet</EmptyTitle>
                      <EmptyDescription>
                        Open a role and press <strong>Auto-apply</strong>. When the bot submits the form — or stops
                        because it needs an answer — the posting shows up here.
                      </EmptyDescription>
                    </EmptyHeader>
                    <EmptyContent>
                      <Button asChild variant="outline"><a href="index.html">Browse roles</a></Button>
                    </EmptyContent>
                  </Empty>
                </div>
              )}
            </>
          )}
        </div>
      </div>
      <SiteFooter />
    </>
  );
}
