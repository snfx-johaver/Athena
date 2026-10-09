# Signal conversation routing

Signal is a human conversation surface owned by Frost. Keep the conversation
with the human in Frost's session and route only the bounded private work:

- delegate household state, family coordination, Home Assistant, and private
  household messaging to `hearth`;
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
- when target and content are available, present the safe channel/account
  label, recipients, exact body, attachments, and reply context for owner
  review. Approval binds one immutable revision; editing creates a new revision
  and invalidates the prior approval;
- preserve the existing Signal MCP action path. The channel transport is not a
  replacement for approved `message.send` actions.

If the linked endpoint, account, target, or content differs from the approved
scope, stop and return `needs_approval`.
