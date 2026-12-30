import {
  countUsers,
  pageUserIds,
} from "../../../repositories/notifications/broadcast.repository.js";
import { usersWhereFor } from "../../../repositories/user/user.repository.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { resolveMessage } from "../../../i18n/message-catalog.js";
import { declaredIdentityProvider, declaredIdentityProviders } from "../../identity/registry.js";
import { holdsNoRole } from "../../authz/role-holder.js";
import {
  BroadcastAudienceParamsError,
  defineBroadcastAudience,
  type BroadcastAudiencePage,
  type DeclaredBroadcastAudience,
} from "./define.js";

/**
 * The two audiences the kernel ships (M81 T81.17).
 *
 * Both are read through `usersWhereFor`, the predicate the back office's user
 * list shows: "every active account" here is the list an operator sees under
 * that filter, and not a second idea of who an account is, less the accounts
 * that hold a role (below).
 */

/**
 * Accounts that are neither deleted nor disabled, and hold no role: nobody
 * else is written to.
 *
 * An operator's account is left out of both (the M81 review's Q7; the owner
 * named `all_users`). An announcement is to the people the service is for, and
 * an operator sees one before it goes by its preview. `with_identity` is held
 * to the same rule because it narrows `all_users` and must not widen it: an
 * operator a messenger's bot has met would otherwise be sent a broadcast to
 * "everybody at the messenger" and not one to "everybody". The predicate is
 * the one the customer-only acts refuse by (`holdsNoRole`, `holdsARole`), and
 * the count, the estimate and every page read this one value, so they cannot
 * disagree about who is in.
 */
const ACTIVE_CUSTOMERS: Prisma.UserWhereInput = {
  AND: [usersWhereFor({ status: "ACTIVE" }), holdsNoRole()],
};

async function pageOf(
  where: Prisma.UserWhereInput,
  cursor: string | null,
  limit: number,
): Promise<BroadcastAudiencePage> {
  const userIds = await pageUserIds(where, cursor, limit);
  // A short page is the last: the ids ascend, and nothing follows the highest.
  return { userIds, cursor: userIds.length < limit ? null : userIds.at(-1)! };
}

export const ALL_USERS_AUDIENCE = defineBroadcastAudience<Record<string, never>>({
  key: "all_users",
  label: "Every customer",
  labelKey: "broadcast.audience.all_users.label",
  descriptionKey: "broadcast.audience.all_users.description",
  description:
    "Every active account that holds no role: customers, and not operators. Whether each can " +
    "be reached on the channel, and has agreed to a marketing message, is decided per person " +
    "when the broadcast is sent.",
  count: () => countUsers(ACTIVE_CUSTOMERS),
  page: (_params, cursor, limit) => pageOf(ACTIVE_CUSTOMERS, cursor, limit),
});

const withIdentity = (provider: string): Prisma.UserWhereInput => ({
  AND: [ACTIVE_CUSTOMERS, { externalIdentities: { some: { provider } } }],
});

export const WITH_IDENTITY_AUDIENCE = defineBroadcastAudience<{ provider: string }>({
  key: "with_identity",
  label: "Accounts known at an identity provider",
  labelKey: "broadcast.audience.with_identity.label",
  descriptionKey: "broadcast.audience.with_identity.description",
  description:
    "Every active account that holds no role and has an outside identity at one provider: the " +
    "people a messenger's bot has met, or a partner's sign-on has brought. `provider` names it.",
  params: (given) => {
    const provider = (given as { provider?: unknown } | null)?.provider;
    if (typeof provider !== "string" || provider === "") {
      throw new BroadcastAudienceParamsError("provider", "no identity provider is chosen", {
        key: "broadcast.audience_reason.provider_required",
      });
    }
    if (!declaredIdentityProvider(provider)) {
      throw new BroadcastAudienceParamsError(
        "provider",
        "this instance has no such identity provider",
        { key: "broadcast.audience_reason.provider_unknown" },
      );
    }
    const extra = Object.keys(given as object).filter((name) => name !== "provider");
    if (extra.length > 0) {
      throw new BroadcastAudienceParamsError(extra[0]!, `"${extra[0]!}" is not one of them`, {
        key: "broadcast.audience_reason.parameter_unknown",
        params: { name: extra[0]! },
      });
    }
    return { provider };
  },
  // The providers `params` accepts, no more and no fewer.
  paramOptions: (locale) => ({
    provider: declaredIdentityProviders().map(({ key, label, labelKey }) => ({
      value: key,
      label: resolveMessage(labelKey, locale, { fallback: label }),
      labelKey,
    })),
  }),
  count: ({ provider }) => countUsers(withIdentity(provider)),
  page: ({ provider }, cursor, limit) => pageOf(withIdentity(provider), cursor, limit),
});

/** What the kernel contributes to `broadcastAudiences`. */
export const KERNEL_BROADCAST_AUDIENCES: readonly DeclaredBroadcastAudience[] = [
  ALL_USERS_AUDIENCE,
  WITH_IDENTITY_AUDIENCE,
];
