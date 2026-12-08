'use strict';

const express = require('express');
const configuration = require('../public/js/communication/config');

function addCommunicationSections(content) {
  const sections = [...(content.sections || [])];
  const missing = configuration.sections.filter(entry => entry.template === 'communication'
    && !sections.some(section => section.template === entry.template));
  if (sections.length + missing.length > 30) throw new Error('Make room in the Site Editor before installing Communication (30 sections maximum).');
  let order = sections.reduce((maximum, section) => Math.max(maximum, section.sortOrder || 0), 0);
  for (const entry of missing) {
    let id = entry.template;
    while (sections.some(section => section.id === id)) id += '-page';
    sections.push({ id, template: entry.template, label: entry.label, title: '', body: '',
      visible: true, authOnly: true, sortOrder: ++order });
  }
  return { ...content, sections };
}

const retiredBoards = `agent_key IN ('nexus', 'nexus-life') AND NOT (slug = ANY($1::text[]))`;
const retiredKnowledge = `agent_key IN ('nexus', 'nexus-life') AND trust_domain = 'work'`;
const workRetirementProtectedBoards = Object.freeze([
  ...configuration.personalBoards, 'openclaw-nexus-presentation-communication',
]);

async function purgeNexusHistory(pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('athena-nexus-retirement'))");
    const boards = await client.query(`SELECT id, slug FROM frost_boards WHERE ${retiredBoards} FOR UPDATE`, [workRetirementProtectedBoards]);
    const slugs = boards.rows.map(board => board.slug);
    const active = await client.query(`SELECT id FROM frost_board_actions
      WHERE board_slug = ANY($1::text[]) AND status IN ('queued', 'running', 'needs_approval') FOR UPDATE`, [slugs]);
    if (active.rows.length) {
      throw Object.assign(new Error('Resolve pending Nexus actions before permanently removing their history.'), { status: 409 });
    }
    const knowledge = await client.query(`SELECT id FROM knowledge_documents WHERE ${retiredKnowledge} FOR UPDATE`);
    const indexes = await client.query("SELECT to_regclass('embeddings') AS relation");
    let embeddings = 0;
    if (indexes.rows[0]?.relation) {
      const deleted = await client.query(`DELETE FROM embeddings WHERE
        (source_type = 'frost_board' AND source_id::text = ANY($1::text[]))
        OR (source_type = 'knowledge_document' AND source_id::text = ANY($2::text[]))`,
      [boards.rows.map(board => String(board.id)), knowledge.rows.map(document => String(document.id))]);
      embeddings = deleted.rowCount;
    }
    const publications = await client.query(`DELETE FROM athena_board_publications WHERE board_slug = ANY($1::text[])
      OR (snapshot->>'agent_key' IN ('nexus', 'nexus-life') AND snapshot->'metadata'->>'trust_domain' = 'work')`, [slugs]);
    const actions = await client.query('DELETE FROM frost_board_actions WHERE board_slug = ANY($1::text[])', [slugs]);
    await client.query(`DELETE FROM knowledge_documents WHERE ${retiredKnowledge}`);
    await client.query(`DELETE FROM frost_boards WHERE ${retiredBoards}`, [workRetirementProtectedBoards]);
    await client.query('COMMIT');
    return { boards: boards.rows.length, publications: publications.rowCount, actions: actions.rowCount,
      knowledgeDocuments: knowledge.rows.length, embeddings, preserved: [...workRetirementProtectedBoards] };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

async function purgeObsoleteCommunicationBoard(pool) {
  const slug = 'openclaw-nexus-presentation-communication';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('athena-nexus-retirement'))");
    const boards = await client.query('SELECT id, agent_key, visibility, metadata FROM frost_boards WHERE slug = $1 FOR UPDATE', [slug]);
    if (!boards.rows.length) {
      await client.query('COMMIT');
      return { boards: 0, publications: 0, actions: 0, embeddings: 0 };
    }
    const board = boards.rows[0];
    if (!['nexus', 'nexus-life'].includes(board.agent_key) || board.visibility !== 'private'
        || board.metadata?.trust_domain === 'work' || board.metadata?.producer === 'scout'
        || board.metadata?.action_runtime === 'scout') {
      throw Object.assign(new Error('The board identity does not match the private NEXUS product; inspect it before removal.'), { status: 409 });
    }
    const active = await client.query(`SELECT id FROM frost_board_actions WHERE board_slug = $1
      AND status IN ('queued', 'running', 'needs_approval') FOR UPDATE`, [slug]);
    if (active.rows.length) {
      throw Object.assign(new Error('Resolve pending board actions before permanently removing their history.'), { status: 409 });
    }
    const indexes = await client.query("SELECT to_regclass('embeddings') AS relation");
    let embeddings = 0;
    if (indexes.rows[0]?.relation) {
      const deleted = await client.query("DELETE FROM embeddings WHERE source_type = 'frost_board' AND source_id::text = $1", [String(board.id)]);
      embeddings = deleted.rowCount;
    }
    const publications = await client.query('DELETE FROM athena_board_publications WHERE board_slug = $1', [slug]);
    const actions = await client.query('DELETE FROM frost_board_actions WHERE board_slug = $1', [slug]);
    await client.query('DELETE FROM frost_boards WHERE id = $1 AND slug = $2', [board.id, slug]);
    await client.query('COMMIT');
    return { boards: 1, publications: publications.rowCount, actions: actions.rowCount, embeddings };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

function createCommunicationMaintenanceRouter({ pool, audit, onError = console.error }) {
  const router = express.Router();
  router.post('/retire-obsolete-board', async (req, res) => {
    if (req.body?.confirmation !== 'PERMANENTLY REMOVE OBSOLETE COMMUNICATION BOARD') {
      return res.status(400).json({ error: 'Explicit permanent-removal confirmation is required.' });
    }
    try {
      const result = await purgeObsoleteCommunicationBoard(pool);
      await audit(req.session.username, 'communication.board.retire', result, req.ip);
      res.json({ result, scope: 'Only the obsolete Communication board and its own history, actions and board index. External backups and upstream systems are not modified.' });
    } catch (error) {
      onError({ code: 'communication-board-retirement-failed', message: error.message });
      res.status(error.status || 500).json({ error: error.status ? error.message : 'Board removal was not confirmed. Inspect the audit log before retrying.' });
    }
  });
  router.post('/retire-nexus-history', async (req, res) => {
    if (req.body?.confirmation !== 'PERMANENTLY REMOVE NEXUS WORK HISTORY') {
      return res.status(400).json({ error: 'Explicit permanent-removal confirmation is required.' });
    }
    try {
      const result = await purgeNexusHistory(pool);
      await audit(req.session.username, 'communication.nexus.retire', result, req.ip);
      res.json({ result, scope: 'Active Athena database and search indexes. External backups and upstream systems are not modified.' });
    } catch (error) {
      onError({ code: 'nexus-retirement-failed', message: error.message });
      res.status(error.status || 500).json({ error: error.status ? error.message : 'Nexus history removal was not confirmed. Inspect the audit log before retrying.' });
    }
  });
  return router;
}

module.exports = { ...configuration, addCommunicationSections, purgeNexusHistory, purgeObsoleteCommunicationBoard, createCommunicationMaintenanceRouter };
