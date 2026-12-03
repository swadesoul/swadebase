// In-memory PostgREST + Stripe API + mail fakes for webhook tests. No network, no real keys.
export type Row = Record<string, any>;
export class FakeDb {
  tables: Record<string, Row[]> = {};
  unique: Record<string, string[]> = { paid_fulfillments: ["fulfillment_key"] };
  rpcs: Record<string, (args: any) => any> = {};
  log: string[] = [];
  seed(t: string, rows: Row[]) { this.tables[t] = rows.map((r) => ({ ...r })); }
  rows(t: string) { return (this.tables[t] ??= []); }
  private match(r: Row, filters: [string, string][]) {
    return filters.every(([col, f]) => {
      const i = f.indexOf("."); const op = f.slice(0, i); const v = f.slice(i + 1);
      const cell = r[col];
      if (op === "eq") return String(cell) === v;
      if (op === "neq") return String(cell) !== v;
      if (op === "is") return v === "null" ? cell == null : String(cell) === v;
      if (op === "in") return v.replace(/^\(|\)$/g, "").split(",").map((x) => x.replace(/^"|"$/g, "")).includes(String(cell));
      if (op === "gt") return Number(cell) > Number(v);
      throw new Error("unsupported filter " + f);
    });
  }
  async handle(req: Request): Promise<Response> {
    const u = new URL(req.url);
    const path = u.pathname.replace(/^\/rest\/v1\//, "");
    const accept = req.headers.get("accept") ?? "";
    const prefer = req.headers.get("prefer") ?? "";
    const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });
    if (path.startsWith("rpc/")) {
      const name = path.slice(4); const args = req.method === "GET" ? {} : await req.json();
      this.log.push(`rpc ${name}`);
      const fn = this.rpcs[name]; if (!fn) return json({ code: "PGRST202", message: "no rpc " + name }, 404);
      return json(await fn(args));
    }
    const table = path; const filters: [string, string][] = [];
    let limit: number | null = null;
    for (const [k, v] of u.searchParams) {
      if (k === "select" || k === "order" || k === "on_conflict" || k === "columns") continue;
      if (k === "limit") { limit = Number(v); continue; }
      filters.push([k, v]);
    }
    let out: Row[] = [];
    if (req.method === "GET" || req.method === "HEAD") {
      out = this.rows(table).filter((r) => this.match(r, filters));
    } else if (req.method === "POST") {
      const body = await req.json(); const items = Array.isArray(body) ? body : [body];
      for (const it of items) {
        for (const col of this.unique[table] ?? []) {
          if (this.rows(table).some((r) => r[col] === it[col])) {
            if (prefer.includes("resolution=ignore-duplicates")) continue;
            return json({ code: "23505", message: `duplicate key value violates unique constraint (${col})`, details: null, hint: null }, 409);
          }
        }
        const row = { status: "pending", attempts: 1, created_at: new Date().toISOString(), ...it };
        if (table === "founding_passes" && row.pass_number == null) row.pass_number = this.rows(table).length + 1;
        this.rows(table).push(row); out.push(row);
      }
      this.log.push(`insert ${table}`);
    } else if (req.method === "PATCH") {
      const body = await req.json();
      out = this.rows(table).filter((r) => this.match(r, filters));
      for (const r of out) Object.assign(r, body);
      this.log.push(`update ${table} ${JSON.stringify(Object.keys(body))} x${out.length}`);
    } else return json({ message: "method" }, 405);
    if (limit != null) out = out.slice(0, limit);
    if (req.method !== "GET" && !prefer.includes("return=representation")) return new Response(null, { status: 201 });
    if (accept.includes("vnd.pgrst.object")) {
      if (out.length === 1) return json(out[0]);
      return json({ code: "PGRST116", details: `The result contains ${out.length} rows`, message: "JSON object requested, multiple (or no) rows returned" }, 406);
    }
    return json(out);
  }
}

export const SUPABASE_URL = "http://fake-supabase.local";
export function installFetch(db: FakeDb, charges: Record<string, any>, mails: any[], forwards: any[]) {
  (globalThis as any).fetch = async (input: any, init?: any) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const url = req.url;
    if (url.startsWith(SUPABASE_URL + "/rest/v1/")) return db.handle(req);
    if (url.startsWith(SUPABASE_URL + "/auth/v1/")) return new Response(JSON.stringify({ users: [] }), { status: 200 });
    const m = url.match(/^https:\/\/api\.stripe\.com\/v1\/charges\/([^/?]+)/);
    if (m) { const c = charges[m[1]]; return new Response(JSON.stringify(c ?? { error: { message: "no such charge" } }), { status: c ? 200 : 404, headers: { "content-type": "application/json" } }); }
    if (url.startsWith("https://swadebase.cloud/app/abagale/functions/v1/")) {
      forwards.push({ url, sig: req.headers.get("stripe-signature"), body: await req.text() });
      return new Response(JSON.stringify({ received: true }), { status: 200 });
    }
    mails.push({ url }); return new Response(JSON.stringify({ id: "mail" }), { status: 200 });
  };
}

export async function stripeSign(raw: string, secret: string, t = Math.floor(Date.now() / 1000)) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${raw}`));
  return `t=${t},v1=` + Array.from(new Uint8Array(mac)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

let captured: ((req: Request) => Promise<Response>) | null = null;
export function captureServe() {
  (Deno as any).serve = (a: any, b?: any) => { captured = typeof a === "function" ? a : b; return { finished: Promise.resolve(), shutdown() {} }; };
}
export function takeHandler() { const h = captured; captured = null; if (!h) throw new Error("no handler captured"); return h; }
export function setCaptured(h: any) { captured = h; }
