'use strict';

/**
 * Item 4: the Systems links move from settings.json into content.json.
 *
 * WHY THIS IS THE RISKY ONE
 *
 * The live settings.json is a BIND MOUNT on the NAS. It is not in git, not in
 * Postgres, and nobody writing this code can see what is in it. The repo's seed
 * is not evidence about the live file, and treating it as evidence is exactly
 * how a migration silently drops six real links.
 *
 * So the migration is written for a file it cannot inspect, and this file
 * asserts the properties that make that survivable rather than asserting "it
 * worked once on my data":
 *
 *   3. IDEMPOTENT. Running it twice must not duplicate or wipe. Asserted by
 *      running it twice and again a third time after an edit.
 *   4. IT DOES NOT ASSUME AN EMPTY SOURCE. Six links in, six links out.
 *   5. ICONS SURVIVE. They are a column of the source data and losing them is
 *      a silent loss the author only finds by looking at the page.
 *   6. IT SAYS WHAT IT DID. A migration whose failure mode is "nothing
 *      happened, quietly" is the one shape that must not ship, so every path --
 *      ran, skipped, and why -- is asserted to produce a distinct reason.
 *   7. settings.infraLinks IS NOT DELETED, and is still readable as a fallback.
 *      That is what makes a bad release recoverable by rolling the image back.
 *   8. PRIVACY DOES NOT CHANGE. Folding a private list into the public content
 *      document is the accident this section exists to prevent.
 *
 * WHAT THIS FILE CANNOT PROVE: that the migration behaves correctly against the
 * ACTUAL NAS settings.json, which is invisible from here and from CI. It proves
 * the shape of the thing, not the contents of a file it has never seen.
 */

const fs = require('fs');
const path = require('path');

const contentSections = require('../lib/contentSections');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

const SERVER_PATH = path.join(__dirname, '..', 'server.js');
const SERVER_SRC = fs.readFileSync(SERVER_PATH, 'utf8');

/**
 * Lift the shipped migration and read helper out of server.js.
 *
 * server.js listens on require and wants Postgres, so it cannot be imported.
 * Extracting is the compromise: the code exercised below is the code that
 * ships, with readJSON/writeJSON replaced by an in-memory disk so the effects
 * are observable and no real file is touched.
 */
function loadMigration(disk, logLines) {
  const src = SERVER_SRC;
  function slice(header) {
    const at = src.indexOf(header);
    if (at === -1) return null;
    let depth = 0;
    const open = src.indexOf('{', at);
    for (let j = open; j < src.length; j++) {
      if (src[j] === '{') depth++;
      else if (src[j] === '}') { depth--; if (depth === 0) return src.slice(at, j + 1); }
    }
    return null;
  }

  const parts = [
    slice('function infraMigrationLog('),
    slice('function migrateInfraLinksIntoContent('),
    slice('function readInfraLinks('),
  ];
  if (parts.some(p => p === null)) return null;

  const idMatch = src.match(/const INFRA_SECTION_ID = '([^']+)'/);
  if (!idMatch) return null;

  const body = `
    'use strict';
    const INFRA_SECTION_ID = ${JSON.stringify(idMatch[1])};
    let infraMigrationLogged = false;
    ${parts.join('\n')}
    return {
      INFRA_SECTION_ID,
      migrateInfraLinksIntoContent,
      readInfraLinks,
      resetLogged: () => { infraMigrationLogged = false; },
    };
  `;
  // eslint-disable-next-line no-new-func
  return new Function('readJSON', 'writeJSON', 'contentSections', 'console', body)(
    file => (disk[file] === undefined ? null : JSON.parse(JSON.stringify(disk[file]))),
    (file, data) => { disk[file] = JSON.parse(JSON.stringify(data)); },
    contentSections,
    { log: m => logLines.push(String(m)), warn: () => {}, error: () => {} },
  );
}

