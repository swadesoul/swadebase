import test from "node:test";
import assert from "node:assert/strict";
import {parseWorld, featureAccess, worldCommand, writeUp, UPGRADE_TEXT, geocodeArea, lookup} from "./brainiak-world.mjs";

test("geocodeArea uses Swade Maps and sizes the area by place type", async () => {
  const cfg = {SWADE_MAPS_API: "https://m/v1", SWADE_MAPS_KEY: "k"};
  let url;
  const a = await geocodeArea("Fort Worth", cfg, async (u) => { url = u; return {ok: true, json: async () => ({data: {results: [{lat: 32.75, lng: -97.33, type: "city", label: "Fort Worth, Texas, US"}]}})}; });
  assert.deepEqual(a, {area: {lat: 32.75, lon: -97.33, radius_km: 40}, label: "Fort Worth, Texas, US"});
  assert.equal(url, "https://m/v1/geocode?limit=1&q=Fort%20Worth");
  const st = await geocodeArea("Texas", cfg, async () => ({ok: true, json: async () => ({data: {results: [{lat: 31, lng: -99, type: "state"}]}})}));
  assert.equal(st.area.radius_km, 300);
  assert.equal(await geocodeArea("x", {}, async () => { throw new Error("no"); }), null);
  assert.equal(await geocodeArea("x", cfg, async () => ({ok: true, json: async () => ({data: {results: []}})})), null);
});

test("world lookup: unknown place is a friendly user error; known place uses coordinates", async () => {
  await assert.rejects(lookup("world", "Atlantis", {}, async () => null), (e) => e.user && /couldn't find/.test(e.message));
  let args;
  const t = {godseye: async (_a, b) => { args = b; return {is_error: false, text: "calm", source: "GEV"}; }};
  const f = await lookup("world", "Dallas", t, async () => ({area: {lat: 1, lon: 2, radius_km: 40}, label: "Dallas, Texas, US"}));
  assert.deepEqual(args, {tool: "situation_brief", arguments: {area: {lat: 1, lon: 2, radius_km: 40}}});
  assert.equal(f.label, "World briefing: Dallas, Texas, US");
});

test("parses World / God's Eye / Research / Trending", () => {
  assert.deepEqual(parseWorld("World: Fort Worth"), {kind: "world", content: "Fort Worth"});
  assert.deepEqual(parseWorld("god's eye:  Taiwan "), {kind: "world", content: "Taiwan"});
  assert.deepEqual(parseWorld("Research: AI radio DJs"), {kind: "research", content: "AI radio DJs"});
  assert.deepEqual(parseWorld("trending: R&B"), {kind: "research", content: "R&B"});
  assert.equal(parseWorld("What is the world like?"), null);
  assert.equal(parseWorld("Remember: world tour"), null);
});

test("access: admin, top plan or explicit grant; personal plan is refused", async () => {
  const q = (row) => async () => ({rows: [row]});
  assert.equal(await featureAccess("u", "world", q({admin: true, top_plan: false, granted: false})), true);
  assert.equal(await featureAccess("u", "world", q({admin: false, top_plan: true, granted: false})), true);
  assert.equal(await featureAccess("u", "research", q({admin: false, top_plan: false, granted: true})), true);
  assert.equal(await featureAccess("u", "world", q({admin: false, top_plan: false, granted: false})), false);
  assert.equal(await featureAccess("", "world", q({admin: true})), false);
  let args;
  await featureAccess("u", "world", async (_s, a) => { args = a; return {rows: [{}]}; });
  assert.deepEqual(args, ["u", ["business", "enterprise"], "swade.adapter.gods_eye", ["plan:business", "plan:enterprise"]]);
});

test("worldCommand: refuses lower plans before any lookup or AI count", async () => {
  let looked = 0, counted = 0;
  const out = await worldCommand({kind: "world", content: "Dallas", userId: "u", cfg: {}, aiAccess: async () => { counted++; return {ok: true}; },
    access: async () => false, find: async () => { looked++; }, write: async () => "x"});
  assert.equal(out.mode, "plan_required");
  assert.equal(out.text, UPGRADE_TEXT("world"));
  assert.equal(looked + counted, 0);
});

test("worldCommand: respects the daily AI cap, then answers", async () => {
  const capped = await worldCommand({kind: "research", content: "radio", userId: "u", cfg: {}, aiAccess: async () => ({ok: false, mode: "daily_limit", text: "cap"}), access: async () => true});
  assert.deepEqual(capped, {text: "cap", mode: "daily_limit"});
  const ok = await worldCommand({kind: "research", content: "radio", userId: "u", cfg: {}, aiAccess: async () => ({ok: true}), access: async () => true,
    find: async () => ({facts: "1. a", source: "s", label: "L"}), write: async (_k, _c, f) => "summary of " + f.facts});
  assert.deepEqual(ok, {text: "summary of 1. a", mode: "research"});
});

test("worldCommand: empty content and lookup failure give friendly text", async () => {
  assert.match((await worldCommand({kind: "world", content: "", userId: "u", aiAccess: async () => ({ok: true})})).text, /Name a place/);
  const bad = await worldCommand({kind: "world", content: "Nowhere", userId: "u", cfg: {}, aiAccess: async () => ({ok: true}), access: async () => true, find: async () => { throw new Error("boom"); }});
  assert.equal(bad.mode, "error");
  assert.doesNotMatch(bad.text, /boom/);
});

test("writeUp uses the gateway and falls back to the raw facts", async () => {
  const found = {facts: "quake M3", source: "GEV", label: "World briefing: X"};
  assert.match(await writeUp("world", "X", found, {}, "u"), /quake M3/);
  const cfg = {SSSBRAIN_AI_BASE_URL: "https://g/v1", SSSBRAIN_AI_API_KEY: "k", SSSBRAIN_AI_MODEL: "jarvis-everyday"};
  let sent;
  const good = await writeUp("world", "X", found, cfg, "u", async (url, init) => { sent = {url, body: JSON.parse(init.body)}; return {ok: true, json: async () => ({choices: [{message: {content: "All calm."}}]})}; });
  assert.equal(good, "All calm.");
  assert.equal(sent.url, "https://g/v1/chat/completions");
  assert.equal(sent.body.model, "jarvis-everyday");
  assert.match(await writeUp("world", "X", found, cfg, "u", async () => ({ok: false})), /quake M3/);
});
