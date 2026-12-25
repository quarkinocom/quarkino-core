import { defineNavItem } from "./define.js";

/**
 * The helpdesk module's desk in the back office (#182 C5b): an operator's
 * queues, one conversation and its thread. Placed with engagement's inbound
 * work (leads, cases) where that section is composed, and in the kernel's
 * `people` section otherwise: the helpdesk depends on the kernel alone.
 *
 * `helpdesk_conversations.list` is carried by `helpdesk:work` and
 * `helpdesk:oversee` both, so whoever may read a queue sees the entry.
 */
export const helpdeskDeskNavItem = defineNavItem({
  group: "engagement",
  fallback: "people",
  item: {
    key: "engagement.helpdesk",
    label: "Helpdesk",
    labelKey: "helpdesk.nav.desk",
    icon: "headset",
    path: "/engagement/helpdesk",
    changes: "POST /admin/helpdesk/tickets",
    capability: null,
    permission: "helpdesk_conversations.list",
    order: 45,
  },
});

/**
 * The helpdesk's settings (#183): its teams' routing, chat hours and limits,
 * an operator's own chat limit, and its chat widgets. Guarded apart from the
 * desk, on `helpdesk_settings.list` (`helpdesk:configure`), so a configurer
 * who works no queue still finds them; one who also works the desk sees both.
 */
export const helpdeskSettingsNavItem = defineNavItem({
  group: "engagement",
  fallback: "people",
  item: {
    key: "engagement.helpdesk_settings",
    label: "Helpdesk settings",
    labelKey: "helpdesk.nav.settings",
    icon: "settings",
    path: "/engagement/helpdesk/settings",
    changes: ["PUT /admin/helpdesk/departments/{id}/settings", "POST /admin/helpdesk/widgets"],
    capability: null,
    permission: "helpdesk_settings.list",
    order: 46,
  },
});
