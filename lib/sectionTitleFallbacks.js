'use strict';

/**
 * The heading an author sees on the page when a section's stored title is empty.
 *
 * WHY THIS EXISTS
 *
 * Three builtin sections carry a literal heading in public/index.html:
 *
 *     <h2 class="section-title">Thoughts &amp; Insights</h2>
 *
 * app.js only overwrites it when the stored title has real text
 * (`hasRichText`), so an empty stored title means "leave the markup alone".
 * That guard exists to stop a heading VANISHING when content.json has not been
 * filled in -- and the repo seed ships `<p><br></p>` for exactly these three,
 * so the fallback is the normal case, not an edge case.
 *
 * The cost is that an author who CLEARS the Title box sees the old heading
 * still on the page. From where they are standing that is indistinguishable
 * from "my edit did not save". Empty is a meaningful state that renders as if
 * nothing happened.
 *
 * The fix is to say so in the editor. That needs the fallback string, and the
 * one thing not to do is retype it into admin.js: it already lives in the
 * markup and (once an author types it) in content.json, and a third copy that
 * nothing compares is how the three quietly drift apart. So it is READ from
 * the markup. index.html stays the single source, and the test asserts the
 * read found something -- a parse that silently returns {} would take the hint
 * with it and look exactly like a working feature with nothing to say.
 *
 * NOT every section has one. shop and contact paint their titles into an empty
 * <div> with no literal text behind it, so clearing those genuinely blanks the
 * heading and there is nothing to warn about. Their absence from this map is
 * the correct answer, not a parse failure -- which is why the test names the
 * ids it expects to be MISSING as well as the ones it expects to be present.
 */

const fs = require('fs');
const path = require('path');

const INDEX_HTML = path.join(__dirname, '..', 'public', 'index.html');

// Only the five XML/HTML predefined entities, and &amp; is decoded LAST.
// Decoding it first would turn `&amp;lt;` into `<` -- an escaped, harmless
// piece of text becoming a tag on the way to being escaped again by the
// caller. Order is the whole correctness argument here.
function decodeEntities(text) {
  return String(text)
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&apos;/gi, "'")
    .replace(/&amp;/gi, '&');
}

/**
 * Pull `{ sectionId: 'heading text' }` out of the page markup.
 *
 * Pure, so the test can feed it markup shapes that do not exist in the repo
 * yet -- a heading with an attribute, a heading with inline markup, a section
 * with no id -- without inventing files on disk.
 *
 * Splitting on `<section` is safe because the sections in index.html are flat
 * (asserted by the test, not assumed: a nested section would make the chunk
 * for the outer one stop early at the inner one's `</section>` and silently
 * drop a heading).
 */
function parseSectionTitleFallbacks(html) {
  const out = {};
  if (typeof html !== 'string' || !html) return out;

  const chunks = html.split(/<section\b/i).slice(1);
  for (const chunk of chunks) {
    const body = chunk.split(/<\/section>/i)[0];

    // The id must come from the opening tag, not from anywhere inside the
    // section -- `[^>]*` stops at the first `>`. Without that anchor a section
    // with no id would adopt the id of the first element inside it.
    const idMatch = body.match(/^[^>]*?\sid="([^"]+)"/i);
    if (!idMatch) continue;

    const titleMatch = body.match(
      /<h2[^>]*\bclass="[^"]*\bsection-title\b[^"]*"[^>]*>([\s\S]*?)<\/h2>/i
    );
    if (!titleMatch) continue;

    // Tags stripped, then entities decoded, because the result is plain text
    // for a hint line. The caller escapes it again on the way into the DOM, so
    // decoding here is not un-escaping -- it is normalising to the text the
    // visitor actually reads, which is what the author needs to recognise.
    const text = decodeEntities(titleMatch[1].replace(/<[^>]*>/g, '')).trim();
    if (text) out[idMatch[1]] = text;
  }
  return out;
}

let cached = null;

/**
 * The parsed map for the real index.html, read once.
 *
 * Cached because index.html cannot change without a rebuild, and this is
 * called on every authenticated /api/content. Returns {} if the file is
 * unreadable rather than throwing: this feeds a hint line in the editor, and
 * taking the whole content API down to explain a heading would be a poor
 * trade. The test is what stops {} from becoming the silent normal.
 */
function getSectionTitleFallbacks() {
  if (cached) return cached;
  try {
    cached = parseSectionTitleFallbacks(fs.readFileSync(INDEX_HTML, 'utf8'));
  } catch (err) {
    cached = {};
  }
  return cached;
}

function resetCache() {
  cached = null;
}

module.exports = {
  parseSectionTitleFallbacks,
  getSectionTitleFallbacks,
  decodeEntities,
  resetCache,
  INDEX_HTML,
};
