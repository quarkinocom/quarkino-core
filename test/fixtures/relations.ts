import { prisma } from "../../src/database/prisma.js";
import type { ContentFieldType, Prisma } from "../../src/generated/prisma/client.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

/**
 * A small graph for tests of the content-relations layer (M14; M71 T71.11):
 * a `demo_offering` that INHERITS its `demo_course`, overriding the cost, and
 * runs at a `demo_campus` (its breadcrumb parent); and a `demo_author` whose
 * two `demo_article`s are exposed through a reverse relation.
 *
 * It is the graph the old demo seed wrote, value for value, because the test
 * that moved here asserts those values. The showcase recipe carries a graph of
 * its own (T71.9); this one exists only for tests.
 */

async function type(
  key: string,
  name: string,
  options: { isRoutable?: boolean; config?: Prisma.InputJsonValue } = {},
) {
  return prisma.contentType.create({
    data: {
      key,
      name,
      kind: "COLLECTION",
      isRoutable: options.isRoutable ?? false,
      config: options.config ?? {},
    },
  });
}

async function field(key: string, fieldType: ContentFieldType, refContentTypeKey?: string) {
  return prisma.contentFieldDefinition.create({
    data: {
      key,
      label: key,
      type: fieldType,
      ...(refContentTypeKey ? { config: { refContentTypeKey } } : {}),
    },
  });
}

async function attach(contentTypeId: string, fieldIds: string[]) {
  await prisma.contentTypeField.createMany({
    data: fieldIds.map((fieldId, sortOrder) => ({ contentTypeId, fieldId, sortOrder })),
  });
}

async function entry(contentTypeId: string, slug: string, data: Prisma.InputJsonValue) {
  return prisma.entry.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      contentTypeId,
      title: slug,
      slug,
      data,
      status: "PUBLISHED",
      publishedAt: new Date(),
    },
  });
}

async function edge(fromEntryId: string, toEntryId: string, fieldKey: string) {
  await prisma.entryReference.create({ data: { fromEntryId, toEntryId, fieldKey, sortOrder: 0 } });
}

/** Write the graph above. Run it on a reset database. */
export async function relationsFixture(): Promise<void> {
  const campus = await type("demo_campus", "Demo Campus");
  const course = await type("demo_course", "Demo Course");
  const offering = await type("demo_offering", "Demo Offering", {
    isRoutable: true,
    config: { inheritsFrom: { fieldKey: "demo_course" }, breadcrumbParentField: "demo_campus" },
  });
  const author = await type("demo_author", "Demo Author", {
    config: {
      reverseRelations: [
        { key: "articles", fromTypeKey: "demo_article", fromFieldKey: "demo_author" },
      ],
    },
  });
  const article = await type("demo_article", "Demo Article", { isRoutable: true });

  const overview = await field("demo_overview", "TEXT");
  const cost = await field("demo_cost", "TEXT");
  const courseRef = await field("demo_course", "REFERENCE", "demo_course");
  const campusRef = await field("demo_campus", "REFERENCE", "demo_campus");
  const authorRef = await field("demo_author", "REFERENCE", "demo_author");

  await attach(course.id, [overview.id, cost.id]);
  await attach(offering.id, [overview.id, cost.id, courseRef.id, campusRef.id]);
  await attach(article.id, [overview.id, authorRef.id]);

  const online = await entry(campus.id, "demo-online", { demo_overview: "Online campus" });
  const webDesign = await entry(course.id, "demo-web-design", {
    demo_overview: "Web design — shared overview",
    demo_cost: "€1,000",
  });
  const webDesignOnline = await entry(offering.id, "demo-web-design-online", {
    demo_course: webDesign.id,
    demo_campus: online.id,
    demo_cost: "€1,200", // overrides the course's cost; the overview is inherited
  });
  await edge(webDesignOnline.id, webDesign.id, "demo_course");
  await edge(webDesignOnline.id, online.id, "demo_campus");

  const jane = await entry(author.id, "demo-jane", { demo_overview: "Jane Doe" });
  for (const slug of ["demo-getting-started-guide", "demo-style-guide"]) {
    const post = await entry(article.id, slug, { demo_overview: slug, demo_author: jane.id });
    await edge(post.id, jane.id, "demo_author");
  }
}
