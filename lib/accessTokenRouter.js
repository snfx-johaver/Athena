'use strict';

const express = require('express');
const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { ListToolsRequestSchema, CallToolRequestSchema } = require('@modelcontextprotocol/sdk/types.js');
const { hash } = require('./accountSecurity');
const framework = require('./boardFramework');
const sharedKnowledge = require('./sharedKnowledge');

const DOMAINS = ['work', 'private', 'shared'];
function fail(status, message) { const error = new Error(message); error.status = status; throw error; }
const string = (max, description) => ({ type: 'string', maxLength: max, minLength: 1, description });
const TOOLS = [
  { name: 'boards_list', scope: 'boards:read', description: 'List deployment boards, including private boards.',
    inputSchema: { type: 'object', properties: { agent: string(40), limit: { type: 'integer', minimum: 1, maximum: 100 } }, additionalProperties: false } },
  { name: 'boards_get', scope: 'boards:read', description: 'Read one board as Markdown.',
    inputSchema: { type: 'object', properties: { slug: string(120) }, required: ['slug'], additionalProperties: false } },
  { name: 'boards_publish', scope: 'boards:write', description: 'Create or replace a board publication. Content is Markdown. This does not execute board actions.',
    inputSchema: { type: 'object', properties: {
      boardId: string(120), roleId: string(40), title: string(300), content: { type: 'string', maxLength: 262144 },
      summary: { type: 'string', maxLength: 1000 }, visibility: { type: 'string', enum: ['private', 'authenticated', 'public'] },
    }, required: ['boardId', 'roleId', 'title', 'content'], additionalProperties: false } },
  { name: 'knowledge_search', scope: 'knowledge:read', description: 'Search deployment knowledge documents (work, private and shared). Does not search boards.',
    inputSchema: { type: 'object', properties: { query: string(200), limit: { type: 'integer', minimum: 1, maximum: 12 } }, required: ['query'], additionalProperties: false } },
  { name: 'knowledge_get', scope: 'knowledge:read', description: 'Read a deployment knowledge document.',
    inputSchema: { type: 'object', properties: { source_system: { type: 'string', enum: ['scout', 'openclaw', 'access-token'] },
      source_key: string(240) }, required: ['source_system', 'source_key'], additionalProperties: false } },
  { name: 'knowledge_publish', scope: 'knowledge:write', description: 'Create or replace an access-token knowledge document. Native publisher documents cannot be overwritten.',
    inputSchema: { type: 'object', properties: { source_key: string(240), title: string(500), content: string(50000),
      trust_domain: { type: 'string', enum: DOMAINS } }, required: ['source_key', 'title', 'content'], additionalProperties: false } },
];

function validateInput(tool, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, 'Tool arguments must be an object');
  const schema = tool.inputSchema;
  for (const required of schema.required || []) if (!(required in input)) fail(400, `${required} is required`);
  for (const [name, value] of Object.entries(input)) {
    const field = schema.properties[name];
    if (!field) fail(400, `Unsupported argument: ${name}`);
    if (field.type === 'string' && (typeof value !== 'string' || value.length > (field.maxLength ?? Infinity)
      || value.trim().length < (field.minLength ?? 0))) fail(400, `Invalid ${name}`);
    if (field.type === 'integer' && (!Number.isInteger(value) || value < field.minimum || value > field.maximum)) fail(400, `Invalid ${name}`);
    if (field.enum && !field.enum.includes(value)) fail(400, `Invalid ${name}`);
  }
}

