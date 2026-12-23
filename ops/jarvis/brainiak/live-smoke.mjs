// Live smoke (2026-12-22): runs with brainiak.service's own environment. Prints no secrets.
import {featureAccess, lookup, writeUp, worldCommand} from "./brainiak-world.mjs";
const cfg = process.env, out = {};
const t0 = Date.now();
const chat = async (model, content) => {
  const t = Date.now();
  const r = await fetch(cfg.SSSBRAIN_AI_BASE_URL + "/chat/completions", {method: "POST", headers: {"Content-Type": "application/json", Authorization: "Bearer " + cfg.SSSBRAIN_AI_API_KEY},
    body: JSON.stringify({model, max_tokens: 60, messages: [{role: "user", content}]})});
  const j = await r.json().catch(() => ({}));
  return {status: r.status, route: r.headers.get("x-swade-route") || "upstream", ms: Date.now() - t, text: (j.choices?.[0]?.message?.content || JSON.stringify(j)).slice(0, 100)};
};
out.everyday_jarvis = await chat(cfg.SSSBRAIN_AI_MODEL, "In one line: what does a personal AI assistant do?");
out.fallback_minimax_direct = await chat("MiniMaxAI/MiniMax-M3.1-Flash", "Reply with exactly: minimax ok");
out.personal_user_world_access = await featureAccess("smoke-test-nonexistent-owner", "world");
const personal = await worldCommand({kind: "world", content: "Fort Worth", userId: "smoke-test-nonexistent-owner", cfg, aiAccess: async () => ({ok: true})});
out.personal_user_reply = personal.mode + ": " + personal.text.slice(0, 80);
let t = Date.now();
const w = await lookup("world", "Fort Worth");
const wText = await writeUp("world", "Fort Worth", w, cfg, "smoke");
out.world = {ms: Date.now() - t, facts_chars: w.facts.length, briefing: wText.slice(0, 260)};
t = Date.now();
const r = await lookup("research", "AI radio DJs");
const rText = await writeUp("research", "AI radio DJs", r, cfg, "smoke");
out.research = {ms: Date.now() - t, facts_chars: r.facts.length, summary: rText.slice(0, 260)};
out.total_ms = Date.now() - t0;
console.log(JSON.stringify(out, null, 1));
process.exit(0);
