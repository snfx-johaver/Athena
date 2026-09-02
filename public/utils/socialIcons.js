/*
 * The social icon set, shared by the public site, the admin editor and the
 * server sanitiser.
 *
 * WHY THIS FILE EXISTS
 *
 * The icon beside a contact link used to be DERIVED and nothing else: app.js
 * held this map privately and picked an entry by lowercasing the link's name.
 * That is a reasonable default and a poor ceiling -- an author who wanted the
 * GitHub glyph on a link named "Source" had no way to ask for it.
 *
 * The obvious fix, letting the editor send an `icon`, was already half-built
 * and silently broken: the server's socials sanitiser rebuilt each row as
 * `{name, url}`, so an `icon` field was DROPPED ON THE WAY IN. The author
 * would pick an icon, see "Saved", reload, and find it gone. No error, no log
 * line -- the field simply ceased to exist between the request and the disk.
 *
 * So the field is now accepted, and it is constrained to this set. That
 * constraint is only worth anything if both sides agree on what the set IS,
 * and two hand-maintained lists in different languages is precisely how they
 * stop agreeing. Hence one file, loaded by the browser as a plain script and
 * by the server through lib/socialIcons.js. tests/social-icon-choice.js
 * asserts the two really are the same object, so a copy made "temporarily" in
 * either place fails the build rather than drifting quietly.
 *
 * 'auto' is a first-class value, not the absence of one. It means "keep
 * deriving from the name and URL", which is what every stored row does today,
 * so it is also the default: an existing row that has never heard of this
 * field renders exactly as it did before.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.snfxSocialIcons = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // The markup, keyed by choice name. These strings are injected into the page
  // as HTML, so nothing author-controlled may ever reach them -- which is the
  // second reason the stored value is constrained to a key of this object
  // rather than kept as free text.
  var MARKUP = {
    linkedin: '<svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16"><path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 01-2.063-2.065 2.064 2.064 0 112.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"/></svg>',
    github: '<svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16"><path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></svg>',
    xbox: '<svg viewBox="0 0 16 16" fill="currentColor" width="16" height="16"><path d="M7.202 15.967a8 8 0 0 1-3.552-1.26c-.898-.585-1.101-.826-1.101-1.306 0-.965 1.062-2.656 2.879-4.583C6.459 7.723 7.897 6.44 8.052 6.475c.302.068 2.718 2.423 3.622 3.531 1.43 1.753 2.088 3.189 1.754 3.829-.254.486-1.83 1.437-2.987 1.802-.954.301-2.207.429-3.239.33zm-5.866-3.57C.589 11.253.212 10.127.03 8.497c-.06-.539-.038-.846.137-1.95.218-1.377 1.002-3.103 1.913-4.214.231-.283.38-.335.715-.249.389.1 1.178.49 1.892.933l.827.514-.655.822C3.646 5.878 2.403 8.22 1.643 10.544c-.271.827-.298 1.02-.307 1.852zm13.328 0c-.009-.832-.036-1.025-.307-1.852-.76-2.324-2.003-4.666-3.216-6.19l-.655-.823.827-.514c.714-.442 1.503-.833 1.892-.933.334-.086.484-.034.715.249.911 1.111 1.695 2.837 1.913 4.214.175 1.104.197 1.411.137 1.95-.182 1.63-.559 2.756-1.306 3.9zM8.005 1.072c-.385-.006-.769.048-1.137.16-.76.232-1.474.704-2.012 1.328l-.31.36.69.43c.381.237 1.044.678 1.477.982l.787.552.787-.552c.433-.304 1.096-.745 1.477-.982l.69-.43-.31-.36c-.538-.624-1.252-1.096-2.012-1.328a3.78 3.78 0 0 0-1.137-.16z"/></svg>',
    twitter: '<svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>',
    instagram: '<svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16"><path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zM12 0C8.741 0 8.333.014 7.053.072 2.695.272.273 2.69.073 7.052.014 8.333 0 8.741 0 12c0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98C8.333 23.986 8.741 24 12 24c3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98C15.668.014 15.259 0 12 0zm0 5.838a6.162 6.162 0 100 12.324 6.162 6.162 0 000-12.324zM12 16a4 4 0 110-8 4 4 0 010 8zm6.406-11.845a1.44 1.44 0 100 2.881 1.44 1.44 0 000-2.881z"/></svg>',
    youtube: '<svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16"><path d="M23.498 6.186a3.016 3.016 0 00-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 00.502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 002.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 002.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/></svg>',
    email: '<svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16"><path d="M20 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 4l-8 5-8-5V6l8 5 8-5v2z"/></svg>'
  };

  var AUTO = 'auto';

  // Sorted so the admin dropdown and the server's error message list them in
  // the same order without either side re-sorting. Derived from MARKUP rather
  // than typed out again: adding a glyph to the map is enough to offer it.
  var ICON_NAMES = Object.keys(MARKUP).sort();

  // Every value the stored `icon` field may hold, 'auto' included.
  var ICON_CHOICES = [AUTO].concat(ICON_NAMES);

  function isIconChoice(value) {
    return typeof value === 'string' && ICON_CHOICES.indexOf(value) !== -1;
  }

  /**
   * The key this link would resolve to with no explicit choice: the old
   * derivation, unchanged, so 'auto' keeps meaning exactly what the site did
   * before the field existed. Returns '' when nothing matches -- an unknown
   * name has never had an icon and still does not get one.
   */
  function deriveIconName(name, url) {
    var key = String(name == null ? '' : name).toLowerCase().trim();
    var href = String(url == null ? '' : url).toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(MARKUP, key) &&
        (key.indexOf('xbox') !== -1 || href.indexOf('xbox.com') !== -1)) {
      return 'xbox';
    }
    return Object.prototype.hasOwnProperty.call(MARKUP, key) ? key : '';
  }

  function getSocialIcon(name, url) {
    return MARKUP[deriveIconName(name, url)] || '';
  }

  /**
   * The markup for one stored social row.
   *
   * An explicit, valid choice wins. Anything else -- absent, 'auto', or a
   * value the server would have rejected -- falls back to derivation, so a row
   * that somehow carries a bad icon still renders its default rather than
   * rendering nothing.
   */
  function resolveSocialIcon(social) {
    var row = social || {};
    var choice = row.icon;
    if (typeof choice === 'string' && choice !== AUTO &&
        Object.prototype.hasOwnProperty.call(MARKUP, choice)) {
      return MARKUP[choice];
    }
    return getSocialIcon(row.name, row.url);
  }

  return {
    markup: MARKUP,
    AUTO: AUTO,
    ICON_NAMES: ICON_NAMES,
    ICON_CHOICES: ICON_CHOICES,
    isIconChoice: isIconChoice,
    deriveIconName: deriveIconName,
    getSocialIcon: getSocialIcon,
    resolveSocialIcon: resolveSocialIcon,
  };
});
