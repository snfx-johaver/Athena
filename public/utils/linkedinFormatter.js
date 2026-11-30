/*
 * LinkedIn formatter adapter for Athena.
 *
 * Core Unicode export logic is adapted from Mark Russinovich's
 * LinkedIn Post Formatter: https://github.com/markrussinovich/LinkedIn-Formatter
 * Licensed under the MIT License. See THIRD_PARTY_NOTICES.md.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.linkedinFormatter = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var LINKEDIN_POST_CHARACTER_LIMIT = 3000;
  var LINKEDIN_POST_WARNING_THRESHOLD = 2800;
  var DEFAULT_EXCERPT_LENGTH = 200;
  var HORIZONTAL_RULE_TEXT = '────────';
  var INDENT_TEXT = '\u00A0\u00A0\u00A0\u00A0\u00A0\u00A0';
  var LINKEDIN_TOKEN_PATTERN = /(https?:\/\/[^\s]+|[#@][A-Za-z0-9_][A-Za-z0-9_.-]*)/gu;
  var EMOJI_PATTERN = /[\p{Emoji_Presentation}\p{Extended_Pictographic}]/u;
  var COMBINING_MARK_PATTERN = /\p{Mark}/u;
  var VARIANT_RANGES = {
    bold: { upper: 0x1d5d4, lower: 0x1d5ee, digit: 0x1d7ec },
    italic: { upper: 0x1d608, lower: 0x1d622 },
    boldItalic: { upper: 0x1d63c, lower: 0x1d656, digit: 0x1d7ec },
    monospace: { upper: 0x1d670, lower: 0x1d68a, digit: 0x1d7f6 },
  };

  // URLs and #/@ tokens are deliberately left alone: LinkedIn only linkifies
  // them while they are literal ASCII, so styling them would silently turn a
  // working link or hashtag into inert decoration. Every transform that rewrites
  // post text runs through here so that exemption cannot be forgotten by one of
  // them.
  function mapOutsideTokens(text, transform) {
    var source = String(text || '');
    var result = '';
    var lastIndex = 0;
    for (var match of source.matchAll(LINKEDIN_TOKEN_PATTERN)) {
      var index = match.index || 0;
      result += transform(source.slice(lastIndex, index));
      result += match[0];
      lastIndex = index + match[0].length;
    }
    return result + transform(source.slice(lastIndex));
  }

  function countLinkedInTokens(text) {
    return (String(text || '').match(LINKEDIN_TOKEN_PATTERN) || []).length;
  }

  function styleText(text, options) {
    if (!text) return '';
    var styleOptions = options || {};
    return mapOutsideTokens(text, function (segment) {
      return styleSegment(segment, styleOptions);
    });
  }

  function styleSegment(text, options) {
    var variant = getVariant(options);
    var mapped = variant ? Array.from(text).map(function (character) {
      return mapAsciiCharacter(character, variant);
    }).join('') : text;
    if (options.underline) mapped = applyCombiningMark(mapped, '\u0332');
    return options.strike ? applyCombiningMark(mapped, '\u0336') : mapped;
  }

  function applyCombiningMark(text, mark) {
    return Array.from(text).map(function (character) {
      return character.trim() && !EMOJI_PATTERN.test(character) && !COMBINING_MARK_PATTERN.test(character)
        ? character + mark
        : character;
    }).join('');
  }

  function getVariant(options) {
    if (options.code) return 'monospace';
    if (options.bold && options.italic) return 'boldItalic';
    if (options.bold) return 'bold';
    if (options.italic) return 'italic';
    return null;
  }

  function mapAsciiCharacter(character, variant) {
    var codePoint = character.codePointAt(0);
    if (codePoint === undefined) return character;
    var ranges = VARIANT_RANGES[variant];
    if (codePoint >= 65 && codePoint <= 90) return String.fromCodePoint(ranges.upper + codePoint - 65);
    if (codePoint >= 97 && codePoint <= 122) return String.fromCodePoint(ranges.lower + codePoint - 97);
    if (codePoint >= 48 && codePoint <= 57 && Object.prototype.hasOwnProperty.call(ranges, 'digit')) {
      return String.fromCodePoint(ranges.digit + codePoint - 48);
    }
    return character;
  }

  function exportLinkedInText(documentNode) {
    if (!documentNode) return '';
    var blocks = documentNode.type === 'doc' ? (documentNode.content || []) : [documentNode];
    return trimPlainWhitespace(renderBlocks(blocks));
  }

  function countLinkedInCharacters(text) {
    return Array.from(String(text || '').normalize('NFC')).length;
  }

  function getLinkedInCharacterStatus(text) {
    var count = typeof text === 'number' ? text : countLinkedInCharacters(text);
    if (count > LINKEDIN_POST_CHARACTER_LIMIT) return 'over';
    if (count >= LINKEDIN_POST_WARNING_THRESHOLD) return 'warning';
    return 'normal';
  }

  function getLinkedInCharacterSummary(text) {
    var count = countLinkedInCharacters(text);
    return {
      count: count,
      limit: LINKEDIN_POST_CHARACTER_LIMIT,
      remaining: LINKEDIN_POST_CHARACTER_LIMIT - count,
      status: getLinkedInCharacterStatus(count),
    };
  }

  function renderBlocks(nodes) {
    var renderedBlocks = (nodes || []).map(function (node) {
      return { node: node, text: renderBlock(node) };
    }).filter(function (block) {
      return block.text.length > 0;
    });
    return renderedBlocks.reduce(function (output, block, index) {
      if (index === 0) return block.text;
      var previous = renderedBlocks[index - 1];
      return output + getBlockSeparator(previous.node, block.node) + block.text;
    }, '');
  }

  function getBlockSeparator(previous, current) {
    if (previous.type === 'horizontalRule' || current.type === 'horizontalRule') return '\n';
    if (previous.type === 'heading' && (current.type === 'bulletList' || current.type === 'orderedList')) return '\n';
    return '\n\n';
  }

  function trimPlainWhitespace(text) {
    return String(text || '').replace(/^[ \t\r\n\f\v]+|[ \t\r\n\f\v]+$/g, '');
  }

  function renderBlock(node) {
    switch (node.type) {
      case 'doc':
        return renderBlocks(node.content || []);
      case 'paragraph':
        return renderInline(node.content || []);
      case 'heading':
        return renderInline(node.content || [], [{ type: 'bold' }]);
      case 'blockquote':
        return renderBlockquote(node);
      case 'horizontalRule':
        return HORIZONTAL_RULE_TEXT;
      case 'bulletList':
        return renderList(node, 'bullet');
      case 'orderedList':
        return renderList(node, 'ordered');
      case 'listItem':
        return renderListItemLines(node).join('\n');
      case 'text':
        return renderTextNode(node);
      case 'hardBreak':
        return '\n';
      default:
        return node.content ? renderBlocks(node.content) : '';
    }
  }

  function renderInline(nodes, inheritedMarks) {
    inheritedMarks = inheritedMarks || [];
    return (nodes || []).map(function (node) {
      return renderInlineNode(node, inheritedMarks);
    }).join('');
  }

  function renderInlineNode(node, inheritedMarks) {
    if (node.type === 'text') return renderTextNode(node, inheritedMarks);
    if (node.type === 'hardBreak') return '\n';
    return node.content ? renderInline(node.content, inheritedMarks) : '';
  }

  function renderTextNode(node, inheritedMarks) {
    var text = node.text || '';
    var marks = (inheritedMarks || []).concat(node.marks || []);
    var href = getLinkHref(marks);
    var styledText = styleText(text, getStyleOptions(marks));
    if (!href) return styledText;
    if (text.trim() === href) return href;
    return styledText + ' (' + href + ')';
  }

  function renderBlockquote(node) {
    return renderBlocks(node.content || []).split('\n').map(function (line) {
      return line.trim() ? INDENT_TEXT + line : '';
    }).join('\n');
  }

  function renderList(node, kind, depth) {
    depth = depth || 0;
    var orderedIndex = getOrderedStart(node);
    var lines = [];
    var indent = INDENT_TEXT.repeat(depth);
    for (var item of node.content || []) {
      if (item.type !== 'listItem') continue;
      var itemLines = renderListItemLines(item, depth);
      var firstLine = itemLines.shift() || '';
      var prefix = kind === 'bullet' ? indent + '• ' : indent + orderedIndex + '. ';
      lines.push((prefix + firstLine).trimEnd());
      lines.push.apply(lines, itemLines);
      orderedIndex += 1;
    }
    return lines.join('\n');
  }

  function renderListItemLines(node, depth) {
    depth = depth || 0;
    var leadParts = [];
    var extraLines = [];
    for (var child of node.content || []) {
      if (child.type === 'paragraph' || child.type === 'heading') {
        var inlineText = renderInline(child.content || []).trim();
        if (inlineText) leadParts.push(inlineText);
      } else if (child.type === 'bulletList') {
        extraLines.push.apply(extraLines, renderList(child, 'bullet', depth + 1).split('\n').filter(Boolean));
      } else if (child.type === 'orderedList') {
        extraLines.push.apply(extraLines, renderList(child, 'ordered', depth + 1).split('\n').filter(Boolean));
      } else {
        var blockText = renderBlock(child).trim();
        if (blockText) leadParts.push(blockText);
      }
    }
    return [leadParts.join(' ')].concat(extraLines).filter(function (line) {
      return line.length > 0;
    });
  }

  function getStyleOptions(marks) {
    marks = marks || [];
    return {
      bold: marks.some(function (mark) { return mark.type === 'bold'; }),
      italic: marks.some(function (mark) { return mark.type === 'italic'; }),
      code: marks.some(function (mark) { return mark.type === 'code'; }),
      strike: marks.some(function (mark) { return mark.type === 'strike'; }),
      underline: marks.some(function (mark) { return mark.type === 'underline'; }),
    };
  }

  function getLinkHref(marks) {
    var link = (marks || []).find(function (mark) { return mark.type === 'link'; });
    var href = link && link.attrs && link.attrs.href;
    return typeof href === 'string' && href.trim() ? href.trim() : null;
  }

  function getOrderedStart(node) {
    var start = node.attrs && node.attrs.start;
    return typeof start === 'number' && Number.isFinite(start) ? start : 1;
  }

  function createEditor(target, options) {
    if (typeof document === 'undefined') {
      throw new Error('linkedinFormatter.createEditor requires a browser document');
    }
    options = options || {};
    var container = typeof target === 'string' ? document.querySelector(target) : target;
    if (!container) throw new Error('Editor container not found');

    container.innerHTML = '';
    container.classList.add('linkedin-formatter-host');

    var shell = document.createElement('div');
    shell.className = 'linkedin-formatter';

    var toolbar = document.createElement('div');
    toolbar.className = 'linkedin-formatter-toolbar';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', 'LinkedIn text formatting tools');

    var editorRoot = document.createElement('div');
    editorRoot.className = 'linkedin-formatter-editor';
    editorRoot.contentEditable = 'true';
    editorRoot.setAttribute('role', 'textbox');
    editorRoot.setAttribute('aria-label', options.ariaLabel || 'LinkedIn post content');
    editorRoot.setAttribute('data-placeholder', options.placeholder || 'Write your LinkedIn post...');
    editorRoot.spellcheck = true;

    addToolbarButton(toolbar, 'B', 'Bold', function () { exec('bold'); });
    addToolbarButton(toolbar, 'I', 'Italic', function () { exec('italic'); });
    addToolbarButton(toolbar, 'U', 'Underline', function () { exec('underline'); });
    addToolbarButton(toolbar, 'S', 'Strikethrough', function () { exec('strikeThrough'); });
    addToolbarButton(toolbar, '•', 'Bullet list', function () { exec('insertUnorderedList'); });
    addToolbarButton(toolbar, '1.', 'Numbered list', function () { exec('insertOrderedList'); });
    addToolbarButton(toolbar, 'H', 'Heading', function () { exec('formatBlock', 'h2'); });
    addToolbarButton(toolbar, '“”', 'Quote', function () { exec('formatBlock', 'blockquote'); });
    addToolbarButton(toolbar, '—', 'Divider', function () { exec('insertHorizontalRule'); });
    addToolbarButton(toolbar, '↗', 'Link', function () {
      var selection = window.getSelection && window.getSelection().toString();
      var url = window.prompt('Link URL', selection && /^https?:\/\//i.test(selection) ? selection : 'https://');
      var safeUrl = sanitizeLinkUrl(url);
      if (safeUrl) exec('createLink', safeUrl);
    });
    addToolbarButton(toolbar, 'Tx', 'Clear formatting', function () { exec('removeFormat'); });

    shell.appendChild(toolbar);
    shell.appendChild(editorRoot);
    container.appendChild(shell);

    var api = {
      root: editorRoot,
      toolbar: toolbar,
      setText: setText,
      setHTML: setHTML,
      getDocument: function () { return domToEditorDocument(editorRoot); },
      exportPlainText: function () { return normalizeForLinkedIn(exportLinkedInText(domToEditorDocument(editorRoot))); },
      getText: function () { return this.exportPlainText(); },
      focus: function () { editorRoot.focus(); },
      destroy: function () { container.innerHTML = ''; },
    };

    editorRoot.addEventListener('input', notifyChange);
    editorRoot.addEventListener('paste', function () { window.setTimeout(notifyChange, 0); });
    editorRoot.addEventListener('keyup', notifyChange);
    editorRoot.addEventListener('mouseup', notifyChange);

    if (options.initialContent) setText(normalizeForLinkedIn(options.initialContent));
    notifyChange();
    return api;

    function exec(command, value) {
      editorRoot.focus();
      document.execCommand(command, false, value || null);
      notifyChange();
    }

    function setText(text) {
      editorRoot.innerHTML = plainTextToHtml(normalizeForLinkedIn(text));
      notifyChange();
    }

    function setHTML(html) {
      setText(normalizeForLinkedIn(html));
    }

    function notifyChange() {
      var text = api.exportPlainText();
      updatePreview(options.preview, text);
      updateCounter(options.counter, text);
      if (options.copyButton) wireCopyButton(options.copyButton, api);
      if (typeof options.onChange === 'function') options.onChange(text, api);
    }
  }

  function addToolbarButton(toolbar, label, title, onClick) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'linkedin-formatter-tool';
    button.textContent = label;
    button.title = title;
    button.setAttribute('aria-label', title);
    button.addEventListener('click', function (event) {
      event.preventDefault();
      onClick();
    });
    toolbar.appendChild(button);
    return button;
  }

  function sanitizeLinkUrl(url) {
    var value = String(url || '').trim();
    if (!value) return '';
    try {
      var parsed = new URL(value, window.location && window.location.origin ? window.location.origin : undefined);
      var protocol = parsed.protocol.toLowerCase();
      return protocol === 'https:' || protocol === 'http:' || protocol === 'mailto:' ? parsed.href : '';
    } catch {
      return '';
    }
  }

  function domToEditorDocument(rootNode) {
    var content = [];
    var nodes = Array.from(rootNode.childNodes || []);
    var inlineBuffer = [];

    nodes.forEach(function (node) {
      if (isWhitespaceText(node)) return;
      var block = domBlockToEditorNode(node, []);
      if (Array.isArray(block)) {
        inlineBuffer = inlineBuffer.concat(block);
      } else if (block) {
        if (inlineBuffer.length) {
          content.push({ type: 'paragraph', content: inlineBuffer });
          inlineBuffer = [];
        }
        content.push(block);
      }
    });

    if (inlineBuffer.length) content.push({ type: 'paragraph', content: inlineBuffer });
    return { type: 'doc', content: content };
  }

  function domBlockToEditorNode(node, marks) {
    if (node.nodeType === 3) return textToInlineNodes(node.nodeValue || '', marks);
    if (node.nodeType !== 1) return null;
    var tag = node.tagName.toLowerCase();
    if (tag === 'br') return [{ type: 'hardBreak' }];
    if (tag === 'hr') return { type: 'horizontalRule' };
    if (tag === 'ul' || tag === 'ol') return listToEditorNode(node, tag === 'ul' ? 'bulletList' : 'orderedList');
    if (tag === 'blockquote') return { type: 'blockquote', content: elementChildrenToBlocks(node, marks) };
    if (/^h[1-6]$/.test(tag)) return { type: 'heading', attrs: { level: Number(tag.slice(1)) }, content: elementChildrenToInline(node, marks) };
    if (tag === 'p' || tag === 'div') {
      var blocks = elementChildrenToBlocks(node, marks);
      if (blocks.length === 1 && blocks[0].type === 'paragraph') return blocks[0];
      if (blocks.length > 1) return { type: 'doc', content: blocks };
      return { type: 'paragraph', content: elementChildrenToInline(node, marks) };
    }
    return elementChildrenToInline(node, extendMarksForElement(node, marks));
  }

  function listToEditorNode(listNode, type) {
    var items = Array.from(listNode.children || []).filter(function (child) {
      return child.tagName && child.tagName.toLowerCase() === 'li';
    }).map(function (item) {
      var itemContent = [];
      var inline = [];
      Array.from(item.childNodes || []).forEach(function (child) {
        if (child.nodeType === 1 && /^(ul|ol)$/i.test(child.tagName)) {
          if (inline.length) {
            itemContent.push({ type: 'paragraph', content: inline });
            inline = [];
          }
          itemContent.push(listToEditorNode(child, child.tagName.toLowerCase() === 'ul' ? 'bulletList' : 'orderedList'));
        } else {
          inline = inline.concat(domInlineToEditorNodes(child, []));
        }
      });
      if (inline.length) itemContent.unshift({ type: 'paragraph', content: inline });
      return { type: 'listItem', content: itemContent };
    });
    return { type: type, content: items };
  }

  function elementChildrenToBlocks(element, marks) {
    var blocks = [];
    var inline = [];
    Array.from(element.childNodes || []).forEach(function (child) {
      if (isWhitespaceText(child)) return;
      if (child.nodeType === 1 && /^(p|div|h[1-6]|blockquote|ul|ol|hr)$/i.test(child.tagName)) {
        if (inline.length) {
          blocks.push({ type: 'paragraph', content: inline });
          inline = [];
        }
        var block = domBlockToEditorNode(child, marks);
        if (block) {
          if (block.type === 'doc') blocks.push.apply(blocks, block.content || []);
          else blocks.push(block);
        }
      } else {
        inline = inline.concat(domInlineToEditorNodes(child, marks));
      }
    });
    if (inline.length) blocks.push({ type: 'paragraph', content: inline });
    return blocks;
  }

  function elementChildrenToInline(element, marks) {
    return Array.from(element.childNodes || []).reduce(function (nodes, child) {
      return nodes.concat(domInlineToEditorNodes(child, marks));
    }, []);
  }

  function domInlineToEditorNodes(node, marks) {
    if (node.nodeType === 3) return textToInlineNodes(node.nodeValue || '', marks);
    if (node.nodeType !== 1) return [];
    var tag = node.tagName.toLowerCase();
    if (tag === 'br') return [{ type: 'hardBreak' }];
    if (tag === 'img' || tag === 'video' || tag === 'iframe') return [];
    var nextMarks = extendMarksForElement(node, marks);
    return elementChildrenToInline(node, nextMarks);
  }

  function textToInlineNodes(text, marks) {
    if (!text) return [];
    return [{ type: 'text', text: text.replace(/\u00A0/g, ' '), marks: marks.slice() }];
  }

  function extendMarksForElement(element, marks) {
    var next = marks.slice();
    var tag = element.tagName.toLowerCase();
    var style = element.getAttribute('style') || '';
    if (tag === 'b' || tag === 'strong' || /font-weight\s*:\s*(bold|[6-9]00)/i.test(style)) next.push({ type: 'bold' });
    if (tag === 'i' || tag === 'em' || /font-style\s*:\s*italic/i.test(style)) next.push({ type: 'italic' });
    if (tag === 'u' || /text-decoration[^;]*underline/i.test(style)) next.push({ type: 'underline' });
    if (tag === 's' || tag === 'strike' || tag === 'del' || /text-decoration[^;]*(line-through|strike)/i.test(style)) next.push({ type: 'strike' });
    if (tag === 'code' || tag === 'pre') next.push({ type: 'code' });
    if (tag === 'a') {
      var href = element.getAttribute('href');
      if (href) next.push({ type: 'link', attrs: { href: href } });
    }
    return next;
  }

  function isWhitespaceText(node) {
    return node && node.nodeType === 3 && !(node.nodeValue || '').trim();
  }

  function exportPlainText(input) {
    if (!input) return '';
    if (typeof input.exportPlainText === 'function') return normalizeForLinkedIn(input.exportPlainText());
    if (input.nodeType === 1 && typeof document !== 'undefined') return normalizeForLinkedIn(exportLinkedInText(domToEditorDocument(input)));
    if (typeof input === 'object' && input.type) return normalizeForLinkedIn(exportLinkedInText(input));
    if (typeof input === 'string') {
      if (typeof document !== 'undefined' && /<[^>]+>/.test(input)) {
        var holder = document.createElement('div');
        holder.innerHTML = input;
        return normalizeForLinkedIn(exportLinkedInText(domToEditorDocument(holder)));
      }
      return normalizeForLinkedIn(input);
    }
    return normalizeForLinkedIn(String(input));
  }

  function normalizeForLinkedIn(value) {
    var text = String(value || '');
    if (/<[^>]+>|&(?:[a-z]+|#[0-9]+|#x[0-9a-f]+);/i.test(text)) {
      text = htmlToPlainText(text);
    }
    return decodeHtmlEntities(text)
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{4,}/g, '\n\n\n')
      .normalize('NFC')
      .trim();
  }

  function htmlToPlainText(html) {
    return String(html || '')
      .replace(/<\s*br\s*\/?\s*>/gi, '\n')
      .replace(/<\s*li[^>]*>/gi, '• ')
      .replace(/<\s*\/li\s*>/gi, '\n')
      .replace(/<\s*\/(p|div|h[1-6]|blockquote|tr)\s*>/gi, '\n\n')
      .replace(/<\s*hr[^>]*>/gi, '\n' + HORIZONTAL_RULE_TEXT + '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/\n{3,}/g, '\n\n');
  }

  function decodeHtmlEntities(text) {
    return String(text || '').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, function (entity, token) {
      var lower = token.toLowerCase();
      if (lower.charAt(0) === '#') {
        var code = lower.charAt(1) === 'x' ? parseInt(lower.slice(2), 16) : parseInt(lower.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : entity;
      }
      var named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
      return Object.prototype.hasOwnProperty.call(named, lower) ? named[lower] : entity;
    });
  }

  // ---------------------------------------------------------------------------
  // Blog <-> LinkedIn structural mapping
  //
  // A LinkedIn post HAS NO TITLE FIELD. What reads as the header is simply the
  // first line of the post text. So a blog post that is meant to be publishable
  // to LinkedIn verbatim cannot carry a title that lives outside the body: the
  // title IS line one, and everything after the first blank line is the body.
  //
  // compose and split are inverses for any post that has a title, which is what
  // makes "picture + header + text" a single shape rather than two shapes that
  // happen to look alike. A post with no title cannot round-trip -- there is
  // nowhere for an empty header to go -- so splitting promotes its first line,
  // which is the same rule LinkedIn itself applies.
  // ---------------------------------------------------------------------------
  function composeLinkedInPost(post) {
    var source = post || {};
    var title = normalizeForLinkedIn(source.title || '').split('\n')[0].trim();
    var body = normalizeForLinkedIn(source.content || '');
    if (!title) return body;
    return body ? title + '\n\n' + body : title;
  }

  function splitLinkedInPost(text) {
    var normalized = normalizeForLinkedIn(text);
    if (!normalized) return { title: '', content: '' };
    var newline = normalized.indexOf('\n');
    if (newline === -1) return { title: normalized.trim(), content: '' };
    return {
      title: normalized.slice(0, newline).trim(),
      content: normalizeForLinkedIn(normalized.slice(newline + 1)),
    };
  }

  // The blog card needs a short summary, but asking the author for one would be
  // a field LinkedIn has no equivalent of -- which is exactly what breaks
  // "publishable with no extra fields". It is derived from the body instead.
  function deriveExcerpt(content, maxLength) {
    var limit = typeof maxLength === 'number' && maxLength > 0 ? maxLength : DEFAULT_EXCERPT_LENGTH;
    var text = normalizeForLinkedIn(content).split(/\n{2,}/)[0].replace(/\s+/g, ' ').trim();
    var characters = Array.from(text);
    if (characters.length <= limit) return text;
    var clipped = characters.slice(0, limit).join('');
    var lastSpace = clipped.lastIndexOf(' ');
    if (lastSpace > limit / 2) clipped = clipped.slice(0, lastSpace);
    return clipped.replace(/[\s.,;:!?\u2013\u2014-]+$/, '') + '\u2026';
  }

  // ---------------------------------------------------------------------------
  // The readiness review
  //
  // Returns the corrected text ALONGSIDE a list of what it corrected, so the
  // caller can show the author what happened instead of quietly rewriting their
  // post. `changes` are things that were fixed; `warnings` are things that
  // cannot be fixed without destroying content (the 3000-character ceiling) and
  // must be resolved by a human.
  // ---------------------------------------------------------------------------
  function reviewForLinkedIn(input) {
    var original = String(input == null ? '' : input);
    var changes = [];
    var warnings = [];

    var hadMarkup = /<[^>]+>|&(?:[a-z]+|#[0-9]+|#x[0-9a-f]+);/i.test(original);
    var text = normalizeForLinkedIn(original);
    if (hadMarkup) {
      changes.push({
        id: 'markup',
        message: 'Converted HTML markup to plain text — LinkedIn stores posts as plain text.',
      });
    }

    var tokensBefore = countLinkedInTokens(text);

    var headings = 0;
    text = text.replace(/^[ \t]{0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/gm, function (match, hashes, body) {
      headings += 1;
      return styleText(body, { bold: true });
    });
    if (headings) {
      changes.push({
        id: 'headings',
        message: 'Converted ' + headings + ' Markdown heading' + (headings === 1 ? '' : 's') +
          ' to bold Unicode text — LinkedIn has no headings.',
      });
    }

    var bullets = 0;
    text = text.replace(/^([ \t]*)[-*+][ \t]+/gm, function (match, indent) {
      bullets += 1;
      return indent + '\u2022 ';
    });
    if (bullets) {
      changes.push({
        id: 'lists',
        message: 'Converted ' + bullets + ' list item' + (bullets === 1 ? '' : 's') +
          ' to \u2022 bullets — LinkedIn has no list markup.',
      });
    }

    var emphasis = 0;
    text = mapOutsideTokens(text, function (segment) {
      return segment
        .replace(/\*\*([^*\n]+)\*\*/g, function (match, body) { emphasis += 1; return styleText(body, { bold: true }); })
        .replace(/__([^_\n]+)__/g, function (match, body) { emphasis += 1; return styleText(body, { bold: true }); })
        .replace(/~~([^~\n]+)~~/g, function (match, body) { emphasis += 1; return styleText(body, { strike: true }); })
        .replace(/`([^`\n]+)`/g, function (match, body) { emphasis += 1; return styleText(body, { code: true }); })
        .replace(/(^|[^*\w])\*([^*\n]+)\*(?![*\w])/g, function (match, lead, body) { emphasis += 1; return lead + styleText(body, { italic: true }); })
        .replace(/(^|[^_\w])_([^_\n]+)_(?![_\w])/g, function (match, lead, body) { emphasis += 1; return lead + styleText(body, { italic: true }); });
    });
    if (emphasis) {
      changes.push({
        id: 'emphasis',
        message: 'Converted ' + emphasis + ' Markdown emphasis span' + (emphasis === 1 ? '' : 's') +
          ' to LinkedIn\u2019s Unicode styling.',
      });
    }

    var beforeBlanks = text;
    text = text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (text !== beforeBlanks) {
      changes.push({
        id: 'blank-lines',
        message: 'Collapsed excessive blank lines and trailing spaces.',
      });
    }

    // Every transform above routes through mapOutsideTokens, so this must hold.
    // It is asserted rather than assumed because a future transform that forgets
    // to would eat a link or a hashtag with no other visible symptom.
    var tokensAfter = countLinkedInTokens(text);
    if (tokensAfter !== tokensBefore) {
      warnings.push({
        id: 'tokens',
        message: 'Link/hashtag count changed (' + tokensBefore + ' \u2192 ' + tokensAfter +
          '). Check your links and hashtags before publishing.',
      });
    }

    var summary = getLinkedInCharacterSummary(text);
    if (summary.status === 'over') {
      warnings.push({
        id: 'limit',
        message: summary.count + ' characters — ' + (summary.count - summary.limit) +
          ' over LinkedIn\u2019s ' + summary.limit + '-character limit. Trim it before publishing.',
      });
    } else if (summary.status === 'warning') {
      warnings.push({
        id: 'limit-near',
        message: summary.count + ' characters — within ' + summary.remaining + ' of the ' +
          summary.limit + '-character limit.',
      });
    }

    return {
      ok: changes.length === 0 && warnings.length === 0,
      text: text,
      changed: text !== original,
      changes: changes,
      warnings: warnings,
      summary: summary,
      tokens: { before: tokensBefore, after: tokensAfter },
    };
  }


  function plainTextToHtml(text) {
    var normalized = String(text || '').replace(/\r\n?/g, '\n');
    if (!normalized) return '';
    return normalized.split(/\n{2,}/).map(function (paragraph) {
      return '<p>' + escapeHtml(paragraph).replace(/\n/g, '<br>') + '</p>';
    }).join('');
  }

  function escapeHtml(value) {
    return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function updatePreview(target, text) {
    var preview = resolveTarget(target);
    if (preview) preview.textContent = text || '';
  }

  function updateCounter(target, text) {
    var counter = resolveTarget(target);
    if (!counter) return;
    var summary = getLinkedInCharacterSummary(text);
    counter.textContent = summary.count + ' / ' + summary.limit;
    counter.dataset.status = summary.status;
  }

  function wireCopyButton(target, editor) {
    var button = resolveTarget(target);
    if (!button || button.dataset.linkedinFormatterCopy === 'ready') return;
    button.dataset.linkedinFormatterCopy = 'ready';
    button.addEventListener('click', function () {
      copyPlainText(editor.exportPlainText()).then(function () {
        var original = button.textContent;
        button.textContent = 'Copied';
        window.setTimeout(function () { button.textContent = original; }, 1400);
      });
    });
  }

  function resolveTarget(target) {
    if (!target || typeof document === 'undefined') return null;
    return typeof target === 'string' ? document.querySelector(target) : target;
  }

  function copyPlainText(text) {
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      if (typeof document === 'undefined') return reject(new Error('Clipboard unavailable'));
      var textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.left = '-9999px';
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand('copy');
        resolve();
      } catch (error) {
        reject(error);
      } finally {
        textarea.remove();
      }
    });
  }

  return {
    createEditor: createEditor,
    exportPlainText: exportPlainText,
    normalizeForLinkedIn: normalizeForLinkedIn,
    countLinkedInCharacters: countLinkedInCharacters,
    getLinkedInCharacterSummary: getLinkedInCharacterSummary,
    composeLinkedInPost: composeLinkedInPost,
    splitLinkedInPost: splitLinkedInPost,
    deriveExcerpt: deriveExcerpt,
    reviewForLinkedIn: reviewForLinkedIn,
    styleText: styleText,
    copyPlainText: copyPlainText,
    LINKEDIN_POST_CHARACTER_LIMIT: LINKEDIN_POST_CHARACTER_LIMIT,
    LINKEDIN_POST_WARNING_THRESHOLD: LINKEDIN_POST_WARNING_THRESHOLD,
    DEFAULT_EXCERPT_LENGTH: DEFAULT_EXCERPT_LENGTH,
  };
});