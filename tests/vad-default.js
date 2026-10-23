// The VAD Model field -- an empty box that is not actually empty.
//
// server.js serves `vadModel: int.localaiVadModel || 'silero-vad-ggml'`, so
// leaving the admin field blank does NOT disable voice activity detection: it
// runs silero-vad-ggml. The admin panel rendered that state as "(none)", which
// says the opposite of what is true, and offered no clue what VAD is or what a
// valid value looks like.
//
// The failure mode this file guards is drift, not a bug in today's code. The
// fallback now appears in three files -- the server that applies it, the HTML
// that names it in the empty option, and the admin JS that rebuilds that option
// after the model list loads. Change the server's default and two of them
// silently start lying. So every assertion below reads the SHIPPED default out
// of server.js and compares the other two to THAT, rather than to a constant
// typed here, which would just be a fourth copy to drift.
//
// The second trap is narrower and easy to miss: populateModelDropdowns() and
// setModelDropdownValues() REPLACE the select's innerHTML once a connection to
// LocalAI succeeds. A default written only into index.html is therefore visible
// exactly until the panel works properly, and then disappears. Both functions
// are executed here against a stub select, not merely read.
//
// Run: node tests/vad-default.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? ` -- ${detail}` : ''}`); }
}

console.log('\nVAD model default\n' + '\u2500'.repeat(52));

const SERVER_JS = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const ADMIN_JS = fs.readFileSync(path.join(ROOT, 'public/js/admin.js'), 'utf8');
const ADMIN_HTML = fs.readFileSync(path.join(ROOT, 'public/admin/index.html'), 'utf8');

// ---------------------------------------------------------------------------
// A. The one true default, read from the server
// ---------------------------------------------------------------------------
console.log('\n  the server default (server.js)');

const SERVER_DEFAULT = (/vadModel:\s*int\.localaiVadModel\s*\|\|\s*'([^']+)'/.exec(SERVER_JS) || [])[1];

// Anti-vacuous: if the lift fails, every comparison below compares undefined
// with undefined and the suite reports success while the UI lies.
ok(typeof SERVER_DEFAULT === 'string' && SERVER_DEFAULT.length > 0,
  'the VAD fallback was lifted out of server.js',
  'the expression moved or was renamed -- every assertion below would be vacuous');
console.log(`    (server default: ${SERVER_DEFAULT})`);

ok(SERVER_DEFAULT === 'silero-vad-ggml',
  'the documented default is still silero-vad-ggml',
  `server.js now falls back to '${SERVER_DEFAULT}' -- the hint text in index.html names the old one`);

// ---------------------------------------------------------------------------
// B. The markup -- the field explains itself before anything loads
// ---------------------------------------------------------------------------
console.log('\n  the field markup (public/admin/index.html)');

const FIELD = (/<div class="form-group">\s*<label for="int-localai-vad-model"[^]*?<\/div>/.exec(ADMIN_HTML) || [null])[0];
ok(typeof FIELD === 'string' && /int-localai-vad-model/.test(FIELD),
  'the VAD form-group was located in index.html');

if (FIELD && SERVER_DEFAULT) {
  ok(FIELD.includes(SERVER_DEFAULT),
    'the field names the server default somewhere in its markup',
    `the server falls back to '${SERVER_DEFAULT}' and the field never mentions it`);

  const emptyOption = (/<option value="">([^<]*)<\/option>/.exec(FIELD) || [])[1] || '';
  ok(emptyOption.includes(SERVER_DEFAULT),
    'the empty option names the default rather than saying nothing',
    `the blank state reads '${emptyOption}' -- blank does not mean off, it means ${SERVER_DEFAULT}`);
  ok(!/\(none\)/.test(emptyOption),
    'the empty option no longer reads "(none)"',
    '"(none)" states the opposite of what the server does with a blank value');

  ok(/class="form-hint"/.test(FIELD),
    'the field carries a hint, styled like the other hints in the panel',
    'a bare label leaves the user to guess what VAD is');

  const hint = (/<small class="form-hint">([^]*?)<\/small>/.exec(FIELD) || [])[1] || '';
  const text = hint.replace(/<[^>]+>/g, ' ').toLowerCase();
  ok(/speech/.test(text) && /(start|stop|end)/.test(text),
    'the hint explains that VAD detects when speech starts and stops',
    `the hint does not say what the feature does: "${hint.trim()}"`);
  ok(hint.length < 400,
    'the hint stays short, like its neighbours',
    `${hint.length} characters is a paragraph, not a hint`);
}

