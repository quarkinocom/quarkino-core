/**
 * The contact a record keeps of the person it is about: an email, a phone in
 * E.164, or both (#68). An order, a return and a hold on a draft have one.
 */
export interface RecordContact {
  email: string | null;
  phone: string | null;
}

/**
 * The two as `notify()` takes one person's addresses: the email is written to
 * by email, the phone by text, and a kind with no address of its shape stands
 * aside without a skipped row.
 */
export const contactRecipients = (
  contact: RecordContact,
): { user: string[]; addressesByKind: true } => ({
  user: [contact.email, contact.phone].filter((address): address is string => address !== null),
  addressesByKind: true,
});

/** How an operator's screen names the person: the email, else the phone. */
export const contactLabel = (contact: RecordContact): string =>
  contact.email ?? contact.phone ?? "";
