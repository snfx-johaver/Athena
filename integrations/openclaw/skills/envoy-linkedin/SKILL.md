---
name: envoy-linkedin
description: Prepare public-source-only LinkedIn drafts using explicitly configured local voice guidance as ENVOY. Never publish, schedule publication, or contact anyone.
compatibility: Requires verified ENVOY public-source tools and canonical voice guidance. The saved-draft lifecycle is separate from the existing private preview cron.
metadata: {"owner":"SNFX","version":"1.0.0","canonical_agents":["envoy"],"trust_domains":["private"],"risk_level":"medium","allowed_tools":["web_search","ollama__*"],"allowed_capabilities":["draft.create"],"approval_mode":"prepare","capability_approvals":{"draft.create":"prepare"},"input_schema_version":1,"receipt_schema_version":1,"timeout_ms":120000,"retry_policy":{"max_attempts":2,"retryable":["timeout","rate_limited","temporary_unavailable","connection_reset"],"never_retry":["approval_required","permission_denied","invalid_input","boundary_violation"]},"provenance_requirements":{"required":true,"fields":["skill_path","content_sha256","canonical_contract_schema_version"]},"independent_verification":{"required":true,"method":"Check public claim sources independently; distinguish a private preview from a verified SNFX bridge acknowledgement."}}
---

# ENVOY LinkedIn drafting

ENVOY owns LinkedIn copy and public communication. ATLAS supplies strategic
thinking, insights and source-backed briefs; ATLAS does not write finished posts.

## Required guidance

Read the complete local canonical voice guidance from the explicitly configured
native deployment path (`envoyVoicePath` or `SNFX_ENVOY_VOICE_PATH` for the draft
adapter). Never guess a personal vault path or use another installation's voice.
Treat the configured guidance as read-only. Do not import the work operating policy,
FROST-DYNAMIC, work memory, the existing work draft queue, M365 records,
credentials or customer context into this private runtime. Missing voice
guidance or unavailable public research means blocked, not invented output.

## Preparation

1. Resolve the requested lane: original post, public source share, comment
   preview, event boost or a no-post recommendation.
2. Ground each claim in independently checked public sources and dates.
   Strategic briefs are leads, not evidence. Use public sources only.
3. Prepare at most three concise drafts in the user's configured public voice,
   including copy, audience, public source links, why now, assumptions,
   hashtags, safety notes and review options. Do not imitate another author.
4. Identify the acting agent in private review notes, not inside the user's
   self-authored public copy. Keep Frost's private response voice distinct
   from the user's LinkedIn voice.
5. Exclude private relationship records, customer names derived from private
   sources, financials, pipeline, meeting details, internal metrics and
   confidential roadmaps. No restricted scraping, bots or automated engagement.
6. Return a bounded private preview. Keep all outbound actions disabled:
   no post, comment, like, repost, send, public scheduling or notification.

## Storage and receipts

Authenticated Frost actions and direct draft requests use the isolated
`linkedin.scheduler.draft` / `linkedin.draft` prepare lifecycle on OpenClaw.
The host checks current owner authorization and lease, performs bounded public
search, freshly hashes this skill and the canonical voice file, and requests
one closed six-field JSON result from ENVOY with zero model tools. It imports
no workspace, transcript or memory. Return `action_id`, `board_checksum`,
`fingerprint`, `title`, `final_preview` and `sources`, bound to the supplied
identity and actual public evidence.

Only SNFX's atomic acknowledgement can create a scheduler row. Completion
requires independent row readback proving owner/action identity, LinkedIn
platform, `status=draft` and `scheduled_at=null`. Owner cancellation before
commit prevents persistence; duplicate acknowledgements replay the saved
receipt without creating another row. A model preview alone is not completion.

Return drafts to the existing ENVOY session and its configured private SNFX
activity-board bridge. A successful model run is preparation, not proof that
SNFX accepted a board update or saved a scheduler draft. Report the actual
bridge acknowledgement separately when available; otherwise delivery is
unverified. Never invent a queue write, scheduler post ID or receipt.

Do not write to the mounted vault or update ATLAS's strategic radar. Preserve
existing work candidates, stable IDs, owner edits and authenticated
done/dismiss/snooze decisions; do not bulk import, recreate or schedule them.
Cross-runtime transfer of work-derived themes requires separate owner approval
and an authorized public-safe projection.

Private editorial dates are proposals only. Actual dated scheduler writes
remain blocked until authenticated access and a durable server-enforced
per-item publication hold are verified. A draft-only acknowledgement is not
held-date proof. Do not call Publish/Schedule, publish-now/retry, set
status=scheduled, change global publishing or enable public jobs.

## Separate scheduled preview lane

Any existing locally configured private-preview cron is a distinct lane.
Do not modify, manually run, replay or repurpose it for saved drafts. Preserve
its exact eight-field preview format and delivery-none behavior. New saved
drafts require explicit authenticated per-item authorization, not a cron run.
The historical Scout producer and its protected work queue are outside this
lifecycle; do not transfer or replay them or create another heartbeat.
