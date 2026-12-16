import { capabilitiesNamed } from "../../services/authz/capability-registry.js";

/**
 * Who works the payments queue (M81 T81.8).
 *
 * `payments:review` confirms and refuses a payment that is not an order's: a
 * top-up paid by a transfer, and any record a module declares payable. An
 * order's payment keeps `orders.create`, which the shop's capabilities grant.
 * Until 2.0.0 the queue was guarded by `orders.*` alone, so in an instance
 * without a shop nobody could hold the right to work it.
 *
 * It is one of the kernel's capabilities (`authz/capabilities.ts`), named here
 * by the module whose guards check it, as every first-party module names its
 * own (M72 T72.5). So it is in the role editor's vocabulary, and an operator
 * grants it to a custom role there.
 *
 * The grant: every system role that holds `orders.create` holds it
 * (`fulfillment`, by its spec; `super_admin` and `developer`, which hold what
 * is granted by default), written by the reference-data sync on install and on
 * upgrade. A custom role is not written to: its grants are the operator's, and
 * no migration inserts one. Its holder confirms an order's payment as before.
 */
export const PAYMENTS_CAPABILITIES = capabilitiesNamed(["payments:review"]);
