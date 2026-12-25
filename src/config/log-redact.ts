/**
 * Pino redaction paths applied to BOTH the Fastify request logger (app.ts) and
 * the worker logger (lib/logger.ts). Defense-in-depth: if a request/response
 * object is ever logged (a custom serializer, an error dump, etc.), these
 * secret-bearing headers are censored instead of leaking the session cookie
 * or an auth token into the logs.
 *
 * Only unambiguous secrets are listed — never a broad path like `*.code`,
 * which would also censor legitimate error codes.
 */
export const LOG_REDACT_PATHS = [
  "req.headers.cookie",
  "req.headers.authorization",
  // A service client's key, sent for its public reads (#286).
  'req.headers["x-service-key"]',
  'res.headers["set-cookie"]',
  // A VAT id identifies a business and is personal data (M29 T29.8). The code
  // that logs one deliberately logs a mask; this catches a body/params dump.
  "req.body.vatId",
  "req.params.vatId",
  // Carrier credentials (M29 T29.23) — encrypted at rest, never logged. Catches
  // a request-body dump; `*.credentials` is an unambiguous secret, never a code.
  "req.body.credentials",
  "*.credentials",
  // A session's tokens, where token transport puts them in a body (M80
  // T80.11): the refresh token a client presents, and the pair and the step-up
  // proof it is answered. One level of wildcard covers a logged request or
  // response body under any name.
  "req.body.refreshToken",
  'req.headers["x-step-up-token"]',
  "*.accessToken",
  "*.refreshToken",
  "*.stepUpToken",
  // A password as a request carries it (M81 T81.14): at a sign-in, at a
  // step-up, and when a person sets or replaces their own. No request body is
  // logged today; this is for the day one is.
  "req.body.password",
  "req.body.newPassword",
  "req.body.currentPassword",
  "*.newPassword",
  "*.currentPassword",
  // A helpdesk guest's link token (#182 C6): the whole of a guest's authority
  // over their conversation, presented in a header so no URL carries it.
  'req.headers["x-helpdesk-guest"]',
  // A widget visitor's token (#183 D2): the whole of a visitor's authority over
  // their chats, presented in a header so no URL carries it.
  'req.headers["x-helpdesk-visitor"]',
] as const;

export const LOG_REDACT_CENSOR = "[redacted]";

/**
 * Query parameters that are credentials (M81 T81.5). A real-time ticket is
 * presented as `?ticket=` because a browser's `WebSocket` and `EventSource`
 * can set no header; the request logger writes the URL of every request, and a
 * redaction path cannot reach inside a string.
 */
const SECRET_QUERY_PARAMETERS = [
  "ticket",
  // A case document's one-use download token (#158): `?token=` on the admin
  // document read is the whole credential, like the ticket above.
  "token",
] as const;
const SECRET_IN_URL = new RegExp(`([?&](?:${SECRET_QUERY_PARAMETERS.join("|")})=)[^&#]*`, "gi");

/**
 * Paths whose last segment is a credential (M81 T81.16). A messenger whose
 * `setWebhook` takes no secret is given one in the URL it posts to
 * (`/webhooks/chat/<channel>/<secret>`), so the path itself is what the
 * request logger must not write. Each entry is the path up to the secret.
 */
const SECRET_PATH_PREFIXES = [
  "/webhooks/chat/[^/?#]+/",
  // #158 E: a signed link to a private file is the whole credential.
  "/media/private/",
] as const;
const SECRET_IN_PATH = new RegExp(`^((?:${SECRET_PATH_PREFIXES.join("|")}))[^/?#]+`, "i");

/**
 * A URL as a log line may hold it: a credential in its query or as its last
 * path segment is censored, the rest is as it was.
 */
export function redactUrl(url: string): string {
  return url
    .replace(SECRET_IN_PATH, `$1${LOG_REDACT_CENSOR}`)
    .replace(SECRET_IN_URL, `$1${LOG_REDACT_CENSOR}`);
}

/**
 * What the request logger writes for `req`: Fastify's own fields, with the URL
 * censored. The app's logger and the test that reads its line use this one.
 */
export function requestLogSerializer(request: {
  method?: string;
  url?: string;
  headers?: Record<string, unknown>;
  host?: string;
  ip?: string;
  socket?: { remotePort?: number };
}): {
  method?: string;
  url?: string;
  version?: string;
  host?: string;
  remoteAddress?: string;
  remotePort?: number;
} {
  const version = request.headers?.["accept-version"];
  return {
    method: request.method,
    url: typeof request.url === "string" ? redactUrl(request.url) : request.url,
    version: typeof version === "string" ? version : undefined,
    host: request.host,
    remoteAddress: request.ip,
    remotePort: request.socket?.remotePort,
  };
}
