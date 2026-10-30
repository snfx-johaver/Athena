(function () {
  'use strict';
  let article = null;
  let visibleSeconds = 0;
  let halfway = false;
  let sent = false;
  let timer = null;
  let previousPath = '/';
  let pending = null;

  function event(name, params) {
    if (!window.SNFXAnalyticsReady || !Array.isArray(window.dataLayer)) return;
    function gtag() { window.dataLayer.push(arguments); }
    gtag('event', name, params);
  }
  function page(path, title) {
    if (!window.SNFXAnalyticsReady || !Array.isArray(window.dataLayer)) return;
    (function () { window.dataLayer.push(arguments); })('set', {
      page_location: location.origin + path, page_title: title,
    });
    event('page_view', { page_location: location.origin + path, page_path: path, page_title: title });
  }
  function startArticle(detail) {
    if (!detail || detail.published !== true) { stopArticle(true); return; }
    const returnPath = article ? previousPath : location.pathname + location.search + location.hash;
    stopArticle(false);
    pending = detail;
    if (!window.SNFXAnalyticsReady || !(detail.slug || detail.id)) return;
    previousPath = returnPath;
    article = { path: '/blog/' + encodeURIComponent(detail.slug || detail.id), title: detail.title || 'Blog article' };
    page(article.path, article.title);
    timer = setInterval(function () {
      if (document.visibilityState !== 'visible') return;
      const panel = document.getElementById('blogReaderPanel');
      if (!panel || !document.getElementById('blogReaderOverlay')?.classList.contains('active')) return;
      visibleSeconds++;
      halfway = halfway || panel.scrollHeight <= panel.clientHeight
        || (panel.scrollTop + panel.clientHeight) / panel.scrollHeight >= 0.5;
      if (!sent && halfway && visibleSeconds >= 30) {
        sent = true;
        event('blog_article_read', {
          page_location: location.origin + article.path, page_title: article.title,
          engagement_time_msec: visibleSeconds * 1000,
        });
      }
    }, 1000);
  }
  function stopArticle(restore) {
    if (timer !== null) clearInterval(timer);
    timer = null;
    if (article && restore) page(previousPath, document.title);
    article = null;
    visibleSeconds = 0;
    halfway = false;
    sent = false;
    pending = null;
  }
  document.addEventListener('snfx-article-open', e => startArticle(e.detail));
  document.addEventListener('snfx-article-close', () => stopArticle(true));
  document.addEventListener('snfx-analytics-ready', () => {
    if (pending && document.getElementById('blogReaderOverlay')?.classList.contains('active')) startArticle(pending);
  });
  window.addEventListener('pagehide', () => stopArticle(false));
})();
