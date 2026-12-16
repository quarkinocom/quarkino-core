/**
 * Boot-time guard (M75 T75.3, the 1.0 security review): a production instance
 * names the origins that may call it.
 *
 * `CORS_ORIGIN=*` makes the API reflect whatever origin asks, with
 * credentials. Sign-in rides in a cookie, so with `COOKIE_SAMESITE=none` any
 * website a signed-in person visits can call the API as them and read the
 * answer; with `lax` the same is true of every site on the cookie's domain.
 * That is a convenience for a developer's machine and nothing else. It used to
 * be a warning in the log, which is where a stage configuration carried into
 * production would have left it.
 *
 * `env` is the record to check (usually `process.env`).
 */
export function assertBrowserOriginsNamed(env: Record<string, string | undefined>): void {
  const origins = (env.CORS_ORIGIN ?? "").split(",").map((origin) => origin.trim());
  if (!origins.includes("*")) return;
  throw new Error(
    "CORS_ORIGIN=* is refused in production: it lets any website call the API with a signed-in " +
      "person's cookie. List the storefront's and the panel's origins instead, comma-separated " +
      "(docs/production-checklist.md).",
  );
}
