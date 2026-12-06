// home-feed.jsx: triage in one screen — "is anything waiting on me?".
// Jobs (/) stays untouched; this page is purely additive.
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  ArrowRightIcon,
  BellRingIcon,
  CircleCheckIcon,
  LinkIcon,
} from "lucide-react";
import { mount } from "./boot.jsx";
import SiteHeader from "./components/SiteHeader.jsx";
import SiteFooter from "./components/SiteFooter.jsx";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { CONTAINER } from "./lib/layout.js";
import "../../shared/applied.js";
import { AnswerForm, ApplicationDetail } from "./pages/Dashboard.jsx";

const { statusInfo } = self.AppliedJobs;

const DAY = 24 * 60 * 60 * 1000;

/** A. The priority banner: exactly one of three states, always the top thing. */
function Banner({ queueCount, recentCount }) {
  if (queueCount > 0) {
    return (
      <Card className="border-warning/50 bg-warning/5">
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
          <p className="flex items-center gap-2 text-base font-medium sm:text-lg">
            <BellRingIcon className="size-5 text-warning" aria-hidden="true" />
            {queueCount} application{queueCount === 1 ? "" : "s"} need{queueCount === 1 ? "s" : ""} your answer
          </p>
          <Button asChild size="sm">
            <a href="#queue">Jump to the queue<ArrowRightIcon aria-hidden="true" /></a>
          </Button>
        </CardContent>
      </Card>
    );
  }
  if (recentCount > 0) {
    return (
      <Card className="border-green-600/30 bg-green-600/5">
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
          <p className="flex items-center gap-2 text-base font-medium sm:text-lg">
            <CircleCheckIcon className="size-5 text-green-700 dark:text-green-400" aria-hidden="true" />
            All clear — bot applied to {recentCount} role{recentCount === 1 ? "" : "s"} in the last 24h
          </p>
          <Button asChild size="sm" variant="outline">
            <a href="audit">See what it did<ArrowRightIcon aria-hidden="true" /></a>
          </Button>
        </CardContent>
      </Card>
    );
  }
  return (
    <Card>
      <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
        <p className="flex items-center gap-2 text-base font-medium sm:text-lg">
          <CircleCheckIcon className="size-5 text-muted-foreground" aria-hidden="true" />
          All clear. No new applications yet — check Jobs or add a link.
        </p>
        <div className="flex gap-2">
          <Button asChild size="sm" variant="outline"><a href="./">Browse Jobs</a></Button>
          <Button asChild size="sm" variant="outline"><a href="targeting?tab=links">Add a link</a></Button>
        </div>
      </CardContent>
    </Card>
  );
}

/** B. One card per blocked application, questions and inputs included. */
function QueueCard({ item, onResolved }) {
  const viaLink = item.source === "manual-link";
  return (
    <Card>
      <CardContent className="grid gap-1 p-4">
        <div className="flex flex-wrap items-center gap-2">
          {viaLink ? (
            <Badge variant="secondary" className="gap-1 text-xs font-normal"><LinkIcon className="size-3" aria-hidden="true" />via link</Badge>
          ) : null}
          <span className="font-medium">{item.company || "Unknown company"}</span>
          <span className="text-muted-foreground">— {item.title || item.url}</span>
          {item.matchScore != null ? (
            <Badge variant="outline" className="gap-1 text-xs font-normal tabular">{item.matchScore}% match</Badge>
          ) : null}
        </div>
        <AnswerForm item={item} saveLabel="Save & apply on next run" onSaved={() => onResolved(item)} />
      </CardContent>
    </Card>
  );
}

