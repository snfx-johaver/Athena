'use strict';

const sanitize = require('sanitize-html');

const fail = (status, message) => Object.assign(new Error(message), { status });
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_CANDIDATES = 5;

function providerUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw fail(400, 'Enter a public HTTP or HTTPS source URL.'); }
  const host = url.hostname.toLowerCase();
  if ((host === 'reddit.com' || host === 'www.reddit.com' || host === 'old.reddit.com')
      && /^\/r\/[A-Za-z0-9_]+\/?$/.test(url.pathname)) {
    url.pathname = `${url.pathname.replace(/\/$/, '')}/.rss`;
  } else if ((host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com')
      && url.pathname === '/playlist' && /^[A-Za-z0-9_-]{10,128}$/.test(url.searchParams.get('list') || '')
      && !url.username && !url.password && ['http:', 'https:'].includes(url.protocol)) {
    return `https://www.youtube.com/feeds/videos.xml?playlist_id=${url.searchParams.get('list')}`;
  } else if ((host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com')
      && /^\/channel\/UC[A-Za-z0-9_-]{22}\/?$/.test(url.pathname)) {
    return `https://www.youtube.com/feeds/videos.xml?channel_id=${url.pathname.split('/')[2]}`;
  }
  return url.href;
}

async function discoverSource(raw, { opener, parseFeed }) {
  if (typeof raw !== 'string' || raw.length > 2048) throw fail(400, 'Enter a source URL.');
  const signal = AbortSignal.timeout(15000);
  async function load(url) {
    let opened;
    try {
      opened = await opener(url, { signal,
        headers: { Accept: 'application/atom+xml, application/rss+xml, application/feed+json, application/xml, text/xml, application/json, text/html' } });
      const { response } = opened;
      if (!response.ok) {
        await response.body?.cancel();
        throw fail(502, `Source returned HTTP ${response.status}.`);
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > MAX_BYTES) throw fail(413, 'Source is too large.');
        chunks.push(chunk);
      }
      return { raw: Buffer.concat(chunks).toString('utf8'), url: opened.url || url };
    } catch (error) {
      if (signal.aborted) throw fail(504, 'Source discovery timed out.');
      if (error.status) throw error;
      throw fail(502, 'The publisher could not be reached. Check the URL and try again.');
    } finally { if (opened) await opened.close(); }
  }
  let first;
  try { first = await load(providerUrl(raw)); }
  catch (error) {
    if (signal.aborted) throw fail(504, 'Source discovery timed out.');
    throw error;
  }
  try {
    const feed = parseFeed(first.raw, first.url);
    return { feeds: [{ url: first.url, title: feed.title, kind: feed.kind }] };
  } catch (error) {
    if (error.status !== 422) throw error;
  }
  const candidates = new Set();
  const addCandidate = url => {
    if (url.length <= 2048 && candidates.size < MAX_CANDIDATES) candidates.add(url);
  };
  sanitize(first.raw, {
    allowedTags: ['link', 'meta'],
    allowedAttributes: { link: ['rel', 'href', 'type'], meta: ['itemprop', 'content'] },
    transformTags: {
      link(tagName, attrs) {
        if (/\balternate\b/i.test(attrs.rel || '')
            && /^(application\/(rss\+xml|atom\+xml|feed\+json)|text\/xml)(?:\s*;|$)/i.test(attrs.type || '')
            && attrs.href) {
          try {
            const url = new URL(attrs.href, first.url);
            if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) addCandidate(url.href);
          } catch { /* Invalid publisher link. */ }
        }
        return { tagName, attribs: attrs };
      },
      meta(tagName, attrs) {
        const host = new URL(first.url).hostname.toLowerCase();
        if ((host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com')
            && /^\/(?:@[^/]+|c\/[^/]+|user\/[^/]+)\/?$/.test(new URL(first.url).pathname)
            && attrs.itemprop === 'channelId' && /^UC[A-Za-z0-9_-]{22}$/.test(attrs.content || '')) {
          addCandidate(`https://www.youtube.com/feeds/videos.xml?channel_id=${attrs.content}`);
        }
        return { tagName, attribs: attrs };
      },
    },
  });
  const feeds = [];
  for (const candidate of candidates) {
    try {
      const loaded = await load(candidate);
      const feed = parseFeed(loaded.raw, loaded.url);
      if (!feeds.some(item => item.url === loaded.url)) feeds.push({ url: loaded.url, title: feed.title, kind: feed.kind });
    } catch (error) {
      if (signal.aborted) throw fail(504, 'Source discovery timed out.');
      if (!error.status) throw error;
    }
  }
  if (!feeds.length) throw fail(422, 'No accessible RSS, Atom or JSON Feed was found. Try the publisher’s direct feed URL.');
  return { feeds };
}

module.exports = { discoverSource };
