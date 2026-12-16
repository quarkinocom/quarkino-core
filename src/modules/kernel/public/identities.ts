/**
 * Outside identities, as a module sees them (M81 T81.11, D81.9).
 *
 * A module that talks to another system (a messenger's bot, a partner's
 * sign-on) declares that system as a provider (`defineIdentityProvider`,
 * contributed through `identityProviders`) and names a person by the system's
 * own id for them.
 *
 * 🔒 **Every function of `identityApi` takes the module's word for who it is
 * talking to.** Before a call, the module has itself verified that the request
 * in its hands comes from the provider and is about that subject: the
 * provider's signature on a callback, a webhook's secret compared in constant
 * time. A subject read from a request nobody verified is a way into any
 * account. `docs/identities.md` says what a module must have checked.
 */
import {
  attachVerifiedPhone,
  findByIdentity,
  linkIdentity,
  setIdentityReachable,
  signInByIdentity,
  unlinkIdentity,
  type AttachedPhone,
  type IdentityProfileInput,
  type IdentityRef,
  type IdentitySignInOptions,
} from "../../../services/identity/identity.service.js";
import { createSessionHandoff } from "../../../services/identity/handoff.js";

export {
  defineIdentityProvider,
  type IdentityProvider,
} from "../../../services/identity/define.js";
export type { AttachedPhone, IdentityProfileInput, IdentityRef, IdentitySignInOptions };

export interface IdentityApi {
  /** The account an identity names, or null. */
  find(ref: IdentityRef): Promise<{ userId: string } | null>;
  /** Find the account, or make one where the provider may. Refuses a deactivated account. */
  signIn(
    ref: IdentityRef,
    options?: IdentitySignInOptions,
  ): Promise<{ userId: string; isNewUser: boolean }>;
  /** 409 `identity.already_linked` where the subject, or the account's provider, is taken. */
  link(userId: string, ref: IdentityRef, options?: IdentityProfileInput): Promise<void>;
  /** 409 `identity.last_identifier` where it is the last thing the account is reached by. */
  unlink(userId: string, provider: string): Promise<void>;
  /**
   * The provider vouches for a phone number of this person. With `absorb`,
   * and where the instance allows it (`auth_account_merge`), an account that
   * already signs in with the number absorbs this one: the answer is
   * `absorbed` with the surviving `userId` (M81 T81.12).
   *
   * 🔒 `phone` is a number the PROVIDER verified as this person's, never one
   * the person typed or forwarded (M81 review A4). A handler of a chat bot
   * passes the answer of `ownContactPhone(update)`, exported by the
   * `chat_bots` module, and nothing else: it is null for a contact card that
   * is not the sender's own, and a null is not passed on.
   */
  attachVerifiedPhone(
    userId: string,
    phone: string,
    options: { provider: string; absorb?: boolean },
  ): Promise<AttachedPhone>;
  /**
   * The provider can no longer write to the person (a bot they blocked), or
   * heard from them again (M81 T81.16). Stamps the identity's `unreachableAt`
   * and nothing else; a subject no account holds changes nothing.
   */
  setReachable(ref: IdentityRef, reachable: boolean): Promise<void>;
  /** A single-use code a client exchanges for a session of this person: 120 s by default. */
  createSessionHandoff(
    userId: string,
    options?: { ttlSeconds?: number },
  ): Promise<{ code: string }>;
}

export const identityApi: IdentityApi = Object.freeze({
  find: findByIdentity,
  signIn: signInByIdentity,
  link: (userId: string, ref: IdentityRef, options?: IdentityProfileInput) =>
    linkIdentity(userId, ref, options),
  unlink: (userId: string, provider: string) => unlinkIdentity(userId, provider),
  attachVerifiedPhone: (
    userId: string,
    phone: string,
    options: { provider: string; absorb?: boolean },
  ) => attachVerifiedPhone(userId, phone, options),
  setReachable: (ref: IdentityRef, reachable: boolean) => setIdentityReachable(ref, reachable),
  createSessionHandoff: (userId: string, options?: { ttlSeconds?: number }) =>
    createSessionHandoff(userId, options),
});
