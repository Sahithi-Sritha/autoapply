// The selected role: its header, then its description.
//
// From 1100px the pane is a card docked beside the list, just under the header and the
// filter toolbar (--toolbar-height, which JobsWorkspace publishes), and it scrolls on
// its own while the list scrolls with the page.
//
// As on LinkedIn, the full header scrolls away with the description, and once it is out
// of view a slim bar (title, company, Save, Apply) takes its place at the top of the
// pane. The bar sits in a zero-height sticky anchor so it never pushes the text, and it
// is inert while hidden so its controls are not duplicate tab stops.
//
// Under 1100px the pane opens as a full-height sheet over the list (a dialog), with
// Back to jobs. JobsWorkspace owns the sheet's history entry, focus trap and Escape; it
// passes `sheet` while the sheet is open.
//
// Between the header and the description sits the resume match card (ResumeMatch). Both
// are keyed by the job, so each job starts with a fresh card and a fresh description,
// and the match highlights placed in the text go with it. The description's typography
// lives in styles/description.css: it is HTML we don't write.
//
// lib/ reads this DOM: jdMarks.js and ResumeMatch measure .detail-head and #detail-body
// against the pane (offsetTop, so nothing between them and the <aside> may be
// positioned), and scroll the pane itself, which is why it is a plain overflow box
// rather than a ScrollArea.
import { Suspense, createElement, forwardRef, lazy, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowUpRight, Banknote, Bookmark, CircleAlert, Clock, Link2, MapPin, MousePointerClick, Sparkles } from "lucide-react";
import { cn } from "cn";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ROLE_LABELS, compactPay, relativeDate } from "../lib/jobs.js";
import { descriptionTree, loadDescription } from "../lib/descriptions.js";
import { saved, useSaved } from "../lib/saved.js";
import { withSource } from "../lib/outbound.js";
import { ENDPOINT } from "../lib/api.js";
import { toast } from "sonner";
import { AcquiredNote } from "./JobRow.jsx";
import AutoApplyReview from "./AutoApplyReview.jsx";
import "../../../shared/targeting.js";

const Targeting = self.Targeting;

// The owner's standing rules, fetched once per session for the informational
// "filtered by your rules" tag. Signed-out visitors and failures get null: the tag
// simply does not render, and the board itself never changes because of it.
let targetingPromise = null;
function targetingRules() {
  if (!targetingPromise) {
    targetingPromise = fetch("api/targeting", { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) return null;
        const body = await r.json().catch(() => null);
        return body?.targeting || null;
      })
      .catch(() => null);
  }
  return targetingPromise;
}

function useTargetingRules() {
  const [rules, setRules] = useState(null);
  useEffect(() => { let on = true; targetingRules().then((t) => { if (on) setRules(t); }); return () => { on = false; }; }, []);
  return rules;
}

/** Why the pre-score gate would drop this posting, from the same shared filter the
 *  runner runs. Informational only — the board still shows the posting. */
function gateReason(job, rules) {
  if (!rules) return "";
  try {
    const gate = Targeting.filterPosting({
      title: job.title,
      location: job.city,
      remote: job.remote,
      visaSponsorship: job.sponsorship === "no" ? false : undefined,
      salaryMax: job.salaryMax,
      salaryMin: job.salaryMin,
      description: job.description || "",
    }, rules);
    return gate.pass ? "" : gate.reason;
  } catch {
    return "";
  }
}

const REASON_TEXT = {
  "excluded-title": "the title matches one of your exclude rules",
  "no-include-match": "the title matches none of your include rules",
  "too-senior": "the posting asks for more years than your experience cap",
  "location": "the location is outside your target locations",
  "remote-only": "it is not remote and you asked for remote only",
  "visa": "it states no visa sponsorship and you need one",
  "company-stage": "the company stage is not one you picked",
  "salary": "the salary is below your minimum",
};
// Loaded on its own (about 18 KB gzipped with the matching code), so the first page
// load downloads less before the job list is fetched. JobsWorkspace warms it as soon as
// the jobs land, so the card is normally there by the time a role is opened.
export const preloadResumeMatch = () => import("./ResumeMatch.jsx");
const ResumeMatch = lazy(preloadResumeMatch);
import "../styles/description.css";

