// A string-aware CSS comment stripper, shared by the tests that parse
// stylesheets.
//
// WHY THIS EXISTS, rather than `css.replace(/\/\*[^]*?\*\//g, '')`:
//
// tests/api-404.js once stripped block comments from server.js with exactly
// that naive regex. A `/*` inside a STRING LITERAL opened a comment the author
// never wrote, and the strip ran to the next real `*/` -- deleting 68% of the
// file and leaving 3 of 53 routes. Every source assertion then passed
// VACUOUSLY, because the text they searched for counter-examples in was gone.
// A green suite reported a correct server while checking almost none of it.
//
// The same regex was copy-pasted three times into tests/command-table-fit.js.
// CSS is not immune: `content: "/*"` is perfectly legal, and admin.css has 26
// `content:` declarations feeding the stacked-card `::before` labels. Today
// none of them contains `/*`, so the hazard is LATENT rather than live -- but
// it is one plausible label away, and the failure would be silent in exactly
// the way the server.js one was.
//
// This scanner tracks string state, so a comment marker inside a quoted string
// is copied through untouched. Comments are recognised first, so quotes inside
// a comment never open a string either.
//
// KNOWN LIMITATION, stated rather than hidden: an UNQUOTED url() containing a
// literal `/*` would still be mis-stripped. Quoting it is the fix, and
// admin.css has none today. Handling unquoted url() would mean tracking a
// third state for a case CSS authors are advised against anyway.

function stripCssComments(css) {
  const src = String(css);
  const n = src.length;
  let out = '';
  let i = 0;

  while (i < n) {
    const c = src[i];

    // A comment. Checked BEFORE the quote branch, so an apostrophe inside a
    // comment cannot open a phantom string.
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }

    // A string literal. Copied verbatim, including any comment markers.
    if (c === '"' || c === "'") {
      out += c;
      i++;
      while (i < n) {
        const ch = src[i];
        if (ch === '\\') {
          out += ch;
          if (i + 1 < n) out += src[i + 1];
          i += 2;
          continue;
        }
        out += ch;
        i++;
        if (ch === c) break;
        // A raw newline cannot appear in a CSS string. Treating it as a
        // terminator stops one stray apostrophe from swallowing the rest of
        // the stylesheet -- fail small rather than fail silent.
        if (ch === '\n') break;
      }
      continue;
    }

    out += c;
    i++;
  }

  return out;
}

module.exports = { stripCssComments };
