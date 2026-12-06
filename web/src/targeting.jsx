// targeting.html: the owner's standing rules. The controls land with the runner
// wiring; the contract (GET/PUT /api/targeting) is already live behind this page.
import { mount } from "./boot.jsx";
import { useEffect, useState } from "react";
import SiteHeader from "./components/SiteHeader.jsx";
import SiteFooter from "./components/SiteFooter.jsx";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { CONTAINER } from "./lib/layout.js";
import "../../shared/targeting.js";

function Targeting() {
  const [state, setState] = useState({ status: "loading", targeting: null, error: null });
  useEffect(() => {
    fetch("api/targeting", { cache: "no-store" })
      .then(async (r) => {
        const body = await r.json().catch(() => null);
        if (!r.ok) throw new Error(body?.error || `HTTP ${r.status}`);
        setState({ status: "ready", targeting: body.targeting, error: null });
      })
      .catch((err) => setState({ status: "error", targeting: null, error: err.message }));
  }, []);
  const t = state.targeting;
  return (
    <>
      <SiteHeader active="targeting" country={null} counter={false} />
      <div className={CONTAINER}>
        <div className="mx-auto max-w-3xl pt-6 pb-4 sm:pt-10 md:pt-14">
          <h1 id="content" tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none sm:text-3xl">Targeting</h1>
          <p className="mt-2 text-base text-muted-foreground sm:text-lg">
            The rules the 15-minute runner obeys before it ever scores a posting.
          </p>
          {state.status === "loading" && <Skeleton className="mt-8 h-40 w-full rounded-xl" />}
          {state.status === "error" && <p className="mt-8 text-sm text-muted-foreground">{state.error}</p>}
          {state.status === "ready" && t && (
            <Card className="mt-6">
              <CardContent className="grid gap-2 p-4 text-sm text-muted-foreground">
                <p>Score threshold: <span className="font-medium text-foreground">{t.matchThreshold}%</span></p>
                <p>Role rules configured: <span className="font-medium text-foreground">{t.roleRules.length}</span></p>
                <p>Experience ceiling: <span className="font-medium text-foreground">{t.experienceMaxYears == null ? "none" : `${t.experienceMaxYears} years`}</span></p>
                <p>Saved answers: <span className="font-medium text-foreground">{t.savedAnswers.length}</span></p>
                <p className="mt-2 text-xs">The full controls for these rules are being built — the API behind this page (GET/PUT /api/targeting) is live, and the runner already obeys them.</p>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
      <SiteFooter />
    </>
  );
}

mount(Targeting);