// The job boards companies publish to, as they write their own names.
const ATS_NAMES = {
  ashby: "Ashby",
  bamboohr: "BambooHR",
  greenhouse: "Greenhouse",
  keka: "Keka",
  lever: "Lever",
  smartrecruiters: "SmartRecruiters",
  workable: "Workable",
};
const atsName = (ats) => (ats ? ATS_NAMES[ats] || ats.charAt(0).toUpperCase() + ats.slice(1) : null);

function Tree({ nodes }) {
  return nodes.map((n, i) => (typeof n === "string" ? n : createElement(n.tag, { key: i, ...n.props }, n.children.length ? <Tree nodes={n.children} /> : undefined)));
}

// The description's HTML for a job: undefined while it loads, null if it could not.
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

// While a description loads: a few grey lines in its shape. They wait a moment before
// fading in, so a description that arrives at once (its shard already fetched) never
// flashes them.
function DescriptionSkeleton() {
  return (
    <div className="detail-note">
      <span className="sr-only">Loading description…</span>
      <div aria-hidden="true" className="flex flex-col gap-3 animate-in fade-in fill-mode-backwards delay-200 duration-300">
        {["w-2/5", "w-full", "w-full", "w-11/12", "w-3/4", "mt-4 w-1/3", "w-full", "w-10/12"].map((w, i) => (
          <Skeleton key={i} className={cn("h-3.5 motion-reduce:animate-none", w)} />
        ))}
      </div>
    </div>
  );
}

function Description({ job, html }) {
  const tree = useMemo(() => (html ? descriptionTree(html) : null), [html]);
  const loading = html === undefined;
  let body;
  if (loading) body = <DescriptionSkeleton />;
  else if (tree) body = <Tree nodes={tree} />;
  else if (html === null) body = <p className="detail-note">The description could not be loaded. Try again in a moment, or open the posting.</p>;
  else if (job.unlisted) body = <p className="detail-note">This job is no longer on the boards we track, so its description isn't available here. The link above may still lead to the posting.</p>;
  else body = <p className="detail-note">This listing was published without a description. The posting on the company's site has the details.</p>;

  // Its look: styles/description.css (#detail-body). Closer to ResumeMatch's "Job
  // description" heading when that shows above it.
  return (
    <section className="detail-body mt-6 [.description-controls:not([hidden])+&]:mt-3" id="detail-body" aria-label="Full job description" aria-busy={loading || undefined}
      data-ready={loading ? undefined : job.job_id}>
      {body}
    </section>
  );
}

// The bookmark, in the header and in the slim bar: outlined until saved, then filled.
// Both copies read the same saved list, so they stay in step.
function SaveButton({ job, isSaved, size = "icon" }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="outline" size={size} className={cn("detail-save", isSaved && "is-saved")}
          data-save={job.job_id} aria-pressed={isSaved} aria-label={`${isSaved ? "Remove from saved jobs" : "Save job"}: ${job.title}`}
          onClick={(e) => { e.preventDefault(); saved.toggle(job); }}>
          <Bookmark aria-hidden="true" className={cn(isSaved && "fill-current")} />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{isSaved ? "Saved" : "Save job"}</TooltipContent>
    </Tooltip>
  );
}

// data-track-open: lib/track.js counts a click here as opening the role, with the
// company, city and title beside it. The slim bar's copy says just "Apply".
function ApplyLink({ job, compact = false }) {
  if (!job.url) return null;
  return (
    <Button asChild size={compact ? "sm" : "default"} className="detail-apply">
      <a href={withSource(job.url)} target="_blank" rel="noopener noreferrer" data-track-open=""
        data-job-id={job.job_id} data-company={job.company} data-city={job.city || ""} data-title={job.title}>
        <span>Apply{compact ? null : <span className="apply-more"> on company site</span>}</span>
        <ArrowUpRight data-icon="inline-end" aria-hidden="true" />
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    </Button>
  );
}

