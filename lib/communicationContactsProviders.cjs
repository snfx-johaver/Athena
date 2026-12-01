'use strict';
const { randomUUID } = require('node:crypto');
const { contact, fail, capabilities, validateData, populated, digest } = require('./communicationContactsModel.cjs');
const GOOGLE_FIELDS = 'addresses,biographies,birthdays,calendarUrls,clientData,emailAddresses,events,externalIds,genders,imClients,interests,locales,locations,memberships,metadata,miscKeywords,names,nicknames,occupations,organizations,phoneNumbers,photos,relations,sipAddresses,skills,urls,userDefined';
const GOOGLE = 'https://people.googleapis.com/v1/';
const GRAPH = 'https://graph.microsoft.com/v1.0/me/contacts';
const list = value => Array.isArray(value) ? value : [];
const clean = value => value == null ? '' : String(value);
const date = value => value && value.month && value.day ? `${String(value.year || 1604).padStart(4, '0')}-${String(value.month).padStart(2, '0')}-${String(value.day).padStart(2, '0')}` : '';
const labelled = (items, prop) => list(items).map(item => ({ value: clean(item[prop]), label: clean(item.type) }));
function googleContact(raw) {
  const n = raw.names?.[0] || {}, org = raw.organizations?.[0] || {};
  const data = { givenName: clean(n.givenName), middleName: clean(n.middleName), familyName: clean(n.familyName),
    prefix: clean(n.honorificPrefix), suffix: clean(n.honorificSuffix), displayName: clean(n.unstructuredName),
    nickname: clean(raw.nicknames?.[0]?.value), company: clean(org.name), department: clean(org.department), jobTitle: clean(org.title),
    emails: labelled(raw.emailAddresses, 'value'), phones: labelled(raw.phoneNumbers, 'value'), websites: labelled(raw.urls, 'value'),
    addresses: list(raw.addresses).map(a => ({ label: clean(a.type), street: clean(a.streetAddress), city: clean(a.city),
      region: clean(a.region), postalCode: clean(a.postalCode), country: clean(a.country) })),
    birthday: date(raw.birthdays?.[0]?.date), notes: clean(raw.biographies?.[0]?.value) };
  const mapped = new Set(['resourceName', 'etag', 'metadata', 'names', 'nicknames', 'organizations', 'emailAddresses', 'phoneNumbers', 'urls', 'addresses', 'birthdays', 'biographies']);
  const extra = Object.keys(raw).filter(key => !mapped.has(key) && populated(raw[key])
    && !(key === 'photos' && list(raw.photos).every(photo => photo.default)));
  for (const key of ['names', 'nicknames', 'organizations', 'birthdays', 'biographies']) if (raw[key]?.length > 1) extra.push(key + ':additional');
  const nested = {
    names: ['metadata', 'displayName', 'displayNameLastFirst', 'givenName', 'middleName', 'familyName', 'honorificPrefix', 'honorificSuffix', 'unstructuredName'],
    emailAddresses: ['metadata', 'value', 'type', 'formattedType'],
    phoneNumbers: ['metadata', 'value', 'type', 'formattedType', 'canonicalForm'],
    addresses: ['metadata', 'type', 'formattedType', 'formattedValue', 'streetAddress', 'city', 'region', 'postalCode', 'country'],
    nicknames: ['metadata', 'value', 'type'], urls: ['metadata', 'value', 'type', 'formattedType'],
  };
  for (const [key, supported] of Object.entries(nested)) for (const item of list(raw[key])) {
    for (const field of Object.keys(item)) if (!supported.includes(field) && populated(item[field])) extra.push(key + ':' + field);
  }
  if (raw.addresses?.some(a => a.poBox || a.extendedAddress)) extra.push('addresses:poBox/extendedAddress');
  if (raw.birthdays?.some(b => b.text)) extra.push('birthdays:text');
  if (org.jobDescription || org.domain || org.symbol || org.location || org.startDate || org.endDate) extra.push('organizations:additional-fields');
  return { ...contact(raw.resourceName, raw.etag, data, extra), sourceFingerprint: digest(raw) };
}
function googleChanges(data, raw = {}) {
  const out = {}, has = key => Object.hasOwn(data, key);
  if (['displayName', 'givenName', 'middleName', 'familyName', 'prefix', 'suffix'].some(has)) {
    const n = { ...(raw.names?.[0] || {}) };
    for (const [key, target] of Object.entries({ displayName: 'unstructuredName', givenName: 'givenName', middleName: 'middleName', familyName: 'familyName', prefix: 'honorificPrefix', suffix: 'honorificSuffix' })) {
      if (has(key)) n[target] = data[key];
    }
    out.names = [n, ...list(raw.names).slice(1)];
  }
  for (const [key, target] of Object.entries({ nickname: 'nicknames', notes: 'biographies' })) if (has(key)) {
    out[target] = [{ ...(raw[target]?.[0] || {}), value: data[key], ...(key === 'notes' ? { contentType: 'TEXT_PLAIN' } : {}) }, ...list(raw[target]).slice(1)];
  }
  for (const [key, target] of Object.entries({ emails: 'emailAddresses', phones: 'phoneNumbers', websites: 'urls' })) if (has(key)) {
    out[target] = data[key].map((item, index) => ({ ...(raw[target]?.[index] || {}), value: item.value, type: item.label }));
  }
  if (has('addresses')) out.addresses = data.addresses.map((a, index) => ({ ...(raw.addresses?.[index] || {}), type: a.label, streetAddress: a.street,
    city: a.city, region: a.region, postalCode: a.postalCode, country: a.country }));
  if (['company', 'department', 'jobTitle'].some(has)) {
    const org = { ...(raw.organizations?.[0] || {}) };
    for (const [key, target] of Object.entries({ company: 'name', department: 'department', jobTitle: 'title' })) if (has(key)) org[target] = data[key];
    out.organizations = [org, ...list(raw.organizations).slice(1)];
  }
  if (has('birthday')) {
    const [year, month, day] = data.birthday.split('-').map(Number);
    out.birthdays = data.birthday ? [{ date: { ...(year === 1604 ? {} : { year }), month, day } }, ...list(raw.birthdays).slice(1)] : [];
  }
  return out;
}
function microsoftContact(raw) {
  const addresses = [];
  for (const type of ['home', 'business', 'other']) {
    const a = raw[type + 'Address'];
    if (a && Object.values(a).some(Boolean)) addresses.push({ label: type, street: clean(a.street), city: clean(a.city),
      region: clean(a.state), postalCode: clean(a.postalCode), country: clean(a.countryOrRegion) });
  }
  const data = { displayName: clean(raw.displayName), givenName: clean(raw.givenName), middleName: clean(raw.middleName),
    familyName: clean(raw.surname), prefix: clean(raw.title), suffix: clean(raw.generation), nickname: clean(raw.nickName),
    company: clean(raw.companyName), department: clean(raw.department), jobTitle: clean(raw.jobTitle), office: clean(raw.officeLocation),
    emails: list(raw.emailAddresses).map(a => ({ value: a.address, label: '' })),
    phones: [...list(raw.homePhones).map(value => ({ value, label: 'home' })), ...list(raw.businessPhones).map(value => ({ value, label: 'business' })),
      ...(raw.mobilePhone ? [{ value: raw.mobilePhone, label: 'mobile' }] : [])], addresses,
    birthday: clean(raw.birthday).slice(0, 10), websites: raw.businessHomePage ? [{ value: raw.businessHomePage, label: 'business' }] : [],
    notes: clean(raw.personalNotes) };
  const handled = new Set(['id', '@odata.etag', '@odata.context', 'changeKey', 'parentFolderId', 'createdDateTime', 'lastModifiedDateTime',
    'displayName', 'givenName', 'middleName', 'surname', 'title', 'generation', 'nickName', 'companyName', 'department', 'jobTitle',
    'officeLocation', 'emailAddresses', 'homePhones', 'businessPhones', 'mobilePhone', 'homeAddress', 'businessAddress', 'otherAddress', 'birthday', 'businessHomePage', 'personalNotes', 'fileAs']);
  const extra = Object.keys(raw).filter(key => !handled.has(key) && populated(raw[key]));
  if (raw.fileAs && raw.fileAs !== raw.displayName) extra.push('fileAs');
  if (raw.emailAddresses?.some(a => a.name && a.name !== a.address)) extra.push('emailAddresses:displayNames');
  return contact(raw.id, raw['@odata.etag'] || (raw.changeKey ? 'W/"' + raw.changeKey + '"' : ''), data, extra);
}
function microsoftChanges(data, raw = {}) {
  const out = {};
  if (raw.displayName && !Object.hasOwn(data, 'displayName')) out.displayName = raw.displayName;
  const keys = { displayName: 'displayName', givenName: 'givenName', middleName: 'middleName', familyName: 'surname',
    prefix: 'title', suffix: 'generation', nickname: 'nickName', company: 'companyName', department: 'department',
    jobTitle: 'jobTitle', office: 'officeLocation', notes: 'personalNotes' };
  for (const [key, target] of Object.entries(keys)) if (Object.hasOwn(data, key)) out[target] = data[key];
  if (data.emails) out.emailAddresses = data.emails.map((item, index) => ({ address: item.value,
    name: raw.emailAddresses?.[index]?.name || item.value }));
  if (data.phones) {
    out.homePhones = data.phones.filter(p => p.label === 'home').map(p => p.value);
    out.businessPhones = data.phones.filter(p => p.label === 'business').map(p => p.value);
    out.mobilePhone = data.phones.find(p => p.label === 'mobile')?.value || null;
  }
  if (data.addresses) for (const type of ['home', 'business', 'other']) {
    const a = data.addresses.find(item => item.label === type);
    out[type + 'Address'] = a ? { street: a.street, city: a.city, state: a.region, postalCode: a.postalCode, countryOrRegion: a.country }
      : { street: '', city: '', state: '', postalCode: '', countryOrRegion: '' };
  }
  if (data.websites) out.businessHomePage = data.websites[0]?.value || '';
  if (Object.hasOwn(data, 'birthday')) out.birthday = data.birthday ? data.birthday + 'T00:00:00Z' : null;
  return out;
}
const escapeCard = value => clean(value).replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/;/g, '\\;').replace(/,/g, '\\,');
const unescapeCard = value => value.replace(/\\[nN]/g, '\n').replace(/\\([\\;,])/g, '$1');
const splitCard = value => {
  const parts = []; let part = '', escaped = false;
  for (const char of value) {
    if (char === ';' && !escaped) { parts.push(unescapeCard(part)); part = ''; }
    else part += char;
    escaped = char === '\\' ? !escaped : false;
  }
  parts.push(unescapeCard(part));
  return parts;
};
const CARD_KEYS = { FN: ['displayName'], N: ['familyName', 'givenName', 'middleName', 'prefix', 'suffix'],
  NICKNAME: ['nickname'], ORG: ['company', 'department'], TITLE: ['jobTitle'], EMAIL: ['emails'],
  TEL: ['phones'], ADR: ['addresses'], BDAY: ['birthday'], URL: ['websites'], NOTE: ['notes'] };
