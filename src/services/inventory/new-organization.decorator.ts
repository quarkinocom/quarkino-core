import { defineDecorator } from "../decoration/define.js";
import { ORGANIZATION_PROVISION } from "../../modules/kernel/public/organizations.js";
import { DEFAULT_STOCK_LOCATION } from "./reference-data.js";

/**
 * A new organisation has its default stock location from the start (#348; a
 * decorator of the kernel's `kernel.organization.provision`). The ledger files a
 * movement there when none is named, and an operator adds only further ones
 * (`createStockLocation`), never a default. The row is the one the reference data would write at the next release.
 */
export const stockLocationForNewOrganizations = defineDecorator(ORGANIZATION_PROVISION, {
  key: "commerce.stock-location",
  order: 100,
  decorate: (inner) => async (organization) => {
    await inner(organization);
    await organization.tx.stockLocation.create({
      data: { organizationId: organization.organizationId, ...DEFAULT_STOCK_LOCATION },
    });
  },
});
