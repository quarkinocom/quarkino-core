export interface AddressBody {
  label?: string | null;
  firstName?: string;
  lastName?: string | null;
  company?: string | null;
  address1?: string;
  address2?: string | null;
  city?: string;
  province?: string | null;
  zip?: string;
  countryCode?: string;
  phone?: string | null;
  /** One of THIS user's contact numbers (M54 T54.1). Null clears the reference. */
  userPhoneId?: string | null;
  /** The place this address is in (M54 T54.5). Optional; the free text stays either way. */
  divisionId?: string | null;
  isDefault?: boolean;
}

export interface AddressDTO {
  id: string;
  label: string | null;
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  address1: string;
  address2: string | null;
  city: string;
  province: string | null;
  zip: string;
  countryCode: string;
  phone: string | null;
  userPhoneId: string | null;
  divisionId: string | null;
  isDefault: boolean;
}
