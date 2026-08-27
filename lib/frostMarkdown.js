'use strict';

/**
 * Frost Markdown — a deliberately small, safe Markdown subset renderer.
 *
 * Boards arrive from an external producer (Microsoft Scout), so the HTML they
 * end up as is untrusted input. Rather than pull in a full Markdown parser plus
 * a sanitiser, this escapes the source FIRST and only ever emits tags it has
 * constructed itself. There is no path by which author-supplied markup reaches
 * the output, so it is safe by construction rather than by blocklist.
 *
 * Supported: headings, bold, italic, inline code, fenced/indented code blocks,
 * links (http/https/mailto only), images (http/https/same-site only), unordered
 * and ordered lists, blockquotes, horizontal rules, tables, paragraphs.
 *
 * Deliberately unsupported: raw HTML, reference links, footnotes.
 */

const MAX_INPUT = 256 * 1024; // 256KB of Markdown per board is already generous

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Only ever allow schemes that cannot execute script.
function safeUrl(url) {
  const raw = String(url || '').trim();
  if (/^(https?:|mailto:)/i.test(raw)) return raw;
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw; // same-site
  if (raw.startsWith('#')) return raw;
  return '';
}

// Images may only point at an image, never at a script-capable scheme.
// mailto: is valid for a link but meaningless for a src, so it is excluded here.
function safeImageUrl(url) {
  const raw = String(url || '').trim();
  if (/^https?:/i.test(raw)) return raw;
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw; // same-site
  return '';
}

// Inline formatting. Input is ALREADY html-escaped when this runs.
function inline(text) {
  let out = text;

  // Inline code first so its contents are not treated as markup.
  const codeSpans = [];
  out = out.replace(/`([^`]+)`/g, (_, code) => {
    codeSpans.push(code);
    return `\u0000CODE${codeSpans.length - 1}\u0000`;
  });

  // Images: ![alt](url "optional title") — MUST run before links, because the
  // link pattern would otherwise consume the [alt](url) part and strand the "!".
  // The URL allows one level of balanced parentheses, so a legitimate
  // ...Foo_(bar) link is not truncated at its first ")" — truncation left the
  // stray bracket in the output and, worse, handed safeUrl a mangled URL. The
  // two branches cannot match the same character, so this cannot backtrack
  // catastrophically.
  out = out.replace(/!\[([^\]]*)\]\(((?:[^()\s]|\([^()\s]*\))+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (match, alt, url, title) => {
    const src = safeImageUrl(url.replace(/&amp;/g, '&'));
    // A rejected scheme degrades to the alt text rather than emitting a broken tag.
    if (!src) return alt;
    // referrerpolicy: boards are private, so loading a remote image must not tell
    // that host which page it was viewed from.
    return `<img src="${escapeHtml(src)}" alt="${alt}"` +
      (title ? ` title="${title}"` : '') +
      ' loading="lazy" referrerpolicy="no-referrer" />';
  });

  // Links: [label](url) — url validated, label already escaped. Same balanced
  // parenthesis handling as images above.
  out = out.replace(/\[([^\]]*)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g, (match, label, url) => {
    const href = safeUrl(url.replace(/&amp;/g, '&'));
    if (!href) return label;
    return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer nofollow">${label}</a>`;
  });

  out = out
    .replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>');

  out = out.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => `<code>${codeSpans[Number(i)]}</code>`);
  return out;
}

function renderTableRow(line, cellTag) {
  const cells = line.trim().replace(/^\||\|$/g, '').split('|');
  return '<tr>' + cells.map(c => `<${cellTag}>${inline(c.trim())}</${cellTag}>`).join('') + '</tr>';
}

function isTableDivider(line) {
  // Deliberately not one regex. The obvious pattern for this
  // (/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/) nests a quantified
  // group containing \s*, which backtracks quadratically on a long run of
  // spaces or dashes — reachable from ingest, so a denial-of-service vector.
  // A character-class test plus a cheap content check is linear and equivalent.
  const t = line.trim();
  if (!t || t.length > 2000) return false;
  if (!/^[|\-:\s]+$/.test(t)) return false;
  return (t.match(/-/g) || []).length >= 2;
}

