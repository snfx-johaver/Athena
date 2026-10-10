"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const FIELDS = [
  "Headline", "Wins", "Priorities", "Open loops", "Coaching angle",
  "Safe business/training context", "Business-audit prompts", "Questions to ask",
];
const PREP_PATH = "40-Resources/leadership/one-on-one-prep-board.md";
const PULSE_PATH = "40-Resources/leadership/team-pulse-board.md";
const hash = value => crypto.createHash("sha256").update(value).digest("hex");
const clean = value => value.replace(/\[[A-Z]\d+\]/g, "").replace(/\s+/g, " ").trim();

function readWorkSource(root, relative) {
  if (!/^(?:30-Areas\/team|40-Resources\/leadership)\/[A-Za-z0-9._/-]+\.md$/.test(relative)
      || relative.includes("..")) throw new Error("HUB source is outside the approved work roots");
  const base = fs.realpathSync(root);
  const file = fs.realpathSync(path.join(base, ...relative.split("/")));
  const allowedRoot = path.join(base, ...relative.split("/").slice(0, 2));
  if (!file.startsWith(allowedRoot + path.sep) || !fs.statSync(file).isFile()) {
    throw new Error("HUB source escaped the approved work root");
  }
  const raw = fs.readFileSync(file);
  return { text: raw.toString("utf8").replace(/^\uFEFF/, ""), hash: hash(raw) };
}

function datedSection(markdown, heading) {
  const match = new RegExp("^## " + heading + " - (\\d{4}-\\d{2}-\\d{2})[^\\n]*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))", "m").exec(markdown);
  if (!match) throw new Error("Current dated safe HUB section is missing");
  return { date: match[1], text: match[2] };
}