// The neighbouring model fields are deliberately left alone: they have no
// server-side fallback worth surfacing, and changing them was not asked for.
{
  const others = ['int-localai-chat-model', 'int-localai-whisper-model', 'int-localai-tts-model'];
  const present = others.filter(id => ADMIN_HTML.includes(id));
  ok(present.length === others.length,
    'the neighbouring model selects are still present (no collateral damage)',
    `missing: ${others.filter(id => !ADMIN_HTML.includes(id)).join(', ')}`);
}

// ---------------------------------------------------------------------------
// C. The default survives a successful connection, EXECUTED
//
// This is the part that reading source cannot prove. Both functions rewrite
// innerHTML; if either forgets the default, the hint in the HTML is replaced by
// "(none)" the moment the model list arrives.
// ---------------------------------------------------------------------------
console.log('\n  the dropdown rebuild, executed (public/js/admin.js)');

function lift(re, label) {
  const hit = re.exec(ADMIN_JS);
  ok(hit !== null, `${label} was lifted out of admin.js`,
    'renamed or reindented -- the assertions that use it would be vacuous');
  return hit ? hit[0] : null;
}

const FIELDS_SRC = lift(/^  const MODEL_FIELDS = \[[^]*?^  \];$/m, 'MODEL_FIELDS');
const LEGACY_SRC = lift(/^  const FROST_LEGACY_KEYS = \[[^]*?^  \];$/m, 'FROST_LEGACY_KEYS');
const VAD_CONST_SRC = lift(/^  const VAD_DEFAULT_MODEL = '[^']*';$/m, 'VAD_DEFAULT_MODEL');
const EMPTY_SRC = lift(/^  function modelEmptyOption\(field\)[^]*?^  \}$/m, 'modelEmptyOption');
const POPULATE_SRC = lift(/^  function populateModelDropdowns\(models, savedData\)[^]*?^  \}$/m, 'populateModelDropdowns');
const SETVALUES_SRC = lift(/^  function setModelDropdownValues\(savedData\)[^]*?^  \}$/m, 'setModelDropdownValues');
const ESCAPE_SRC = lift(/^  function escapeHtml\(str\)[^]*?^  \}$/m, 'escapeHtml');

// The client constant must equal the server's. This is the drift assertion.
if (VAD_CONST_SRC && SERVER_DEFAULT) {
  const clientDefault = (/'([^']*)'/.exec(VAD_CONST_SRC) || [])[1];
  ok(clientDefault === SERVER_DEFAULT,
    'the admin JS default matches the server default exactly',
    `admin.js says '${clientDefault}', server.js falls back to '${SERVER_DEFAULT}'`);
}

const READY = FIELDS_SRC && LEGACY_SRC && VAD_CONST_SRC && EMPTY_SRC && POPULATE_SRC && SETVALUES_SRC && ESCAPE_SRC;

