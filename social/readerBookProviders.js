'use strict';

const express = require('express');
const { XMLParser, XMLValidator } = require('fast-xml-parser');
const sanitize = require('sanitize-html');
const { convert } = require('html-to-text');
const { MAX_ARCHIVE_BYTES } = require('./readerEpub');

const failure = (status, message) => Object.assign(new Error(message), { status });
const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false });
const clean = (value, limit = 500) => convert(sanitize(
  typeof value === 'string' ? value : String(value?.['#text'] || ''),
  { allowedTags: [], allowedAttributes: {} }), { wordwrap: false }).trim().slice(0, limit);

function providerUrl(value, template = false) {
  if (typeof value !== 'string' || value.length > 2000) return false;
  if (!value) return true;
  if (template && (value.match(/\{word\}/g) || []).length !== 1) return false;
  if (!template && /[{}]/.test(value)) return false;
  const resolved = template ? value.replace('{word}', 'example') : value;
  if (/[{}]/.test(resolved)) return false;
  try {
    const url = new URL(resolved);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.hash;
  } catch { return false; }
}

function linkUrl(value, base) {
  if (typeof value !== 'string' || value.length > 2000) return '';
  try {
    const url = new URL(value, base);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.hash ? url.href : '';
  } catch { return ''; }
}

async function fetchBytes(opener, url, max, accept) {
  let resource;
  try { resource = await opener(url, { headers: { Accept: accept } }); }
  catch (error) {
    if (error.status) throw error;
    throw failure(502, 'The book provider could not be reached.');
  }
  const { response, url: finalUrl, close } = resource;
  try {
    if (!response.ok) {
      await response.body?.cancel();
      throw failure(502, `Provider returned HTTP ${response.status}.`);
    }
    if (Number(response.headers.get('content-length')) > max) {
      await response.body?.cancel();
      throw failure(413, 'Provider response is too large.');
    }
    if (!response.body) throw failure(502, 'Provider returned an empty response.');
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > max) {
        throw failure(413, 'Provider response is too large.');
      }
      chunks.push(chunk);
    }
    return { bytes: Buffer.concat(chunks), url: finalUrl };
  } catch (error) {
    if (error.status) throw error;
    throw failure(502, 'The book provider response could not be read.');
  } finally { await close(); }
}

function catalogLink(link, base) {
  return { href: linkUrl(link?.href || link?.['@_href'], base),
    rel: list(link?.rel || link?.['@_rel']).join(' '),
    type: String(link?.type || link?.['@_type'] || '').split(';')[0].trim().toLowerCase(),
    title: clean(link?.title || link?.['@_title']),
    restricted: Boolean(link?.price || link?.properties?.price || link?.indirectAcquisition
      || link?.properties?.encrypted) };
}

function parseCatalog(raw, base) {
  let title, entries, navigation;
  if (raw.trimStart().startsWith('{')) {
    let feed;
    try { feed = JSON.parse(raw); } catch { throw failure(422, 'Invalid OPDS catalog.'); }
    if (!feed || typeof feed !== 'object' || (!Array.isArray(feed.publications) && !Array.isArray(feed.navigation)
        && !Array.isArray(feed.groups))) {
      throw failure(422, 'Unsupported OPDS catalog.');
    }
    title = feed.metadata?.title;
    const groups = list(feed.groups).filter(group => group && typeof group === 'object');
    entries = [...list(feed.publications), ...groups.flatMap(group => list(group.publications))]
      .filter(entry => entry && typeof entry === 'object').map(entry => ({
      title: entry.metadata?.title, author: list(entry.metadata?.author).map(author => author?.name || author).join(', '),
      description: entry.metadata?.description, links: list(entry.links).map(link => catalogLink(link, base)),
    }));
    navigation = [...list(feed.navigation), ...list(feed.links),
      ...groups.flatMap(group => [...list(group.navigation), ...list(group.links)])].map(link => catalogLink(link, base));
  } else {
    if (/<!DOCTYPE|<!ENTITY/i.test(raw) || XMLValidator.validate(raw) !== true) throw failure(422, 'Invalid OPDS catalog.');
    const feed = parser.parse(raw).feed;
    if (!feed || typeof feed !== 'object') throw failure(422, 'Unsupported OPDS catalog.');
    title = feed.title;
    entries = list(feed.entry).map(entry => ({
      title: entry.title, author: list(entry.author).map(author => clean(author?.name)).join(', '),
      description: entry.summary || entry.content, links: list(entry.link).map(link => catalogLink(link, base)),
    }));
    navigation = list(feed.link).map(link => catalogLink(link, base));
    for (const entry of entries) {
      const links = entry.links.filter(link => link.type === 'application/atom+xml'
        || link.type === 'application/opds+json');
      navigation.push(...links.map(link => ({ ...link, title: clean(entry.title) })));
    }
  }
  const openAccess = 'http://opds-spec.org/acquisition/open-access';
  return {
    title: clean(title) || 'Catalog',
    navigation: navigation.filter(link => link.href && (link.rel === 'next' || link.rel === 'previous'
      || link.type === 'application/atom+xml' || link.type === 'application/opds+json'))
      .slice(0, 100).map(link => ({ title: link.title || link.rel || 'Browse', url: link.href })),
    books: entries.slice(0, 100).map(entry => {
      const acquisition = entry.links.find(link => link.href && link.type === 'application/epub+zip'
        && !link.restricted && link.rel.split(/\s+/).includes(openAccess));
      return { title: clean(entry.title) || 'Untitled', author: clean(entry.author),
        description: clean(entry.description, 1000), acquisition_url: acquisition?.href || null };
    }),
  };
}

