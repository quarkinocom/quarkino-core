/**
 * Where the admin panel is served: `ADMIN_APP_URL` when it is set, otherwise
 * `PUBLIC_APP_URL`. A trailing slash is dropped, so a link built from it has one.
 */
export function adminAppBase(config: { ADMIN_APP_URL?: string; PUBLIC_APP_URL: string }): string {
  const set = config.ADMIN_APP_URL?.trim();
  return (set ? set : config.PUBLIC_APP_URL).replace(/\/+$/, "");
}
