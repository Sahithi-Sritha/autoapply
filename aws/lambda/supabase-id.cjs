// Verifying a Supabase Auth access token, with no library.
//
// The browser signs in through Supabase (a magic-link email today; any provider
// Supabase offers later) and posts its access token here. Rather than checking
// the JWT's signature by hand, the token is shown back to Supabase itself: the
// /auth/v1/user endpoint answers with the account when the token is valid and
// 401 when it is not. Same trust, less code, and it cannot drift from how
// Supabase signs its tokens.
//
// Shared by the dev server and, when auth is deployed, the Lambda.

function fail(message) {
  return Object.assign(new Error(message), { status: 401 });
}

function unavailable() {
  return Object.assign(new Error("Supabase sign-in is not configured on this server."), { status: 503 });
}

const META_STRING = (v, limit) => (typeof v === "string" && v.trim() ? v.trim().slice(0, limit) : null);

/**
 * Verify `token` against the Supabase project at `url` (with its publishable
 * `key`). Resolves to the same claims shape the Google verifier returned:
 * { sub, email, name, picture }. Rejects with status 401 when the token is
 * invalid, and 503 when the server's Supabase settings are missing.
 */
async function verifySupabaseToken(token, url, key, options = {}) {
  if (!url || !key) throw unavailable();
  if (typeof token !== "string" || !token) throw fail("Sign-in token is missing.");
  const base = url.replace(/\/$/, "");
  const res = await (options.fetch || fetch)(`${base}/auth/v1/user`, {
    headers: { apikey: key, authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 401 || res.status === 403) throw fail("Sign-in has expired. Please sign in again.");
  if (!res.ok) throw Object.assign(new Error("Could not verify sign-in with Supabase."), { status: 503 });
  const user = await res.json();
  if (!user?.id || !user?.email) throw fail("Sign-in token is missing the account.");
  const meta = user.user_metadata || {};
  return {
    sub: String(user.id),
    email: String(user.email).toLowerCase(),
    name: META_STRING(meta.full_name, 120) || META_STRING(meta.name, 120) || META_STRING(user.email.split("@")[0], 120),
    picture: typeof (meta.avatar_url || meta.picture) === "string" && /^https:\/\//.test(meta.avatar_url || meta.picture)
      ? (meta.avatar_url || meta.picture).slice(0, 500) : null,
  };
}

module.exports = { verifySupabaseToken };
