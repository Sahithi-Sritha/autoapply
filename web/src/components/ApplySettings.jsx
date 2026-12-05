// Auto-apply settings, in the account menu: who the form filler applies as, which
// roles count as eligible, and the fit gate. Saved per account on the server (the
// resumes are), so nothing personal lives in the repo.
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { getProfile, putProfile } from "../lib/apply.js";

const ROLE_LABELS = [
  ["ai", "AI / ML"], ["backend", "Backend"], ["infra", "Infrastructure"], ["fullstack", "Full stack"],
  ["frontend", "Frontend"], ["data", "Data"], ["solutions", "Solutions"], ["qa", "QA"],
  ["security", "Security"], ["mobile", "Mobile"], ["robotics", "Robotics"], ["swe", "Software engineer"],
];

const field = "grid gap-1.5";
const input = "h-9 bg-background";

export function ApplySettingsDialog({ open, onOpenChange }) {
  const [profile, setProfile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  useEffect(() => {
    if (!open) return;
    setMessage(null);
    getProfile().then(setProfile).catch((err) => setMessage({ kind: "error", text: err.message }));
  }, [open]);

  const set = (key) => (value) => setProfile((p) => ({ ...p, [key]: value }));
  const toggleRole = (role) => setProfile((p) => {
    const roles = new Set(p.roles || []);
    roles.has(role) ? roles.delete(role) : roles.add(role);
    return { ...p, roles: [...roles] };
  });

  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      setProfile(await putProfile(profile));
      setMessage({ kind: "ok", text: "Saved. The automation applies as these details." });
    } catch (err) {
      setMessage({ kind: "error", text: err.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="apply-settings max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Auto-apply settings</DialogTitle>
        </DialogHeader>
        {!profile ? (
          <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            {message ? message.text : <><Loader2 className="size-4 animate-spin" />Loading…</>}
          </p>
        ) : (
          <div className="grid gap-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className={field}><Label htmlFor="ap-first">First name</Label>
                <Input id="ap-first" className={input} value={profile.firstName || ""} onChange={(e) => set("firstName")(e.target.value)} /></div>
              <div className={field}><Label htmlFor="ap-last">Last name</Label>
                <Input id="ap-last" className={input} value={profile.lastName || ""} onChange={(e) => set("lastName")(e.target.value)} /></div>
            </div>
            <div className={field}><Label htmlFor="ap-email">Email (applications go here)</Label>
              <Input id="ap-email" type="email" className={input} value={profile.email || ""} onChange={(e) => set("email")(e.target.value)} /></div>
            <div className={field}><Label htmlFor="ap-phone">Phone</Label>
              <Input id="ap-phone" className={input} value={profile.phone || ""} onChange={(e) => set("phone")(e.target.value)} /></div>
            <div className={field}><Label htmlFor="ap-linkedin">LinkedIn URL <span className="text-muted-foreground">(optional)</span></Label>
              <Input id="ap-linkedin" className={input} value={profile.linkedinUrl || ""} onChange={(e) => set("linkedinUrl")(e.target.value)} /></div>
            <div className={field}><Label htmlFor="ap-portfolio">Portfolio URL <span className="text-muted-foreground">(optional)</span></Label>
              <Input id="ap-portfolio" className={input} value={profile.portfolioUrl || ""} onChange={(e) => set("portfolioUrl")(e.target.value)} /></div>

            <div className={field}>
              <Label>Eligible roles</Label>
              <div className="flex flex-wrap gap-1.5">
                {ROLE_LABELS.map(([id, label]) => (
                  <button key={id} type="button" onClick={() => toggleRole(id)}
                    className={cn("rounded-full border px-2.5 py-1 text-xs transition-colors",
                      (profile.roles || []).includes(id) ? "border-primary bg-primary text-primary-foreground" : "bg-background text-muted-foreground hover:text-foreground")}>
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-[1fr_auto] items-end gap-3">
              <div className={field}><Label htmlFor="ap-min">Apply at a fit score of at least</Label>
                <div className="flex items-center gap-2">
                  <Input id="ap-min" type="number" min="40" max="95" className={input + " w-20"} value={profile.minScore ?? 80}
                    onChange={(e) => set("minScore")(Number(e.target.value))} />
                  <span className="text-sm text-muted-foreground">/100 — below it you get a note instead of an application</span>
                </div>
              </div>
            </div>

            <label className="flex items-center justify-between gap-3 rounded-md border p-3">
              <span className="grid gap-0.5">
                <span className="text-sm font-medium">Auto-apply for me</span>
                <span className="text-xs text-muted-foreground">The 15-minute runner applies to fresh, eligible roles with a tailored resume — and skips anything below your score.</span>
              </span>
              <Switch checked={!!profile.autoApply} onCheckedChange={set("autoApply")} />
            </label>

            {message ? <p className={cn("text-sm", message.kind === "error" ? "text-destructive" : "text-muted-foreground")}>{message.text}</p> : null}
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>Close</Button>
              <Button size="sm" onClick={save} disabled={busy}>
                {busy ? <Loader2 className="size-4 animate-spin" /> : null}Save
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
