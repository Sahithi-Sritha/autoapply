// auto-applied.html, served at /audit: forensics. Exactly what the bot did and why:
// the recent 15-minute runs with their outcome counts, the postings dropped before
// any scoring call (with the reason), and a per-application audit of what went out
// — resume used, every field filled, the answers typed, match score and source.
// The saved answers are managed on the Targeting page; this page only shows what
// was actually typed.
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BotIcon,
  CircleAlertIcon,
  ExternalLinkIcon,
  FileCheck2Icon,
  LinkIcon,
  LogInIcon,
} from "lucide-react";
import { toast } from "sonner";
import SiteHeader from "../components/SiteHeader.jsx";
import SiteFooter from "../components/SiteFooter.jsx";
import SelectMenu from "../components/SelectMenu.jsx";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { CONTAINER } from "../lib/layout.js";
import { relativeDate } from "../lib/jobs.js";
import { openSignIn, useAuth } from "../lib/auth.js";
import { ApplicationDetail } from "./Dashboard.jsx";

const RESUME_FILTERS = [
  { id: "all", label: "All applications" },
  { id: "filled", label: "With auto-filled fields" },
  { id: "questions", label: "That used saved answers" },
];

const REASONS = [
  { value: "", label: "All reasons" },
  { value: "excluded-title", label: "excluded-title" },
  { value: "no-include-match", label: "no-include-match" },
  { value: "too-senior", label: "too-senior" },
  { value: "location", label: "location" },
  { value: "remote-only", label: "remote-only" },
  { value: "visa", label: "visa" },
  { value: "company-stage", label: "company-stage" },
  { value: "salary", label: "salary" },
];

const DROP_PAGE_SIZE = 15;

