import type { PrismaClient } from "../../src/generated/prisma/client.js";
import { createSigner } from "fast-jwt";
import type { Recipe } from "../../src/recipes/types.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { permissionGranted } from "../../src/services/authz/catalog.js";
import { resolveScopedCapabilities } from "../../src/services/authz/capability-resolver.js";
import { scopedPermissionsFor } from "../../src/services/authz/permission-resolver.js";
import { addMember } from "../../src/services/department/department.service.js";
import {
  operatorScopeIn,
  type OperatorScope,
} from "../../src/services/helpdesk/core/operator-scope.js";
import {
  assignConversation,
  claimConversation,
  postMessage,
  patchConversationTicket,
  type DeskVerbs,
} from "../../src/services/helpdesk/core/desk-write.service.js";
import { openTicketOnBehalf } from "../../src/services/helpdesk/ticket/desk-ticket.service.js";
import { applyTicketEvent } from "../../src/services/helpdesk/ticket/ticket.service.js";
import { moveOf, publishTicketChanged } from "../../src/services/helpdesk/realtime/state-events.js";
import {
  openMyTicket,
  replyToMyTicket,
  uploadToMyTicket,
} from "../../src/services/helpdesk/requester/requester-ticket.service.js";
import { openGuestTicket } from "../../src/services/helpdesk/guest/guest-ticket.service.js";
import { createCannedReply } from "../../src/services/helpdesk/canned/canned-reply.service.js";
import { createBan } from "../../src/services/helpdesk/chat/ban-admin.service.js";
import {
  createWidget,
  rotateSecret,
} from "../../src/services/helpdesk/chat/widget-admin.service.js";
import {
  arriveSiteUser,
  startVisitor,
  widgetForPage,
} from "../../src/services/helpdesk/chat/visitor-identity.service.js";
import { widgetCall, type WidgetCall } from "../../src/services/helpdesk/chat/widget-call.js";
import {
  openWidgetConversation,
  sendWidgetMessage,
} from "../../src/services/helpdesk/chat/widget-conversation.service.js";
import { uploadWidgetFile } from "../../src/services/helpdesk/chat/widget-extras.service.js";
import { convertChatToTicket } from "../../src/services/helpdesk/chat/lifecycle/convert.service.js";
import { putDepartmentSettings } from "../../src/services/helpdesk/routing/department-settings.service.js";
import {
  heartbeatAgent,
  setAgentStatus,
} from "../../src/services/helpdesk/routing/agent.service.js";
import type { AgentStatus } from "../../src/models/helpdesk/admin-agent.schemas.js";
import type { BusinessCalendar } from "../../src/services/helpdesk/sla/calendar.js";
import { inDeskTransaction } from "../../src/repositories/helpdesk/desk-write.repository.js";

/**
 * The helpdesk a demo opens with (#182, #183): two teams with office hours, a
 * lead and two agents, tickets in every status, a chat waiting and a chat
 * going, canned replies, two widgets and one ban, so every desk screen of the
 * panel (`docs/admin-panel/screens.md`, `helpdesk-*`) has something on it.
 *
 * ## Written the way the product writes it
 *
 * Every conversation is opened, answered, moved and converted through the
 * services the routes call: a requester's ticket through `/me`'s, a guest's
 * through the guest's, a chat through the widget's, a note, a claim, an
 * assignment and a status through the desk's, and CLOSED through the event the
 * auto-close sweep applies. The sequences, the counters, the read places, the
 * audit rows and the domain events are therefore what the product would have
 * written, not a copy of them that drifts.
 *
 * ## It lasts between two looks
 *
 * The sweeps run on this data like on any other (`test/integration/demo-instance.test.ts`
 * proves an hour of them changes nothing):
 *
 * - the **waiting chat** comes from a widget whose offline messages wait as
 *   chats (`offlineMode: "queued_chat"`), which the offline sweep never
 *   converts: nobody is present on a demo box, and a `ticket` widget's chat
 *   would be a ticket three minutes after the seed;
 * - the **live chat** would end after the default 30 quiet minutes, so the
 *   recipe below gives the demo the longest idle limit the setting takes, a
 *   day: it still ends after a day nobody writes in it;
 * - every **ticket** is dated by the seed: nothing is SOLVED for the four days
 *   auto-close waits, or PENDING for the seven auto-solve waits, and nothing
 *   is near the retention windows (30 and 730 days).
 *
 * ## Again
 *
 * Each record is looked for before it is made (the opening message's
 * `clientMessageId`, the widget's name, the canned reply's shortcut, the ban's
 * visitor), so a second run finds what the first made and makes nothing.
 *
 * 🔒 Every name is invented and every address is on a reserved domain
 * (`.example`, RFC 2606), so no demo can write to a person.
 */