// A settings.json that looks like the live one is DESCRIBED to look: several
// real links, each with an emoji icon. Deliberately not the repo seed, so the
// assertions are about the migration and not about a file CI happens to ship.
function liveLikeSettings() {
  return {
    siteName: 'SNFX',
    infraLinks: [
      { name: 'Unraid', url: 'http://192.168.1.2', icon: '\ud83d\uddc4\ufe0f' },
      { name: 'Jellyfin', url: 'http://192.168.1.2:8096', icon: '\ud83c\udfac' },
      { name: 'Home Assistant', url: 'http://192.168.1.3:8123', icon: '\ud83c\udfe0' },
      { name: 'Pi-hole', url: 'http://192.168.1.4/admin', icon: '\ud83d\udee1\ufe0f' },
      { name: 'Grafana', url: 'http://192.168.1.5:3000', icon: '\ud83d\udcca' },
      { name: 'Proxmox', url: 'https://192.168.1.6:8006', icon: '\u2699\ufe0f' },
    ],
  };
}

function contentWithInfraSection() {
  return {
    hero: { title: 'Hero' },
    sections: [
      { id: 'about', label: 'About', template: 'about', title: 'About', body: 'Bio', sortOrder: 0 },
      { id: 'infra', label: 'Systems', template: 'builtin', authOnly: true, visible: true, sortOrder: 1 },
    ],
  };
}