/** A. The 15-minute run feed, joined with the counts the runner reported. */
function RunFeed({ runs, applyRuns, freshness, loading }) {
  const byRunId = useMemo(() => {
    const map = new Map();
    for (const r of runs || []) map.set(String(r.runId), r);
    return map;
  }, [runs]);

  if (loading) return <Skeleton className="h-32 w-full rounded-xl" />;
  if (!applyRuns?.length) {
    return (
      <p className="mt-3 text-sm text-muted-foreground">No runner activity yet — the 15-minute cycle has not reported any runs.</p>
    );
  }
  const countsFor = (r) => byRunId.get(String(r.id))?.counts || null;
  return (
    <Card>
      <CardContent className="grid gap-3 p-4">
        <div>
          <h2 className="text-sm font-semibold">Runner feed</h2>
          <p className="text-xs text-muted-foreground">
            Data freshness — last scrape: {freshness?.lastScrapeAt ? relativeDate(freshness.lastScrapeAt) : "unknown"}
            {" · "}last score: {freshness?.lastScoreAt ? relativeDate(freshness.lastScoreAt) : "never"}
            {" · "}last apply: {freshness?.lastApplyAt ? relativeDate(freshness.lastApplyAt) : "never"}
          </p>
        </div>
        <ul className="grid gap-1.5">
          {applyRuns.slice(0, 10).map((r) => {
            const c = countsFor(r);
            const ok = r.conclusion === "success";
            const failed = r.conclusion && r.conclusion !== "success";
            return (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-2.5 py-2 text-sm">
                <span
                  className={cnSize(ok ? "bg-success" : failed ? "bg-destructive" : "bg-warning animate-pulse")}
                  aria-hidden="true"
                />
                <span className="font-medium">{failed ? "failed" : ok ? "succeeded" : r.conclusion || "running…"}</span>
                <span className="text-xs text-muted-foreground">{new Date(r.createdAt).toLocaleString()}</span>
                {c ? (
                  <span className="text-xs tabular text-muted-foreground">
                    scraped {c.scraped ?? 0} · filtered {c.filtered ?? 0} · scored {c.scored ?? 0} · applied {c.applied ?? 0} · needs-answer {c.needsAnswer ?? 0}
                  </span>
                ) : (
                  <span className="text-xs text-muted-foreground italic">no counts recorded</span>
                )}
                <a href={r.url} target="_blank" rel="noopener noreferrer" className="ml-auto text-xs underline underline-offset-4">
                  logs<ExternalLinkIcon className="inline size-3" aria-hidden="true" />
                </a>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

// Tiny class helper so RunFeed stays dependency-light.
function cnSize(bg) {
  return `block size-2 shrink-0 rounded-full ${bg}`;
}

/** B. Postings dropped before scoring — proof the Targeting rules save API calls. */
function DropLog({ ownerIdReady }) {
  const [state, setState] = useState({ status: "loading", drops: [], total: 0, error: null });
  const [reason, setReason] = useState("");
  const [offset, setOffset] = useState(0);

  const load = useCallback(async (r, o) => {
    setState((s) => ({ ...s, status: "loading" }));
    try {
      const q = new URLSearchParams();
      if (r) q.set("reason", r);
      q.set("offset", String(o));
      q.set("limit", String(DROP_PAGE_SIZE));
      const res = await fetch(`api/targeting/drops?${q}`, { cache: "no-store" });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
      setState({ status: "ready", drops: body.drops || [], total: body.total || 0, error: null });
    } catch (err) {
      setState((s) => ({ ...s, status: "error", error: err.message }));
    }
  }, []);

  useEffect(() => { load(reason, offset); }, [load, reason, offset]);

  const pages = Math.max(1, Math.ceil(state.total / DROP_PAGE_SIZE));
  const page = Math.floor(offset / DROP_PAGE_SIZE) + 1;

  return (
    <Card>
      <CardContent className="grid gap-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold">Filtered before scoring</h2>
            <p className="text-xs text-muted-foreground">
              Postings the Targeting rules dropped before any Gemini call — the rules earning their keep.
            </p>
          </div>
          <SelectMenu id="drop-reason" label="Reason filter" options={REASONS} value={reason}
            onChange={(v) => { setReason(v); setOffset(0); }} />
        </div>

        {state.status === "loading" && <Skeleton className="h-24 w-full rounded-md" />}
        {state.status === "error" && <p className="text-sm text-muted-foreground">{state.error}</p>}
        {state.status === "ready" && !state.drops.length && (
          <p className="text-sm text-muted-foreground">
            {reason ? `Nothing dropped with reason “${reason}”.` : "Nothing dropped yet — the next runs will fill this in."}
          </p>
        )}
        {state.status === "ready" && state.drops.length > 0 && (
          <>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th scope="col" className="py-1.5 pr-2 font-medium">Posting</th>
                  <th scope="col" className="py-1.5 pr-2 font-medium">Reason</th>
                  <th scope="col" className="py-1.5 font-medium">When</th>
                </tr>
              </thead>
              <tbody>
                {state.drops.map((d) => (
                  <tr key={`${d.jobId}-${d.at}`} className="border-b last:border-b-0">
                    <td className="max-w-[16rem] truncate py-1.5 pr-2 font-mono text-xs" title={d.jobId}>{d.jobId}</td>
                    <td className="py-1.5 pr-2"><Badge variant="outline" className="text-xs font-normal">{d.reason}</Badge></td>
                    <td className="py-1.5 text-xs text-muted-foreground">{relativeDate(new Date(d.at).toISOString())}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>{state.total} dropped posting{state.total === 1 ? "" : "s"} · page {page} of {pages}</span>
              <div className="flex gap-1.5">
                <Button type="button" size="xs" variant="outline" disabled={offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - DROP_PAGE_SIZE))}>Previous</Button>
                <Button type="button" size="xs" variant="outline" disabled={offset + DROP_PAGE_SIZE >= state.total}
                  onClick={() => setOffset(offset + DROP_PAGE_SIZE)}>Next</Button>
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

export default function AutoApplied() {
  const { account } = useAuth();
  const [state, setState] = useState({ status: "loading", applications: [], error: null });
  const [answers, setAnswers] = useState(null); // [{ question, answer }] — shown per application, managed in Targeting
  const [filter, setFilter] = useState("all");
  const [detail, setDetail] = useState(null);
  const [feed, setFeed] = useState({ status: "loading", runs: [], applyRuns: [], freshness: null });

  const load = useCallback(async () => {
    try {
      const r = await fetch("api/applied", { cache: "no-store" });
      const body = await r.json().catch(() => ({}));
      if (r.status === 401) { setState({ status: "signed_out", applications: [], error: null }); return; }
      if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`);
      setState({ status: "ready", applications: body.applications || [], error: null });
    } catch (err) {
      setState({ status: "unavailable", applications: [], error: err.message || "Could not reach the applied list." });
    }
  }, []);

  // The answers are read-only here: which ones the bot typed per application. They
  // are edited on the Targeting page.
  const loadAnswers = useCallback(async () => {
    try {
      const r = await fetch("api/apply/answers", { cache: "no-store" });
      if (!r.ok) return;
      const body = await r.json().catch(() => null);
      if (body?.answers) setAnswers(body.answers);
    } catch { /* the per-application section just stays empty */ }
  }, []);

  // The run feed: workflow runs from GitHub, counts from the runner's own report.
  const loadFeed = useCallback(async () => {
    try {
      const [sr, rr] = await Promise.allSettled([
        fetch("api/scrape", { cache: "no-store" }),
        fetch("api/runs", { cache: "no-store" }),
      ]);
      const sb = sr.status === "fulfilled" ? await sr.value.json().catch(() => null) : null;
      const rb = rr.status === "fulfilled" && rr.value.ok ? await rr.value.json().catch(() => null) : null;
      setFeed({
        status: "ready",
        applyRuns: sb?.applyRuns || [],
        runs: rb?.runs || [],
        freshness: {
          lastScrapeAt: sb?.data?.scrapedAt || null,
          lastScoreAt: rb?.freshness?.lastScoreAt || rb?.freshness?.lastScoreRunAt || null,
          lastApplyAt: rb?.freshness?.lastApplyAt || null,
        },
      });
    } catch {
      setFeed((f) => ({ ...f, status: "ready" }));
    }
  }, []);

  useEffect(() => { load(); loadAnswers(); loadFeed(); }, [load, loadAnswers, loadFeed, account?.id]);

  const rows = useMemo(() => {
    const all = state.applications;
    if (filter === "filled") return all.filter((a) => a.filled?.length);
    if (filter === "questions") return all.filter((a) => (a.questions || []).some((q) => (answers || []).some((sa) => matches(sa.question, q))));
    return all;
  }, [state.applications, filter, answers]);

  const answerFor = (question) => (answers || []).find((a) => matches(a.question, question))?.answer || null;

  const resumesUsed = useMemo(() => {
    const set = new Map();
    for (const a of state.applications) if (a.resume) set.set(a.resume, (set.get(a.resume) || 0) + 1);
    return [...set.entries()].sort((x, y) => y[1] - x[1]);
  }, [state.applications]);

  return (
    <>
      <SiteHeader active="audit" country={null} counter={false} />
      <div className={CONTAINER}>
        <div className="mx-auto max-w-4xl pt-6 pb-4 sm:pt-10 md:pt-14">
          <header>
            <h1 id="content" tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none sm:text-3xl">Audit</h1>
            <p className="mt-2 text-base text-muted-foreground sm:text-lg">
              Exactly what the bot did and why — run by run, drop by drop, application by application.
            </p>
          </header>

          {state.status === "loading" && (
            <div className="mt-8 space-y-3" aria-busy="true" aria-label="Loading the audit">
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-40 w-full" />
              <Skeleton className="h-40 w-full" />
            </div>
          )}

          {state.status === "signed_out" && (
            <Empty className="mt-8 border bg-card">
              <EmptyHeader>
                <EmptyMedia variant="icon"><LogInIcon aria-hidden="true" /></EmptyMedia>
                <EmptyTitle>Sign in to see what the bot did</EmptyTitle>
                <EmptyDescription>
                  Sign in to see the run feed, the pre-score filter log, and every auto-filled field per application.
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
                <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-[color-mix(in_oklch,var(--warning)_75%,var(--foreground))]" aria-hidden="true" />
                <span>{state.error}</span>
              </p>
            </div>
          )}

          {state.status === "ready" && (
            <>
              {/* A. run feed */}
              <div className="mt-5">
                <RunFeed runs={feed.runs} applyRuns={feed.applyRuns} freshness={feed.freshness} loading={feed.status === "loading"} />
              </div>

              {/* B. pre-score filter log */}
              <div className="mt-4">
                <DropLog />
              </div>

              {resumesUsed.length > 0 && (
                <div className="mt-4 rounded-lg border bg-card p-4">
                  <p className="text-xs font-medium text-muted-foreground">Resumes the bot has applied with</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {resumesUsed.map(([name, count]) => (
                      <Badge key={name} variant="secondary" className="gap-1.5 font-normal">
                        <FileCheck2Icon className="size-3" aria-hidden="true" />{name} <span className="text-muted-foreground">× {count}</span>
                      </Badge>
                    ))}
                  </div>
                </div>
              )}

              {/* D. the saved-answers table lives on Targeting now */}
              <p className="mt-4 text-sm text-muted-foreground">
                Saved answers are managed on{" "}
                <a href="targeting" className="font-medium underline underline-offset-4">Targeting →</a>{" "}
                — this page only shows which ones were typed.
              </p>

              <div className="mt-4 flex flex-wrap items-center gap-1.5" role="group" aria-label="Filters">
                {RESUME_FILTERS.map((f) => (
                  <Button key={f.id} type="button" size="sm" variant={filter === f.id ? "default" : "outline"}
                    onClick={() => setFilter(f.id)}>{f.label}</Button>
                ))}
              </div>

              {rows.length ? (
                <ul className="mt-4 space-y-3">
                  {rows.map((a) => <AutoAppliedCard key={a.id} item={a} answerFor={answerFor} onDetail={setDetail} />)}
                </ul>
              ) : (
                <div className="mt-6">
                  <Empty className="border bg-card">
                    <EmptyHeader>
                      <EmptyMedia variant="icon"><BotIcon aria-hidden="true" /></EmptyMedia>
                      <EmptyTitle>{state.applications.length ? "Nothing matches this filter" : "No auto-applied applications yet"}</EmptyTitle>
                      <EmptyDescription>
                        {state.applications.length
                          ? "Switch back to All applications."
                          : "The 15-minute runner fills forms only when it can answer every required field with confidence — its work shows up here."}
                      </EmptyDescription>
                    </EmptyHeader>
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

// The saved answer matching is case-insensitive contains, the same rule the bot's
// qa knowledge uses — so what this page shows is what the bot would do.
function matches(savedQuestion, asked) {
  return asked.toLowerCase().includes(String(savedQuestion || "").toLowerCase());
}

function AutoAppliedCard({ item, answerFor, onDetail }) {
  const info = `${item.company ? `${item.company} · ` : ""}${item.ats ? item.ats.charAt(0).toUpperCase() + item.ats.slice(1) : ""}`;
  const usedAnswers = (item.questions || []).map((q) => ({ question: q, answer: answerFor(q) })).filter((x) => x.answer);
  return (
    <li>
      <Card>
        <CardContent className="grid gap-3 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <a href={item.url} target="_blank" rel="noopener noreferrer" className="rounded-sm font-medium outline-none hover:underline hover:underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring">
              {item.title || item.company || "Application"}
            </a>
            {item.source === "manual-link" ? (
              <Badge variant="secondary" className="gap-1 text-xs font-normal"><LinkIcon className="size-3" aria-hidden="true" />link</Badge>
            ) : (
              <Badge variant="secondary" className="text-xs font-normal text-muted-foreground">auto</Badge>
            )}
            {item.matchScore != null ? <Badge variant="secondary" className="text-xs font-normal tabular">{item.matchScore}% match</Badge> : null}
            <Badge variant="outline" className="text-xs font-normal">{item.status === "submitted" ? "submitted by bot" : item.status.replaceAll("_", " ")}</Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            {[info || null, item.appliedAt ? `sent ${relativeDate(item.appliedAt)}` : null].filter(Boolean).join(" · ") || "—"}
          </p>

          {item.resume ? (
            <p className="flex items-center gap-1.5 text-sm">
              <FileCheck2Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="text-muted-foreground">Resume used:</span> <span className="font-medium">{item.resume}</span>
            </p>
          ) : null}

          {item.filled?.length ? (
            <div>
              <p className="text-xs font-medium text-muted-foreground">Fields the bot filled ({item.filled.length})</p>
              <dl className="mt-1.5 grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
                {item.filled.map((f, i) => (
                  <div key={i} className="contents">
                    <dt className="text-muted-foreground">{f.field}</dt>
                    <dd className="break-words">{f.value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">No field-level record was kept for this one (older entries store only the outcome).</p>
          )}

          {usedAnswers.length ? (
            <div>
              <p className="text-xs font-medium text-muted-foreground">Answered from your saved answers</p>
              <ul className="mt-1.5 space-y-1 text-xs">
                {usedAnswers.map((x, i) => (
                  <li key={i} className="grid gap-0.5 rounded-md border p-2">
                    <span className="break-words text-muted-foreground">{x.question}</span>
                    <span className="break-words font-medium">{x.answer}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {item.tailoredKeywords?.length ? (
            <div className="flex flex-wrap items-center gap-1">
              <span className="mr-1 text-xs text-muted-foreground">ATS keywords:</span>
              {item.tailoredKeywords.map((kw, i) => <Badge key={i} variant="outline" className="h-5 px-1.5 text-[11px] font-normal text-muted-foreground">{kw}</Badge>)}
            </div>
          ) : null}

          <div>
            <Button type="button" size="sm" variant="outline" onClick={() => onDetail(item)}>Details</Button>
          </div>
        </CardContent>
      </Card>
    </li>
  );
}