/** The demo's helpdesk staff and customers, its features and its timings, as a recipe applies them. */
export const DEMO_HELPDESK_RECIPE: Recipe = {
  schemaVersion: 1,
  id: "demo-helpdesk",
  version: "1.0.0",
  title: "Demonstration helpdesk",
  description:
    "A support lead, two agents and two customers at reserved addresses, the helpdesk's tickets and live chat switched on, and a day's idle limit for a chat.",
  demo: true,
  requires: { modules: ["helpdesk"] },
  steps: [
    { key: "tickets-on", kind: "feature", data: { key: "helpdesk_tickets", enabled: true } },
    { key: "chat-on", kind: "feature", data: { key: "helpdesk_chat", enabled: true } },
    // The longest the setting takes (1440): a live chat survives a day nobody writes in.
    { key: "chat-idle", kind: "setting", data: { key: "helpdesk_chat_idle_minutes", value: 1440 } },
    {
      key: "lead",
      kind: "user",
      data: {
        email: "dana.hart@support.example",
        firstName: "Dana",
        lastName: "Hart",
        locale: "en",
        roles: ["support_lead"],
      },
    },
    {
      key: "agent-en",
      kind: "user",
      data: {
        email: "alex.rowe@support.example",
        firstName: "Alex",
        lastName: "Rowe",
        locale: "en",
        roles: ["support_agent"],
      },
    },
    {
      key: "agent-fa",
      kind: "user",
      data: {
        email: "sara.karimi@support.example",
        firstName: "سارا",
        lastName: "کریمی",
        locale: "fa",
        roles: ["support_agent"],
      },
    },
    {
      key: "customer-en",
      kind: "user",
      data: {
        email: "jordan.lee@customer.example",
        firstName: "Jordan",
        lastName: "Lee",
        locale: "en",
      },
    },
    {
      key: "customer-fa",
      kind: "user",
      data: {
        email: "maryam.hosseini@customer.example",
        firstName: "مریم",
        lastName: "حسینی",
        locale: "fa",
      },
    },
  ],
};

export const DEMO_HELPDESK_EMAILS = {
  lead: "dana.hart@support.example",
  agentEn: "alex.rowe@support.example",
  agentFa: "sara.karimi@support.example",
  customerEn: "jordan.lee@customer.example",
  customerFa: "maryam.hosseini@customer.example",
} as const;

/** The second widget: the shop's signed-in area, whose visitors the site names (`jwt`). */
export const DEMO_ACCOUNT_WIDGET_NAME = "Customer account area";
const SHOP_ORIGIN = "https://shop.example";
const ACCOUNT_ORIGIN = "https://account.shop.example";

/**
 * The first message of each scenario, by its `clientMessageId`: fixed, so a
 * second run finds the scenario done, and so the product's own idempotency
 * answers a retry halfway through.
 */
const KEY = {
  damaged: "4f6d2a10-0b1e-4c3a-9a51-1d0c00000001",
  damagedNote: "4f6d2a10-0b1e-4c3a-9a51-1d0c00000002",
  damagedReply: "4f6d2a10-0b1e-4c3a-9a51-1d0c00000003",
  damagedPhoto: "4f6d2a10-0b1e-4c3a-9a51-1d0c00000004",
  invoice: "4f6d2a10-0b1e-4c3a-9a51-1d0c00000011",
  invoiceReply: "4f6d2a10-0b1e-4c3a-9a51-1d0c00000012",
  guest: "4f6d2a10-0b1e-4c3a-9a51-1d0c00000021",
  onHold: "4f6d2a10-0b1e-4c3a-9a51-1d0c00000031",
  solved: "4f6d2a10-0b1e-4c3a-9a51-1d0c00000041",
  solvedReply: "4f6d2a10-0b1e-4c3a-9a51-1d0c00000042",
  closed: "4f6d2a10-0b1e-4c3a-9a51-1d0c00000051",
  closedReply: "4f6d2a10-0b1e-4c3a-9a51-1d0c00000052",
  liveChat: "4f6d2a10-0b1e-4c3a-9a51-1d0c00000061",
  liveChatPhoto: "4f6d2a10-0b1e-4c3a-9a51-1d0c00000062",
  liveChatReply: "4f6d2a10-0b1e-4c3a-9a51-1d0c00000063",
  converted: "4f6d2a10-0b1e-4c3a-9a51-1d0c00000071",
  convertedReply: "4f6d2a10-0b1e-4c3a-9a51-1d0c00000072",
  waiting: "4f6d2a10-0b1e-4c3a-9a51-1d0c00000081",
} as const;

