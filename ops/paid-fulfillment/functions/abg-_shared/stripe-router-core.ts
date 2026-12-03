// ABAGALE-only ingress for the shared Stripe account. Raw-body signature is mandatory.
import Stripe from "https://esm.sh/stripe@18.5.0";
import { createClient } from "npm:@supabase/supabase-js@2.96.0";
const targets: Record<string,string> = {
  "stripe-webhook": "STRIPE_WEBHOOK",
  "stripe-universal-webhook": "STRIPE_UNIVERSAL_WEBHOOK",
  "stripe-webhook-training": "STRIPE_WEBHOOK_SECRET_TRAINING",
  "od-webhook": "STRIPE_OD_WEBHOOK",
  "store-webhook": "STRIPE_STORE_WEBHOOK_SECRET",
  "credit-purchase-webhook": "ABAGALE_CREDIT_WEBHOOK_SECRET",
  "krew-stripe-webhook": "ABAGALE_KREW_WEBHOOK_SECRET",
  "founding-pass-fulfill": "ABAGALE_FOUNDING_PASS_WEBHOOK_SECRET",
};
const reply = (body: unknown,status=200) => new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json"}});
const idOf = (v:any):string|null => typeof v==="string" ? v : v?.id ?? null;
export async function routeEvent(db:any,event:any,stripe?:any):Promise<string|null> {
  const obj=event.data?.object;
  if (!obj) return null;
  const md=obj.metadata ?? {};
  const exists=async(table:string,col:string,id:string|null) => {
    if (!id) return false;
    const {data,error}=await db.from(table).select("id").eq(col,id).limit(1);
        if(error) throw new Error("scope_lookup_failed:"+String(error.message||error.code||error));
    return !!data?.length;
  };
  if(event.type.startsWith("checkout.session.")) {
    // Stripe supplies this field. All legacy ABAGALE checkouts use this origin.
    let ownOrigin=false;
    try { ownOrigin=new URL(obj.success_url).hostname==="abagale.live"; } catch {}
    if(md.handler && ["training","universal","od"].includes(md.handler)) {
      const orderId=md.order_id ?? obj.client_reference_id;
      if(!orderId) return null;
      const {data,error}=await db.from("payment_orders").select("id,handler,stripe_checkout_session_id").eq("id",orderId).maybeSingle();
          if(error) throw new Error("scope_lookup_failed:"+String(error.message||error.code||error));
      if(!data || data.handler!==md.handler || data.stripe_checkout_session_id!==obj.id) return null;
      return md.handler==="training" ? "stripe-webhook-training" : md.handler==="od" ? "od-webhook" : "stripe-universal-webhook";
    }
    if(await exists("merch_orders","stripe_session_id",obj.id)) return "store-webhook";
    // Abagale TV 2027 Founding Pass Payment Link (one-time). Routed before the origin/app check (2026-11-24).
    if(md.offer==="founding_pass_2027" && (md.app==="abagale" || md.brand==="abagale") && obj.mode==="payment") return "founding-pass-fulfill";
    if(!ownOrigin && md.app!=="abagale") return null;
    if(md.krew_deployment_id && await exists("krew_deployments","id",md.krew_deployment_id)) return "krew-stripe-webhook";
    if(md.type==="credit_pack_purchase" && await exists("workspaces","id",md.workspace_id)) return "credit-purchase-webhook";
    if(md.booking_type==="frontpage" || md.purchase_type==="addon" || ["master","standalone"].includes(md.plan_type)) {
      return await exists("workspaces","id",md.workspace_id) ? "stripe-webhook" : null;
    }
    if(md.tier && md.user_id && await exists("workspaces","owner_user_id",md.user_id)) return "stripe-webhook";
    return null;
  }
  const subId=event.type.startsWith("customer.subscription.") ? obj.id
    : idOf(obj.subscription) ?? idOf(obj.parent?.subscription_details?.subscription);
  let piId=idOf(obj.payment_intent);
  if (!piId && event.type.startsWith("charge.dispute.") && idOf(obj.charge) && stripe) {
    const charge=await stripe.charges.retrieve(idOf(obj.charge)); piId=idOf(charge.payment_intent);
  }
  if(subId || piId) {
    const {data,error}=await db.from("payment_orders").select("handler").eq(subId?"stripe_subscription_id":"stripe_payment_intent_id",subId ?? piId).limit(1);
        if(error) throw new Error("scope_lookup_failed:"+String(error.message||error.code||error));
    const h=data?.[0]?.handler;
    if(["training","universal","od"].includes(h)) return h==="training" ? "stripe-webhook-training" : h==="od" ? "od-webhook" : "stripe-universal-webhook";
    if(subId && ["invoice.paid","customer.subscription.deleted"].includes(event.type)
      && await exists("subscriptions","stripe_subscription_id",subId)) return "stripe-webhook";
  }
  // Founding Pass refunds/disputes (2026-12-03): the pass row stores its payment intent.
  // A lookup error (e.g. an older database) means "not a pass", so other handlers are never blocked.
  if(piId && ["charge.refunded","charge.dispute.created","charge.dispute.closed"].includes(event.type)
    && await exists("founding_passes","stripe_payment_intent_id",piId).catch(()=>false)) return "founding-pass-fulfill";
  // Credit-pack adjustments use the same authoritative Checkout/PI binding.
  // This also routes a refund that arrives before the purchase webhook.
  if(piId && stripe && ["charge.refunded","charge.dispute.created","charge.dispute.funds_withdrawn","charge.dispute.closed"].includes(event.type)) {
    const sessions=await stripe.checkout.sessions.list({payment_intent:piId,limit:2});
    if(sessions.has_more || sessions.data.length!==1) return null;
    const s=sessions.data[0]; let ownOrigin=false;
    try {ownOrigin=new URL(s.success_url).hostname==="abagale.live";} catch {}
    if(s.metadata?.type==="credit_pack_purchase" && (ownOrigin || s.metadata?.app==="abagale")
      && await exists("workspaces","id",s.metadata?.workspace_id)) return "credit-purchase-webhook";
  }
  return null;
}
export async function stripeSignature(raw:string,secret:string,t:number):Promise<string> {
  const enc=new TextEncoder();
  const key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const mac=await crypto.subtle.sign("HMAC",key,enc.encode(t+"."+raw));
  return "t="+t+",v1="+Array.from(new Uint8Array(mac)).map(b=>b.toString(16).padStart(2,"0")).join("");
}
