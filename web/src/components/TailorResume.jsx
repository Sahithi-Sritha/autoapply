// "Tailor for this job", under a finished resume analysis: weaves the posting's
// keywords into the chosen resume (nothing else touched), keeps the tailored PDF per
// (account, job), and applies the fit gate. A skipped job shows what to change; a fit
// one hands the tailored resume to the Auto-apply button.
import { useState } from "react";
import { FileDownIcon, Loader2, ShieldAlertIcon, SparklesIcon, WandSparklesIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { tailorResume, tailoredFileUrl } from "../lib/apply.js";

export function TailorSection({ job, resumeId, score }) {
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState(null); // { tailored, decision, minScore }
  const [error, setError] = useState(null);

  if (!resumeId || !job?.job_id) return null;

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      setOut(await tailorResume({ job: job.job_id, resume: resumeId, title: job.title, company: job.company }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const skipped = out && !out.decision?.apply;
  const tailored = out?.tailored;

  return (
    <div className="tailor-section mt-3 grid gap-2 border-t pt-3">
      {!out ? (
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" size="sm" className="tailor-run" onClick={run} disabled={busy}
            title="Add this job's keywords to your resume — a tailored copy, kept for this job only">
            {busy ? <Loader2 className="size-4 animate-spin" /> : <WandSparklesIcon aria-hidden="true" />}
            <span>{busy ? "Tailoring…" : "Tailor resume for this job"}</span>
          </Button>
          {score != null ? <span className="text-xs text-muted-foreground">fit {score}/100</span> : null}
        </div>
      ) : (
        <div className="grid gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {skipped ? <ShieldAlertIcon aria-hidden="true" className="size-4 text-amber-600" /> : <SparklesIcon aria-hidden="true" className="ai-icon size-4" />}
            <span className="text-sm font-medium">
              {skipped
                ? `Skipped — fit ${out.decision.score ?? "?"}/100, below your ${out.minScore}`
                : `Tailored — fit ${out.decision.score}/100 clears your ${out.minScore}`}
            </span>
            {!skipped && tailored?.fileKey ? (
              <a href={tailoredFileUrl(job.job_id, resumeId)} target="_blank" rel="noreferrer"
                className="ml-auto inline-flex items-center gap-1 text-xs underline underline-offset-2 hover:text-foreground">
                <FileDownIcon aria-hidden="true" className="size-3.5" />View tailored PDF
              </a>
            ) : null}
          </div>
          {skipped ? (
            <p className="rounded-md border border-amber-600/30 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-foreground">
              Not applying automatically. Before applying by hand, address:
              <span className="mt-1 block whitespace-pre-line text-muted-foreground">{(out.decision.missing || []).map((m) => `• ${m}`).join("\n") || tailored?.body && ""}</span>
            </p>
          ) : (
            <>
              {tailored?.added?.length ? (
                <p className="text-xs text-muted-foreground">
                  Keywords woven in: <span className="text-foreground">{tailored.added.join(", ")}</span>
                  {tailored.notes ? <span className="block mt-0.5">{tailored.notes}</span> : null}
                </p>
              ) : null}
              <p className="text-xs text-muted-foreground">
                Your original resume is untouched. This tailored copy is saved for this job and is what Auto-apply will upload.
              </p>
            </>
          )}
          <Button type="button" variant="ghost" size="sm" className="tailor-again h-7 w-fit text-xs" onClick={() => setOut(null)}>
            Tailor again
          </Button>
        </div>
      )}
      {error ? <p className={cn("text-xs text-destructive")}>{error}</p> : null}
    </div>
  );
}