/**
 * Two 16×16 squares, blue and red: the pictures requesters send. Real PNGs, so
 * the upload accepts them, and two different ones: an asset is unique by its
 * bytes and its policy, so the same bytes twice would be one asset.
 */
const PHOTO = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGNQTX5NEmIY1TCqYfhqAAB2SXMQ7mVTQgAAAABJRU5ErkJggg==",
  "base64",
);
const SCREENSHOT = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGO4o6ZGEmIY1TCqYfhqAAATqigQ9JeO5gAAAABJRU5ErkJggg==",
  "base64",
);

/** Documentation addresses (RFC 5737), one per visitor: a visitor start is limited per address. */
const ADDRESS = {
  typed: "192.0.2.10",
  siteWaiting: "192.0.2.20",
  siteConverted: "192.0.2.30",
  banned: "192.0.2.40",
} as const;

/** Office hours, in the zone of each team's desk. */
const SALES_HOURS: BusinessCalendar = {
  timeZone: "Asia/Tehran",
  // Saturday to Wednesday 09:00–17:00, Thursday until 13:00.
  weekly: {
    sat: [[540, 1020]],
    sun: [[540, 1020]],
    mon: [[540, 1020]],
    tue: [[540, 1020]],
    wed: [[540, 1020]],
    thu: [[540, 780]],
  },
  holidays: [{ date: "2027-03-21" }],
};
const SUPPORT_HOURS: BusinessCalendar = {
  timeZone: "Europe/London",
  // Every day 08:00–22:00; New Year's Day closed.
  weekly: {
    sun: [[480, 1320]],
    mon: [[480, 1320]],
    tue: [[480, 1320]],
    wed: [[480, 1320]],
    thu: [[480, 1320]],
    fri: [[480, 1320]],
    sat: [[480, 1320]],
  },
  holidays: [{ date: "2027-01-01" }],
};

interface Staff {
  id: string;
  scope: OperatorScope;
  grants: readonly string[];
  verbs: DeskVerbs;
}

interface World {
  admin: Staff;
  lead: Staff;
  agentEn: Staff;
  agentFa: Staff;
  customerEn: string;
  customerFa: string;
  sales: string;
  support: string;
}

/**
 * Fill the demo's helpdesk. Runs after the install applied
 * {@link DEMO_HELPDESK_RECIPE} (the accounts, the features) and after
 * `seedDemoContent` (the two teams, the shop's widget).
 */
export async function seedDemoHelpdesk(prisma: PrismaClient, adminEmail: string): Promise<void> {
  const world = await assemble(prisma, adminEmail);
  await seedTeamsAtWork(prisma, world);

  await seedDamagedParcel(prisma, world);
  await seedMissingInvoice(prisma, world);
  await seedGuestQuestion(prisma);
  await seedOnHold(prisma, world);
  await seedSolved(prisma, world);
  await seedClosed(prisma, world);

  const account = await seedAccountWidget(prisma, world);
  // The live chat is started while its agent is present and the support desk has
  // no hours yet: an office calendar written first would start a chat seeded at
  // night offline. The hours come after the chats.
  await seedLiveChat(prisma, world);
  await seedConvertedChat(prisma, world, account);
  await seedWaitingChat(prisma, account);
  await seedOfficeHours(world);

  await seedCannedReplies(prisma, world);
  await seedBan(prisma, world);
}

// ---------------------------------------------------------------------------
// Who works the desk
// ---------------------------------------------------------------------------

async function staff(prisma: PrismaClient, email: string): Promise<Staff> {
  const user = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  const scope = await operatorScopeIn(user.id, ROOT_ORGANIZATION_ID);
  if (!scope) throw new Error(`The demo's ${email} is not a member of the root organisation.`);
  const grants = scopedPermissionsFor(await resolveScopedCapabilities(user.id));
  const can = (permission: string) => permissionGranted(grants, permission);
  return {
    id: user.id,
    scope,
    grants,
    verbs: {
      work: can("helpdesk_conversations.process"),
      edit: can("helpdesk_conversations.edit"),
      assign: can("helpdesk_assignments.edit"),
      moderate: can("helpdesk_moderation.edit"),
    },
  };
}

