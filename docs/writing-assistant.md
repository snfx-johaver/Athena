# AI writing assistant

SNFX exposes one authenticated writing transformation endpoint:
`POST /api/admin/writing/transform`. It always uses the configured local
Ollama/LocalAI-compatible endpoint and the fixed model `qwen3.6:27b`. It never
uses the Frost provider picker, cloud providers, OpenClaw, MCP, browser tasks,
or tools.

This remains a separate direct-local inference path when `cloudProvider` is
`openclaw`; the OpenClaw-exclusive Frost chat policy does not cover it, so the
Ollama-through-OpenClaw topology is not complete while this route remains.
The transformer deliberately has no tools and treats editor content as
untrusted input. Do not route that content through the broadly capable main
agent unless a native OpenClaw no-tools boundary is implemented and qualified.
A dedicated safe native path is required to migrate this feature without
weakening its current isolation.

Configure its **LLM Base URL** and optional API key in Administration's
**Local services - speech and content writing** card. An absent endpoint
returns an explicit not-configured error; there is no built-in LAN address.
The same card retains independent Whisper/XTTS settings. OpenAI speech
credentials remain separate from the native OpenClaw provider account.
Retired Direct chat, work-agent, Hermes and duplicated tool-policy editors
are no longer shown or submitted by Admin. Existing stored settings and
blank-means-unchanged secrets remain intact.

The browser and server use this same direct-local path for the Social editor
and Admin fields. The browser wrapper passes its global object into the shared
factory so selection handling and CSRF headers work on every supported editor.
Synchronous transport errors also restore the controls and show an error rather
than leaving Replace disabled. The connection is configured already when the
local service origin is set and its catalogue contains the required model;
adding a second service binding is not necessary.

## Supported authoring surfaces

- Site Content Quill fields: hero headings, section headings, About body,
  custom-page bodies, shop message, and both split-page columns.
- Timeline descriptions.
- Site gallery image captions/alt text.
- Admin blog title, body, and inline-image captions.
- Authenticated social composer title and body.

The control uses the active selection when the field or editor has one;
otherwise it transforms the whole field. Selection requests include at most
1,500 characters of context on either side. Generated text replaces only the
chosen range, remains an unsaved draft, and has a one-step field-local Undo.
Rich-editor output is inserted as text, never parsed as model-generated HTML.

## Intentionally excluded

Navigation labels, slugs, IDs, dates/years, URLs, contact addresses, social-link
names, infrastructure names/icons, credentials, endpoints, model and provider
settings, generic site settings/taglines, QR values, logs, search boxes, code or
configuration fields, generated previews, and read-only content are not wired.

## Security and limits

Source text, nearby context, and author instructions are validated and bounded.
The model receives a fixed system frame that treats all edited content as
untrusted JSON data, forbids tools and secret disclosure, and requests text-only
output. Instructions are limited to 1,000 characters, source and output to
12,000 characters, and context to 1,500 characters per side. The author can
replace the chosen scope or insert the result after it, and can cancel an
in-flight request. Requests have a
45-second deadline, two-process concurrency ceiling, and a per-IP rate limit.
The server verifies that `qwen3.6:27b` is present before generation. Client
errors never include the local endpoint, API key, or upstream response body.
