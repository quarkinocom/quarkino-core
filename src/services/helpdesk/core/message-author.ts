/**
 * Whose name a message carries on the desk (#182 T1).
 *
 * A staff author (`AGENT`, `SYSTEM`, `INTEGRATION`) is shown by the operator's
 * name, as the desk names a colleague. A `REQUESTER` is shown by no account at
 * all: the person's account is the instance's, and an organisation's operators
 * read only what the person gave that organisation, the conversation's own
 * `requesterName`. The REST thread, a write's answer and the realtime event
 * all ask here, so none of them can come to name the account again.
 */
export function staffAuthorId(message: {
  authorType: string;
  authorUserId: string | null;
}): string | null {
  return message.authorType === "REQUESTER" ? null : message.authorUserId;
}
