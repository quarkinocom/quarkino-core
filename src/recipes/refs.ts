import { prisma } from "../database/prisma.js";
import { whereForOrg } from "../services/authz/scope.js";
import { ROOT_ORGANIZATION_ID } from "../services/organization/constants.js";

/**
 * A recipe's references to the kernel's rows, from the natural keys it writes
 * to the ids the services take (M71 T71.8, D71.3), and the refusal a step
 * answers with.
 *
 * A recipe names rows by what they are called, because no id exists until it
 * is applied: an account by its e-mail, an image `{"asset": "<placeholder
 * key>"}`. Every look-up here is a read, and a key that names nothing is a
 * `RecipeStepError` saying which. Recipes write into the root organisation,
 * so an asset is read there. A module's look-ups live with its kinds
 * (content's entries and terms, engagement's forms; M76 D76.9).
 */

/** A step could not be applied, for a reason worth telling whoever applied it. */
export class RecipeStepError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecipeStepError";
  }
}

export async function userIdOf(email: string): Promise<string> {
  const user = await prisma.user.findFirst({
    where: { email: email.trim().toLowerCase(), deletedAt: null },
    select: { id: true },
  });
  if (!user) throw new RecipeStepError(`no account "${email}"`);
  return user.id;
}

/** A placeholder asset, which is kernel reference data keyed by its checksum. */
export async function assetIdOf(key: string): Promise<string> {
  const asset = await prisma.asset.findFirst({
    where: {
      checksum: `seed-${key}`,
      uploadPolicyId: null,
      ...whereForOrg("own_org", ROOT_ORGANIZATION_ID),
    },
    select: { id: true },
  });
  if (!asset) throw new RecipeStepError(`no placeholder asset "${key}"`);
  return asset.id;
}