/** The accounts the recipe made, on their teams, with their scopes as the desk resolves them. */
async function assemble(prisma: PrismaClient, adminEmail: string): Promise<World> {
  const teams = await prisma.department.findMany({
    where: { organizationId: ROOT_ORGANIZATION_ID, key: { in: ["sales", "support"] } },
    select: { id: true, key: true },
  });
  const team = (key: string) => {
    const found = teams.find((t) => t.key === key);
    if (!found) throw new Error(`The demo's "${key}" team is missing: seedDemoContent runs first.`);
    return found.id;
  };
  const sales = team("sales");
  const support = team("support");

  const ids = await prisma.user.findMany({
    where: { email: { in: Object.values(DEMO_HELPDESK_EMAILS) } },
    select: { id: true, email: true },
  });
  const idOf = (email: string) => {
    const found = ids.find((u) => u.email === email);
    if (!found) throw new Error(`The demo's ${email} is missing: the helpdesk recipe makes it.`);
    return found.id;
  };

  // The teams, as an operator staffs them: the lead leads support and sells too;
  // each agent works one team. The demo's own operator, the one login the
  // runner prints, sits on sales, so their own queue, badges and replies on the
  // desk are not empty. Read by the scopes below.
  const admin = await prisma.user.findUniqueOrThrow({
    where: { email: adminEmail },
    select: { id: true },
  });
  const memberships: [string, string, boolean][] = [
    [sales, admin.id, false],
    [support, idOf(DEMO_HELPDESK_EMAILS.lead), true],
    [sales, idOf(DEMO_HELPDESK_EMAILS.lead), false],
    [support, idOf(DEMO_HELPDESK_EMAILS.agentEn), false],
    [sales, idOf(DEMO_HELPDESK_EMAILS.agentFa), false],
  ];
  for (const [departmentId, userId, isLead] of memberships) {
    const known = await prisma.departmentMember.findUnique({
      where: { departmentId_userId: { departmentId, userId } },
    });
    if (!known) await addMember(ROOT_ORGANIZATION_ID, departmentId, { userId, isLead });
  }

  return {
    admin: await staff(prisma, adminEmail),
    lead: await staff(prisma, DEMO_HELPDESK_EMAILS.lead),
    agentEn: await staff(prisma, DEMO_HELPDESK_EMAILS.agentEn),
    agentFa: await staff(prisma, DEMO_HELPDESK_EMAILS.agentFa),
    customerEn: idOf(DEMO_HELPDESK_EMAILS.customerEn),
    customerFa: idOf(DEMO_HELPDESK_EMAILS.customerFa),
    sales,
    support,
  };
}

/**
 * Each team's routing, and who is on duty: the lead and the English agent
 * online, the Persian one away. Hand-routed (`manual`), as a new desk starts:
 * agents claim, so nothing the demo leaves waiting is handed out behind a
 * designer's back.
 */
async function seedTeamsAtWork(prisma: PrismaClient, world: World): Promise<void> {
  for (const departmentId of [world.sales, world.support]) {
    const known = await prisma.helpdeskDepartmentSettings.findUnique({
      where: {
        organizationId_departmentId: { organizationId: ROOT_ORGANIZATION_ID, departmentId },
      },
    });
    if (known) continue;
    await putDepartmentSettings(ROOT_ORGANIZATION_ID, world.admin.id, departmentId, {
      routingStrategy: "manual",
      maxConcurrentChats: 3,
    });
  }
  const duty: [Staff, AgentStatus][] = [
    [world.lead, "ONLINE"],
    [world.agentEn, "ONLINE"],
    [world.agentFa, "AWAY"],
  ];
  for (const [person, status] of duty) await setAgentStatus(person.scope, status);
}

/** Both teams' office hours, from a business calendar each (#183 D4). */
async function seedOfficeHours(world: World): Promise<void> {
  const hours: [string, BusinessCalendar][] = [
    [world.sales, SALES_HOURS],
    [world.support, SUPPORT_HOURS],
  ];
  for (const [departmentId, officeHours] of hours) {
    await putDepartmentSettings(ROOT_ORGANIZATION_ID, world.admin.id, departmentId, {
      routingStrategy: "manual",
      officeHours,
      maxConcurrentChats: 3,
    });
  }
}

