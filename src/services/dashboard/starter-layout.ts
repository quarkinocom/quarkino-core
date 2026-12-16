/**
 * The first owner's starter dashboard (M19 T19.7; bootstrap's since M71 T71.6).
 *
 * One widget from each area an owner looks at first, in the order they are
 * read. Bootstrap writes it once, and only while the owner has saved nothing,
 * so a board they arranged is never replaced.
 *
 * Deliberately free of the widget registry: the registry imports every
 * feature's widgets, and bootstrap is the kernel. A key that leaves the
 * registry is dropped where layouts are read (`getLayout`), and
 * `test/unit/dashboard-starter-layout.test.ts` holds every key here to the
 * registry, so one cannot leave it unnoticed.
 */
export const STARTER_LAYOUT: readonly { readonly widgetKey: string; readonly size: string }[] = [
  { widgetKey: "users.signups", size: "M" },
  { widgetKey: "sales.revenue", size: "M" },
  { widgetKey: "leads.unread", size: "S" },
  { widgetKey: "content.by_status", size: "S" },
  { widgetKey: "system.readiness", size: "S" },
  { widgetKey: "activity.audit_feed", size: "M" },
];
