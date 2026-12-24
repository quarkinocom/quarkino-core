import {
  FORM_STORE,
  FORM_STORE_KEY,
  type FormAudience,
  type FormStore,
  type ReferencedForm,
  type ReferencedSubmission,
} from "../../modules/kernel/public/form-store.js";
import { findAssetByIdForOrg } from "../../repositories/media/asset.repository.js";
import { defineStrategy } from "../strategies/define.js";
import { strategyFor } from "../strategies/registry.js";
import { ServiceUnavailableError } from "../../utils/app-error.js";
import { ROOT_ORGANIZATION_ID } from "./constants.js";

/**
 * What a record may point at across the organisation boundary (#1093, #1112).
 *
 * **A reference may not point from a wider scope into a narrower one.** An
 * instance-wide row may name the instance's own data; a row that belongs to one
 * organisation may name that organisation's data or the instance's, and never
 * another organisation's. Every function here is that rule for one kind of
 * reference, and every write that stores such a reference checks it through
 * here — so the rule has one home rather than one copy per surface.
 *
 * ## Where it came from
 *
 * #1093 found it on shipping. `ShippingMethod.formId` and `.mediaAssetId` are
 * plain `String?` columns naming models on the other side of the boundary —
 * `Form` and `Asset` carry `organizationId`, shipping is deliberately
 * INSTANCE-WIDE — and #911's existence check used the unscoped reads because a
 * shipping method has no acting organisation to narrow by. So an operator could
 * attach another company's form to a method the whole instance uses, and the
 * admin read reported `formResolved: true`.
 *
 * Two alternatives were rejected there and the reasoning holds for every site
 * that joined since. **Scoping the whole surface** is the honest answer the day
 * it becomes per-tenant, and it reverses a deliberate decision for a boundary
 * nothing else on the surface has. **Documenting the hole** leaves a real
 * cross-tenant reference reachable by a hand-written id, and a "resolved" flag
 * saying something false.
 *
 * #1112 found the same shape in five places #1093 did not reach — a menu item's
 * icon, a taxonomy term's image, an IMAGE setting, an album's lead form and a
 * case type's form — each checked with an unscoped read, so an instance-wide
 * record could name a company's file, and the check doubled as an existence
 * probe for another organisation's ids. They resolve through here now, and a
 * setting OVERRIDE, which belongs to one organisation, is the one caller of the
 * organisation-owned half.
 *
 * On a single-organisation instance nothing changes: every row defaults to
 * `org_root`, so a narrowed read returns exactly what the unscoped one did.
 *
 * Forms are a module's (M76 T76.2): the kernel asks the one enabled module
 * that keeps them, through `kernel.references.forms`, and holds only the
 * scope. Engagement keeps them.
 */

/** The kernel's answer where no enabled module keeps forms: none resolves. */
export const noFormStore = defineStrategy(FORM_STORE, {
  key: FORM_STORE.defaultKey,
  label: "No forms",
  implementation: {
    byId() {
      return Promise.resolve(null);
    },
    bySlug() {
      return Promise.resolve(null);
    },
  },
});

/** The store composed here, or undefined where no enabled module keeps forms. */
function composedFormStore(): FormStore | undefined {
  return strategyFor(FORM_STORE, FORM_STORE_KEY);
}

const formStore = (): FormStore => composedFormStore() ?? noFormStore.implementation;

/**
 * The form an instance-wide record may name, by id, or null — null too where
 * no enabled module keeps forms, so a form someone NAMES is a word the
 * instance does not know (a 422 naming the field, `docs/api-contract-standards.md` §1).
 */
export function findInstanceForm(id: string): Promise<ReferencedForm | null> {
  return formStore().byId(id, ROOT_ORGANIZATION_ID);
}

/**
 * The form a STORED reference names (a shipping method's `formId`), or null
 * where it names none.
 *
 * Where no enabled module keeps forms, the reference cannot be resolved at
 * all, and that is the instance's to fix: nobody at the request stored it, and
 * a customer can choose another way. So it is a 503 and never a 4xx (§1), as
 * an order line's kind answers with its module off (D76.7). The record is kept
 * and read; only what needs the form is refused.
 */
export async function findStoredInstanceForm(id: string): Promise<ReferencedForm | null> {
  const store = composedFormStore();
  if (!store) {
    throw new ServiceUnavailableError({ messageKey: "organization.form_store_unavailable" });
  }
  return store.byId(id, ROOT_ORGANIZATION_ID);
}

/**
 * The form an instance-wide record may name, by slug, or null.
 *
 * `Form.slug` is globally unique, so a slug always names exactly one
 * organisation's form — which is why the scope has to be asked, not assumed.
 */
export function findInstanceFormBySlug(
  slug: string,
  audience: FormAudience,
): Promise<ReferencedForm | null> {
  return formStore().bySlug(slug, ROOT_ORGANIZATION_ID, audience);
}

/**
 * A submission to a form the organisation owns, or null (#182 C7): what a
 * module reacting to `kernel.form.submitted` reads, by the event's ids. Null
 * too where no enabled module keeps forms, or where the store answers no
 * submissions: the event then names nothing this process can read.
 */
export function findFormSubmission(
  id: string,
  organizationId: string,
): Promise<ReferencedSubmission | null> {
  const store = composedFormStore();
  if (!store?.submissionById) return Promise.resolve(null);
  return store.submissionById(id, organizationId);
}

/** The asset an instance-wide record may name, or null. */
export function findInstanceAsset(id: string) {
  return findAssetByIdForOrg(id, ROOT_ORGANIZATION_ID);
}

/**
 * The asset a record owned by `organizationId` may name, or null: its own
 * organisation's, or the instance's. At the root this IS {@link findInstanceAsset}.
 */
export async function findAssetNameableBy(id: string, organizationId: string) {
  const own = await findAssetByIdForOrg(id, organizationId);
  if (own || organizationId === ROOT_ORGANIZATION_ID) return own;
  return findInstanceAsset(id);
}