// ---------------------------------------------------------------------------
// Tickets
// ---------------------------------------------------------------------------

/** Whether a scenario already ran: its opening message is stored. */
async function done(prisma: PrismaClient, clientMessageId: string): Promise<boolean> {
  return (await prisma.helpdeskMessage.count({ where: { clientMessageId } })) > 0;
}

/** The lead routes a new conversation: a team and an agent, with the note a move asks for. */
async function triage(world: World, conversationId: string, departmentId: string, agent: Staff) {
  await assignConversation(world.lead.scope, world.lead.verbs, conversationId, {
    departmentId,
    assigneeId: agent.id,
    note: "Triaged by the lead.",
  });
}

/**
 * OPEN, from an account (`identity: account`), with a photo the customer
 * sent through `/me`'s upload and an internal note beside the public thread.
 */
async function seedDamagedParcel(prisma: PrismaClient, world: World): Promise<void> {
  if (await done(prisma, KEY.damaged)) return;
  const requester = { userId: world.customerEn, locale: "en" };
  const { ticket } = await openMyTicket(
    requester,
    {
      subject: "My parcel arrived damaged",
      body: "The box was crushed and the mug inside is chipped. Can you send a replacement?",
      clientMessageId: KEY.damaged,
    },
    ROOT_ORGANIZATION_ID,
  );
  await triage(world, ticket.id, world.support, world.agentEn);
  await postMessage(world.agentEn.scope, ticket.id, {
    body: "Courier damage. Check the replacement stock before promising a date.",
    visibility: "INTERNAL",
    clientMessageId: KEY.damagedNote,
  });
  await postMessage(world.agentEn.scope, ticket.id, {
    body: "Sorry about that! Could you send us a photo of the damage?",
    visibility: "PUBLIC",
    clientMessageId: KEY.damagedReply,
    force: true,
  });
  const photo = await uploadToMyTicket(world.customerEn, ticket.id, {
    body: PHOTO,
    contentType: "image/png",
    originalName: "damaged-mug.png",
  });
  await replyToMyTicket(world.customerEn, ticket.id, {
    body: "Here is the photo.",
    clientMessageId: KEY.damagedPhoto,
    attachmentIds: [photo.id],
  });
}

/** PENDING, from an account, in Persian: the agent waits for the customer's order number. */
async function seedMissingInvoice(prisma: PrismaClient, world: World): Promise<void> {
  if (await done(prisma, KEY.invoice)) return;
  const { ticket } = await openMyTicket(
    { userId: world.customerFa, locale: "fa" },
    {
      subject: "فاکتور سفارشم را دریافت نکردم",
      body: "سلام، فاکتور سفارش هفتهٔ گذشته‌ام به ایمیلم نرسیده است.",
      clientMessageId: KEY.invoice,
    },
    ROOT_ORGANIZATION_ID,
  );
  await triage(world, ticket.id, world.sales, world.agentFa);
  await postMessage(world.agentFa.scope, ticket.id, {
    body: "سلام، لطفاً شمارهٔ سفارش را بفرستید تا فاکتور را دوباره ارسال کنیم.",
    visibility: "PUBLIC",
    clientMessageId: KEY.invoiceReply,
    setStatus: "PENDING",
  });
}

/** NEW, from a guest (`identity: typed`): nobody has picked it up. */
async function seedGuestQuestion(prisma: PrismaClient): Promise<void> {
  if (await done(prisma, KEY.guest)) return;
  await openGuestTicket(
    {
      name: "Taylor Brooks",
      email: "taylor.brooks@guest.example",
      subject: "Do you ship to the islands?",
      body: "Hi, I would like to order a gift. Do you deliver to the islands, and how long does it take?",
      clientMessageId: KEY.guest,
      locale: "en",
    },
    ROOT_ORGANIZATION_ID,
  );
}

/**
 * ON_HOLD: the lead opened it for a customer on the phone and handed it to the
 * demo's operator, who put it on hold while a supplier answers.
 */