function parseDefinitions(raw) {
  let data;
  try { data = JSON.parse(raw); } catch { throw failure(502, 'Dictionary returned invalid JSON.'); }
  if (!Array.isArray(data)) throw failure(502, 'Dictionary returned an unsupported response.');
  const definitions = data.flatMap(entry => list(entry?.meanings).flatMap(meaning =>
    list(meaning?.definitions).map(item => ({ part: clean(meaning?.partOfSpeech, 80),
      definition: clean(item?.definition, 2000), example: clean(item?.example, 1000) }))))
    .filter(item => item.definition).slice(0, 20);
  if (!definitions.length) throw failure(404, 'No English definitions were found.');
  return definitions;
}

function createReaderBookProvidersRouter({ getPool, getUser, resourceOpener, insertBook }) {
  const router = express.Router();
  const handle = fn => (req, res) => Promise.resolve().then(() => fn(req, res)).catch(error => {
    console.error('[Reader] Book provider request failed:', error.status ? error.message : 'internal error');
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Book provider request failed.' });
  });
  async function settings(req) {
    const user = await getUser(req.session);
    const result = await getPool().query('SELECT preferences FROM reader_preferences WHERE user_id = $1', [user.id]);
    return { user, books: result.rows[0]?.preferences?.books || {} };
  }
  async function getCatalog(req, books) {
    if (!books.catalog_url || !providerUrl(books.catalog_url)) throw failure(409, 'OPDS catalog is not configured.');
    const requested = req.body?.url || books.catalog_url;
    if (!providerUrl(requested) || !requested || new URL(requested).origin !== new URL(books.catalog_url).origin) {
      throw failure(400, 'Catalog pages must belong to the configured catalog.');
    }
    const result = await fetchBytes(resourceOpener, requested, 1024 * 1024,
      'application/atom+xml, application/opds+json, application/json, application/xml');
    if (new URL(result.url).origin !== new URL(books.catalog_url).origin) {
      throw failure(502, 'Catalog redirected outside the configured origin.');
    }
    return { ...parseCatalog(result.bytes.toString('utf8'), result.url), url: result.url };
  }
  router.post('/catalog', handle(async (req, res) => {
    const { books } = await settings(req);
    res.json(await getCatalog(req, books));
  }));
  router.post('/catalog/import', handle(async (req, res) => {
    const { user, books } = await settings(req);
    const catalog = await getCatalog(req, books);
    const target = req.body?.acquisition_url;
    if (typeof target !== 'string' || !catalog.books.some(book => book.acquisition_url === target)) {
      throw failure(400, 'Choose an open-access EPUB from the current catalog.');
    }
    const result = await fetchBytes(resourceOpener, target, MAX_ARCHIVE_BYTES, 'application/epub+zip');
    res.status(201).json(await insertBook(getPool, user, result.bytes));
  }));
  router.post('/dictionary', handle(async (req, res) => {
    const { books } = await settings(req);
    if (!books.dictionary_url || !providerUrl(books.dictionary_url, true)) {
      throw failure(409, 'English dictionary is not configured.');
    }
    const word = req.body?.word;
    if (typeof word !== 'string' || !/^[a-zA-Z]+(?:['’-][a-zA-Z]+)*$/.test(word) || word.length > 80) {
      throw failure(400, 'Enter one English word.');
    }
    const url = books.dictionary_url.replace('{word}', encodeURIComponent(word));
    const result = await fetchBytes(resourceOpener, url, 256 * 1024, 'application/json');
    res.json({ word, definitions: parseDefinitions(result.bytes.toString('utf8')) });
  }));
  return router;
}

module.exports = { createReaderBookProvidersRouter, parseCatalog, parseDefinitions, providerUrl };
