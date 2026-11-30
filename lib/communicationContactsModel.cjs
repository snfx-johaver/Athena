'use strict';
const { createHash } = require('node:crypto');
const FIELDS = {
  displayName: 'Contact info', givenName: 'Contact info', middleName: 'Contact info', familyName: 'Contact info',
  prefix: 'Contact info', suffix: 'Contact info', nickname: 'Contact info', emails: 'Contact info', phones: 'Contact info',
  company: 'Work', department: 'Work', jobTitle: 'Work', office: 'Work', addresses: 'Address',
  birthday: 'Other', websites: 'Other', notes: 'Notes',
};
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw Object.assign(new Error(code), { code }); };
const stable = value => Array.isArray(value) ? value.map(stable) : object(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
const digest = value => createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
const text = (value, max = 32000) => typeof value === 'string' && value.length <= max
  && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
const id = value => typeof value === 'string' && /^[A-Za-z0-9._-]{1,120}$/.test(value) && !['.', '..'].includes(value);
const populated = value => Array.isArray(value) ? value.length > 0 : !!value;
const empty = () => Object.fromEntries(Object.keys(FIELDS).map(key => [key, ['emails', 'phones', 'addresses', 'websites'].includes(key) ? [] : '']));
function capabilities(provider, writable = true) {
  const fields = Object.keys(FIELDS).filter(key => provider !== 'google' && provider !== 'apple' || key !== 'office');
  return { fields, writable, create: writable, update: writable, requiresStrongEtag: provider === 'apple',
    // Google source moves require separately reviewed non-atomic deletion consent.
    delete: writable && provider !== 'google', moveSource: writable,
    nonAtomicSourceDeletion: provider === 'google',
    labels: provider === 'microsoft' ? { emails: [''], phones: ['home', 'business', 'mobile'],
      addresses: ['home', 'business', 'other'], websites: ['business'] } : null,
    limits: provider === 'microsoft' ? { emails: 3, websites: 1, phones: 5, addresses: 3 } : { emails: 100, phones: 100, addresses: 100, websites: 100 } };
}
function validateData(data, caps, partial = false) {
  if (!object(data) || Object.keys(data).some(key => !caps.fields.includes(key))) fail('contacts-unsupported-field');
  for (const [key, value] of Object.entries(data)) {
    if (['emails', 'phones', 'websites', 'addresses'].includes(key)) {
      if (!Array.isArray(value) || value.length > caps.limits[key]) fail('contacts-field-limit');
      const allowed = key === 'addresses' ? ['label', 'street', 'city', 'region', 'postalCode', 'country'] : ['value', 'label'];
      for (const item of value) {
        if (!object(item) || Object.keys(item).some(name => !allowed.includes(name))
            || allowed.some(name => !text(item[name] ?? '', 2000))
            || !text(item.label || '', 100)
            || caps.labels && !caps.labels[key].includes(item.label || '')
            || !caps.labels && !/^[a-z0-9, _-]*$/i.test(item.label || '')
            || key !== 'addresses' && !item.value?.trim()) fail('contacts-invalid-field');
      }
      if (caps.labels && key === 'phones' && ['home', 'business', 'mobile']
        .some(label => value.filter(item => item.label === label).length > (label === 'mobile' ? 1 : 2))) fail('contacts-field-limit');
      if (caps.labels && key === 'addresses' && new Set(value.map(item => item.label)).size !== value.length) fail('contacts-field-limit');
    } else if (!text(value, key === 'notes' ? 32000 : 2000)) fail('contacts-invalid-field');
    if (key === 'birthday' && value && !/^\d{4}-\d\d-\d\d$/.test(value)) fail('contacts-invalid-birthday');
    if (key === 'birthday' && value && (!Number.isFinite(Date.parse(value))
      || new Date(value).toISOString().slice(0, 10) !== value)) fail('contacts-invalid-birthday');
  }
  if (!partial && ![data.displayName, data.givenName, data.familyName, data.company, data.emails?.[0]?.value].some(Boolean)) fail('contacts-name-required');
  return data;
}
function validateRequest(input) {
  const allowed = {
    accounts: [], list: ['accountId', 'continuation'], get: ['accountId', 'contactId'],
    create: ['accountId', 'data', 'requestId'], update: ['accountId', 'contactId', 'expectedRevision', 'data', 'requestId'],
    delete: ['accountId', 'contactId', 'expectedRevision', 'requestId'],
    'transfer-plan': ['accountId', 'contactId', 'expectedRevision', 'destinationId'],
    'transfer-commit': ['planId', 'decisions', 'acknowledgeNonAtomicSourceDeletion'], receipt: ['requestId'],
  };
  if (!object(input) || !Object.hasOwn(allowed, input.operation)
    || Object.keys(input).some(key => key !== 'operation' && !allowed[input.operation].includes(key))) fail('contacts-invalid-request');
  for (const key of ['accountId', 'destinationId', 'planId', 'requestId']) {
    if (allowed[input.operation].includes(key) && !id(input[key])) fail('contacts-invalid-request');
  }
  if (allowed[input.operation].includes('contactId') && (!text(input.contactId, 2048) || !input.contactId)) fail('contacts-invalid-request');
  if (allowed[input.operation].includes('expectedRevision') && (!text(input.expectedRevision, 512) || !input.expectedRevision)) fail('contacts-revision-required');
  if (input.continuation !== undefined && (!text(input.continuation, 8192) || !input.continuation)) fail('contacts-invalid-request');
  if (allowed[input.operation].includes('data') && !object(input.data)) fail('contacts-invalid-request');
  if (input.operation === 'transfer-commit' && !object(input.decisions)) fail('contacts-invalid-request');
  if (input.acknowledgeNonAtomicSourceDeletion !== undefined
    && typeof input.acknowledgeNonAtomicSourceDeletion !== 'boolean') fail('contacts-invalid-request');
  return input;
}
function contact(idValue, revision, data, extra = []) {
  if (!text(idValue, 2048) || !idValue || !text(revision, 512) || !revision) fail('contacts-invalid-provider-contact');
  return { id: idValue, revision, data: { ...empty(), ...data }, extra: [...new Set(extra)].sort() };
}
function transferIssues(source, caps) {
  const issues = [];
  for (const [field, value] of Object.entries(source.data)) {
    if (!populated(value)) continue;
    try { validateData({ [field]: value }, caps, true); }
    catch { issues.push({ field, value, reason: caps.fields.includes(field) ? 'Destination label or cardinality limit' : 'Not writable at destination' }); }
  }
  for (const field of source.extra) issues.push({ field: 'extra:' + field, reason: 'Provider-specific data is not transferable', lossOnly: true });
  return issues;
}
function transferData(source, caps, decisions) {
  const issues = transferIssues(source, caps), output = {};
  if (Object.keys(decisions).some(key => !issues.some(issue => issue.field === key))) fail('contacts-invalid-mapping');
  for (const [key, value] of Object.entries(source.data)) if (populated(value)
    && caps.fields.includes(key) && !issues.some(issue => issue.field === key)) output[key] = value;
  for (const issue of issues) {
    const target = decisions[issue.field];
    if (target === 'discard') continue;
    if (issue.lossOnly || !caps.fields.includes(target) || ['emails', 'phones', 'addresses', 'websites', 'birthday'].includes(target)
      || FIELDS[target] === undefined || !target) fail('contacts-explicit-loss-or-mapping-required');
    const value = typeof issue.value === 'string' ? issue.value : JSON.stringify(issue.value);
    output[target] = [output[target], `${issue.field}: ${value}`].filter(Boolean).join('\n');
  }
  validateData(output, caps);
  return output;
}
module.exports = { FIELDS, object, text, id, fail, digest, empty, capabilities, validateData, validateRequest,
  contact, transferIssues, transferData, populated };