function createAccessTokenRouter({ store, boards, knowledge, normaliseBoard, indexBoard, indexKnowledge,
  audit, logger, limiter, allowedOrigin }) {
  const router = express.Router();
  router.use(limiter);
  router.use(async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Vary', 'Authorization');
    try {
      const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
        && !req.headers.forwarded && !req.headers['x-forwarded-for'] && !req.headers['x-forwarded-proto'];
      if (!req.secure && !local) return res.status(400).json({ error: 'Access tokens require HTTPS' });
      if (req.headers.origin && (!allowedOrigin || req.headers.origin !== allowedOrigin)) {
        return res.status(403).json({ error: 'Origin not allowed' });
      }
      const match = /^Bearer (athena_pat_[A-Za-z0-9_-]{43})$/.exec(req.get('authorization') || '');
      const token = match ? await store.authenticateToken(hash(match[1])) : null;
      if (!token) {
        res.set('WWW-Authenticate', 'Bearer realm="Athena"');
        logger.security('warn', 'Access token rejected', { path: req.path }, req.ip);
        return res.status(401).json({ error: 'Invalid, expired or revoked access token' });
      }
      // Never promote a bearer token into a browser session or administrative authority.
      req.accessToken = token;
      next();
    } catch (error) { next(error); }
  });
  async function invoke(req, name, args) {
    const tool = TOOLS.find(t => t.name === name);
    if (!tool) fail(404, 'Unknown tool');
    if (!req.accessToken.scopes.includes(tool.scope)) fail(403, `Token requires ${tool.scope}`);
    validateInput(tool, args);
    let result;
    if (name === 'boards_list') {
      result = { boards: (await boards.listBoards({ agentKey: args.agent, limit: args.limit || 50 }))
        .map(row => ({ slug: row.slug, title: row.title, summary: row.summary,
          agent_key: row.agent_key, visibility: row.visibility, updated_at: row.updated_at })) };
    } else if (name === 'boards_get') {
      const board = await boards.getBoard(args.slug);
      if (!board) fail(404, 'Board not found');
      result = { board: { slug: board.slug, title: board.title, summary: board.summary, content: board.body_md,
        agent_key: board.agent_key, visibility: board.visibility, updated_at: board.updated_at } };
    } else if (name === 'boards_publish') {
      let payload;
      try { payload = framework.publication({ ...args, publisher: { id: 'access-token', name: req.accessToken.username } }); }
      catch (error) { fail(400, error.message); }
      const roles = await boards.agents({ includeHidden: true });
      if (!roles.some(role => role.key === payload.agent_key)) fail(400, 'Choose a registered roleId');
      payload.metadata = { publisher: payload.metadata.publisher, authorization_source: 'access-token',
        access_token_id: req.accessToken.id };
      const normalized = normaliseBoard(payload, new Set(roles.map(role => role.key)));
      if (normalized.error) fail(400, normalized.error);
      normalized.board.visibility = args.visibility || 'private';
      const saved = await boards.upsertBoard(normalized.board);
      result = { board: saved };
      audit(req.accessToken.username, 'token.boards.publish', { tokenId: req.accessToken.id, slug: saved.slug }, req.ip);
      try { await indexBoard(saved.slug); } catch (error) {
        logger.error('app', 'Access-token board indexing failed', { message: error.message }, req.ip);
        result.warning = 'Stored, but search indexing failed';
      }
    } else if (name === 'knowledge_search') {
      const rows = await knowledge.keywordSearch(args.query, DOMAINS, args.limit || 6, false);
      result = { results: rows.map(sharedKnowledge.publicKnowledgeResult) };
    } else if (name === 'knowledge_get') {
      const row = await knowledge.getBySource(args.source_system, args.source_key, DOMAINS);
      if (!row) fail(404, 'Knowledge document not found');
      result = { ...sharedKnowledge.publicKnowledgeResult(row), content: row.content };
    } else if (name === 'knowledge_publish') {
      const normalized = sharedKnowledge.normaliseKnowledgeDocument({
        ...args, metadata: { access_token_id: req.accessToken.id, author: req.accessToken.username },
      }, 'access-token');
      if (normalized.error) fail(400, normalized.error);
      const saved = await knowledge.upsert(normalized.document);
      result = { id: saved.id, source_system: saved.source_system, source_key: saved.source_key };
      audit(req.accessToken.username, 'token.knowledge.publish', { tokenId: req.accessToken.id, id: saved.id }, req.ip);
      try { await indexKnowledge(saved.id); } catch (error) {
        logger.error('app', 'Access-token knowledge indexing failed', { message: error.message }, req.ip);
        result.warning = 'Stored, but search indexing failed';
      }
    }
    return result;
  }

  const routes = [
    ['get', '/boards', 'boards_list', req => ({ ...(req.query.agent ? { agent: req.query.agent } : {}),
      ...(req.query.limit ? { limit: Number(req.query.limit) } : {}) })],
    ['get', '/boards/:slug', 'boards_get', req => ({ slug: req.params.slug })],
    ['post', '/boards', 'boards_publish', req => req.body],
    ['post', '/knowledge/search', 'knowledge_search', req => req.body],
    ['post', '/knowledge/get', 'knowledge_get', req => req.body],
    ['post', '/knowledge/documents', 'knowledge_publish', req => req.body],
  ];
  for (const [method, path, tool, args] of routes) {
    router[method](path, async (req, res, next) => {
      try { res.json(await invoke(req, tool, args(req))); } catch (error) { next(error); }
    });
  }
  router.post('/mcp', async (req, res, next) => {
    const server = new Server({ name: 'athena', version: '1.0.0' }, { capabilities: { tools: {} } });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const cleanup = () => {
      server.close().catch(error => logger.error('app', 'MCP connection cleanup failed', { message: error.message }));
    };
    res.on('close', cleanup);
    try {
      server.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: TOOLS.filter(tool => req.accessToken.scopes.includes(tool.scope)).map(({ scope: _scope, ...tool }) => tool),
      }));
      server.setRequestHandler(CallToolRequestSchema, async request => {
        try {
          const result = await invoke(req, request.params.name, request.params.arguments || {});
          return { content: [{ type: 'text', text: JSON.stringify(result) }] };
        } catch (error) {
          logger.security('warn', 'MCP tool request rejected', { tool: request.params.name, status: error.status || 500 }, req.ip);
          if (!error.status) logger.error('app', 'MCP tool failed', { message: error.message }, req.ip);
          return { isError: true, content: [{ type: 'text', text: error.status ? error.message : 'Tool request failed' }] };
        }
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) { if (!res.headersSent) next(error); else cleanup(); }
  });
  router.all('/mcp', (_req, res) => res.status(405).set('Allow', 'POST').json({ error: 'Stateless MCP accepts POST requests only' }));
  router.use((error, req, res, _next) => {
    logger.security('warn', 'Token API request rejected', { status: error.status || 500 }, req.ip);
    if (!error.status) logger.error('app', 'Token API request failed', { message: error.message }, req.ip);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Token API request failed' });
  });
  return router;
}

module.exports = { createAccessTokenRouter };
