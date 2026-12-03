// Shared Swade Stripe adapter helper for SWADEBASE edge functions.
// Site keys live in swadebase_ops.stripe_edge_secrets and are loaded via a service-role RPC.
import { createClient } from "npm:@supabase/supabase-js@2.96.0";

const DEFAULT_API = "https://swadebase.cloud/api/adapters/stripe/v1";

type Secrets = { api: string; site_key: string; webhook_secret: string };
const cache = new Map<string, Secrets>();

const publicBase = () => (Deno.env.get("SUPABASE_URL") || "https://swadebase.cloud").replace(/\/app\/[^/]+\/?$/, "");
const admin = () =>
  createClient(publicBase(), Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    db: { schema: "public" },
    auth: { persistSession: false },
  });

export async function siteStripeSecrets(site: string): Promise<Secrets> {
  const hit = cache.get(site);
  if (hit) return hit;
  const { data, error } = await admin().rpc("get_stripe_edge_secrets", { p_site: site });
  if (error || !data) throw new Error("payments not configured");
  const value = typeof data === "string" ? JSON.parse(data) : data;
  const secrets: Secrets = {
    api: String(value.api || DEFAULT_API),
    site_key: String(value.site_key || ""),
    webhook_secret: String(value.webhook_secret || ""),
  };
  if (!secrets.site_key.startsWith("sws_") || !secrets.webhook_secret) throw new Error("payments not configured");
  cache.set(site, secrets);
  return secrets;
}

export async function adapter<T = any>(site: string, method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const s = await siteStripeSecrets(site);
  const r = await fetch(s.api.replace(/\/$/, "") + path, {
    method,
    headers: { authorization: `Bearer ${s.site_key}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error(j?.error?.message || `payments error ${r.status}`);
  return j.data as T;
}

function lineItemsFromStripe(input: any): any[] | undefined {
  if (Array.isArray(input?.line_items)) {
    return input.line_items.map((it: any) => {
      if (it.price) return { price: it.price, quantity: it.quantity || 1 };
      const pd = it.price_data || {};
      const rec = pd.recurring || {};
      return {
        name: pd.product_data?.name || pd.product || "Item",
        amount: pd.unit_amount,
        currency: pd.currency || "usd",
        quantity: it.quantity || 1,
        interval: rec.interval,
        interval_count: rec.interval_count,
        description: pd.product_data?.description,
      };
    });
  }
  if (input?.price) return [{ price: input.price, quantity: input.quantity || 1 }];
  return undefined;
}

/** Map a typical Stripe checkout.sessions.create body onto the adapter /checkout API. */
export async function adapterCheckout(site: string, input: Record<string, any>, extra: Record<string, any> = {}) {
  const metadata = { ...(input.metadata || {}), ...(extra.metadata || {}) };
  if (site === "abagale" && metadata.app == null) metadata.app = "abagale";
  if (site === "videosaywhat" && metadata.app == null) metadata.app = "videosaywhat";
  if (site === "teachvirt" && metadata.app == null) metadata.app = "teachvirt";
  if (site === "resinglab" && metadata.app == null) metadata.app = "resinglab";
  if (site === "tokencsi" && metadata.app == null) metadata.app = "tokencsi";
  const body: Record<string, any> = {
    mode: input.mode || extra.mode || "payment",
    ui_mode: input.ui_mode || extra.ui_mode,
    line_items: lineItemsFromStripe({ ...extra, ...input }),
    price: input.price || extra.price,
    quantity: input.quantity || extra.quantity,
    success_url: input.success_url || extra.success_url,
    cancel_url: input.cancel_url || extra.cancel_url,
    return_url: input.return_url || extra.return_url,
    recovery_url: input.recovery_url || extra.recovery_url,
    customer_ref: extra.customer_ref || input.customer_ref || input.client_reference_id || metadata.user_id,
    customer_email: extra.customer_email || input.customer_email,
    client_reference_id: input.client_reference_id || extra.client_reference_id,
    metadata,
    allow_promotion_codes: input.allow_promotion_codes || extra.allow_promotion_codes,
    trial_days: extra.trial_days || input.subscription_data?.trial_period_days || input.trial_days,
    connected_ref: extra.connected_ref || input.connected_ref,
    application_fee_bps: extra.application_fee_bps ?? input.application_fee_bps,
    application_fee_amount: extra.application_fee_amount ?? input.application_fee_amount,
    automatic_tax: input.automatic_tax?.enabled === true || extra.automatic_tax === true,
  };
  return await adapter<{ id: string; url: string | null; client_secret: string | null; mode: string }>(site, "POST", "/checkout", body);
}

export async function adapterCheckoutSession(site: string, id: string) {
  return await adapter(site, "GET", `/checkout/session?id=${encodeURIComponent(id)}`);
}

export async function adapterExpireCheckout(site: string, id: string) {
  return await adapter(site, "POST", "/checkout/session/expire", { id });
}

export async function adapterPortal(site: string, input: { customer_ref?: string; customer?: string; return_url: string }) {
  return await adapter<{ url: string }>(site, "POST", "/portal", input);
}

export async function verifySwadeEvent(site: string, req: Request): Promise<any> {
  return verifySwadeEventRaw(site, await req.text(), req.headers.get("x-swade-signature") || "");
}

export async function verifySwadeEventRaw(site: string, raw: string, header: string): Promise<any> {
  let t = 0;
  const sigs: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.split("=", 2);
    if (k === "t") t = Number(v);
    if (k === "v1" && v) sigs.push(v);
  }
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - t) > 300) throw new Error("bad signature");
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode((await siteStripeSecrets(site)).webhook_secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${raw}`)));
  const expected = Array.from(mac).map((b) => b.toString(16).padStart(2, "0")).join("");
  if (!sigs.some((s) => s.length === expected.length && timingSafe(s, expected))) throw new Error("bad signature");
  return JSON.parse(raw);
}

function timingSafe(a: string, b: string) {
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
