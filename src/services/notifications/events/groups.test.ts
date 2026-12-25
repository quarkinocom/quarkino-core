import { describe, expect, it } from "vitest";
import { defineNotificationEvent } from "./define.js";
import {
  MANDATORY_GROUPS,
  NOTIFICATION_GROUPS,
  NOTIFICATION_GROUP_KEYS,
  isNotificationGroupKey,
} from "./groups.js";
import { everyNotificationEvent } from "./registry.js";
import { composeFirstParty, firstPartyI18n } from "../../../../test/helpers/composition.js";

// The notification events are the modules' (M76 D76.4): this file reads them with no app.
await composeFirstParty();
const { messages: firstPartyMessages } = await firstPartyI18n();

/**
 * The guards that make event grouping durable rather than a one-time tidy-up
 * (M51 T51.1a, #344).
 *
 * Three properties, and each of them is a bug that is otherwise silent:
 *
 * 1. **An event with no group, or a group nobody declared.** It would be a
 *    notification outside every preference and every digest — invisible on the
 *    surface that exists to describe it.
 * 2. **The mandatory boundary moving.** Adding an event to a mandatory group
 *    grants it a mandate the owner never gave it, and nothing about the diff
 *    would say so. The list below is what makes that edit deliberate.
 * 3. **`marketing` disagreeing with `transactional`.** They are two statements
 *    of one fact; `consent.ts` reads one at send time and the preference surface
 *    reads the other, so a disagreement is a message sent to somebody the
 *    surface told nobody was being written to.
 */

/**
 * Every event a recipient may NEVER switch off, pinned by key.
 *
 * Derived from the groups at runtime and compared against this list, rather than
 * generated from it: the point is that **growing the mandatory set is an edit to
 * this file**. An event added to `money` next year fails here, and whoever added
 * it either states the case or moves it — which is the "nobody ever sees the
 * whole list" failure D51.1 rejected the per-event flag to avoid.
 *
 * D51.1's two categories (the owner's) and D51.10's third (the owner's, via the
 * coordinator, 2026-09-02).
 */
