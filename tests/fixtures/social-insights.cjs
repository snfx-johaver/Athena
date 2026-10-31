'use strict';

function fixture(days = 7) {
  const end = Date.UTC(2026, 9, 30);
  const iso = n => new Date(end - n * 86400000).toISOString().slice(0, 10);
  const report = rows => ({ rows, timeZone: 'Europe/Amsterdam', truncated: false, thresholded: false, sampled: false });
  const daily = Array.from({ length: days }, (_, i) => ({
    date: iso(days - i).replace(/-/g, ''), totalUsers: 30 + i * 5,
    sessions: 44 + i * 7, screenPageViews: 70 + (i % 5) * 18,
  }));
  const pages = Array.from({ length: 25 }, (_, i) => ({
    pagePath: '/blog/fixture-' + i, pageTitle: 'Synthetic article ' + (i + 1),
    screenPageViews: 520 - i * 17, totalUsers: 125 - i * 3, userEngagementDuration: 1800 - i * 30,
  }));
  return {
    range: { days, start: iso(days), end: iso(1), exclusiveEnd: iso(0), previousStart: iso(days * 2), previousEnd: iso(days + 1) },
    generatedAt: '2026-10-30T12:00:00Z',
    website: { state: 'ready',
      summary: report([
        { dateRange: 'date_range_0', totalUsers: 1462, sessions: 2084, screenPageViews: 4870, engagementRate: 0.724, averageSessionDuration: 116 },
        { dateRange: 'date_range_1', totalUsers: 1220, sessions: 1730, screenPageViews: 4038, engagementRate: 0.681, averageSessionDuration: 101 },
      ]),
      daily: report(daily), pages: report(pages), articles: report(pages),
      reads: report(pages.slice(0, 10).map(p => ({ pagePath: p.pagePath, eventCount: Math.round(p.screenPageViews * .4) }))),
      channels: report([
        { sessionDefaultChannelGroup: 'Organic Social', sessions: 910, totalUsers: 780 },
        { sessionDefaultChannelGroup: 'Organic Search', sessions: 650, totalUsers: 540 },
        { sessionDefaultChannelGroup: 'Direct', sessions: 420, totalUsers: 310 },
        { sessionDefaultChannelGroup: 'Referral', sessions: 104, totalUsers: 94 },
      ]),
      sources: report([{ sessionSourceMedium: 'linkedin.com / referral', sessions: 910, totalUsers: 780, engagementRate: .71 },
        { sessionSourceMedium: 'google / organic', sessions: 650, totalUsers: 540, engagementRate: .76 }]),
      devices: report([{ deviceCategory: 'mobile', sessions: 1180 }, { deviceCategory: 'desktop', sessions: 804 }, { deviceCategory: 'tablet', sessions: 100 }]),
      countries: report([{ country: 'Netherlands', totalUsers: 864 }, { country: 'United States', totalUsers: 230 }, { country: 'Germany', totalUsers: 186 }, { country: 'United Kingdom', totalUsers: 112 }]),
      hours: report(Array.from({ length: 168 }, (_, i) => ({ dayOfWeek: String(Math.floor(i / 24)), hour: String(i % 24).padStart(2, '0'), sessions: (i * 13) % 40 }))),
    },
    linkedin: { state: 'ready', accountName: 'Synthetic fixture account',
      totals: { IMPRESSION: 28410, previousImpressions: 22030, MEMBERS_REACHED: 15840, REACTION: 486, COMMENT: 72, RESHARE: 34, POST_SAVE: 82, POST_SEND: 31, LINK_CLICKS: 214, PREMIUM_CTA_CLICKS: 2, FOLLOWER_GAINED_FROM_CONTENT: 58, PROFILE_VIEW_FROM_CONTENT: 175 },
      daily: Object.fromEntries(['IMPRESSION', 'REACTION', 'COMMENT', 'RESHARE'].map((key, j) => [key, daily.map((r, i) => ({
        date: iso(days - i), value: j ? 5 + (i * (j + 1)) % 20 : 1000 + (i % 5) * 680,
      }))])),
      unavailable: [], note: 'Synthetic browser fixture. Not production analytics.',
    },
    publishing: { state: 'ready', rows: [{ status: 'published', count: 8 }, { status: 'scheduled', count: 3 }, { status: 'draft', count: 2 }] },
  };
}
module.exports = fixture;
