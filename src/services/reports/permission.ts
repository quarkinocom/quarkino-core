import { scopeFor } from "../authz/scope.js";

/**
 * Does this grant set let the caller run something gated on `wanted`?
 *
 * ## Why not `permissionGranted`
 *
 * `permissionGranted` compares grants to the wanted permission as raw strings,
 * so a grant carrying a SCOPE SUFFIX — `orders.report:own`,
 * `orders.report:all_orgs` — does not cover `orders.report`. Every other
 * consumer of that function is a route gate reading grants expanded from the
 * capability aliases, which are unsuffixed today, so it has never bitten.
 *
 * A report is the first surface where a suffixed grant is the POINT: the whole
 * of T43.1e is about `:own` and `:all_orgs` deciding what an aggregate covers,
 * and a gate that refused those grants outright would make the feature
 * unreachable for exactly the callers it was built for.
 *
 * So the question is asked through `scopeFor`, which parses the suffix and is
 * the same helper the scoping itself uses — one reading of a grant, not two.
 * ⚠️ The narrower behaviour of `permissionGranted` is a latent defect in the
 * shared layer, filed as **#551**. This helper is the local workaround, not the
 * fix: when #551 lands, delete this module and let the reports call
 * `permissionGranted` like everything else.
 */
export function holdsReportPermission(grants: Iterable<string>, wanted: string): boolean {
  return scopeFor(grants, wanted) !== null;
}
