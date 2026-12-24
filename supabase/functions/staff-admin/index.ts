// Koodai for Stores staff-admin: lets a shop admin add a staff username, set a new password, or remove a user.
// This function checks the caller itself: the login token must belong to an active admin in public.staff.
// Tables are read and changed with the admin's own token, so the database rules still apply. The service key is used only for logins.
const URL_ = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
// Staff have no email. Supabase needs one, so "ravi" of shop "ganesh-fruits" is stored as ravi+ganesh-fruits@staff.koodai.invalid
// (.invalid can never receive mail). The shop link is part of it, so every shop can have its own "ravi".
// Passwords can only be set for these usernames of the admin's OWN shop, never for a real email account.
const DOMAIN = "@staff.koodai.invalid";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const DEPTS = ["billing", "online", "stock", "campaigns"];
class Fail extends Error { constructor(public status: number, m: string) { super(m); } }
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function call(path: string, method = "GET", body?: unknown, token = KEY) {
  const r = await fetch(URL_ + path, {
    method,
    headers: { apikey: KEY, Authorization: "Bearer " + token, "Content-Type": "application/json", Prefer: "return=representation" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const t = await r.text();
  if (!r.ok) {
    const lim = t.match(/PLAN_LIMIT: ([^"]+)/); // a plan limit from the database: show it to the admin as it is
    if (lim) throw new Fail(403, lim[1]);
    console.error(method, path.split("?")[0], r.status, t.slice(0, 300)); throw new Fail(500, "The server could not finish this. Please try again.");
  }
  return t ? JSON.parse(t) : null;
}
const enc = encodeURIComponent;
const staffRow = async (email: string, token: string) => (await call("/rest/v1/staff?select=email,role,active&email=eq." + enc(email), "GET", undefined, token))[0];

type Shop = { id: string; slug: string };
async function requireAdmin(req: Request): Promise<{ token: string; shop: Shop }> {
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) throw new Fail(401, "Please log in again.");
  const r = await fetch(URL_ + "/auth/v1/user", { headers: { apikey: KEY, Authorization: "Bearer " + token } });
  if (!r.ok) { await r.body?.cancel(); throw new Fail(401, "Please log in again."); }
  const email = String((await r.json()).email || "").toLowerCase();
  const s = email ? await staffRow(email, token) : null;
  if (!s || !s.active || s.role !== "admin") throw new Fail(403, "Only the shop admin can do this.");
  const shop = await call("/rest/v1/rpc/my_business", "POST", {}, token);
  if (!shop?.id || !shop?.slug || shop.status === "cancelled") throw new Fail(403, "This shop is not active.");
  return { token, shop: { id: shop.id, slug: shop.slug } };
}
async function findLogin(email: string) {
  for (let page = 1; ; page++) {
    const users = (await call(`/auth/v1/admin/users?page=${page}&per_page=200`)).users || [];
    const u = users.find((x: { email?: string }) => (x.email || "").toLowerCase() === email);
    if (u) return u;
    if (users.length < 200) return null;
  }
}
async function setLogin(email: string, password: string) {
  let u = await findLogin(email);
  // A username login that this function did not create is not trusted: remove it and make a clean one.
  if (u && email.endsWith(DOMAIN) && !u.app_metadata?.koodai_staff) { await call("/auth/v1/admin/users/" + u.id, "DELETE"); u = null; }
  if (u) await call("/auth/v1/admin/users/" + u.id, "PUT", { password, ban_duration: "none" });
  else await call("/auth/v1/admin/users", "POST", { email, password, email_confirm: true, app_metadata: { koodai_staff: true } });
}
function checkPassword(p: unknown): string {
  if (typeof p !== "string" || p.length < 4 || p.length > 30 || /\s/.test(p)) throw new Fail(400, "The password must have 4 or more characters, no spaces.");
  return p;
}
// Supabase needs 6+ characters, so a staff password like "1234" is stored as a longer secret.
// The shop app makes the same secret when the staff member logs in (see staffSecret in web/index.html). Keep both the same.
const staffSecret = (email: string, p: string) => "kd1." + p + "." + email.split("@")[0];
async function target(email: unknown, token: string): Promise<string> {
  const e = String(email || "").trim().toLowerCase(), s = await staffRow(e, token);
  if (!s) throw new Fail(404, "This user was not found.");
  if (s.role === "admin") throw new Fail(403, "The admin account cannot be changed here.");
  return e;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    if (req.method !== "POST") throw new Fail(405, "Use POST.");
    const { token, shop } = await requireAdmin(req);
    const own = "+" + shop.slug + DOMAIN; // every username login of this shop ends with this
    const db = (path: string, method = "GET", body?: unknown) => call("/rest/v1/" + path, method, body, token);
    const b = await req.json().catch(() => ({}));
    if (b.action === "create") {
      const name = String(b.username || "").trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9._-]{2,19}$/.test(name)) throw new Fail(400, "Username: 3 to 20 letters or numbers, no spaces.");
      const password = checkPassword(b.password), email = name + own;
      const wanted = Array.isArray(b.locations) ? [...new Set(b.locations.map(String))] : [];
      const real = (await db("locations?select=id&active=eq.true")).map((l: { id: string }) => l.id);
      if (!wanted.length || !wanted.every((x) => real.includes(x))) throw new Fail(400, "Choose at least one branch.");
      const departments = Array.isArray(b.departments) ? [...new Set(b.departments.map(String))] : [];
      if (!departments.length || !departments.every((x) => DEPTS.includes(x as string))) throw new Fail(400, "Choose at least one department.");
      if (await staffRow(email, token)) throw new Fail(409, "This username is already used.");
      const lim = await call("/rest/v1/rpc/my_plan_limits", "POST", {}, token); // check the plan before making a login
      if (lim && lim.staff != null && lim.staff_used >= lim.staff)
        throw new Fail(403, `Your ${lim.label} allows ${lim.staff} staff login${lim.staff == 1 ? "" : "s"}. Upgrade your Koodai plan to add more.`);
      await setLogin(email, staffSecret(email, password)); // without a staff row this login can open nothing
      await db("staff", "POST", { email, business_id: shop.id, role: "billing", active: true, departments });
      try { await db("staff_locations", "POST", wanted.map((location_id) => ({ email, location_id }))); }
      catch (e) { await db("staff?email=eq." + enc(email), "DELETE"); throw e; }
      return reply(200, { ok: true });
    }
    if (b.action === "set_password") {
      const e = await target(b.email, token);
      if (!e.endsWith(own)) throw new Fail(403, "This person logs in with an email. They can use Forgot password on the login page.");
      await setLogin(e, staffSecret(e, checkPassword(b.password)));
      return reply(200, { ok: true });
    }
    if (b.action === "remove") {
      const e = await target(b.email, token);
      await db("staff?email=eq." + enc(e), "DELETE"); // branches go with it; bills stay
      if (e.endsWith(own)) { const u = await findLogin(e); if (u) await call("/auth/v1/admin/users/" + u.id, "PUT", { ban_duration: "876000h" }); }
      return reply(200, { ok: true });
    }
    throw new Fail(400, "Unknown action.");
  } catch (e) {
    if (e instanceof Fail) return reply(e.status, { error: e.message });
    console.error(e);
    return reply(500, { error: "Something went wrong. Please try again." });
  }
});
