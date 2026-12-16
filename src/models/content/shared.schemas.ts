import type { SharedSchema } from "../shared.schemas.js";
import {
  entryBlockComponentSchema,
  entryComponentSchema,
  entryReferenceComponentSchema,
  entrySeoComponentSchema,
  machineWrittenFieldComponentSchema,
} from "./content-entry.schemas.js";
import { publicEntryComponentSchema } from "./content-public.schemas.js";
import { menuItemNodeSchema, publicMenuItemSchema } from "../menu/menu.schemas.js";
import { publicTermNodeSchema, termNodeSchema } from "../taxonomy/taxonomy.schemas.js";

/**
 * The content module's shared schemas (M76 T76.2): the entry shapes a
 * generated client should name rather than inline (#1133), and the trees
 * (#1096), whose nodes' `children` are references to themselves. Contributed
 * to the kernel's `sharedSchemas` slot; `src/models/shared.schemas.ts` says
 * who reads them.
 */
export const CONTENT_SHARED_SCHEMAS: readonly SharedSchema[] = [
  entryComponentSchema,
  entryBlockComponentSchema,
  entrySeoComponentSchema,
  entryReferenceComponentSchema,
  machineWrittenFieldComponentSchema,
  publicEntryComponentSchema,
  menuItemNodeSchema,
  publicMenuItemSchema,
  termNodeSchema,
  publicTermNodeSchema,
];
