// The sign-in dialog: an email magic link through Supabase, the account menu in the
// header, and the popup that asks for sign-in before a resume upload.
import { useEffect, useRef, useState } from "react";
import { FileCheck2Icon, LogInIcon, LogOutIcon, MailIcon, Settings2Icon, XIcon } from "lucide-react";
import { cn } from "cn";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { closeResumeSignIn, openSignIn, signInWithEmail, signInWithGoogle, signOut, useAuth } from "../lib/auth.js";
import { Tip } from "./HeaderExtras.jsx";
import { ApplySettingsDialog } from "./ApplySettings.jsx";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The email form: type the address, Supabase mails a sign-in link, clicking it
 * returns to this page signed in. The header uses the compact one-row variant.
 */
export function EmailSignIn({ className = "", compact = false, quiet = false, fallback = null }) {
  const { enabled, configError } = useAuth();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const off = "auth-off text-sm text-muted-foreground";

  if (!enabled) {
    if (quiet) return fallback;
    return <div className={className}><p className={off}>{configError || "Sign-in isn't set up on this server yet."}</p></div>;
  }

  const send = async (e) => {
    e?.preventDefault();
    if (!EMAIL_RE.test(email.trim()) || busy) return;
    setBusy(true);
    setFailed("");
    try {
      await signInWithEmail(email);
      setSent(true);
    } catch (err) {
      setFailed(err.message || "The sign-in email could not be sent.");
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <div className={cn(className, "flex flex-col gap-2")}>
        <p className="text-sm leading-relaxed text-foreground">
          Check <span className="font-medium">{email.trim()}</span> for a sign-in link and click it. This tab turns signed-in
          on its own when you come back.
        </p>
        <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => setSent(false)}>
          Use a different email
        </Button>
      </div>
    );
  }

  return (
    <form className={cn(className, "flex flex-col gap-3")} onSubmit={send}>
      <div className={cn("flex gap-2", compact ? "items-center" : "flex-col sm:flex-row")}>
        <Input
          type="email"
          name="email"
          className="flex-1"
          placeholder="you@example.com"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          aria-label="Email address"
        />
        <Button type="submit" size={compact ? "sm" : "default"} className="gap-1.5 whitespace-nowrap" disabled={busy || !EMAIL_RE.test(email.trim())}>
          <MailIcon aria-hidden="true" className="size-4" />
          {busy ? "Sending…" : "Send sign-in link"}
        </Button>
      </div>
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        <span className="h-px flex-1 bg-border" aria-hidden="true" />
        or
        <span className="h-px flex-1 bg-border" aria-hidden="true" />
      </div>
      <Button type="button" variant="outline" className="justify-center gap-2"
        onClick={() => { setBusy(true); signInWithGoogle().finally(() => setBusy(false)); }}>
        <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4">
          <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1Z" />
          <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.65l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23Z" />
          <path fill="#FBBC05" d="M5.84 14.11a6.6 6.6 0 0 1 0-4.22V7.05H2.18a11 11 0 0 0 0 9.9l3.66-2.84Z" />
          <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.05l3.66 2.84c.87-2.6 3.3-4.51 6.16-4.51Z" />
        </svg>
        Continue with Google
      </Button>
      {failed ? <p className={off} role="alert">{failed}</p> : null}
    </form>
  );
}

/** The signed-in face: the account's picture, or its initial when there is none or it will not load. */
function Face({ account, className }) {
  const initial = (account.name || account.email || "?").trim().charAt(0).toUpperCase();
  return (
    <Avatar className={className}>
      {account.picture ? <AvatarImage src={account.picture} alt="" referrerPolicy="no-referrer" /> : null}
      <AvatarFallback className="text-xs font-medium text-foreground">{initial}</AvatarFallback>
    </Avatar>
  );
}

/**
 * The header's #account-slot. Signed out: a "Sign in" button that opens the dialog
 * with the email form. Signed in: the face, opening a menu with the account, Applied
 * jobs and Sign out. Without sign-in on this server (a static host), nothing.
 */
