'use strict';

/**
 * Plex, read-only, for the Kometa Galaxy.
 *
 * The galaxy draws one object per TITLE and puts that title's own cover art on
 * it. Neither of those things is in the Kometa log. The log names a collection
 * and, in its end-of-run summary, says how many items the collection holds --
 * but it enumerates only the items it ADDED on that run, and it carries no
 * artwork at all. So the per-title list and the posters have exactly one
 * possible source, which is the Plex server that Kometa is curating.
 *
 * Two rules govern everything in this file.
 *
 * 1. The token is read from the environment, is never written to a log, never
 *    returned by any function here, and never reaches the browser. Poster
 *    bytes are proxied by the server (see the /api/kometa/poster route) rather
 *    than by handing the client a URL with a token in the query string, which
 *    is what a naive implementation does and what would put the token in every
 *    browser history, Referer header and screenshot of the page.
 *
 * 2. Absent credentials fail VISIBLY. `plexStatus()` reports which variables
 *    are missing -- by NAME, never by value -- so the page can say "posters are
 *    off because PLEX_URL is unset" instead of quietly drawing a galaxy with no
 *    art and letting it look like the art simply failed to load. Those two
 *    states are different and the site has to be able to tell them apart.
 */

const REQUEST_TIMEOUT_MS = 8000;

// NOTE ON CONCURRENCY: this module does NOT limit concurrent upstream requests.
// A poster is fetched per title, and nothing here stops 900 titles becoming 900
// in-flight requests. The only cap is POSTER_CONCURRENCY in public/js/galaxy3d.js,
// which queues poster loads in the BROWSER -- so it bounds a well-behaved page,
// not this module, and a caller that ignores it is unbounded.
//
// This file previously declared a MAX_CONCURRENT_FETCHES = 6 whose comment
// claimed to be "the ceiling on concurrent upstream requests". It was never
// referenced by anything. It was deleted rather than left in place, because a
// constant that names a protection it does not apply will be believed, and the
// next reader would have had no way to tell it was inert.
//
// A genuine server-side ceiling is a semaphore with queueing and its own failure
// modes; that is deliberately out of scope here and left undone rather than
// faked.

// Plex returns every item in a collection in one response. A pathological
// collection should not be able to turn one page view into an unbounded
// payload, so the list is capped and the cap is REPORTED rather than hidden --
// the same contract the log parser already uses for collections and events.
const MAX_ITEMS_PER_COLLECTION = 2000;
const MAX_ITEMS_PER_LIBRARY = 5000;
const MAX_PEOPLE_METRICS = 200;
const PERSON_METRIC_CONCURRENCY = 6;
const PERSON_METRIC_CACHE_MS = 120000;
let personMetricCache = { key: '', expiresAt: 0, value: null };

/**
 * Which credentials are present. Deliberately returns names and booleans only.
 *
 * There is no `token` field and no truncated preview of one. A "first four
 * characters" debug aid is still a disclosure, and this object is shaped so
 * that it cannot become one by accident later.
 */
function plexStatus(env) {
  const source = env || process.env;
  const url = (source.PLEX_URL || '').trim();
  const token = (source.PLEX_TOKEN || '').trim();
  const missing = [];
  if (!url) missing.push('PLEX_URL');
  if (!token) missing.push('PLEX_TOKEN');
  return {
    configured: missing.length === 0,
    missing,
    // The base URL is not a secret and naming it is how an operator diagnoses
    // pointing at the wrong server. The token is a secret and is absent here.
    baseUrl: url || null,
  };
}

/**
 * Plex thumb paths, validated.
 *
 * The client tells the server which poster it wants. That value therefore
 * arrives from the network and is untrusted, and the server is about to make an
 * HTTP request with it while holding a credential -- which is the exact shape
 * of a server-side request forgery. An allowlist is the only safe reading:
 * anything that is not recognisably a Plex metadata thumb path is refused,
 * rather than sanitised and used anyway.
 *
 * Real examples, MEASURED against Joris's server:
 *   /library/metadata/23319/thumb/1785726025   (a collection's own thumb)
 *   /library/metadata/3613/thumb/1788317699    (a film inside one)
 *
 * Note where collection art actually lives: every thumb observed on BOTH the
 * collections endpoint and the children endpoint was under /library/metadata/,
 * including the collections' own. The /library/collections/{id}/composite/{ts}
 * form is accepted below because Plex is documented to produce it, but it has
 * never been seen on this server -- it is tolerated, not observed, and is
 * described that way so nobody reads it as evidence.
 */