// The per-posting Auto-apply button: queues this one posting for alpha-hunt's form
// filler and reports the outcome (submitted, or needs-review with the reason) as a
// toast. Locally the dev server runs it on this machine; deployed, the worker
// dispatches the Auto-apply workflow. Either way it acts under the site owner's
// identity, so the deployment asks for the same admin key the dashboard uses and the
// key is kept in localStorage. Only a refusal (401) makes it ask: the local dev server
// needs no key, and a visitor without one still gets a clear refusal, not a silent one.
//
// A "needs_review" answer is a list of the questions the form asked; AutoApplyReview
// shows them and writes the answers into autoapply/qa.yaml so the next run fills them.
function AutoApplyButton({ job, compact = false }) {
  if (!job.url) return null;
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState(null); // the questions awaiting an answer

  const post = (endpoint, key) => fetch(endpoint, {
    method: "POST",
    headers: key ? { "content-type": "application/json", "x-admin-key": key } : { "content-type": "application/json" },
    body: JSON.stringify({ url: job.url, title: job.title, company: job.company, id: job.job_id, resume: localStorage.getItem("find-jobs-active-resume") || "" }),
  });

  const onClick = async () => {
    if (busy) return;
    let key = "";
    try { key = localStorage.getItem("vc-directory-admin-key") || ""; } catch { /* private mode */ }
    setBusy(true);
    try {
      // Sent without a key first: a 401 means the deployment refused before doing
      // anything, so it is safe to ask for the key and send the same posting again.
      // If a static CloudFront/S3 host returns 403/404/405 without JSON, fall back to ENDPOINT.
      let target = "api/apply";
      let r = await post(target, key);
      let body = await r.json().catch(() => null);
      if (!r.ok && (r.status === 403 || r.status === 404 || r.status === 405) && !body?.error && ENDPOINT) {
        target = `${ENDPOINT}/api/apply`;
        r = await post(target, key);
        body = await r.json().catch(() => null);
      }
      if (r.status === 401) {
        const entered = window.prompt("Admin key (the deployment's SCRAPE_ADMIN_KEY) — applications go out under the owner's account:");
        if (!entered) return;
        key = entered;
        r = await post(target, key);
        body = await r.json().catch(() => null);
      }
      body = body || {};
      if (r.ok && body.status === "submitted") {
        try { localStorage.setItem("vc-directory-admin-key", key); } catch { /* private mode */ }
        toast.success(`Application submitted — ${body.company || job.company}`);
      } else if (r.ok && body.status === "dry_run") {
        try { localStorage.setItem("vc-directory-admin-key", key); } catch { /* private mode */ }
        toast.info(`Dry run: form filled, nothing submitted. ${body.detail || ""}`);
      } else if (r.ok && body.status === "needs_review") {
        // Show what the form actually asked, and take the answers back into qa.yaml.
        // Without a question list ("could not find submit button") there is nothing to
        // answer, so the detail alone is the message.
        if (Array.isArray(body.questions) && body.questions.length) setReview(body.questions);
        else toast.warning(`Needs your review — ${body.detail || "the form had a field the bot could not fill"}`);
      } else if (r.ok && body.queued) {
        // Deployed: the workflow runs the filler in CI and reports on Telegram.
        try { localStorage.setItem("vc-directory-admin-key", key); } catch { /* private mode */ }
        toast.success("Application queued — the bot is filling this form now; Telegram reports the outcome.");
      } else if (r.ok) {
        try { localStorage.setItem("vc-directory-admin-key", key); } catch { /* private mode */ }
        toast.warning(`Needs your review — ${body.detail || "the form had questions the bot would not guess"}`);
      } else if (r.status === 401) {
        try { localStorage.removeItem("vc-directory-admin-key"); } catch { /* private mode */ }
        toast.error("Wrong admin key.");
      } else {
        toast.error(body.error || `The auto-apply could not be queued (${r.status}).`);
      }
    } catch {
      toast.error("Could not reach the auto-apply API.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button variant="outline" size={compact ? "sm" : "default"} className="detail-autoapply" onClick={onClick} disabled={busy}
        aria-label="Auto-apply for me" title="Fill and submit this application automatically (alpha-hunt)">
        <Sparkles aria-hidden />
        {compact ? (
          <><span className="hidden sm:inline">Auto-apply</span><span className="sm:hidden">Auto</span></>
        ) : (
          <span>Auto-apply<span className="apply-more"> for me</span></span>
        )}
      </Button>
      <AutoApplyReview questions={review} job={job} onClose={() => setReview(null)}
        onRetry={() => { setReview(null); onClick(); }} />
    </>
  );
}

/** The muted "filtered by your rules" tag: informational only, shown when the owner's
 *  Targeting rules would drop this posting before scoring. Nothing is hidden — the
 *  posting still shows everywhere on the board, and Auto-apply still works. */
function FilterNote({ job }) {
  const rules = useTargetingRules();
  const reason = gateReason(job, rules);
  if (!reason) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className="inline-flex cursor-help items-center gap-1 rounded-full border border-dashed px-2 py-0.5 text-xs text-muted-foreground"
          data-testid="filtered-by-rules"
        >
          <CircleAlert className="size-3" aria-hidden="true" />
          filtered by your rules
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">
        The bot would skip this posting before spending a scoring call: {REASON_TEXT[reason] || reason}.
        Change this in Targeting; Auto-apply still works if you ask for it directly.
      </TooltipContent>
    </Tooltip>
  );
}

/** Force an apply regardless of the score gate: queues the posting URL as a manual
 *  link, which the 15-minute runner applies directly on its next pass. */
function AddToLinksButton({ job, compact = false }) {
  const [busy, setBusy] = useState(false);
  if (!job.url) return null;
  const add = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await fetch("api/links", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: job.url, company: job.company, role: job.title }),
      });
      const body = await r.json().catch(() => null);
      if (r.status === 401) {
        toast.error("Sign in with the owner account to queue manual links.");
      } else if (!r.ok) {
        toast.error(body?.error || `Could not add the link (${r.status}).`);
      } else {
        toast.success(`Queued — the bot applies to this on the next 15-minute run. Manage it in Targeting → Links.`);
      }
    } catch {
      toast.error("Could not reach the links API.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button type="button" variant="ghost" size={compact ? "sm" : "sm"} className={compact ? "h-8 px-2 text-xs" : "h-9 px-2.5 text-xs text-muted-foreground"}
      onClick={add} disabled={busy} aria-label="Add to manual links"
      title="Queue this posting as a manual link — the bot applies to it directly, bypassing the score gate">
      <Link2 aria-hidden="true" />
      <span className="hidden sm:inline">Add to manual links</span>
      <span className="sm:hidden">Manual link</span>
    </Button>
  );
}

