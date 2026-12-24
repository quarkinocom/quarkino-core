import { describe, expect, it } from "vitest";
import type { Owner } from "../../scripts/deps/owners.js";
import { dependencyClosure, modelsTouched, tableReads } from "../../scripts/deps/tables.js";

/**
 * A module's table read through the Prisma client (#1310): the dependency the
 * import graph cannot hold. `test/contract/model-slots.test.ts` holds the
 * owners these functions are given to what the units declare; this file holds
 * what they make of them.
 */

const MODELS = new Map<string, Owner>([
  ["User", "kernel"],
  ["Entry", "content"],
  ["Order", "commerce"],
  ["OrderLine", "commerce"],
  ["NewsletterSubscriber", "engagement"],
]);

const OWNERS = new Map<string, Owner>([
  ["src/services/order/export.ts", "commerce"],
  ["src/services/content/purge.ts", "content"],
  ["src/services/form/report.ts", "engagement"],
  ["src/services/privacy/bundle.ts", "kernel"],
]);

const reads = (files: Record<string, string>) =>
  tableReads({ files: new Map(Object.entries(files)), models: MODELS }, OWNERS);

describe("the models a file calls a delegate of", () => {
  it("reads any client: `prisma`, a transaction's, one handed in", () => {
    const source = `
      await prisma.order.findMany({});
      await tx.orderLine.updateMany({ where: {} });
      return client.newsletterSubscriber.count();
    `;
    expect(modelsTouched(source, MODELS)).toEqual(["NewsletterSubscriber", "Order", "OrderLine"]);
  });

  it("reads a call broken across lines, and one with a type argument", () => {
    const source = `
      const rows = await prisma.entry
        .findMany({ where });
      const one = await prisma.order.findFirst<Args>({});
    `;
    expect(modelsTouched(source, MODELS)).toEqual(["Entry", "Order"]);
  });

  it("does not read a property that shares a model's name, nor a model named in a comment", () => {
    const source = `
      // prisma.order.findMany() used to be here
      /* and tx.entry.create({}) was
         here: prisma.newsletterSubscriber.count() */
      const total = context.order.lines.map((line) => line.total);
      const label = row.entry.title.trim();
      const url = "https://example.test/x"; await prisma.user.count();
    `;
    expect(modelsTouched(source, MODELS)).toEqual(["User"]);
  });
});

describe("what a module depends on", () => {
  it("is closed over what its dependencies depend on", () => {
    const chain = {
      content: [],
      wallet: [],
      payments: [],
      commerce: ["content"],
      engagement: ["commerce"],
      chat_bots: [],
      helpdesk: [],
    } as const;
    expect([...dependencyClosure("engagement", chain)].sort()).toEqual(["commerce", "content"]);
    expect([...dependencyClosure("content", chain)]).toEqual([]);
  });
});

describe("the reads across a boundary no dependency covers", () => {
  it("names the file and the model, for a module and for the kernel", () => {
    expect(
      reads({
        "src/services/order/export.ts": "prisma.newsletterSubscriber.findMany({})",
        "src/services/privacy/bundle.ts": "tx.order.findMany({}); tx.entry.count()",
        "src/services/content/purge.ts": "tx.orderLine.count({ where })",
      }),
    ).toEqual([
      "src/services/content/purge.ts -> OrderLine",
      "src/services/order/export.ts -> NewsletterSubscriber",
      "src/services/privacy/bundle.ts -> Entry",
      "src/services/privacy/bundle.ts -> Order",
    ]);
  });

  it("leaves out a module's own table, the kernel's, and a declared dependency's", () => {
    expect(
      reads({
        // Commerce and engagement each depend on content.
        "src/services/order/export.ts":
          "prisma.order.count(); prisma.user.count(); prisma.entry.findMany({})",
        "src/services/form/report.ts": "prisma.entry.count(); prisma.user.findMany({})",
      }),
    ).toEqual([]);
  });

  it("gives a file the graph does not own to the kernel", () => {
    expect(reads({ "src/lib/somewhere.ts": "prisma.order.count()" })).toEqual([
      "src/lib/somewhere.ts -> Order",
    ]);
  });
});