if (READY) {
  // A select stub that records what it is given. Only the VAD field and one
  // neighbour exist, so the "other fields are unaffected" claim is testable.
  function dropdownSandbox() {
    const selects = {};
    for (const id of ['int-localai-vad-model', 'int-localai-chat-model']) {
      selects[id] = {
        id, innerHTML: '', value: '',
        querySelector(sel) {
          const want = (/option\[value="([^"]*)"\]/.exec(sel) || [])[1];
          return this.innerHTML.includes(`value="${want}"`) ? {} : null;
        },
      };
    }
    const sandbox = {
      frostNativeMode: false,
      CSS: { escape: (s) => String(s) },
      document: {
        getElementById: (id) => selects[id] || null,
        createElement: () => {
          let text = '';
          return {
            set textContent(v) { text = String(v); },
            get innerHTML() {
              return text.replace(/&/g, '&amp;').replace(/</g, '&lt;')
                .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
            },
          };
        },
      },
    };
    vm.createContext(sandbox);
    vm.runInContext([LEGACY_SRC, VAD_CONST_SRC, FIELDS_SRC, EMPTY_SRC, ESCAPE_SRC,
      POPULATE_SRC, SETVALUES_SRC].join('\n'), sandbox);
    sandbox.selects = selects;
    return sandbox;
  }

  {
    const box = dropdownSandbox();
    box.frostNativeMode = true;
    box.populateModelDropdowns(['silero-vad-ggml'], { localaiChatModel: 'retired-chat' });
    ok(/silero-vad-ggml/.test(box.selects['int-localai-vad-model'].innerHTML),
      'native mode still populates the active VAD speech configuration');
    ok(box.selects['int-localai-chat-model'].innerHTML === '',
      'native mode does not load retired Direct chat model options');
  }

  // The connected path: a real model list arrives and the select is rebuilt.
  {
    const box = dropdownSandbox();
    box.populateModelDropdowns(['silero-vad-ggml', 'some-other-vad'], {});
    const vad = box.selects['int-localai-vad-model'].innerHTML;

    ok(/some-other-vad/.test(vad),
      'the models were rendered into the select (positive control)',
      'nothing rendered -- the assertions below would be vacuous');
    ok(vad.includes(SERVER_DEFAULT),
      'the rebuilt VAD select still names the default in its empty option',
      'connecting to LocalAI would otherwise wipe the hint the user just read');
    ok(!/>\(none\)</.test(vad),
      'the rebuilt VAD select does not fall back to "(none)"',
      'this is the trap: the HTML default is replaced as soon as the panel works');

    // The default is specific to the field that has one. Blank on the chat
    // model still means blank.
    const chat = box.selects['int-localai-chat-model'].innerHTML;
    ok(/>\(none\)</.test(chat),
      'a field with no server-side default still reads "(none)"',
      'the default must not be sprayed across every model dropdown');
  }

  // Saved-value path: a model that is not in the list gets injected alongside
  // the empty option -- which must also carry the default.
  {
    const box = dropdownSandbox();
    box.setModelDropdownValues({ localaiVadModel: 'custom-vad-model' });
    const vad = box.selects['int-localai-vad-model'].innerHTML;
    ok(/custom-vad-model/.test(vad) && /selected/.test(vad),
      'a saved model missing from the list is added and selected (positive control)');
    ok(vad.includes(SERVER_DEFAULT),
      'that path names the default in its empty option too',
      'the second innerHTML rewrite is easy to miss and reintroduces "(none)"');
  }

  // Selecting an existing option must not rewrite the markup at all.
  {
    const box = dropdownSandbox();
    box.populateModelDropdowns(['silero-vad-ggml'], {});
    const before = box.selects['int-localai-vad-model'].innerHTML;
    box.setModelDropdownValues({ localaiVadModel: 'silero-vad-ggml' });
    const after = box.selects['int-localai-vad-model'].innerHTML;
    ok(before === after && box.selects['int-localai-vad-model'].value === 'silero-vad-ggml',
      'selecting a model already in the list selects it without rebuilding the options',
      'rebuilding here would drop the rest of the model list');
  }

  // A hostile model name must not become markup.
  {
    const box = dropdownSandbox();
    box.populateModelDropdowns(['<img src=x onerror=alert(1)>'], {});
    ok(!/<img src=x/.test(box.selects['int-localai-vad-model'].innerHTML),
      'model names are escaped before they reach the option list',
      'the list comes from a remote LocalAI instance, so it is not trusted input');
  }
}

// ---------------------------------------------------------------------------
// D. Cache busting
// ---------------------------------------------------------------------------
console.log('\n  cache busting (public/admin/index.html)');

const adminJs = /\/js\/admin\.js\?v=(\d+)/.exec(ADMIN_HTML);
ok(adminJs && Number(adminJs[1]) >= 33,
  'admin.js is referenced at v=33 or later',
  `this change edits admin.js; a cached copy still writes "(none)" (found v=${adminJs && adminJs[1]})`);

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