// Only in the sheet: the header's says "Back to jobs", the slim bar's is the arrow alone.
// The header's is the way out on a phone, so it keeps a 40px target.
function BackButton({ onClose, compact = false }) {
  const button = (
    <Button type="button" variant="ghost" size={compact ? "icon-sm" : "lg"} aria-label="Back to jobs" onClick={onClose}
      className={cn("detail-close text-muted-foreground", compact ? "-ml-1.5" : "-ml-2.5 mb-1")}>
      <ArrowLeft aria-hidden="true" />{compact ? null : <span className="detail-close-text" aria-hidden="true">Back to jobs</span>}
    </Button>
  );
  if (!compact) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>Back to jobs</TooltipContent>
    </Tooltip>
  );
}

// Where the role came from: the company's own job board, an investor's board, the
// public job boards via JSearch, or a saved role that has since left all of them.
function SourceBadge({ job }) {
  const board = atsName(job.ats);
  const [label, title] = job.unlisted
    ? ["No longer listed", "Saved earlier; no longer on the job boards"]
    : job.source === "jsearch"
      ? ["JSearch", "Aggregated from the public job boards (LinkedIn, Indeed, Glassdoor) via JSearch"]
      : job.source === "ats"
        ? [board || "Company board", `Fetched live from ${board || "the company"}'s job board`]
        : ["VC board", "From the VC's portfolio board"];
  return (
    <Badge variant="outline" title={title} className={cn("src-tag text-muted-foreground", job.source === "ats" && !job.unlisted && "ats")}>
      {label}
    </Badge>
  );
}

