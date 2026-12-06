// targeting.jsx: the Rules + Links tabs. This page controls what the 15-minute
// runner spends effort (and Gemini calls) on, and holds Manual Links.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  CircleAlertIcon,
  ExternalLinkIcon,
  GlobeIcon,
  Link2Icon,
  PlusIcon,
  SparklesIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { mount } from "./boot.jsx";
import SiteHeader from "./components/SiteHeader.jsx";
import SiteFooter from "./components/SiteFooter.jsx";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { CONTAINER } from "./lib/layout.js";
import "../../shared/targeting.js";

const Targeting = self.Targeting;
import { AnswerForm, ApplicationDetail } from "./pages/Dashboard.jsx";

const { SENIORITY_OPTIONS, SEED_RULES } = Targeting;

/** The Targeting contract shape, for a fresh owner: the seed rules stand in
 *  until the first autosave persists them. */
function seeded(t) {
  if (t?.roleRules?.length) return t;
  return { ...t, roleRules: SEED_RULES.map((r) => ({ ...r })) };
}

const LINK_STATUS_TONE = {
  queued: "text-muted-foreground",
  applying: "text-blue-600 dark:text-blue-400",
  applied: "text-green-700 dark:text-green-400",
  "needs-answer": "text-amber-700 dark:text-amber-400",
  failed: "text-red-700 dark:text-red-400",
};

