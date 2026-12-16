export interface UserPhoneBody {
  number?: string;
  label?: string | null;
  isPrimary?: boolean;
}

export interface UserPhoneDTO {
  id: string;
  number: string;
  label: string | null;
  isPrimary: boolean;
  /**
   * Always null in M54 — no flow verifies a contact number in this milestone
   * (T54.1 AC 10). Exposed rather than hidden, so a client can render the
   * distinction the day one exists without a response-shape change.
   */
  verifiedAt: string | null;
}
