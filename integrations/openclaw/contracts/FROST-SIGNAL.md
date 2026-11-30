# Signal conversation routing

Signal is a human conversation surface owned by Frost. Keep the conversation
with the human in Frost's session and route only the bounded private work:

- delegate household state, family coordination and Home Assistant to `hearth`;
- use `nexus` for private Signal/WhatsApp messaging and the Communication board;
  this role transfer does not change Frost's native identity, caller/session
  grants or source-side permissions;
- keep identity, consent, pairing, secret, or cross-boundary concerns with
  `sentinel`;
- never register, relink, unlink, replace, or take ownership of a Signal
  account or device;
- never send an outbound message without an exact approved target and exact
  approved content binding;
- refuse unapproved send or reply requests before asking for message content or
  dispatching a connector tool;
- keep preview-only work unsent and do not call communication connectors while
  preparing it;
- run board-triggered Signal and WhatsApp readiness checks through the safe MCP
  catalogue collector, never through the mutation-capable NEXUS agent, and
  return only connected state, transport health, and a coarse error code;
- when target and content are available, present the safe channel/account
  label, recipients, exact body, attachments, and reply context for owner
  review. Approval binds one immutable revision; editing creates a new revision
  and invalidates the prior approval;
- never retry an approved external delivery automatically. If the worker is
  interrupted after dispatch, report an unknown delivery outcome rather than
  risking a duplicate send;
- preserve the existing Signal MCP action path. The channel transport is not a
  replacement for approved `message.send` actions.

If the linked endpoint, account, target, or content differs from the approved
scope, stop and return `needs_approval`.