const THUMB_RE =
  /^\/library\/(metadata|collections)\/\d+\/(thumb|art|poster|composite)\/\d+$/;

function isSafeThumbPath(value) {
  if (typeof value !== 'string' || !value) return false;
  // Reject before the regex rather than trusting it to cover these. A scheme or
  // an authority would redirect the request to a host of the caller's choosing;
  // a backslash or an encoded slash can survive one layer of parsing and
  // reappear as a path separator in another.
  if (value.includes('..')) return false;
  if (value.includes('\\')) return false;
  if (value.includes('://')) return false;
  if (value.startsWith('//')) return false;
  if (/%2f|%5c|%2e/i.test(value)) return false;
  return THUMB_RE.test(value);
}

function plexHeaders(token) {
  return {
    'X-Plex-Token': token,
    Accept: 'application/json',
    'X-Plex-Client-Identifier': 'snfx-online-galaxy',
    'X-Plex-Product': 'Athena Galaxy',
  };
}

/**
 * The token travels as a HEADER, not as a query parameter.
 *
 * Plex accepts ?X-Plex-Token=... and most examples on the internet use it. It
 * is also the form that ends up in the upstream server's access log, so the
 * header form is used everywhere in this file.
 */
async function plexFetch(path, env, options) {
  const status = plexStatus(env);
  if (!status.configured) {
    const err = new Error('Plex is not configured: ' + status.missing.join(', ') + ' unset');
    err.code = 'PLEX_UNCONFIGURED';
    err.missing = status.missing;
    throw err;
  }
  const source = env || process.env;
  const base = status.baseUrl.replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const extra = options || {};
    const res = await fetch(base + path, {
      ...extra,
      headers: {
        ...plexHeaders((source.PLEX_TOKEN || '').trim()),
        ...(extra.headers || {}),
      },
      signal: controller.signal,
      redirect: 'error',
    });
    if (!res.ok) {
      const err = new Error('Plex responded ' + res.status);
      err.code = 'PLEX_HTTP';
      err.status = res.status;
      throw err;
    }

    return res;
  } finally {
    clearTimeout(timer);
  }
}

function plexTitle(row) {
  const tags = (value) => (Array.isArray(value) ? value : [])
    .map((entry) => String(entry && entry.tag || '').trim())
    .filter(Boolean);
  return {
    ratingKey: String(row.ratingKey || ''),
    title: String(row.title || ''),
    year: Number.isFinite(Number(row.year)) ? Number(row.year) : null,
    type: String(row.type || ''),
    thumb: isSafeThumbPath(row.thumb) ? row.thumb : null,
    summary: String(row.summary || '').trim(),
    duration: Number.isFinite(Number(row.duration)) ? Number(row.duration) : null,
    contentRating: String(row.contentRating || '').trim() || null,
    rating: Number.isFinite(Number(row.audienceRating))
      ? Number(row.audienceRating)
      : (Number.isFinite(Number(row.rating)) ? Number(row.rating) : null),
    studio: String(row.studio || '').trim() || null,
    originallyAvailableAt: /^\d{4}-\d{2}-\d{2}$/.test(String(row.originallyAvailableAt || ''))
      ? String(row.originallyAvailableAt)
      : null,
    collections: tags(row.Collection),
    genres: tags(row.Genre),
    directors: tags(row.Director),
  };
}

async function plexServerIdentity(env) {
  const res = await plexFetch('/identity', env);
  const body = await res.json();
  const container = mediaContainer(body, 'server identity');
  const machineIdentifier = String(container.machineIdentifier || '').trim();
  if (!/^[A-Za-z0-9._-]+$/.test(machineIdentifier)) {
    const err = new Error('Unrecognised Plex server identity');
    err.code = 'PLEX_IDENTITY';
    throw err;
  }
  return machineIdentifier;
}

