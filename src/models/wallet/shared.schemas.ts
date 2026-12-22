import type { SharedSchema } from "../shared.schemas.js";
import { walletComponentSchema } from "./wallet.schemas.js";

/**
 * The wallet module's shared schemas (#20): the wallet an operator reads, named once.
 * Contributed to the kernel's `sharedSchemas` slot; `src/models/shared.schemas.ts` says who
 * reads them.
 */
export const WALLET_SHARED_SCHEMAS: readonly SharedSchema[] = [walletComponentSchema];
