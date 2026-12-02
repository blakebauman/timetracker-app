/**
 * What happens when the session dies under an open tab (it expired, was
 * revoked from another device, or the user was banned): the next API call
 * answers 401, and every surface that made one used to raise its own
 * "Failed to …" toast while the app stayed on screen, unusable. Instead the
 * first 401 sends the tab to sign-in, remembering where it was.
 *
 * The worker answers 401 only when there is no session (`resolveWorkspace`,
 * `requireFreshSession`), so a 401 is always "signed out", never a
 * permission verdict on one request — that is a 403/404.
 */

/** Routes that work signed out — a 401 there is not an expiry to redirect from. */
const PUBLIC_PATHS = ["/login", "/signup", "/accept-invite"];

let redirecting = false;

function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/**
 * The in-app path to return to after sign-in, or "/" for anything that isn't
 * one: `next` arrives in the URL, so an absolute or protocol-relative value
 * (`//evil.example`, `/\evil.example`) would be an open redirect.
 */
export function safeNextPath(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return "/";
  const pathname = raw.split(/[?#]/)[0];
  return isPublicPath(pathname) ? "/" : raw;
}

/** `/login`, carrying where to come back to (omitted when that's just "/"). */
export function loginPath(next: string, expired = false): string {
  const params = new URLSearchParams();
  if (expired) params.set("expired", "1");
  const safe = safeNextPath(next);
  if (safe !== "/") params.set("next", safe);
  const query = params.toString();
  return query ? `/login?${query}` : "/login";
}

/**
 * Called by the API client on a 401. Returns true when it has started the
 * redirect to sign-in — the caller then never settles its request, so no
 * error toast or rollback races the navigation. A hard navigation, not a
 * router push: it drops every cached query, socket and pending toast that
 * belonged to the dead session in one step. The offline write queue survives
 * (IndexedDB) and replays after sign-in; only an explicit sign-out clears it.
 */
export function handleSessionExpired(): boolean {
  if (typeof window === "undefined") return false;
  const { pathname, search, hash } = window.location;
  if (isPublicPath(pathname)) return false;
  if (!redirecting) {
    redirecting = true;
    window.location.replace(loginPath(`${pathname}${search}${hash}`, true));
  }
  return true;
}
