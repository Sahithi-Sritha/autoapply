// dashboard.html: the auto-apply command center. Everything visual in one place —
// the stage funnel, the weekly trend, the runner's recent GitHub runs, the queue of
// applications waiting on the owner's answer, and a detail view per application with
// the timeline, the bot's filled fields and the job's description.
//
// The plain tracker stays on applied.html; this page is the graphical layer over the
// same data (api/applied) and the runner's workflow runs (api/scrape).
import { useCallback, useEffect, useMemo, useState, createElement } from "react";
import {
  ArrowUpRight,
  CircleAlertIcon,
  ExternalLinkIcon,
  HistoryIcon,
  LogInIcon,
  SparklesIcon,
} from "lucide-react";
import { toast } from "sonner";
import SiteHeader from "../components/SiteHeader.jsx";
import SiteFooter from "../components/SiteFooter.jsx";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { CONTAINER } from "../lib/layout.js";
import { relativeDate } from "../lib/jobs.js";
import { descriptionTree, loadDescription } from "../lib/descriptions.js";
import { openSignIn, useAuth } from "../lib/auth.js";
import "../../../shared/applied.js";
import { PipelineChart } from "./Applied.jsx";

const { STATUSES, statusInfo, cleanUrl, keyFor } = self.AppliedJobs;
const TONE = {
  attention: "border-warning/40 text-[color-mix(in_oklch,var(--warning)_75%,var(--foreground))]",
  open: "border-border text-foreground",
  good: "border-success/40 text-success",
  muted: "text-muted-foreground",
};

// ---- the job's description, the same way the job pages show it ----------------
function Tree({ nodes }) {
  return nodes.map((n, i) => (typeof n === "string" ? n : createElement(n.tag, { key: i, ...n.props }, n.children.length ? <Tree nodes={n.children} /> : undefined)));
}

function useDescription(id) {
  const [state, setState] = useState({ id: null, html: undefined });
  useEffect(() => {
    if (!id) return;
    let live = true;
    setState({ id, html: undefined });
    loadDescription(id).then((html) => { if (live) setState({ id, html }); });
    return () => { live = false; };
  }, [id]);
  return state.id === id ? state.html : undefined;
}

function Description({ jobId }) {
  const html = useDescription(jobId);
  const tree = useMemo(() => (html ? descriptionTree(html) : null), [html]);
  if (!jobId) return <p className="text-sm text-muted-foreground">This application was recorded from outside the site, so its description is not stored here — the posting link above has it.</p>;
  if (html === undefined) return <Skeleton className="h-20 w-full" />;
  if (!html) return <p className="text-sm text-muted-foreground">The description for this posting is no longer published.</p>;
  return <div className="detail-body max-h-[60vh] overflow-y-auto rounded-md border p-4 text-sm leading-relaxed"><Tree nodes={tree} /></div>;
}