(function main() {
  console.log('\n=== INFRA LINK MIGRATION ===\n');

  // 1. THE HARNESS IS REAL.
  console.log('1. the shipped migration was located');
  const probeDisk = {};
  const probeLog = [];
  const probe = loadMigration(probeDisk, probeLog);
  ok(probe !== null,
    'migrateInfraLinksIntoContent and readInfraLinks were extracted from server.js',
    'every assertion below is vacuous without them');
  if (!probe) { console.log(`\n${pass} passed, ${fail} failed`); process.exit(1); }
  ok(probe.INFRA_SECTION_ID === 'infra',
    "the section it targets is 'infra'", probe.INFRA_SECTION_ID);

  // 2. THE HAPPY PATH.
  console.log('\n2. it moves the data');
  const disk = { 'content.json': contentWithInfraSection(), 'settings.json': liveLikeSettings() };
  const log = [];
  const m = loadMigration(disk, log);

  const before = disk['content.json'].sections[1];
  ok(!('links' in before), 'the fixture starts with no links in content',
    'if this fires, section 3 would be testing the already-migrated path');

  const first = m.migrateInfraLinksIntoContent();
  ok(first.migrated === true, 'the first run migrates', JSON.stringify(first));
  ok(first.count === 6, 'and reports how many it moved', JSON.stringify(first));

  const after = disk['content.json'].sections[1];
  ok(Array.isArray(after.links) && after.links.length === 6,
    'six links landed in the infra section',
    JSON.stringify(after.links));
  ok(after.links[0].name === 'Unraid' && after.links[5].name === 'Proxmox',
    'in the order they were stored in',
    'reordering the Systems carousel silently would be its own small bug');

  // Siblings and the rest of the document are not collateral.
  ok(JSON.stringify(disk['content.json'].sections[0])
     === JSON.stringify(contentWithInfraSection().sections[0]),
    'the sibling section is untouched');
  ok(JSON.stringify(disk['content.json'].hero) === JSON.stringify({ title: 'Hero' }),
    'and so is the hero block');
  ok(after.authOnly === true && after.label === 'Systems' && after.sortOrder === 1,
    'and the infra section keeps its own fields',
    JSON.stringify(after));

  // 3. IDEMPOTENCE.
  console.log('\n3. running it again does nothing');
  const snapshot = JSON.stringify(disk['content.json']);
  const second = m.migrateInfraLinksIntoContent();
  ok(second.migrated === false, 'the second run does not migrate', JSON.stringify(second));
  ok(second.reason === 'already-migrated', 'and says why', JSON.stringify(second));
  ok(JSON.stringify(disk['content.json']) === snapshot,
    'and content.json is byte-identical',
    'a second run that duplicated or wiped is the failure mode this guards');
  ok(disk['content.json'].sections[1].links.length === 6,
    'still six links, not twelve');

  // And after a genuine edit, it must still not re-run and clobber the edit.
  disk['content.json'].sections[1].links = [
    { name: 'Only One', url: 'http://192.168.1.9', icon: '\u2b50' },
  ];
  const third = m.migrateInfraLinksIntoContent();
  ok(third.migrated === false, 'nor does it re-run after the author edits the list');
  ok(disk['content.json'].sections[1].links.length === 1
     && disk['content.json'].sections[1].links[0].name === 'Only One',
    'the edit survives -- settings.json does not reassert itself',
    'this is the one that would look like "my deletions keep coming back"');

  // An author who deletes every link must be able to make it stick. An empty
  // ARRAY is still `Array.isArray`, so the trigger does not fire.
  disk['content.json'].sections[1].links = [];
  const fourth = m.migrateInfraLinksIntoContent();
  ok(fourth.migrated === false && fourth.reason === 'already-migrated',
    'and an author who deletes every link keeps an empty list',
    'if an empty array re-triggered the migration, "delete all" would be impossible');
  ok(disk['content.json'].sections[1].links.length === 0, 'which stays empty');

  // 4. IT DOES NOT ASSUME AN EMPTY SOURCE.
  console.log('\n4. it reads the real source, not the repo seed');
  const seedish = {
    'content.json': contentWithInfraSection(),
    'settings.json': { infraLinks: [{ name: 'One', url: 'http://a.example', icon: '\ud83d\udd17' }] },
  };
  const seedLog = [];
  const seedM = loadMigration(seedish, seedLog);
  const seedRun = seedM.migrateInfraLinksIntoContent();
  ok(seedRun.migrated === true && seedRun.count === 1,
    'a single-link settings.json migrates that one link',
    JSON.stringify(seedRun));

  // 5. ICONS SURVIVE.
  console.log('\n5. icons ride along');
  const migrated = disk['content.json'];
  const fresh = { 'content.json': contentWithInfraSection(), 'settings.json': liveLikeSettings() };
  const freshM = loadMigration(fresh, []);
  freshM.migrateInfraLinksIntoContent();
  const movedLinks = fresh['content.json'].sections[1].links;
  const sourceLinks = liveLikeSettings().infraLinks;
  ok(movedLinks.every((l, i) => l.icon === sourceLinks[i].icon),
    'every icon is preserved exactly',
    `${JSON.stringify(movedLinks.map(l => l.icon))} vs `
    + `${JSON.stringify(sourceLinks.map(l => l.icon))}`);
  ok(movedLinks.every(l => l.icon && l.icon.length > 0),
    'and none of them ended up blank',
    'the assertion above would also pass if BOTH sides were empty');
  ok(movedLinks.every((l, i) => l.name === sourceLinks[i].name
                             && l.url === sourceLinks[i].url),
    'along with names and URLs');

  // 5b. THE EXACT ICONS THAT ARE IN PRODUCTION, AND THE ONE THAT USED TO BREAK.
  //
  // Read off the running instance. The icon clamp used to count UTF-16 units,
  // and all seven of these happen to fit -- so the live set alone would not
  // have caught the bug. The ZWJ sequence at the end is the case that did: it
  // is five UTF-16 units, so a four-unit clamp returned a LONE SURROGATE, which
  // is not valid UTF-8 and paints as a replacement character. Nothing in the
  // live data triggers it today; the admin typing one emoji would.
  console.log('\n5b. the icons actually stored in production, and a ZWJ sequence');

  const LIVE_ICONS = ['\u{1F4BE}', '\u{1F5A5}\uFE0F', '\u{1F3AC}', '\u{1F37F}',
                      '\u2795', '\u2795', '\u{1F916}'];
  const liveIconLinks = LIVE_ICONS.map((icon, i) => ({
    name: `Box ${i}`, url: `http://192.168.1.2:${8000 + i}`, icon,
  }));
  const liveIconOut = contentSections.sanitizeInfraLinks(liveIconLinks);
  LIVE_ICONS.forEach((icon, i) => {
    ok(liveIconOut[i].icon === icon,
      `live icon ${i} survives byte-for-byte: ${JSON.stringify(icon)}`,
      `stored ${JSON.stringify(liveIconOut[i].icon)}`);
  });

  const ZWJ = '\u{1F468}\u200D\u{1F4BB}';
  const zwjOut = contentSections.sanitizeInfraLinks(
    [{ name: 'Dev', url: 'http://192.168.1.2:9000', icon: ZWJ }]);
  ok(zwjOut[0].icon === ZWJ,
    'a ZWJ emoji is stored whole rather than cut into a lone surrogate',
    `stored ${JSON.stringify(zwjOut[0].icon)} -- a 4-unit clamp yields `
    + `${JSON.stringify(ZWJ.slice(0, 4))}`);
  ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(zwjOut[0].icon),
    'and the stored value contains no unpaired surrogate',
    'an unpaired surrogate is not representable in UTF-8 -- it reaches disk and renders as U+FFFD');

  // Anti-vacuous: the clamp must still clamp. Otherwise "return the input"
  // passes everything above.
  const longIcon = contentSections.sanitizeInfraLinks(
    [{ name: 'x', url: 'http://a.example', icon: '\u2795'.repeat(40) }]);
  ok(Array.from(longIcon[0].icon).length === contentSections.MAX_INFRA_ICON_CODE_POINTS,
    'a runaway icon is still clamped, in code points',
    `got ${Array.from(longIcon[0].icon).length}, `
    + `expected ${contentSections.MAX_INFRA_ICON_CODE_POINTS}`);

  // 6. IT SAYS WHAT IT DID.
  console.log('\n6. every path leaves a line in the log');
  const cases = [
    ['no-content', { 'settings.json': liveLikeSettings() }],
    ['no-section', {
      'content.json': { sections: [{ id: 'about', label: 'About' }] },
      'settings.json': liveLikeSettings(),
    }],
    ['already-migrated', {
      'content.json': (() => { const c = contentWithInfraSection(); c.sections[1].links = []; return c; })(),
      'settings.json': liveLikeSettings(),
    }],
    ['empty-source', { 'content.json': contentWithInfraSection(), 'settings.json': {} }],
  ];
  const reasons = new Set();
  cases.forEach(([expected, files]) => {
    const lines = [];
    const inst = loadMigration(files, lines);
    const result = inst.migrateInfraLinksIntoContent();
    reasons.add(result.reason);
    ok(result.migrated === false && result.reason === expected,
      `${expected}: reported as a skip with that reason`,
      JSON.stringify(result));
    ok(lines.length === 1, `${expected}: logged exactly one line`, JSON.stringify(lines));
    ok(/\[MIGRATE\] infraLinks:/.test(lines[0] || ''),
      `${expected}: the line is tagged so it can be grepped`, lines[0]);
    ok(/skipped/.test(lines[0] || '') && (lines[0] || '').length > 40,
      `${expected}: and says it skipped, with a reason a human can read`, lines[0]);
  });
  ok(reasons.size === 4,
    'the four skip reasons are distinct',
    'one catch-all reason would make the log useless for diagnosing a no-op');

  ok(log.length >= 1 && /moved 6 link\(s\)/.test(log[0]),
    'and the successful run said how many it moved, and from where',
    JSON.stringify(log));
  ok(/settings\.infraLinks is kept/.test(log[0] || ''),
    'and that the old key is deliberately kept',
    'so whoever reads the log knows the rollback is available');

  // Noise control: the read path calls the migration on every request, so an
  // unguarded log line would print thousands of times and train people to
  // ignore it.
  const noisy = { 'content.json': contentWithInfraSection(), 'settings.json': {} };
  const noisyLog = [];
  const noisyM = loadMigration(noisy, noisyLog);
  for (let i = 0; i < 50; i++) noisyM.migrateInfraLinksIntoContent();
  ok(noisyLog.length === 1,
    'fifty calls produce one line, not fifty',
    `got ${noisyLog.length}`);

  // 7. THE OLD KEY SURVIVES, AND STILL WORKS.
  console.log('\n7. settings.infraLinks is kept as a fallback for one release');
  ok(Array.isArray(fresh['settings.json'].infraLinks)
     && fresh['settings.json'].infraLinks.length === 6,
    'the migration does not delete settings.infraLinks',
    'deleting it makes a bad release recoverable only from a NAS backup');

  const fellBack = {
    'content.json': { sections: [{ id: 'about', label: 'About' }] },
    'settings.json': liveLikeSettings(),
  };
  const fbM = loadMigration(fellBack, []);
  const fb = fbM.readInfraLinks();
  ok(fb.source === 'settings',
    'with no infra section at all, the read falls back to settings.json',
    JSON.stringify(fb.source));
  ok(fb.links.length === 6,
    'and still serves all six links',
    'going blank here would look exactly like the data had been destroyed');

  const fromContent = freshM.readInfraLinks();
  ok(fromContent.source === 'content', 'once migrated, the read comes from content');
  ok(fromContent.links.length === 6, 'and returns the same six');

  // The migration must not CREATE a missing section: a section is a nav entry,
  // and inventing one during a data migration changes what visitors see.
  ok(fellBack['content.json'].sections.length === 1,
    'and a missing infra section is not invented by the migration',
    'a data migration must not add a nav entry to the public site');

  // 8. PRIVACY IS UNCHANGED BY THE MOVE.
  console.log('\n8. moving the storage does not change who can read it');
  ok(/app\.get\('\/api\/infra',\s*requireAuth/.test(SERVER_SRC),
    'GET /api/infra is still behind requireAuth after the move',
    'where the links are STORED must not change who may read them');
  ok(/readInfraLinks\(\)/.test(SERVER_SRC),
    'and it reads through the shared accessor');

  // The public content view must strip links even from a section the author
  // has un-ticked "Admin" on, so a mis-click cannot publish the LAN. Executed
  // rather than pattern-matched: a regex over the source can be satisfied by
  // the word "links" appearing anywhere, which proves nothing.
  const viewMatch = SERVER_SRC.match(/function publicContentView\([\s\S]*?\n\}/);
  ok(viewMatch !== null, 'publicContentView was located in server.js',
    'the assertions below would be vacuous');
  if (viewMatch) {
    // eslint-disable-next-line no-new-func
    const publicContentView = new Function(`${viewMatch[0]}; return publicContentView;`)();

    const privateDoc = {
      hero: { title: 'Hero' },
      sections: [
        { id: 'about', label: 'About', authOnly: false, body: 'Bio' },
        {
          id: 'infra', label: 'Systems', authOnly: true,
          links: [{ name: 'Unraid', url: 'http://192.168.1.2', icon: '\ud83d\uddc4\ufe0f' }],
        },
      ],
    };
    const hidden = publicContentView(privateDoc);
    ok(!hidden.sections.some(s => s.id === 'infra'),
      'an authOnly infra section is not in the anonymous view at all');
    ok(JSON.stringify(hidden).indexOf('192.168.1.2') === -1,
      'and no LAN address appears anywhere in the anonymous payload',
      JSON.stringify(hidden));

    // The important half: the same must hold when the section is PUBLIC. Auth
    // gating alone would mean one mis-clicked checkbox publishes the LAN.
    const misclicked = JSON.parse(JSON.stringify(privateDoc));
    misclicked.sections[1].authOnly = false;
    const leaked = publicContentView(misclicked);
    const infraOut = leaked.sections.find(s => s.id === 'infra');
    ok(infraOut !== undefined,
      'a non-authOnly infra section IS in the anonymous view',
      'otherwise the next assertion passes for the wrong reason');
    ok(!('links' in infraOut),
      'but its links are stripped anyway',
      'links are private regardless of the section flag -- a mis-click must not '
      + 'be able to publish the infrastructure list');
    ok(JSON.stringify(leaked).indexOf('192.168.1.2') === -1,
      'and again no LAN address survives into the payload',
      JSON.stringify(leaked));
    ok(infraOut.label === 'Systems' && infraOut.id === 'infra',
      'while the rest of the section is left intact',
      'stripping the whole section would change what visitors see');

    // And the source object must not be mutated -- it is the parsed document
    // that the authed branch also serves from.
    ok(Array.isArray(misclicked.sections[1].links)
       && misclicked.sections[1].links.length === 1,
      'and the stored document is not mutated by building the public view',
      'mutating it would strip the links from the AUTHED response too');
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
})();
