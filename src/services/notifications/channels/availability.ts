import { logger } from "../../../lib/logger.js";
import type { Composition } from "../../../modules/composed.js";
import { listChannels } from "../../../repositories/notifications/notification.repository.js";
import type { NotificationChannelProvider } from "../providers/types.js";

/**
 * The stored channels whose provider is not composed here (M81 T81.15).
 *
 * A channel names its provider by type, and since the type is text a row can
 * outlive the module that brought the provider: an instance that stops
 * composing a messenger's module still holds its channels. That is reported,
 * not refused. Stopping the boot would take email and SMS down with a bot, and
 * deleting or rewriting the row would lose a configuration the operator gets
 * back by composing the module again. So the row is left as it is and is
 * simply not used: the registry resolves its type to nothing, the kind's
 * candidates do not include it, the back office lists it with
 * `available: false`, and a delivery whose route names it records the attempt
 * as refused and tries the next channel.
 */
export interface UnavailableChannel {
  id: string;
  name: string;
  type: string;
  isActive: boolean;
}

export async function unavailableChannels(composition: Composition): Promise<UnavailableChannel[]> {
  const declared = new Set(
    composition
      .slot<NotificationChannelProvider>("notificationChannelProviders")
      .entries.map((provider) => provider.type),
  );
  return (await listChannels())
    .filter((channel) => !declared.has(channel.type))
    .map(({ id, name, type, isActive }) => ({ id, name, type, isActive }));
}

/**
 * The kernel's `lifecycle.verify`: say, once per boot, which channels this
 * instance holds and cannot use. Never a throw.
 */
export async function reportUnavailableChannels(composition: Composition): Promise<void> {
  const unavailable = await unavailableChannels(composition);
  if (unavailable.length === 0) return;
  logger.warn(
    { channels: unavailable.map(({ id, name, type }) => ({ id, name, type })) },
    "notification channels name a provider no composed module declares: each is switched off " +
      "until its module is composed again, and a send through one is recorded as refused",
  );
}