function plexWatchUrl(machineIdentifier, ratingKey) {
  const server = String(machineIdentifier || '').trim();
  const key = String(ratingKey || '').trim();
  if (!/^[A-Za-z0-9._-]+$/.test(server) || !/^\d+$/.test(key)) return null;
  const metadataPath = encodeURIComponent('/library/metadata/' + key);
  return 'https://app.plex.tv/desktop/#!/server/' +
    encodeURIComponent(server) + '/details?key=' + metadataPath;
}

/**
 * The MediaContainer out of a Plex response body, or a refusal.
 *
 * A body that is not shaped like a Plex response must not be read as an empty
 * one. Returning [] here would draw a galaxy with nothing in it that looks
 * exactly like a healthy galaxy for a library with nothing in it, and there
 * would be nothing anywhere to investigate.
 */
function mediaContainer(body, what) {
  const c = body && body.MediaContainer;
  if (!c || typeof c !== 'object') {
    const err = new Error('Unrecognised Plex response for ' + what + ': no MediaContainer');
    err.code = 'PLEX_SHAPE';
    err.what = what;
    throw err;
  }
  return c;
}

/**
 * The row array out of a MediaContainer, or a refusal.
 *
 * MEASURED, and it corrected this code. A real response from
 * /library/sections/1/collections carries its 204 collections as `Directory`
 * rows, not `Metadata` rows. This originally read `.Metadata` only, so every
 * section would have yielded ZERO collections -- and because `MediaContainer`
 * was present, the check above would have waved it through as a genuine empty
 * library. An empty sky, no error, nothing to investigate.
 *
 * So the row key is not assumed, and more importantly the container's own
 * `size` is used as a cross-check: a container that claims to hold 204 things
 * while yielding no rows is a shape this code does not understand, and it says
 * so instead of reporting zero. That is the specific detector the earlier guard
 * lacked, and it is the one that would have caught this.
 */
function containerRows(container, what) {
  const rows = Array.isArray(container.Metadata) ? container.Metadata
    : Array.isArray(container.Directory) ? container.Directory
      : [];
  const size = Number(container.size !== undefined ? container.size : container.totalSize);
  if (!rows.length && Number.isFinite(size) && size > 0) {
    const err = new Error(
      'Unrecognised Plex response for ' + what + ': container claims size ' +
      size + ' but no Metadata or Directory rows were found');
    err.code = 'PLEX_SHAPE';
    err.what = what;
    throw err;
  }
  return rows;
}

/**
 * The library sections on this server, by key.
 *
 * MEASURED against a real server (Joris's, 2026-09-16): section keys are
 * NOT contiguous -- that server has 1, 3, 4, 5 and no 2. So the keys must be
 * enumerated from this endpoint and used as given. Iterating 1..n would both
 * miss real sections and request ones that do not exist.
 */
async function plexSections(env) {
  const res = await plexFetch('/library/sections', env);
  const body = await res.json();
  const rows = containerRows(mediaContainer(body, '/library/sections'), '/library/sections');
  const sections = rows
    .map((row) => ({
      key: String(row.key || ''),
      title: String(row.title || ''),
      type: String(row.type || ''),
    }))
    .filter((s) => /^\d+$/.test(s.key));
  if (!sections.length) {
    const err = new Error('Plex returned no usable library section keys');
    err.code = 'PLEX_NO_SECTIONS';
    throw err;
  }
  return sections;
}

