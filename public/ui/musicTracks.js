(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SNFXMusicTracks = factory();
})(typeof window === 'undefined' ? globalThis : window, function () {
  'use strict';
  const titles = Object.freeze({
    'background.mp3': 'Background',
    'Massive-attack-paradise-circus.mp3': 'Background Massive',
    'James_Morris_ft._Davey_-_Shadows.mp3': 'Background Shadows',
    'Ivan_Stabile_-_Hanuman_WpX_Melodramatic_Remix.mp3': 'Background Human',
  });

  function title(filename) {
    return titles[filename] || filename
      .replace(/\.(?:mp3|wav|ogg|webm|m4a|aac)$/i, '')
      .replace(/_/g, ' ')
      .replace(/\s+-\s+/g, ' - ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function songFilename(track) {
    return track.source === 'platform'
      ? track.id.slice('platform:'.length)
      : `instance-${track.id.slice('instance:'.length)}`;
  }

  return { title, songFilename };
});
