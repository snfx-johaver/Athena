'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { CATALOG } = require('../lib/widgetCatalog');
const { presentationCatalog } = require('../lib/frostPresentation');

async function main() {
  const { registerPresentationTools } = await import(pathToFileURL(path.join(__dirname, '..',
    'integrations', 'openclaw', 'snfx-board-publisher', 'presentation.mjs')).href);
  const catalog = presentationCatalog(CATALOG.map(widget => widget.id));
  let active = true;
  let fetches = 0;
  let onFetch = () => {};
  const actor = {
    agentId: 'main',
    sessionKey: 'agent:main:fixture',
    assertInvocationCurrent() {
      if (!active) throw new Error('Invocation retired');
    },
  };
  function tool(context) {
    let present;
    registerPresentationTools({ registerTool(registration) {
      if (registration.create) {
        const candidate = registration.create(context);
        if (candidate.name === 'presentation_present_widget') present = candidate;
      }
    } }, {
      endpoint: 'https://fixture.invalid/api/frost/boards',
      token: 'fixture-only-presentation-token-0123456789',
      fetchImpl: async (url, init) => {
        assert.equal(url.pathname, '/api/frost/presentation/catalog');
        assert.equal(init.signal.aborted, false);
        fetches++;
        onFetch();
        return Response.json(catalog);
      },
    });
    return present;
  }
  const request = widgetId => ({ widgetId, behavior: ['open'] });
  const present = tool(actor);
  for (const widget of catalog.catalog) {
    const output = await present.execute('fixture-call', request(widget.id));
    assert.equal(output.details.status, 'requested');
    assert.equal(output.details.presentation.widgetId, widget.id);
  }
  assert.equal(fetches, catalog.catalog.length, 'One catalog read per widget request');

  const before = fetches;
  await assert.rejects(tool({ ...actor, assertInvocationCurrent: undefined })
    .execute('fixture-call', request('navigator')), /current native session invocation/);
  active = false;
  await assert.rejects(present.execute('fixture-call', request('navigator')), /Invocation retired/);
  assert.equal(fetches, before, 'Missing or retired authority must not read the catalog');

  active = true;
  onFetch = () => { active = false; };
  await assert.rejects(present.execute('fixture-call', request('navigator')), /Invocation retired/);
  onFetch = () => {};
  active = true;
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(present.execute('fixture-call', request('navigator'), abort.signal),
    { name: 'AbortError' });
  console.log('Widget presentation binding: catalog-wide requests and retired invocations pass');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
