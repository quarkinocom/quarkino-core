/**
 * HTTP smoke checks for the compose-bundle jobs (M74 T74.10). Runs in a
 * container on the instance's compose network (the `smoke` service of
 * `scripts/ci/docker-compose.ci.yml`), so nothing is published on the shared
 * runner host. Prints one JSON line per check: `{"check", "ok", "detail"?}`,
 * and, for `write`, one `{"state"}` line the driver hands to `verify`.
 *
 *   smoke.ts ready
 *   smoke.ts install [--recipes a,b]
 *   smoke.ts write
 *   smoke.ts verify --state <json>
 *   smoke.ts reads
 *
 * The owner's credentials arrive in the environment (SMOKE_OWNER_EMAIL,
 * SMOKE_OWNER_PASSWORD, SMOKE_NEW_PASSWORD), never on the command line, and
 * no line this prints holds them. What it relies on, each measured against
 * the code (T74.10's MR record has the references):
 *
 * - A generated owner password signs in to a session that may only set a new
 *   one, and setting it ends every session: the check signs in again.
 * - The owner holds the developer tier, whose two-factor policy is
 *   `required`, so an admin write needs the `step_up` cookie a sign-in sets.
 * - Cookies are `Secure` in production and scoped to paths: they are read
 *   from `Set-Cookie` and sent by hand, one set for the owner and one for the
 *   guest, since a cart read with the owner's cookie becomes the owner's.
 *
 * Runs on the image's Node, which strips the types; it imports nothing.
 */

const BASE = process.env.SMOKE_BASE_URL ?? "http://api:4000";
const OWNER_EMAIL = process.env.SMOKE_OWNER_EMAIL ?? "";
const OWNER_PASSWORD = process.env.SMOKE_OWNER_PASSWORD ?? "";
const NEW_PASSWORD = process.env.SMOKE_NEW_PASSWORD ?? "";
const SECRETS = [OWNER_PASSWORD, NEW_PASSWORD].filter((value) => value.length > 0);

type Json = Record<string, unknown>;
interface Answer {
  status: number;
  json: Json;
  text: string;
}

let failed = false;

function print(line: Json): void {
  let text = JSON.stringify(line);
  for (const secret of SECRETS) text = text.split(secret).join("[secret]");
  process.stdout.write(`${text}\n`);
}

async function check(name: string, run: () => Promise<string | void>): Promise<boolean> {
  try {
    const detail = await run();
    print({ check: name, ok: true, ...(detail ? { detail } : {}) });
    return true;
  } catch (error) {
    failed = true;
    print({ check: name, ok: false, detail: (error as Error).message });
    return false;
  }
}

class Session {
  private readonly cookies = new Map<string, string>();

