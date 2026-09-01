// A JavaScript comment stripper that knows where string literals begin and end.
//
// Shared deliberately. Two separate probes in this directory have now each
// reached independently for a regex-only stripper, and it destroyed the source
// both times:
//
//   * tests/canonical-host.js originally used /\/\*[\s\S]*?\*\//g. The `/*`
//     inside "https://*.google-analytics.com" -- a CSP wildcard host in the
//     helmet block of server.js -- read as a block-comment opener, so the match
//     ran to the next real `*/` about 1700 lines later and deleted
//     `app.use(session(` along with everything in between. The ordering
//     assertions then failed against a source file that was entirely correct.
//
//   * tests/api-404.js repeated the same mistake in its first draft, in the
//     opposite direction: the over-match removed 68% of server.js (124,606
//     chars -> 39,565) and left 3 of 53 /api route registrations standing. Its
//     source-order assertions were then computed over a mangled file and passed
//     *vacuously* -- the probe reported all green with the guard it exists to
//     check commented out.
//
// The second case is the dangerous one. A stripper that breaks loudly costs an
// afternoon; a stripper that breaks quietly turns a whole test file into
// decoration. Any string containing `/*` or `//` detonates a regex-only
// stripper, and URLs contain both. Only a scanner is safe here.
//
// Block comments collapse to a single space so that tokens either side do not
// weld together; line comments collapse to nothing, leaving their newline in
// place so line numbers derived from offsets stay meaningful.

function stripComments(src) {
  let out = '';
  for (let i = 0; i < src.length;) {
    const c = src[i];
    const next = src[i + 1];

    // String and template literals pass through untouched.
    if (c === '"' || c === "'" || c === '`') {
      out += c;
      for (i++; i < src.length;) {
        if (src[i] === '\\') { out += src[i] + (src[i + 1] || ''); i += 2; continue; }
        out += src[i];
        if (src[i] === c) { i++; break; }
        i++;
      }
      continue;
    }

    if (c === '/' && next === '*') {
      for (i += 2; i < src.length && !(src[i] === '*' && src[i + 1] === '/'); i++);
      i += 2;
      out += ' ';
      continue;
    }

    if (c === '/' && next === '/') {
      for (i += 2; i < src.length && src[i] !== '\n' && src[i] !== '\r'; i++);
      continue;
    }

    out += c;
    i++;
  }
  return out;
}

module.exports = { stripComments };