function parseCard(cardText) {
  if (typeof cardText !== 'string') fail('contacts-invalid-vcard');
  if (!/^BEGIN:VCARD\r?\n/i.test(cardText) || !/\r?\nEND:VCARD\r?\n?$/i.test(cardText)) fail('contacts-invalid-vcard');
  const lines = cardText.replace(/\r?\n[ \t]/g, '').split(/\r?\n/).filter(Boolean);
  if (!lines.some(line => /^VERSION:(?:3\.0|4\.0)$/i.test(line))) fail('contacts-unsupported-vcard-version');
  return lines.map(line => {
    let colon = -1, quoted = false, escaped = false;
    for (let index = 0; index < line.length; index++) {
      const char = line[index];
      if (char === '"' && !escaped) quoted = !quoted;
      if (char === ':' && !quoted && !escaped) { colon = index; break; }
      escaped = char === '\\' ? !escaped : false;
    }
    if (colon < 1) fail('contacts-invalid-vcard');
    const head = line.slice(0, colon), name = head.split(';')[0].split('.').pop().toUpperCase();
    const type = /;TYPE=(?:"([^"]*)"|([^;]*))/i.exec(head);
    return { line, name, value: line.slice(colon + 1), label: type ? (type[1] || type[2]).split(',').filter(t => t.toLowerCase() !== 'pref').join(',').toLowerCase() : '' };
  });
}
function appleContact(url, etag, cardText) {
  const data = {}, extra = [], lines = parseCard(cardText), seen = new Set();
  for (const item of lines) {
    const fields = CARD_KEYS[item.name], value = unescapeCard(item.value);
    if (!fields) {
      if (!['BEGIN', 'END', 'VERSION', 'UID', 'REV', 'PRODID'].includes(item.name)) extra.push(item.name);
      continue;
    }
    if (seen.has(item.name) && !['EMAIL', 'TEL', 'ADR', 'URL'].includes(item.name)) { extra.push(item.name + ':additional'); continue; }
    seen.add(item.name);
    if (['N', 'ORG', 'NICKNAME'].includes(item.name) && /(^|[^\\])(?:\\\\)*,/.test(item.value)) extra.push(item.name + ':list-values');
    if (['EMAIL', 'TEL', 'URL'].includes(item.name)) {
      (data[fields[0]] ||= []).push({ value, label: item.label });
    } else if (item.name === 'ADR') {
      const parts = splitCard(item.value);
      (data.addresses ||= []).push({ label: item.label, street: parts[2] || '', city: parts[3] || '',
        region: parts[4] || '', postalCode: parts[5] || '', country: parts[6] || '' });
      if (parts[0] || parts[1]) extra.push('ADR:poBox/extendedAddress');
    } else if (['N', 'ORG'].includes(item.name)) {
      const parts = splitCard(item.value);
      fields.forEach((field, index) => { data[field] = parts[index] || ''; });
      if (parts.length > fields.length) extra.push(item.name + ':additional-components');
    } else if (item.name === 'BDAY') {
      data.birthday = /^\d{8}$/.test(value) ? value.replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3') : value;
      if (/^--\d\d-?\d\d$/.test(value)) data.birthday = '1604-' + value.replace(/-/g, '').replace(/^(\d\d)(\d\d)$/, '$1-$2');
      if (!/^\d{4}-\d\d-\d\d$/.test(data.birthday)) { data.birthday = ''; extra.push('BDAY:nonstandard'); }
    } else data[fields[0]] = value;
  }
  return contact(url, etag, data, extra);
}
function appleChanges(data, cardText) {
  const old = cardText ? parseCard(cardText) : [], lines = ['BEGIN:VCARD', old.find(item => item.name === 'VERSION')?.line || 'VERSION:3.0'];
  const changed = new Set(Object.keys(CARD_KEYS).filter(name => CARD_KEYS[name].some(key => Object.hasOwn(data, key))));
  for (const item of old) if (!['BEGIN', 'END', 'VERSION'].includes(item.name) && !changed.has(item.name)) lines.push(item.line);
  if (!old.some(item => item.name === 'UID')) lines.push('UID:' + randomUUID());
  for (const name of changed) {
    const fields = CARD_KEYS[name];
    if (['N', 'ORG'].includes(name)) {
      const previous = old.find(item => item.name === name), parts = previous ? splitCard(previous.value) : [];
      fields.forEach((key, index) => { if (Object.hasOwn(data, key)) parts[index] = data[key]; });
      lines.push(name + ':' + parts.map(escapeCard).join(';'));
    } else if (['EMAIL', 'TEL', 'URL', 'ADR'].includes(name)) {
      for (const [index, item] of data[fields[0]].entries()) {
        if (!/^[a-z0-9, _-]*$/i.test(item.label)) fail('contacts-invalid-vcard-label');
        const previous = old.filter(value => value.name === name)[index];
        const previousHead = previous?.line.slice(0, previous.line.indexOf(':'));
        const header = previous && item.label === previous.label ? previousHead
          : (previousHead || name).replace(/;TYPE=(?:"[^"]*"|[^;]*)/ig, '') + (item.label ? ';TYPE="' + item.label + '"' : '');
        const parts = previous && name === 'ADR' ? splitCard(previous.value) : [];
        lines.push(header + ':' + (name === 'ADR' ? [parts[0] || '', parts[1] || '', item.street, item.city, item.region, item.postalCode, item.country].map(escapeCard).join(';') : escapeCard(item.value)));
      }
    } else lines.push(name + ':' + escapeCard(name === 'BDAY' && data.birthday.startsWith('1604-') ? '--' + data.birthday.slice(5) : data[fields[0]]));
    if (!['EMAIL', 'TEL', 'URL', 'ADR'].includes(name)) {
      for (const duplicate of old.filter(item => item.name === name).slice(1)) lines.push(duplicate.line);
    }
  }
  if (!lines.some(line => line.startsWith('FN:'))) lines.push('FN:' + escapeCard([data.givenName, data.familyName].filter(Boolean).join(' ') || data.company || data.emails?.[0]?.value || 'Contact'));
  lines.push('END:VCARD', '');
  return lines.map(line => {
    let result = '', chunk = '';
    for (const char of line) {
      if (Buffer.byteLength(chunk + char) > 73) { result += chunk + '\r\n '; chunk = ''; }
      chunk += char;
    }
    return result + chunk;
  }).join('\r\n');
}
function safeAppleUrl(value, collection) {
  let url;
  try { url = new URL(value, collection); } catch { fail('contacts-invalid-carddav-url'); }
  if (url.protocol !== 'https:' || !/^(?:p\d+-)?contacts\.icloud\.com$/.test(url.hostname)
    || url.port || url.username || url.password || url.search || url.hash || /%(?:2f|5c|2e)/i.test(url.pathname)
    || collection && (url.origin !== new URL(collection).origin || !url.pathname.startsWith(new URL(collection).pathname))) fail('contacts-invalid-carddav-url');
  return url.href;
}
function parseDav(content) {
  if (/<!DOCTYPE|<!ENTITY/i.test(content)) fail('contacts-invalid-carddav-response');
  const { XMLParser, XMLValidator } = require('fast-xml-parser');
  if (XMLValidator.validate(content) !== true) fail('contacts-invalid-carddav-response');
  return new XMLParser({ removeNSPrefix: true, parseTagValue: false, trimValues: false, htmlEntities: true }).parse(content);
}
async function discoverAppleCollection({ credential, fetchImpl = fetch, assertCurrent, signal }) {
  const auth = 'Basic ' + Buffer.from(credential.username + ':' + credential.appSpecificPassword).toString('base64');
  async function propfind(target, prop, depth = '0') {
    let url = safeAppleUrl(target);
    for (let attempt = 0; attempt < 3; attempt++) {
      assertCurrent();
      const response = await fetchImpl(url, { method: 'PROPFIND', redirect: 'manual',
        signal: AbortSignal.any([AbortSignal.timeout(20000), ...(signal ? [signal] : [])]),
        headers: { Authorization: auth, Depth: depth, 'Content-Type': 'application/xml; charset=utf-8' },
        body: `<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav"><d:prop>${prop}</d:prop></d:propfind>` });
      assertCurrent();
      if ([301, 302, 307, 308].includes(response.status)) {
        url = safeAppleUrl(new URL(response.headers.get('location'), url).href);
        await response.body?.cancel();
        continue;
      }
      if (response.status !== 207) { await response.body?.cancel(); fail('contacts-carddav-discovery-failed'); }
      const reader = response.body.getReader(), chunks = []; let size = 0;
      try {
        while (true) {
          const next = await reader.read(); if (next.done) break;
          size += next.value.byteLength;
          if (size > 1024 * 1024) fail('contacts-provider-response-too-large');
          chunks.push(Buffer.from(next.value));
        }
      } finally { await reader.cancel(); }
      const xml = parseDav(Buffer.concat(chunks).toString('utf8')), entries = xml.multistatus?.response;
      if (!xml.multistatus || !entries) fail('contacts-carddav-discovery-failed');
      return { url, entries: (Array.isArray(entries) ? entries : [entries]).map(entry => ({
        href: entry.href,
        props: Object.assign({}, ...(Array.isArray(entry.propstat) ? entry.propstat : [entry.propstat])
          .filter(part => /^HTTP\/[\d.]+ 200(?: |$)/.test(part?.status || '')).map(part => part.prop)),
      })) };
    }
    fail('contacts-carddav-discovery-failed');
  }
  const principal = await propfind('https://contacts.icloud.com/', '<d:current-user-principal/>');
  const principalHref = principal.entries[0]?.props['current-user-principal']?.href;
  if (typeof principalHref !== 'string') fail('contacts-carddav-discovery-failed');
  const home = await propfind(new URL(principalHref, principal.url).href, '<c:addressbook-home-set/>');
  const homeHref = home.entries[0]?.props['addressbook-home-set']?.href;
  if (typeof homeHref !== 'string') fail('contacts-carddav-discovery-failed');
  const books = await propfind(new URL(homeHref, home.url).href, '<d:resourcetype/>', '1');
  const collections = books.entries.filter(entry => entry.props.resourcetype
    && Object.hasOwn(entry.props.resourcetype, 'addressbook'));
  if (collections.length !== 1) fail('contacts-explicit-addressbook-required');
  const url = safeAppleUrl(new URL(collections[0].href, books.url).href);
  if (!url.endsWith('/')) fail('contacts-carddav-collection-required');
  return url;
}
function createProvider({ account, credential, fetchImpl = fetch, assertCurrent, signal }) {
  const caps = capabilities(account.provider, account.writable);
  const google = account.provider === 'google', apple = account.provider === 'apple';
  const collection = apple ? safeAppleUrl(account.addressBookUrl) : null;
  if (apple && !collection.endsWith('/')) fail('contacts-carddav-collection-required');
  async function request(url, method = 'GET', body, headers = {}, raw = false) {
    assertCurrent(); signal?.throwIfAborted();
    let response;
    try {
      response = await fetchImpl(url, { method, redirect: 'error',
        signal: AbortSignal.any([AbortSignal.timeout(20000), ...(signal ? [signal] : [])]),
        headers: { Authorization: apple ? 'Basic ' + Buffer.from(credential.username + ':' + credential.appSpecificPassword).toString('base64')
          : 'Bearer ' + credential.accessToken, ...(apple ? {} : { 'Content-Type': 'application/json' }), ...headers },
        ...(body !== undefined ? { body: raw ? body : JSON.stringify(body) } : {}) });
    } catch { fail(method === 'GET' || method === 'REPORT' ? 'contacts-provider-unavailable' : 'contacts-write-uncertain'); }
    assertCurrent();
    if ([409, 412].includes(response.status)) fail('contacts-conflict');
    if (!response.ok) fail(['GET', 'REPORT'].includes(method) ? 'contacts-provider-rejected' : 'contacts-write-uncertain');
    const reader = response.body?.getReader(), chunks = []; let size = 0;
    if (reader) try {
      while (true) {
        const next = await reader.read(); if (next.done) break;
        size += next.value.byteLength;
        if (size > 8 * 1024 * 1024) fail('contacts-provider-response-too-large');
        chunks.push(Buffer.from(next.value));
      }
    } finally { await reader.cancel(); }
    const content = Buffer.concat(chunks).toString('utf8');
    assertCurrent();
    if (raw || !content) return { response, content };
    try { return { response, data: JSON.parse(content) }; } catch { fail('contacts-invalid-provider-response'); }
  }
  const resource = id => {
    if (apple) {
      const url = safeAppleUrl(id, collection);
      if (url === collection || !url.endsWith('.vcf')) fail('contacts-invalid-carddav-resource');
      return url;
    }
    if (google) {
      if (!/^people\/[A-Za-z0-9_-]+$/.test(id)) fail('contacts-invalid-provider-id');
      return GOOGLE + id;
    }
    if (typeof id !== 'string' || id.length > 2048 || !/^[A-Za-z0-9_+=/-]+$/.test(id)) fail('contacts-invalid-provider-id');
    return GRAPH + '/' + encodeURIComponent(id);
  };
  const project = google ? googleContact : microsoftContact;
  async function get(id) {
    const url = resource(id);
    if (apple) {
      const { content, response } = await request(url, 'GET', undefined, {}, true);
      return { contact: appleContact(url, response.headers.get('etag'), content), raw: content };
    }
    const { data } = await request(url + (google ? '?personFields=' + GOOGLE_FIELDS + '&sources=READ_SOURCE_TYPE_CONTACT' : '?$expand=extensions'));
    if (data.id !== id && !google || google && data.resourceName !== id) fail('contacts-provider-id-mismatch');
    const projected = project(data);
    if (!google) projected.extra.push('photo-and-nonportable-provider-metadata');
    return { contact: projected, raw: data };
  }
  async function listPage(continuation) {
    if (apple) {
      if (continuation) fail('contacts-invalid-continuation');
      const { content } = await request(collection, 'REPORT',
        '<?xml version="1.0" encoding="UTF-8"?><c:addressbook-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav"><d:prop><d:getetag/><c:address-data/></d:prop><c:filter/></c:addressbook-query>',
        { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' }, true);
      const xml = parseDav(content);
      const rawResponses = xml.multistatus?.response;
      const responses = rawResponses === undefined ? [] : Array.isArray(rawResponses) ? rawResponses : [rawResponses];
      if (!xml.multistatus || responses.length > 10000) fail('contacts-invalid-carddav-response');
      const contacts = [];
      for (const entry of responses) {
        const propstats = Array.isArray(entry.propstat) ? entry.propstat : [entry.propstat];
        const props = {};
        for (const part of propstats) {
          if (!/^HTTP\/[\d.]+ 200(?: |$)/.test(part?.status || '')) fail('contacts-partial-carddav-response');
          Object.assign(props, part.prop);
        }
        contacts.push(appleContact(resource(entry.href), props.getetag, props['address-data']));
      }
      return { contacts, continuation: '' };
    }
    let url = google ? GOOGLE + 'people/me/connections?personFields=' + GOOGLE_FIELDS + '&sources=READ_SOURCE_TYPE_CONTACT&pageSize=1000' : GRAPH + '?$top=250';
    if (continuation) {
      if (google) url += '&pageToken=' + encodeURIComponent(continuation);
      else {
        const parsed = new URL(continuation);
        if (parsed.origin !== 'https://graph.microsoft.com' || parsed.pathname !== '/v1.0/me/contacts' || parsed.username || parsed.password || parsed.hash) fail('contacts-invalid-continuation');
        url = parsed.href;
      }
    }
    const { data } = await request(url);
    const items = google ? data.connections ?? [] : data.value;
    if (!Array.isArray(items) || items.length > 1000) fail('contacts-invalid-provider-response');
    return { contacts: items.map(project), continuation: (google ? data.nextPageToken : data['@odata.nextLink']) || '' };
  }
  async function create(data) {
    validateData(data, caps);
    if (apple) {
      const url = collection + randomUUID() + '.vcf';
      await request(url, 'PUT', appleChanges(data), { 'If-None-Match': '*', 'Content-Type': 'text/vcard; charset=utf-8' }, true);
      return url;
    }
    const result = await request(google ? GOOGLE + 'people:createContact?personFields=' + GOOGLE_FIELDS : GRAPH,
      'POST', google ? googleChanges(data) : microsoftChanges(data));
    const id = google ? result.data?.resourceName : result.data?.id;
    resource(id);
    return id;
  }
  async function update(id, revision, data) {
    validateData(data, caps, true);
    const current = await get(id);
    if (current.contact.revision !== revision) fail('contacts-conflict');
    if (apple) {
      if (revision.startsWith('W/')) fail('contacts-strong-etag-required');
      await request(resource(id), 'PUT', appleChanges(data, current.raw),
        { 'If-Match': revision, 'Content-Type': 'text/vcard; charset=utf-8' }, true);
    } else if (google) {
      const changes = googleChanges(data, current.raw), mask = Object.keys(changes).join(',');
      await request(resource(id) + ':updateContact?updatePersonFields=' + mask + '&personFields=' + GOOGLE_FIELDS,
        'PATCH', { ...changes, etag: current.raw.etag, metadata: { sources: current.raw.metadata?.sources } });
    } else await request(resource(id), 'PATCH', microsoftChanges(data, current.raw), { 'If-Match': revision });
  }
  async function remove(id, revision, review = {}) {
    if (google && (review.acknowledgeNonAtomicSourceDeletion !== true
      || !/^[a-f0-9]{64}$/.test(review.expectedSourceFingerprint || ''))) fail('contacts-non-atomic-review-required');
    if (!google && !caps.delete) fail('contacts-safe-delete-unsupported');
    const current = await get(id);
    if (current.contact.revision !== revision) fail('contacts-conflict');
    if (google) {
      if (current.contact.sourceFingerprint !== review.expectedSourceFingerprint) fail('contacts-conflict');
      // deleteContact documents no precondition. The reviewed race cannot be eliminated by inventing If-Match.
      await request(resource(id) + ':deleteContact', 'DELETE');
      return;
    }
    if (apple && revision.startsWith('W/')) fail('contacts-strong-etag-required');
    await request(resource(id), 'DELETE', undefined, { 'If-Match': revision });
  }
  return { get, list: listPage, create, update, remove, capabilities: caps,
    async verifyDeleted(id) {
      // A separate authenticated read must observe 404; a successful DELETE alone is not final-state evidence.
      assertCurrent();
      const response = await fetchImpl(resource(id) + (google ? '?personFields=metadata&sources=READ_SOURCE_TYPE_CONTACT' : ''), { method: 'GET', redirect: 'error',
        signal: AbortSignal.any([AbortSignal.timeout(20000), ...(signal ? [signal] : [])]),
        headers: { Authorization: apple ? 'Basic ' + Buffer.from(credential.username + ':' + credential.appSpecificPassword).toString('base64') : 'Bearer ' + credential.accessToken } });
      assertCurrent();
      if (response.status !== 404) fail('contacts-delete-unconfirmed');
      await response.body?.cancel();
    } };
}
module.exports = { createProvider, discoverAppleCollection, googleContact, googleChanges, microsoftContact, microsoftChanges,
  parseCard, appleContact, appleChanges, safeAppleUrl };