  async send(method: string, path: string, body?: unknown): Promise<Answer> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers["content-type"] = "application/json";
    if (this.cookies.size > 0) {
      headers.cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    }
    const response = await fetch(`${BASE}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15_000),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(";")[0]!;
      const at = pair.indexOf("=");
      const name = pair.slice(0, at).trim();
      const value = pair.slice(at + 1).trim();
      if (value === "" || /max-age=0\b/i.test(cookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const text = await response.text();
    let json: Json = {};
    try {
      json = JSON.parse(text) as Json;
    } catch {
      // Not every answer is JSON; the status says enough.
    }
    return { status: response.status, json, text };
  }
}

function expectStatus(answer: Answer, status: number, what: string): Json {
  if (answer.status !== status) {
    throw new Error(
      `${what}: expected ${status}, got ${answer.status}: ${answer.text.slice(0, 300)}`,
    );
  }
  return answer.json;
}

function field<T>(object: unknown, path: string): T {
  let value: unknown = object;
  for (const key of path.split(".")) value = (value as Json | undefined)?.[key];
  return value as T;
}

function argument(name: string): string | undefined {
  const at = process.argv.indexOf(name);
  return at === -1 ? undefined : process.argv[at + 1];
}

// --- the checks ----------------------------------------------------------------

async function ready(): Promise<void> {
  await check("the API answers /health/ready with the database and Redis", async () => {
    const deadline = Date.now() + 180_000;
    let last = "no answer";
    while (Date.now() < deadline) {
      try {
        const answer = await new Session().send("GET", "/health/ready");
        if (answer.status === 200 && answer.json.db === true && answer.json.redis === true) {
          return answer.text;
        }
        last = `${answer.status} ${answer.text.slice(0, 200)}`;
      } catch (error) {
        last = (error as Error).message;
      }
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
    throw new Error(`not ready after 180 s: ${last}`);
  });
}

/** The owner, signed in: through the one-time password change when the install generated it. */
async function owner(): Promise<Session> {
  const session = new Session();
  const first = await session.send("POST", "/admin/auth/login", {
    email: OWNER_EMAIL,
    password: OWNER_PASSWORD,
  });
  const admin = field<Json>(expectStatus(first, 200, "owner sign-in"), "admin");
  if (!admin) throw new Error(`owner sign-in: no admin in the answer: ${first.text.slice(0, 200)}`);
  if (admin.passwordChangeRequired !== true) return session;
  if (!NEW_PASSWORD) throw new Error("the owner must choose a password, and none was given");
  const changed = await session.send("PATCH", "/admin/auth/me", {
    currentPassword: OWNER_PASSWORD,
    newPassword: NEW_PASSWORD,
  });
  expectStatus(changed, 200, "the owner's new password");
  // Setting it ended every session, this one with it.
  const again = new Session();
  const second = await again.send("POST", "/admin/auth/login", {
    email: OWNER_EMAIL,
    password: NEW_PASSWORD,
  });
  if (
    field<boolean>(
      expectStatus(second, 200, "owner sign-in, again"),
      "admin.passwordChangeRequired",
    )
  ) {
    throw new Error("the new password did not hold: the owner must still change it");
  }
  return again;
}

async function signedIn(): Promise<Session | null> {
  let session: Session | null = null;
  await check("the owner signs in, and reads their account", async () => {
    session = await owner();
    const me = await session.send("GET", "/admin/auth/me");
    return `roles ${JSON.stringify(field(expectStatus(me, 200, "GET /admin/auth/me"), "admin.roles"))}`;
  });
  return session;
}

async function page(): Promise<void> {
  await check("a published page reads: /content/page/about", async () => {
    const answer = await new Session().send("GET", "/content/page/about");
    const entry = expectStatus(answer, 200, "GET /content/page/about");
    if (entry.slug !== "about" || typeof entry.title !== "string") {
      throw new Error(`unexpected entry: ${answer.text.slice(0, 200)}`);
    }
    return `"${entry.title}"`;
  });
}

async function products(expected?: number): Promise<number> {
  let total = -1;
  await check(`the catalogue lists ${expected ?? "its"} products`, async () => {
    const answer = await new Session().send("GET", "/catalog/products?pageSize=100");
    total = field<number>(expectStatus(answer, 200, "GET /catalog/products"), "total");
    if (expected !== undefined && total !== expected) {
      throw new Error(`expected ${expected} products, listed ${total}`);
    }
    return `${total}`;
  });
  return total;
}

async function productId(slug: string): Promise<string> {
  const answer = await new Session().send("GET", `/catalog/products/${slug}`);
  const id =
    field<string>(expectStatus(answer, 200, `GET /catalog/products/${slug}`), "product.id") ??
    field<string>(answer.json, "id");
  if (!id) throw new Error(`no id for ${slug}: ${answer.text.slice(0, 200)}`);
  return id;
}

/** A guest cart holding `slug`, and the shipping offer to Germany: the checkout's quote. */
async function quote(
  slug: string,
): Promise<{ guest: Session; methodId: string; totalMinor: number }> {
  const guest = new Session();
  expectStatus(await guest.send("GET", "/cart"), 200, "GET /cart");
  const added = await guest.send("POST", "/cart/lines", { productId: await productId(slug) });
  const money = field<Json>(expectStatus(added, 201, "POST /cart/lines"), "cart.money");
  const offers = await guest.send("GET", "/shipping/offers?country=DE");
  const offer = (
    field<Json[]>(expectStatus(offers, 200, "GET /shipping/offers"), "offers") ?? []
  ).find((candidate) => candidate.methodKey === "standard_delivery");
  if (!offer) throw new Error(`no standard_delivery offer to DE: ${offers.text.slice(0, 200)}`);
  return {
    guest,
    methodId: String(offer.methodId),
    totalMinor: Number(money.totalMinor) + Number(offer.amountMinor),
  };
}

async function shopQuote(): Promise<void> {
  await check("a guest's checkout quote: a mug in the cart, delivered to Germany", async () => {
    const { totalMinor } = await quote("ceramic-mug");
    if (!(totalMinor > 0)) throw new Error(`a quote of ${totalMinor}`);
    return `${totalMinor} minor units`;
  });
}

async function install(): Promise<void> {
  const recipes = (argument("--recipes") ?? "").split(",").filter(Boolean);
  await ready();
  await signedIn();
  if (recipes.includes("corporate-site")) await page();
  if (recipes.includes("shop")) {
    await products(6);
    await shopQuote();
  }
}

async function write(): Promise<void> {
  await ready();
  const session = await signedIn();
  if (!session) return;
  const admin: Session = session;
  const state: Json = {};
  await check("the owner edits a setting: tagline", async () => {
    const answer = await admin.send("PATCH", "/admin/settings/tagline", {
      value: "Smoke-tested tagline",
    });
    state.tagline = field(
      expectStatus(answer, 200, "PATCH /admin/settings/tagline"),
      "setting.value",
    );
  });
  await check("the owner turns on guest checkout", async () => {
    const answer = await admin.send("PATCH", "/admin/settings/checkout_guest_enabled", {
      value: true,
    });
    expectStatus(answer, 200, "PATCH /admin/settings/checkout_guest_enabled");
  });
  await check("a guest places an order: a tote to Berlin", async () => {
    const { guest, methodId } = await quote("canvas-tote");
    const answer = await guest.send("POST", "/checkout", {
      shippingMethodId: methodId,
      address: { address1: "Beispielstraße 1", city: "Berlin", zip: "10115", countryCode: "DE" },
      email: "guest@ci.example.test",
      consentAccepted: true,
    });
    const order = field<Json>(expectStatus(answer, 201, "POST /checkout"), "order");
    state.order = { id: order.id, orderNumber: order.orderNumber, totalCents: order.totalCents };
    return `${String(order.orderNumber)}, ${String(order.totalCents)}`;
  });
  await check("a visitor submits the contact form", async () => {
    const answer = await new Session().send("POST", "/forms/contact-us/submissions", {
      values: {
        full_name: "CI Smoke",
        email: "visitor@ci.example.test",
        message: "Before the upgrade.",
      },
    });
    state.submission = field(expectStatus(answer, 201, "POST /forms/contact-us/submissions"), "id");
  });
  state.products = await products();
  print({ state });
}

async function verify(): Promise<void> {
  const state = JSON.parse(argument("--state") ?? "{}") as Json;
  await ready();
  const session = await signedIn();
  await page();
  await products(state.products as number);
  if (!session) return;
  const admin: Session = session;
  await check("the order reads back unchanged", async () => {
    const before = state.order as Json;
    const answer = await admin.send("GET", `/admin/orders/${String(before.id)}`);
    const order = field<Json>(expectStatus(answer, 200, "GET /admin/orders/:id"), "order");
    if (order.orderNumber !== before.orderNumber || order.totalCents !== before.totalCents) {
      throw new Error(`was ${JSON.stringify(before)}, reads ${answer.text.slice(0, 200)}`);
    }
  });
  await check("the submission reads back unchanged", async () => {
    const answer = await admin.send("GET", `/admin/submissions/${String(state.submission)}`);
    const values =
      field<Json[]>(expectStatus(answer, 200, "GET /admin/submissions/:id"), "submission.values") ??
      [];
    const message = values.find((value) => value.key === "message");
    if (message?.value !== "Before the upgrade.") throw new Error(answer.text.slice(0, 300));
  });
  await check("the edited setting survived the reference sync (#1149 AC6)", async () => {
    const answer = await admin.send("GET", "/admin/settings/tagline");
    const value = field(expectStatus(answer, 200, "GET /admin/settings/tagline"), "setting.value");
    if (value !== state.tagline)
      throw new Error(`was ${JSON.stringify(state.tagline)}, reads ${JSON.stringify(value)}`);
  });
  await check("guest checkout is still on", async () => {
    const answer = await admin.send("GET", "/admin/settings/checkout_guest_enabled");
    const value = field(
      expectStatus(answer, 200, "GET /admin/settings/checkout_guest_enabled"),
      "setting.value",
    );
    if (value !== true) throw new Error(`reads ${JSON.stringify(value)}`);
  });
}

async function reads(): Promise<void> {
  await ready();
  await signedIn();
  await page();
  await products();
}

const MODES: Record<string, () => Promise<void>> = { ready, install, write, verify, reads };
const mode = MODES[process.argv[2] ?? ""];
if (!mode) {
  print({ check: "usage", ok: false, detail: `smoke.ts ${Object.keys(MODES).join(" | ")}` });
  process.exit(3);
}
await mode();
process.exit(failed ? 1 : 0);
