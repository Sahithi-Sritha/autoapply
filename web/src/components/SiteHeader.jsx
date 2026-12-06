// The site header: one sticky row on every page.
//
// <SiteHeader active="jobs" | "investors" | "applied" | "about" | null  country="US" | "IN" | null  account={true}  counter={true} />
//   active:  which nav item is the current page (marked aria-current="page").
//   country: the country whose list this page shows (the jobs pages), or null on pages
//            that are not a country's list; the switcher then shows the remembered
//            choice (lib/country.js) and choosing goes to that country's list.
//   account: the account button (Google sign-in, or the signed-in menu). On by default.
//            Showing it is what makes a page ask the server who the visitor is
//            (lib/auth.js), so a page that must not ask passes account={false}.
//   counter: the live total of job clicks. On by default; About shows it in its lead
//            instead, so passes counter={false}.
//
// Left: the logo (to the visitor's country list), the country switcher, and Jobs /
// Investors / Applied / About. Right: the job-click counter (from sm up; a phone's
// row has no room for it), Feedback, the theme toggle and the account. Under md
// the four links fold into a menu at the right end and the switcher shortens to "US";
// below 380 px the logo drops its wordmark, so the row never scrolls the page sideways.
import { useState } from "react";
import { CompassIcon, FileCheck2Icon, LogInIcon, LogOutIcon, MenuIcon, Settings2Icon } from "lucide-react";
import { cn } from "cn";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Separator } from "@/components/ui/separator";
import { CONTAINER } from "@/lib/layout.js";
import { COUNTRIES, chosenCountry } from "@/lib/country.js";
import { AccountSlot, EmailSignIn } from "./Account.jsx";
import { ApplySettingsDialog } from "./ApplySettings.jsx";
import { NotificationsSlot } from "./Notifications.jsx";
import { CountrySwitcher } from "./Country.jsx";
import { Counter, Feedback, RefreshSite, ThemeToggle } from "./HeaderExtras.jsx";
import { openSignIn, signOut, useAuth } from "@/lib/auth.js";

/** The list a visitor means by "Jobs": this page's country, else the one they chose. */
function listHref(country) {
  const code = country || chosenCountry() || "US";
  return (COUNTRIES.find((c) => c.code === code) || COUNTRIES[0]).href;
}

function MobileAccountSection() {
  const { enabled, account, configError } = useAuth();
  const [settingsOpen, setSettingsOpen] = useState(false);

  if (account) {
    const initial = (account.name || account.email || "?").trim().charAt(0).toUpperCase();
    return (
      <div className="mt-2 border-t pt-3">
        <div className="flex items-center gap-3 px-2 pb-2">
          <Avatar className="size-9">
            {account.picture ? <AvatarImage src={account.picture} alt="" referrerPolicy="no-referrer" /> : null}
            <AvatarFallback className="text-xs font-medium text-foreground">{initial}</AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-foreground">{account.name || "Signed in"}</p>
            <p className="truncate text-xs text-muted-foreground">{account.email}</p>
          </div>
        </div>
        <div className="space-y-1">
          <SheetClose asChild>
            <Button asChild variant="ghost" className="h-11 w-full justify-start">
              <a href="applied.html"><FileCheck2Icon aria-hidden="true" />Applied jobs</a>
            </Button>
          </SheetClose>
          <Button type="button" variant="ghost" className="h-11 w-full justify-start" onClick={() => setSettingsOpen(true)}>
            <Settings2Icon aria-hidden="true" />Auto-apply settings
          </Button>
          <Button type="button" variant="ghost" className="h-11 w-full justify-start" onClick={signOut}>
            <LogOutIcon aria-hidden="true" />Sign out
          </Button>
        </div>
        <ApplySettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
      </div>
    );
  }

  if (enabled) {
    return (
      <div className="mt-2 border-t space-y-2 px-2 pt-3">
        <EmailSignIn className="flex-col gap-2" />
      </div>
    );
  }

  if (configError) {
    return (
      <div className="mt-2 border-t pt-3">
        <SheetClose asChild>
          <Button type="button" variant="outline" className="h-11 w-full justify-start" onClick={openSignIn}>
            <LogInIcon aria-hidden="true" />Sign in
          </Button>
        </SheetClose>
      </div>
    );
  }

  return null;
}

