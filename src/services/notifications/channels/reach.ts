import { findIdentityOfUser } from "../../../repositories/identity/external-identity.repository.js";
import type { ChannelMessage } from "../render/contracts.js";
import type { NotificationChannelProvider } from "../providers/types.js";

/**
 * Whether one channel has anywhere to send one person, and where (M80 #1372,
 * M81 T81.15).
 *
 * Two kinds address a PERSON and find the place themselves. A push provider
 * looks for the person's devices on its own transport (`reaches`). A chat is
 * addressed by the person's subject at the identity provider the CHANNEL
 * names (`addressedIdentity`): two chat channels on one route may speak to two
 * messengers, so the subject cannot be found when the delivery is written and
 * is found here, per channel, where the message is about to be sent.
 *
 * A channel that reaches nobody is passed over: no send is made, nothing is
 * counted against it, and the route's next channel is tried. The one place
 * the worker and both test sends ask, so the three cannot answer differently.
 */
export type ChannelReach =
  | { readonly reached: true; readonly to: string }
  | { readonly reached: false; readonly reason: string };

export const NO_DEVICE_ON_CHANNEL = "recipient has no registered device on this channel";
export const NO_IDENTITY_ON_CHANNEL = "recipient has no identity at this channel's provider";

type Reaching = Pick<NotificationChannelProvider, "kind" | "reaches" | "addressedIdentity">;

/** The identity provider a chat channel addresses, or null where its config does not say. */
export function addressedIdentityOf(provider: Reaching, config: unknown): string | null {
  if (provider.kind !== "chat" || !provider.addressedIdentity) return null;
  try {
    const key = provider.addressedIdentity(config);
    return typeof key === "string" && key !== "" ? key : null;
  } catch {
    // A configuration its own provider cannot read names nobody.
    return null;
  }
}

/** `to` is what the delivery holds: an account's id for a kind that addresses a person. */
export async function reachOf(
  provider: Reaching,
  config: unknown,
  to: string,
): Promise<ChannelReach> {
  if (provider.kind === "chat") {
    const identityProvider = addressedIdentityOf(provider, config);
    const identity = identityProvider ? await findIdentityOfUser(to, identityProvider) : null;
    return identity
      ? { reached: true, to: identity.subject }
      : { reached: false, reason: NO_IDENTITY_ON_CHANNEL };
  }
  if (provider.reaches && !(await provider.reaches(to))) {
    return { reached: false, reason: NO_DEVICE_ON_CHANNEL };
  }
  return { reached: true, to };
}

/** The message as this channel is handed it: addressed to where it reaches the person. */
export function addressedTo<M extends ChannelMessage>(message: M, to: string): M {
  return message.to === to ? message : { ...message, to };
}
