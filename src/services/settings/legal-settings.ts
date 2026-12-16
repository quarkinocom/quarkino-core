import {
  resolveSettingValue,
  resolveSettingValues,
  type OrganizationContext,
} from "./setting-resolution.js";
import { getSiteName } from "./site-identity.js";

/**
 * The seller's legal identity, and how long a fiscal document is kept.
 *
 * The `legal` group, which the kernel owns (`settingOwner`): an instance
 * without commerce still has a registered name and an address, and the
 * erasure path reads the retention period whether or not anything is sold.
 * Split out of `commerce-settings.ts` by M76 T76.2, so that file could move
 * into commerce without taking the kernel's readers with it.
 */

export const LEGAL_NAME_KEY = "legal_name";
export const VAT_NUMBER_KEY = "vat_number";
export const LEGAL_ADDRESS_KEY = "legal_address";
export const GOVERNING_LAW_KEY = "governing_law";

/**
 * The rest of the seller's identity, required on a fiscal document (M40 T40.2a).
 *
 * Separate keys rather than more free text inside `legal_address`, because a
 * document stores each part as its own VALUE — Art. 226(5) asks for a full name
 * and address, and a postal code parsed back out of one string at print time is
 * a string somebody will reformat.
 */
export const REGISTRATION_NUMBER_KEY = "registration_number";
export const LEGAL_POSTAL_CODE_KEY = "legal_postal_code";
export const LEGAL_CITY_KEY = "legal_city";
export const LEGAL_COUNTRY_CODE_KEY = "legal_country_code";
export const LEGAL_PHONE_KEY = "legal_phone";

/**
 * How long a fiscal document is kept, in years (M40 T40.0a 12.4).
 *
 * A SETTING rather than a constant, because the figure is jurisdictional and
 * this is a white-label core: an instance billing from another country needs a
 * different number, and that is configuration rather than a code change.
 *
 * The value is **10**, and the reasoning matters more than the number: it is the
 * STRICTEST of the ordinary EU member-state obligations rather than the most
 * common one. A default must be right for every member state an instance may
 * sell in, and some keep ten years, so seven — the more usual answer — would be
 * right on average and wrong for some instances. Do not "correct" it toward the
 * common figure.
 *
 * Nothing acts on it today. `LegalDocument` is classified `retained`, which is
 * the stronger statement: no scheduled job may delete a fiscal document at all.
 * This is the floor a future disposal process would have to clear.
 */
export const LEGAL_DOCUMENT_RETENTION_YEARS_KEY = "legal_document_retention_years";
export const DEFAULT_LEGAL_DOCUMENT_RETENTION_YEARS = 10;

/** The configured retention period for fiscal documents, in years. */
export async function getLegalDocumentRetentionYears(
  organization?: OrganizationContext | null,
): Promise<number> {
  const value = Number(await resolveSettingValue(LEGAL_DOCUMENT_RETENTION_YEARS_KEY, organization));
  // A shorter period than the statute allows is a compliance failure that looks
  // like a saving, so a value nobody can parse falls back to the default rather
  // than to zero.
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_LEGAL_DOCUMENT_RETENTION_YEARS;
}

export interface LegalEntity {
  legalName: string;
  vatNumber: string | null;
  address: string | null;
  governingLaw: string | null;
}

/** The seller's legal fields for the invoice, read from the settings store. */
export async function getLegalEntity(
  organization?: OrganizationContext | null,
): Promise<LegalEntity> {
  const values = await resolveSettingValues(
    [LEGAL_NAME_KEY, VAT_NUMBER_KEY, LEGAL_ADDRESS_KEY, GOVERNING_LAW_KEY],
    organization,
  );
  const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
  return {
    legalName: str(values.get(LEGAL_NAME_KEY)) ?? (await getSiteName(organization)),
    vatNumber: str(values.get(VAT_NUMBER_KEY)),
    address: str(values.get(LEGAL_ADDRESS_KEY)),
    governingLaw: str(values.get(GOVERNING_LAW_KEY)),
  };
}

/** Everything a fiscal document stores about the seller (M40 T40.2a). */
export interface SellerIdentity extends LegalEntity {
  registrationNumber: string | null;
  postalCode: string | null;
  city: string | null;
  countryCode: string | null;
  phone: string | null;
}

/**
 * The seller as a document records them.
 *
 * Read ONCE, at issue, and then stored as values on the document. Nothing
 * re-reads this to render a historical invoice — that is the whole point of
 * T40.2a, and the reason the company moving address does not rewrite its own
 * history.
 */
export async function getSellerIdentity(
  organization?: OrganizationContext | null,
): Promise<SellerIdentity> {
  const [entity, values] = await Promise.all([
    getLegalEntity(organization),
    resolveSettingValues(
      [
        REGISTRATION_NUMBER_KEY,
        LEGAL_POSTAL_CODE_KEY,
        LEGAL_CITY_KEY,
        LEGAL_COUNTRY_CODE_KEY,
        LEGAL_PHONE_KEY,
      ],
      organization,
    ),
  ]);
  const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
  return {
    ...entity,
    registrationNumber: str(values.get(REGISTRATION_NUMBER_KEY)),
    postalCode: str(values.get(LEGAL_POSTAL_CODE_KEY)),
    city: str(values.get(LEGAL_CITY_KEY)),
    countryCode: str(values.get(LEGAL_COUNTRY_CODE_KEY)),
    phone: str(values.get(LEGAL_PHONE_KEY)),
  };
}