export default function SiteHeader({ active = null, country = null, account = true, counter = true }) {
  const jobs = listHref(country);
  const nav = [
    { key: "jobs", href: jobs, label: "Jobs" },
    { key: "home-feed", href: "home-feed", label: "Home Feed" },
    { key: "targeting", href: "targeting", label: "Targeting" },
    { key: "pipeline", href: "pipeline", label: "Pipeline" },
    { key: "audit", href: "audit", label: "Audit" },
    { key: "about", href: "about.html", label: "About" },
  ];
  const current = (key) => (key === active ? "page" : undefined);

  return (
    <header data-slot="site-header"
      className="sticky top-0 z-40 h-(--header-height) shrink-0 border-b bg-background">
      <div className={cn(CONTAINER, "flex h-full items-center gap-1")} data-active={active || undefined} data-country={country || undefined}>
        {/* Below 380 px (a 360 px Android phone, a 375 px iPhone mini) the row cannot
            hold the wordmark beside India, Feedback, theme, account and Menu without
            pushing the page sideways, so the compass stands alone there; the words
            stay as the link's name. */}
        <a href={jobs} className="-ml-1 mr-0.5 flex shrink-0 items-center gap-2 rounded-md px-1 py-1 text-sm font-semibold whitespace-nowrap outline-none focus-visible:ring-3 focus-visible:ring-ring sm:mr-1">
          <CompassIcon className="size-5" aria-hidden="true" />
          <span className="max-[379px]:sr-only">Find Jobs</span>
        </a>
        <Separator orientation="vertical" className="mx-0.5 data-vertical:h-5 data-vertical:self-center md:mx-1" />
        <CountrySwitcher country={country} />

        <nav aria-label="Site" className="ml-1 hidden items-center gap-0.5 lg:ml-2 lg:flex">
          {nav.map((n) => (
            <Button key={n.key} asChild variant="ghost" size="sm"
              className="px-2.5 text-muted-foreground aria-[current=page]:bg-muted aria-[current=page]:text-foreground">
              <a href={n.href} aria-current={current(n.key)}>{n.label}</a>
            </Button>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-0.5 sm:gap-1">
          {counter ? <Counter className="mr-2 hidden xl:inline-flex" /> : null}
          <RefreshSite className="hidden lg:inline-flex" />
          <Feedback />
          <ThemeToggle />
          {account ? (
            <>
              <NotificationsSlot />
              {/* Admin lives behind the gear, not in the nav: an operator page. */}
              <Button asChild variant="ghost" size="icon-sm" aria-label="Admin settings">
                <a href="admin"><Settings2Icon aria-hidden="true" /></a>
              </Button>
              <AccountSlot />
            </>
          ) : null}
          <Sheet>
            <SheetTrigger asChild>
              <Button type="button" variant="ghost" size="icon-sm" className="lg:hidden" aria-label="Menu">
                <MenuIcon />
              </Button>
            </SheetTrigger>
            <SheetContent side="right" className="w-[min(20rem,calc(100vw-2.5rem))] gap-0 p-0 pb-[env(safe-area-inset-bottom,0px)]">
              <SheetHeader className="border-b px-4 py-3.5 pr-12">
                <SheetTitle className="text-base font-semibold">Menu</SheetTitle>
              </SheetHeader>
              <nav aria-label="Mobile" className="flex-1 space-y-1 overflow-y-auto p-3">
                {nav.map((n) => (
                  <SheetClose key={n.key} asChild>
                    <Button asChild variant="ghost" className="h-11 w-full justify-start text-left text-muted-foreground aria-[current=page]:bg-muted aria-[current=page]:font-medium aria-[current=page]:text-foreground">
                      <a href={n.href} aria-current={current(n.key)}>{n.label}</a>
                    </Button>
                  </SheetClose>
                ))}
                <Separator className="my-2" />
                <CountrySwitcher country={country} fullName className="h-11 w-full justify-start px-3" />
                <RefreshSite inMenu className="mt-1" />
                {account ? <MobileAccountSection /> : null}
              </nav>
            </SheetContent>
          </Sheet>
        </div>
      </div>
    </header>
  );
}
