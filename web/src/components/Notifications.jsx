// The notifications bell in the header: what the automation wants to tell this
// account — jobs skipped for fit (with what to change), applications sent, forms that
// need an answer — plus PWA mobile push controls.
import { useEffect, useRef, useState } from "react";
import { BellIcon, BellRingIcon, CheckCheckIcon, FileWarningIcon, RocketIcon, SparklesIcon } from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useAuth } from "../lib/auth.js";
import { listNotifications, markRead } from "../lib/apply.js";
import { disableMobilePush, enableMobilePush, getPushStatus, sendTestPush, showBrowserNotification } from "../lib/push.js";

const KIND_ICON = {
  fit_warning: FileWarningIcon,
  applied: RocketIcon,
  needs_review: SparklesIcon,
  info: BellIcon,
};

function ago(ts) {
  const s = Math.max(1, Math.round((Date.now() - ts) / 1000));
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

export function NotificationsSlot() {
  const { account } = useAuth();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState(null);
  const [unread, setUnread] = useState(0);
  const [push, setPush] = useState(null);
  const [pushBusy, setPushBusy] = useState(false);
  const timer = useRef(null);
  const seenIds = useRef(new Set());

  const load = () => listNotifications()
    .then((r) => {
      const list = r.notifications || [];
      // Surface brand-new unread notifications through the PWA SW while open.
      if (seenIds.current.size > 0) {
        for (const n of list) {
          if (!n.read && !seenIds.current.has(n.id)) {
            showBrowserNotification(n.title, n.body, { tag: n.id, url: n.jobUrl || "applied.html" }).catch(() => {});
          }
        }
      }
      seenIds.current = new Set(list.map((n) => n.id));
      setItems(list);
      setUnread(r.unread || 0);
    })
    .catch(() => { /* the bell hides rather than nag */ });

  useEffect(() => {
    if (!account) { setItems(null); setUnread(0); seenIds.current.clear(); return; }
    load();
    getPushStatus().then(setPush).catch(() => {});
    // Poll lightly while the page is open: the runner writes these between visits.
    timer.current = setInterval(load, 60000);
    return () => clearInterval(timer.current);
  }, [account?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const onOpen = (next) => {
    setOpen(next);
    if (next) {
      getPushStatus().then(setPush).catch(() => {});
    }
    if (next && unread > 0) {
      markRead(items.filter((n) => !n.read).map((n) => n.id))
        .then(() => setUnread(0))
        .catch(() => { /* the next open tries again */ });
    }
  };

  const togglePush = async () => {
    setPushBusy(true);
    try {
      if (push?.subscribed) {
        await disableMobilePush();
        toast.success("Mobile push notifications paused.");
      } else {
        const res = await enableMobilePush();
        toast.success(res.vapid
          ? "Mobile push notifications enabled."
          : "Browser alerts enabled (run configure-aws.sh for background VAPID push).");
      }
      setPush(await getPushStatus());
    } catch (err) {
      toast.error(err.message || "Could not update notification settings.");
    } finally {
      setPushBusy(false);
    }
  };

  const testPush = async () => {
    setPushBusy(true);
    try {
      await sendTestPush();
      toast.success("Test notification sent.");
    } catch (err) {
      toast.error(err.message || "Could not send test notification.");
    } finally {
      setPushBusy(false);
    }
  };

  if (!account) return null;
  return (
    <Popover open={open} onOpenChange={onOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" className="notifications-bell relative" aria-label={`Notifications${unread ? ` (${unread} unread)` : ""}`}>
          <BellIcon aria-hidden="true" />
          {unread > 0 ? (
            <span className="absolute -top-0.5 -right-0.5 flex size-4 items-center justify-center rounded-full bg-primary text-[10px] font-semibold text-primary-foreground tabular">
              {unread > 9 ? "9+" : unread}
            </span>
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={16} className="notifications-panel w-[min(21rem,calc(100vw-2rem))] p-0">
        <div className="flex items-center justify-between border-b px-3 py-2">
          <span className="text-sm font-medium">Notifications</span>
          {items?.length ? <span className="text-xs text-muted-foreground">{items.length}</span> : null}
        </div>
        {push?.supported && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-3 py-2">
            <Button type="button" variant={push.subscribed ? "secondary" : "outline"} size="xs"
              disabled={pushBusy} onClick={togglePush} className="h-7 gap-1.5 text-xs">
              <BellRingIcon className="size-3.5" aria-hidden="true" />
              {push.subscribed ? "Mobile alerts on" : "Enable mobile alerts"}
            </Button>
            {(push.subscribed || push.permission === "granted") && (
              <Button type="button" variant="ghost" size="xs" disabled={pushBusy} onClick={testPush} className="h-7 text-xs">
                Test alert
              </Button>
            )}
          </div>
        )}
        <div className="max-h-96 overflow-y-auto">
          {!items ? (
            <p className="p-4 text-sm text-muted-foreground">Loading…</p>
          ) : !items.length ? (
            <p className="p-4 text-sm text-muted-foreground">Nothing yet. The auto-apply runner reports here — skipped jobs, applications sent, forms that need you.</p>
          ) : items.map((n) => {
            const Icon = KIND_ICON[n.kind] || BellIcon;
            return (
              <div key={n.id} className={cn("notifications-item grid gap-1 border-b px-3 py-2.5 last:border-b-0", !n.read && "bg-muted/40")}>
                <div className="flex items-start gap-2.5">
                  <Icon aria-hidden="true" className={cn("mt-0.5 size-4 shrink-0", n.kind === "fit_warning" ? "text-[color-mix(in_oklch,var(--warning)_75%,var(--foreground))]" : "text-muted-foreground")} />
                  <div className="grid min-w-0 flex-1 gap-1">
                    <p className="text-sm leading-snug font-medium break-words">{n.title}</p>
                    {n.body ? <p className="text-xs leading-relaxed whitespace-pre-line text-muted-foreground">{n.body}</p> : null}
                    <span className="text-[11px] text-muted-foreground">{ago(n.createdAt)}{n.jobUrl ? <> · <a className="underline underline-offset-2" href={n.jobUrl} target="_blank" rel="noreferrer">posting</a></> : null}</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        {items?.length ? (
          <div className="border-t px-3 py-2">
            <Button variant="ghost" size="sm" className="h-7 w-full text-xs"
              onClick={() => markRead(items.filter((n) => !n.read).map((n) => n.id)).then(load).catch(() => {})}>
              <CheckCheckIcon aria-hidden="true" />Mark all read
            </Button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