export function AccountSlot() {
  const { enabled, account, configError } = useAuth();
  const fallbackBtn = (
    <Button type="button" variant="outline" size="sm" className="account-signin-fallback h-8 gap-1.5 px-2.5"
      aria-label="Sign in" onClick={openSignIn}>
      <LogInIcon aria-hidden="true" className="size-3.5" />
      <span className="hidden lg:inline">Sign in</span>
    </Button>
  );

  let body = null;
  if (enabled && !account) {
    body = (
      <Button type="button" variant="outline" size="sm" className="account-signin h-8 gap-1.5 px-2.5"
        aria-label="Sign in" onClick={openSignIn}>
        <LogInIcon aria-hidden="true" className="size-3.5" />
        <span className="hidden lg:inline">Sign in</span>
      </Button>
    );
  } else if (!enabled && configError && !account) {
    body = fallbackBtn;
  } else if (enabled && account) {
    body = (
      <DropdownMenu>
        <Tip label={account.email}>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-sm" className="account-face rounded-full" aria-label={`Account: ${account.email}`}>
              <Face account={account} className="size-7" />
            </Button>
          </DropdownMenuTrigger>
        </Tip>
        <DropdownMenuContent align="end" collisionPadding={16} className="account-panel w-72 max-w-[calc(100vw-2rem)]">
          <DropdownMenuLabel className="flex items-center gap-3 py-2 font-normal">
            <Face account={account} className="size-9" />
            <span className="flex min-w-0 flex-col">
              <span className="account-name truncate text-sm font-medium text-foreground">{account.name || "Signed in"}</span>
              <span className="account-email text-xs break-all text-muted-foreground">{account.email}</span>
            </span>
          </DropdownMenuLabel>
          <p className="account-note px-2 pb-2 text-xs leading-relaxed text-muted-foreground">
            Your resumes, scores, saved jobs, opened jobs and saved filters are kept on this account.
          </p>
          <DropdownMenuSeparator />
          {/* The applied list is personal and per machine, but it belongs to this menu:
              signed in or out, the way to it is the same click away. */}
          <DropdownMenuItem className="account-applied" id="account-applied" asChild>
            <a href="applied.html"><FileCheck2Icon aria-hidden="true" />Applied jobs</a>
          </DropdownMenuItem>
          <ApplySettingsItem />
          <DropdownMenuItem className="account-signout" id="account-signout" onSelect={signOut}>
            <LogOutIcon aria-hidden="true" />Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }
  return <div id="account-slot" className="flex items-center empty:hidden">{body}</div>;
}

/**
 * The modal that asks for sign-in once someone chooses to add a resume. Radix's dialog
 * owns Tab and Escape, and it sits above everything, the phone's job sheet included:
 * its keys stop here, so Escape closes the popup without closing the sheet under it.
 * Closing (the button, Escape, a click outside, signing in) hands focus back to what
 * opened it, the Upload button.
 */
/** "Auto-apply settings" menu item, opening the details dialog. */
function ApplySettingsItem() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <DropdownMenuItem className="account-applysettings" id="account-applysettings" onSelect={(e) => { e.preventDefault(); setOpen(true); }}>
        <Settings2Icon aria-hidden="true" />Auto-apply settings
      </DropdownMenuItem>
      <ApplySettingsDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

export function ResumeSignInDialog() {
  const { signInOpen, signInReason, error } = useAuth();
  const opener = useRef(null);
  const forAccount = signInReason === "account";

  return (
    <Dialog open={signInOpen} onOpenChange={(open) => { if (!open) closeResumeSignIn(); }}>
      <DialogContent showCloseButton={false} className="resume-signin-dialog gap-5 sm:max-w-[420px]"
        aria-labelledby="resume-signin-title" aria-describedby="resume-signin-description"
        onKeyDown={(e) => e.stopPropagation()}
        onOpenAutoFocus={(e) => {
          opener.current = document.activeElement;
          e.preventDefault();
          e.currentTarget.querySelector(".resume-signin-close")?.focus();
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          const back = opener.current;
          opener.current = null;
          if (back && back.isConnected) back.focus();
        }}>
        <Button type="button" variant="ghost" size="icon-sm" className="resume-signin-close absolute top-3 right-3 text-muted-foreground"
          aria-label="Close sign-in popup" onClick={closeResumeSignIn}>
          <XIcon />
        </Button>
        <DialogHeader>
          <DialogTitle id="resume-signin-title" className="pr-8 text-lg font-semibold">
            {forAccount ? "Sign in" : "Sign in to upload your resume"}
          </DialogTitle>
          <p id="resume-signin-description" className="text-sm leading-relaxed text-muted-foreground">
            {forAccount
              ? "Sign in to sync your saved jobs, filters, resumes, and auto-apply settings. We email you a link; clicking it signs you in."
              : "Sign in to save your resume and analyze how it matches this job. We email you a link; clicking it signs you in."}
          </p>
        </DialogHeader>
        <EmailSignIn className="match-signin" />
        <Alert variant="destructive" className="resume-signin-error" role="alert" hidden={!error}>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      </DialogContent>
    </Dialog>
  );
}
