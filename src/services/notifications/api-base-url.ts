/**
 * This API's own address, where `/newsletter/unsubscribe/:token` and
 * `/notifications/opt-out/:token` answer: `PUBLIC_APP_URL`, as the
 * newsletter's own confirmation link uses it, or the default the environment
 * schema gives it. Read from the process's environment because a reminder and
 * a broadcast are sent by the worker, outside any request.
 */
export function apiBaseUrl(): string {
  return (process.env.PUBLIC_APP_URL ?? "http://localhost:4000").replace(/\/+$/, "");
}
