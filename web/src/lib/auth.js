// Google sign-in, and keeping a signed-in account in step with this browser, as auth.js.
//
// The button and the token come from Google Identity Services. The token goes to
// POST api/auth/google, which verifies it and answers with a session cookie the page
// cannot read (HttpOnly), so nothing here ever holds a credential.
//
// Signing in sends what this browser already had (opened jobs, saved filters, saved
// jobs) with the token, and the account's merged copy comes back. While signed in, each
// change is copied to the account, and a page load pulls the account's copy.
import { useSyncExternalStore } from "react";
import { createClient } from "@supabase/supabase-js";
import { seenStore } from "./seen.js";
import { presets } from "./presets.js";
import { saved, savedItems } from "./saved.js";
import { adoptName, visitorId } from "./visitor.js";

const API = "api";

// { ready, enabled, account, signInOpen, signInReason, error, configError }
let state = { ready: false, enabled: false, account: null, signInOpen: false, signInReason: "upload", error: "", configError: "" };
const listeners = new Set();
const accountListeners = new Set();
function set(patch) {
  const before = state.account;
  state = { ...state, ...patch };
  if (state.account !== before) accountListeners.forEach((fn) => fn(state.account));
  listeners.forEach((fn) => fn());
}

/** Hear sign-in and sign-out (before React redraws); returns an unsubscribe. */
export function onAccountChange(fn) {
  accountListeners.add(fn);
  return () => accountListeners.delete(fn);
}

export function useAuth() {
  start();
  return useSyncExternalStore((fn) => { listeners.add(fn); return () => listeners.delete(fn); }, () => state);
}
export const currentAccount = () => state.account;

export async function call(path, init) {
  const res = await fetch(API + path, { cache: "no-store", ...init });
  let data = null;
  try { data = await res.json(); } catch { /* handled below */ }
  if (!res.ok) throw Object.assign(new Error((data && data.error) || "Sign-in is unavailable right now."), { status: res.status });
  return data;
}
export const json = (method, body) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

// ---- Supabase Auth -------------------------------------------------------------
// Sign-in is an email magic link through the project's Supabase Auth: no third-party
// button, no OAuth client to maintain. The browser ends up holding a Supabase
// session (in localStorage, refreshed by the library); its access token is posted
// here once, the server checks it with Supabase and answers with the same
// HttpOnly session cookie the Google flow used, so everything downstream of the
// verification is unchanged.
let sb = null; // the supabase client, created once the server's config arrives
let exchanged = new Set(); // access tokens already posted to the server
let signingIn = false; // one exchange in flight at a time; the guard exchangeSession checks

function client() {
  return sb;
}

function makeClient(url, key) {
  sb = createClient(url, key, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });
  sb.auth.onAuthStateChange((event, session) => {
    if (session?.access_token) exchangeSession(session);
  });
  return sb;
}

/** Ask Supabase to email a sign-in link. Resolves once the email is sent. */
export async function signInWithEmail(email) {
  const s = client();
  if (!s) throw new Error("Sign-in is not available right now.");
  const { error } = await s.auth.signInWithOtp({
    email: email.trim(),
    options: { emailRedirectTo: window.location.origin + window.location.pathname },
  });
  if (error) {
    set({ error: error.message || "The sign-in email could not be sent." });
    throw error;
  }
  set({ error: "" });
}

/** Continue with Google through Supabase: no email, no rate limit. The browser
 *  navigates to Google and comes straight back with the session. */
export async function signInWithGoogle() {
  const s = client();
  if (!s) throw new Error("Sign-in is not available right now.");
  const { error } = await s.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: window.location.origin + window.location.pathname },
  });
  if (error) set({ error: error.message || "Google sign-in could not start." });
}

/** Post the Supabase session's access token once; the server answers with the account cookie. */
async function exchangeSession(session) {
  const token = session.access_token;
  if (!token || exchanged.has(token) || signingIn) return;
  signingIn = true;
  try {
    exchanged.add(token);
    const r = await call("/auth/supabase", json("POST", {
      token,
      visitor: visitorId(),
      seen: seenStore.all(),
      filters: presets.all(),
      saved: savedItems(),
    }));
    applySync(r.sync);
    signedIn(r.account);
    return r.account;
  } catch (err) {
    exchanged.delete(token);
    set({ error: err.message || "Sign-in failed. Please try again." });
    dispatchEvent(new CustomEvent("auth-error", { detail: err.message }));
  } finally {
    signingIn = false;
  }
}

