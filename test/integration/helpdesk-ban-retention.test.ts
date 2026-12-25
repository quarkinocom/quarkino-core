import { afterAll, beforeEach, describe, expect, it } from "vitest";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { purgeJobs, retentionDryRun, runPurgeJob } =
  await import("../../src/services/retention/registry.js");
const { composeFirstParty } = await import("../helpers/composition.js");

// The retention policy is the known units' models: this file reads it with no app.
await composeFirstParty();

/**
 * A ban "until lifted" does not end by itself (#183 D9). Bans cascade with
 * their visitor, and the visitors' purge takes a visitor 30 days after no
 * conversation names it; a visitor a standing ban names must be spared, or a
 * flooder's ban, its address and bucket digests with it, would quietly lift a
 * month later. A ban stands for the purge while it has no expiry, or expired
 * less than the visitors' window ago (so an operator still sees it, as the
 * bans' own retention promises).
 */

const DAY = 24 * 60 * 60 * 1000;
let n = 0;

const visitorsJob = () => {
  const job = purgeJobs().find((j) => j.key === "helpdesk_visitors");
  if (!job) throw new Error("no helpdesk_visitors purge job");
  return job;
};

async function staleVisitor() {
  n += 1;
  const org = await prisma.organization.create({
    data: { key: `ban-ret-${Date.now().toString(36)}-${n}`, name: "Org" },
  });
  const visitor = await prisma.helpdeskVisitor.create({
    data: {
      organizationId: org.id,
      tokenHash: `ban-ret-${Date.now()}-${n}`,
      noConversationSince: new Date(Date.now() - 90 * DAY),
    },
  });
  return { org, visitor };
}

const exists = async (id: string) =>
  (await prisma.helpdeskVisitor.findUnique({ where: { id } })) !== null;

describe("the visitors' purge and a standing ban (#183 D9)", () => {
  beforeEach(async () => resetDatabase());
  afterAll(async () => prisma.$disconnect());

  it("🔒 spares a visitor past its age that a ban with no expiry names, and its ban with it", async () => {
    const { org, visitor } = await staleVisitor();
    await prisma.helpdeskBan.create({ data: { organizationId: org.id, visitorId: visitor.id } });
    const dry = await retentionDryRun();
    await runPurgeJob(visitorsJob());
    expect(
      await exists(visitor.id),
      "the visitors' purge took a visitor a standing ban names: the ban was lifted by retention",
    ).toBe(true);
    expect(await prisma.helpdeskBan.count(), "the standing ban went with its visitor").toBe(1);
    const row = dry.rows.find((r) => r.model === "HelpdeskVisitor");
    expect(row?.count ?? 0, "the dry-run must count what the purge then takes: nothing").toBe(0);
  });

  it("🔒 spares a visitor whose ban expires later, or expired less than the window ago", async () => {
    const later = await staleVisitor();
    await prisma.helpdeskBan.create({
      data: {
        organizationId: later.org.id,
        visitorId: later.visitor.id,
        covers: "visitor",
        expiresAt: new Date(Date.now() + DAY),
      },
    });
    const recent = await staleVisitor();
    await prisma.helpdeskBan.create({
      data: {
        organizationId: recent.org.id,
        visitorId: recent.visitor.id,
        expiresAt: new Date(Date.now() - DAY),
      },
    });
    await runPurgeJob(visitorsJob());
    expect(await exists(later.visitor.id), "a ban that expires later must spare its visitor").toBe(
      true,
    );
    expect(
      await exists(recent.visitor.id),
      "a ban expired a day ago is still shown to the operator; its visitor stays",
    ).toBe(true);
  });

  it("takes the visitor once its ban is lifted, or expired more than the window ago", async () => {
    const lifted = await staleVisitor();
    const ban = await prisma.helpdeskBan.create({
      data: { organizationId: lifted.org.id, visitorId: lifted.visitor.id },
    });
    await prisma.helpdeskBan.delete({ where: { id: ban.id } });
    const expired = await staleVisitor();
    await prisma.helpdeskBan.create({
      data: {
        organizationId: expired.org.id,
        visitorId: expired.visitor.id,
        expiresAt: new Date(Date.now() - 60 * DAY),
      },
    });
    const plain = await staleVisitor();
    await runPurgeJob(visitorsJob());
    expect(await exists(lifted.visitor.id), "a lifted ban must spare nothing").toBe(false);
    expect(await exists(expired.visitor.id), "a long-expired ban must spare nothing").toBe(false);
    expect(await exists(plain.visitor.id), "the purge must still take an unbanned visitor").toBe(
      false,
    );
  });

  it("an erasure may still take both", async () => {
    // The purge's spare is the purge's alone: the visitor's erasure deletes its bans.
    const { org, visitor } = await staleVisitor();
    await prisma.helpdeskBan.create({ data: { organizationId: org.id, visitorId: visitor.id } });
    await prisma.helpdeskVisitor.delete({ where: { id: visitor.id } });
    expect(await prisma.helpdeskBan.count()).toBe(0);
  });
});
