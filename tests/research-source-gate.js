'use strict';

const assert = require('node:assert/strict');
const { fetchedSourceUrl, researchAnswerViolation } = require('../lib/researchSourceGate');

const ask = 'What is the current Node.js LTS release? Search the web and cite the source URL.';
const url = 'https://nodejs.org/en/about/previous-releases';
const fetched = fetchedSourceUrl({ details: { status: 200, finalUrl: url, text: 'Node.js releases' } });
assert.equal(fetched, url);

assert.equal(fetchedSourceUrl({ content: [{ type: 'text', text: JSON.stringify({ status: 200, url, text: 'x' }) }] }), url);
assert.equal(fetchedSourceUrl({ details: { status: 404, finalUrl: url, text: 'x' } }), '', '404 is not a fetch');
assert.equal(fetchedSourceUrl({ details: { status: 200, finalUrl: url, text: ' ' } }), '', 'empty text is not a fetch');
assert.equal(fetchedSourceUrl({ details: { status: 200, finalUrl: 'http://nodejs.org/', text: 'x' } }), '', 'non-https');
assert.equal(fetchedSourceUrl({ details: { status: 200, finalUrl: 'https://localhost/', text: 'x' } }), '', 'local host');

assert.equal(researchAnswerViolation(ask, `LTS is 24.\nSource: ${url}`, [url]), '', 'success path');
assert.equal(researchAnswerViolation(ask, `LTS is 24.\nSource: ${url}/\n`, [url]), '', 'trailing slash and newline');
assert.equal(researchAnswerViolation(ask, `LTS is 24.\nSource: ${url}`, []), 'research_fetch_missing');
assert.equal(researchAnswerViolation(ask, 'LTS is 24.', [url]), 'research_source_line_invalid', 'missing Source');
assert.equal(researchAnswerViolation(ask, `Source: ${url}\nHope this helps.`, [url]), 'research_source_line_invalid', 'Source not last');
assert.equal(researchAnswerViolation(ask, `x\nSource: nodejs.org`, [url]), 'research_source_line_invalid', 'no scheme');
assert.equal(researchAnswerViolation(ask, `x\nSource: ${url} (docs)`, [url]), 'research_source_line_invalid', 'trailing text');
assert.equal(researchAnswerViolation(ask, 'x\nSource: https://example.com/other', [url]), 'research_source_not_fetched', 'search-only or invented URL');
assert.equal(researchAnswerViolation('Say hello', 'Hello', []), '', 'non-research turns are untouched');

console.log('research source gate: all checks passed');
