// applied.html: Visualized application pipeline & tracker.
// Shows an interactive stage graph (Needs review, Applied, Online assessment, Screening,
// Interviewing, Offer, Rejected + rejection-level breakdown) where clicking any bar or
// rejection level filters the list to the jobs that need focus.
import { useCallback, useEffect, useMemo, useState, createElement } from "react";
import {
  ArrowUpRight,
  CheckCircle2Icon,
  CircleAlertIcon,
  Code2Icon,
  FileCheck2Icon,
  HistoryIcon,
  LogInIcon,
  PlusIcon,
  SparklesIcon,
  TargetIcon,
  XCircleIcon,
} from "lucide-react";
import { toast } from "sonner";
import SiteHeader from "../components/SiteHeader.jsx";
import SiteFooter from "../components/SiteFooter.jsx";
import SelectMenu from "../components/SelectMenu.jsx";
import { ResumeSignInDialog } from "../components/Account.jsx";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { CONTAINER } from "../lib/layout.js";
import { relativeDate } from "../lib/jobs.js";
import { descriptionTree, loadDescription } from "../lib/descriptions.js";
import { openSignIn, useAuth } from "../lib/auth.js";
import "../../../shared/applied.js";

const { STATUSES, STEPS, statusInfo, cleanUrl, keyFor } = self.AppliedJobs;
const STATUS_OPTIONS = STATUSES.map((s) => ({ value: s.id, label: s.label }));
const TONE = {
  attention: "border-warning/40 text-[color-mix(in_oklch,var(--warning)_75%,var(--foreground))]",
  open: "border-border text-foreground",
  good: "border-success/40 text-success",
  muted: "text-muted-foreground",
};

const PIPELINE_BARS = [
  { id: "needs_review", label: "Needs review", barClass: "bg-warning" },
  { id: "submitted", label: "Applied", barClass: "bg-foreground/75" },
  { id: "oa", label: "Online assessment", barClass: "bg-warning" },
  { id: "screening", label: "Screening", barClass: "bg-foreground/85" },
  { id: "interview", label: "Interviewing", barClass: "bg-foreground" },
  { id: "offer", label: "Offer", barClass: "bg-success" },
  { id: "rejected", label: "Rejected", barClass: "bg-destructive/80" },
];

const REJECT_LEVEL_LABELS = {
  submitted: "At Applied",
  oa: "At Online assessment",
  screening: "At Screening",
  interview: "At Interview",
  needs_review: "Before submit",
};

const NEXT_ACTIONS = {
  needs_review: [{ status: "submitted", label: "Mark applied" }],
  submitted: [
    { status: "oa", label: "Got OA" },
    { status: "screening", label: "Screening" },
    { status: "interview", label: "Interview" },
    { status: "rejected", label: "Rejected" },
  ],
  oa: [
    { status: "screening", label: "Passed → Screening" },
    { status: "interview", label: "Passed → Interview" },
    { status: "rejected", label: "Rejected at OA" },
  ],
  screening: [
    { status: "interview", label: "Moved to Interview" },
    { status: "rejected", label: "Rejected at Screen" },
  ],
  interview: [
    { status: "offer", label: "Got Offer!" },
    { status: "rejected", label: "Rejected at Interview" },
  ],
};

