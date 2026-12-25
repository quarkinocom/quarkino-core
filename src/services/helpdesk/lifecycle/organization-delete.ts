import { defineOrganizationDeleteStep } from "../../organization/delete-steps.js";
import { removeFilesOfOrganization } from "./files.js";

/**
 * What the helpdesk does when an organisation is deleted (#182 C12, D-011
 * §4.8). Its tables go by the organisation's cascade: conversations with their
 * messages, tickets, sessions, read states, participants and guest links; the
 * widgets, visitors, agent profiles and the ticket counter. Its settings are
 * the organisation's overrides, which cascade too. What does not is a message's
 * files: their `Attachment` rows have no foreign key, and their assets would
 * cascade with the organisation and leave the stored objects behind with
 * nothing naming them. This step takes the rows and the objects.
 */
export const helpdeskFilesRemoved = defineOrganizationDeleteStep({
  key: "helpdesk.files",
  description:
    "Removes the files sent on the organisation's helpdesk conversations, their rows and their stored objects, which no cascade reaches.",
  async run(tx, organizationId) {
    await removeFilesOfOrganization(tx, organizationId);
  },
});