/** ------------------------------------------------------------------ Rules */
function Rules({ targeting, setTargeting, stats, statsState, resumes }) {
  // Live preview: which rule fires for a pasted title, client-side only.
  const [previewTitle, setPreviewTitle] = useState("");
  const preview = useMemo(() => {
    const title = previewTitle.trim();
    if (!title) return null;
    const rules = targeting.roleRules.filter((r) => r.enabled);
    for (const r of rules.filter((x) => x.type === "exclude")) {
      if (Targeting.patternMatches(r.pattern, title)) return { pass: false, rule: r };
    }
    const includes = rules.filter((x) => x.type === "include");
    if (includes.length && !includes.some((r) => Targeting.patternMatches(r.pattern, title))) {
      return { pass: false, rule: null, reason: "no include rule matches" };
    }
    const years = Targeting.parseExperienceYears(previewTitle);
    if (targeting.experienceMaxYears != null && years != null && years > targeting.experienceMaxYears) {
      return { pass: false, rule: null, reason: `${years}+ years > cap` };
    }
    return { pass: true, rule: includes.find((r) => Targeting.patternMatches(r.pattern, title)) || null };
  }, [previewTitle, targeting]);

  const update = (fn) => setTargeting((t) => fn({ ...t }));
  const updateRule = (id, patch) =>
    update((t) => ({ ...t, roleRules: t.roleRules.map((r) => (r.id === id ? { ...r, ...patch } : r)) }));
  const deleteRule = (id) =>
    update((t) => ({ ...t, roleRules: t.roleRules.filter((r) => r.id !== id) }));
  const addRule = (type) =>
    update((t) => ({
      ...t,
      roleRules: [
        ...t.roleRules,
        { id: `r_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`, pattern: "", type, enabled: true },
      ],
    }));

  return (
    <div className="grid gap-6">
      {/* A. header stat strip */}
      <Card>
        <CardContent className="grid gap-3 p-4 sm:grid-cols-3">
          {statsState === "loading" ? (
            Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-10 w-full rounded-md" />)
          ) : (
            <>
              <div>
                <p className="text-2xl font-semibold tabular-nums">{stats?.filtered7d ?? 0}</p>
                <p className="text-xs text-muted-foreground">Postings filtered before scoring (7d)</p>
              </div>
              <div>
                <p className="flex items-center gap-1.5 text-2xl font-semibold tabular-nums"><SparklesIcon className="size-5 text-muted-foreground" aria-hidden="true" />{stats?.callsAvoided ?? 0}</p>
                <p className="text-xs text-muted-foreground">≈ Gemini calls avoided</p>
              </div>
              <div>
                <p className="text-2xl font-semibold tabular-nums">{targeting.matchThreshold}%</p>
                <p className="text-xs text-muted-foreground">Auto-apply threshold</p>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* B. match threshold */}
      <Card>
        <CardContent className="grid gap-3 p-4">
          <Label htmlFor="match-threshold" className="text-sm font-medium">Match threshold: {targeting.matchThreshold}%</Label>
          <Slider
            id="match-threshold"
            min={0} max={100} step={5}
            value={[targeting.matchThreshold]}
            onValueChange={([v]) => update((t) => ({ ...t, matchThreshold: v }))}
            aria-label="Match threshold"
          />
          <p className="text-xs text-muted-foreground">Bot auto-applies only above this score.</p>
        </CardContent>
      </Card>

      {/* C. role rules editor */}
      <Card>
        <CardContent className="grid gap-3 p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Role rules</h2>
            <div className="flex gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => addRule("include")}><PlusIcon aria-hidden="true" />Include</Button>
              <Button type="button" size="sm" variant="outline" onClick={() => addRule("exclude")}><PlusIcon aria-hidden="true" />Exclude</Button>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Exclude rules are checked first. A posting must match at least one Include rule and no Exclude rule.
          </p>
          <ul className="grid gap-2">
            {targeting.roleRules.map((rule) => (
              <li key={rule.id} className="grid gap-2 rounded-md border p-2 sm:grid-cols-[1fr_auto_auto_auto_auto] sm:items-center sm:gap-2">
                <Input
                  aria-label={`Pattern for ${rule.type} rule`}
                  value={rule.pattern}
                  placeholder="keyword or regex"
                  onChange={(e) => updateRule(rule.id, { pattern: e.target.value })}
                />
                <ToggleGroup
                  type="single"
                  variant="outline"
                  size="sm"
                  value={rule.type}
                  onValueChange={(v) => v && updateRule(rule.id, { type: v })}
                  aria-label={`Rule type for ${rule.pattern || "new rule"}`}
                >
                  <ToggleGroupItem value="include">Include</ToggleGroupItem>
                  <ToggleGroupItem value="exclude">Exclude</ToggleGroupItem>
                </ToggleGroup>
                <Select value={rule.seniority || "any"} onValueChange={(v) => updateRule(rule.id, { seniority: v === "any" ? undefined : v })}>
                  <SelectTrigger size="sm" aria-label="Seniority filter" className="w-28"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {SENIORITY_OPTIONS.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Switch
                  checked={rule.enabled}
                  onCheckedChange={(v) => updateRule(rule.id, { enabled: v })}
                  aria-label={`Rule ${rule.pattern || "new"} enabled`}
                />
                <Button type="button" variant="ghost" size="icon-sm" aria-label="Delete rule" onClick={() => deleteRule(rule.id)}>
                  <Trash2Icon aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>

          {/* live preview */}
          <div className="grid gap-2 rounded-md border bg-muted/30 p-3">
            <Label htmlFor="rule-preview" className="text-xs font-medium">Live preview — paste a job title</Label>
            <Input
              id="rule-preview"
              value={previewTitle}
              placeholder='e.g. "Senior Staff Engineer, Platform"'
              onChange={(e) => setPreviewTitle(e.target.value)}
            />
            {preview && (
              <p className="text-sm" role="status">
                {preview.pass ? (
                  <span className="text-green-700 dark:text-green-400">passes the rules{preview.rule ? <> — matched include rule <code className="rounded bg-muted px-1">{preview.rule.pattern}</code></> : null}</span>
                ) : (
                  <span className="text-red-700 dark:text-red-400">
                    dropped{preview.rule ? <> — exclude rule <code className="rounded bg-muted px-1">{preview.rule.pattern}</code></> : ` — ${preview.reason}`}
                  </span>
                )}
              </p>
            )}
          </div>
        </CardContent>
      </Card>

      {/* D. experience cap */}
      <Card>
        <CardContent className="grid gap-2 p-4">
          <Label htmlFor="experience-cap" className="text-sm font-medium">Experience cap</Label>
          <div className="flex items-center gap-2">
            <Input
              id="experience-cap"
              type="number"
              min={0} max={30} step={1}
              className="w-24"
              value={targeting.experienceMaxYears ?? ""}
              placeholder="none"
              onChange={(e) => {
                const v = e.target.value === "" ? null : Number(e.target.value);
                update((t) => ({ ...t, experienceMaxYears: v == null || Number.isNaN(v) ? null : v }));
              }}
            />
            <span className="text-sm text-muted-foreground">years</span>
          </div>
          <p className="text-xs text-muted-foreground">Ignore postings requiring more than N years. Parsed from the JD text before scoring — no API call.</p>
        </CardContent>
      </Card>

      {/* E. hard gates */}
      <HardGates targeting={targeting} update={update} />

      {/* F. resume + saved answers */}
      <SavedAnswers targeting={targeting} update={update} resumes={resumes} />
    </div>
  );
}

function HardGates({ targeting, update }) {
  const g = targeting.hardGates;
  const [tagDraft, setTagDraft] = useState("");
  const addTag = () => {
    const v = tagDraft.trim();
    if (!v || g.locations.some((l) => l.toLowerCase() === v.toLowerCase())) return;
    update((t) => ({ ...t, hardGates: { ...t.hardGates, locations: [...t.hardGates.locations, v] } }));
    setTagDraft("");
  };
  return (
    <Card>
      <CardContent className="grid gap-4 p-4">
        <h2 className="text-sm font-semibold">Hard gates</h2>
        <div className="grid gap-2">
          <Label htmlFor="gate-locations" className="text-xs font-medium">Only these locations (empty = anywhere)</Label>
          <div className="flex flex-wrap items-center gap-1.5">
            {g.locations.map((loc) => (
              <Badge key={loc} variant="secondary" className="gap-1 pr-1">
                {loc}
                <button
                  type="button"
                  aria-label={`Remove ${loc}`}
                  className="rounded-full p-0.5 hover:bg-foreground/10"
                  onClick={() => update((t) => ({ ...t, hardGates: { ...t.hardGates, locations: t.hardGates.locations.filter((l) => l !== loc) } }))}
                ><XIcon className="size-3" aria-hidden="true" /></button>
              </Badge>
            ))}
            <Input
              id="gate-locations"
              className="h-7 w-40 text-xs"
              value={tagDraft}
              placeholder="Add a location…"
              onChange={(e) => setTagDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addTag(); } }}
              onBlur={addTag}
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-6">
          <label className="flex items-center gap-2 text-sm">
            <Switch
              checked={g.remoteOnly}
              onCheckedChange={(v) => update((t) => ({ ...t, hardGates: { ...t.hardGates, remoteOnly: v } }))}
              aria-label="Remote only"
            />
            Remote only
          </label>
          <label className="flex items-center gap-2 text-sm">
            <Switch
              checked={g.visaRequired}
              onCheckedChange={(v) => update((t) => ({ ...t, hardGates: { ...t.hardGates, visaRequired: v } }))}
              aria-label="Visa sponsorship required"
            />
            Visa sponsorship required
          </label>
        </div>
        <div className="grid gap-1.5">
          <Label className="text-xs font-medium">Company stages</Label>
          <ToggleGroup
            type="multiple"
            variant="outline"
            size="sm"
            value={g.companyStages}
            onValueChange={(v) => update((t) => ({ ...t, hardGates: { ...t.hardGates, companyStages: v } }))}
            aria-label="Company stages"
          >
            {["seed", "series a-c", "growth", "public", "acquired"].map((s) => (
              <ToggleGroupItem key={s} value={s} className="capitalize">{s}</ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="gate-salary" className="text-xs font-medium">Minimum salary (USD, optional)</Label>
          <Input
            id="gate-salary"
            type="number"
            min={0} step={5000}
            className="w-40"
            value={g.minSalary ?? ""}
            placeholder="none"
            onChange={(e) => {
              const v = e.target.value === "" ? null : Number(e.target.value);
              update((t) => ({ ...t, hardGates: { ...t.hardGates, minSalary: v == null || Number.isNaN(v) ? null : v } }));
            }}
          />
        </div>
      </CardContent>
    </Card>
  );
}

function SavedAnswers({ targeting, update, resumes }) {
  const setAnswers = (fn) => update((t) => ({ ...t, savedAnswers: fn(t.savedAnswers) }));
  const [draftPattern, setDraftPattern] = useState("");
  const [draftAnswer, setDraftAnswer] = useState("");
  const add = () => {
    const q = draftPattern.trim();
    if (!q) return;
    setAnswers((rows) => [...rows, { id: `a_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`, questionPattern: q, answer: draftAnswer.trim() }]);
    setDraftPattern(""); setDraftAnswer("");
  };
  return (
    <Card>
      <CardContent className="grid gap-4 p-4">
        <div className="grid gap-1">
          <h2 className="text-sm font-semibold">Resume &amp; saved answers</h2>
          <p className="text-xs text-muted-foreground">
            These answers are what the bot types into application forms, matched case-insensitively against each question.
          </p>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="resume-variant" className="text-xs font-medium">Resume variant</Label>
          <Select value={targeting.resumeVariant || "default"} onValueChange={(v) => update((t) => ({ ...t, resumeVariant: v === "default" ? "" : v }))}>
            <SelectTrigger id="resume-variant" className="w-72"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="default">Default (repo resume.pdf)</SelectItem>
              {resumes.map((r) => <SelectItem key={r.id} value={r.id}>{r.label || r.fileName}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <ul className="grid gap-2">
          {targeting.savedAnswers.map((row) => (
            <li key={row.id} className="grid gap-2 rounded-md border p-2">
              <div className="flex items-center gap-2">
                <Input
                  aria-label="Question pattern"
                  className="font-medium"
                  value={row.questionPattern}
                  placeholder="question pattern"
                  onChange={(e) => setAnswers((rows) => rows.map((r) => (r.id === row.id ? { ...r, questionPattern: e.target.value } : r)))}
                />
                <Button
                  type="button" variant="ghost" size="icon-sm" aria-label="Delete answer"
                  onClick={() => setAnswers((rows) => rows.filter((r) => r.id !== row.id))}
                ><Trash2Icon aria-hidden="true" /></Button>
              </div>
              <Textarea
                aria-label="Answer"
                className="min-h-16 text-sm"
                value={row.answer}
                placeholder="Your answer — exactly what should be typed into the form"
                onChange={(e) => setAnswers((rows) => rows.map((r) => (r.id === row.id ? { ...r, answer: e.target.value } : r)))}
              />
            </li>
          ))}
        </ul>
        <div className="grid gap-2 rounded-md border border-dashed p-2">
          <Input
            aria-label="New question pattern"
            value={draftPattern}
            placeholder="Question, e.g. Are you authorized to work in the US?"
            onChange={(e) => setDraftPattern(e.target.value)}
          />
          <Textarea
            aria-label="New answer"
            className="min-h-16 text-sm"
            value={draftAnswer}
            placeholder="Answer — exactly what should be typed into the form"
            onChange={(e) => setDraftAnswer(e.target.value)}
          />
          <div><Button type="button" size="sm" variant="outline" disabled={!draftPattern.trim()} onClick={add}><PlusIcon aria-hidden="true" />Add answer</Button></div>
        </div>
      </CardContent>
    </Card>
  );
}

/** ------------------------------------------------------------------ Links */
function Links() {
  const [state, setState] = useState({ status: "loading", links: [], error: null });
  const [form, setForm] = useState({ url: "", company: "", role: "", note: "" });
  const [adding, setAdding] = useState(false);
  const [applyingId, setApplyingId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [applications, setApplications] = useState([]);

  const load = useCallback(async () => {
    try {
      const [lr, ar] = await Promise.all([
        fetch("api/links", { cache: "no-store" }),
        fetch("api/applied", { cache: "no-store" }),
      ]);
      const lb = await lr.json().catch(() => null);
      if (!lr.ok) throw new Error(lb?.error || `HTTP ${lr.status}`);
      const ab = ar.ok ? await ar.json().catch(() => null) : null;
      setState({ status: "ready", links: lb.links || [], error: null });
      setApplications(ab?.applications || []);
    } catch (err) {
      setState({ status: "error", links: [], error: err.message });
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  // While a link is applying, poll so the status badge moves visibly.
  useEffect(() => {
    if (state.links.every((l) => l.status !== "applying")) return;
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  }, [state.links, load]);

  const add = async (e) => {
    e.preventDefault();
    if (adding) return;
    setAdding(true);
    try {
      const r = await fetch("api/links", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(form),
      });
      const body = await r.json().catch(() => null);
      if (!r.ok) { toast.error(body?.error || `Could not add the link (${r.status}).`); return; }
      toast.success("Link queued — the bot applies to it on the next 15-minute run.");
      setForm({ url: "", company: "", role: "", note: "" });
      await load();
    } catch {
      toast.error("Could not reach the links API.");
    } finally {
      setAdding(false);
    }
  };

  const applyNow = async (link) => {
    if (applyingId) return;
    setApplyingId(link.id);
    try {
      const r = await fetch(`api/links/${encodeURIComponent(link.id)}/apply-now`, { method: "POST" });
      const body = await r.json().catch(() => null);
      if (!r.ok) { toast.error(body?.error || `Could not dispatch (${r.status}).`); return; }
      toast.success("Run dispatched — this link applies within a couple of minutes.");
      // Optimistic: flip the badge now, confirm on the next poll.
      setState((s) => ({ ...s, links: s.links.map((l) => (l.id === link.id ? { ...l, status: "applying" } : l)) }));
    } catch {
      toast.error("Could not reach the apply-now API.");
    } finally {
      setApplyingId(null);
    }
  };

  const remove = async (link) => {
    try {
      const r = await fetch(`api/links?id=${encodeURIComponent(link.id)}`, { method: "DELETE" });
      if (!r.ok) { toast.error(`Could not delete (${r.status}).`); return; }
      toast.success("Link deleted.");
      await load();
    } catch {
      toast.error("Could not reach the links API.");
    }
  };

  const appById = (id) => applications.find((a) => a.id === id) || null;

  return (
    <div className="grid gap-4">
      <Card>
        <CardContent className="grid gap-3 p-4">
          <p className="text-sm text-muted-foreground">
            Paste any job URL. The bot will apply to it directly on the next 15-minute run, bypassing scrape + score
            filtering. It still uses your saved answers and resume.
          </p>
          <form className="grid gap-2 sm:grid-cols-[1fr_auto]" onSubmit={add}>
            <div className="grid gap-2 sm:grid-cols-3">
              <Input
                required
                type="url"
                aria-label="Job URL"
                placeholder="Job URL (required)"
                value={form.url}
                onChange={(e) => setForm((f) => ({ ...f, url: e.target.value }))}
              />
              <Input aria-label="Company (optional)" placeholder="Company (optional)" value={form.company} onChange={(e) => setForm((f) => ({ ...f, company: e.target.value }))} />
              <Input aria-label="Role (optional)" placeholder="Role (optional)" value={form.role} onChange={(e) => setForm((f) => ({ ...f, role: e.target.value }))} />
            </div>
            <Button type="submit" disabled={adding || !form.url.trim()}><Link2Icon aria-hidden="true" />Add link</Button>
          </form>
          <Input aria-label="Note (optional)" placeholder="Note (optional) — anything future-you should know" value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />
          <p className="text-xs text-muted-foreground">Greenhouse, Lever and Ashby forms can be filled end to end; LinkedIn and Workday stay out of reach.</p>
        </CardContent>
      </Card>

      {state.status === "loading" && <Skeleton className="h-24 w-full rounded-xl" />}
      {state.status === "error" && (
        <Card><CardContent className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
          <CircleAlertIcon className="size-4 text-red-600" aria-hidden="true" />{state.error}
        </CardContent></Card>
      )}
      {state.status === "ready" && !state.links.length && (
        <Card><CardContent className="p-6 text-center text-sm text-muted-foreground">No links yet — paste one above.</CardContent></Card>
      )}
      {state.links.map((link) => {
        const app = link.resultApplicationId ? appById(link.resultApplicationId) : null;
        return (
          <Card key={link.id}>
            <CardContent className="grid gap-2 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" className={`text-xs font-normal ${LINK_STATUS_TONE[link.status] || ""}`}>{link.status}</Badge>
                <a href={link.url} target="_blank" rel="noopener noreferrer" className="min-w-0 break-all text-sm underline underline-offset-4">
                  {link.url}<ExternalLinkIcon className="inline size-3.5" aria-hidden="true" />
                </a>
              </div>
              <p className="text-sm text-muted-foreground">
                {[link.company, link.role].filter(Boolean).join(" · ") || "no company/role given"}
                {link.note ? <> — {link.note}</> : null}
              </p>
              <p className="text-xs text-muted-foreground">
                added {link.addedAt ? new Date(link.addedAt).toLocaleString() : "—"}
                {" · "}last attempt {link.lastAttemptAt ? new Date(link.lastAttemptAt).toLocaleString() : "never"}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" disabled={applyingId != null || link.status === "applying"} onClick={() => applyNow(link)}>
                  Apply now
                </Button>
                {app ? (
                  <Button type="button" size="sm" variant="ghost" onClick={() => setDetail(app)}>View application</Button>
                ) : null}
                <Button type="button" size="sm" variant="ghost" className="text-red-600" onClick={() => remove(link)}>Delete</Button>
              </div>
              {link.status === "needs-answer" && app?.questions?.length ? (
                <AnswerForm item={app} onSaved={load} />
              ) : null}
            </CardContent>
          </Card>
        );
      })}

      <ApplicationDetail item={detail} onClose={() => setDetail(null)} />
    </div>
  );
}

/** ------------------------------------------------------------------ page */
function TargetingPage() {
  const [targeting, setTargeting] = useState(null);
  const [stats, setStats] = useState(null);
  const [statsState, setStatsState] = useState("loading");
  const [resumes, setResumes] = useState([]);
  const [loadError, setLoadError] = useState(null);
  const saveRef = useRef(null);
  const dirtyRef = useRef(false);
  const [pendingSave, setPendingSave] = useState(false); // false | "pending" | "failed"

  useEffect(() => {
    Promise.all([
      fetch("api/targeting", { cache: "no-store" }).then(async (r) => {
        const body = await r.json().catch(() => null);
        if (!r.ok) throw new Error(body?.error || `HTTP ${r.status}`);
        return body.targeting;
      }),
      fetch("api/targeting/stats", { cache: "no-store" }).then(async (r) => {
        const body = await r.json().catch(() => null);
        if (!r.ok) throw new Error(body?.error || `HTTP ${r.status}`);
        setStats(body.stats); setStatsState("ready");
      }),
      fetch("api/resumes", { cache: "no-store" }).then(async (r) => {
        if (!r.ok) return;
        const body = await r.json().catch(() => null);
        setResumes(body?.resumes || []);
      }),
    ]).then(([t]) => { setTargeting(seeded(t)); })
      .catch((err) => setLoadError(err.message));
  }, []);

  // Autosave: debounce every change, toast "Saved.", surface pending/failed.
  const scheduleSave = useCallback((next) => {
    dirtyRef.current = true;
    setPendingSave("pending");
    clearTimeout(saveRef.current);
    saveRef.current = setTimeout(async () => {
      try {
        const r = await fetch("api/targeting", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ targeting: next }),
        });
        const body = await r.json().catch(() => null);
        if (!r.ok) throw new Error(body?.error || `HTTP ${r.status}`);
        dirtyRef.current = false;
        setPendingSave(false);
        toast.success("Saved.");
      } catch (err) {
        setPendingSave("failed");
        toast.error(`Could not save targeting (${err.message}).`);
      }
    }, 800);
  }, []);

  const updateTargeting = useCallback((fn) => {
    setTargeting((prev) => {
      const next = typeof fn === "function" ? fn(prev) : fn;
      scheduleSave(next);
      return next;
    });
  }, [scheduleSave]);

  return (
    <>
      <SiteHeader active="targeting" country={null} counter={false} />
      <div className={CONTAINER}>
        <div className="mx-auto max-w-3xl pt-6 pb-4 sm:pt-10 md:pt-14">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h1 id="content" tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none sm:text-3xl">Targeting</h1>
              <p className="mt-2 text-base text-muted-foreground sm:text-lg">
                The rules the 15-minute runner obeys before it ever scores a posting.
              </p>
            </div>
            {pendingSave === "pending" && <Badge variant="secondary" className="mt-2 shrink-0">unsaved changes…</Badge>}
            {pendingSave === "failed" && (
              <Badge variant="outline" className="mt-2 shrink-0 text-red-700 dark:text-red-400">
                <CircleAlertIcon className="size-3" aria-hidden="true" />save failed — retry by editing again
              </Badge>
            )}
          </div>

          {loadError ? (
            <Card className="mt-6"><CardContent className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
              <GlobeIcon className="size-4" aria-hidden="true" />{loadError}
            </CardContent></Card>
          ) : !targeting ? (
            <div className="mt-6 grid gap-4">
              <Skeleton className="h-20 w-full rounded-xl" />
              <Skeleton className="h-40 w-full rounded-xl" />
              <Skeleton className="h-60 w-full rounded-xl" />
            </div>
          ) : (
            <Tabs defaultValue={new URLSearchParams(window.location.search).get("tab") === "links" ? "links" : "rules"} className="mt-6">
              <TabsList>
                <TabsTrigger value="rules">Rules</TabsTrigger>
                <TabsTrigger value="links">Links</TabsTrigger>
              </TabsList>
              <TabsContent value="rules" className="mt-4">
                <Rules targeting={targeting} setTargeting={updateTargeting} stats={stats} statsState={statsState} resumes={resumes} />
              </TabsContent>
              <TabsContent value="links" className="mt-4">
                <Links />
              </TabsContent>
            </Tabs>
          )}
        </div>
      </div>
      <SiteFooter />
    </>
  );
}

mount(TargetingPage);
