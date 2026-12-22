// ABAGALE-only ingress for the shared Stripe account. Raw-body signature is mandatory.
import Stripe from "https://esm.sh/stripe@18.5.0";
import { createClient } from "npm:@supabase/supabase-js@2.96.0";
import { routeEvent, stripeSignature } from "../abg-_shared/stripe-router-core.ts";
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
Deno.serve(async req => {
  if(req.method!=="POST") return reply({error:"method_not_allowed"},405);
  const secret=Deno.env.get("ABAGALE_STRIPE_WEBHOOK_SECRET");
  const stripeKey=Deno.env.get("STRIPE_SECRET_KEY");
  if(!secret || !stripeKey) return reply({error:"misconfigured"},500);
  const sig=req.headers.get("stripe-signature");
  if(!sig) return reply({error:"missing_signature"},400);
  if(Number(req.headers.get("content-length") ?? 0)>2_000_000) return reply({error:"payload_too_large"},413);
  const raw=await req.text();
  if(raw.length>2_000_000) return reply({error:"payload_too_large"},413);
  let event:any;
  const stripe=new Stripe(stripeKey,{apiVersion:"2025-08-27.basil"});
  try {event=await stripe.webhooks.constructEventAsync(raw,sig,secret);} catch {return reply({error:"invalid_signature"},400);}
  // Adapter-originated events are forwarded to abg-swade-stripe-events. Do not fulfill them twice.
  const o=event.data?.object || {};
  const adapterSite=[o.metadata,o.subscription_details?.metadata,o.parent?.subscription_details?.metadata,o.lines?.data?.[0]?.metadata].some((m:any)=>m?.swade_site);
  if (adapterSite) return reply({received:true,skipped:"adapter"});
  const db=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false}});
  let handler:string|null;
  try {handler=await routeEvent(db,event,stripe);} catch {return reply({error:"scope_lookup_failed"},500);}
  if(!handler) return reply({received:true,ignored:true});
  if(["checkout.session.completed","checkout.session.async_payment_succeeded"].includes(event.type)
    && !["paid","no_payment_required"].includes(event.data.object.payment_status)) return reply({received:true,unpaid:true});
  // Canonical handlers already claim and transact their own entitlement ledger.
  const legacy=["stripe-webhook","store-webhook","credit-purchase-webhook","krew-stripe-webhook","founding-pass-fulfill"].includes(handler);
  const claimId=legacy && ["checkout.session.completed","checkout.session.async_payment_succeeded"].includes(event.type)
    ? "checkout:"+event.data.object.id : event.id;
  let token:string|null=null;
  const rpc=async(name:string,args:any) => {const {data,error}=await db.rpc(name,args);if(error)throw new Error("ledger_failed");return data;};
  try {
    if(legacy) {
      const c=await rpc("stripe_webhook_claim",{p_event_id:claimId,p_type:event.type,p_livemode:event.livemode,
        p_payload:event,p_handler:"router:"+handler,p_handler_version:"v1",p_event_created:event.created,p_lease_seconds:120});
      const row=Array.isArray(c)?c[0]:c;
      if(row?.already_processed) return reply({received:true,duplicate:true});
      if(!row?.claimed || !row.claim_token) return reply({error:"busy"},409);
      token=row.claim_token;
    }
    const targetSecret=Deno.env.get(targets[handler]);
    if(!targetSecret) throw new Error("target_misconfigured");
    const targetRaw=JSON.stringify(event);
    const svc=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const res=await fetch("https://swadebase.cloud/app/abagale/functions/v1/"+handler,{
      method:"POST",headers:{"Content-Type":"application/json","stripe-signature":await stripeSignature(targetRaw,targetSecret,Math.floor(Date.now()/1000)),apikey:svc,Authorization:"Bearer "+svc},
      body:targetRaw,signal:AbortSignal.timeout(90000),
    });
    if(!res.ok) throw new Error("handler_failed_"+res.status);
    if(token && await rpc("stripe_webhook_mark_processed",{p_event_id:claimId,p_claim_token:token,p_handler:"router:"+handler})!==true) throw new Error("claim_lost");
    return reply({received:true});
  } catch(e) {
    if(token) await db.rpc("stripe_webhook_mark_failed",{p_event_id:claimId,p_claim_token:token,p_handler:"router:"+handler,p_error:String(e).slice(0,200),p_retry_after_seconds:60});
    return reply({error:"delivery_failed"},500);
  }
});

