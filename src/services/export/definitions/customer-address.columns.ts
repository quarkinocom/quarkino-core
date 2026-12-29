import type { ExportColumn } from "../types.js";

/**
 * A customer's default address, as columns of the customers file (#66). Shared
 * with the importer, whose optional columns these are. Each is a column of
 * `Address`, which is personal whole, so all of them are behind the
 * personal-data permission.
 */
export const CUSTOMER_ADDRESS_COLUMNS = [
  {
    key: "addressFirstName",
    label: "Address first name",
    labelKey: "commerce_transfer.field.address_first_name",
    type: "text",
    source: { model: "Address", column: "firstName" },
  },
  {
    key: "addressLastName",
    label: "Address last name",
    labelKey: "commerce_transfer.field.address_last_name",
    type: "text",
    source: { model: "Address", column: "lastName" },
  },
  {
    key: "addressCountry",
    label: "Address country (code)",
    labelKey: "commerce_transfer.field.address_country",
    type: "text",
    source: { model: "Address", column: "countryCode" },
  },
  {
    key: "addressProvince",
    label: "Address province",
    labelKey: "commerce_transfer.field.address_province",
    type: "text",
    source: { model: "Address", column: "province" },
  },
  {
    key: "addressCity",
    label: "Address city",
    labelKey: "commerce_transfer.field.address_city",
    type: "text",
    source: { model: "Address", column: "city" },
  },
  {
    key: "addressPlace",
    label: "Address place (id)",
    labelKey: "commerce_transfer.field.address_place",
    type: "text",
    source: { model: "Address", column: "divisionId" },
  },
  {
    key: "addressLine1",
    label: "Address line 1",
    labelKey: "commerce_transfer.field.address_line_1",
    type: "text",
    source: { model: "Address", column: "address1" },
  },
  {
    key: "addressLine2",
    label: "Address line 2",
    labelKey: "commerce_transfer.field.address_line_2",
    type: "text",
    source: { model: "Address", column: "address2" },
  },
  {
    key: "addressZip",
    label: "Address postal code",
    labelKey: "commerce_transfer.field.address_zip",
    type: "text",
    source: { model: "Address", column: "zip" },
  },
  {
    key: "addressPhone",
    label: "Address phone",
    labelKey: "commerce_transfer.field.address_phone",
    type: "text",
    source: { model: "Address", column: "phone" },
  },
  {
    key: "addressSecondPhone",
    label: "Address second phone",
    labelKey: "commerce_transfer.field.address_second_phone",
    type: "text",
    source: { model: "Address", column: "secondPhone" },
  },
  {
    key: "addressLatitude",
    label: "Address latitude",
    labelKey: "commerce_transfer.field.address_latitude",
    type: "number",
    source: { model: "Address", column: "latitude" },
  },
  {
    key: "addressLongitude",
    label: "Address longitude",
    labelKey: "commerce_transfer.field.address_longitude",
    type: "number",
    source: { model: "Address", column: "longitude" },
  },
] as const satisfies readonly ExportColumn[];

export type CustomerAddressColumn = (typeof CUSTOMER_ADDRESS_COLUMNS)[number];
