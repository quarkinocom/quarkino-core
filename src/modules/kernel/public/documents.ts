/**
 * Documents a person accepts (M80 T80.15), for a module.
 *
 * A module that needs its own document accepted before its routes are used
 * declares the document here and guards the routes with `requiresAcceptance`.
 * The text and its versions are the operator's, written in the panel
 * (`/admin/documents`): a module declares that a document exists, never what
 * it says.
 */
import { prisma } from "../../../database/prisma.js";

export { requiresAcceptance } from "../../../plugins/require-acceptance.js";
export { acceptanceOwed } from "../../../services/documents/terms.service.js";

/**
 * Make sure a document with this key exists, and leave it alone if it does.
 *
 * Safe to call at every boot: the title and whether it is required are the
 * operator's once the row is there, so a later call changes nothing.
 */
export async function declareDocument(document: {
  key: string;
  title: string;
  isRequired?: boolean;
}): Promise<void> {
  await prisma.termsDocument.createMany({
    data: [{ key: document.key, title: document.title, isRequired: document.isRequired ?? true }],
    skipDuplicates: true,
  });
}