const MANDATORY_EVENT_KEYS: readonly string[] = [
  // --- account security: getting in, and being told the way in changed -----
  "auth.otp_code",
  "auth.otp_code_sms",
  // #803 — SECURITY, and the strongest case in the group: this message IS the
  // way back into the account (D51.10's third category as well as D51.1's
  // first). A recipient who could switch it off could switch off their own
  // recovery path.
  "auth.admin_password_reset",
  "auth.2fa_enabled",
  "auth.2fa_disabled",
  // F-009 — SECURITY, on `auth.2fa_enabled`/`auth.2fa_disabled`'s reasoning: a
  // passkey is a second factor, and a way past the second step added or taken
  // away is exactly what its owner must not be able to stop hearing about.
  "auth.passkey_added",
  "auth.passkey_removed",
  "auth.recovery_code_used",
  "auth.new_device",
  // M64 T64.5 — SECURITY, on `auth.new_device`'s reasoning exactly. It tells
  // the account holder that a sign-in did not look like theirs and names the
  // one action that ends it. A recipient who could switch this off could switch
  // off the only warning they get about somebody else being in their account.
  "auth.suspicious_sign_in",
  "account.support_access",
  "account.session_revoked",
  // #816 — SECURITY. Moving the sign-in address moves the ACCOUNT, and this is
  // the last message the old address will ever be sent. A recipient who could
  // switch it off would learn what happened only by no longer being able to
  // sign in.
  "account.email_changed_by_support",
  // F-277 — SECURITY, on the email change's reasoning: it is the only message
  // that reaches the real owner when somebody else asked support to take the
  // second step away.
  "account.second_factor_removed_by_support",
  // F-068 — the same, for the number: a way in wherever sign-in by phone is on.
  "account.phone_changed_by_support",
  // #252 — the same: support asked to move the number, and the owner must hear.
  "account.phone_change_started_by_support",
  // #252 — the same: a number put in force for a lost phone, sessions ended.
  "account.phone_put_in_force_by_support",
  // #805 — SECURITY, and the one this group was written for: the comment on
  // `account_security` in groups.ts says "there is no password-change event
  // today; when one is added it belongs here". It is the notice that the way in
  // changed, sent to somebody who may not have been the one who changed it.
  "account.password_changed",
  // M81 review Q4 — SECURITY, the other half of the notice above: the way in
  // changed by losing one. A removal ends no session, so this message is the
  // only thing that reaches the account's holder when it was made from a
  // session somebody else holds. The owner's answer: the notice is sent.
  "account.password_removed",
  // M81 review A3 — SECURITY. A merge adds ways of signing in to the surviving
  // account (a messenger identity among them) on somebody else's word: a
  // provider's, or an operator's. Its holder is the only person who knows
  // whether the other account was theirs, and one who could switch this off
  // would learn of a way in they never linked by finding it used.
  "account.absorbed_another",
  "account.email_change_requested",
  "account.email_change_confirm",
  // #1086 — SECURITY, the phone's half of the pair above. The notice goes to
  // the account's email because a sign-in identifier is being moved; the code
  // goes to the new number because it is the proof. A recipient who could
  // switch off the first would not hear that their number was being taken, and
  // one who could switch off the second could never complete the change.
  "account.phone_change_requested",
  "account.phone_change_confirm",
  "account.email_verify",
  // --- money: it moved, it failed to, or it came back ----------------------
  "wallet.credited",
  "wallet.debited",
  // M81 T81.8 — MONEY. The payer is told that what they paid was taken, or
  // that an operator refused it and why. It is the only answer a transfer by
  // receipt ever gets, so a payer who could switch it off would not know
  // whether to pay again.
  "payments.confirmed",
  "payments.rejected",
  "invoice.overdue",
  "claim.finalised",
  "membership.charge_upcoming",
  "membership.charge_failed",
  "membership.charge_failed_final",
  "membership.mandate_changed",
  // --- the message IS the thing (D51.10) -----------------------------------
  "content.gated_download",
  // F-133: a guest's bought file, and their one way to it.
  "order.download_ready",
  "organization.invitation_sent",
  "newsletter.confirm",
  // ⚠️ A FOURTH member, placed here provisionally and reported to the
  // coordinator on 2026-09-02 rather than decided in this worktree. The owner
  // named three. This one passes the owner's own test — suppressing it stops a
  // feature rather than degrading one, because the export is a link that
  // expires and a person never told is a person who never collects it — and the
  // event's own description in `account.events.ts` already says "Never
  // silenceable: it answers a legal request the person made". Mandatory is the
  // safe error, so it sits here until the ruling arrives; moving it is one line
  // here and one in `account.events.ts`.
  "account.data_export_ready",
];