/** C. Recent activity strip: the last handful of applications, one row each. */
function RecentRow({ item, onDetail }) {
  const info = statusInfo(item.status);
  return (
    <li>
      <button
        type="button"
        className="grid w-full grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 rounded-md px-2 py-2 text-left text-sm hover:bg-muted/50 sm:grid-cols-[minmax(0,1fr)_auto_auto_auto_auto]"
        onClick={() => onDetail(item)}
      >
        <span className="min-w-0 truncate font-medium">{item.company || item.title || item.url}</span>
        <span className="hidden min-w-0 truncate text-muted-foreground sm:block">{item.title}</span>
        <span className="tabular-nums text-muted-foreground">{item.matchScore != null ? `${item.matchScore}%` : "—"}</span>
        <Badge variant="outline" className="justify-self-start text-xs font-normal">{info.label}</Badge>
        <span className="justify-self-end text-xs text-muted-foreground">
          {item.updatedAt ? new Date(item.updatedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""}
        </span>
      </button>
    </li>
  );
}

function HomeFeed() {
  const [state, setState] = useState({ status: "loading", queue: [], applications: [], error: null });
  const [detail, setDetail] = useState(null);

  const load = useCallback(async () => {
    try {
      const [qr, ar] = await Promise.all([
        fetch("api/queue", { cache: "no-store" }),
        fetch("api/applications?limit=10&sort=recent", { cache: "no-store" }),
      ]);
      const qb = await qr.json().catch(() => null);
      if (!qr.ok) throw new Error(qb?.error || `HTTP ${qr.status}`);
      const ab = ar.ok ? await ar.json().catch(() => null) : null;
      setState({
        status: "ready",
        queue: qb.queue || [],
        applications: ab?.applications || [],
        error: null,
      });
    } catch (err) {
      setState({ status: "error", queue: [], applications: [], error: err.message });
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const resolved = (item) => {
    // Optimistic: the card leaves the queue immediately; the toast says where it went.
    setState((s) => ({ ...s, queue: s.queue.filter((q) => q.id !== item.id) }));
    toast.success(`Saved — ${item.company || "the application"} applies on the next 15-minute run.`);
  };

  const recent24h = useMemo(
    () => state.applications.filter((a) => a.status === "submitted" && a.appliedAt && Date.now() - new Date(a.appliedAt).getTime() < DAY).length,
    [state.applications],
  );

  return (
    <>
      <SiteHeader active="home-feed" country={null} counter={false} />
      <div className={CONTAINER}>
        <div className="mx-auto max-w-3xl pt-6 pb-4 sm:pt-10 md:pt-14">
          <h1 id="content" tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none sm:text-3xl">Home Feed</h1>
          <p className="mt-2 text-base text-muted-foreground sm:text-lg">
            Is anything waiting on you? One screen for the answer.
          </p>

          <div className="mt-6 grid gap-4">
            {state.status === "loading" && <Skeleton className="h-16 w-full rounded-xl" />}
            {state.status === "error" && (
              <Card><CardContent className="p-4 text-sm text-muted-foreground">{state.error}</CardContent></Card>
            )}
            {state.status === "ready" && (
              <Banner queueCount={state.queue.length} recentCount={recent24h} />
            )}

            {/* B. the queue */}
            {state.status === "ready" && state.queue.length > 0 && (
              <section id="queue" aria-label="Applications waiting on you" className="mt-2 grid scroll-mt-24 gap-3">
                <h2 className="text-sm font-semibold">Waiting on you</h2>
                {state.queue.map((item) => <QueueCard key={item.id} item={item} onResolved={resolved} />)}
              </section>
            )}
            {state.status === "ready" && state.queue.length === 0 && (
              <p className="text-sm text-muted-foreground" role="status">
                Nothing is waiting on you — the queue is empty.
              </p>
            )}

            {/* C. recent activity strip */}
            {state.status === "ready" && state.applications.length > 0 && (
              <section aria-label="Recent activity" className="mt-4 grid gap-2">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold">Recent activity</h2>
                  <Button asChild variant="ghost" size="sm">
                    <a href="pipeline">View all in Pipeline<ArrowRightIcon aria-hidden="true" /></a>
                  </Button>
                </div>
                <ul className="grid gap-0.5">
                  {state.applications.map((item) => (
                    <RecentRow key={item.id} item={item} onDetail={setDetail} />
                  ))}
                </ul>
              </section>
            )}

            {/* D. discovery demoted to a single link */}
            <p className="mt-6">
              <Button asChild variant="ghost" size="sm">
                <a href="./">Browse all jobs<ArrowRightIcon aria-hidden="true" /></a>
              </Button>
            </p>
          </div>
        </div>
      </div>
      <ApplicationDetail item={detail} onClose={() => setDetail(null)} />
      <SiteFooter />
    </>
  );
}

mount(HomeFeed);
