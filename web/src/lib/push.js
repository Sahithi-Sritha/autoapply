// PWA Service Worker registration & mobile Web Push notifications.
import { call, json } from "./apply.js";

let swPromise = null;

export function registerServiceWorker() {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return Promise.resolve(null);
  if (!swPromise) {
    swPromise = navigator.serviceWorker.register("./sw.js").catch(() => null);
  }
  return swPromise;
}

export function pushSupported() {
  return typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function fetchVapidKey() {
  try {
    const r = await fetch("api/push/vapid-key", { cache: "no-store" });
    if (!r.ok) return null;
    const data = await r.json().catch(() => null);
    return data?.publicKey || null;
  } catch {
    return null;
  }
}

export async function getPushStatus() {
  if (!pushSupported()) return { supported: false, permission: "denied", subscribed: false, vapidConfigured: false };
  const reg = await registerServiceWorker();
  const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
  const vapidKey = await fetchVapidKey();
  return {
    supported: true,
    permission: Notification.permission,
    subscribed: !!sub,
    vapidConfigured: !!vapidKey,
  };
}

export async function enableMobilePush() {
  if (!pushSupported()) throw new Error("Push notifications are not supported in this browser.");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("Notification permission was denied.");
  const reg = await registerServiceWorker();
  if (!reg) throw new Error("Service worker could not be registered.");
  const publicKey = await fetchVapidKey();
  if (publicKey) {
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
    }
    await call("/push/subscribe", json("POST", sub.toJSON()));
    return { subscribed: true, vapid: true };
  }
  return { subscribed: true, vapid: false };
}

export async function disableMobilePush() {
  if (!pushSupported()) return;
  const reg = await registerServiceWorker();
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  if (sub) {
    const endpoint = sub.endpoint;
    await sub.unsubscribe().catch(() => {});
    await call("/push/subscribe", json("DELETE", { endpoint })).catch(() => {});
  }
}

export async function showBrowserNotification(title, body, { tag, url = "applied.html" } = {}) {
  if (!pushSupported() || Notification.permission !== "granted") return false;
  const reg = await registerServiceWorker();
  if (!reg) return false;
  await reg.showNotification(title, {
    body: body || "",
    icon: "./icon-192.png",
    badge: "./icon-192.png",
    tag: tag || "find-jobs-alert",
    data: { url },
  });
  return true;
}

export async function sendTestPush() {
  let serverSent = 0;
  try {
    const res = await call("/push/test", json("POST", {}));
    serverSent = res?.sent || 0;
  } catch { /* fallback to local SW notification */ }
  if (serverSent > 0) return { sent: serverSent };
  const shown = await showBrowserNotification(
    "Find Jobs alerts active",
    "Mobile notifications are enabled for auto-apply and OA updates.",
    { tag: "find-jobs-test" },
  );
  if (!shown) throw new Error("Enable notification permission first.");
  return { sent: 1, local: true };
}