function PipelineChart({ summary, filter, onFilter }) {
  if (!summary || summary.total === 0) return null;
  const maxCount = Math.max(1, ...PIPELINE_BARS.map((b) => summary[b.id] || 0));
  const rejByStage = summary.rejectedByStage || {};
  const rejEntries = Object.entries(rejByStage).filter(([, c]) => c > 0);

  return (
    <Card className="mt-6 gap-4 py-4">
      <CardContent className="grid gap-5 px-4 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold">Pipeline overview</h2>
            <p className="text-xs text-muted-foreground">Click any stage bar or rejection level to filter jobs below.</p>
          </div>
          {summary.funnel?.applied > 0 ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular">
              <span>OA rate: <strong className="text-foreground">{Math.round(((summary.funnel.oa || 0) / summary.funnel.applied) * 100)}%</strong></span>
              <span>Interview rate: <strong className="text-foreground">{Math.round(((summary.funnel.interview || 0) / summary.funnel.applied) * 100)}%</strong></span>
              <span>Offers: <strong className="text-success">{summary.offer || 0}</strong></span>
            </div>
          ) : null}
        </div>

        <div className="grid gap-2" role="group" aria-label="Application pipeline stages">
          {PIPELINE_BARS.map((stage) => {
            const count = summary[stage.id] || 0;
            const pct = Math.round((count / maxCount) * 100);
            const share = summary.total ? Math.round((count / summary.total) * 100) : 0;
            const active = filter.kind === "stage" && filter.value === stage.id;
            return (
              <button
                key={stage.id}
                type="button"
                aria-pressed={active}
                onClick={() => onFilter(active ? { kind: "all" } : { kind: "stage", value: stage.id })}
                className={cn(
                  "group grid grid-cols-[7.5rem_1fr_auto] items-center gap-3 rounded-md px-2 py-1.5 text-left transition-colors outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring sm:grid-cols-[9.5rem_1fr_auto]",
                  active && "bg-muted ring-1 ring-foreground",
                )}
              >
                <span className={cn("truncate text-xs sm:text-sm", active ? "font-semibold text-foreground" : "text-muted-foreground group-hover:text-foreground")}>
                  {stage.label}
                </span>
                <span className="h-3 w-full overflow-hidden rounded-full bg-muted">
                  <span
                    className={cn("block h-full rounded-full transition-all", stage.barClass, count === 0 && "opacity-0")}
                    style={{ width: `${count > 0 ? Math.max(4, pct) : 0}%` }}
                  />
                </span>
                <span className="min-w-14 text-right text-xs tabular text-muted-foreground">
                  <strong className="text-foreground">{count}</strong> ({share}%)
                </span>
              </button>
            );
          })}
        </div>

        {rejEntries.length > 0 && (
          <div className="border-t pt-3">
            <p className="mb-2 text-xs font-medium text-muted-foreground">Rejected by stage (click to inspect)</p>
            <div className="flex flex-wrap gap-1.5">
              {rejEntries.map(([lvl, cnt]) => {
                const active = filter.kind === "rejectedAt" && filter.value === lvl;
                return (
                  <Button
                    key={lvl}
                    type="button"
                    size="xs"
                    variant={active ? "default" : "outline"}
                    aria-pressed={active}
                    onClick={() => onFilter(active ? { kind: "all" } : { kind: "rejectedAt", value: lvl })}
                    className="gap-1.5 tabular"
                  >
                    <XCircleIcon className="size-3" aria-hidden="true" />
                    <span>{REJECT_LEVEL_LABELS[lvl] || lvl}</span>
                    <span className="opacity-75">{cnt}</span>
                  </Button>
                );
              })}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** Every posting as a row: what it is, how far it got, match & keywords, and quick actions. */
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

/** One application, full screen: the timeline, the description, everything recorded. */
function ApplicationDetail({ item, onClose }) {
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
            <Badge variant="secondary" className="gap-1 text-xs font-normal tabular"><SparklesIcon className="size-3" aria-hidden="true" />{item.matchScore}% match</Badge>
          ) : null}
          {item.appliedAt ? <Badge variant="secondary" className="text-xs font-normal">applied {relativeDate(item.appliedAt)}</Badge> : <Badge variant="secondary" className="text-xs font-normal">not sent yet</Badge>}
          {item.resume ? <Badge variant="secondary" className="gap-1 text-xs font-normal"><FileCheck2Icon className="size-3" aria-hidden="true" />{item.resume}</Badge> : null}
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
            <h3 className="flex items-center gap-1.5 text-sm font-medium"><Code2Icon className="size-4" aria-hidden="true" />ATS keywords the resume carried</h3>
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
function AnswerForm({ item, disabled, onSaved }) {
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
        body: JSON.stringify({ answers }),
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
        <Button type="button" size="sm" disabled={saving || !any || disabled} onClick={save}>Save answers</Button>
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

function ApplicationRow({ item, disabled, onStatus, onDetail }) {
  const info = statusInfo(item.status);
  const sent = !!item.appliedAt;
  const host = (() => {
    try { return new URL(item.url).hostname.replace(/^www\./, ""); } catch { return cleanUrl(item.url); }
  })();
  const quickMoves = NEXT_ACTIONS[item.status] || [];

  return (
    <li className="grid gap-3 border-b py-4 last:border-b-0 md:grid-cols-[minmax(0,1fr)_auto] md:items-start md:gap-6">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <a href={item.url} target="_blank" rel="noopener noreferrer"
            className="rounded-sm font-medium outline-none hover:underline hover:underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring">
            {item.title || item.company || host}
            <ArrowUpRight data-icon="inline-end" className="inline size-3.5" aria-hidden="true" />
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
          <Badge variant="outline" className={TONE[info.tone]}>{info.label}</Badge>
          {item.status === "rejected" && item.rejectedAtStage ? (
            <Badge variant="secondary" className="text-xs font-normal">
              {REJECT_LEVEL_LABELS[item.rejectedAtStage] || `At ${item.rejectedAtStage}`}
            </Badge>
          ) : null}
          {item.matchScore != null ? (
            <Badge variant="secondary" className="gap-1 text-xs font-normal tabular">
              <SparklesIcon className="size-3" aria-hidden="true" />{item.matchScore}% match
            </Badge>
          ) : null}
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          {[item.company, item.ats ? item.ats.charAt(0).toUpperCase() + item.ats.slice(1) : null, host].filter(Boolean).join(" · ")}
        </p>

        {sent ? (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="inline-flex gap-1" aria-hidden="true">
              {Array.from({ length: STEPS }, (_, i) => (
                <i key={i} className={cn(
                  "block h-1.5 w-5 rounded-full sm:w-6",
                  item.status === "rejected"
                    ? (i < (statusInfo(item.rejectedAtStage || "submitted").step) ? "bg-destructive/70" : "bg-border")
                    : (i < info.step ? "bg-foreground" : "bg-border"),
                )} />
              ))}
            </span>
            <span className="text-xs text-muted-foreground">
              {item.status === "rejected"
                ? `Rejected ${REJECT_LEVEL_LABELS[item.rejectedAtStage] ? REJECT_LEVEL_LABELS[item.rejectedAtStage].toLowerCase() : ""} · applied ${relativeDate(item.appliedAt)}`
                : `Step ${info.step} of ${STEPS} · applied ${relativeDate(item.appliedAt)}`}
            </span>
          </div>
        ) : (
          <p className="mt-2 flex items-center gap-1.5 text-xs text-[color-mix(in_oklch,var(--warning)_75%,var(--foreground))]">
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

        {item.tailoredKeywords?.length ? (
          <div className="mt-2 flex flex-wrap items-center gap-1">
            <span className="mr-1 inline-flex items-center gap-1 text-xs text-muted-foreground">
              <Code2Icon className="size-3" aria-hidden="true" />ATS keywords:
            </span>
            {item.tailoredKeywords.slice(0, 8).map((kw, i) => (
              <Badge key={i} variant="outline" className="h-5 px-1.5 text-[11px] font-normal text-muted-foreground">{kw}</Badge>
            ))}
            {item.tailoredKeywords.length > 8 ? (
              <span className="text-[11px] text-muted-foreground">+{item.tailoredKeywords.length - 8}</span>
            ) : null}
          </div>
        ) : null}

        {quickMoves.length > 0 && (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {quickMoves.map((mv) => (
              <Button key={mv.status} type="button" variant="outline" size="xs" disabled={disabled}
                onClick={() => onStatus(item, mv.status)} className="h-7 text-xs">
                {mv.label}
              </Button>
            ))}
          </div>
        )}

        {item.questions?.length ? (
          <div className="mt-2 text-xs">
            <p className="font-medium text-[color-mix(in_oklch,var(--warning)_75%,var(--foreground))]">Waiting on your answer:</p>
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
        <div className="flex items-center gap-2">
          <Button type="button" variant="ghost" size="xs" className="h-7 text-xs" onClick={() => onDetail(item)}>
            Details
          </Button>
          <span className="text-xs whitespace-nowrap text-muted-foreground" title={new Date(item.updatedAt).toLocaleString()}>
            updated {relativeDate(item.updatedAt) || "just now"}
          </span>
        </div>
      </div>
    </li>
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

export default function Applied() {
  const { account } = useAuth();
  const [state, setState] = useState({ status: "loading", applications: [], summary: null, error: null, signedOut: false });
  const [busy, setBusy] = useState(null);
  const [filter, setFilter] = useState({ kind: "focus" }); // focus | oa_interview | all | stage | rejectedAt
  const [detail, setDetail] = useState(null); // the application the Details dialog shows
  const [addOpen, setAddOpen] = useState(false);
  const [draft, setDraft] = useState({ url: "", title: "", company: "", status: "submitted" });

  const load = useCallback(async () => {
    try {
      const r = await fetch("api/applied", { cache: "no-store" });
      const body = await r.json().catch(() => ({}));
      if (r.status === 401) {
        setState({ status: "signed_out", applications: [], summary: null, error: body.error || "Sign in with Google to view your applications.", signedOut: true });
        return;
      }
      if (!r.ok) {
        setState({ status: "unavailable", applications: [], summary: null, error: body.error || `The applied list is unavailable (${r.status}).`, signedOut: false });
        return;
      }
      const apps = body.applications || [];
      const sum = body.summary || null;
      setState({ status: "ready", applications: apps, summary: sum, error: null, signedOut: false });
      if (sum && sum.focus === 0 && filter.kind === "focus") setFilter({ kind: "all" });
    } catch {
      setState({ status: "unavailable", applications: [], summary: null, error: "Could not reach the applied list.", signedOut: false });
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { load(); }, [load, account?.id]);

  // The runner's recent runs: what the 15-minute machine has been doing lately.
  const loadRuns = useCallback(async () => {
    try {
      const r = await fetch("api/scrape", { cache: "no-store" });
      const body = await r.json().catch(() => null);
      if (body?.applyRuns) setApplyRuns(body.applyRuns);
    } catch { /* the feed is a glance, not a need */ }
  }, []);
  useEffect(() => { loadRuns(); }, []);

  const onStatus = async (item, status) => {
    if (status === item.status) return;
    setBusy(item.id);
    const rejectedAtStage = status === "rejected" ? (["submitted", "oa", "screening", "interview", "needs_review"].includes(item.status) ? item.status : item.rejectedAtStage) : undefined;
    setState((prev) => ({
      ...prev,
      applications: prev.applications.map((a) => (a.id === item.id ? { ...a, status, rejectedAtStage: rejectedAtStage || a.rejectedAtStage } : a)),
    }));
    try {
      const r = await fetch("api/applied", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: item.url, status, rejectedAtStage }),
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

  const addManual = async (e) => {
    e.preventDefault();
    if (!draft.url.trim()) return;
    setBusy("manual");
    try {
      const r = await fetch("api/applied", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(draft),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) {
        toast.error(body.error || `Could not save application (${r.status}).`);
        return;
      }
      setDraft({ url: "", title: "", company: "", status: "submitted" });
      setAddOpen(false);
      await load();
      toast.success("Application saved.");
    } catch {
      toast.error("Could not reach the applied list.");
    } finally {
      setBusy(null);
    }
  };

  const s = state.summary;
  const rows = useMemo(() => {
    const all = state.applications;
    if (filter.kind === "focus") return all.filter((a) => ["needs_review", "oa", "screening", "interview"].includes(a.status));
    if (filter.kind === "oa_interview") return all.filter((a) => ["oa", "screening", "interview"].includes(a.status));
    if (filter.kind === "stage") return all.filter((a) => a.status === filter.value);
    if (filter.kind === "rejectedAt") return all.filter((a) => a.status === "rejected" && (a.rejectedAtStage || "submitted") === filter.value);
    return all;
  }, [state.applications, filter]);

  return (
    <>
      <SiteHeader active="applied" country={null} counter={false} />
      <div className={CONTAINER}>
        <div className="mx-auto max-w-4xl pt-6 pb-4 sm:pt-10 md:pt-14">
          <header className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 flex-1">
              <h1 id="content" tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none sm:text-3xl">Application Pipeline</h1>
              <p className="mt-2 text-base text-muted-foreground sm:text-lg">
                Track every application, online assessment, interview, and rejection stage in one place.
              </p>
            </div>
            {state.status === "ready" && (
              <Button type="button" variant="outline" size="sm" onClick={() => setAddOpen((v) => !v)} className="shrink-0">
                <PlusIcon aria-hidden="true" />Add job
              </Button>
            )}
          </header>

          {addOpen && state.status === "ready" && (
            <form onSubmit={addManual} className="mt-4 grid gap-3 rounded-lg border bg-card p-4 sm:grid-cols-2">
              <Input type="url" required placeholder="Job posting URL (https://...)" value={draft.url}
                onChange={(e) => setDraft((d) => ({ ...d, url: e.target.value }))} className="sm:col-span-2" />
              <Input type="text" placeholder="Role title (e.g. Software Engineer)" value={draft.title}
                onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))} />
              <Input type="text" placeholder="Company" value={draft.company}
                onChange={(e) => setDraft((d) => ({ ...d, company: e.target.value }))} />
              <div className="flex items-center justify-between gap-2 sm:col-span-2">
                <SelectMenu id="manual-status" label="Initial stage" options={STATUS_OPTIONS} value={draft.status}
                  onChange={(v) => setDraft((d) => ({ ...d, status: v }))} />
                <div className="flex gap-2">
                  <Button type="button" variant="ghost" size="sm" onClick={() => setAddOpen(false)}>Cancel</Button>
                  <Button type="submit" size="sm" disabled={busy === "manual"}>Save</Button>
                </div>
              </div>
            </form>
          )}

          {state.status === "loading" && (
            <div className="mt-8 space-y-3" aria-busy="true" aria-label="Loading the applied list">
              <Skeleton className="h-44 w-full rounded-xl" />
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-20 w-full" />
            </div>
          )}

          {state.status === "signed_out" && (
            <Empty className="mt-8 border bg-card">
              <EmptyHeader>
                <EmptyMedia variant="icon"><LogInIcon aria-hidden="true" /></EmptyMedia>
                <EmptyTitle>Sign in to view your pipeline</EmptyTitle>
                <EmptyDescription>
                  Sign in with Google to see applications submitted by you or the 15-minute auto-apply runner, along with OAs, interviews, and stage metrics.
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button type="button" onClick={openSignIn}><LogInIcon aria-hidden="true" />Sign in with Google</Button>
              </EmptyContent>
            </Empty>
          )}

          {state.status === "unavailable" && (
            <div className="mt-8 rounded-lg border border-dashed px-4 py-6">
              <p className="flex items-start gap-2 text-sm">
                <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-[color-mix(in_oklch,var(--warning)_75%,var(--foreground))]" aria-hidden="true" />
                <span>{state.error}</span>
              </p>
            </div>
          )}

          {state.status === "ready" && (
            <>
              <PipelineChart summary={s} filter={filter} onFilter={setFilter} />
              <OverviewCards summary={s} />
              <Trend applications={state.applications} />
              <RunnerFeed runs={applyRuns} />

              {/* The queue that blocks the bot: questions it would not guess. Answered
                  here, they reach the next 15-minute run through the database. */}
              {state.applications.some((a) => a.status === "needs_review" && a.questions?.length) && (
                <Card className="mt-5 border-warning/40">
                  <CardContent className="grid gap-4 p-4">
                    <div>
                      <h2 className="flex items-center gap-2 text-sm font-semibold">
                        <CircleAlertIcon className="size-4 text-[color-mix(in_oklch,var(--warning)_75%,var(--foreground))]" aria-hidden="true" />
                        Applications that need your answer
                      </h2>
                      <p className="mt-1 text-xs text-muted-foreground">
                        The bot refuses to guess at these. Answer below and the next 15-minute run applies with your answers; you also get a bell and push notification each time one appears.
                      </p>
                    </div>
                    {state.applications.filter((a) => a.status === "needs_review" && a.questions?.length).map((a) => (
                      <div key={a.id} className="rounded-md border p-3">
                        <p className="text-sm font-medium">
                          {a.title || a.company || a.url}
                          <span className="ml-2 text-xs font-normal text-muted-foreground">{a.company}</span>
                        </p>
                        <AnswerForm item={a} disabled={busy === a.id} onSaved={load} />
                      </div>
                    ))}
                  </CardContent>
                </Card>
              )}

              {s && s.total > 0 && (
                <div className="mt-5 flex flex-wrap items-center gap-1.5" role="group" aria-label="Focus filters">
                  <Button type="button" size="sm" variant={filter.kind === "focus" ? "default" : "outline"}
                    onClick={() => setFilter({ kind: "focus" })} className="gap-1.5 tabular">
                    <TargetIcon className="size-3.5" aria-hidden="true" />Needs focus ({s.focus || 0})
                  </Button>
                  <Button type="button" size="sm" variant={filter.kind === "oa_interview" ? "default" : "outline"}
                    onClick={() => setFilter({ kind: "oa_interview" })} className="gap-1.5 tabular">
                    <Code2Icon className="size-3.5" aria-hidden="true" />OA &amp; Interviews ({(s.oa || 0) + (s.screening || 0) + (s.interview || 0)})
                  </Button>
                  <Button type="button" size="sm" variant={filter.kind === "all" ? "default" : "outline"}
                    onClick={() => setFilter({ kind: "all" })} className="tabular">
                    All ({s.total})
                  </Button>
                  {(filter.kind === "stage" || filter.kind === "rejectedAt") && (
                    <Button type="button" size="sm" variant="secondary" onClick={() => setFilter({ kind: "all" })}>
                      Clear graph filter ×
                    </Button>
                  )}
                </div>
              )}

              {rows.length ? (
                <ul className="mt-4 border-t">
                  {rows.map((item) => (
                    <ApplicationRow key={keyFor(item.url) + item.updatedAt} item={item} disabled={busy === item.id} onStatus={onStatus} onDetail={setDetail} />
                  ))}
                </ul>
              ) : (
                <div className="mt-8">
                  <Empty className="border bg-card">
                    <EmptyHeader>
                      <EmptyMedia variant="icon"><FileCheck2Icon aria-hidden="true" /></EmptyMedia>
                      <EmptyTitle>{s?.total ? "No jobs in this filter" : "Nothing applied to yet"}</EmptyTitle>
                      <EmptyDescription>
                        {s?.total
                          ? "Pick another stage from the pipeline graph above or switch back to All."
                          : "Open a role and press Auto-apply, send a link to your Telegram bot, or let the 15-minute runner apply to >80% matches."}
                      </EmptyDescription>
                    </EmptyHeader>
                    <EmptyContent>
                      {s?.total
                        ? <Button type="button" variant="outline" onClick={() => setFilter({ kind: "all" })}>Show all ({s.total})</Button>
                        : <Button asChild variant="outline"><a href="index.html">Browse roles</a></Button>}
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
      <ResumeSignInDialog />
    </>
  );
}
