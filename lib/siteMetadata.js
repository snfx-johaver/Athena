'use strict';

function imageUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (text.length > 2048 || /[\\\s\u0000-\u001f\u007f]/.test(text)) {
    throw new Error('Image URL must be at most 2048 characters without whitespace or backslashes');
  }
  if (/^\/(?![/\\])[^\\\s\u0000-\u001f]*$/.test(text)) return text;
  let url;
  try { url = new URL(text); } catch { throw new Error('Image URL must be an HTTP(S) URL or a site-relative path'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Image URL must be an HTTP(S) URL without credentials');
  }
  return url.href;
}

function sanitizeSiteMetadata(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('SEO metadata must be an object');
  const out = {};
  for (const [key, max] of [['title', 200], ['description', 500], ['author', 200], ['keywords', 500]]) {
    out[key] = String(value[key] || '').trim().slice(0, max);
  }
  out.siteUrl = String(value.siteUrl || '').trim();
  if (out.siteUrl) {
    let url;
    try { url = new URL(out.siteUrl); } catch { throw new Error('Public site URL must be an absolute HTTP(S) origin'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
        || url.pathname !== '/' || url.search || url.hash) {
      throw new Error('Public site URL must be an HTTP(S) origin without credentials or a path');
    }
    out.siteUrl = url.origin;
  }
  out.image = imageUrl(value.image);
  return out;
}

function escape(value) {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function renderSiteMetadata(content, identity = {}) {
  const meta = sanitizeSiteMetadata(content?.seo || {});
  const title = meta.title || identity.systemName || 'ATHENA OS';
  const description = meta.description || identity.subtitle || 'Configure your own instance in Administration.';
  const image = meta.image ? (meta.siteUrl ? new URL(meta.image, meta.siteUrl).href : meta.image) : '';
  const tag = (name, value, property = false) => value
    ? `<meta ${property ? 'property' : 'name'}="${name}" content="${escape(value)}" />` : '';
  return [
    `<title>${escape(title)}</title>`,
    tag('description', description), tag('keywords', meta.keywords), tag('author', meta.author),
    meta.siteUrl ? `<link rel="canonical" href="${escape(meta.siteUrl)}/" />` : '',
    tag('og:type', 'website', true), tag('og:title', title, true),
    tag('og:description', description, true), tag('og:site_name', identity.systemName || title, true),
    tag('og:url', meta.siteUrl, true), tag('og:image', image, true),
    tag('twitter:card', image ? 'summary_large_image' : 'summary'),
    tag('twitter:title', title), tag('twitter:description', description), tag('twitter:image', image),
  ].filter(Boolean).join('\n  ');
}

function renderSiteIndex(template, content, identity) {
  const marker = /<!-- INSTANCE_METADATA_START -->[\s\S]*?<!-- INSTANCE_METADATA_END -->/g;
  if ([...template.matchAll(marker)].length !== 1) throw new Error('Public entry template requires exactly one instance metadata slot');
  return template.replace(marker, () => renderSiteMetadata(content, identity));
}

function aboutImageSource(content, authenticated = false) {
  const about = (Array.isArray(content?.sections) ? content.sections : []).find(section => section.id === 'about'
    && section.visible !== false && (!section.authOnly || authenticated));
  const image = imageUrl(about?.photo);
  return image && !image.startsWith('/') ? new URL(image).origin : "'self'";
}

module.exports = { imageUrl, sanitizeSiteMetadata, renderSiteMetadata, renderSiteIndex, aboutImageSource, escape };
