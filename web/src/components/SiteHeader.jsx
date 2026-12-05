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
import { useEffect, useRef, useState } from "react";
import { CompassIcon, MenuIcon, XIcon, GlobeIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetTrigger,
  SheetClose,
} from "@/components/ui/sheet";
import { Separator } from "@/components/ui/separator";
import { CONTAINER } from "@/lib/layout.js";
import { COUNTRIES, chosenCountry } from "@/lib/country.js";
import { AccountSlot } from "./Account.jsx";
import { NotificationsSlot } from "./Notifications.jsx";
import { CountrySwitcher } from "./Country.jsx";
import { Counter, Feedback, ThemeToggle, Tip } from "./HeaderExtras.jsx";
import { useAuth } from "@/lib/auth.js";
import { GoogleButton } from "./Account.jsx";

/** The list a visitor means by "Jobs": this page's country, else the one they chose. */
function listHref(country) {
  const code = country || chosenCountry() || "US";
  return (COUNTRIES.find((c) => c.code === code) || COUNTRIES[0]).href;
}

export default function SiteHeader({ active = null, country = null, account = true, counter = true }) {
  const { enabled, account: userAccount } = useAuth();
  const jobs = listHref(country);
  const nav = [
    { key: "jobs", href: jobs, label: "Jobs" },
    { key: "in", href: "in.html", label: "India Jobs" },
    { key: "investors", href: "firms.html", label: "Investors" },
    { key: "applied", href: "applied.html", label: "Applied" },
    { key: "about", href: "about.html", label: "About" },
    { key: "admin", href: "admin.html", label: "Admin" },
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
        <a href={jobs} className="-ml-1 mr-1 flex shrink-0 items-center gap-2 rounded-md px-1 py-1 text-sm font-semibold whitespace-nowrap outline-none focus-visible:ring-3 focus-visible:ring-ring">
          <CompassIcon className="size-5" aria-hidden="true" />
          <span className="max-[379px]:sr-only">Find Jobs</span>
        </a>
        <Separator orientation="vertical" className="mx-0.5 data-vertical:h-5 data-vertical:self-center md:mx-1" />
        <CountrySwitcher country={country} />

        <nav aria-label="Site" className="ml-2 hidden items-center gap-0.5 md:flex">
          {nav.map((n) => (
            <Button key={n.key} asChild variant="ghost" size="sm"
              className="text-muted-foreground aria-[current=page]:bg-muted aria-[current=page]:text-foreground">
              <a href={n.href} aria-current={current(n.key)}>{n.label}</a>
            </Button>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-1">
          {counter ? <Counter className="mr-2 hidden sm:inline-flex" /> : null}
          <Feedback />
          <ThemeToggle />
          {account ? <><NotificationsSlot /><AccountSlot /></> : null}
          <Sheet>
            <SheetTrigger asChild>
              <Button type="button" variant="ghost" size="icon-sm" className="md:hidden" aria-label="Menu">
                <MenuIcon />
              </Button>
            </SheetTrigger>
            <SheetContent side="right" className="w-72 p-0">
              <div className="flex h-full flex-col">
                <div className="flex items-center justify-between border-b p-4">
                  <h3 className="text-lg font-semibold">Menu</h3>
                  <SheetClose asChild>
                    <Button type="button" variant="ghost" size="icon-sm" aria-label="Close menu">
                      <XIcon />
                    </Button>
                  </SheetClose>
                </div>
                <nav aria-label="Mobile" className="flex-1 overflow-y-auto p-4 space-y-2">
                  {nav.map((n) => (
                    <Button key={n.key} asChild variant="ghost" className={cn(
                      "w-full justify-start text-left",
                      n.key === active && "bg-muted font-medium"
                    )}>
                      <a href={n.href} aria-current={current(n.key)}>{n.label}</a>
                    </Button>
                  ))}
                  <Separator className="my-2" />
                  <CountrySwitcher country={country} className="w-full justify-start" />
                  {enabled && !userAccount && (
                    <div className="pt-2 border-t">
                      <GoogleButton
                        className="w-full"
                        options={{ type: "standard", text: "signin_with", shape: "pill", size: "large" }}
                      />
                    </div>
                  )}
                </nav>
              </div>
            </SheetContent>
          </Sheet>
        </div>
      </div>
    </header>
  );
}