/**
 * Every collection Plex knows about, by name, with its rating key.
 *
 * The galaxy's collection list comes from the Kometa log, not from here. This
 * exists to MAP a log name onto a Plex collection so its titles can be read,
 * and a name that does not map is reported as unmatched rather than silently
 * dropped -- a collection that exists in the log but cannot be found in Plex is
 * a fact the page needs to state.
 *
 * WHY THIS IS N CALLS AND NOT ONE. This originally asked for
 * `/library/sections/all/collections`, which was written from documented
 * behaviour and never tested. Measured against a real server it returns
 * **404** -- the endpoint does not exist. Controls run at the same time: the
 * server answered `/identity` 200 unauthenticated, `/library/sections` 200 with
 * a token and 401 without one, and `/library/sections/{key}/collections` 200
 * per section. The 401 is what makes the 404 meaningful: the token was being
 * accepted on the calls that worked, so the 404 is the endpoint's own answer
 * rather than auth noise.
 *
 * Concurrency is bounded by the number of SECTIONS (a handful), not by the
 * number of titles, so these are issued together without a queue.
 *
 * PARTIAL SUCCESS IS REPORTED, NOT SWALLOWED. One section failing while others
 * succeed is the interesting case, and `Promise.all` would turn a readable
 * library into a total failure while a naive catch-all would turn it into a
 * short list that looks complete. Neither is acceptable here: a collection
 * missing from this list because its section could not be read is NOT the same
 * fact as a collection Plex does not have, and the caller has to be able to
 * tell them apart. So the unreadable sections are named in the result and the
 * caller decides. If EVERY section fails this throws instead, because an empty
 * list with nothing readable is not an answer.
 */
async function plexCollections(env) {
  const sections = await plexSections(env);
  if (!sections.length) {
    return { collections: [], sections: [], unreadable: [], partial: false };
  }

  const settled = await Promise.allSettled(sections.map(async (section) => {
    const res = await plexFetch('/library/sections/' + section.key + '/collections', env);
    const body = await res.json();
    return containerRows(mediaContainer(body, 'section ' + section.key), 'section ' + section.key);
  }));

  const unreadable = [];
  const seen = new Set();
  const collections = [];
  settled.forEach((outcome, i) => {
    const section = sections[i];
    if (outcome.status !== 'fulfilled') {
      unreadable.push({
        key: section.key,
        title: section.title,
        reason: (outcome.reason && outcome.reason.message) || 'unknown error',
      });
      return;
    }
    for (const row of outcome.value) {
      const ratingKey = String(row.ratingKey || '');
      const title = String(row.title || '');
      if (!ratingKey || !title || seen.has(ratingKey)) continue;
      seen.add(ratingKey);
      collections.push({
        ratingKey,
        title,
        sortTitle: String(row.titleSort || '').trim() || null,
        section: section.key,
        sectionTitle: section.title || null,
        childCount: Number.isFinite(Number(row.childCount)) ? Number(row.childCount) : null,
        thumb: isSafeThumbPath(row.thumb) ? row.thumb : null,
      });
    }
  });

  if (unreadable.length === sections.length) {
    const err = new Error('No Plex library section could be read (' + unreadable.length + ' tried)');
    err.code = 'PLEX_NO_SECTIONS_READABLE';
    err.unreadable = unreadable;
    throw err;
  }

  return { collections, sections, unreadable, partial: unreadable.length > 0 };
}

/**
 * The titles inside one collection, each with its own poster path.
 *
 * `thumb` is null when Plex has no artwork for that title, and null is carried
 * all the way to the renderer. It must NOT become a placeholder image here:
 * a grey film-reel icon is indistinguishable from real art at a glance and
 * turns "we have no cover for this" into "this is the cover", which is the
 * failure mode this whole feature is supposed to avoid.
 */
async function plexCollectionItems(ratingKey, env) {
  if (!/^\d+$/.test(String(ratingKey))) {
    const err = new Error('Invalid collection key');
    err.code = 'PLEX_BAD_KEY';
    throw err;
  }
  const res = await plexFetch('/library/collections/' + ratingKey + '/children', env);
  const body = await res.json();
  const rows = containerRows(mediaContainer(body, 'collection ' + ratingKey), 'collection ' + ratingKey);
  const truncated = rows.length > MAX_ITEMS_PER_COLLECTION;
  const items = rows.slice(0, MAX_ITEMS_PER_COLLECTION).map(plexTitle).filter((i) => i.title);
  return { items, truncated, total: rows.length };
}