const DetailPane = forwardRef(function DetailPane({ job, open, sheet, narrowColumn, onClose }, ref) {
  const own = useRef(null);
  const pane = ref || own;
  const [barShown, setBarShown] = useState(false);
  useSaved(); // repaint the bookmark when the saved list changes
  const isSaved = job ? saved.has(job.job_id) : false;
  const html = useDescription(job && job.job_id);

  // A new role starts at its top, with the full header showing.
  useEffect(() => { if (pane.current) pane.current.scrollTop = 0; setBarShown(false); }, [job && job.job_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const onScroll = () => {
    const el = pane.current, head = el && el.querySelector("#detail-top"), bar = el && el.querySelector("#detail-bar");
    if (!head || !bar) return;
    const shown = el.scrollTop > head.offsetTop + head.offsetHeight - bar.offsetHeight;
    // Hiding the bar makes it inert, which would drop focus held inside it to <body>.
    // Hand focus to the same control in the header, which is back in view.
    const active = document.activeElement;
    if (!shown && bar.contains(active)) {
      const same = ["detail-close", "detail-save", "detail-apply"].find((c) => active.closest("." + c));
      ((same && head.querySelector("." + same)) || head.querySelector("#detail-title"))?.focus({ preventScroll: true });
    }
    setBarShown(shown);
  };

  // No top padding on the pane itself: a sticky child sticks at its scroller's padding
  // edge, and the slim bar belongs at the very top. The header carries that space.
  // --pane-x is the side inset, shared by the pane and the slim bar that bleeds to its
  // edges. Scroll padding keeps whatever focus scrolls to clear of the slim bar.
  const cls = cn(
    "job-detail", open && "is-open", narrowColumn && "is-narrow-column",
    "min-w-0 overflow-y-auto overscroll-contain px-(--pane-x) pb-[calc(3rem+env(safe-area-inset-bottom,0px))] text-card-foreground [--pane-x:1rem] scroll-pt-16 [overflow-anchor:none] [scrollbar-gutter:stable]",
    // Beside the list: a card docked 12px under the toolbar, reaching 12px short of the
    // window's foot, that scrolls on its own.
    "min-[1100px]:sticky min-[1100px]:top-[calc(var(--header-height)_+_var(--toolbar-height,0px)_+_0.75rem)]",
    "min-[1100px]:h-[calc(100dvh_-_var(--header-height)_-_var(--toolbar-height,0px)_-_1.5rem)]",
    "min-[1100px]:rounded-xl min-[1100px]:border min-[1100px]:bg-card min-[1100px]:shadow-xs min-[1100px]:[--pane-x:1.5rem]",
    // Under 1100px the pane shows only as the open sheet. From a tablet's width up, the
    // sheet keeps a centred reading column (42rem) instead of hugging its left edge.
    !open && "max-[1100px]:hidden",
    sheet && "fixed inset-0 z-50 bg-background sm:[--pane-x:max(1.5rem,calc((100vw_-_42rem)/2))] motion-safe:animate-in motion-safe:slide-in-from-right motion-safe:duration-300 motion-safe:ease-out",
    // Nothing to sit beside until the list itself is showing.
    "[.results-split:has(#job-list[hidden])_&]:hidden",
  );

  if (!job) {
    return (
      <aside ref={pane} className={cls} id="job-detail" aria-label="Job description">
        <Empty className="job-detail-empty h-full min-h-64 p-6">
          <EmptyHeader>
            <EmptyMedia variant="icon"><MousePointerClick aria-hidden="true" /></EmptyMedia>
            <EmptyDescription>Select a job to see its description.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </aside>
    );
  }

  const pay = compactPay(job) || job.salary || "";
  const place = [job.city, job.remote ? "Remote OK" : null].filter(Boolean).join(" · ");
  const posted = relativeDate(job.posted);
  const meta = [
    place ? { key: "place", Icon: MapPin, text: place } : null,
    posted ? { key: "posted", Icon: Clock, text: `Posted ${posted}` } : null,
    pay ? { key: "pay", Icon: Banknote, text: pay, title: job.salary && job.salary !== pay ? job.salary : undefined } : null,
  ].filter(Boolean);

  return (
    <aside ref={pane} className={cls} id="job-detail" aria-label="Job description" onScroll={onScroll}
      role={sheet ? "dialog" : undefined} aria-modal={sheet || undefined} aria-labelledby={sheet ? "detail-title" : undefined}>
      <div className="detail-bar-anchor sticky top-0 z-20 -mx-(--pane-x) h-0">
        <div id="detail-bar" inert={!barShown}
          className={cn(
            "detail-bar absolute inset-x-0 top-0 flex items-center gap-2 border-b px-(--pane-x) py-2 backdrop-blur-sm sm:gap-3",
            sheet ? "bg-background" : "bg-card",
            barShown ? "is-shown opacity-100" : "pointer-events-none -translate-y-1.5 opacity-0",
            "motion-safe:transition-[opacity,translate] motion-safe:duration-150 motion-safe:ease-out",
          )}>
          {sheet ? <BackButton onClose={onClose} compact /> : null}
          <div className="detail-bar-text min-w-0 flex-1">
            <p className="detail-bar-title truncate text-sm font-semibold leading-5">{job.title}</p>
            <p className="detail-bar-sub truncate text-xs leading-4 text-muted-foreground">{job.company}{place ? ` · ${place}` : ""}</p>
          </div>
          <div className="detail-actions flex shrink-0 items-center gap-1.5 sm:gap-2">
            <SaveButton job={job} isSaved={isSaved} size="icon-sm" />
            <AutoApplyButton job={job} compact />
            <ApplyLink job={job} compact />
          </div>
        </div>
      </div>

      <div className="detail-head mb-6 pt-3 min-[1100px]:pt-6" id="detail-top">
        {sheet ? <BackButton onClose={onClose} /> : null}
        <p className="detail-company text-sm text-muted-foreground [&_.acquired-note]:italic">{job.company}<AcquiredNote company={job.company} /></p>
        <h2 className="detail-title mt-1 text-xl leading-tight font-semibold tracking-tight text-pretty text-foreground outline-none" id="detail-title" tabIndex={-1}>{job.title}</h2>
        {meta.length ? (
          <p className="detail-meta mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
            {meta.map(({ key, Icon, text, title }) => (
              <span key={key} className="inline-flex items-center gap-1.5" title={title}>
                <Icon aria-hidden="true" className="size-3.5 shrink-0" />{text}
              </span>
            ))}
          </p>
        ) : null}
        <div className="job-tags detail-tags mt-3 flex flex-wrap items-center gap-1.5">
          {(job.roles || []).map((r) => (
            <Badge key={r} variant="secondary" className={cn("role-tag", r === "ai" && "ai")}>
              {r === "ai" ? <Sparkles data-icon="inline-start" aria-hidden="true" /> : null}{ROLE_LABELS[r] || r}
            </Badge>
          ))}
          <SourceBadge job={job} />
        </div>
        <div className="detail-actions mt-4 flex flex-wrap items-center gap-2">
          <AutoApplyButton job={job} />
          <ApplyLink job={job} />
          <AddToLinksButton job={job} />
          <SaveButton job={job} isSaved={isSaved} />
        </div>
        <div className="mt-2">
          <FilterNote job={job} />
        </div>
      </div>
      <Suspense fallback={null}>
        <ResumeMatch key={`match-${job.job_id}`} job={job} paneRef={pane} description={{ ready: html !== undefined, hasText: !!html }} />
      </Suspense>
      <Description key={`desc-${job.job_id}`} job={job} html={html} />
    </aside>
  );
});

export default DetailPane;
