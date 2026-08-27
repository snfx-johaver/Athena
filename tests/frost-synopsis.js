// Contract tests for the board synopsis — the at-a-glance block on an index card.
//
// Two separate concerns are covered:
//
//   1. normaliseSynopsis() validates what a producer SENDS. It is the boundary
//      between Scout and the cockpit's layout, so an unexpected value has to
//      become "absent" rather than something the page then has to cope with.
//
//   2. deriveSynopsis() extracts a fallback from a board body when nothing was
//      sent. Its contract is that it only ever COUNTS AND QUOTES — the moment it
//      starts inferring a status it is guessing, and a wrong "green" on a
//      dashboard is worse than a blank one.
//
// Run: node tests/frost-synopsis.js

const { normaliseSynopsis } = require('../lib/frostSynopsis');
const { deriveSynopsis } = require('../lib/frostMarkdown');

let pass = 0, fail = 0;
function eq(actual, expected, name) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}\n      expected ${e}\n      actual   ${a}`); }
}
function ok(cond, name) { eq(!!cond, true, name); }

console.log('\nsynopsis validation (producer input)\n' + '\u2500'.repeat(56));

// --- Status vocabulary -------------------------------------------------------
eq(normaliseSynopsis({ status: 'red' }).status, 'red', 'a canonical status passes through');
eq(normaliseSynopsis({ status: 'CRITICAL' }).status, 'red', 'aliases are case-insensitive');
eq(normaliseSynopsis({ status: '  P1  ' }).status, 'red', 'surrounding whitespace is ignored');
eq(normaliseSynopsis({ status: 'ok' }).status, 'green', '"ok" maps to green');
eq(normaliseSynopsis({ status: 'degraded' }).status, 'amber', '"degraded" maps to amber');

// An unknown status must not reach the DOM as an unstyled class name.
eq(normaliseSynopsis({ status: 'chartreuse', headline: 'x' }).status, '',
  'an unrecognised status is dropped, not passed through');
eq(normaliseSynopsis({ status: '<script>', headline: 'x' }).status, '',
  'a status that is markup is dropped by the whitelist');
eq(normaliseSynopsis({ status: 'chartreuse' }), null,
  'a synopsis whose only field is an invalid status is nothing at all');

// --- Emptiness ---------------------------------------------------------------
eq(normaliseSynopsis(null), null, 'null is not a synopsis');
eq(normaliseSynopsis('red'), null, 'a bare string is not a synopsis');
eq(normaliseSynopsis(42), null, 'a number is not a synopsis');
eq(normaliseSynopsis(['a', 'b']), null,
  'an array is rejected — items sent where the object belongs is a mistake');
eq(normaliseSynopsis({}), null, 'an empty object yields nothing');
eq(normaliseSynopsis({ headline: '   ' }), null, 'a whitespace-only headline yields nothing');
eq(normaliseSynopsis({ items: ['', '  '] }), null, 'a list of empty items yields nothing');

// --- Caps --------------------------------------------------------------------
// A producer must not be able to turn a summary card into a wall of text.
const longHead = normaliseSynopsis({ headline: 'x'.repeat(500) });
eq(longHead.headline.length, 60, 'headline is capped at 60 characters');

const manyItems = normaliseSynopsis({ items: Array.from({ length: 40 }, (_, i) => 'item ' + i) });
eq(manyItems.items.length, 5, 'items are capped at 5');
eq(manyItems.items[0], 'item 0', 'the first items are the ones kept');

const longItem = normaliseSynopsis({ items: ['y'.repeat(500)] });
eq(longItem.items[0].length, 100, 'each item is capped at 100 characters');

// --- Coercion and tidying ----------------------------------------------------
eq(normaliseSynopsis({ headline: 'a\n\n  b\tc' }).headline, 'a b c',
  'newlines and runs of whitespace collapse — the headline occupies one line');
eq(normaliseSynopsis({ items: ['  padded  '] }).items, ['padded'], 'items are trimmed');
eq(normaliseSynopsis({ items: [3, 'two'] }).items, ['3', 'two'],
  'a numeric item is coerced rather than silently lost');
eq(normaliseSynopsis({ items: [null, undefined, 'kept'] }).items, ['kept'],
  'null and undefined items are dropped');
eq(normaliseSynopsis({ items: 'not-an-array', headline: 'h' }).items, [],
  'a non-array items field yields no items rather than throwing');
eq(normaliseSynopsis({ metric: '12 drafts' }).headline, '12 drafts',
  '"metric" is accepted as an alias for headline');

// --- Provenance --------------------------------------------------------------
// The UI shows a derived synopsis with less authority, so the flag matters.
eq(normaliseSynopsis({ status: 'ok' }).derived, false,
  'a producer-supplied synopsis is never flagged as derived');
eq(normaliseSynopsis({ status: 'ok', derived: true }).derived, false,
  'a producer cannot claim derived=false/true itself — the flag is ours');

console.log('\nsynopsis derivation (fallback from body)\n' + '\u2500'.repeat(56));

// --- The LinkedIn draft queue case -------------------------------------------
const queue = deriveSynopsis([
  '## Draft queue',
  '',
  '- Why your CRM is lying to you',
  '- The three-call rule',
  '- Notes on pipeline hygiene',
  '- A fourth one',
  '- A fifth one',
].join('\n'));
eq(queue.headline, '5 items', 'the headline counts every top-level item, not just the shown ones');
eq(queue.items.length, 4, 'at most four items are quoted');
eq(queue.items[0], 'Why your CRM is lying to you', 'item text is quoted verbatim');
eq(queue.truncated, true, 'truncation is flagged when there are more items than shown');
eq(queue.derived, true, 'a derived synopsis is flagged as such');

// --- It must never invent a status -------------------------------------------
eq(deriveSynopsis('- all systems red\n- critical failure\n- P1 outage').status, '',
  'derivation never infers a status from the words in the body');

// --- What does not count as a list --------------------------------------------
eq(deriveSynopsis('Just a paragraph of prose.'), null, 'prose with no list yields nothing');
eq(deriveSynopsis('- only one bullet'), null,
  'a single bullet is not a list worth summarising');
eq(deriveSynopsis(''), null, 'an empty body yields nothing');
eq(deriveSynopsis(null), null, 'a null body yields nothing');

// A code sample full of "- " lines is not the board's checklist.
eq(deriveSynopsis(['```yaml', '- one', '- two', '- three', '```'].join('\n')), null,
  'list-looking lines inside fenced code are ignored');

// Sub-points are detail; including them makes the card an outline dump.
const nested = deriveSynopsis([
  '- Top one',
  '  - sub a',
  '  - sub b',
  '- Top two',
].join('\n'));
eq(nested.headline, '2 items', 'indented sub-points are not counted');
eq(nested.items, ['Top one', 'Top two'], 'only top-level items are quoted');

// --- Markdown inside items ----------------------------------------------------
eq(deriveSynopsis('- **bold** item\n- `code` item').items, ['bold item', 'code item'],
  'inline emphasis is stripped from quoted items');
eq(deriveSynopsis('- [A link](https://example.com)\n- plain').items, ['A link', 'plain'],
  'a link is reduced to its label');
eq(deriveSynopsis('- ![shot](https://example.com/a.png) caption\n- plain').items,
  ['caption', 'plain'], 'an image is dropped from the quoted item');
eq(deriveSynopsis('- [ ] unchecked\n- [x] checked').items, ['unchecked', 'checked'],
  'task-list checkboxes are stripped — the marker means nothing out of context');
eq(deriveSynopsis('1. first\n2. second\n3. third').headline, '3 items',
  'ordered lists count too');

const longBullet = deriveSynopsis('- ' + 'z'.repeat(400) + '\n- short');
eq(longBullet.items[0].length, 100, 'a long quoted item is truncated to 100 characters');
ok(longBullet.items[0].endsWith('\u2026'), 'truncated items are marked with an ellipsis');

// --- Derivation must stay cheap ----------------------------------------------
// It runs inline on the ingest request thread, same as render().
const flood = '- item\n'.repeat(20000);
const t0 = Date.now();
const floodResult = deriveSynopsis(flood);
const ms = Date.now() - t0;
eq(floodResult.items.length, 4, 'a 20k-item body still yields only four quoted items');
ok(ms < 500, `derivation of a 20k-item body is fast (${ms}ms)`);

console.log('\n' + '\u2500'.repeat(56));
console.log(`${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
