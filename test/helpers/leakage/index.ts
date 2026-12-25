import { COMMERCE_ROW_FACTORIES } from "./commerce.js";
import { CONTENT_ROW_FACTORIES } from "./content.js";
import { ENGAGEMENT_ROW_FACTORIES } from "./engagement.js";
import { HELPDESK_ROW_FACTORIES } from "./helpdesk.js";
import { KERNEL_ROW_FACTORIES } from "./kernel.js";
import { PAYMENTS_ROW_FACTORIES } from "./payments.js";
import type { RowFactoryKit } from "./kit.js";

/**
 * The kernel's kit and every first-party module's, keyed by the unit that owns
 * the tables (M72 T72.7). Composed or not: the matrix covers a disabled
 * module's tables, because they are still there.
 */
export const FIRST_PARTY_ROW_FACTORIES: Readonly<Record<string, RowFactoryKit>> = {
  kernel: KERNEL_ROW_FACTORIES,
  content: CONTENT_ROW_FACTORIES,
  commerce: COMMERCE_ROW_FACTORIES,
  engagement: ENGAGEMENT_ROW_FACTORIES,
  helpdesk: HELPDESK_ROW_FACTORIES,
  payments: PAYMENTS_ROW_FACTORIES,
};
