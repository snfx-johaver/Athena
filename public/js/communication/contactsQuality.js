const text = value => String(value || '').trim();
const particles = new Set(['van', 'de', 'der', 'den', 'ter', 'ten', "'t"]);
export const recordKey = row => JSON.stringify([row.account.id, row.contact.id]);
export const pairKey = (a, b) => JSON.stringify([a, b].sort());
export const normaliseEmail = value => text(value).toLowerCase();
export function normalisePhone(value, region = 'NL') {
  // Calls' punctuation stripping and international-number validation stay unchanged.
  let number = text(value).replace(/[\s().-]/g, '');
  if (region === 'NL') {
    if (number.startsWith('00')) number = '+' + number.slice(2);
    if (/^0[1-9]\d{8}$/.test(number)) number = '+31' + number.slice(1);
    number = number.replace(/^\+310(?=[1-9]\d{8}$)/, '+31');
  }
  return /^\+[1-9][0-9]{7,14}$/.test(number) ? number : '';
}
export function formatPhone(value) {
  const number = normalisePhone(value);
  if (/^\+316\d{8}$/.test(number)) return number.replace(/^(\+31)(6)(\d{4})(\d{4})$/, '$1 $2 $3 $4');
  if (/^\+31\d{9}$/.test(number)) return number.replace(/^(\+31)(\d{2})(\d{3})(\d{4})$/, '$1 $2 $3 $4');
  return text(value);
}
export function normaliseName(value) {
  return text(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[\u2018\u2019]/g, "'").replace(/[^a-z0-9'\s-]/g, ' ').replace(/-/g, ' ')
    .split(/\s+/).filter(word => word && !particles.has(word)).join(' ');
}
const dataName = d => [d.givenName, d.familyName].filter(Boolean).join(' ') || d.displayName || '';
const values = (d, field, normalise) => (d[field] || []).map(item => normalise(item.value)).filter(Boolean);
const intersection = (a, b) => a.some(value => b.includes(value));
const surname = d => normaliseName(d.familyName || text(d.displayName).split(/\s+/).at(-1));
const blockingKeys = d => [...values(d, 'phones', normalisePhone).map(v => 'p:' + v),
  ...values(d, 'emails', normaliseEmail).map(v => 'e:' + v), ...(surname(d) ? ['n:' + surname(d).slice(0, 3)] : [])];
function near(a, b) {
  if (a === b) return true;
  if (!a || !b || Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 4) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; }
    else {
      if (++edits > 1) return false;
      if (a.length <= b.length) j++;
      if (a.length >= b.length) i++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}
export function matchContacts(a, b) {
  const phone = intersection(values(a, 'phones', normalisePhone), values(b, 'phones', normalisePhone));
  const email = intersection(values(a, 'emails', normaliseEmail), values(b, 'emails', normaliseEmail));
  const left = normaliseName(dataName(a)), right = normaliseName(dataName(b));
  const name = Boolean(left && right && (left === right || near(left, right)));
  const company = Boolean(normaliseName(a.company) && normaliseName(a.company) === normaliseName(b.company));
  const domain = intersection(values(a, 'emails', normaliseEmail).map(v => v.split('@')[1]).filter(Boolean),
    values(b, 'emails', normaliseEmail).map(v => v.split('@')[1]).filter(Boolean));
  if (phone || email) return { score: 'strong', reason: [phone && 'same phone', email && 'same email', name && 'same name'].filter(Boolean).join(', ') };
  if (name && (company || domain)) return { score: 'medium', reason: `similar name, same ${company ? 'company' : 'email domain'}` };
  if (name) return { score: 'weak', reason: 'similar name only' };
  return null;
}
export function contactIssues(d) {
  const issues = [], add = (code, message, suggested) => issues.push({ code, message, ...(suggested ? { suggested } : {}) });
  if (!values(d, 'phones', text).length) add('missing-phone', 'No phone number is set.');
  if (!values(d, 'emails', text).length) add('missing-email', 'No email address is set.');
  const nonInternational = (d.phones || []).some(p => text(p.value) && !normalisePhone(p.value, ''));
  if (nonInternational) {
    const phones = (d.phones || []).map(p => ({ ...p, value: normalisePhone(p.value) || p.value }));
    add('phone-format', 'A phone number is not in international + format. Suggestions assume Netherlands.',
      JSON.stringify(phones) !== JSON.stringify(d.phones) ? { phones } : undefined);
  }
  for (const field of ['company', 'jobTitle']) {
    const value = text(d[field]);
    if (/[A-Z]{3}/.test(value) && value === value.toUpperCase()) {
      add('caps-' + field, `${field === 'company' ? 'Company' : 'Job title'} is all capitals; check whether this is intentional.`,
        { [field]: value.toLowerCase().replace(/(^|\s)\S/g, letter => letter.toUpperCase()) });
    }
  }
  const family = normaliseName(d.familyName), display = normaliseName(d.displayName);
  const words = display.split(' '), familyWords = family.split(' ');
  const occurrences = family ? words.filter((_, index) => words.slice(index, index + familyWords.length).join(' ') === family).length : 0;
  if (occurrences > 1) {
    const tokens = text(d.displayName).split(/\s+/);
    const suffixStart = tokens.findIndex((_, index) => normaliseName(tokens.slice(index).join(' ')) === family);
    add('repeated-surname', 'The surname appears more than once in the display name.',
      suffixStart > 0 ? { displayName: tokens.slice(0, suffixStart).join(' ') } : undefined);
  }
  if (text(d.middleName) && (text(d.middleName).toLowerCase().split(/\s+/).every(word => particles.has(word))
    || family && normaliseName(d.middleName) === family)) {
    const middle = text(d.middleName);
    add('surname-middle', 'The middle name looks like a surname or Dutch surname particle.',
      { middleName: '', familyName: normaliseName(middle) === family
        || text(d.familyName).toLowerCase().startsWith(middle.toLowerCase() + ' ') ? d.familyName : [middle, d.familyName].filter(Boolean).join(' ') });
  }
  if (!text(d.givenName) && !text(d.familyName)) add('missing-name', 'First and last name are both empty.');
  return issues;
}
export function analyseContacts(rows, dismissedPairs = []) {
  const parent = rows.map((_, index) => index), members = rows.map((_, index) => [index]);
  const root = index => {
    while (parent[index] !== index) { parent[index] = parent[parent[index]]; index = parent[index]; }
    return index;
  };
  const dismissed = new Set(dismissedPairs.map(pair => pairKey(...pair))), buckets = new Map(), edges = [], compared = new Set();
  rows.forEach((row, index) => {
    for (const key of new Set(blockingKeys(row.contact.data))) {
      const bucket = buckets.get(key) || [];
      for (const other of bucket) {
        const pair = pairKey(recordKey(row), recordKey(rows[other]));
        if (compared.has(pair)) continue;
        compared.add(pair);
        if (dismissed.has(pair)) continue;
        const match = matchContacts(row.contact.data, rows[other].contact.data);
        if (match) edges.push({ a: other, b: index, ...match });
      }
      bucket.push(index); buckets.set(key, bucket);
    }
  });
  const rank = { strong: 3, medium: 2, weak: 1 };
  edges.sort((a, b) => rank[b.score] - rank[a.score]);
  for (const edge of edges) {
    const a = root(edge.a), b = root(edge.b);
    if (a === b) continue;
    // A dismissed pair must not reconnect through a third record.
    if (members[a].some(i => members[b].some(j => dismissed.has(pairKey(recordKey(rows[i]), recordKey(rows[j])))))) continue;
    parent[b] = a; members[a].push(...members[b]);
  }
  const groups = [], byKey = new Map(), issues = new Map();
  rows.forEach((row, index) => {
    issues.set(recordKey(row), contactIssues(row.contact.data));
    if (root(index) !== index || members[index].length < 2) return;
    const groupEdges = edges.filter(edge => root(edge.a) === index && root(edge.b) === index);
    const best = groupEdges[0], group = { id: recordKey(row), rows: members[index].map(i => rows[i]), score: best.score, reason: best.reason };
    groups.push(group);
    group.rows.forEach(member => byKey.set(recordKey(member), group));
  });
  return { groups, byKey, issues };
}
const addressValue = a => ['street', 'city', 'region', 'postalCode', 'country'].map(k => normaliseEmail(a[k])).join('|');
export function missingAppleData(source, target) {
  const missing = {};
  for (const [field, normalise] of [['phones', normalisePhone], ['emails', normaliseEmail], ['websites', normaliseEmail], ['addresses', addressValue]]) {
    const normal = item => field === 'addresses' ? normalise(item) : normalise(item.value) || normaliseEmail(item.value);
    const present = (target[field] || []).map(normal);
    const added = (source[field] || []).filter(item => {
      const value = normal(item);
      if (!value || field === 'addresses' && value === '||||' || present.includes(value)) return false;
      present.push(value); return true;
    });
    if (added.length) missing[field] = structuredClone(added);
  }
  if (text(source.birthday) && source.birthday !== target.birthday) missing.birthday = source.birthday;
  if (text(source.notes) && !normaliseEmail(target.notes).includes(normaliseEmail(source.notes))) missing.notes = source.notes;
  return missing;
}
export function appleReview(rows, dismissedPairs = []) {
  const microsoft = rows.filter(row => row.account.provider === 'microsoft');
  const dismissed = new Set(dismissedPairs.map(pair => pairKey(...pair)));
  const buckets = new Map();
  for (const row of microsoft) for (const key of new Set(blockingKeys(row.contact.data))) {
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(row);
  }
  return rows.filter(row => row.account.provider === 'apple').map(row => {
    const possible = new Set(blockingKeys(row.contact.data).flatMap(key => buckets.get(key) || []));
    const candidates = [...possible].map(target => ({ target, match: matchContacts(row.contact.data, target.contact.data) }))
      .filter(({ target, match }) => match && !dismissed.has(pairKey(recordKey(row), recordKey(target))));
    const strong = candidates.filter(candidate => candidate.match.score === 'strong');
    const matched = strong.length === 1 ? strong[0].target : null;
    const missing = matched ? missingAppleData(row.contact.data, matched.contact.data) : {};
    // Provider-only information cannot be declared safely covered.
    const providerOnly = row.contact.extra || [];
    return { row, matched, missing, providerOnly, candidates,
      category: !matched ? 'apple-only' : Object.keys(missing).length || providerOnly.length ? 'adds-information' : 'covered' };
  });
}
export function microsoftDraft(source, target, caps) {
  const missing = missingAppleData(source, target), patch = {}, blocked = [];
  for (const [field, additions] of Object.entries(missing)) {
    if (!caps.fields.includes(field)) { blocked.push(field); continue; }
    if (!Array.isArray(additions)) {
      if (field === 'notes') {
        const notes = [target.notes, additions].filter(Boolean).join('\n\n');
        if (notes.length <= 32000) patch.notes = notes; else blocked.push('notes');
      } else if (!text(target[field])) patch[field] = additions;
      else blocked.push(field);
      continue;
    }
    const items = structuredClone(target[field] || []);
    for (const item of additions) {
      if (items.length >= caps.limits[field]) { blocked.push(field); continue; }
      let label = field === 'emails' ? '' : field === 'websites' ? 'business'
        : /^(work|business)$/i.test(item.label) ? 'business' : /^(cell|mobile|iphone)$/i.test(item.label) ? 'mobile'
          : /^(home|other)$/i.test(item.label) ? item.label.toLowerCase() : '';
      const labels = caps.labels[field];
      const room = candidate => field === 'phones' ? items.filter(i => i.label === candidate).length < (candidate === 'mobile' ? 1 : 2)
        : field === 'addresses' ? !items.some(i => i.label === candidate) : true;
      if (!labels.includes(label) || !room(label)) label = labels.find(room);
      if (label === undefined) { blocked.push(field); continue; }
      items.push({ ...item, label });
    }
    if (items.length > (target[field] || []).length) patch[field] = items;
  }
  return { patch, blocked: [...new Set(blocked)] };
}
