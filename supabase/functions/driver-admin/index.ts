// Koodai SaaS driver-admin: makes the login for a delivery driver, sets a new password, or removes a driver.
// Who may call it:
//   - a shop admin, for the shop's own drivers  (scope "shop")
//   - the Koodai super admin, for the Koodai driver pool (scope "pool")
// The driver row is written with the caller's own token, so the database rules and plan limits still apply.
// The service key is used only for the login itself.
//
// Drivers have no email. Supabase needs one, so a driver logs in with a Driver ID:
//   Koodai pool driver:  9876543210            -> 9876543210@driver.koodai.invalid
//   shop driver:         9876543210.ganesh     -> 9876543210.ganesh@driver.koodai.invalid   (ganesh = the shop link)
// .invalid can never receive mail.
const URL_ = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const DOMAIN = "@driver.koodai.invalid";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-dl-scope",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
class Fail extends Error { constructor(public status: number, m: string) { super(m); } }
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function call(path: string, method = "GET", body?: unknown, token = KEY, extra: Record<string, string> = {}) {
  const r = await fetch(URL_ + path, {
    method,
    headers: { apikey: KEY, Authorization: "Bearer " + token, "Content-Type": "application/json", Prefer: "return=representation", ...extra },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const t = await r.text();
  if (!r.ok) {
    const lim = t.match(/PLAN_LIMIT: ([^"]+)/);
    if (lim) throw new Fail(403, lim[1]);
    if (/duplicate key/i.test(t)) throw new Fail(409, "A driver with this phone number already exists.");
    console.error(method, path.split("?")[0], r.status, t.slice(0, 300)); throw new Fail(500, "The server could not finish this. Please try again.");
  }
  return t ? JSON.parse(t) : null;
}
const enc = encodeURIComponent;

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
  if (u && !u.app_metadata?.koodai_driver) { await call("/auth/v1/admin/users/" + u.id, "DELETE"); u = null; } // not made here: replace it
  if (u) await call("/auth/v1/admin/users/" + u.id, "PUT", { password, ban_duration: "none" });
  else await call("/auth/v1/admin/users", "POST", { email, password, email_confirm: true, app_metadata: { koodai_driver: true } });
}
function checkPassword(p: unknown): string {
  if (typeof p !== "string" || p.length < 4 || p.length > 30 || /\s/.test(p)) throw new Fail(400, "The password must have 4 or more characters, no spaces.");
  return p;
}
// Supabase needs 6+ characters, so "1234" is stored as a longer secret. driver.html makes the same secret at login. Keep both the same.
const driverSecret = (email: string, p: string) => "kd1." + p + "." + email.split("@")[0];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    if (req.method !== "POST") throw new Fail(405, "Use POST.");
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!token) throw new Fail(401, "Please log in again.");
    const b = await req.json().catch(() => ({}));
    const pool = b.scope === "pool";
    const hdr = pool ? { "x-dl-scope": "pool" } : {};
    const who = await call("/rest/v1/rpc/dl_whoami", "POST", {}, token, hdr).catch(() => { throw new Fail(401, "Please log in again."); });
    if (pool && !who?.platform) throw new Fail(403, "Only the Koodai admin can manage Koodai drivers.");
    if (!pool && !who?.shop?.id) throw new Fail(403, "Only the shop admin can manage drivers.");
    const db = (path: string, method = "GET", body?: unknown) => call("/rest/v1/" + path, method, body, token, hdr);
    // the driver must belong to this side (own shop / pool); reading it with the caller's token proves that
    const mine = async (id: unknown) => {
      const e = String(id || "").trim().toLowerCase();
      if (!e.endsWith(DOMAIN)) throw new Fail(400, "This driver has no Koodai login.");
      const rows = await db("dl_drivers?select=id,business_id&id=eq." + enc(e));
      const r = rows && rows[0];
      if (!r || (pool ? r.business_id !== null : r.business_id !== who.shop.id)) throw new Fail(404, "This driver was not found.");
      return e;
    };

    if (b.action === "create") {
      const phone = String(b.phone || "").replace(/\D/g, "").slice(-10);
      if (!/^[6-9]\d{9}$/.test(phone)) throw new Fail(400, "Enter the driver's 10-digit mobile number.");
      const name = String(b.name || "").trim().slice(0, 60);
      if (name.length < 2) throw new Fail(400, "Enter the driver's name.");
      const loginId = pool ? phone : phone + "." + who.shop.slug;
      const email = loginId + DOMAIN;
      const password = checkPassword(b.password);
      const exists = await db("dl_drivers?select=id&id=eq." + enc(email));
      if (exists && exists.length) throw new Fail(409, "A driver with this phone number already exists.");
      const data = {
        code: String(b.code || "").trim().slice(0, 12), name, phone, email, loginId,
        vehicle: String(b.vehicle || "Bike").slice(0, 30), online: false, createdAt: Date.now(),
      };
      // add the row first: plan limits and rules are checked here, before any login exists
      await db("dl_drivers", "POST", { id: email, data });
      try { await setLogin(email, driverSecret(email, password)); }
      catch (e) { await db("dl_drivers?id=eq." + enc(email), "DELETE"); throw e; }
      return reply(200, { ok: true, id: email, loginId });
    }
    if (b.action === "set_password") {
      const e = await mine(b.id);
      await setLogin(e, driverSecret(e, checkPassword(b.password)));
      return reply(200, { ok: true });
    }
    if (b.action === "remove") {
      const e = await mine(b.id);
      await db("dl_drivers?id=eq." + enc(e), "DELETE");
      const u = await findLogin(e);
      if (u) await call("/auth/v1/admin/users/" + u.id, "DELETE");
      return reply(200, { ok: true });
    }
    throw new Fail(400, "Unknown action.");
  } catch (e) {
    if (e instanceof Fail) return reply(e.status, { error: e.message });
    console.error(e);
    return reply(500, { error: "Something went wrong. Please try again." });
  }
});
