# SWADE Bridge Contract v1 — site bridge, MCP, tiers, receipts, System Ledger

Status: APPROVED DIRECTION by founder (Swade / swadesoul@gmail.com), 2026-12-19 America/Chicago. Written by Claude.
This is a contract and gap map. It is NOT evidence that any part below marked EXTEND/MISSING is live.
Origin: SSS Brain's own list of what it needs to operate end to end, confirmed by the founder, plus founder additions:
a System Ledger every AI checks in with, and an MCP on every ecosystem site (SSS Brain included).
Companion to: STANDING_RULES.md (rules 4, 5, 17, 20, 21, 28, 30), SWADE_ADAPTER_CONTRACT_V1.md, ops/mcp/ACTIONS.md.

## 1. Ownership split
- SWADEBASE owns: identity, authorization, vault, registry truth, audit, approvals, kill switches, System Ledger.
- Each site bridge owns: the mutation itself, its rollback point, and the receipt.
- No AI or agent writes directly to a production database. All writes go through a bridge action.
- No AI or agent receives raw keys. It receives capabilities (scoped, short-lived tokens) through the bridge.

## 2. Identity (layer 0)
- One founder identity: swadesoul@gmail.com (super_admin, verified server-side via GoTrue + swadebase_ops.is_super_admin()).
  Delegated cross-ecosystem super admin: meckelleh@gmail.com (founder-lock boundary applies, rule 21e).
- Bridge tokens: opaque, hash-stored, audience = one site, scopes = layer + action list, tenant_id always present
  (white-label SSS Brain), expiry <= 30 min for actions, <= 12 h for read-only observers. Revocable.
- Actor is always recorded: founder | delegated_admin | sssbrain | hermes | site_agent:<site> | external_ai:<claude|chatgpt|gemini|grok>.

## 3. Layers every site exposes (same set over HTTPS bridge and MCP)
| # | Layer | Actions (fixed set) | Default tier |
|---|---|---|---|
| 0 | Identity | whoami, token introspect | — |
| 1 | Observe | health, status, logs (redacted), metrics, current_release | GREEN |
| 2 | Knowledge + check-in | bible_get, rules_get, registry_get, ledger_checkin, ledger_record | GREEN |
| 3 | Draft + stage | draft_create, plan_create, dry_run, preview, stage_deploy, task_create | GREEN |
| 4 | Content + media | content_update, media_upload_url (signed), content_publish | GREEN to staging / YELLOW publish |
| 5 | Data | data_read (allow-listed views), data_write, data_repair | GREEN read / YELLOW write |
| 6 | Release | merge, deploy, rollback | YELLOW; auto-rollback allowed when post-deploy health fails |
| 7 | Jobs + agents | job_start, job_cancel, job_status, agent_run | GREEN within caps / YELLOW above |
| 8 | Communications | send_email, send_message, post | YELLOW (rule 19b/25 standing grants still apply) |
| 9 | Money + credits | ledger_read GREEN; spend_within_cap YELLOW; money_movement RED | mixed |
| 10 | Infrastructure | dns_change YELLOW; key_rotation, role_grant, pii_export RED | YELLOW/RED |
| 11 | Governance | audit_read GREEN; write_freeze automatic; kill_switch + audit_delete founder-only RED | — |

## 4. Tiers
- GREEN: runs automatically; still writes a receipt and a ledger line.
- YELLOW: propose -> founder approves exact request in the SWADEBASE owner session (signed one-tap, not a spoken yes alone) -> execute -> receipt.
  Uses the existing ops/mcp actions pattern (sssbrain.ops_actions, 10-minute approval, digest-bound).
- RED: never delegated. The bridge refuses; the founder does it himself in the owner console.
- Rollout: start strict. New actions begin YELLOW and move to GREEN only after clean receipts.
- This tier table IS Agent Safe Mode, extended. Moxie, Big Mamma, Hermes, SWAGENTS and SSS Brain use the same table.

## 5. Governance rules (enforced by every bridge)
- Blast radius limit per action (max rows / files / recipients); above it -> YELLOW even if normally GREEN.
- Mandatory dry run for any multi-record change; the dry-run digest must match the executed request.
- Write freeze: when a site's health is failing, every write except rollback is refused until healthy.
- Deploy lock (rule 20) is checked and taken by the bridge for layers 6 and 10.
- Every write returns: receipt_id, rollback_id, actor, site, action, request digest, result, timestamp -> written to ecosystem ops and the System Ledger.
- Founder payment exemption (rule 21) and zero-default outgoing payment authority unchanged.

## 6. Integrations
- Hermes (Hostinger agent + hermes-api with HERMES_JOB_SIGNING_KEY): becomes the always-on EXECUTOR of approved, receipted actions only.
  Hermes calls bridges with its own scoped token; it holds no site keys. Status: EXTEND (key location for "Hermes API key" UNKNOWN).
- SwadeSoul registry / HUD: SSS Brain's constellation HUD reads a registry mirror. Target: read registry truth from
  swadebase_ops.adapters_registry + public.ecosystem_app_registry through the bridge. Status: UNKNOWN (HUD key not found on primary or SWADEBASE-2 containers).

