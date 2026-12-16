import { beforeEach, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { createContentFieldDef } from "../../src/services/content/content-field-admin.service.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

/** The instance acting: only it creates a field definition (#1449). */
const INSTANCE = { organizationId: ROOT_ORGANIZATION_ID, orgScope: "own_org" as const };

// T18.1 — admin creation of ALBUM field definitions: multiple albums, and the
// lead-form reference check (a lead album's leadFormSlug must be a real
// published form).

// The forms a field may name are engagement's (M76 T76.2): the lookup asks the
// composed store, and with nothing composed no form resolves.
await composeFirstParty();

beforeEach(async () => {
  await resetDatabase();
});

describe("ALBUM field admin (T18.1)", () => {
  it("creates multiple album field definitions with distinct kinds/access", async () => {
    const image = await createContentFieldDef(
      {
        key: "image_album",
        label: "Image album",
        type: "ALBUM",
        config: { assetKind: "IMAGE", access: "public" },
      },
      INSTANCE,
    );
    const files = await createContentFieldDef(
      {
        key: "attachments",
        label: "Attachments",
        type: "ALBUM",
        config: { assetKind: "RAW", access: "members" },
      },
      INSTANCE,
    );
    expect(image.config).toMatchObject({ assetKind: "IMAGE", access: "public" });
    expect(files.config).toMatchObject({ assetKind: "RAW", access: "members" });
  });

  it("rejects a lead album whose leadFormSlug isn't a published form", async () => {
    await expect(
      createContentFieldDef(
        {
          key: "gated_docs",
          label: "Gated docs",
          type: "ALBUM",
          config: { assetKind: "RAW", access: "lead", leadFormSlug: "ghost" },
        },
        INSTANCE,
      ),
    ).rejects.toMatchObject({ messageKey: "content.lead_form_slug_unpublished" });

    // A DRAFT form is not eligible either.
    await prisma.form.create({ data: { slug: "draft-form", title: "Draft", status: "DRAFT" } });
    await expect(
      createContentFieldDef(
        {
          key: "gated_docs2",
          label: "Gated docs 2",
          type: "ALBUM",
          config: { assetKind: "RAW", access: "lead", leadFormSlug: "draft-form" },
        },
        INSTANCE,
      ),
    ).rejects.toMatchObject({ messageKey: "content.lead_form_slug_unpublished" });
  });

  it("accepts a lead album referencing a published form", async () => {
    await prisma.form.create({
      data: { slug: "whitepaper", title: "Whitepaper", status: "PUBLISHED" },
    });
    const gated = await createContentFieldDef(
      {
        key: "gated_docs",
        label: "Gated docs",
        type: "ALBUM",
        config: { assetKind: "RAW", access: "lead", leadFormSlug: "whitepaper" },
      },
      INSTANCE,
    );
    expect(gated.config).toMatchObject({ access: "lead", leadFormSlug: "whitepaper" });
  });
});