async function seedOnHold(prisma: PrismaClient, world: World): Promise<void> {
  if (await done(prisma, KEY.onHold)) return;
  const opened = await openTicketOnBehalf(world.lead.scope, {
    requester: { userId: world.customerEn },
    subject: "Engraving on a custom order",
    body: "Called in: wants the order engraved with initials. Asked the workshop whether it can be done.",
    visibility: "INTERNAL",
    priority: "HIGH",
    departmentId: world.sales,
    clientMessageId: KEY.onHold,
  });
  // The lead hands it to the demo's operator, who sits on sales.
  await assignConversation(world.lead.scope, world.lead.verbs, opened.conversationId, {
    assigneeId: world.admin.id,
    note: "Yours: the workshop answers you directly.",
  });
  await patchConversationTicket(
    world.admin.scope,
    opened.conversationId,
    { status: "ON_HOLD" },
    null,
  );
}

/** SOLVED today, in Persian: auto-close waits four days for it. */
async function seedSolved(prisma: PrismaClient, world: World): Promise<void> {
  if (await done(prisma, KEY.solved)) return;
  const { ticket } = await openMyTicket(
    { userId: world.customerFa, locale: "fa" },
    {
      subject: "تغییر نشانی تحویل",
      body: "لطفاً نشانی تحویل سفارشم را به محل کارم تغییر دهید.",
      clientMessageId: KEY.solved,
    },
    ROOT_ORGANIZATION_ID,
  );
  await triage(world, ticket.id, world.sales, world.agentFa);
  await postMessage(world.agentFa.scope, ticket.id, {
    body: "نشانی تحویل به‌روز شد. روز خوبی داشته باشید!",
    visibility: "PUBLIC",
    clientMessageId: KEY.solvedReply,
    setStatus: "SOLVED",
  });
}

/**
 * CLOSED: solved, then closed by `auto_close`, the event the auto-close sweep
 * applies (CLOSED has no other way in). Applied now rather than four days
 * after the solve: the demo has no four days, and the sweep would write the
 * same row.
 */
async function seedClosed(prisma: PrismaClient, world: World): Promise<void> {
  if (await done(prisma, KEY.closed)) return;
  const { ticket } = await openMyTicket(
    { userId: world.customerEn, locale: "en" },
    {
      subject: "How do I reset my password?",
      body: "I cannot find the link to reset my password.",
      clientMessageId: KEY.closed,
    },
    ROOT_ORGANIZATION_ID,
  );
  await triage(world, ticket.id, world.support, world.agentEn);
  await postMessage(world.agentEn.scope, ticket.id, {
    body: "Use 'Forgot password' on the sign-in page; the link arrives within a minute.",
    visibility: "PUBLIC",
    clientMessageId: KEY.closedReply,
    setStatus: "SOLVED",
  });
  const move = await inDeskTransaction(async (tx) => {
    const result = await applyTicketEvent(tx, ticket.id, { type: "auto_close" });
    return result ? moveOf(result) : null;
  });
  if (move) await publishTicketChanged(ticket.id, { moved: move });
}

// ---------------------------------------------------------------------------
// Chats
// ---------------------------------------------------------------------------

/**
 * The shop's signed-in area: a `jwt` widget whose visitors the site names, and
 * whose messages left with nobody online wait as chats (`queued_chat`), never
 * becoming tickets by themselves. Made through the admin service, as the
 * Widgets tab makes one. Answers the widget's key and a site token signer, with
 * a secret rotated for this run and kept nowhere.
 */
async function seedAccountWidget(prisma: PrismaClient, world: World) {
  let widget = await prisma.helpdeskWidget.findFirst({
    where: { organizationId: ROOT_ORGANIZATION_ID, name: DEMO_ACCOUNT_WIDGET_NAME },
    select: { id: true, key: true },
  });
  if (!widget) {
    const made = await createWidget(ROOT_ORGANIZATION_ID, world.admin.id, {
      name: DEMO_ACCOUNT_WIDGET_NAME,
      departmentIds: [world.sales],
      allowedOrigins: [ACCOUNT_ORIGIN],
      identityMode: "jwt",
      offlineMode: "queued_chat",
      config: {
        appearance: { primaryColor: "#0F766E", position: "bottom-right", launcherIcon: "chat" },
        texts: {
          en: { title: "Help with your order", greeting: "Hi! How can we help with your order?" },
          fa: {
            title: "کمک دربارهٔ سفارش",
            greeting: "سلام! چطور می‌توانیم دربارهٔ سفارشتان کمک کنیم؟",
          },
        },
        features: { attachments: true, rating: true, transcript: true, showQueuePosition: true },
      },
    });
    widget = { id: made.widget.id, key: made.widget.key };
  }
  const { key, id } = widget;
  let secret: string | null = null;
  const sign = async (claims: { sub: string; name: string; email: string }) => {
    secret ??= (await rotateSecret(ROOT_ORGANIZATION_ID, world.admin.id, id)).secret;
    return createSigner({ key: secret, algorithm: "HS256", expiresIn: 600_000, aud: key })(claims);
  };
  return { key, sign };
}