// The paragraph gatherer must stop on exactly the lines the fence branch
// claims, or a line matching one but not the other stalls the parser.
const FENCE_OPEN = /^\s*(`{3,}|~{3,})\s*([\w+-]*)\s*$/;

function render(markdown) {
  if (!markdown) return '';
  const src = String(markdown).slice(0, MAX_INPUT);
  // Escape everything up front — nothing downstream can reintroduce raw HTML.
  const lines = escapeHtml(src).replace(/\r\n?/g, '\n').split('\n');

  const out = [];
  let i = 0;
  let listType = null;

  const closeList = () => {
    if (listType) { out.push(`</${listType}>`); listType = null; }
  };

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fence = line.match(FENCE_OPEN);
    if (fence) {
      closeList();
      const marker = fence[1][0];
      const lang = fence[2] ? ` class="language-${fence[2]}"` : '';
      const buf = [];
      i++;
      while (i < lines.length && !new RegExp(`^\\s*[${marker}]{3,}\\s*$`).test(lines[i])) {
        buf.push(lines[i]); i++;
      }
      i++; // consume closing fence
      out.push(`<pre><code${lang}>${buf.join('\n')}</code></pre>`);
      continue;
    }

    // Blank line
    if (!line.trim()) { closeList(); i++; continue; }

    // Horizontal rule
    if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) {
      closeList(); out.push('<hr />'); i++; continue;
    }

    // Heading
    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.*)$/);
    if (heading) {
      closeList();
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2].trim())}</h${level}>`);
      i++; continue;
    }

    // Table — header row followed by a divider row
    if (line.includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
      closeList();
      const rows = [renderTableRow(line, 'th')];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(renderTableRow(lines[i], 'td')); i++;
      }
      out.push(`<table><thead>${rows[0]}</thead><tbody>${rows.slice(1).join('')}</tbody></table>`);
      continue;
    }

    // Blockquote
    if (/^\s*&gt;\s?/.test(line)) {
      closeList();
      const buf = [];
      while (i < lines.length && /^\s*&gt;\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^\s*&gt;\s?/, '')); i++;
      }
      out.push(`<blockquote>${render(unescapeForNested(buf.join('\n')))}</blockquote>`);
      continue;
    }

    // Lists
    const ul = line.match(/^\s*[-*+]\s+(.*)$/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ul || ol) {
      const wanted = ul ? 'ul' : 'ol';
      if (listType !== wanted) { closeList(); out.push(`<${wanted}>`); listType = wanted; }
      out.push(`<li>${inline((ul || ol)[1].trim())}</li>`);
      i++; continue;
    }

    // Indented code block
    if (/^ {4}\S/.test(line)) {
      closeList();
      const buf = [];
      while (i < lines.length && (/^ {4}/.test(lines[i]) || !lines[i].trim())) {
        buf.push(lines[i].slice(4)); i++;
      }
      out.push(`<pre><code>${buf.join('\n').replace(/\n+$/, '')}</code></pre>`);
      continue;
    }

    // Paragraph — gather until a blank line or a block-level construct
    closeList();
    const para = [];
    while (i < lines.length && lines[i].trim()
      && !/^\s{0,3}#{1,6}\s/.test(lines[i])
      && !/^\s*[-*+]\s+/.test(lines[i])
      && !/^\s*\d+[.)]\s+/.test(lines[i])
      && !/^\s*&gt;\s?/.test(lines[i])
      && !FENCE_OPEN.test(lines[i])
      && !/^\s*([-*_])\s*(\1\s*){2,}$/.test(lines[i])) {
      para.push(lines[i].trim()); i++;
    }
    if (para.length) {
      out.push(`<p>${inline(para.join('<br />'))}</p>`);
    } else {
      // Nothing consumed this pass. That means a stop condition above matched a
      // line that no block branch then claimed, so i would never advance and the
      // outer loop would spin forever on a single thread. Emit the line as its
      // own paragraph and move on; forward progress is not optional here.
      const stranded = lines[i].trim();
      if (stranded) out.push(`<p>${inline(stranded)}</p>`);
      i++;
    }
  }

  closeList();
  return out.join('\n');
}

// Blockquote bodies are re-rendered, so undo one layer of escaping first —
// render() will escape them again immediately.
function unescapeForNested(str) {
  return String(str)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

// Strip inline markdown down to readable text. Shared by excerpt() and the
// synopsis derivation, both of which want prose rather than markup.
function plainInline(str) {
  return String(str || '')
    .replace(/!\[[^\]]*\]\((?:[^()\s]|\([^()\s]*\))*\)/g, ' ')
    .replace(/\[([^\]]*)\]\((?:[^()\s]|\([^()\s]*\))*\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Derive a synopsis from a board body when the producer did not supply one.
//
// This only ever EXTRACTS — it counts list items and repeats their text. It
// never infers a status, because "is this red or amber" is a judgement the
// producer has to make and a guess here would be worse than a blank.
//
// Fenced code is removed first so a code sample full of "- " lines cannot be
// mistaken for the board's checklist.
function deriveSynopsis(markdown, { maxItems = 4, maxLen = 100 } = {}) {
  const body = String(markdown || '').replace(/```[\s\S]*?```/g, '\n');
  if (!body.trim()) return null;

  const items = [];
  let total = 0;
  for (const line of body.split(/\r?\n/)) {
    // Top-level list items only. An indented sub-point is detail, not headline
    // material, and including it makes the card read as an outline dump.
    const m = line.match(/^(?:[-*+]|\d+[.)])\s+(.*)$/);
    if (!m) continue;
    const text = plainInline(m[1])
      // Task-list checkboxes carry their state in the marker, which reads as
      // noise once the item is out of its list context.
      .replace(/^\[[ xX]\]\s*/, '')
      .trim();
    if (!text) continue;
    total += 1;
    if (items.length < maxItems) {
      items.push(text.length > maxLen ? text.slice(0, maxLen - 1).trimEnd() + '…' : text);
    }
  }

  // One bullet is not a list worth summarising; the summary already covers it.
  if (total < 2) return null;

  return {
    status: '',
    headline: total + (total === 1 ? ' item' : ' items'),
    items,
    // Flagged so the UI can present a derived synopsis with less authority than
    // one the producer actually asserted.
    derived: true,
    truncated: total > items.length,
  };
}

// Plain-text excerpt, used when a board arrives without an explicit summary.
function excerpt(markdown, max = 220) {
  const text = plainInline(
    String(markdown || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/^\s*#{1,6}\s+/gm, '')
      .replace(/[>|]/g, '')
  );
  return text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text;
}

module.exports = { render, excerpt, deriveSynopsis, escapeHtml, safeUrl };
