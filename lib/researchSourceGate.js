'use strict';

const RESEARCH_REQUEST = /\b(?:search the web|web search|search online|look it up online|cite (?:the |a |your )?(?:source|sources|url|urls|link|links))\b/i;

function publicHttps(value) {
  if (typeof value !== 'string' || value.length > 1000) return '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.')
        || /^[\d.[\]:]+$/.test(url.hostname)
        || /(?:^|\.)(?:localhost|local|lan|internal|home|test|invalid)$/.test(url.hostname)) return '';
    return url.href;
  } catch { return ''; }
}

function resultBody(result) {
  if (!result || typeof result !== 'object') return null;
  if (result.details && typeof result.details === 'object' && !Array.isArray(result.details)
      && (result.details.status !== undefined || result.details.finalUrl || result.details.url)) return result.details;
  if (Array.isArray(result.content)) {
    const part = result.content.find(item => item && item.type === 'text'
      && typeof item.text === 'string' && item.text.length <= 200000);
    if (part) {
      try { return JSON.parse(part.text); } catch { /* Unstructured output is not a fetch receipt. */ }
    }
  }
  return result;
}

// A fetch counts only when it succeeded with a 2xx status, readable text and a public https URL.
function fetchedSourceUrl(result) {
  const body = resultBody(result);
  if (!body || typeof body !== 'object') return '';
  const url = publicHttps(body.finalUrl || body.url);
  const text = typeof body.text === 'string' ? body.text : typeof body.content === 'string' ? body.content : '';
  return url && Number.isInteger(body.status) && body.status >= 200 && body.status < 300 && text.trim() ? url : '';
}

function comparable(value) {
  try {
    const url = new URL(value);
    url.hash = '';
    return url.href.replace(/\/$/, '');
  } catch { return ''; }
}

function isResearchRequest(message) {
  return typeof message === 'string' && RESEARCH_REQUEST.test(message);
}

// Returns '' when the answer is acceptable, otherwise a stable failure code.
function researchAnswerViolation(message, text, fetchedUrls) {
  if (!isResearchRequest(message)) return '';
  if (!fetchedUrls.length) return 'research_fetch_missing';
  const lines = String(text || '').trimEnd().split(/\r?\n/);
  const match = /^Source: (https:\/\/\S+)$/.exec(lines[lines.length - 1]);
  if (!match) return 'research_source_line_invalid';
  const cited = comparable(match[1]);
  return cited && fetchedUrls.some(url => comparable(url) === cited) ? '' : 'research_source_not_fetched';
}

module.exports = { fetchedSourceUrl, isResearchRequest, researchAnswerViolation };