/**
 * Every movie in every Plex movie library, grouped by library section.
 *
 * The galaxy is a view of Plex itself, not of the most recent Kometa run.
 * Asking for a bounded container makes the payload ceiling explicit while
 * MediaContainer.totalSize tells the caller when Plex had more titles than the
 * response contains. A shortened library is therefore reported, never passed
 * off as complete.
 */
async function plexLibrariesByType(type, plexType, env) {
  const sections = (await plexSections(env)).filter((section) => section.type === type);
  if (!sections.length) {
    return {
      libraries: [], sections: [], unreadable: [], partial: false,
      machineIdentifier: null,
    };
  }

  const identityPromise = plexServerIdentity(env).catch(() => null);
  const settled = await Promise.allSettled(sections.map(async (section) => {
    const res = await plexFetch(
      '/library/sections/' + section.key + '/all?type=' + plexType + '&includeCollections=0',
      env,
      {
        headers: {
          'X-Plex-Container-Start': '0',
          'X-Plex-Container-Size': String(MAX_ITEMS_PER_LIBRARY),
        },
      },
    );
    const body = await res.json();
    const container = mediaContainer(body, type + ' library ' + section.key);
    const rows = containerRows(container, type + ' library ' + section.key);
    const reportedTotal = Number(container.totalSize);
    const total = Number.isFinite(reportedTotal) ? reportedTotal : rows.length;
    const items = rows.slice(0, MAX_ITEMS_PER_LIBRARY)
      .map(plexTitle)
      .filter((item) => item.title && (!item.type || item.type === type));
    return {
      name: section.title || ('Library ' + section.key),
      sectionKey: section.key,
      itemCount: total,
      items,
      truncated: total > items.length || rows.length > MAX_ITEMS_PER_LIBRARY,
    };
  }));

  const libraries = [];
  const unreadable = [];
  settled.forEach((outcome, index) => {
    const section = sections[index];
    if (outcome.status === 'fulfilled') {
      libraries.push(outcome.value);
      return;
    }
    unreadable.push({
      key: section.key,
      title: section.title,
      reason: (outcome.reason && outcome.reason.message) || 'unknown error',
    });
  });

  if (unreadable.length && unreadable.length === sections.length) {
    const err = new Error('No Plex ' + type + ' library could be read (' + unreadable.length + ' tried)');
    err.code = 'PLEX_NO_MEDIA_LIBRARIES_READABLE';
    err.unreadable = unreadable;
    throw err;
  }

  return {
    libraries,
    sections,
    unreadable,
    partial: unreadable.length > 0,
    machineIdentifier: await identityPromise,
  };
}

async function plexMovieLibraries(env) {
  return plexLibrariesByType('movie', 1, env);
}

async function plexTvLibraries(env) {
  return plexLibrariesByType('show', 2, env);
}

async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

async function plexPersonSectionCount(section, personType, name, env) {
  const mediaType = section.type === 'movie' ? 1 : (personType === 'actors' ? 2 : 4);
  const parameter = personType === 'actors' ? 'actor' : 'director';
  const res = await plexFetch(
    '/library/sections/' + section.key + '/all?type=' + mediaType +
      '&' + parameter + '=' + encodeURIComponent(name),
    env,
    {
      headers: {
        'X-Plex-Container-Start': '0',
        'X-Plex-Container-Size': '0',
      },
    },
  );
  const container = mediaContainer(await res.json(), section.type + ' person metric');
  const value = Number(container.totalSize !== undefined ? container.totalSize : container.size);
  if (!Number.isFinite(value) || value < 0) {
    const err = new Error('Plex did not return a usable person count');
    err.code = 'PLEX_SHAPE';
    throw err;
  }
  return value;
}

