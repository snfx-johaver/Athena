'use strict';

function phoneIdentity(value) {
  if (typeof value !== 'string') return null;
  const jid = /^([1-9][0-9]{6,14})(?::[0-9]+)?@(s\.whatsapp\.net|c\.us)$/.exec(value);
  if (jid) return '+' + jid[1];
  const compact = value.trim().replace(/[ ().-]/g, '').replace(/^00/, '+');
  return /^\+[1-9][0-9]{6,14}$/.test(compact) ? compact : null;
}

module.exports = { phoneIdentity };