/** One application, in full: the timeline, the description, everything recorded. */
/** Exported for the Targeting page's Links tab: the Pipeline detail dialog. */
export function ApplicationDetail({ item, onClose }) {
  if (!item) return null;
  const info = statusInfo(item.status);
  return (
    <Dialog open={!!item} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[85vh] gap-4 overflow-y-auto sm:max-w-2xl" aria-labelledby="application-detail-title">
        <DialogHeader>
          <DialogTitle id="application-detail-title" className="pr-6 text-lg font-semibold">
            {item.title || item.company || "Application"}
          </DialogTitle>
          <p className="text-sm text-muted-foreground">
            {[item.company, item.ats ? item.ats.charAt(0).toUpperCase() + item.ats.slice(1) : null].filter(Boolean).join(" · ")}
            {" · "}
            <a href={item.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">open posting<ArrowUpRight className="inline size-3.5" aria-hidden="true" /></a>
          </p>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className={TONE[info.tone]}>{info.label}</Badge>
          {item.matchScore != null ? (
            <Badge variant="secondary" className="gap-1 text-xs font-normal tabular"><SparklesIcon />{item.matchScore}% match</Badge>
          ) : null}
          {item.appliedAt ? <Badge variant="secondary" className="text-xs font-normal">applied {relativeDate(item.appliedAt)}</Badge> : <Badge variant="secondary" className="text-xs font-normal">not sent yet</Badge>}
          {item.resume ? <Badge variant="secondary" className="text-xs font-normal">{item.resume}</Badge> : null}
        </div>

        {item.history?.length ? (
          <section aria-label="Status timeline">
            <h3 className="flex items-center gap-1.5 text-sm font-medium"><HistoryIcon className="size-4" aria-hidden="true" />Timeline</h3>
            <ol className="mt-2 space-y-1.5 border-l-2 pl-4 text-sm">
              {[...item.history].reverse().map((h, i) => (
                <li key={i} className="relative">
                  <span className="absolute -left-[1.42rem] top-1.5 block size-2 rounded-full bg-foreground/60" aria-hidden="true" />
                  <span className="font-medium">{statusInfo(h.status)?.label || h.status}</span>
                  <span className="text-muted-foreground"> · {new Date(h.at).toLocaleString()}</span>
                </li>
              ))}
            </ol>
          </section>
        ) : null}

        {item.tailoredKeywords?.length ? (
          <section aria-label="ATS keywords">
            <h3 className="text-sm font-medium">ATS keywords the resume carried</h3>
            <div className="mt-2 flex flex-wrap gap-1">
              {item.tailoredKeywords.map((kw, i) => <Badge key={i} variant="outline" className="text-[11px] font-normal text-muted-foreground">{kw}</Badge>)}
            </div>
          </section>
        ) : null}

        {item.filled?.length ? (
          <section aria-label="What the bot filled">
            <h3 className="text-sm font-medium">What the bot filled ({item.filled.length})</h3>
            <dl className="mt-2 grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
              {item.filled.map((f, i) => (
                <div key={i} className="contents">
                  <dt className="text-muted-foreground">{f.field}</dt>
                  <dd className="break-words">{f.value}</dd>
                </div>
              ))}
            </dl>
          </section>
        ) : null}

        {item.questions?.length ? (
          <section aria-label="Questions the form asked">
            <h3 className="text-sm font-medium">Questions the form asked</h3>
            <ul className="mt-2 ml-4 list-disc space-y-1 text-sm text-muted-foreground">
              {item.questions.map((q, i) => <li key={i}>{q}</li>)}
            </ul>
          </section>
        ) : null}

        <section aria-label="Job description">
          <h3 className="text-sm font-medium">Job description</h3>
          <div className="mt-2"><Description jobId={item.jobId} /></div>
        </section>
      </DialogContent>
    </Dialog>
  );
}

/** The answer box for one waiting application: typed here, saved to the database,
 *  merged into the bot's knowledge at the start of its next 15-minute run. */
/** Exported for the Targeting page's Links tab: the same save path as Home Feed. */
export function AnswerForm({ item, disabled, onSaved, saveLabel = "Save answers" }) {
  const [drafts, setDrafts] = useState({});
  const [saving, setSaving] = useState(false);
  const questions = (item.questions || []).filter(Boolean);
  const any = questions.some((q) => (drafts[q] || "").trim());

  const save = async () => {
    if (saving || !any) return;
    setSaving(true);
    try {
      const answers = questions.map((q) => ({ question: q, answer: (drafts[q] || "").trim() })).filter((a) => a.answer);
      const r = await fetch("api/apply/answers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        // With the application id the backend marks it 'ready': the next 15-minute
        // run re-applies with the new answers instead of leaving it parked.
        body: JSON.stringify({ answers, ...(item.id ? { applicationId: item.id } : {}) }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) { toast.error(body.error || `Could not save the answers (${r.status}).`); return; }
      toast.success(`Saved ${body.saved ?? answers.length} answer${(body.saved ?? answers.length) === 1 ? "" : "s"} — the next 15-minute run applies with them.`);
      setDrafts({});
      onSaved?.();
    } catch {
      toast.error("Could not reach the answers API.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-3 grid gap-2 rounded-md border border-warning/40 bg-warning/5 p-3">
      {questions.map((q) => (
        <label key={q} className="grid gap-1">
          <span className="text-xs font-medium">{q}</span>
          <Textarea
            className="min-h-16 text-sm"
            value={drafts[q] || ""}
            onChange={(e) => setDrafts((d) => ({ ...d, [q]: e.target.value }))}
            placeholder="Your answer — exactly what should be typed into the form"
          />
        </label>
      ))}
      <div>
        <Button type="button" size="sm" disabled={saving || !any || disabled} onClick={save}>{saveLabel}</Button>
      </div>
    </div>
  );
}

/** Applications per week, last eight: a growth glance without a chart library. */
function Trend({ applications }) {
  const weeks = useMemo(() => {
    const buckets = Array.from({ length: 8 }, () => 0);
    const now = Date.now();
    for (const a of applications) {
      if (!a.appliedAt) continue;
      const age = now - Date.parse(a.appliedAt);
      const w = Math.floor(age / (7 * 86400000));
      if (w >= 0 && w < 8) buckets[7 - w]++;
    }
    return buckets;
  }, [applications]);
  const max = Math.max(1, ...weeks);
  return (
    <div className="mt-4 rounded-lg border bg-card p-4" aria-label="Applications per week, last eight weeks">
      <p className="text-xs font-medium text-muted-foreground">Applications per week</p>
      <div className="mt-3 flex h-16 items-end gap-1.5">
        {weeks.map((n, i) => (
          <div key={i} className="flex min-w-6 flex-1 flex-col items-center gap-1">
            <span className="text-[10px] tabular text-muted-foreground">{n || ""}</span>
            <div className={cn("w-full rounded-sm", n ? "bg-foreground/70" : "bg-border")} style={{ height: `${Math.max(3, (n / max) * 100)}%` }} />
            <span className="text-[10px] text-muted-foreground">{i === 7 ? "now" : `-${7 - i}w`}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** The four numbers worth seeing first, from the pipeline summary. */
function OverviewCards({ summary }) {
  if (!summary) return null;
  const decided = (summary.submitted || 0) + (summary.oa || 0) + (summary.screening || 0) + (summary.interview || 0) + (summary.offer || 0) + (summary.rejected || 0);
  const alive = decided - (summary.rejected || 0);
  const cards = [
    { label: "Total applications", value: summary.total ?? 0, cls: "" },
    { label: "Needs your answer", value: summary.needs_review || 0, cls: summary.needs_review ? "text-[color-mix(in_oklch,var(--warning)_75%,var(--foreground))]" : "" },
    { label: "In progress", value: alive, cls: "" },
    { label: "Interviews & offers", value: (summary.interview || 0) + (summary.offer || 0), cls: (summary.offer || 0) ? "text-success" : "" },
    { label: "Rejected", value: summary.rejected || 0, cls: "text-muted-foreground" },
  ];
  return (
    <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {cards.map((c) => (
        <div key={c.label} className="rounded-lg border bg-card p-3">
          <p className={cn("text-2xl font-semibold tabular", c.cls)}>{c.value}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{c.label}</p>
        </div>
      ))}
    </div>
  );
}

/** What the 15-minute runner has been doing lately, straight from GitHub Actions. */
function RunnerFeed({ runs }) {
  if (!runs?.length) return null;
  const dot = (r) => (r.conclusion === "success" ? "bg-success" : r.conclusion ? "bg-destructive" : "bg-warning animate-pulse");
  const label = (r) => (r.conclusion === "success" ? "finished" : r.conclusion || "running…");
  return (
    <div className="mt-4 rounded-lg border bg-card p-4" aria-label="Auto-apply runner activity">
      <p className="text-xs font-medium text-muted-foreground">Auto-apply runner — last {runs.length} runs</p>
      <ul className="mt-2 space-y-1.5">
        {runs.map((r) => (
          <li key={r.id} className="flex items-center gap-2 text-sm">
            <span className={cn("block size-2 shrink-0 rounded-full", dot(r))} aria-hidden="true" />
            <a href={r.url} target="_blank" rel="noopener noreferrer" className="truncate underline-offset-4 hover:underline">
              run #{r.id}
            </a>
            <span className="text-muted-foreground">{label(r)} · {relativeDate(r.createdAt) || "just now"}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A compact row: what it is, where it stands, and the way in. */
function DashRow({ item, onDetail }) {
  const info = statusInfo(item.status);
  const host = (() => {
    try { return new URL(item.url).hostname.replace(/^www\./, ""); } catch { return cleanUrl(item.url); }
  })();
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b py-3 last:border-b-0">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <a href={item.url} target="_blank" rel="noopener noreferrer" className="rounded-sm font-medium outline-none hover:underline hover:underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring">
            {item.title || item.company || host}
            <ArrowUpRight data-icon="inline-end" className="inline size-3.5" aria-hidden="true" />
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
          <Badge variant="outline" className={TONE[info.tone]}>{info.label}</Badge>
          {item.matchScore != null ? <Badge variant="secondary" className="text-xs font-normal tabular">{item.matchScore}% match</Badge> : null}
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {[item.company, host, item.appliedAt ? `applied ${relativeDate(item.appliedAt)}` : "not sent yet"].filter(Boolean).join(" · ")}
        </p>
        {item.status === "needs_review" && item.questions?.length ? (
          <p className="mt-1 flex items-center gap-1.5 text-xs text-[color-mix(in_oklch,var(--warning)_75%,var(--foreground))]">
            <CircleAlertIcon className="size-3.5" aria-hidden="true" />
            {item.questions.length} question{item.questions.length === 1 ? "" : "s"} waiting in the queue below
          </p>
        ) : null}
      </div>
      <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => onDetail(item)}>
        Details
      </Button>
    </li>
  );
}

export default function Dashboard() {
  const [state, setState] = useState({ status: "loading", applications: [], summary: null, error: null });
  const [filter, setFilter] = useState({ kind: "all" }); // the chart bars filter the list
  const [detail, setDetail] = useState(null);
  const [applyRuns, setApplyRuns] = useState([]);

  const load = useCallback(async () => {
    try {
      const r = await fetch("api/applied", { cache: "no-store" });
      const body = await r.json().catch(() => ({}));
      if (r.status === 401) { setState({ status: "signed_out", applications: [], summary: null, error: null }); return; }
      if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`);
      setState({ status: "ready", applications: body.applications || [], summary: body.summary || null, error: null });
    } catch (err) {
      setState({ status: "unavailable", applications: [], summary: null, error: err.message || "Could not reach the applied list." });
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // The runner's recent runs: what the 15-minute machine has been doing lately.
  const loadRuns = useCallback(async () => {
    try {
      const r = await fetch("api/scrape", { cache: "no-store" });
      const body = await r.json().catch(() => null);
      if (body?.applyRuns) setApplyRuns(body.applyRuns);
    } catch { /* the feed is a glance, not a need */ }
  }, []);
  useEffect(() => { loadRuns(); }, []);

  const s = state.summary;
  const rows = useMemo(() => {
    const all = state.applications;
    if (filter.kind === "stage") return all.filter((a) => a.status === filter.value);
    if (filter.kind === "rejectedAt") return all.filter((a) => a.status === "rejected" && (a.rejectedAtStage || "submitted") === filter.value);
    return all;
  }, [state.applications, filter]);
  const waiting = state.applications.filter((a) => a.status === "needs_review" && a.questions?.length);

  return (
    <>
      <SiteHeader active="home-feed" country={null} counter={false} />
      <div className={CONTAINER}>
        <div className="mx-auto max-w-4xl pt-6 pb-4 sm:pt-10 md:pt-14">
          <header>
            <h1 id="content" tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none sm:text-3xl">Auto-apply Dashboard</h1>
            <p className="mt-2 text-base text-muted-foreground sm:text-lg">
              What the bot applied to, what it is waiting on you for, and how every application is going — in one view.
            </p>
          </header>

          {state.status === "loading" && (
            <div className="mt-8 space-y-3" aria-busy="true" aria-label="Loading the dashboard">
              <Skeleton className="h-24 w-full rounded-xl" />
              <Skeleton className="h-40 w-full" />
              <Skeleton className="h-20 w-full" />
            </div>
          )}

          {state.status === "signed_out" && (
            <Empty className="mt-8 border bg-card">
              <EmptyHeader>
                <EmptyMedia variant="icon"><LogInIcon aria-hidden="true" /></EmptyMedia>
                <EmptyTitle>Sign in to see your dashboard</EmptyTitle>
                <EmptyDescription>
                  Sign in to see everything the auto-apply runner has sent, the applications waiting on your answer, and how each one is going.
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button type="button" onClick={openSignIn}><LogInIcon aria-hidden="true" />Sign in</Button>
              </EmptyContent>
            </Empty>
          )}

          {state.status === "unavailable" && (
            <div className="mt-8 rounded-lg border border-dashed px-4 py-6">
              <p className="flex items-start gap-2 text-sm">
                <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-[color-mix(in_oklch,var(--warning)_75%,var(--foreground))] " aria-hidden="true" />
                <span>{state.error}</span>
              </p>
            </div>
          )}

          {state.status === "ready" && (
            <>
              <OverviewCards summary={s} />
              <PipelineChart summary={s} filter={filter} onFilter={setFilter} />
              <Trend applications={state.applications} />
              <RunnerFeed runs={applyRuns} />

              {waiting.length > 0 && (
                <Card className="mt-5 border-warning/40">
                  <CardContent className="grid gap-4 p-4">
                    <div>
                      <h2 className="flex items-center gap-2 text-sm font-semibold">
                        <CircleAlertIcon className="size-4 text-[color-mix(in_oklch,var(--warning)_75%,var(--foreground))]" aria-hidden="true" />
                        Applications that need your answer ({waiting.length})
                      </h2>
                      <p className="mt-1 text-xs text-muted-foreground">
                        The bot refuses to guess at these. Answer below and the next 15-minute run applies with your answers.
                      </p>
                    </div>
                    {waiting.map((a) => (
                      <div key={a.id} className="rounded-md border p-3">
                        <p className="text-sm font-medium">
                          {a.title || a.company || a.url}
                          <span className="ml-2 text-xs font-normal text-muted-foreground">{a.company}</span>
                        </p>
                        <AnswerForm item={a} onSaved={load} />
                      </div>
                    ))}
                  </CardContent>
                </Card>
              )}

              <h2 className="mt-6 flex items-center gap-2 text-sm font-medium">
                {(filter.kind === "all" ? "All applications" : filter.kind === "stage" ? `Stage: ${filter.value}` : `Rejected at: ${filter.value}`)} ({rows.length})
                {filter.kind !== "all" && (
                  <Button type="button" size="xs" variant="ghost" className="h-6 text-xs" onClick={() => setFilter({ kind: "all" })}>clear ×</Button>
                )}
              </h2>
              {state.applications.length ? (
                <ul className="mt-2 border-t">
                  {rows.map((item) => (
                    <DashRow key={keyFor(item.url) + item.updatedAt} item={item} onDetail={setDetail} />
                  ))}
                </ul>
              ) : (
                <div className="mt-4">
                  <Empty className="border bg-card">
                    <EmptyHeader>
                      <EmptyMedia variant="icon"><ExternalLinkIcon aria-hidden="true" /></EmptyMedia>
                      <EmptyTitle>Nothing applied to yet</EmptyTitle>
                      <EmptyDescription>
                        Open a role and press Auto-apply, or let the 15-minute runner apply to matches above your score threshold.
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
      <ApplicationDetail item={detail} onClose={() => setDetail(null)} />
      <SiteFooter />
    </>
  );
}
