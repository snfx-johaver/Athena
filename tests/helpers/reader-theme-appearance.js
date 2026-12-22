'use strict';

const assert = require('node:assert/strict');

async function assertReaderThemeAppearance(page, appearance) {
  async function setReadingTheme(theme) {
    const details = page.locator(appearance);
    if (!await details.evaluate(node => node.open)) await details.locator('summary').click();
    const saved = page.waitForResponse(response => response.url().endsWith('/preferences')
      && response.request().method() === 'PATCH');
    await page.locator(`${appearance} [data-flow-theme]`).selectOption(theme);
    assert.equal((await saved).status(), 200);
  }

  async function check(site, reading, expected) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, site);
    const actual = await page.evaluate(() => {
      const frame = document.querySelector('.reader-frame');
      const probe = document.createElement('div');
      probe.style.cssText = 'position:absolute;left:-100000px';
      probe.innerHTML = `<div class="reader-pane"></div><div class="reader-nav"><button aria-current="page"></button></div>
        <div class="reader-story"><button></button></div><div class="reader-ai"></div>
        <div class="book-library"><button></button></div><div class="book-cover"><img></div>
        <div class="reader-today-tools"><details><summary>Today</summary></details></div>
        <div class="reader-watch"><button></button><div class="reader-watch-card-art"></div></div>
        <div class="reader-music"><div class="frost-media-widget"></div></div>`;
      frame.append(probe);
      const style = selector => getComputedStyle(probe.querySelector(selector));
      const sample = document.createElement('span');
      document.body.append(sample);
      const siteColor = (property, token) => {
        sample.style[property] = `var(${token})`;
        return getComputedStyle(sample)[property];
      };
      const result = {
        theme: frame.dataset.readingTheme,
        eink: frame.classList.contains('reader-eink'),
        ink: getComputedStyle(frame).color,
        paper: getComputedStyle(frame).backgroundColor,
        line: getComputedStyle(frame).borderTopColor,
        nav: style('.reader-pane').backgroundColor,
        hover: style('.reader-nav button').backgroundColor,
        articleButton: style('.reader-story button').backgroundColor,
        articleInset: style('.reader-ai').backgroundColor,
        bookButton: style('.book-library button').backgroundColor,
        bookCover: style('.book-cover').backgroundColor,
        bookShadow: style('.book-cover').boxShadow,
        bookImageFilter: style('.book-cover img').filter,
        today: style('.reader-today-tools summary').backgroundColor,
        watchButton: style('.reader-watch button').backgroundColor,
        watchInset: style('.reader-watch-card-art').backgroundColor,
        widgetText: style('.frost-media-widget').color,
        widgetSurface: style('.frost-media-widget').backgroundColor,
        site: {
          ink: siteColor('color', '--text'),
          paper: siteColor('backgroundColor', '--surface-raised'),
          line: siteColor('color', '--border'),
          nav: siteColor('backgroundColor', '--surface-nav'),
          hover: siteColor('backgroundColor', '--surface-hover'),
          control: siteColor('backgroundColor', '--surface-control'),
          inset: siteColor('backgroundColor', '--surface-inset'),
          card: siteColor('backgroundColor', '--card-bg'),
        },
      };
      probe.remove();
      sample.remove();
      return result;
    });
    const colors = expected || actual.site;
    assert.equal(actual.theme, reading);
    assert.equal(actual.eink, reading === 'eink');
    assert.equal(actual.ink, colors.ink);
    assert.equal(actual.paper, colors.paper);
    assert.equal(actual.line, colors.line);
    assert.equal(actual.nav, colors.nav);
    assert.equal(actual.hover, colors.hover);
    for (const key of ['articleButton', 'bookButton', 'today', 'watchButton']) assert.equal(actual[key], colors.control, key);
    for (const key of ['articleInset', 'bookCover', 'watchInset']) assert.equal(actual[key], colors.inset, key);
    assert.equal(actual.widgetText, actual.site.ink, 'shared widget retains site text');
    assert.equal(actual.widgetSurface, actual.site.card, 'shared widget retains site surface');
    assert.equal(actual.bookShadow === 'none', reading === 'eink');
    assert.equal(actual.bookImageFilter, reading === 'eink' ? 'grayscale(1) contrast(1.3)' : 'none');
  }

  const light = { ink: 'rgb(0, 0, 0)', paper: 'rgb(255, 255, 255)', line: 'rgb(119, 119, 119)',
    nav: 'rgb(255, 255, 255)', hover: 'rgb(238, 238, 238)',
    control: 'rgb(255, 255, 255)', inset: 'rgb(255, 255, 255)' };
  const dark = { ink: 'rgb(247, 247, 247)', paper: 'rgb(21, 21, 21)', line: 'rgb(119, 119, 119)',
    nav: 'rgb(28, 28, 28)', hover: 'rgb(51, 51, 51)',
    control: 'rgb(34, 34, 34)', inset: 'rgb(28, 28, 28)' };
  await setReadingTheme('site');
  await check('light', 'site');
  await check('dark', 'site');
  await setReadingTheme('light');
  await check('dark', 'light', light);
  await setReadingTheme('dark');
  await check('light', 'dark', dark);
  await setReadingTheme('eink');
  await check('dark', 'eink', { ...light, line: 'rgb(0, 0, 0)' });
  await setReadingTheme('site');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
}

module.exports = { assertReaderThemeAppearance };
