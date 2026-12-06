// auto-applied.html: the transparency report. Every application the bot sent on its
// own — which resume it used, every form field it filled and with what value, the
// questions it answered from the owner's saved answers, and the match score it went
// out with. The tracker (applied.html) follows progress; this page shows what the
// bot actually did at send time.
import { useCallback, useEffect, useMemo, useState } from "react";
import { BotIcon, CircleAlertIcon, FileCheck2Icon, LogInIcon } from "lucide-react";
import SiteHeader from "../components/SiteHeader.jsx";
import SiteFooter from "../components/SiteFooter.jsx";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { CONTAINER } from "../lib/layout.js";
import { relativeDate } from "../lib/jobs.js";
import { openSignIn, useAuth } from "../lib/auth.js";

const RESUME_FILTERS = [
  { id: "all", label: "All applications" },
  { id: "filled", label: "With auto-filled fields" },
  { id: "questions", label: "That used saved answers" },
];

export default function AutoApplied() {
  const [state, setState] = useState({ status: "loading", applications: [], error: null });
  const [answers, setAnswers] = useState(null); // [{ question, answer }] — what the bot will type next time
  const [filter, setFilter] = useState("all");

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

  // The saved answers the bot merges before every run — showing them here is the
  // point of the page: nothing is typed on your behalf that you cannot read first.
  const loadAnswers = useCallback(async () => {
    try {
      const r = await fetch("api/apply/answers", { cache: "no-store" });
      if (!r.ok) return;
      const body = await r.json().catch(() => null);
      if (body?.answers) setAnswers(body.answers);
    } catch { /* the section just stays hidden */ }
  }, []);

  useEffect(() => { load(); loadAnswers(); }, [load, loadAnswers]);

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
      <SiteHeader active="auto-applied" country={null} counter={false} />
      <div className={CONTAINER}>
        <div className="mx-auto max-w-4xl pt-6 pb-4 sm:pt-10 md:pt-14">
          <header>
            <h1 id="content" tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none sm:text-3xl">Auto-Applied Applications</h1>
            <p className="mt-2 text-base text-muted-foreground sm:text-lg">
              What the bot did on its own: the resume it used, every field it filled, and the answers it typed — nothing hidden.
            </p>
          </header>

          {state.status === "loading" && (
            <div className="mt-8 space-y-3" aria-busy="true" aria-label="Loading the auto-applied list">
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
                  Sign in to see every auto-filled field and the resume used for each application the runner sent.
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
              {resumesUsed.length > 0 && (
                <div className="mt-5 rounded-lg border bg-card p-4">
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

              {answers?.length ? (
                <div className="mt-4 rounded-lg border bg-card p-4">
                  <p className="text-xs font-medium text-muted-foreground">Saved answers the bot types when a form asks ({answers.length})</p>
                  <dl className="mt-2 grid gap-x-4 gap-y-1.5 text-xs sm:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]">
                    {answers.map((a) => (
                      <div key={a.question} className="contents">
                        <dt className="break-words text-muted-foreground">{a.question}</dt>
                        <dd className="break-words">{a.answer}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ) : null}

              <div className="mt-5 flex flex-wrap items-center gap-1.5" role="group" aria-label="Filters">
                {RESUME_FILTERS.map((f) => (
                  <Button key={f.id} type="button" size="sm" variant={filter === f.id ? "default" : "outline"}
                    onClick={() => setFilter(f.id)}>{f.label}</Button>
                ))}
              </div>

              {rows.length ? (
                <ul className="mt-4 space-y-3">
                  {rows.map((a) => <AutoAppliedCard key={a.id} item={a} answerFor={answerFor} />)}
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
      <SiteFooter />
    </>
  );
}

// The saved answer matching is case-insensitive contains, the same rule the bot's
// qa knowledge uses — so what this page shows is what the bot would do.
function matches(savedQuestion, asked) {
  return asked.toLowerCase().includes(String(savedQuestion || "").toLowerCase());
}

function AutoAppliedCard({ item, answerFor }) {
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
        </CardContent>
      </Card>
    </li>
  );
}
