# Frost Admin settings alignment

This is the owner map for ATHENA Admin settings. It is an inventory, not a
second runtime configuration. A setting has one owner; duplicate copies are
retired, migrated or read through the owning service.

| Admin area | Owner | Stored where | Current readers | Change rule |
|---|---|---|---|---|
| Identity and public branding | ATHENA | `settings.json` instance presentation settings | Public presentation and Admin | Reuse for all identity/display names; do not copy native agent IDs or voice identities |
| Layout, theme and 3D presentation | ATHENA | Instance presentation settings and theme profile | Public scene and Admin | Theme presentation stays ATHENA-owned |
| Site timezone, clock and visual defaults | ATHENA | `settings.json` and instance presentation settings | Public clocks, UI and Admin | Reuse existing saves; no duplicate display/theme fields |
| Wake cards, trigger, pre-listener and follow-up | ATHENA | Wake profile repository plus integration settings | Wake configurator, Voice Controller and Admin | One validated wake-experience save owns all wake timing and cards |
| TTS, STT, speech credentials and silence tuning | ATHENA | `settings.integrations` | Speech routes and Admin | Keep independent of chat model/runtime selection |
| Wake/microphone defaults and background tasks | ATHENA | `settings.defaults` and `settings.frost` | Frost startup and task dispatch | One owner per default; no duplicate runtime selector |
| Models and chat providers | OpenClaw | Gateway native config | Native turns and model catalogue | Admin reads status; provider accounts and model maintenance stay native |
| Conversation model selection | OpenClaw | Native session model override | Conversation model picker and native turns | Preserve the existing per-session selection and Auto behavior; no separate global Admin preference |
| Talk agent and realtime voice binding | OpenClaw | Gateway `talk.agentId` and stock agent config | Realtime voice routes | ATHENA enforces the measured binding; it does not hold a second model choice |
| Tool Search and MCP tools | OpenClaw | Gateway tools/MCP config | Native tool admission and Admin status | Admin does not persist a parallel tool allowlist |
| Skills workshop and learned skills | OpenClaw | Stock Workshop plugin config/workspace | Native skill registry and Admin status | Create, refine and version reusable procedures; proposals stay eval-gated; facts go to Keeper; ATHENA does not copy skill data |
| Session and sub-agent archiving | OpenClaw | Stock Gateway session maintenance and sub-agent config | ATHENA reads the same windows for local conversation/task archiving | PR 8 does not enable native automatic cleanup: stock 2026.12.5 age maintenance does not check dirty Code worktrees and may remove disposable automation rows. ATHENA's Code diff guard covers only app-triggered archives. Safe native auto-archiving remains unverified; the Admin editor is the separate PR 7 dependency. |
| Widgets and enabled widget layout | ATHENA | `settings.frostWidgets` and widget preferences | Frost widgets and Admin | Retain responsive layout data; no duplicate widget catalog |
| Boards and ATHENA task data | ATHENA | PostgreSQL boards/task repositories | Admin boards and Frost | Native presentation tools read board data but do not own ATHENA storage |
| Communications grants and message retention | ATHENA plus native channel grants | Grant/retention stores plus stock native channel config | Communication pages and native tools | A send still requires exact native human approval; no credential or capability copy |
| Twilio/telephone calls | Official OpenClaw Voice Call plugin | Existing Gateway/plugin database and config | `snfx-calls`, phone widget and stock Voice Call | Preserve plugin, database, credentials, webhooks and allowed destinations; ATHENA does not copy or alter them. NEXUS call routing is not claimed here unless verified in a separate implementation |
| Local call records and effects | ATHENA | PostgreSQL call ledger/history | Phone widget and call reconciliation | Carrier call logs/transcripts and native plugin state remain native; local removal never deletes them |
| Accounts and sign-in | ATHENA | Account/security database and settings | Accounts/Admin | Microsoft/provider credentials stay scoped to their original owner |
| Updates and host recovery | Operator/host | Signed release, checkpoints and host journal | Update UI and host executor | ATHENA app updates do not own or replace PostgreSQL, Redis or OpenClaw |
| Module installation and optional services | ATHENA/installer plus operator services | Module settings and deployment config | Admin Modules and runtime health | Optional services are not implicitly deployed or duplicated |
| Media, social, analytics and integrations | ATHENA | `settings.integrations` and service-specific stores | Admin and feature routes | Mask secrets; maintain one save/readback path |

## Retired settings

Legacy direct-provider and voice/mind selectors are not editor fields and are
not submitted as fresh integration keys. Existing values are preserved because
runtime paths and rollback may still depend on them, including:

- `cloudProvider`
- `aiProviderName`
- `voiceChatProvider`
- `localaiPipelineModel`
- `localaiChatModel`
- `openaiModel`
- `anthropicApiKey`
- `anthropicModel`
- `copilotEnabled`
- `copilotUrl`
- `copilotToken`
- `hermesEnabled`
- `hermesUrl`
- `hermesApiKey`
- `hermesTimeoutMs`
- `mcpEnabledProviders`
- `mcpDefaultEnabled`
- `mcpTimeoutMs`
- `webSearchDefaultEnabled`
- `localaiVadModel`

These values are not migrated or deleted by the Admin settings read. The
public/frost display model keys and theme presentation keys
remain ATHENA-owned and are unrelated to retired 4B/voice/mind model settings.
