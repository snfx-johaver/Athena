#!/usr/bin/env node

import { manifestDocuments } from "../openclaw/snfx-board-publisher/knowledge-sync.mjs";

const endpoint = String(process.env.SNFX_KNOWLEDGE_URL || "").trim().replace(/\/+$/, "");
const token = String(process.env.SNFX_KNOWLEDGE_WRITE_TOKEN || "").trim();
const manifestPath = String(process.env.SNFX_KNOWLEDGE_MANIFEST || "").trim();
const timeoutMs = Math.min(Math.max(Number(process.env.SNFX_KNOWLEDGE_TIMEOUT_MS) || 10000, 1000), 30000);

if (!endpoint || token.length < 32 || !manifestPath) {
  console.error("Scout knowledge publisher requires SNFX_KNOWLEDGE_URL, SNFX_KNOWLEDGE_WRITE_TOKEN, and SNFX_KNOWLEDGE_MANIFEST");
  process.exit(2);
}

const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), timeoutMs);
try {
  const documents = await manifestDocuments(manifestPath);
  if (!documents.length) throw new Error("The Scout knowledge manifest contains no documents");
  const response = await fetch(`${endpoint}/documents`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ documents, replace: true }),
    signal: controller.signal,
  });
  const text = await response.text();
  const result = text ? JSON.parse(text) : {};
  if (!response.ok || result.success !== true || result.accepted?.length !== documents.length) {
    throw new Error(`Athena did not confirm the complete Scout knowledge projection: HTTP ${response.status} ${text.slice(0, 500)}`);
  }
  console.log(JSON.stringify({
    published: documents.length,
    removed: result.removed?.length || 0,
  }));
} catch (error) {
  console.error(`Scout knowledge publish failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  clearTimeout(timer);
}
