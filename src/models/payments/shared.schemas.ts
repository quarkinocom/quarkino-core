import type { SharedSchema } from "../shared.schemas.js";
import { transactionComponentSchema } from "./offline-payment.schemas.js";

/**
 * The payments module's shared schemas (#20): the transaction an operator reads, named once.
 * Contributed to the kernel's `sharedSchemas` slot; `src/models/shared.schemas.ts` says who
 * reads them.
 */
export const PAYMENTS_SHARED_SCHEMAS: readonly SharedSchema[] = [transactionComponentSchema];
