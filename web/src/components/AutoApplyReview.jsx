// "Needs your review": the questions a form asked that autoapply/qa.yaml could not
// answer, shown in full with a box for each, and saved back into qa.yaml so neither
// this button nor the scheduled hunt asks them again.
//
// DetailPane's Auto-apply button opens it when a local run comes back needs_review.
// Saving is local by design — the file lives in the checkout that runs the bot — so on
// the deployed site the API answers 501 and the dialog says where to answer instead.
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

export default function AutoApplyReview({ questions, job, onClose, onRetry }) {
  // Keyed by question text; a box left empty is not saved, so a question you are not
  // sure about stays unanswered and the bot keeps asking rather than guessing.
  const [answers, setAnswers] = useState({});
  const [saving, setSaving] = useState(false);

  // Fresh questions (a second posting, or the same one retried) start empty.
  useEffect(() => { setAnswers({}); }, [questions]);

  const filled = useMemo(
    () => Object.entries(answers).filter(([, a]) => a.trim()),
    [answers],
  );

  const open = Array.isArray(questions) && questions.length > 0;

  const save = async (retry = false) => {
    if (!filled.length || saving) return;
    setSaving(true);
    try {
      const r = await fetch("api/apply/answers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ answers: filled.map(([question, answer]) => ({ question, answer })) }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) {
        toast.error(body.error || `The answers could not be saved (${r.status}).`);
        return;
      }
      const saved = body.saved || 0;
      const skipped = body.skipped || 0;
      toast.success(
        saved
          ? `Saved ${saved} answer${saved === 1 ? "" : "s"} to ${body.path || "autoapply/qa.yaml"} — the next run fills ${saved === 1 ? "it" : "them"} in.`
          : "Those questions were already in qa.yaml — nothing new to save.",
      );
      if (skipped && saved) toast.info(`${skipped} already had an answer and ${skipped === 1 ? "was" : "were"} left as ${skipped === 1 ? "it" : "they"} were.`);
      onClose();
      if (retry) onRetry?.();
    } catch {
      toast.error("Could not reach the auto-apply API.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Needs your review</DialogTitle>
          <DialogDescription>
            {job?.title ? <>The form for <span className="font-medium text-foreground">{job.title}</span>{job.company ? <> at {job.company}</> : null} asked these, and nothing in <code>autoapply/qa.yaml</code> covered them. </> : null}
            Answers you save here go into that file, so the bot fills them in next time instead of stopping to ask.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {questions?.map((q, i) => (
            <div key={i} className="space-y-1.5">
              <Label htmlFor={`apply-answer-${i}`} className="text-sm leading-snug font-medium">{q}</Label>
              <Textarea id={`apply-answer-${i}`} rows={2} value={answers[q] || ""} autoFocus={i === 0}
                placeholder="Your answer — left empty, this question keeps coming back"
                onChange={(e) => setAnswers((prev) => ({ ...prev, [q]: e.target.value }))} />
            </div>
          ))}
        </div>

        <DialogFooter>
          <Button variant="ghost" type="button" onClick={onClose} disabled={saving}>Not now</Button>
          <Button variant="outline" type="button" onClick={() => save(false)} disabled={saving || !filled.length}>
            {saving ? "Saving…" : "Save answers"}
          </Button>
          {onRetry && (
            <Button type="button" onClick={() => save(true)} disabled={saving || !filled.length}>
              {saving ? "Saving…" : "Save and retry"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
