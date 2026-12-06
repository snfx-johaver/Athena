'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'communication', 'contactsQuality.js'), 'utf8');
const { normalisePhone, formatPhone, normaliseEmail, normaliseName, contactIssues, matchContacts,
  analyseContacts, appleReview, recordKey, microsoftDraft } = new Function(source.replace(/^export /gm, '')
    + '\nreturn { normalisePhone, formatPhone, normaliseEmail, normaliseName, contactIssues, matchContacts, analyseContacts, appleReview, recordKey, microsoftDraft };')();
const data = (extra = {}) => ({ givenName: 'Jan', familyName: 'van der Berg', phones: [], emails: [], ...extra });
const row = (id, provider, extra = {}, other = []) => ({ account: { id: provider, provider },
  contact: { id, data: data(extra), extra: other } });
const phone = value => ({ value, label: 'mobile' });
const email = value => ({ value, label: '' });
test('NL local, 00 and optional trunk prefixes normalize without changing Calls behavior', () => {
  for (const value of ['06 2439 9199', '0031 6 2439 9199', '+31 (0)6 2439 9199']) assert.equal(normalisePhone(value), '+31624399199');
  assert.equal(normalisePhone('+31 6 2439 9199', ''), '+31624399199');
  assert.equal(normalisePhone('06 2439 9199', ''), '');
  assert.equal(normalisePhone('0031624399199', ''), '');
  assert.equal(normalisePhone('020 123 4567'), '+31201234567');
});
test('invalid phones and unsupported local regions do not invent international numbers', () => {
  for (const value of ['123', 'extension 12', '+000123456789', '06ABC12345', '']) assert.equal(normalisePhone(value), '');
  assert.equal(normalisePhone('0201234567', 'US'), '');
});
test('phone display and email normalization preserve readable and comparable values', () => {
  assert.equal(formatPhone('+31624399199'), '+31 6 2439 9199');
  assert.equal(normaliseEmail(' JAN@Example.test '), 'jan@example.test');
});
test('Dutch surname particles, accents and apostrophes normalize consistently', () => {
  for (const particle of ['van', 'de', 'der', 'den', 'van de', 'van der', 'ter', 'ten', "'t", '\u2019t']) {
    assert.equal(normaliseName(`Jos\u00e9 ${particle} Berg`), 'jose berg');
  }
});
test('quality checks have stable codes and proposed phone/name fixes', () => {
  const issues = contactIssues(data({ displayName: 'Jan Berg Berg', middleName: 'van der',
    phones: [phone('06 2439 9199')], company: 'EXAMPLE', jobTitle: 'DIRECTOR' }));
  assert.deepEqual(issues.map(i => i.code), ['missing-email', 'phone-format', 'caps-company', 'caps-jobTitle', 'repeated-surname', 'surname-middle']);
  assert.equal(issues.find(i => i.code === 'phone-format').suggested.phones[0].value, '+31624399199');
  assert.equal(issues.find(i => i.code === 'repeated-surname').suggested.displayName, 'Jan Berg');
  assert(contactIssues({}).some(i => i.code === 'missing-name'));
});
test('same phone or trimmed case-insensitive email is a strong match', () => {
  assert.equal(matchContacts(data({ phones: [phone('0624399199')] }), data({ phones: [phone('+31624399199')] })).score, 'strong');
  assert.equal(matchContacts(data({ emails: [email('JAN@example.test')] }), data({ emails: [email(' jan@example.test ')] })).score, 'strong');
});
test('similar names plus company or email domain are medium matches', () => {
  assert.equal(matchContacts(data({ company: 'Example' }), data({ familyName: 'van de Berg', company: 'EXAMPLE' })).score, 'medium');
  assert.equal(matchContacts(data({ emails: [email('jan@example.test')] }), data({ emails: [email('j.berg@example.test')] })).score, 'medium');
});
test('similar names alone are weak and unrelated contacts do not match', () => {
  assert.equal(matchContacts(data(), data({ familyName: 'Berg' })).score, 'weak');
  assert.equal(matchContacts(data({ familyName: 'Jansen' }), data({ familyName: 'Janssen' })).score, 'weak');
  assert.equal(matchContacts(data(), data({ givenName: 'Piet', familyName: 'Smit' })), null);
});
test('union-find connects A-phone-B-email-C into one group', () => {
  const rows = [row('a', 'apple', { phones: [phone('+31624399199')] }),
    row('b', 'google', { phones: [phone('+31624399199')], emails: [email('jan@example.test')] }),
    row('c', 'microsoft', { givenName: 'J', emails: [email('jan@example.test')] })];
  const result = analyseContacts(rows);
  assert.equal(result.groups.length, 1); assert.equal(result.groups[0].rows.length, 3);
  assert.equal(result.groups[0].score, 'strong');
});
test('persisted dismissed pairs remain separate even with a transitive match', () => {
  const rows = [row('a', 'apple'), row('b', 'google'), row('c', 'microsoft')];
  const pairs = JSON.parse(JSON.stringify([[recordKey(rows[0]), recordKey(rows[2])]]));
  const result = analyseContacts(rows, pairs);
  assert(!result.groups.some(g => g.rows.includes(rows[0]) && g.rows.includes(rows[2])));
  assert.equal(appleReview(rows, [[recordKey(rows[0]), recordKey(rows[2])]])[0].category, 'apple-only');
});
test('Apple category is covered only for a unique strong match with no extra information', () => {
  const rows = [row('a', 'apple', { phones: [phone('0624399199')] }),
    row('m', 'microsoft', { phones: [phone('+31624399199')] })];
  assert.equal(appleReview(rows)[0].category, 'covered');
});
test('Apple additions and provider-only information are never declared covered', () => {
  const microsoft = row('m', 'microsoft', { phones: [phone('+31624399199')] });
  for (const extra of [{ emails: [email('jan@example.test')] }, { notes: 'Extra context' },
    { addresses: [{ street: 'Main street' }] }, { websites: [{ value: 'https://example.test' }] }, { birthday: '1604-01-01' }]) {
    const review = appleReview([row('a', 'apple', { phones: [phone('+31624399199')], ...extra }), microsoft])[0];
    assert.equal(review.category, 'adds-information'); assert.equal(Object.keys(review.missing).length, 1);
  }
  assert.equal(appleReview([row('a', 'apple', { phones: [phone('+31624399199')] }, ['PHOTO']), microsoft])[0].category, 'adds-information');
});
test('Apple-only includes absent, weak and ambiguous matches, and dismissed strong pairs', () => {
  const a = row('a', 'apple', { phones: [phone('+31624399199')] });
  const m = row('m', 'microsoft', { phones: [phone('+31624399199')] });
  assert.equal(appleReview([a])[0].category, 'apple-only');
  assert.equal(appleReview([row('a', 'apple'), row('m', 'microsoft')])[0].category, 'apple-only');
  assert.equal(appleReview([a, m, { ...m, contact: { ...m.contact, id: 'm2' } }])[0].category, 'apple-only');
  assert.equal(appleReview([a, m], [[recordKey(a), recordKey(m)]])[0].category, 'apple-only');
});
test('Microsoft suggestions respect field and per-label limits without overwriting values', () => {
  const caps = require('../lib/communicationContactsModel.cjs').capabilities('microsoft');
  const target = data({ phones: [phone('+31611111111')], emails: [email('a@e.test'), email('b@e.test')],
    addresses: [{ label: 'home', street: 'Existing' }], birthday: '2000-01-01', notes: 'Existing' });
  const source = data({ phones: Array.from({ length: 6 }, (_, i) => phone('+3162222222' + i)),
    emails: [email('c@e.test'), email('d@e.test')], addresses: ['home', 'business', 'other'].map(label => ({ label, street: label })),
    birthday: '2001-01-01', notes: 'New information' });
  const result = microsoftDraft(source, target, caps);
  assert.equal(result.patch.phones.length, 5); assert.equal(result.patch.emails.length, 3); assert.equal(result.patch.addresses.length, 3);
  assert.equal(result.patch.phones.filter(p => p.label === 'mobile').length, 1);
  assert.equal(result.patch.birthday, undefined); assert.equal(result.patch.notes, 'Existing\n\nNew information');
  assert.deepEqual(result.blocked.sort(), ['addresses', 'birthday', 'emails', 'phones']);
  assert.equal(target.phones.length, 1, 'pure suggestions never mutate the original record');
});
test('dismissals survive the existing layout validator and Health stays optional', () => {
  const { defaultColumns, validateContactsConfig } = require('../public/js/communication/contactsConfig');
  const { validateWidgetLayout } = require('../lib/widgetLayout');
  const pairs = [[recordKey(row('a', 'apple')), recordKey(row('m', 'microsoft'))]];
  const config = { columns: defaultColumns(), savedLayouts: [], defaultLayoutId: '', dismissedPairs: pairs };
  const layout = validateWidgetLayout({ columns: { left: 1, right: 1 }, widgets: {}, contacts: config });
  assert.deepEqual(layout.contacts.dismissedPairs, pairs);
  assert(!layout.contacts.columns.some(column => column.key === 'health'));
  assert(validateContactsConfig({ ...config, columns: [...config.columns, { key: 'health', width: 180 }] }).columns.some(c => c.key === 'health'));
  assert.throws(() => validateContactsConfig({ ...config, dismissedPairs: [[pairs[0][0], pairs[0][0]]] }), /dismissed/);
});
