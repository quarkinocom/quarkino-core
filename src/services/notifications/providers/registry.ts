import { composedDerived } from "../../../modules/composed.js";
import { KIND_FOR_TYPE, type ChannelKind } from "../channels/kinds.js";
import { assertChannelProvider } from "./define.js";
import { KERNEL_CHANNEL_PROVIDERS } from "./kernel.js";
import type { NotificationChannelProvider } from "./types.js";

/**
 * The channel-provider registry (M41 T41.1a, T41.1b).
 *
 * Resolves a channel's `type` to the plugin that speaks it. Since M81 T81.15
 * the set is what the composition holds: the kernel contributes the six it
 * ships (`KERNEL_CHANNEL_PROVIDERS` in `kernel.ts`, through `notificationChannelProviders`)
 * and a module contributes its own the same way, so adding a channel is one
 * provider object and one line in a manifest. The notify() core, the queue and
 * the worker never change. Where nothing was composed (a script, a unit test
 * calling a service) the kernel's six answer.
 *
 * A type a stored channel names and no composed unit declares resolves to
 * nothing here: the channel is listed as unavailable, and a send through it is
 * recorded as refused (`unavailableChannels`, below).
 */

function buildRegistry(
  providers: readonly NotificationChannelProvider[],
): ReadonlyMap<string, NotificationChannelProvider> {
  const map = new Map<string, NotificationChannelProvider>();
  for (const provider of providers) {
    assertChannelProvider(provider);
    if (map.has(provider.type)) throw twoClaim(provider.type);
    map.set(provider.type, provider);
  }
  return map;
}

const twoClaim = (type: string) =>
  new Error(
    `Two notification providers claim channel type "${type}" — the second would win ` +
      "invisibly, and which one that is would depend on import order.",
  );

const COMPOSED = composedDerived<
  NotificationChannelProvider,
  ReadonlyMap<string, NotificationChannelProvider>
>("notificationChannelProviders", () => KERNEL_CHANNEL_PROVIDERS, buildRegistry);

// The test seam's own state: providers every composition answers with as
// well, and types it answers without. A shipped type can be taken out, which
// `composedMap`'s overlay cannot do, and the boot check's test needs it.
const added = new Map<string, NotificationChannelProvider>();
const removed = new Set<string>();
let seamVersion = 0;
const views = new WeakMap<
  ReadonlyMap<string, NotificationChannelProvider>,
  { version: number; map: ReadonlyMap<string, NotificationChannelProvider> }
>();

function providers(): ReadonlyMap<string, NotificationChannelProvider> {
  const composed = COMPOSED();
  if (added.size === 0 && removed.size === 0) return composed;
  const cached = views.get(composed);
  if (cached?.version === seamVersion) return cached.map;
  const map = new Map(composed);
  for (const type of removed) map.delete(type);
  for (const [type, provider] of added) map.set(type, provider);
  views.set(composed, { version: seamVersion, map });
  return map;
}

/**
 * Test seam: a provider every composition answers with as well, held to the
 * contract a contributed one is (`defineChannelProvider`). What registering by
 * name was until M81 T81.15; a module contributes its provider instead. Pair
 * with {@link unregisterProviderForTests}.
 */
export function registerProvider(provider: NotificationChannelProvider): void {
  assertChannelProvider(provider);
  // The clash check comes LAST, deliberately: a provider that is malformed
  // should be refused for being malformed, not for colliding with the one that
  // is already there — the second message would send the reader looking in the
  // wrong place.
  const existing = providers().get(provider.type);
  if (existing && existing !== provider) throw twoClaim(provider.type);
  removed.delete(provider.type);
  added.set(provider.type, provider);
  seamVersion += 1;
}

/** Remove a provider. Test seam only — see `providers/registry.test.ts`. */
export function unregisterProviderForTests(type: string): void {
  added.delete(type);
  removed.add(type);
  seamVersion += 1;
}

export function findProvider(type: string): NotificationChannelProvider | undefined {
  return providers().get(type);
}

export function resolveProvider(type: string): NotificationChannelProvider {
  const provider = providers().get(type);
  if (!provider) {
    throw new Error(`No notification provider registered for channel type: ${type}`);
  }
  return provider;
}

/** Every provider here, the kernel's first and in its order. */
export function registeredProviders(): NotificationChannelProvider[] {
  return [...providers().values()];
}

/** The kind a channel type belongs to, or undefined where no unit declares the type. */
export function kindForType(type: string): ChannelKind | undefined {
  return providers().get(type)?.kind;
}

/**
 * The transport a row records when no channel was chosen (a skipped send).
 *
 * The first provider of the kind: a skipped SMS is not an `EMAIL_SMTP` row. A
 * kind no composed module provides keeps the historical `EMAIL_SMTP`, because
 * the column is required and a made-up name would be worse than a wrong one.
 */
export function transportTypeForKind(kind: ChannelKind): string {
  return typesOfKind(kind)[0] ?? "EMAIL_SMTP";
}

/** Every type of one kind — the candidates a destination match picks from. */
export function typesOfKind(kind: ChannelKind): string[] {
  return registeredProviders()
    .filter((p) => p.kind === kind)
    .map((p) => p.type);
}

/**
 * Every type the kernel ships has its provider here (T41.1a AC8).
 *
 * The kernel is always composed, so this fails only where a shipped provider
 * was taken out of its list: by name, rather than on the first send of an
 * event somebody routed to it. It walks the shipped table and not the database
 * enum, which is on its way out (M81 T81.15).
 */
export function assertEveryChannelTypeHasAProvider(): void {
  const here = providers();
  const missing = Object.keys(KIND_FOR_TYPE).filter((type) => !here.has(type));
  if (missing.length > 0) {
    throw new Error(
      `ChannelType ${missing.join(", ")} has no registered notification provider. Every type the ` +
        "kernel ships must resolve to exactly one plugin — add the provider file and its entry " +
        "in KERNEL_CHANNEL_PROVIDERS, or remove the type.",
    );
  }
}