type AccountWidget = Awaited<ReturnType<typeof seedAccountWidget>>;

/** A site user arriving at the account widget with the site's token (`identity: site`). */
async function siteVisitorCall(
  widget: AccountWidget,
  ip: string,
  user: { sub: string; name: string; email: string },
): Promise<WidgetCall> {
  const token = await widget.sign(user);
  const page = await widgetForPage(widget.key, ACCOUNT_ORIGIN);
  await arriveSiteUser(page, token, { ip, locale: "en" });
  return widgetCall({ key: widget.key, origin: ACCOUNT_ORIGIN, token, ip, sessionUserId: null });
}

/** The shop's own widget (`seedChatWidget`): anonymous visitors, who type who they are. */
async function shopWidgetKey(prisma: PrismaClient): Promise<string> {
  const widget = await prisma.helpdeskWidget.findUniqueOrThrow({
    where: { key: "hw_demo-shop-site-widget-01" },
    select: { key: true },
  });
  return widget.key;
}

/**
 * ACTIVE, in Persian, with the English agent: a visitor of the shop's site who
 * typed their name in the pre-chat form (`identity: typed`), and sent a
 * screenshot through the widget's upload. Started while the agent is present,
 * so the chat starts live, and picked up by them.
 */
async function seedLiveChat(prisma: PrismaClient, world: World): Promise<void> {
  if (await done(prisma, KEY.liveChat)) return;
  await heartbeatAgent(world.agentEn.scope);
  const key = await shopWidgetKey(prisma);
  const page = await widgetForPage(key, SHOP_ORIGIN);
  const { token } = await startVisitor(page, {
    ip: ADDRESS.typed,
    locale: "fa",
    userAgent: "Mozilla/5.0 (demo)",
  });
  const call = await widgetCall({
    key,
    origin: SHOP_ORIGIN,
    token,
    ip: ADDRESS.typed,
    sessionUserId: null,
  });
  const opened = await openWidgetConversation(call, {
    body: "سلام، کد تخفیف در صفحهٔ پرداخت کار نمی‌کند.",
    clientMessageId: KEY.liveChat,
    preChat: {
      name: "کیان رستمی",
      email: "kian.rostami@visitor.example",
      departmentId: world.support,
    },
    pageUrl: `${SHOP_ORIGIN}/checkout`,
  });
  const conversationId = opened.conversation.id;
  await claimConversation(world.agentEn.scope, conversationId);
  const shot = await uploadWidgetFile(call, conversationId, {
    body: SCREENSHOT,
    contentType: "image/png",
    originalName: "checkout-error.png",
  });
  await sendWidgetMessage(call, conversationId, {
    body: "این تصویر خطاست.",
    clientMessageId: KEY.liveChatPhoto,
    attachmentIds: [shot.id],
  });
  await postMessage(world.agentEn.scope, conversationId, {
    body: "Thanks, I can see the error. Let me check the code for you.",
    visibility: "PUBLIC",
    clientMessageId: KEY.liveChatReply,
    force: true,
  });
}

/**
 * NEW ticket converted from a chat: a site user (`identity: site`) asked about a
 * refund, the Persian agent picked the chat up and turned it into a ticket to
 * follow up by email.
 */
async function seedConvertedChat(
  prisma: PrismaClient,
  world: World,
  widget: AccountWidget,
): Promise<void> {
  if (await done(prisma, KEY.converted)) return;
  const call = await siteVisitorCall(widget, ADDRESS.siteConverted, {
    sub: "site-user-2087",
    name: "Sam Rivera",
    email: "sam.rivera@shop.example",
  });
  const opened = await openWidgetConversation(call, {
    body: "I returned a jacket two weeks ago and have not seen the refund yet.",
    clientMessageId: KEY.converted,
    pageUrl: `${ACCOUNT_ORIGIN}/orders`,
  });
  const conversationId = opened.conversation.id;
  await claimConversation(world.agentFa.scope, conversationId);
  await postMessage(world.agentFa.scope, conversationId, {
    body: "I will check with the warehouse and follow up by email.",
    visibility: "PUBLIC",
    clientMessageId: KEY.convertedReply,
    force: true,
  });
  await convertChatToTicket(
    world.agentFa.scope,
    { assign: world.agentFa.verbs.assign },
    conversationId,
    {
      subject: "Refund for a returned jacket",
    },
  );
}

