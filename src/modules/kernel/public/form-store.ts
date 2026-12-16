import type { Prisma } from "../../../generated/prisma/client.js";
import { defineStrategySlot } from "../../../services/strategies/define.js";

/**
 * Forms, as a record elsewhere names one (M76 T76.2). Part of the kernel's
 * public entry: a module keeping forms implements `FormStore` from these types
 * alone, as engagement does.
 *
 * The kernel holds the rule a reference obeys across the organisation boundary
 * (`instance-references.ts`, #1093): an instance-wide record may name only the
 * instance's own form. It does not keep forms: a shipping method's questions
 * and a content type's lead form are engagement's, and the kernel asks for
 * them, scoped, through this port.
 */

/** A form as a reference resolves it: with its fields, in order. */
export type ReferencedForm = Prisma.FormGetPayload<{
  include: { fields: { include: { field: true } } };
}>;

/** Which caller is asking, and therefore whether a draft is visible (#926). */
export type FormAudience = "public" | "admin";

export interface FormStore {
  /** The form with this id that the organisation owns, or null. */
  byId(id: string, organizationId: string): Promise<ReferencedForm | null>;
  /** The form with this slug that the organisation owns, visible to `audience`, or null. */
  bySlug(
    slug: string,
    organizationId: string,
    audience: FormAudience,
  ): Promise<ReferencedForm | null>;
}

/**
 * The key the unit keeping forms contributes its store under: one key, so one
 * store, and a second unit contributing under it is refused where the two
 * compose.
 */
export const FORM_STORE_KEY = "store";

/**
 * Who keeps forms: the kernel's `none` where no enabled module does, which
 * finds no form. A reference someone typed then names nothing (a 422 naming
 * the field); one the instance stored cannot be resolved at all, which is the
 * instance's fault (a 503, `instance-references.ts`).
 */
export const FORM_STORE = defineStrategySlot<FormStore>({
  id: "kernel.references.forms",
  since: "1.0.0",
  contractTest: "test/contract/kernel-points.test.ts",
  description:
    "The forms a record may name, scoped to an organisation. Without a store, none resolves.",
  defaultKey: "none",
  implements: (candidate) => {
    const store = candidate as Partial<FormStore> | null;
    return typeof store?.byId === "function" && typeof store.bySlug === "function";
  },
});
