import { readdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { ShippedChannelType } from "../channels/kinds.js";
import {
  assertEveryChannelTypeHasAProvider,
  findProvider,
  kindForType,
  registerProvider,
  registeredProviders,
  resolveProvider,
  typesOfKind,
  unregisterProviderForTests,
} from "./registry.js";
import { CHANNEL_KINDS, KIND_FOR_TYPE } from "../channels/kinds.js";
import { RECEIPT_SUPPORTS, type NotificationChannelProvider } from "./types.js";
import { smtpProvider } from "./smtp.provider.js";
import { inboxProvider } from "./inbox.provider.js";
import { smsTwilioProvider } from "./sms-twilio.provider.js";
import { smsIppanelProvider } from "./sms-ippanel.provider.js";
import { pushProvider } from "./push.provider.js";
import { pushFcmProvider } from "./push-fcm.provider.js";

/**
 * The claim this file exists to prove is D41.2's exit criterion: adding a
 * channel is ONE new provider file and ONE registry entry, and nothing in the
 * engine, the queue, the worker, the templates or the consent rules changes.
 *
 * That is asserted by registering a stub and using it, not by prose in a merge
 * request.
 */

const STUB_TYPE = "STUB_GATEWAY";

/**
 * The providers this repository ships, held as modules rather than read back
 * out of the registry. Rules that ask a question ABOUT the shipped set must
 * enumerate this; rules that ask about REGISTRATION use `registeredProviders()`.
 * The next test keeps the two in step.
 */
const SHIPPED: readonly NotificationChannelProvider[] = [
  smtpProvider,
  inboxProvider,
  smsTwilioProvider,
  smsIppanelProvider,
  pushProvider,
  pushFcmProvider,
];

function stub(over: Partial<NotificationChannelProvider> = {}): NotificationChannelProvider {
  return {
    type: STUB_TYPE as ShippedChannelType,
    kind: "sms",
    renderContract: "text",
    configFields: [],
    limits: { maxAttempts: 1, ratePerWindow: 10, windowSeconds: 60 },
    receipts: "none",
    send: async () => undefined,
    verify: async () => undefined,
    ...over,
  } as NotificationChannelProvider;
}

describe("the channel provider registry (M41 T41.1a, T41.1b)", () => {
  afterEach(() => unregisterProviderForTests(STUB_TYPE));

  it("EVERY ChannelType resolves to exactly one provider (AC8)", () => {
    // Walks the kernel's table of shipped types (the database enum is gone), so a member
    // added without its plugin fails here by name — at boot — rather than on
    // the first send of an event somebody routed to it.
    expect(() => assertEveryChannelTypeHasAProvider()).not.toThrow();
    for (const type of Object.keys(KIND_FOR_TYPE)) {
      expect(findProvider(type), `no provider for ${type}`).toBeDefined();
    }
  });

  it("names the missing member when one has no provider", () => {
    // Verified against the broken code: unregister a shipped type and the boot
    // check must fail SAYING WHICH, not merely fail.
    unregisterProviderForTests("EMAIL_SMTP");
    try {
      expect(() => assertEveryChannelTypeHasAProvider()).toThrow(/EMAIL_SMTP/);
    } finally {
      // The REAL provider, not a stub wearing its type. A stub restores the
      // registry's SHAPE — every type resolves again — while quietly emptying
      // its CONTENT, and every later test in this file that reads a provider's
      // fields then passes over nothing. That is how the #918 census below was
      // green for two runs. (lane contract, 2026-09-19.)
      registerProvider(smtpProvider);
    }
  });

  it("adding a channel is one provider object and one register call (AC12)", () => {
    const before = registeredProviders().length;
    registerProvider(stub());
    expect(registeredProviders()).toHaveLength(before + 1);
    // And it is immediately usable through every seam the engine reads: the
    // resolver, the kind lookup, and the kind's candidate list.
    expect(resolveProvider(STUB_TYPE).renderContract).toBe("text");
    expect(kindForType(STUB_TYPE)).toBe("sms");
    expect(typesOfKind("sms")).toContain(STUB_TYPE);
  });

  it("refuses a provider whose declared kind is not registered", () => {
    expect(() => registerProvider(stub({ kind: "carrier-pigeon" as never }))).toThrow(
      /unregistered channel kind/,
    );
  });

  it("refuses a provider that declares no render contract (T41.1c AC6)", () => {
    expect(() => registerProvider(stub({ renderContract: "" as never }))).toThrow(
      /no valid render contract/,
    );
  });

  it("🔒 refuses a field declared both a secret and the scope of one (#918)", () => {
    // `scopesSecret` means "changing this invalidates the stored credential".
    // A credential that scoped itself would have to be re-supplied in order to
    // be changed — the operator would need the password to set the password —
    // which is not the property being protected, and it is the kind of
    // declaration that reads sensible until somebody tries it.
    expect(() =>
      registerProvider(
        stub({
          configFields: [
            {
              name: "password",
              labelKey: "x",
              type: "string",
              required: true,
              secret: true,
              scopesSecret: true,
            },
          ],
        }),
      ),
    ).toThrow(/a credential cannot be its own scope|both a secret and a field the credential/);
  });

  it("🔒 refuses a field declared both required and written by the system alone (M81 review A2)", () => {
    // No request may write a system-owned field, so a channel that needed one
    // could never be created through the API.
    const field = { name: "webhookSecret", labelKey: "x", type: "string", secret: true } as const;
    expect(() =>
      registerProvider(stub({ configFields: [{ ...field, required: true, systemOwned: true }] })),
    ).toThrow(/both required and written by the system alone/);
    // The other direction: the same field, optional, is a declaration like any other.
    expect(() =>
      registerProvider(stub({ configFields: [{ ...field, required: false, systemOwned: true }] })),
    ).not.toThrow();
  });

  it("🔒 every shipped provider's host-shaped fields scope their credential (#918)", () => {
    // The census half. A provider whose config names an endpoint and does NOT
    // declare it `scopesSecret` is a second #918 waiting to be reported — the
    // issue says so in as many words: "the same shape applies to every provider
    // whose config names an endpoint".
    //
    // Twilio's base URL is a constant today, which is why SMTP was the
    // reachable case; if one is ever added to a config, this fails rather than
    // waiting for somebody to notice.
    //
    // It reads SHIPPED rather than `registeredProviders()` on purpose: the
    // registry is mutable, this file mutates it, and a census that enumerates
    // a set another test can empty proves nothing.
    const ENDPOINT_SHAPED = /^(host|url|endpoint|baseUrl|apiBase|accountSid|region|server)$/i;
    const offenders: string[] = [];
    for (const provider of SHIPPED) {
      const holdsSecret = provider.configFields.some((field) => field.secret);
      if (!holdsSecret) continue;
      for (const field of provider.configFields) {
        if (ENDPOINT_SHAPED.test(field.name) && !field.scopesSecret) {
          offenders.push(`${provider.type}.${field.name}`);
        }
      }
    }
    expect(
      offenders,
      "a provider holding a credential names an endpoint that does not scope it. Declare " +
        "`scopesSecret: true`, or rename the field if it is not a destination (#918).\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("the census above enumerates every provider file that ships (#918)", () => {
    // `SHIPPED` is hand-written, so it can go stale the day somebody adds a
    // fifth provider — and a census silently skipping the new file is the
    // failure the census exists to prevent. The directory is the authority.
    const here = dirname(fileURLToPath(import.meta.url));
    const onDisk = readdirSync(here)
      .filter((name) => name.endsWith(".provider.ts"))
      .sort();
    expect(
      onDisk,
      "a provider file ships that the #918 census does not read. Add it to SHIPPED.",
    ).toHaveLength(SHIPPED.length);
    // And each one is registered, so SHIPPED cannot drift into naming modules
    // that no longer reach the engine.
    for (const provider of SHIPPED) {
      expect(findProvider(provider.type), `${provider.type} is not registered`).toBeDefined();
    }
  });

  it("refuses two providers claiming one channel type", () => {
    registerProvider(stub());
    expect(() => registerProvider(stub({ kind: "sms" }))).toThrow(/Two notification providers/);
  });

  it("refuses a provider whose kind disagrees with KIND_FOR_TYPE", () => {
    // `events/define.ts` maps a type to its kind through the static table
    // because an event definition must not import a provider. This is what
    // stops the two drifting — and a disagreement would route an event's
    // templates to the wrong group, silently.
    expect(() =>
      registerProvider(stub({ type: "EMAIL_SMTP" as ShippedChannelType, kind: "sms" })),
    ).toThrow(/KIND_FOR_TYPE/);
  });

  it("keeps the static kind table in step with the shipped providers", () => {
    for (const type of Object.keys(KIND_FOR_TYPE)) {
      expect(KIND_FOR_TYPE[type], `no kind mapped for ${type}`).toBeDefined();
      expect(findProvider(type)?.kind).toBe(KIND_FOR_TYPE[type]);
    }
  });

  it("declares a provider for every kind this build ships", () => {
    // `chat` is the one kind the kernel lists and ships no provider of (M81
    // T81.15, D81.13): a messenger's bot is a module's. Named, and asserted
    // empty, so a kernel provider of it, or a second kind without one, fails.
    const A_MODULE_BRINGS: readonly string[] = ["chat"];
    for (const kind of CHANNEL_KINDS) {
      if (A_MODULE_BRINGS.includes(kind)) expect(typesOfKind(kind), kind).toEqual([]);
      else expect(typesOfKind(kind).length, `no provider of kind ${kind}`).toBeGreaterThan(0);
    }
  });

  /**
   * M51 T51.4a (#342 AC6) — the support matrix, asserted rather than written
   * down.
   *
   * The DoD asks that a NEW provider must answer whether it reports delivery.
   * The interface makes that a compile error; this makes it a test failure for
   * a value that type-checks but is not one of the two, and the pair is what
   * closes it — `receipts: "yes"` would satisfy the compiler under a cast and
   * nothing else would catch it.
   */
  it("every shipped provider declares whether it reports delivery (#342 AC6)", () => {
    for (const provider of registeredProviders()) {
      expect(RECEIPT_SUPPORTS, `${provider.type} declares "${provider.receipts}"`).toContain(
        provider.receipts,
      );
    }
    // Non-vacuous, and it is the matrix itself: without one of each, "declared
    // per provider" would be a rule with only one answer in it.
    const declared = registeredProviders().map((p) => p.receipts);
    expect(declared).toContain("none");
    expect(declared).toContain("webhook");
    expect(declared).toContain("poll");
  });

  it("refuses a provider that says it is polled and cannot be (M80 T80.17)", () => {
    const fetchReceipts = async () => [];
    // No reader: every message it sends would wait for a question nobody can ask.
    expect(() =>
      registerProvider(stub({ receipts: "poll", receiptPoll: { messagesPerRun: 5 } })),
    ).toThrow(/receipts: "poll"/);
    // A reader and no rate: the engine would not know how much it may ask.
    expect(() => registerProvider(stub({ receipts: "poll", fetchReceipts }))).toThrow(
      /receipts: "poll"/,
    );
    expect(() =>
      registerProvider(
        stub({ receipts: "poll", fetchReceipts, receiptPoll: { messagesPerRun: 0 } }),
      ),
    ).toThrow(/receipts: "poll"/);
  });

  it("refuses a provider whose receipt support is not one of the three", () => {
    expect(() => registerProvider(stub({ receipts: "maybe" as never }))).toThrow(
      /declares receipt support/,
    );
  });
});