function signedIn(account) {
  if (account && account.name) adoptName(account.name);
  set({ account, signInOpen: account ? false : state.signInOpen, error: "" });
}

export async function signOut() {
  try { await call("/auth/logout", json("POST", {})); } catch { /* the cookie is cleared either way */ }
  try { await client()?.auth.signOut(); } catch { /* fine */ }
  set({ account: null });
}

/** Sign-in is asked for only once the visitor chooses to upload a resume. */
export function requestResumeSignIn() {
  if (state.account) return;
  set({ signInOpen: true, signInReason: "upload", error: "" });
}
/** Open the sign-in dialog directly from a header or menu Sign-in button. */
export function openSignIn() {
  if (state.account) return;
  set({ signInOpen: true, signInReason: "account", error: "" });
}
export const closeResumeSignIn = () => set({ signInOpen: false, error: "" });

// ---- keeping the account in step ---------------------------------------------
let syncingIn = false;
function applySync(sync) {
  if (!sync) return;
  syncingIn = true;
  try {
    if (sync.seen) seenStore.merge(sync.seen);
    if (Array.isArray(sync.filters)) presets.replaceAll(sync.filters);
    if (Array.isArray(sync.saved)) saved.replaceAll(sync.saved);
  } finally {
    syncingIn = false;
  }
}

if (typeof window !== "undefined") {
  // Opened jobs go up in small batches: a burst of clicks is one request.
  let seenBatch = {};
  let seenTimer = null;
  addEventListener("seen-change", (e) => {
    if (!state.account || syncingIn || !e.detail) return;
    seenBatch[e.detail.id] = e.detail.ts;
    clearTimeout(seenTimer);
    seenTimer = setTimeout(() => {
      const seen = seenBatch;
      seenBatch = {};
      call("/sync/seen", json("POST", { seen })).catch(() => { /* the next page load reconciles */ });
    }, 1500);
  });

  let savedTimer = null;
  addEventListener("saved-change", () => {
    if (!state.account || syncingIn) return;
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => { call("/sync/saved", json("PUT", { items: savedItems() })).catch(() => {}); }, 600);
  });

  let filterTimer = null;
  addEventListener("presets-change", () => {
    if (!state.account || syncingIn) return;
    clearTimeout(filterTimer);
    filterTimer = setTimeout(() => { call("/sync/filters", json("PUT", { items: presets.all() })).catch(() => {}); }, 600);
  });
}

// ---- start ------------------------------------------------------------------
// Only once a page shows something that needs it (the account button, the resume
// card): the investor directory and About never ask the server who you are.
let started = null;
function start() {
  if (!started) started = load();
  return started;
}
async function load() {
  let account = null;
  let configError = "";
  try {
    const config = await call("/auth/config");
    if (config.supabaseUrl && config.supabaseKey) {
      makeClient(config.supabaseUrl, config.supabaseKey);
      // A Supabase session left over from an earlier sign-in on this browser: turn it
      // into a server account session again. Otherwise wait for the sign-in itself.
      const { data } = await sb.auth.getSession();
      // A session from an earlier sign-in turns into a server account session again;
      // /auth/me only asks the server when the exchange did not already answer.
      if (data?.session) account = (await exchangeSession(data.session)) || account;
      if (!account) account = (await call("/auth/me")).account;
    }
  } catch (err) {
    // A static host without /api/* routing returns 403/404/405 for /api/auth/config.
    sb = null;
    if (err?.status === 403 || err?.status === 404 || err?.status === 405 || err?.status >= 500) {
      configError = `Sign-in API returned HTTP ${err.status}. Serve the site and the API from one origin (aws/server.mjs) or use the local dev server.`;
    }
  }
  if (account) {
    try {
      const sync = await call("/sync");
      applySync(sync);
      // First load after this browser saved filters or jobs while the account had none.
      if (sync.filters === null && presets.all().length) call("/sync/filters", json("PUT", { items: presets.all() })).catch(() => {});
      if (sync.saved === null && savedItems().length) call("/sync/saved", json("PUT", { items: savedItems() })).catch(() => {});
    } catch { /* history sync is a convenience; the page works without it */ }
  }
  set({ ready: true, enabled: !!sb, configError });
  signedIn(account);
  return account;
}
