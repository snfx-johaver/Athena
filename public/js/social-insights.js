(function (root) {
  'use strict';
  const TABS = ['overview', 'linkedin', 'website', 'articles'];
  const colors = ['var(--accent)', '#38bdf8', '#4ade80', '#f59e0b', '#a78bfa', '#f472b6'];
  const number = value => value === null || value === undefined ? '\u2014'
    : new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(value);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  function change(current, previous) {
    if (current == null || previous == null) return { text: 'Comparison unavailable', direction: 'none' };
    if (previous === 0) return { text: current === 0 ? 'No change' : 'No prior activity', direction: 'none' };
    const percent = (current - previous) / previous * 100;
    return { text: `${percent > 0 ? '+' : ''}${number(percent)}% vs previous period`,
      direction: percent > 0 ? 'up' : percent < 0 ? 'down' : 'none' };
  }
  function kpi(label, value, previous, format = number) {
    const comparison = change(value, previous);
    return `<article class="si-card"><span class="si-kpi-label">${escape(label)}</span>
      <strong class="si-kpi-value">${value == null ? '\u2014' : escape(format(value))}</strong>
      <span class="si-delta" data-direction="${comparison.direction}">${escape(comparison.text)}</span></article>`;
  }
  function dates(range) {
    return Array.from({ length: range.days }, (_, i) =>
      new Date(Date.parse(range.start + 'T00:00:00Z') + i * 86400000).toISOString().slice(0, 10));
  }
  function dateLabel(iso) {
    return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
      .format(new Date(iso + 'T00:00:00Z'));
  }
  function empty(title, detail = '') {
    return `<div class="si-empty"><strong>${escape(title)}</strong>${escape(detail)}</div>`;
  }
  function card(title, body, wide = false, extra = '') {
    return `<article class="si-card${wide ? ' si-wide' : ''}"><div class="si-heading-row"><h4>${escape(title)}</h4>${extra}</div>${body}</article>`;
  }
  function lineChart(title, labels, series, cumulative) {
    if (!series.length || !labels.length) return empty('No chart data');
    const prepared = series.map(s => {
      let sum = 0;
      let complete = true;
      return { ...s, values: s.values.map(v => {
        if (v == null) { complete = false; return null; }
        return cumulative ? complete ? (sum += v) : null : v;
      }) };
    });
    const max = Math.max(1, ...prepared.flatMap(s => s.values));
    const x = i => 45 + i * 650 / Math.max(1, labels.length - 1);
    const y = v => 205 - v / max * 175;
    const tickIndices = [...new Set([0, Math.floor((labels.length - 1) / 2), labels.length - 1])];
    let svg = `<svg class="si-chart" viewBox="0 0 720 240" role="img" aria-label="${escape(title)}"><title>${escape(title)}. Exact values in the data table below.</title>`;
    for (let i = 0; i <= 4; i++) {
      const value = max * i / 4;
      svg += `<line class="si-gridline" x1="45" x2="695" y1="${y(value)}" y2="${y(value)}"/><text class="si-axis" x="35" y="${y(value) + 4}" text-anchor="end">${escape(new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value))}</text>`;
    }
    prepared.forEach((s, index) => {
      const segments = [];
      let segment = [];
      s.values.forEach((v, i) => {
        if (v == null) { if (segment.length) segments.push(segment); segment = []; }
        else segment.push({ index: i, point: `${x(i)},${y(v)}` });
      });
      if (segment.length) segments.push(segment);
      segments.forEach(points => {
        const path = points.map(p => p.point).join(' ');
        if (index === 0) svg += `<polygon points="${x(points[0].index)},205 ${path} ${x(points.at(-1).index)},205" fill="var(--accent)" opacity=".08"/>`;
        svg += `<polyline class="si-line${index ? ' si-line-secondary' : ''}" style="stroke:${colors[index % colors.length]}" points="${path}"/>`;
      });
      s.values.forEach((v, i) => {
        if (v == null) return;
        svg += `<circle cx="${x(i)}" cy="${y(v)}" r="3" fill="${colors[index % colors.length]}"><title>${escape(dateLabel(labels[i]) + ' \u00b7 ' + s.label + ': ' + number(v))}</title></circle>`;
      });
    });
    tickIndices.forEach(i => { svg += `<text class="si-axis" x="${x(i)}" y="230" text-anchor="middle">${escape(dateLabel(labels[i]))}</text>`; });
    svg += '</svg>';
    return svg + `<div class="si-legend">${series.map(s => `<span>${escape(s.label)}</span>`).join('')}</div>
      <details class="si-footnote"><summary>Explore exact values</summary><div class="si-table-wrap"><table class="si-table"><caption class="si-sr">${escape(title)}</caption><thead><tr><th>Date</th>${series.map(s => `<th>${escape(s.label)}</th>`).join('')}</tr></thead><tbody>${labels.map((date, i) =>
      `<tr><td>${escape(dateLabel(date))}</td>${prepared.map(s => `<td>${number(s.values[i])}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>`;
  }
  function ranks(rows, label, metric) {
    if (!rows.length) return empty('No activity in this period');
    const max = Math.max(1, ...rows.map(row => row[metric]));
    return `<div class="si-rank">${rows.slice(0, 10).map(row => `<div><div class="si-rank-label"><span>${escape(row[label] || '(not set)')}</span><strong>${number(row[metric])}</strong></div><div class="si-rank-track"><div class="si-rank-fill" style="width:${Math.max(0, Math.min(100, row[metric] / max * 100))}%"></div></div></div>`).join('')}</div>`;
  }
  function donut(rows, label, metric) {
    const total = rows.reduce((sum, row) => sum + row[metric], 0);
    if (!total) return empty('No activity in this period');
    let offset = 0;
    const segments = rows.map((row, i) => {
      const size = row[metric] / total * 100;
      const circle = `<circle cx="60" cy="60" r="45" pathLength="100" stroke="${colors[i % colors.length]}" stroke-dasharray="${size} ${100 - size}" stroke-dashoffset="${-offset}"><title>${escape(row[label])}: ${number(row[metric])}</title></circle>`;
      offset += size;
      return circle;
    }).join('');
    return `<div class="si-ring-layout"><svg class="si-donut" viewBox="0 0 120 120" role="img" aria-label="Session distribution">${segments}</svg><div class="si-ring-legend">${rows.map((row, i) => `<div><i style="background:${colors[i % colors.length]}" aria-hidden="true"></i><span>${escape(row[label])}</span><strong>${number(row[metric] / total * 100)}%</strong></div>`).join('')}</div></div>`;
  }
  function heatmap(rows, thresholded) {
    if (!rows.length) return empty('No visit timing data');
    const max = Math.max(1, ...rows.map(r => r.sessions));
    const values = new Map(rows.map(r => [r.dayOfWeek + ':' + r.hour.padStart(2, '0'), r.sessions]));
    let html = '<div class="si-table-wrap"><div class="si-heatmap" role="img" aria-label="Sessions by weekday and hour; values available in the table"><span></span>';
    for (let hour = 0; hour < 24; hour++) html += `<span>${hour % 3 === 0 ? hour : ''}</span>`;
    for (const day of [1, 2, 3, 4, 5, 6, 0]) {
      const label = new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 10, 1 + day)));
      html += `<span>${escape(label)}</span>`;
      for (let hour = 0; hour < 24; hour++) {
        const key = day + ':' + String(hour).padStart(2, '0');
        const n = values.has(key) ? values.get(key) : thresholded ? null : 0;
        html += `<div class="si-heat-cell" style="opacity:${n == null ? 0.03 : 0.08 + n / max * 0.92}" title="${escape(label)} ${hour}:00 \u00b7 ${n == null ? 'unavailable' : number(n) + ' sessions'}"></div>`;
      }
    }
    html += '</div></div><details class="si-footnote"><summary>Explore hourly values</summary><div class="si-table-wrap"><table class="si-table"><thead><tr><th>Weekday (0 = Sunday)</th><th>Hour</th><th>Sessions</th></tr></thead><tbody>';
    html += rows.map(r => `<tr><td>${escape(r.dayOfWeek)}</td><td>${escape(r.hour)}</td><td>${number(r.sessions)}</td></tr>`).join('');
    return html + '</tbody></table></div></details>';
  }
  function googleSummary(source, index) {
    return source?.summary?.rows.find(row => row.dateRange === 'date_range_' + index) || null;
  }
  function buildView(data, tab, cumulative) {
    const web = data.website, li = data.linkedin;
    const current = googleSummary(web, 0), previous = googleSummary(web, 1);
    const labels = dates(data.range);
    let kpis = '', charts = '';
    const webKpis = () => kpi('Website visitors', current?.totalUsers, previous?.totalUsers)
      + kpi('Page views', current?.screenPageViews, previous?.screenPageViews)
      + kpi('Sessions', current?.sessions, previous?.sessions)
      + kpi('Engagement rate', current?.engagementRate, previous?.engagementRate, n => number(n * 100) + '%');
    const liKpis = () => [
      ['Impressions', 'IMPRESSION'], ['Members reached', 'MEMBERS_REACHED'],
      ['Reactions', 'REACTION'], ['Comments', 'COMMENT'],
      ['Reposts', 'RESHARE'], ['Saves', 'POST_SAVE'], ['Sends', 'POST_SEND'], ['Link clicks', 'LINK_CLICKS'],
      ['New followers from content', 'FOLLOWER_GAINED_FROM_CONTENT'],
      ['Profile views from content', 'PROFILE_VIEW_FROM_CONTENT'], ['Premium CTA clicks', 'PREMIUM_CTA_CLICKS'],
    ].map(([label, key]) => kpi(label, li.totals?.[key], key === 'IMPRESSION' ? li.totals?.previousImpressions : null)).join('')
      + kpi('Interaction rate', li.totals?.IMPRESSION > 0
        && ['REACTION', 'COMMENT', 'RESHARE'].every(key => li.totals[key] != null)
        ? (li.totals.REACTION + li.totals.COMMENT + li.totals.RESHARE) / li.totals.IMPRESSION : null,
      null, n => number(n * 100) + '%');
    const webTrend = () => {
      const values = new Map(web.daily.rows.map(r => [r.date, r]));
      const webLabels = dates(web.range || data.range);
      return lineChart('Website activity', webLabels, ['screenPageViews', 'sessions'].map((key, i) => ({
        label: i ? 'Sessions' : 'Page views', values: webLabels.map(date => {
          const row = values.get(date.replace(/-/g, ''));
          return row ? row[key] : web.daily.thresholded ? null : 0;
        }),
      })), cumulative);
    };
    const liTrend = () => {
      if (li.daily.IMPRESSION === null) return empty('Daily impressions unavailable');
      const values = new Map(li.daily.IMPRESSION.map(r => [r.date, r.value]));
      return lineChart('LinkedIn impressions', labels, [{ label: 'Impressions', values: labels.map(date => values.get(date) || 0) }], cumulative);
    };
    if (tab === 'overview') {
      kpis = kpi('LinkedIn impressions', li.totals?.IMPRESSION, li.totals?.previousImpressions)
        + kpi('LinkedIn reach', li.totals?.MEMBERS_REACHED, null)
        + kpi('Website visitors', current?.totalUsers, previous?.totalUsers)
        + kpi('Page views', current?.screenPageViews, previous?.screenPageViews);
      charts += card('LinkedIn impressions over time', li.state === 'ready' ? liTrend() : empty('LinkedIn analytics', li.message));
      charts += card('Website momentum', web.state === 'ready' ? webTrend() : empty('Google Analytics', web.message));
      if (web.state === 'ready') {
        charts += card('Where visitors come from \u00b7 sessions', ranks(web.channels.rows, 'sessionDefaultChannelGroup', 'sessions'));
        charts += card('Most viewed pages', ranks(web.pages.rows.slice(0, 6), 'pageTitle', 'screenPageViews'));
      }
      charts += card('Publishing activity', data.publishing.state === 'ready'
        ? ranks(data.publishing.rows, 'status', 'count') : empty('Publishing unavailable', data.publishing.message),
      false, '<span class="si-muted">Posts created in this period \u00b7 not engagement</span>');
    } else if (tab === 'linkedin') {
      kpis = liKpis();
      if (li.state === 'ready') {
        charts += card('Content performance', liTrend(), true);
        charts += card('Engagement mix', ranks(['REACTION', 'COMMENT', 'RESHARE', 'POST_SAVE', 'POST_SEND']
          .filter(key => li.totals[key] != null).map(key => ({ label: key.toLowerCase().replace(/_/g, ' '), count: li.totals[key] })), 'label', 'count'));
        const engagementSeries = ['REACTION', 'COMMENT', 'RESHARE'].filter(key => Array.isArray(li.daily[key])).map(key => {
          const map = new Map(li.daily[key].map(r => [r.date, r.value]));
          return { label: key.toLowerCase(), values: labels.map(date => map.get(date) || 0) };
        });
        charts += card('Daily conversations', engagementSeries.length
          ? lineChart('LinkedIn daily engagement', labels, engagementSeries, cumulative)
          : empty('Daily engagement unavailable'));
        charts += `<p class="si-footnote si-wide">${escape(li.note)} Interaction rate = (reactions + comments + reposts) / impressions.${li.unavailable.length ? ' Some metrics are not supported for this account.' : ''}</p>`;
      } else charts = card('LinkedIn reporting', empty('Additional access needed', li.message), true);
    } else if (tab === 'website') {
      kpis = webKpis();
      if (web.state === 'ready') {
        charts += card('Visitors & activity', webTrend(), true);
        charts += card('Acquisition channels \u00b7 sessions', ranks(web.channels.rows, 'sessionDefaultChannelGroup', 'sessions'));
        charts += card('Devices \u00b7 sessions', donut(web.devices.rows, 'deviceCategory', 'sessions'));
        charts += card('Audience locations \u00b7 visitors', ranks(web.countries.rows, 'country', 'totalUsers'));
        charts += card('Sources & referrals \u00b7 sessions', ranks(web.sources.rows, 'sessionSourceMedium', 'sessions'));
        charts += card('When people visit', heatmap(web.hours.rows, web.hours.thresholded));
        charts += card('Page explorer', '<div id="siPageExplorer"></div>', true);
      } else charts = card('Website reporting', empty('Connect your existing history', web.message), true);
    } else {
      if (web.state === 'ready') {
        const views = web.articles.rows.reduce((sum, r) => sum + r.screenPageViews, 0);
        const reads = web.reads.rows.reduce((sum, r) => sum + r.eventCount, 0);
        kpis = kpi('Article opens \u00b7 returned rows', views, null)
          + kpi('Engaged reads \u00b7 returned rows', reads, null)
          + kpi('Articles returned', new Set(web.articles.rows.map(r => r.pagePath)).size, null)
          + kpi('Average session \u00b7 whole site', current?.averageSessionDuration, null, n => number(n) + 's');
        charts += card('Article leaderboard', '<div id="siArticleExplorer"></div>', true);
        charts += card('Most opened articles', ranks(web.articles.rows.slice(0, 8), 'pageTitle', 'screenPageViews'));
        charts += card('Engaged reading', ranks(web.reads.rows, 'pagePath', 'eventCount'));
        charts += '<p class="si-footnote si-wide">Article opens and engaged reads start when the new reader tracking is deployed. An engaged read means at least 30 visible seconds and 50% of the reader reached, not proof someone read every word. No historical reads are inferred. Reopens can count again. Visitors are per page and must not be added across articles.</p>';
      } else charts = card('Article reporting', empty('Google Analytics access needed', web.message), true);
    }
    const notes = web.state === 'ready' ? Object.values(web).filter(r => r && typeof r === 'object' && r.rows)
      .some(r => r.truncated || r.thresholded || r.sampled) : false;
    return `<div class="si-kpis">${kpis}</div><div class="si-grid">${charts}</div>
      ${notes ? '<p class="si-footnote">Some Google reports are limited to the top 100 rows, sampled or privacy-thresholded. Rankings and article totals describe returned rows only.</p>' : ''}
      <p class="si-footnote">Complete days only. Google Analytics property time zone: ${escape(web.summary?.timeZone || 'not available')}${web.range ? ` (${escape(dateLabel(web.range.start))} \u2013 ${escape(dateLabel(web.range.end))})` : ''}. LinkedIn: UTC. Separate audiences are not combined into a unique-person total. Reports refresh at most every 5 minutes.</p>`;
  }

  let mounted = null;
  function mount() {
    const section = document.getElementById('social');
    const host = section?.querySelector('#socialInsights');
    if (!host) return;
    if (mounted?.host === host) { mounted.navigate(); return; }
    if (mounted) mounted.destroy();
    const listeners = new AbortController();
    let request = null, generation = 0, data = null, settings = null, loadingDays = null;
    const accountScope = window.SNFXAccountScope;
    const heading = section.querySelector('.section-title');
    const schedulingTitle = heading?.dataset.schedulingTitle || heading?.textContent || 'Blog Scheduler';
    if (heading) heading.dataset.schedulingTitle = schedulingTitle;
    let tab = 'overview', days = '28', cumulative = false;
    let dirty = false;
    const links = section.querySelectorAll('[data-social-view]');
    host.innerHTML = `<header class="si-toolbar"><div><p class="si-eyebrow">Your content, in perspective</p><h3>Your Social Performance</h3><div id="siPeriod" class="si-meta"></div></div>
      <div class="si-controls"><label class="si-sr" for="siDays">Reporting period</label><select id="siDays" name="insightDays"><option value="7">Last 7 days</option><option value="28" selected>Last 28 days</option><option value="90">Last 90 days</option></select>
      <label class="si-sr" for="siMode">Chart aggregation</label><select id="siMode" name="insightMode"><option value="daily">Daily</option><option value="cumulative">Cumulative</option></select><button class="si-button" id="siRefresh" type="button">Refresh</button></div></header>
      <nav class="si-tabs" aria-label="Insight categories">${TABS.map(name => `<a class="si-tab" data-insight-tab="${name}" href="?socialView=insights&insightTab=${name}#social">${name === 'linkedin' ? 'LinkedIn' : name[0].toUpperCase() + name.slice(1)}</a>`).join('')}</nav>
      <div class="si-sources" id="siSources"></div><div id="siStatus" role="status" aria-live="polite"></div><div id="siContent"></div>
      <details class="si-card si-setup" id="siSetup"><summary>Data Sources & Access</summary>
      <form id="siSetupForm"><div class="si-setup-grid"><div><h4>Google Analytics 4</h4>
      <p class="si-muted">Use the same property as your existing tracker. Enable Google Analytics Data API in your Google Cloud project, create a service account, then grant its email <strong>Viewer</strong> access in GA4 Property Access Management.</p>
      <label for="siProperty">GA4 Property ID</label><input id="siProperty" name="propertyId" inputmode="numeric" pattern="[0-9]{1,20}" autocomplete="off" placeholder="123456789">
      <label for="siCredentials">Service-account JSON key</label><textarea id="siCredentials" name="serviceAccountJson" rows="4" autocomplete="off" spellcheck="false" placeholder="Paste the JSON key to replace credentials\u2026"></textarea>
      <p id="siCredentialState" class="si-muted"></p><p class="si-muted">Encrypted on the server. Never returned to the browser. Existing website tracking stays unchanged.</p></div>
      <div><h4>LinkedIn Analytics</h4><p class="si-muted">Your developer app must first be approved for <code>r_member_postAnalytics</code>. Posting access alone is not enough.</p>
      <label class="si-checkbox"><input type="checkbox" id="siLinkedInPermission" name="linkedinAnalyticsEnabled"><span>Request analytics permission on the next LinkedIn connection</span></label>
      <p class="si-muted">Leave this off until LinkedIn approves the permission. Then save and reconnect your account in Admin. Existing publishing remains unchanged.</p>
      <a href="/admin/#database">Open LinkedIn Connection Settings</a><p class="si-muted">No network-percentage split or unsupported daily unique reach is invented.</p></div></div>
      <div class="si-controls"><button class="si-button" type="submit" id="siSave">Save Report Access</button><button class="si-button" type="button" id="siClear">Remove Google Credentials</button></div>
      <div id="siSetupStatus" class="si-message" role="status" aria-live="polite"></div></form></details>`;
    const el = id => host.querySelector('#' + id);
    function listen(target, event, fn) { target.addEventListener(event, fn, { signal: listeners.signal }); }
    function urlState() {
      const url = new URL(location.href);
      return { view: url.searchParams.get('socialView') === 'insights' ? 'insights' : 'scheduling',
        tab: TABS.includes(url.searchParams.get('insightTab')) ? url.searchParams.get('insightTab') : 'overview',
        days: ['7', '28', '90'].includes(url.searchParams.get('insightDays')) ? url.searchParams.get('insightDays') : '28',
        cumulative: url.searchParams.get('insightMode') === 'cumulative' };
    }
    function push(values) {
      const url = new URL(location.href);
      for (const [key, value] of Object.entries(values)) url.searchParams.set(key, value);
      url.hash = 'social';
      history.pushState(null, '', url);
      navigate();
    }
    function render() {
      if (!data) return;
      el('siContent').innerHTML = buildView(data, tab, cumulative);
      el('siPeriod').textContent = `${dateLabel(data.range.start)} \u2013 ${dateLabel(data.range.end)} \u00b7 updated ${new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(data.generatedAt))}`;
      el('siSources').innerHTML = [['LinkedIn', data.linkedin], ['Google Analytics', data.website], ['Publishing', data.publishing]]
        .map(([name, source]) => `<span class="si-source" data-state="${escape(source.state)}" title="${escape(source.message || 'Report available')}">${escape(name)} \u00b7 ${escape(source.state === 'ready' ? 'Connected' : source.state.replace(/_/g, ' '))}</span>`).join('');
      if (tab === 'website' && data.website.state === 'ready') explorer(el('siPageExplorer'), data.website.pages.rows, false);
      if (tab === 'articles' && data.website.state === 'ready') explorer(el('siArticleExplorer'), data.website.articles.rows, true);
    }
    function explorer(container, rows, articles) {
      let page = 0, query = '', sort = 'screenPageViews', ascending = false;
      const reads = new Map((data.website.reads?.rows || []).map(r => [r.pagePath, r.eventCount]));
      const readCount = path => reads.has(path) ? reads.get(path)
        : data.website.reads.truncated || data.website.reads.thresholded ? null : 0;
      container.innerHTML = '<div class="si-controls"><label class="si-sr" for="siSearch">Filter pages</label><input id="siSearch" name="pageSearch" type="search" autocomplete="off" placeholder="Filter titles or paths\u2026"></div><div class="si-table-wrap" data-table></div><div class="si-heading-row" data-pages></div>';
      const paint = () => {
        const filtered = rows.filter(r => (r.pageTitle + ' ' + r.pagePath).toLowerCase().includes(query.toLowerCase()))
          .slice().sort((a, b) => ((a[sort] || 0) - (b[sort] || 0)) * (ascending ? 1 : -1));
        const visible = filtered.slice(page * 20, page * 20 + 20);
        container.querySelector('[data-table]').innerHTML = `<table class="si-table"><caption class="si-sr">${articles ? 'Article' : 'Page'} performance</caption><thead><tr><th>Content</th>${[['screenPageViews', articles ? 'Opens' : 'Views'], ['totalUsers', 'Visitors'], ['userEngagementDuration', 'Engaged seconds']].map(([key, label]) => `<th aria-sort="${sort === key ? ascending ? 'ascending' : 'descending' : 'none'}"><button type="button" data-sort="${key}">${label} ${sort === key ? ascending ? '\u2191' : '\u2193' : ''}</button></th>`).join('')}${articles ? '<th>Engaged reads</th>' : ''}</tr></thead><tbody>${visible.map(r => `<tr><td>${escape(r.pageTitle || '(untitled)')}<small>${escape(r.pagePath)}</small></td><td>${number(r.screenPageViews)}</td><td>${number(r.totalUsers)}</td><td>${number(r.userEngagementDuration)}</td>${articles ? `<td>${number(readCount(r.pagePath))}</td>` : ''}</tr>`).join('')}</tbody></table>${visible.length ? '' : empty('No matching content', articles ? 'Article-level tracking begins with this update.' : '')}`;
        container.querySelector('[data-pages]').innerHTML = `<span class="si-muted">${number(filtered.length)} results \u00b7 page ${page + 1} of ${Math.max(1, Math.ceil(filtered.length / 20))}</span><div class="si-controls"><button type="button" class="si-button" data-previous ${page === 0 ? 'disabled' : ''}>Previous</button><button type="button" class="si-button" data-next ${(page + 1) * 20 >= filtered.length ? 'disabled' : ''}>Next</button></div>`;
        container.querySelectorAll('[data-sort]').forEach(button => { button.onclick = () => {
          ascending = sort === button.dataset.sort ? !ascending : false;
          sort = button.dataset.sort; page = 0; paint();
        }; });
        container.querySelector('[data-previous]').onclick = () => { page--; paint(); };
        container.querySelector('[data-next]').onclick = () => { page++; paint(); };
      };
      container.querySelector('input').oninput = e => { query = e.target.value; page = 0; paint(); };
      paint();
    }
    async function load(force = false) {
      if (listeners.signal.aborted) return;
      if (loadingDays === days && !force) return;
      if (request) request.abort();
      request = new AbortController();
      const signal = AbortSignal.any([request.signal, listeners.signal, AbortSignal.timeout(90000)]);
      const current = ++generation;
      loadingDays = days;
      data = null;
      el('siStatus').textContent = 'Loading reports\u2026';
      el('siPeriod').textContent = `Last ${days} complete days`;
      el('siContent').replaceChildren();
      el('siSources').replaceChildren();
      el('siRefresh').disabled = true;
      el('siContent').setAttribute('aria-busy', 'true');
      try {
        const response = await fetch('/social/api/insights?days=' + days, { signal, cache: 'no-store' });
        if (!response.ok) throw new Error(response.status === 401 ? 'Your session expired. Sign in again.' : 'Reports could not be loaded. Try Refresh.');
        const result = await response.json();
        if (current !== generation) return;
        if (!result.range || !result.website?.state || !result.linkedin?.state || !result.publishing?.state) {
          throw new Error('The server returned an invalid report. Try Refresh.');
        }
        data = result;
        render();
        el('siStatus').textContent = '';
      } catch (error) {
        if (current !== generation || request.signal.aborted || listeners.signal.aborted) return;
        data = null;
        el('siContent').replaceChildren();
        el('siSources').replaceChildren();
        el('siStatus').textContent = error.name === 'TimeoutError' ? 'Reporting timed out. Try Refresh.' : error.message;
      } finally {
        if (current === generation) {
          loadingDays = null;
          el('siRefresh').disabled = false;
          el('siContent').setAttribute('aria-busy', 'false');
        }
      }
    }
    async function loadSettings() {
      try {
        const response = await fetch('/social/api/insights/settings', { signal: listeners.signal, cache: 'no-store' });
        if (!response.ok) throw new Error('Report access settings could not be loaded.');
        settings = await response.json();
        if (!dirty) {
          el('siProperty').value = settings.propertyId;
          el('siLinkedInPermission').checked = settings.linkedinAnalyticsEnabled;
        }
        el('siCredentialState').textContent = settings.credentialsConfigured ? 'A key is stored. Leave blank to keep it.' : 'No report key connected.';
      } catch (error) {
        if (!listeners.signal.aborted) el('siSetupStatus').textContent = error.message;
      }
    }
    async function save(clearCredentials) {
      el('siSave').disabled = true;
      el('siClear').disabled = true;
      el('siSetupStatus').textContent = 'Saving report access\u2026';
      try {
        const body = clearCredentials ? { clearCredentials: true } : {
          ...(el('siProperty').value.trim() ? { propertyId: el('siProperty').value.trim() } : {}),
          serviceAccountJson: el('siCredentials').value,
          linkedinAnalyticsEnabled: el('siLinkedInPermission').checked,
        };
        const response = await fetch('/social/api/insights/settings', {
          method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': window.snfxCsrfToken ? window.snfxCsrfToken() : '' },
          body: JSON.stringify(body), signal: listeners.signal,
        });
        const result = await response.json();
        if (listeners.signal.aborted) return;
        if (!response.ok) throw new Error(result.error || 'Report access could not be saved.');
        dirty = false;
        el('siCredentials').value = '';
        el('siSetupStatus').textContent = clearCredentials ? 'Google report credentials removed.' : 'Saved. Reports will verify access. Reconnect LinkedIn if its permission changed.';
        await loadSettings();
        await load(true);
      } catch (error) {
        if (!listeners.signal.aborted) el('siSetupStatus').textContent = error.message;
      } finally {
        if (!listeners.signal.aborted) {
          el('siSave').disabled = false;
          el('siClear').disabled = false;
        }
      }
    }
    function navigate() {
      const state = urlState();
      const oldDays = days;
      tab = state.tab; days = state.days; cumulative = state.cumulative;
      host.hidden = state.view !== 'insights';
      if (heading) heading.textContent = host.hidden ? schedulingTitle : 'Social Insights';
      section.querySelector('#socialScheduling').hidden = !host.hidden;
      links.forEach(link => {
        if (link.dataset.socialView === state.view) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
      });
      host.querySelectorAll('[data-insight-tab]').forEach(link => {
        if (link.dataset.insightTab === tab) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
      });
      el('siDays').value = days; el('siMode').value = cumulative ? 'cumulative' : 'daily';
      if (!host.hidden) {
        if (!settings) loadSettings();
        if (!data || oldDays !== days) load(); else render();
      }
    }
    links.forEach(link => listen(link, 'click', e => {
      if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault(); push({ socialView: link.dataset.socialView });
    }));
    host.querySelectorAll('[data-insight-tab]').forEach(link => listen(link, 'click', e => {
      if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault(); push({ socialView: 'insights', insightTab: link.dataset.insightTab });
    }));
    listen(el('siDays'), 'change', e => push({ insightDays: e.target.value }));
    listen(el('siMode'), 'change', e => push({ insightMode: e.target.value }));
    listen(el('siRefresh'), 'click', () => load(true));
    listen(el('siSetupForm'), 'input', () => { dirty = true; });
    listen(el('siSetupForm'), 'submit', e => { e.preventDefault(); save(false); });
    listen(el('siClear'), 'click', () => {
      if (window.confirm('Remove the saved Google report key? Website tracking itself will not change.')) save(true);
    });
    listen(window, 'beforeunload', e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
    listen(window, 'popstate', navigate);
    listen(document, 'snfx-auth', e => {
      if (!e.detail.authenticated || e.detail.accountScope !== accountScope) {
        generation++;
        if (request) request.abort();
        listeners.abort();
        host.replaceChildren();
        mounted = null;
      }
    });
    mounted = { host, navigate, destroy() { generation++; if (request) request.abort(); listeners.abort(); } };
    navigate();
  }
  root.SNFXSocialInsights = { mount, buildView, change, lineChart };
})(typeof window !== 'undefined' ? window : globalThis);
