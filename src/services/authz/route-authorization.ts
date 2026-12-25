/**
 * How an `/admin` route that names no permission and no capability decides who
 * may use it (#1465 A3), published as `x-authorization`.
 *
 * A guard on the route says it by itself: `requirePermission` publishes
 * `x-permission`, `requireCapability` publishes `x-capability`. What is left
 * decides somewhere the route table cannot see, and a client has to be told
 * which kind of "somewhere" it is:
 *
 * - `target`: the permission is the one of the thing the request names (the
 *   report, the exporter, the record a remark hangs on). Where the group has a
 *   list of those things, it returns the ones the caller may use.
 * - `session`: any signed-in operator, over what is theirs or filtered to what
 *   they may see.
 * - `public`: no session. Signing in, and what comes before it.
 *
 * Held by `test/endpoint/_meta/route-authorization.test.ts` in both directions:
 * an `/admin` operation that says nothing fails, and so does an entry that
 * matches no operation.
 */
export type RouteAuthorization = "permission" | "capability" | "target" | "session" | "public";

type Undeclared = Exclude<RouteAuthorization, "permission" | "capability">;

/** By path prefix, a segment at a time; the longest match decides. */
export const ROUTE_AUTHORIZATION: Readonly<Record<string, Undeclared>> = {
  "/admin/auth/login": "public",
  "/admin/auth/logout": "public",
  "/admin/auth/password-reset": "public",
  "/admin/auth/me": "session",
  "/admin/me": "session",
  "/admin/navigation": "session",
  "/admin/dashboard": "session",
  "/admin/field-metadata/option-sources": "session",
  "/admin/search": "session",
  "/admin/saved-views": "session",
  "/admin/assist": "target",
  "/admin/bulk": "target",
  "/admin/content-types/:key/sale-rules": "target",
  "/admin/exports": "target",
  "/admin/export-presets": "target",
  "/admin/export-schedules": "target",
  "/admin/history": "target",
  "/admin/i18n/coverage": "target",
  "/admin/i18n/translatable": "target",
  "/admin/imports": "target",
  "/admin/labels": "target",
  "/admin/payments/transactions": "target",
  "/admin/remarks": "target",
  "/admin/report-schedules": "target",
  "/admin/reports": "target",
  "/admin/timeline": "target",
  // #182 C5a: the reader's own receipt and presence. The read permission is
  // asked in the handler, and the conversation the path names decides the rest.
  "/admin/helpdesk/conversations/:id/receipts": "target",
  "/admin/helpdesk/conversations/:id/presence": "target",
  // #183 D7: the reader's typing, as presence.
  "/admin/helpdesk/conversations/:id/typing": "target",
  // #182 C5b: the two writes whose guard is "either" (§9.1). The assignment
  // asks `helpdesk:assign` or `helpdesk:work` handing over one's own chat, the
  // bulk its action's verb; each in the handler, then the conversation's scope.
  "/admin/helpdesk/conversations/:id/assign": "target",
  "/admin/helpdesk/conversations/bulk": "target",
  // #182 C11: one path for a personal reply (`helpdesk:work`) and a shared one
  // (`helpdesk:configure`); the service decides per reply.
  "/admin/helpdesk/canned-replies": "target",
  // #183 D6: a chat's transfer is "either" too (§3.2): `helpdesk:assign`, or
  // `helpdesk:work` handing over the chat one serves, decided under the lock.
  "/admin/helpdesk/conversations/:id/transfer": "target",
};

/** What the table says of a route's url, or `undefined` where it says nothing. */
export function routeAuthorizationOf(url: string): Undeclared | undefined {
  const prefix = Object.keys(ROUTE_AUTHORIZATION)
    .filter((each) => url === each || url.startsWith(`${each}/`))
    .sort((a, b) => b.length - a.length)[0];
  return prefix === undefined ? undefined : ROUTE_AUTHORIZATION[prefix];
}