async function plexPeopleMetrics(people, env, options = {}) {
  const actors = Array.isArray(people && people.actors) ? people.actors : [];
  const directors = Array.isArray(people && people.directors) ? people.directors : [];
  const requested = [
    ...actors.map((name) => ({ kind: 'actors', name: String(name) })),
    ...directors.map((name) => ({ kind: 'directors', name: String(name) })),
  ].slice(0, MAX_PEOPLE_METRICS);
  const sections = (await plexSections(env))
    .filter((section) => section.type === 'movie' || section.type === 'show');
  const cacheKey = JSON.stringify({
    sections: sections.map((section) => [section.key, section.type]),
    requested,
  });
  const now = Date.now();
  if (!options.force && personMetricCache.key === cacheKey &&
      personMetricCache.expiresAt > now && personMetricCache.value) {
    return { ...personMetricCache.value, cached: true };
  }

  const tasks = [];
  for (const person of requested) {
    for (const section of sections) tasks.push({ ...person, section });
  }
  const settled = await mapWithConcurrency(tasks, PERSON_METRIC_CONCURRENCY, async (task) => {
    try {
      return { ...task, ok: true, count: await plexPersonSectionCount(
        task.section, task.kind, task.name, env,
      ) };
    } catch (error) {
      return {
        ...task,
        ok: false,
        reason: error && error.message ? error.message : 'Plex request failed',
      };
    }
  });

  const metrics = { actors: {}, directors: {} };
  for (const person of requested) {
    const personResults = settled.filter(
      (result) => result.kind === person.kind && result.name === person.name,
    );
    const summarize = (type) => {
      const matching = personResults.filter((result) => result.section.type === type);
      const readable = matching.filter((result) => result.ok);
      return {
        count: readable.length
          ? readable.reduce((total, result) => total + result.count, 0)
          : (matching.length ? null : 0),
        complete: readable.length === matching.length,
        unreadable: matching.filter((result) => !result.ok)
          .map((result) => result.section.title || result.section.key),
      };
    };
    const movies = summarize('movie');
    const tv = summarize('show');
    metrics[person.kind][person.name] = {
      movies,
      tv: {
        ...tv,
        unit: person.kind === 'actors' ? 'series' : 'episodes',
      },
      complete: movies.complete && tv.complete,
    };
  }

  const value = {
    configured: true,
    state: settled.some((result) => !result.ok) ? 'degraded' : 'available',
    actors: metrics.actors,
    directors: metrics.directors,
    checkedAt: new Date().toISOString(),
    cached: false,
    truncated: actors.length + directors.length > requested.length,
    maxPeople: MAX_PEOPLE_METRICS,
  };
  personMetricCache = { key: cacheKey, expiresAt: now + PERSON_METRIC_CACHE_MS, value };
  return value;
}

/**
 * Poster bytes for one thumb path.
 *
 * Returns the upstream response object. Note what the caller then does with it:
 * the route in server.js reads it with `arrayBuffer()`, so a whole image IS
 * buffered in memory per request -- it is not streamed through.
 *
 * That was a deliberate choice, not an oversight. Buffering lets the route
 * inspect the resolved content-type and refuse anything that is not an image
 * BEFORE any bytes reach the client, which is what stops this proxy becoming an
 * open relay for arbitrary upstream content. Streaming would mean committing to
 * the response before knowing what it is.
 *
 * The cost is one allocation per poster on a route a large galaxy hits hundreds
 * of times. Posters are small enough that this is acceptable; if that stops
 * being true, the fix is a streaming path that still validates the type first,
 * not the removal of the check.
 */
async function plexPoster(thumbPath, env) {
  if (!isSafeThumbPath(thumbPath)) {
    const err = new Error('Refused poster path');
    err.code = 'PLEX_BAD_THUMB';
    throw err;
  }
  return plexFetch(thumbPath, env);
}

module.exports = {
  plexStatus,
  plexSections,
  plexCollections,
  plexCollectionItems,
  plexMovieLibraries,
  plexTvLibraries,
  plexPeopleMetrics,
  plexServerIdentity,
  plexWatchUrl,
  plexPoster,
  isSafeThumbPath,
  THUMB_RE,
  REQUEST_TIMEOUT_MS,
  MAX_ITEMS_PER_COLLECTION,
  MAX_ITEMS_PER_LIBRARY,
  MAX_PEOPLE_METRICS,
  PERSON_METRIC_CONCURRENCY,
};