function prepCard(markdown, name) {
  const refreshes = [...markdown.matchAll(/^### \d{4}-\d{2}-\d{2} - Scheduled HUB 1:1 prep refresh[^\n]*$/gm)];
  if (refreshes[1]) markdown = markdown.slice(0, refreshes[1].index);
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp("^#{3,4} " + escaped + " - ([^\\n]+)\\n([\\s\\S]*?)(?=^#{2,4} |(?![\\s\\S]))", "m").exec(markdown);
  if (!match || /Connect Plan/i.test(match[1])) return null;
  const rows = {};
  for (const line of match[2].split(/\r?\n/)) {
    const cells = line.split("|").slice(1, -1).map(clean);
    if (FIELDS.includes(cells[0])) rows[cells[0]] = cells[1];
  }
  const before = markdown.slice(0, match.index);
  const dates = [...before.matchAll(/^#{2,3} (?:Current prep - |)(\d{4}-\d{2}-\d{2})[^\n]*$/gm)];
  return FIELDS.every(field => rows[field]) ? {
    heading: `${name} - ${match[1]}`, rows, observed: dates.at(-1)?.[1],
  } : null;
}

function projectHub(root, roster) {
  const prep = readWorkSource(root, PREP_PATH);
  const pulse = readWorkSource(root, PULSE_PATH);
  const weekly = datedSection(pulse.text, "Weekly Pulse");
  const updated = /^updated:\s*(\d{4}-\d{2}-\d{2})\s*$/m.exec(prep.text)?.[1];
  if (!updated) throw new Error("HUB prep freshness date is missing");
  const asOf = `${updated}T00:00:00.000Z`;
  const seen = new Set();
  const registryPath = path.join(root, "_meta", "frost", "dashboards", "hub-person-registry.json");
  const registry = fs.existsSync(registryPath) ? JSON.parse(fs.readFileSync(registryPath, "utf8")) : null;
  if (registry && (registry.schema_version !== 1 || !Array.isArray(registry.people))) {
    throw new Error("Invalid persistent HUB employee identity registry");
  }
  const members = roster.map(person => {
    const filenames = fs.readdirSync(path.join(root, "30-Areas", "team")).filter(file => /^[a-z0-9-]+\.md$/.test(file));
    const matches = filenames.map(file => ({ relative: `30-Areas/team/${file}`,
      data: readWorkSource(root, `30-Areas/team/${file}`) }))
      .filter(entry => /^title:\s*(.+)$/m.exec(entry.data.text)?.[1].trim() === person.name);
    if (matches.length !== 1) throw new Error("Canonical HUB roster does not resolve to exactly one business profile");
    const profile = matches[0];
    const alias = /^alias:\s*([A-Za-z0-9-]+)\s*$/m.exec(profile.data.text)?.[1];
    if (!alias) throw new Error("Canonical employee alias is missing; identity cannot be inferred from a name");
    const registration = registry?.people.find(entry => entry.source_path === profile.relative);
    if (registry && !registration) throw new Error("Active HUB employee is missing a persistent identity registration");
    const id = registration ? registration.person_id :
      "hub-" + hash("scout-hub-directory:" + alias.toLowerCase()).slice(0, 32);
    if (!/^hub-[a-f0-9]{32}$/.test(id)) throw new Error("Invalid persistent opaque HUB employee ID");
    if (seen.has(id)) throw new Error("Duplicate canonical employee identity");
    seen.add(id);
    const row = weekly.text.split(/\r?\n/).map(line => line.split("|").slice(1, -1).map(clean))
      .find(cells => cells[0] === person.name);
    const sources = [];
    const addSource = (sourceId, data, relative, heading, content, observed) => {
      const source = { id: sourceId, employee_id: id, type: "safe_summary",
        source_key: `scout:hub:${id}:${sourceId}`, source_path: relative, section_key: heading,
        source_hash: data.hash, content, label: heading, manager_safe: true,
        observed_at: `${observed}T00:00:00.000Z`, url: `/api/frost/hub/sources/${id}/${sourceId}` };
      sources.push(source);
      return { text: content, source_ids: [sourceId] };
    };
    const last = /^## Last 1:1\r?\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(profile.data.text)?.[1].trim();
    const missingNotes = !last || /^Date:\s*[—-]\s*\r?\nNotes:\s*[—-]\s*$/.test(last);
    const profileUpdated = /^updated:\s*(\d{4}-\d{2}-\d{2})\s*$/m.exec(profile.data.text)?.[1];
    if (!profileUpdated) throw new Error("Canonical business profile freshness is missing");
    // Only this explicitly allowed section is projected, never growth/HR/Connect material.
    addSource("one-on-one-record", profile.data, profile.relative, "Last 1:1",
      missingNotes ? "No completed one-on-one date or notes are recorded in the canonical business profile." :
        "Business one-on-one notes exist but have not been approved for safe projection; review is required.",
      profileUpdated);
    if (!row || row.length !== 4) return { id, ...person, availability: "unavailable", sources,
      unavailable_reason: "No employee-specific safe operational summary was found in the current dated pulse." };
    addSource("pulse", pulse, PULSE_PATH, `Weekly Pulse - ${weekly.date}: ${person.name}`,
      `Status: ${row[1]}\nUncertainty: ${row[2]}\nLeadership question: ${row[3]}`, weekly.date);
    const card = prepCard(prep.text, person.name);
    if (card) addSource("prep", prep, PREP_PATH, card.heading,
      FIELDS.map(field => `${field}: ${card.rows[field]}`).join("\n"), card.observed || updated);
    const evidence = (text, sourceId = "pulse") => ({ text, source_ids: [sourceId] });
    const first = value => [...new Intl.Segmenter("en", { granularity: "sentence" }).segment(value)][0].segment.trim().replace(/[.!?]$/, "");
    const rows = card?.rows || {
      Headline: row[3], Wins: `${row[1]} This is a reported operational signal, not a verified win.`,
      Priorities: row[3], "Open loops": row[2],
      "Coaching angle": `Confirm ownership and one measurable next step: ${row[3]}`,
      "Safe business/training context": "Vendor operational context only; no FTE training obligation or verified business KPI is inferred.",
      "Business-audit prompts": "Ask for dated outcome evidence and authorised ownership before claiming impact; no audit finding is established.",
      "Questions to ask": row[3],
    };
    return { id, ...person, availability: "available", sources,
      transcript_availability: "unavailable",
      transcript_unavailable_reason: "Completed one-on-one notes and recent call transcripts are unavailable in the approved source projection; operational summaries are not transcripts.",
      status_sentences: [
        evidence(`The ${weekly.date} safe operational summary reports ${first(row[1])}.`),
        evidence(`Its stated uncertainty is ${first(row[2])}.`),
        evidence(`The suggested leadership question is ${first(row[3])}.`),
        evidence("No combined recent-call and completed one-on-one transcript evidence is established.", "one-on-one-record"),
        evidence("These dated signals require confirmation and do not establish current performance or completed obligations."),
      ],
      recent_summary: evidence(`The ${weekly.date} safe operational summary records: ${row[1]} ${row[2]} Recent calls and completed one-on-one transcripts are not available; no attendance or outcome is inferred.`),
      prep: Object.fromEntries(FIELDS.map(field => [field, evidence(rows[field], card ? "prep" : "pulse")])),
    };
  });
  const actions = members.filter(member => member.availability === "available"
    && !/^(?:Evidence follow-up|Coverage gap):/.test(member.sources.find(source => source.id === "pulse").content.replace(/^Status: /, "")))
    .map(member => ({
      id: `${member.id}:closure-check:${weekly.date}`, employee_id: member.id, owner: member.name,
      label: "Confirm dated follow-up closure", detail: member.prep["Open loops"].text,
      capability: "draft.create", immediate: false, priority: "medium",
      action_label: "Prepare safe follow-up",
      suggested_action: `Prepare a private, unapplied follow-up for ${member.name}: ${member.prep["Questions to ask"].text} Confirm whether the historical ask still applies. Do not send, change permissions, or claim work completed.`,
      target: { type: "hub-preparation", operation: "team.followup.prepare" },
      payload: { employee_id: member.id, source_refs: member.sources.filter(source => source.id === "pulse").map(source => ({
        employee_id: member.id, source_key: source.source_key, url: source.url,
        observed_at: source.observed_at, manager_safe: true,
      })) },
    }));
  return { report_people: members.map(({ id, name, role }) => ({ id, name, role })),
    hub_team: { schema_version: 1, as_of: asOf,
      stale_after: new Date(Date.parse(asOf) + 7 * 86400000).toISOString(), members },
    action_items: actions };
}

function initializeIdentityRegistry(root, roster) {
  const file = path.join(root, "_meta", "frost", "dashboards", "hub-person-registry.json");
  if (fs.existsSync(file)) throw new Error("Persistent HUB identity registry already exists; never overwrite identities");
  const projection = projectHub(root, roster);
  const registry = { schema_version: 1, people: projection.hub_team.members.map(member => ({
    person_id: member.id,
    source_path: member.sources.find(source => source.id === "one-on-one-record").source_path,
  })) };
  fs.writeFileSync(file, JSON.stringify(registry, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  return registry;
}

module.exports = { projectHub, initializeIdentityRegistry, readWorkSource, prepCard, FIELDS };
