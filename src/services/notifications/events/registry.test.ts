import { describe, expect, it } from "vitest";
import { expectRegistry } from "../../../../test/helpers/registry-expect.js";
import { defineNotificationEvent } from "./define.js";
import { CHANNEL_KINDS, KIND_FOR_TYPE } from "../channels/kinds.js";
import {
  buildRegistryForTests,
  getEventDefinition,
  hasEventDefinition,
  everyNotificationEvent,
} from "./registry.js";
import { composeFirstParty } from "../../../../test/helpers/composition.js";

// The notification events are the modules' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

describe("notification event registry (M10 T10.4)", () => {
  it("registers the migrated messages incl. the form admin-reply + lead events", () => {
    const keys = everyNotificationEvent().map((e) => e.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        "auth.otp_code",
        "auth.otp_code_sms",
        "account.welcome",
        "account.email_verify",
        "newsletter.confirm",
        "form.submission_ack",
        "form.admin_reply",
        "form.lead_notification",
        "order.confirmation",
        "order.handed_to_courier",
        "order.shipped",
        "order.out_for_delivery",
        "order.delivered",
        "order.cancelled",
        "order.withdrawal",
        // #69
        "order.placed",
        "order.refunded",
        // M11 T11.4 — admin/ops events
        "admin.login.succeeded",
        "admin.login.failed",
        "order.paid.ops",
        // M20 — account security
        "auth.login.locked",
        "auth.2fa_enabled",
        "auth.2fa_disabled",
        "auth.passkey_added",
        "auth.passkey_removed",
        "auth.recovery_code_used",
        "auth.new_device",
      ]),
    );
    // The kernel's events, by key, and every module's, from its manifest (M72
    // T72.8). This was a count, re-pinned by hand at every merge that added an
    // event (109 at round 8, 120 at wave 10) and blind to one event swapped for
    // another. A module's new event changes nothing here; a kernel event added,
    // removed or renamed is named, beside the one that replaced it.
    expectRegistry(everyNotificationEvent(), {
      slot: "notificationEvents",
      kernel: [
        "account.absorbed_another",
        "account.data_export_ready",
        "account.email_change_confirm",
        "account.email_change_requested",
        "account.email_changed_by_support",
        "account.email_verify",
        "account.password_changed",
        "account.password_removed",
        "account.phone_change_confirm",
        "account.phone_change_requested",
        "account.phone_change_started_by_support",
        "account.phone_changed_by_support",
        "account.phone_put_in_force_by_support",
        "account.second_factor_removed_by_support",
        "account.session_revoked",
        "account.support_access",
        "account.welcome",
        "admin.bulk_action",
        "admin.developer_role_changed",
        "admin.feature_toggled",
        "admin.login.failed",
        "admin.login.succeeded",
        "admin.secrets_provisioned",
        "admin.storage_window_alert",
        "auth.2fa_disabled",
        "auth.2fa_enabled",
        "auth.admin_password_reset",
        "auth.login.locked",
        "auth.new_device",
        "auth.otp_code",
        "auth.otp_code_sms",
        "auth.passkey_added",
        "auth.passkey_removed",
        "auth.recovery_code_used",
        "auth.suspicious_sign_in",
        "automation.provider_down",
        "automation.rate_anomaly",
        "automation.sisters_stale",
        "automation.spend_threshold",
        "automation.translation_completed",
        "automation.translation_failed",
        // M81 T81.17: what a broadcast of each class is sent as, and the word
        // to the operator who sent it.
        "broadcasts.failed",
        "broadcasts.finished",
        "broadcasts.marketing",
        "broadcasts.service",
        "export_schedule.disabled",
        "export_schedule.failing",
        "media.regeneration_completed",
        "media.scan.infected",
        "notification.channel_down",
        "notification.rate_anomaly",
        "notification.spend_threshold",
        "ops.erasure_sweep.stuck",
        "ops.export_quota.exceeded",
        "ops.media_scan.failing",
        "ops.upload_sweep.large",
        "organization.invitation_accepted",
        "organization.invitation_sent",
        "organization.membership_removed",
        "organization.membership_suspended",
        "organization.role_changed",
        "privacy.erasure_deferred",
        "remark.mention",
        "report_schedule.anomaly",
        "report_schedule.delivered",
        "report_schedule.disabled",
        "report_schedule.failed",
        "report_schedule.recovered",
        "security.ip_block.created",
        "system.event_delivery_failed",
        "system.upgrade_completed",
        "system.upgrade_failed",
        "timeline.node_confirmed",
        // #1246: the system switched a webhook subscription off.
        "webhook_subscription.disabled",
      ],
    });
  });

  it("looks events up by key", () => {
    expect(hasEventDefinition("order.confirmation")).toBe(true);
    expect(getEventDefinition("order.confirmation")?.audience.user).toBe(true);
    expect(getEventDefinition("form.lead_notification")?.audience.admin).toBe(true);
    expect(getEventDefinition("nope.missing")).toBeUndefined();
  });

  it("throws on a duplicate event key (no silent overwrite)", () => {
    const one = defineNotificationEvent({
      key: "dup.event",
      label: "One",
      audience: { user: true },
      group: "account_updates",
      transactional: true,
      channels: ["EMAIL_SMTP"],
      variables: [],
      defaults: { subject: "s", body: "b" },
    });
    const two = { ...one, label: "Two" };
    expect(() => buildRegistryForTests([one, two])).toThrow(/Duplicate notification event key/);
  });

  it("validates definitions (key format, audience, channels, defaults)", () => {
    const base = {
      key: "valid.key",
      label: "L",
      audience: { user: true },
      group: "account_updates" as const,
      transactional: true,
      channels: ["EMAIL_SMTP" as const],
      variables: [],
      defaults: { subject: "s", body: "b" },
    };
    expect(() => defineNotificationEvent({ ...base, key: "NotDotted" })).toThrow(/dotted/);
    expect(() => defineNotificationEvent({ ...base, audience: {} })).toThrow(/audience/);
    expect(() => defineNotificationEvent({ ...base, channels: [] })).toThrow(/channel/);
    expect(() =>
      defineNotificationEvent({ ...base, defaults: { subject: "", body: "b" } }),
    ).toThrow(/default subject and body/);
  });

  it("🔴 an unknown channel is refused by name, listing every kind and provider type there is (#1463)", () => {
    const refused = (): string => {
      try {
        defineNotificationEvent({
          key: "valid.key",
          label: "L",
          audience: { user: true },
          group: "account_updates",
          transactional: true,
          channels: ["EMAIL" as never],
          variables: [],
          defaults: { subject: "s", body: "b" },
        });
      } catch (error) {
        return (error as Error).message;
      }
      throw new Error("an unknown channel was accepted");
    };
    const message = refused();
    expect(message).toContain('declares channel "EMAIL"');
    // Parsed back out of the message and compared as SETS to the registries, so a
    // kind added there but not here fails, and so does a name that is no longer one.
    const listed = (label: string) =>
      new RegExp(`${label}: ([^.]+)\\.`).exec(message)?.[1]?.split(", ") ?? [];
    expect([...listed("Channel kinds")].sort()).toEqual([...CHANNEL_KINDS].sort());
    expect([...listed("Provider types")].sort()).toEqual(Object.keys(KIND_FOR_TYPE).sort());
  });

  it("refuses a consent-gated event whose copy carries no unsubscribe link (#1321)", () => {
    const marketing = {
      key: "valid.nudge",
      label: "L",
      audience: { user: true },
      group: "marketing" as const,
      transactional: false,
      channels: ["EMAIL_SMTP" as const],
      variables: ["unsubscribeUrl"],
      defaults: { subject: "s", body: '<a href="{{unsubscribeUrl}}">Unsubscribe</a>' },
    };
    expect(defineNotificationEvent(marketing).variables).toContain("unsubscribeUrl");
    // Not declared, so a template could not use it; declared and not rendered;
    // rendered in the default copy and not in a kind's own.
    expect(() => defineNotificationEvent({ ...marketing, variables: [] })).toThrow(
      /is not transactional, so every message carries a working unsubscribe/,
    );
    expect(() =>
      defineNotificationEvent({ ...marketing, defaults: { subject: "s", body: "b" } }),
    ).toThrow(/render \{\{unsubscribeUrl\}\}/);
    expect(() =>
      defineNotificationEvent({
        ...marketing,
        defaultsByKind: { inbox: { subject: "s", body: "no link" } },
      }),
    ).toThrow(/render \{\{unsubscribeUrl\}\}/);
    // A receipt needs none.
    expect(() =>
      defineNotificationEvent({ ...marketing, transactional: true, variables: [] }),
    ).not.toThrow();
  });

  it("gives both marketing reminders the link in their copy (#1321)", () => {
    for (const key of ["cart.abandoned_reminder", "customer.dormant_reminder"]) {
      const event = getEventDefinition(key)!;
      expect(event.transactional, key).toBe(false);
      expect(event.defaults.body, key).toContain('href="{{unsubscribeUrl}}"');
    }
  });

  it("declares every event's variables (drives template validation)", () => {
    for (const def of everyNotificationEvent()) {
      expect(Array.isArray(def.variables)).toBe(true);
    }
    expect(getEventDefinition("order.shipped")?.variables).toEqual(
      expect.arrayContaining(["orderNumber", "trackingCode", "courier", "estimatedDelivery"]),
    );
  });
});
