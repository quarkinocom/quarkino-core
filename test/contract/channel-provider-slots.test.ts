import { describe, expect, it } from "vitest";
import { runInComposition, type Composition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import type { Contributions } from "../../src/modules/contributions.js";
import { defineModule } from "../../src/modules/define.js";
import { MODULES } from "../../src/modules/index.js";
import { KERNEL_PROVIDERS } from "../../src/modules/kernel/providers.js";
import { selectModules } from "../../src/modules/selection.js";
import type { ModuleDefinition } from "../../src/modules/types.js";
import { KIND_FOR_TYPE } from "../../src/services/notifications/channels/kinds.js";
import { defineChannelProvider } from "../../src/services/notifications/providers/define.js";
import { KERNEL_CHANNEL_PROVIDERS } from "../../src/services/notifications/providers/kernel.js";
import {
  findProvider,
  kindForType,
  registeredProviders,
  typesOfKind,
} from "../../src/services/notifications/providers/registry.js";
import type { NotificationChannelProvider } from "../../src/services/notifications/providers/types.js";
import { sampleChannelProvider } from "../fixtures/modules/sample/contributions.js";
import { sampleModule } from "../fixtures/modules/sample/module.js";

/**
 * The `notificationChannelProviders` slot's contract (M81 T81.15).
 *
 * A way of reaching a person is a provider a unit contributes: the kernel its
 * six, a module its own, held to one definition and keyed by the type a
 * channel row stores. The probe below is a provider no unit ships, composed
 * from a module made here, so what is asserted is what the composition does
 * with a provider it has never seen.
 */

// The modules an instance runs by default. `chat_bots` is opt-in (M81 T81.16)
// and brings a provider of its own, which `test/integration/chat-bots-*.test.ts`
// hold; what is asserted here is the kernel's six and a probe's.
const FIRST_PARTY = MODULES.modules.filter((module) => !module.optIn);
const compose = (...modules: ModuleDefinition[]): Composition =>
  composeUnits(selectModules([...FIRST_PARTY, ...modules]).units);

const providerOf = (
  type: string,
  changes: Partial<NotificationChannelProvider> = {},
): NotificationChannelProvider => ({
  type,
  kind: "sms",
  renderContract: "text",
  configFields: [],
  limits: { maxAttempts: 1, ratePerWindow: 10, windowSeconds: 60 },
  receipts: "none",
  send: () => Promise.resolve(),
  verify: () => Promise.resolve(),
  ...changes,
});

const probe = (contributes: Contributions, id = "probe_channels") =>
  defineModule({
    id,
    label: "Probe channels",
    description: "Contributes a channel provider, to be composed or refused.",
    dependsOn: [],
    contributes,
  });
const refusal = (...modules: ModuleDefinition[]): string | null => {
  try {
    compose(...modules);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
};

describe("what a definition is held to", () => {
  it("accepts the provider every refusal below changes one thing of, and returns it as given", () => {
    const given = providerOf("PROBE_GATEWAY");
    expect(defineChannelProvider(given)).toBe(given);
  });

  it("refuses a type that is not upper-case letters, digits and underscores", () => {
    for (const type of ["", "X", "probe_gateway", "PROBE-GATEWAY", "PROBE.GATEWAY", "9LIVES"]) {
      expect(() => defineChannelProvider(providerOf(type)), type).toThrow(/its type is 2 to 40/);
    }
    expect(() => defineChannelProvider(providerOf("A".repeat(41)))).toThrow(/its type is 2 to 40/);
  });

  it("refuses a kind the kernel does not list: a module adds a provider, never a kind", () => {
    expect(() =>
      defineChannelProvider(providerOf("PROBE_GATEWAY", { kind: "carrier_pigeon" as never })),
    ).toThrow(/unregistered channel kind/);
  });

  it("refuses a provider that cannot send or cannot verify", () => {
    expect(() =>
      defineChannelProvider(providerOf("PROBE_GATEWAY", { send: undefined as never })),
    ).toThrow(/does not implement `send` and `verify`/);
    expect(() =>
      defineChannelProvider(providerOf("PROBE_GATEWAY", { verify: "yes" as never })),
    ).toThrow(/does not implement `send` and `verify`/);
  });

  it("refuses a chat provider that does not say which identity it addresses, and any other that does", () => {
    const chat = { kind: "chat", renderContract: "chat" } as const;
    expect(() => defineChannelProvider(providerOf("PROBE_BOT", chat))).toThrow(
      /is of the chat kind but has no `addressedIdentity`/,
    );
    expect(() =>
      defineChannelProvider(providerOf("PROBE_BOT", { ...chat, addressedIdentity: () => "probe" })),
    ).not.toThrow();
    expect(() =>
      defineChannelProvider(providerOf("PROBE_GATEWAY", { addressedIdentity: () => "probe" })),
    ).toThrow(/Only a chat is addressed by an outside identity/);
  });
});

describe("the kernel's six, through the slot", () => {
  it("the kernel contributes exactly the providers its registry lists, in its order", () => {
    expect(KERNEL_PROVIDERS.notificationChannelProviders).toBe(KERNEL_CHANNEL_PROVIDERS);
    const composed = compose().slot<NotificationChannelProvider>("notificationChannelProviders");
    expect(composed.owned.map((owned) => [owned.owner, owned.entry.type])).toEqual(
      KERNEL_CHANNEL_PROVIDERS.map((provider) => ["kernel", provider.type]),
    );
  });

  it("they are the six types the shipped table names, each of the kind it says", () => {
    expect(KERNEL_CHANNEL_PROVIDERS.map((provider) => provider.type).sort()).toEqual(
      Object.keys(KIND_FOR_TYPE).sort(),
    );
    for (const provider of KERNEL_CHANNEL_PROVIDERS) {
      expect(provider.kind, provider.type).toBe(KIND_FOR_TYPE[provider.type]);
    }
  });

  it("with nothing composed the registry answers with the six, as a script or a unit test reads it", () => {
    expect(registeredProviders()).toEqual([...KERNEL_CHANNEL_PROVIDERS]);
  });

  it("the kernel ships no provider of the chat kind: a module brings one", () => {
    expect(runInComposition(compose(), () => typesOfKind("chat"))).toEqual([]);
  });
});

describe("what composes", () => {
  it("composes a unit's provider, and every seam the engine reads answers with it", () => {
    const own = defineChannelProvider(providerOf("PROBE_GATEWAY"));
    const composition = compose(probe({ notificationChannelProviders: [own] }));
    runInComposition(composition, () => {
      expect(findProvider("PROBE_GATEWAY")).toBe(own);
      expect(kindForType("PROBE_GATEWAY")).toBe("sms");
      expect(typesOfKind("sms")).toEqual(["SMS_TWILIO", "SMS_IPPANEL", "PROBE_GATEWAY"]);
      // The kernel's first and in its order, the module's after them.
      expect(registeredProviders().map((provider) => provider.type)).toEqual([
        ...KERNEL_CHANNEL_PROVIDERS.map((provider) => provider.type),
        "PROBE_GATEWAY",
      ]);
    });
  });

  it("answers nothing for a type no composed unit declares", () => {
    expect(
      runInComposition(compose(), () => findProvider(sampleChannelProvider.type)),
    ).toBeUndefined();
    expect(
      runInComposition(compose(sampleModule), () => findProvider(sampleChannelProvider.type)),
    ).toBe(sampleChannelProvider);
  });

  it("AC3: a type two units declare is refused, naming both", () => {
    const message = refusal(
      sampleModule,
      probe({ notificationChannelProviders: [providerOf(sampleChannelProvider.type)] }),
    );
    expect(message).toMatch(
      /"SAMPLE_GATEWAY" is contributed to notificationChannelProviders twice/,
    );
    expect(message).toMatch(/by "sample" and by "probe_channels"/);
  });

  it("AC3: a module declaring a type the kernel ships is refused the same way", () => {
    const message = refusal(
      probe({ notificationChannelProviders: [providerOf("EMAIL_SMTP", { kind: "email" })] }),
    );
    expect(message).toMatch(/"EMAIL_SMTP" is contributed to notificationChannelProviders twice/);
    expect(message).toMatch(/by "kernel" and by "probe_channels"/);
  });

  it("AC3: two modules other than the sample declaring one type are refused, and one alone is not", () => {
    const first = probe({ notificationChannelProviders: [providerOf("SHARED_GATEWAY")] }, "one");
    const second = probe({ notificationChannelProviders: [providerOf("SHARED_GATEWAY")] }, "two");
    expect(refusal(first)).toBeNull();
    expect(refusal(first, second)).toMatch(/SHARED_GATEWAY/);
  });

  it("refuses an entry that was never held to the definition's rules, naming the unit", () => {
    const message = refusal(
      probe({ notificationChannelProviders: [providerOf("PROBE_BOT", { kind: "chat" })] }),
    );
    expect(message).toMatch(/"probe_channels" contributes "PROBE_BOT"/);
    expect(message).toMatch(/has no `addressedIdentity`/);
  });
});