/**
 * QUEUED in the sales queue: a site user (`identity: site`) waiting. From the
 * account widget, whose chats wait for whoever comes back, so neither the
 * offline sweep nor anything else takes it before somebody claims it.
 */
async function seedWaitingChat(prisma: PrismaClient, widget: AccountWidget): Promise<void> {
  if (await done(prisma, KEY.waiting)) return;
  const call = await siteVisitorCall(widget, ADDRESS.siteWaiting, {
    sub: "site-user-1042",
    name: "رعنا مرادی",
    email: "rana.moradi@shop.example",
  });
  await openWidgetConversation(call, {
    body: "سلام، می‌خواهم سفارشم را لغو کنم.",
    clientMessageId: KEY.waiting,
    pageUrl: `${ACCOUNT_ORIGIN}/orders`,
  });
}

// ---------------------------------------------------------------------------
// The desk's furniture
// ---------------------------------------------------------------------------

/**
 * Canned replies of each kind: the organisation's, a team's (both shared,
 * written by the instance's operator, who configures the desk), and a
 * personal reply each for the operator and the two agents.
 */
async function seedCannedReplies(prisma: PrismaClient, world: World): Promise<void> {
  const replies: [Staff, Parameters<typeof createCannedReply>[1]][] = [
    [
      world.admin,
      {
        shortcut: "greeting",
        title: "Greeting",
        body: {
          en: "Hello {{requester.name}}, this is {{agent.name}}. How can I help?",
          fa: "سلام {{requester.name}}، {{agent.name}} هستم. چطور می‌توانم کمک کنم؟",
        },
        shared: true,
      },
    ],
    [
      world.admin,
      {
        shortcut: "returns",
        title: "Returns policy",
        body: {
          en: "You can return any item within 30 days. Reply here with your order number and we will send a label.",
          fa: "هر کالا را تا ۳۰ روز می‌توانید بازگردانید. شمارهٔ سفارش را بفرستید تا برگهٔ ارسال را بفرستیم.",
        },
        shared: true,
        departmentId: world.support,
      },
    ],
    [
      world.admin,
      {
        shortcut: "signature",
        title: "Signature",
        body: {
          en: "Best wishes,\n{{agent.name}}, the shop's support team",
          fa: "با احترام،\n{{agent.name}}، پشتیبانی فروشگاه",
        },
      },
    ],
    [
      world.agentEn,
      {
        shortcut: "thanks",
        title: "Thanks for waiting",
        body: { en: "Thanks for waiting, {{requester.name}}. I am on it." },
      },
    ],
    [
      world.agentFa,
      {
        shortcut: "followup",
        title: "پیگیری",
        body: { fa: "پرونده {{conversation.number}} را پیگیری می‌کنم و به‌زودی خبر می‌دهم." },
      },
    ],
  ];
  for (const [author, input] of replies) {
    const ownerUserId = input.shared ? null : author.id;
    const known = await prisma.helpdeskCannedReply.findFirst({
      where: { organizationId: ROOT_ORGANIZATION_ID, ownerUserId, shortcut: input.shortcut },
    });
    if (known) continue;
    await createCannedReply({ scope: author.scope, grants: author.grants }, input);
  }
}

/**
 * One ban: an anonymous visitor of the shop's site, banned by the lead for a
 * week, for what a ban is for. It bans the visitor alone, never an address,
 * so the demo models the narrowest ban.
 */
async function seedBan(prisma: PrismaClient, world: World): Promise<void> {
  if ((await prisma.helpdeskBan.count({ where: { organizationId: ROOT_ORGANIZATION_ID } })) > 0) {
    return;
  }
  const key = await shopWidgetKey(prisma);
  const page = await widgetForPage(key, SHOP_ORIGIN);
  const { visitorId } = await startVisitor(page, { ip: ADDRESS.banned, locale: "en" });
  await createBan(ROOT_ORGANIZATION_ID, world.lead.id, {
    visitorId,
    covers: "visitor",
    reason: "Sent the same advertising link into twenty chats.",
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
  });
}