## 7. System Ledger (cross-AI check-in)
Purpose: whichever AI Swade opens (Claude, ChatGPT, Gemini, Grok, SSS Brain, Hermes, SWAGENTS, Big Mamma) starts from the same picture.
- Store: existing swadebase_ops.handoff_log (kind = change | checkin | daily_summary | task) + receipts. No duplicate database.
- ledger_checkin(site?, since?) -> latest changes, open work, active deploy locks, pending approvals, blocked items.
- ledger_record(site, what_changed, status LIVE VERIFIED|SOURCE VERIFIED|STAGED|PLANNED|BLOCKED, receipt_id?, rollback?, next_step) -> one line.
- Rule for every AI: check in BEFORE work, record AFTER work, same session. Extends rules 9, 10 and 17.
- Access: MCP tools on the existing Ecosystem MCP; plain HTTPS GET for AIs without MCP (read-only token).

## 8. MCP on every site
- Each site gets https://<site>/mcp (or the shared https://swadebase.cloud/adapters/mcp with audience=<site>), exposing section 3 for that site only.
- Same OAuth (S256 PKCE, 30-min tokens) as Ecosystem MCP 1.1.1. Same tiers. Same receipts.
- SSS Brain's old public echo/about MCP stays untouched; its authorized MCP is the bridge MCP.

## 9. Gap map (USE / EXTEND / REPAIR / MISSING / UNKNOWN) — 2026-12-19
| Need | Existing | Class |
|---|---|---|
| Founder identity | GoTrue super_admin, is_super_admin(), admin_sessions, MCP OAuth | USE |
| Scoped short-lived tokens | swadebase_ops.mcp_tokens (scopes, audience, expiry) | EXTEND (per-site audience, tenant_id, layer scopes) |
| Vault, capabilities not keys | owner_connection_vault, ecosystem_secret_vault, agent_team_credential_grants broker, /opt/swade-secrets | EXTEND (route agents through grants; vault UI exists) |
| Propose -> confirm -> receipt | ops/mcp actions (7 operations), sssbrain.ops_actions | EXTEND (all layers, GREEN auto-run, RED refusal) |
| Kill switches + audit | adapters_registry + audit, adapter-killswitch | USE |
| Deploy lock | DEPLOY_LOCK.md (rule 20) | USE (bridge takes it automatically) |
| Site bridge endpoint (fixed action set) | none per site | MISSING |
| Write freeze on unhealthy | health checks exist, no freeze | MISSING |
| Rollback ID on every write | partial (backups, REA receipts) | EXTEND |
| System Ledger + check-in tools | handoff_log (116+ rows), daily/ summaries | EXTEND (ledger_checkin / ledger_record tools) |
| MCP on every site | central Ecosystem MCP only | MISSING per site |
| Hermes as executor | hermes-api, Hermes Agent container | UNKNOWN key / EXTEND |
| SwadeSoul registry HUD key | registry route + cron/registry-health in SSS Brain | UNKNOWN |

## 10. Build order
1. Identity extension (per-site audience + tenant + layer scopes on mcp_tokens).
2. System Ledger tools (ledger_checkin / ledger_record) on the Ecosystem MCP + read-only HTTPS check-in.
3. Tier table in action-policy (GREEN auto, YELLOW approval, RED refusal) = Agent Safe Mode.
4. Hermes + registry/HUD connected through the bridge (after keys located in vault).
5. Bridge template (HTTPS + MCP) piloted on a low-risk site, then swadebase.cloud, then swadesoul.com, then every site.
6. Receipts + rollback_id + write freeze everywhere. Verify end to end (GREEN runs, YELLOW waits, RED refuses, rollback works, kill switch stops).

Every step: deploy lock, tests, canonical GitHub source (rule 30), Bible update (rule 17), ledger line.

## 11. Site agent in every navigation bar on ALL ecosystem sites (founder addition, 2026-12-19)
Hostinger-style assistant button in every ecosystem site's nav. Anyone can ask questions (layers 1-2, public knowledge only).
Signed-in PAID users get actions on THEIR OWN account/site only, through the bridge with a user-scoped token (tenant isolation, rule 26):
diagnose, explain, GREEN fixes, and YELLOW fixes after the user confirms in the drawer. Never other users' data, never RED.
Anything it cannot fix escalates to SSS Brain: a handoff_log row (kind=escalation, target=sssbrain) with the reproduction, evidence and user ticket,
and the user gets templated status updates (rule 19b). Base: reuse Talking Support Desk phase 1 (LIVE on Maestro Radio since 2026-11-08: right-side drawer,
/admin/support inbox, Repair Kit auto-fix levels, rule 19d) as one shared SWADEBASE component, not a new build per site. Status: PLANNED.
Build position: after the bridge template (step 5), because the assistant's "do stuff" actions are bridge actions.
Founder clarification 2026-12-19: this is an AGENT on ALL sites (not a chat widget on some): it answers, diagnoses and acts within the user's own account, and hands off to SSS Brain. Reuse the existing per-site agent spec (site-agents/SPEC.md, SWADE_SITE_AGENTS_SOURCE_OF_TRUTH.md) as its identity/roster layer.