describe("notification event groups", () => {
  it("declares a closed vocabulary, and refuses anything outside it", () => {
    expect(NOTIFICATION_GROUP_KEYS.length).toBeGreaterThan(0);
    for (const key of NOTIFICATION_GROUP_KEYS) {
      expect(isNotificationGroupKey(key)).toBe(true);
    }
    expect(isNotificationGroupKey("not_a_group")).toBe(false);
  });

  it("gives every group a label and a description key", () => {
    for (const key of NOTIFICATION_GROUP_KEYS) {
      const group = NOTIFICATION_GROUPS[key];
      expect(group.labelKey, `${key} needs a labelKey`).toMatch(/^notification\.group\./);
      expect(group.descriptionKey, `${key} needs a descriptionKey`).toMatch(
        /^notification\.group\./,
      );
    }
  });

  it("resolves every group's label and description in BOTH catalogues (#344 AC6)", () => {
    // The parity test proves en and fa carry the same keys; it cannot prove the
    // keys this file NAMES are among them. A `labelKey` pointing at nothing
    // renders as the key itself on somebody's settings screen.
    const missing: string[] = [];
    for (const [locale, catalogue] of [
      ["en", firstPartyMessages("en")],
      ["fa", firstPartyMessages("fa")],
    ] as const) {
      for (const key of NOTIFICATION_GROUP_KEYS) {
        const { labelKey, descriptionKey } = NOTIFICATION_GROUPS[key];
        for (const messageKey of [labelKey, descriptionKey]) {
          if (!catalogue[messageKey]?.trim()) missing.push(`${locale}: ${messageKey}`);
        }
      }
    }
    expect(missing, `group messages missing from a catalogue:\n${missing.join("\n")}`).toEqual([]);
  });

  it("gives EVERY registered event exactly one declared group (#344 AC1)", () => {
    const ungrouped = everyNotificationEvent()
      .filter((def) => !def.group || !isNotificationGroupKey(def.group))
      .map((def) => def.key);
    expect(
      ungrouped,
      `these events declare no group, or one the vocabulary does not know:\n${ungrouped.join("\n")}`,
    ).toEqual([]);
  });

  it("refuses a definition with no group, naming the event (#344 AC5)", () => {
    const base = {
      key: "valid.key",
      label: "L",
      audience: { user: true },
      transactional: true,
      channels: ["EMAIL_SMTP" as const],
      variables: [],
      defaults: { subject: "s", body: "b" },
    };
    // The cast is the point: this is the shape a definition written WITHOUT the
    // field has, and the guard has to catch it as a value rather than trusting
    // that the compiler ran.
    expect(() =>
      defineNotificationEvent({ ...base } as unknown as Parameters<
        typeof defineNotificationEvent
      >[0]),
    ).toThrow(/valid\.key.*group/s);
  });

  it("refuses a group the vocabulary does not declare, naming both (#344 AC2)", () => {
    expect(() =>
      defineNotificationEvent({
        key: "valid.key",
        label: "L",
        audience: { user: true },
        group: "invented_group",
        transactional: true,
        channels: ["EMAIL_SMTP"],
        variables: [],
        defaults: { subject: "s", body: "b" },
      } as unknown as Parameters<typeof defineNotificationEvent>[0]),
    ).toThrow(/valid\.key.*invented_group/s);
  });

  it("pins the mandatory set, so widening it is a deliberate edit (#341 AC3)", () => {
    const mandatory = everyNotificationEvent()
      .filter((def) => NOTIFICATION_GROUPS[def.group].mandatory)
      .map((def) => def.key)
      .sort();
    expect(
      mandatory,
      "the set a recipient may never switch off has changed. If that is intended, edit " +
        "MANDATORY_EVENT_KEYS and say in the merge request which category the new member is in " +
        "— security, money, or 'the message IS the thing'. If it is not intended, the event is " +
        "in the wrong group.",
    ).toEqual([...MANDATORY_EVENT_KEYS].sort());
  });

  it("keeps the mandatory GROUPS to the three the owner named", () => {
    expect([...MANDATORY_GROUPS].sort()).toEqual([
      "account_security",
      "essential_delivery",
      "money",
    ]);
  });

  it("agrees with consent.ts about what is marketing (#344 AC4)", () => {
    // `transactional: false` is what `consent.ts` gates on at send time; the
    // group's `marketing` flag is what the preference surface defaults from.
    // They are one fact stated twice, so they are compared rather than trusted.
    const disagreements = everyNotificationEvent()
      .filter((def) => NOTIFICATION_GROUPS[def.group].marketing === def.transactional)
      .map(
        (def) =>
          `${def.key}: transactional=${def.transactional} but group "${def.group}" declares ` +
          `marketing=${NOTIFICATION_GROUPS[def.group].marketing}`,
      );
    expect(
      disagreements,
      `an event and its group disagree about consent:\n${disagreements.join("\n")}`,
    ).toEqual([]);
  });

  it("digests nothing mandatory (#346 AC3)", () => {
    // Read from the same declaration #341 uses, never a second list: a security
    // alert or a failed payment held back for an hour is the failure a digest
    // must not be able to cause.
    const digestibleMandatory = NOTIFICATION_GROUP_KEYS.filter(
      (key) => NOTIFICATION_GROUPS[key].mandatory && NOTIFICATION_GROUPS[key].digestible !== false,
    );
    expect(digestibleMandatory).toEqual([]);
  });

  it("gives every digestible group a positive window", () => {
    for (const key of NOTIFICATION_GROUP_KEYS) {
      const { digestible } = NOTIFICATION_GROUPS[key];
      if (digestible !== false) {
        expect(digestible.windowMinutes, `${key} window`).toBeGreaterThan(0);
      }
    }
  });

  it("is non-vacuous — every group has at least one event in it", () => {
    // A green sweep over an empty set is the failure mode of every derived
    // check. A group nobody files an event under is a row on a preference screen
    // that switches off nothing.
    const used = new Set(everyNotificationEvent().map((def) => def.group));
    const empty = NOTIFICATION_GROUP_KEYS.filter((key) => !used.has(key));
    expect(empty, `groups with no events: ${empty.join(", ")}`).toEqual([]);
  });
});
