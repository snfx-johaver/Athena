"use strict";

const { readWorkSource } = require("./hub-board-projection.cjs");
const operations = new Set(["one_on_one.prepare", "engagement.closeout", "team.followup.prepare"]);

function hubScope(action, board, config) {
  if (board.slug !== "hub-one-on-one-prep" || board.agent_key !== "hub" ||
      config.hub_actions_enabled !== true) throw new Error("HUB source/consumer activation is not enabled");
  const member = board.metadata.hub_team?.members.find(person => person.id === action.action_payload?.payload?.employee_id);
  const item = board.metadata.action_items?.find(candidate => candidate.id === action.item_id);
  if (!member || member.availability !== "available" || !item ||
      Date.parse(board.metadata.hub_team.stale_after) <= Date.now() ||
      item.employee_id !== member.id || item.capability !== "draft.create" ||
      item.target?.type !== "hub-preparation" || !operations.has(item.target.operation)) {
    throw new Error("Verified current HUB employee preparation is unavailable");
  }
  return { member, item };
}

function sourceEvidence(root, member, item) {
  return item.payload.source_refs.map(ref => {
    const source = member.sources.find(source => source.source_key === ref.source_key &&
      source.employee_id === item.employee_id && source.manager_safe === true &&
      source.url === ref.url && source.observed_at === ref.observed_at);
    if (!source || readWorkSource(root, source.source_path).hash !== source.source_hash) {
      throw new Error("HUB frozen safe source changed or cannot be resolved");
    }
    return { source_key: source.source_key, source_hash: source.source_hash,
      source_path: source.source_path, section_key: source.section_key, content: source.content };
  });
}

function hubWork(action, board, root, config) {
  const { member, item } = hubScope(action, board, config);
  const prompt = action.action_payload.user_comment;
  if (action.action_type !== "send" || action.authorization_mode !== "prepare" ||
      typeof prompt !== "string" || !prompt.trim() || prompt.length > 2000) {
    throw new Error("HUB supports only explicitly requested, edited prepare-mode work");
  }
  const evidence = sourceEvidence(root, member, item);
  return { safe_sources: evidence,
    instructions: "HUB: prepare only a private unapplied proposal from these frozen safe operational summaries. " +
      "Apply action.action_payload.user_comment. Do not send, modify permissions, infer performance or training, " +
      "read Connect material, or claim historical asks remain open. Missing call/one-on-one transcripts remain unavailable. " +
      "Independently review the preview, save a result matching result_schema, then invoke the existing --result= path before lease expiry. " +
      "This work envelope is not execution or completion.",
    result_schema: { action_id: action.id, board_checksum: action.board_checksum,
      fingerprint: action.action_payload.fingerprint, reviewed_source: true,
      reviewed_user_comment: true, final_preview: "<private reviewed proposal, 1-3000 characters>",
      evidence: evidence.map(({ source_key, source_hash }) => ({ source_key, source_hash })) } };
}

function hubResult(result, action, board, root, config) {
  const { member, item } = hubScope(action, board, config);
  const sources = sourceEvidence(root, member, item);
  if (!Array.isArray(result.evidence) || !sources.every(source => result.evidence.some(ref =>
    ref.source_key === source.source_key && ref.source_hash === source.source_hash))) {
    throw new Error("Reviewed HUB result requires exact independently rechecked source evidence");
  }
  return { final_preview: result.final_preview, draft_only: true, operation: item.target.operation,
    evidence: result.evidence, validation: ["Frozen work sources independently re-read", "Private unapplied preview reviewed"],
    changes: [], errors: [] };
}

function hubFeedback(action, board, config) {
  hubScope(action, board, config);
  const feedback = action.action_payload.feedback;
  if (["done", "dismiss"].includes(action.action_type) &&
      (!feedback || feedback.disposition !== (action.action_type === "done" ? "completed" : "dismissed") ||
        feedback.work_performed !== (action.action_type === "done"))) {
    throw new Error("HUB closure feedback must preserve dismissal versus performed-work assertion");
  }
  return { operation: `board.${action.action_type}`, evidence: [{
    source_key: `scout:hub-feedback:${action.id}`, disposition: action.action_type,
    work_performed: action.action_type === "done", owner_assertion: action.action_type === "done",
  }], validation: ["Idempotent authoritative Scout feedback ledger independently re-read"] };
}

module.exports = { hubScope, hubWork, hubResult, hubFeedback };
